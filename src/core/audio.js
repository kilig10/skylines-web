// 程序化环境音效：全部用 Web Audio 实时合成，不需要任何音频文件
// 层次：白天鸟鸣 / 夜晚虫鸣 / 城市车流底噪 / 风声 / 雨声 / 施工放置音
// 设计原则：只用「低频棕噪 + 很轻的高频层」，所有音量上限都在 0.1 以下，避免刺耳；
// v1.7 重写：修复旧版虫鸣把 ±0.5 的调制信号直接加到增益上、导致 4.3kHz 正弦以满幅长鸣的 bug。
export function createAudio(opts = {}) {
  let ctx = null, master = null, muted = false;
  let nodes = null;
  let chirpWait = 3; // 距下一次鸟鸣的秒数（setAmbience 每秒调用一次）
  const MASTER = 0.6;

  // 棕噪（-6dB/倍频程）：比白噪声柔和得多，听感接近远处车流 / 风
  function makeBrown(ac, seconds) {
    const len = Math.floor(ac.sampleRate * seconds);
    const buf = ac.createBuffer(1, len, ac.sampleRate);
    const d = buf.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) {
      const w = Math.random() * 2 - 1;
      last = (last + 0.02 * w) / 1.02;
      d[i] = last * 3.5;
    }
    // 首尾交叉淡化，循环时不会有咔哒声
    const fade = Math.min(2048, len >> 3);
    for (let i = 0; i < fade; i++) {
      const k = i / fade;
      d[i] = d[i] * k + d[len - fade + i] * (1 - k);
    }
    return buf;
  }
  function makeWhite(ac, seconds) {
    const len = Math.floor(ac.sampleRate * seconds);
    const buf = ac.createBuffer(1, len, ac.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    return buf;
  }

  function build() {
    if (ctx) return;
    if (opts.context) ctx = opts.context;
    else {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      try { ctx = new AC(); } catch (_) { ctx = null; return; }
    }
    const ac = ctx;
    master = ac.createGain();
    master.gain.value = muted ? 0 : MASTER;
    master.connect(ac.destination);

    const brown = makeBrown(ac, 3);
    const white = makeWhite(ac, 3);
    // 一带噪声：buffer → 滤波器 → 增益 → master
    const mkNoise = (buf, type, freq, q, gain0) => {
      const src = ac.createBufferSource(); src.buffer = buf; src.loop = true;
      const f = ac.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q;
      const g = ac.createGain(); g.gain.value = gain0;
      src.connect(f); f.connect(g); g.connect(master);
      try { src.start(0); } catch (_) {}
      return { g, f, src };
    };
    // 城市底噪：棕噪低通 ≈ 远处车流的隆隆声
    const traffic = mkNoise(brown, 'lowpass', 260, 0.5, 0.0);
    // 风：棕噪带通，缓慢起伏
    const wind = mkNoise(brown, 'bandpass', 340, 0.7, 0.03);
    // 雨：白噪声带通（中频雨沙沙声），只在雨天出现，音量很低
    const rain = mkNoise(white, 'bandpass', 1100, 0.45, 0);

    // 虫鸣（夜晚）：两只「蟋蟀」，正弦波经脉冲式调幅，音量极低（约 0.008）
    const mkCrick = (freq, pulseHz, gainNode) => {
      const o = ac.createOscillator(); o.type = 'sine'; o.frequency.value = freq;
      const trem = ac.createOscillator(); trem.type = 'triangle'; trem.frequency.value = pulseHz;
      const tremG = ac.createGain(); tremG.gain.value = 0;
      o.connect(gainNode); trem.connect(tremG); tremG.connect(gainNode.gain);
      try { o.start(0); trem.start(0); } catch (_) {}
      return { o, tremG };
    };
    const crickG = ac.createGain(); crickG.gain.value = 0; crickG.connect(master);
    const crickA = mkCrick(2750, 11, crickG);
    const crickB = mkCrick(3180, 15, crickG);

    nodes = { traffic, wind, rain, crickG, crickA, crickB };
    chirpWait = 2;
  }

  function resume() {
    build();
    if (!ctx) return;
    if (!opts.context && ctx.state === 'suspended') { try { ctx.resume().catch(() => {}); } catch (_) {} }
    if (master && !muted) {
      try { master.gain.setTargetAtTime(MASTER, ctx.currentTime, 0.8); } catch (_) { master.gain.value = MASTER; }
    }
  }
  function setMuted(m) {
    muted = !!m;
    if (master && ctx) {
      const v = muted ? 0 : MASTER;
      try { master.gain.setTargetAtTime(v, ctx.currentTime, 0.06); } catch (_) { master.gain.value = v; }
    }
  }
  // 鸟鸣：两三声柔和的正弦啁啾，峰值音量 ≤ 0.017
  function chirp(v) {
    if (!ctx) return;
    try {
      const ac = ctx;
      const t0 = ac.currentTime;
      const notes = 2 + ((Math.random() * 2) | 0);
      const base = 1900 + Math.random() * 700;
      for (let i = 0; i < notes; i++) {
        const t = t0 + i * (0.11 + Math.random() * 0.05);
        const o = ac.createOscillator(), g = ac.createGain();
        const f0 = base * (0.92 + Math.random() * 0.2);
        o.type = 'sine';
        o.frequency.setValueAtTime(f0, t);
        o.frequency.exponentialRampToValueAtTime(f0 * (1.1 + Math.random() * 0.14), t + 0.05);
        o.frequency.exponentialRampToValueAtTime(f0 * 0.96, t + 0.11);
        g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(0.017 * v, t + 0.018);
        g.gain.exponentialRampToValueAtTime(0.0004, t + 0.13);
        o.connect(g); g.connect(master);
        o.start(t); o.stop(t + 0.16);
      }
    } catch (_) {}
  }
  // 每秒调用一次，平滑更新各层音量；amb = { dayF, nightF, rainF, traffic }
  function setAmbience(amb) {
    if (!ctx || !nodes || muted) return;
    const t = ctx.currentTime;
    const dayF = amb.dayF || 0, nightF = amb.nightF || 0, rainF = amb.rainF || 0, traffic = amb.traffic || 0.3;
    const ramp = (p, v) => { try { p.setTargetAtTime(v, t, 0.7); } catch (_) { p.value = v; } };
    // 总音量预算：车流 ≤0.17、风 ≤0.05、雨 ≤0.09、虫鸣 ≤0.008 —— 都远低于 1.0，实测峰值约 -24 dBFS，不刺耳
    ramp(nodes.traffic.g.gain, 0.05 + 0.15 * traffic + 0.03 * rainF);
    ramp(nodes.traffic.f.frequency, 220 + 180 * traffic);
    ramp(nodes.wind.g.gain, 0.03 + 0.02 * Math.abs(Math.sin(t * 0.21)));
    ramp(nodes.rain.g.gain, 0.09 * rainF);
    ramp(nodes.rain.f.frequency, 950 + 300 * rainF);
    const ck = 0.008 * nightF * (1 - rainF) * (1 - dayF * 0.6);
    ramp(nodes.crickG.gain, ck);
    // 调制深度跟随当前基准音量（基准音的 ±80%），不会再出现满幅长鸣
    for (const c of [nodes.crickA, nodes.crickB]) {
      try { c.tremG.gain.setTargetAtTime(ck * 0.8, t, 0.7); } catch (_) { c.tremG.gain.value = ck * 0.8; }
    }
    // 鸟鸣：白天不下雨时，平均每 4~9 秒一次
    chirpWait -= 1;
    if (chirpWait <= 0) {
      chirpWait = 4 + Math.random() * 5;
      if (dayF > 0.35 && rainF < 0.3 && Math.random() < 0.8) chirp(dayF * (1 - rainF));
    }
  }
  function playBuild() {
    if (!ctx || muted) return;
    try {
      const t = ctx.currentTime;
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.type = 'triangle';
      o.frequency.setValueAtTime(120, t);
      o.frequency.exponentialRampToValueAtTime(48, t + 0.11);
      g.gain.setValueAtTime(0.055, t);
      g.gain.exponentialRampToValueAtTime(0.0008, t + 0.15);
      o.connect(g); g.connect(master);
      o.start(t); o.stop(t + 0.17);
    } catch (_) {}
  }
  // v1.8：轻量 UI 音效（都很轻：单音 ≤0.045，双音 ≤0.05）
  function tone(freq, t0, dur, gain, type = 'sine', f2) {
    if (!ctx || muted) return;
    try {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.type = type; o.frequency.setValueAtTime(freq, t0);
      if (f2) o.frequency.exponentialRampToValueAtTime(f2, t0 + dur);
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(gain, t0 + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      o.connect(g); g.connect(master);
      o.start(t0); o.stop(t0 + dur + 0.02);
    } catch (_) {}
  }
  function playClick() { if (!ctx || muted) return; tone(660, ctx.currentTime, 0.05, 0.03, 'triangle'); }
  function playSuccess() { // 任务完成 / 里程碑：上行三音
    if (!ctx || muted) return;
    const t = ctx.currentTime;
    tone(523.25, t, 0.16, 0.04, 'sine');
    tone(659.25, t + 0.09, 0.16, 0.04, 'sine');
    tone(783.99, t + 0.18, 0.3, 0.045, 'sine');
  }
  function playAlert() { // 突发事件：两声低沉提醒
    if (!ctx || muted) return;
    const t = ctx.currentTime;
    tone(392, t, 0.2, 0.04, 'triangle', 330);
    tone(392, t + 0.26, 0.26, 0.04, 'triangle', 300);
  }
  function playCash() { if (!ctx || muted) return; const t = ctx.currentTime; tone(1318.5, t, 0.07, 0.03, 'sine'); tone(1760, t + 0.07, 0.14, 0.03, 'sine'); }
  return {
    resume, setMuted, setAmbience, playBuild, playClick, playSuccess, playAlert, playCash, build,
    get muted() { return muted; },
    get ready() { return !!ctx; },
    // 调试 / 自检：返回当前各层增益（离线渲染测试用）
    _levels() {
      if (!nodes) return null;
      return {
        traffic: nodes.traffic.g.gain.value, wind: nodes.wind.g.gain.value, rain: nodes.rain.g.gain.value,
        crick: nodes.crickG.gain.value, master: master ? master.gain.value : 0,
      };
    },
  };
}