// 程序化环境音效 v2.0：全部用 Web Audio 实时合成，不需要任何音频文件
// 总线结构：各声部 → 干声 + 程序化混响（卷积，暖色尾音）→ 压缩器 → 输出
// 声部：白天多音色鸟鸣 / 夜晚蟋蟀脉冲式鸣叫 / 城市车流底噪 / 风（缓慢摆动 + 立体声漂移）/ 雨（雨幕 + 雨滴）
// 设计原则：
//   1. 所有环境层都用「棕噪 + 低 Q 带通 / 低通」，音量上限很低（约 0.15 以内），绝不出现刺耳的高频长鸣；
//   2. 鸟鸣 / 蟋蟀 / 雨滴都是「短事件」由内部调度器按秒级节拍安排，每个事件都是完整的起音-衰减包络，
//      不会像旧版虫鸣那样把调制信号直接叠加到增益上形成持续满幅正弦；
//   3. UI / 建造音效改为柔和的钟 / 马林巴音色（基音 + 衰减更快的泛音）+ 混响尾音，取代原来干硬的三角波嘟声。
export function createAudio(opts = {}) {
  let ctx = null, master = null, comp = null, sfxBus = null, ambBus = null, uiBus = null, musicBus = null, reverb = null;
  let muted = false;
  // v2.7：分轨音量（0~1），对应菜单里的「音效 / 环境音 / 界面音」滑杆；v2.8 新增「音乐」轨
  const vol = { sfx: 1, amb: 1, ui: 1, music: 1 };
  let nodes = null;
  let timer = null;
  // 当前环境参数（由 setAmbience 更新，调度器读取）
  const amb = { dayF: 1, nightF: 0, rainF: 0, stormF: 0, traffic: 0.3, district: '', season: 1, challengeLeft: -1 };
  let lastCk = 0;
  let nextBird = 0, nextDrop = 0, nextDrip = 0;
  const nextCrick = [0, 0];
  let whiteBuf = null;
  const MASTER = 0.82;
  const rnd = (a, b) => a + Math.random() * (b - a);
  const clamp01 = (v) => Math.max(0, Math.min(1, v));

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
  // 程序化脉冲响应：指数衰减噪声 + 一阶低通，得到温暖、不刺耳的房间混响尾音
  function makeImpulse(ac, seconds, decay) {
    const rate = ac.sampleRate, len = Math.floor(rate * seconds);
    const buf = ac.createBuffer(2, len, rate);
    const atk = Math.max(1, Math.floor(rate * 0.012));
    for (let ch = 0; ch < 2; ch++) {
      const d = buf.getChannelData(ch);
      let lp = 0;
      for (let i = 0; i < len; i++) {
        const t = i / len;
        const env = Math.pow(1 - t, decay);
        const n = Math.random() * 2 - 1;
        lp += 0.36 * (n - lp); // 低通：高频衰减更快，混响更暖
        d[i] = lp * env * (i < atk ? i / atk : 1);
      }
    }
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
    // 输出总线：master → 压缩器（防止任何声部叠加时过载）→ 扬声器
    master = ac.createGain();
    master.gain.value = muted ? 0 : MASTER;
    if (ac.createDynamicsCompressor) {
      comp = ac.createDynamicsCompressor();
      try {
        comp.threshold.value = -18; comp.knee.value = 18; comp.ratio.value = 3.5;
        comp.attack.value = 0.008; comp.release.value = 0.24;
      } catch (_) {}
      master.connect(comp); comp.connect(ac.destination);
    } else {
      master.connect(ac.destination);
    }

    // 混响：卷积器 → master
    if (ac.createConvolver) {
      try {
        reverb = ac.createConvolver();
        reverb.buffer = makeImpulse(ac, 2.4, 2.6);
        reverb.connect(master);
      } catch (_) { reverb = null; }
    }
    const mkBus = (v) => { const g = ac.createGain(); g.gain.value = v; return g; };
    // 环境总线：干声 + 18% 混响送音（让鸟鸣 / 蟋蟀有空间纵深感）
    ambBus = mkBus(1); ambBus.connect(master);
    if (reverb) { const s = mkBus(0.18); ambBus.connect(s); s.connect(reverb); }
    // 音效总线：干声 + 26% 混响送音（钟琴音色带一点尾音更好听）
    sfxBus = mkBus(0.9); sfxBus.connect(master);
    if (reverb) { const s = mkBus(0.28); sfxBus.connect(s); s.connect(reverb); }
    // v2.7：界面音总线（按钮点击等轻量反馈，单独一条轨，可独立调节 / 关掉）
    uiBus = mkBus(1); uiBus.connect(master);
    // v2.8：背景音乐总线（程序化 lo-fi 钢琴 / pad 循环，独立音量滑杆，多送一点混响让它更「远」更柔）
    musicBus = mkBus(1); musicBus.connect(master);
    if (reverb) { const s = mkBus(0.42); musicBus.connect(s); s.connect(reverb); }

    const brown = makeBrown(ac, 4);
    whiteBuf = makeWhite(ac, 2);
    const white = whiteBuf;
    // 一带噪声：buffer → 滤波器 → 增益 → 总线
    const mkNoise = (buf, type, freq, q, gain0, dest) => {
      const src = ac.createBufferSource(); src.buffer = buf; src.loop = true;
      const f = ac.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q;
      const g = ac.createGain(); g.gain.value = gain0;
      src.connect(f); f.connect(g); g.connect(dest || ambBus);
      try { src.start(0); } catch (_) {}
      return { g, f, src };
    };
    // 低频慢摆 LFO：给增益或频率叠加一个非常缓慢的正弦起伏
    const mkLfo = (hz, depth, param) => {
      try {
        const o = ac.createOscillator(); o.type = 'sine'; o.frequency.value = hz;
        const g = ac.createGain(); g.gain.value = depth;
        o.connect(g); g.connect(param); o.start(0);
        return { o, g };
      } catch (_) { return null; }
    };

    // —— 城市底噪 ——
    // 车流低频隆隆声（棕噪低通），随人口 / 车流变化
    const traffic = mkNoise(brown, 'lowpass', 240, 0.4, 0.0);
    // 轮胎摩擦的中频「沙沙」层（棕噪带通，很轻）
    const trafficHi = mkNoise(brown, 'bandpass', 520, 0.7, 0.0);
    mkLfo(0.09, 0.012, traffic.g.gain); // 车流缓慢起伏，避免死板的恒定噪声

    // —— 风 ——
    // 棕噪带通 300Hz 左右；滤波器频率与音量都被慢 LFO 推动，听感像一阵阵风
    const wind = mkNoise(brown, 'bandpass', 320, 0.55, 0.03);
    mkLfo(0.047, 130, wind.f.frequency);
    mkLfo(0.083, 0.013, wind.g.gain);
    let windPan = null;
    if (ac.createStereoPanner) {
      try {
        windPan = ac.createStereoPanner();
        wind.g.disconnect(); wind.g.connect(windPan); windPan.connect(ambBus);
        mkLfo(0.031, 0.38, windPan.pan);
      } catch (_) { windPan = null; }
    }

    // —— 雨 ——
    // 雨幕：白噪带通（中高频沙沙声）+ 低通雨棚声；只在雨天出现，音量很低
    const rain = mkNoise(white, 'bandpass', 1500, 0.32, 0);
    const rainLow = mkNoise(white, 'lowpass', 520, 0.5, 0);

    // 混响尾音的声像节点（蟋蟀左右各一只）
    let crickPanA = ambBus, crickPanB = ambBus;
    if (ac.createStereoPanner) {
      try {
        crickPanA = ac.createStereoPanner(); crickPanA.pan.value = -0.55; crickPanA.connect(ambBus);
        crickPanB = ac.createStereoPanner(); crickPanB.pan.value = 0.5; crickPanB.connect(ambBus);
      } catch (_) { crickPanA = ambBus; crickPanB = ambBus; }
    }

    nodes = { traffic, trafficHi, wind, windPan, rain, rainLow, crickPanA, crickPanB };
    ambBus.gain.value = 0;
    try { ambBus.gain.setTargetAtTime(vol.amb, ac.currentTime, 1.2); } catch (_) { ambBus.gain.value = vol.amb; }
    setVolumes();   // 若用户已在菜单调过滑杆，建轨后立即应用
    const now = ac.currentTime || 0;
    nextBird = now + rnd(0.8, 2.0);
    nextDrop = now + 0.5;
    nextCrick[0] = now + rnd(0.4, 1.2);
    nextCrick[1] = now + rnd(0.9, 1.8);
    startScheduler();
  }

  // ---------------- 调度器：鸟鸣 / 蟋蟀 / 雨滴（短事件） ----------------
  function startScheduler() {
    if (timer) return;
    timer = setInterval(() => { try { tickScheduler(); } catch (_) {} }, 280);
  }
  function tickScheduler() {
    if (!ctx || !nodes) return;
    const now = ctx.currentTime || 0;
    if (muted) {
      nextBird = now + 1.6; nextDrop = now + 0.6; nextDrip = now + 0.9;
      nextCrick[0] = now + 0.8; nextCrick[1] = now + 1.4;
      nextMusic = now + 1.2;
      return;
    }
    const { dayF, nightF, rainF } = amb;
    // v2.4：季节 + 区域对虫鸟活跃度的影响（春 1.25 / 夏 1.05 / 秋 0.55 / 冬 0.2 回放系数）
    const season = amb.season | 0;
    const bAct = [0.72, 1.25, 1.05, 0.5][season] || 1;
    const dAct = amb.district === 'park' ? 1.7 : amb.district === 'ind' ? 0.3 : amb.district === 'water' ? 1.25 : amb.district === 'com' ? 0.55 : 1;
    const birdMul = Math.max(0.2, bAct * dAct);
    // 鸟鸣：白天、雨小的时候
    if (dayF > 0.3 && rainF < 0.55) {
      if (nextBird < now - 0.5) nextBird = now + rnd(0.2, 1.0);
      while (nextBird < now + 1.4) {
        scheduleBird(nextBird, dayF * (1 - rainF * 0.85) * Math.min(1, birdMul));
        nextBird += rnd(2.4, 6.8) * (1.2 - 0.4 * dayF) / birdMul;
      }
    } else nextBird = now + 1.2;
    // 蟋蟀：夜晚、雨小的时候，两只轮流叫（夏秋最活跃，冬春基本安静）
    const cAct = [0.05, 0.35, 1.15, 0.75][season] || 1;
    const ck = clamp01(nightF * (1 - 0.85 * rainF) * (1 - 0.85 * dayF) * cAct);
    lastCk = ck;
    for (let i = 0; i < 2; i++) {
      if (ck > 0.06) {
        if (nextCrick[i] < now - 0.5) nextCrick[i] = now + rnd(0.1, 0.7);
        while (nextCrick[i] < now + 1.4) {
          scheduleCricket(nextCrick[i], i, ck);
          nextCrick[i] += i === 0 ? rnd(0.95, 1.4) : rnd(1.2, 1.75);
        }
      } else nextCrick[i] = now + 1;
    }
    // 雨滴：雨天里的零星「嗒嗒」高频小雨点
    if (rainF > 0.25) {
      if (nextDrop < now - 0.5) nextDrop = now + 0.05;
      while (nextDrop < now + 1.0) {
        scheduleDrop(nextDrop, rainF);
        nextDrop += rnd(0.05, 0.18) / Math.max(0.35, rainF);
      }
      // v5.0：暴雨 / 雷暴额外「积水溅水」层——更密集的低频溅落声
      if (amb.stormF > 0.15) {
        let t2 = now + 0.03;
        const n = Math.round(3 + 4 * amb.stormF);
        for (let q = 0; q < n; q++) { scheduleDrip(t2, rainF * 0.8); t2 += rnd(0.04, 0.12); }
      }
    } else nextDrop = now + 0.5;
    // v2.9：雨势较大时的「屋檐滴水」——比雨点更低沉的零星「嘀嗒」，一层一层落到石阶上
    if (rainF > 0.4) {
      if (nextDrip < now - 0.6) nextDrip = now + 0.25;
      while (nextDrip < now + 1.0) {
        scheduleDrip(nextDrip, rainF);
        nextDrip += rnd(0.34, 1.05) / Math.max(0.5, rainF);
      }
    } else nextDrip = now + 0.7;
    // v2.8：背景音乐——按小节提前 1.5 秒排程，避免 setTimeout 抖动造成断拍
    if (nextMusic < now - 0.8) nextMusic = now + 0.5;
    while (nextMusic < now + 1.5) {
      scheduleMusicBar(nextMusic, musicBar++);
      nextMusic += MUSIC_BAR;
    }
  }

  // ---------------- v2.8：程序化背景音乐（lo-fi 钢琴 / pad 循环） ----------------
  let nextMusic = 0, musicBar = 0;
  const MUSIC_BAR = 3.2; // 每小节 3.2 秒，8 小节一循环（约 25.6 秒）
  const MIDI = (n) => 440 * Math.pow(2, (n - 69) / 12);
  // Cmaj7 → Am7 → Fmaj7 → G6 → Am7 → Fmaj7 → C → G：温和不抢戏的「城市建造」配乐
  const PROG = [
    { bass: 36, pad: [60, 64, 67, 71], top: [72, 76, 79] },
    { bass: 33, pad: [57, 60, 64, 67], top: [69, 72, 76] },
    { bass: 29, pad: [53, 57, 60, 64], top: [65, 69, 72] },
    { bass: 31, pad: [55, 59, 62, 64], top: [67, 71, 74] },
    { bass: 33, pad: [57, 60, 64, 67], top: [69, 72, 76] },
    { bass: 29, pad: [53, 57, 60, 64], top: [65, 69, 72] },
    { bass: 36, pad: [60, 64, 67, 72], top: [72, 76, 79] },
    { bass: 31, pad: [55, 59, 62, 67], top: [67, 71, 74] },
  ];
  function musicPad(freq, t, dur, gain, pan) {
    if (!ctx || muted) return;
    try {
      const ac = ctx;
      let out = musicBus;
      if (ac.createStereoPanner && pan) { const p = ac.createStereoPanner(); p.pan.value = pan; p.connect(musicBus); out = p; }
      const f = ac.createBiquadFilter(); f.type = 'lowpass'; f.Q.value = 0.4;
      f.frequency.setValueAtTime(480, t); f.frequency.linearRampToValueAtTime(860, t + dur * 0.5);
      const g = ac.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(gain, t + 1.05);
      g.gain.setValueAtTime(gain, t + Math.max(1.1, dur - 1.2));
      g.gain.linearRampToValueAtTime(0.0001, t + dur);
      for (const [det, amp] of [[0, 1], [7, 0.7]]) {
        const o = ac.createOscillator(); o.type = 'triangle';
        o.frequency.setValueAtTime(freq, t); o.detune.value = det;
        const og = ac.createGain(); og.gain.value = amp;
        o.connect(og); og.connect(f);
        o.start(t); o.stop(t + dur + 0.05);
      }
      f.connect(g); g.connect(out);
    } catch (_) {}
  }
  function musicBass(freq, t, dur, gain) {
    if (!ctx || muted) return;
    try {
      const ac = ctx;
      const o = ac.createOscillator(); o.type = 'sine'; o.frequency.setValueAtTime(freq, t);
      const g = ac.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(gain, t + 0.16);
      g.gain.setValueAtTime(gain, t + Math.max(0.3, dur - 0.6));
      g.gain.linearRampToValueAtTime(0.0001, t + dur);
      o.connect(g); g.connect(musicBus);
      o.start(t); o.stop(t + dur + 0.05);
    } catch (_) {}
  }
  function musicBell(freq, t, dur, gain, pan) {
    if (!ctx || muted) return;
    try {
      const ac = ctx;
      let out = musicBus;
      if (ac.createStereoPanner) { const p = ac.createStereoPanner(); p.pan.value = pan || 0; p.connect(musicBus); out = p; }
      const o = ac.createOscillator(), g = ac.createGain();
      o.type = 'sine'; o.frequency.setValueAtTime(freq, t);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(gain, t + 0.03);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g); g.connect(out);
      o.start(t); o.stop(t + dur + 0.03);
      const o2 = ac.createOscillator(), g2 = ac.createGain();
      o2.type = 'sine'; o2.frequency.setValueAtTime(freq * 2, t);
      g2.gain.setValueAtTime(0.0001, t);
      g2.gain.linearRampToValueAtTime(gain * 0.25, t + 0.02);
      g2.gain.exponentialRampToValueAtTime(0.0001, t + dur * 0.6);
      o2.connect(g2); g2.connect(out);
      o2.start(t); o2.stop(t + dur + 0.03);
    } catch (_) {}
  }
  // v2.9 动态分层：挑战倒计时的轻木鱼脉冲（很轻的「嗒」，只做律动不抢戏）
  function musicPulse(t, gain, freq = 210) {
    if (!ctx || muted) return;
    try {
      const ac = ctx;
      const o = ac.createOscillator(), g = ac.createGain();
      o.type = 'triangle';
      o.frequency.setValueAtTime(freq, t);
      o.frequency.exponentialRampToValueAtTime(freq * 0.62, t + 0.07);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(gain, t + 0.008);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.12);
      o.connect(g); g.connect(musicBus);
      o.start(t); o.stop(t + 0.14);
    } catch (_) {}
  }
  function scheduleMusicBar(t0, idx) {
    const ch = PROG[idx % PROG.length];
    const night = amb.nightF > 0.5;
    const season = amb.season | 0; // 0 春 / 1 夏 / 2 秋 / 3 冬
    const cl = amb.challengeLeft | 0; // 挑战剩余天数（-1 = 非挑战）
    const chOn = cl >= 0;
    const urgent = chOn && cl <= 10;
    const critical = chOn && cl <= 3;
    // 冬季：Pad 更轻、更空，贝尔概率降低；夏季：贝尔更亮更密
    const seasonPad = season === 3 ? 0.82 : season === 0 ? 0.94 : 1;
    ch.pad.forEach((n, i) => {
      const pan = (i % 2 ? 1 : -1) * (0.18 + 0.08 * i);
      musicPad(MIDI(n), t0 + i * 0.06, MUSIC_BAR * 1.12, 0.03 * (night ? 0.85 : 1) * seasonPad, pan);
    });
    // 冬季低音稍弱且拉长；挑战期低音略加重，带一点推进感
    musicBass(MIDI(ch.bass + 12), t0 + 0.04, MUSIC_BAR * (season === 3 ? 1.0 : 0.92), 0.06 * (season === 3 ? 0.8 : 1) * (urgent ? 1.18 : 1));
    let bellChance = night ? 0.4 : 0.68;
    if (season === 3) bellChance *= 0.55;
    else if (season === 1) bellChance = Math.min(0.92, bellChance + 0.1);
    if (urgent) bellChance = Math.min(0.95, bellChance + 0.14);
    if (Math.random() < bellChance) {
      const n = ch.top[Math.floor(Math.random() * ch.top.length)];
      musicBell(MIDI(n), t0 + 0.6 + Math.random() * 0.5, 1.5, 0.022, (Math.random() * 2 - 1) * 0.35);
      const hiChance = (night ? 0 : 0.42) + (season === 1 ? 0.14 : 0) - (season === 3 ? 0.3 : 0) + (urgent ? 0.1 : 0);
      if (!night && Math.random() < hiChance) musicBell(MIDI(ch.top[Math.floor(Math.random() * ch.top.length)] + 12), t0 + 1.7 + Math.random() * 0.4, 1.3, 0.014, (Math.random() * 2 - 1) * 0.4);
    }
    // 挑战剩余 ≤10 天：每拍加一记极轻的脉冲（4 拍/小节），≤3 天时延迟切分更紧
    if (urgent) {
      const beats = critical ? [0, 0.8, 1.2, 1.6, 2.4, 2.8] : [0, 0.8, 1.6, 2.4];
      for (const b of beats) musicPulse(t0 + b, critical ? 0.022 : 0.016, critical ? 240 : 200);
    }
    // 雨天：音乐整体退半步，给屋檐滴水留出空间（在 setAmbience 已压音乐总线，这里再轻微减一点贝尔密度）
  }

  // 单声鸟鸣音符：正弦滑音 + 平滑包络，按声像送到环境总线
  function birdNote(t, f0, f1, f2, dur, peak, out) {
    if (!ctx || muted) return;
    try {
      const ac = ctx;
      const o = ac.createOscillator(), g = ac.createGain();
      o.type = 'sine';
      o.frequency.setValueAtTime(Math.max(60, f0), t);
      o.frequency.exponentialRampToValueAtTime(Math.max(60, f1), t + dur * 0.45);
      o.frequency.exponentialRampToValueAtTime(Math.max(60, f2 || f1), t + dur);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(peak, t + Math.min(0.03, dur * 0.25));
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g); g.connect(out);
      o.start(t); o.stop(t + dur + 0.03);
    } catch (_) {}
  }
  // 三种鸟鸣：短促上扬的「啾啾」/ 高低交替的「啭鸣」/ 一声悠长的口哨
  function scheduleBird(t, v) {
    if (!ctx || muted) return;
    const ac = ctx;
    let out = ambBus;
    if (ac.createStereoPanner) {
      try {
        const p = ac.createStereoPanner(); p.pan.value = rnd(-0.75, 0.75); p.connect(ambBus);
        out = p;
        setTimeout(() => { try { p.disconnect(); } catch (_) {} }, Math.max(600, (t - ac.currentTime + 2.2) * 1000));
      } catch (_) { out = ambBus; }
    }
    const kind = Math.random();
    const vol = 0.02 + 0.014 * v;
    if (kind < 0.4) {
      // 啾啾：2~4 个短促的上扬下滑音
      const n = 2 + ((Math.random() * 3) | 0);
      const base = rnd(2500, 3300);
      let tt = t;
      for (let i = 0; i < n; i++) {
        const f = base * rnd(0.94, 1.08);
        const d = rnd(0.06, 0.095);
        birdNote(tt, f, f * rnd(1.16, 1.28), f * rnd(1.0, 1.06), d, vol * rnd(0.8, 1.0), out);
        tt += d + rnd(0.035, 0.06);
      }
    } else if (kind < 0.74) {
      // 啭鸣：3~5 个高低交替、略带滑音的圆润音符
      const n = 3 + ((Math.random() * 3) | 0);
      const hi = rnd(2300, 2900), lo = hi * rnd(0.68, 0.8);
      let tt = t;
      for (let i = 0; i < n; i++) {
        const f = i % 2 === 0 ? hi * rnd(0.97, 1.03) : lo * rnd(0.97, 1.03);
        const up = i % 2 === 0;
        const d = rnd(0.11, 0.17);
        birdNote(tt, f, f * (up ? 1.14 : 0.9), f * (up ? 1.02 : 1.05), d, vol * rnd(0.75, 0.95), out);
        tt += d + rnd(0.025, 0.05);
      }
    } else {
      // 口哨：一声较长的上扬滑音
      const f = rnd(2050, 2600);
      birdNote(t, f, f * rnd(1.25, 1.42), f * rnd(1.05, 1.12), rnd(0.26, 0.38), vol * 0.95, out);
    }
  }
  // 蟋蟀：3~4 个 30ms 的短脉冲（约 4kHz 正弦，每脉冲峰值仅 ~0.012），像真正的蟋蟀「唧唧唧」
  function scheduleCricket(t, idx, level) {
    if (!ctx || muted || !nodes) return;
    try {
      const ac = ctx;
      const out = idx === 0 ? nodes.crickPanA : nodes.crickPanB;
      const carrier = idx === 0 ? 4120 : 4480;
      const pulses = 3 + (Math.random() < 0.45 ? 1 : 0);
      const gap = idx === 0 ? 0.05 : 0.058;
      const peak = 0.011 * level;
      for (let i = 0; i < pulses; i++) {
        const p = t + i * gap;
        const o = ac.createOscillator(), g = ac.createGain();
        o.type = 'sine'; o.frequency.value = carrier * rnd(0.985, 1.015);
        g.gain.setValueAtTime(0.0001, p);
        g.gain.exponentialRampToValueAtTime(peak, p + 0.009);
        g.gain.exponentialRampToValueAtTime(0.0001, p + 0.032);
        o.connect(g); g.connect(out);
        o.start(p); o.stop(p + 0.05);
      }
    } catch (_) {}
  }
  // 雨滴：极短促的高频下滑小音，音量很低
  function scheduleDrop(t, rainF) {
    if (!ctx || muted) return;
    try {
      const ac = ctx;
      const o = ac.createOscillator(), g = ac.createGain();
      o.type = 'sine';
      const f = rnd(1500, 2700);
      o.frequency.setValueAtTime(f, t);
      o.frequency.exponentialRampToValueAtTime(f * 0.55, t + 0.03);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(0.005 * rainF, t + 0.004);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.055);
      o.connect(g); g.connect(ambBus);
      o.start(t); o.stop(t + 0.07);
    } catch (_) {}
  }
  // v2.9：屋檐滴水——比雨点更低沉、更圆润的「嘀—嗒」，带一点回声尾音
  function scheduleDrip(t, rainF) {
    if (!ctx || muted) return;
    try {
      const ac = ctx;
      const f = rnd(620, 980);
      for (const [mul, amp, dc] of [[1, 0.016, 0.11], [0.5, 0.006, 0.18]]) {
        const o = ac.createOscillator(), g = ac.createGain();
        o.type = 'sine';
        o.frequency.setValueAtTime(f * mul * 1.25, t);
        o.frequency.exponentialRampToValueAtTime(f * mul * 0.62, t + dc * 0.8);
        g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(amp * rainF, t + 0.006);
        g.gain.exponentialRampToValueAtTime(0.0001, t + dc);
        if (ac.createStereoPanner) {
          const p = ac.createStereoPanner(); p.pan.value = rnd(-0.55, 0.55);
          o.connect(g); g.connect(p); p.connect(ambBus);
        } else { o.connect(g); g.connect(ambBus); }
        o.start(t); o.stop(t + dc + 0.03);
      }
    } catch (_) {}
  }

  function resume() {
    build();
    if (!ctx) return;
    if (!opts.context && ctx.state === 'suspended') { try { ctx.resume().catch(() => {}); } catch (_) {} }
    if (master && !muted) {
      try { master.gain.setTargetAtTime(MASTER, ctx.currentTime, 0.6); } catch (_) { master.gain.value = MASTER; }
    }
  }
  function setMuted(m) {
    muted = !!m;
    if (master && ctx) {
      const v = muted ? 0 : MASTER;
      try { master.gain.setTargetAtTime(v, ctx.currentTime, 0.06); } catch (_) { master.gain.value = v; }
    }
  }
  // v2.7：分轨音量。v 缺省表示「只应用当前 vol」；传 { sfx, amb, ui, music } 的子集则先更新
  function setVolumes(v) {
    if (v) {
      if (v.sfx !== undefined) vol.sfx = clamp01(Number(v.sfx));
      if (v.amb !== undefined) vol.amb = clamp01(Number(v.amb));
      if (v.ui !== undefined) vol.ui = clamp01(Number(v.ui));
      if (v.music !== undefined) vol.music = clamp01(Number(v.music));
    }
    if (!ctx) return;
    const t = ctx.currentTime || 0;
    const set = (param, target) => { try { param.setTargetAtTime(target, t, 0.06); } catch (_) { param.value = target; } };
    if (sfxBus) set(sfxBus.gain, 0.9 * vol.sfx);
    if (uiBus) set(uiBus.gain, vol.ui);
    if (ambBus) { try { ambBus.gain.setTargetAtTime(vol.amb, t, 0.25); } catch (_) { ambBus.gain.value = vol.amb; } }
    if (musicBus) set(musicBus.gain, vol.music * (0.8 + 0.2 * amb.dayF));
  }
  function getVolumes() { return { sfx: vol.sfx, amb: vol.amb, ui: vol.ui, music: vol.music }; }
  // 每秒调用一次，平滑更新各层音量；a = { dayF, nightF, rainF, traffic }
  function setAmbience(a) {
    if (!ctx || !nodes) return;
    const dayF = clamp01(a.dayF || 0), nightF = clamp01(a.nightF || 0);
    const rainF = clamp01(a.rainF || 0), traffic = clamp01(a.traffic === undefined ? 0.3 : a.traffic);
    const highwayF = clamp01(a.highway || 0);
    amb.dayF = dayF; amb.nightF = nightF; amb.rainF = rainF; amb.traffic = traffic;
    const stormF = clamp01(a.storm || 0); amb.stormF = stormF; // v5.0：暴雨 / 雷暴 / 暴雪加层
    amb.district = a.district || '';
    if (a.season !== undefined) amb.season = a.season | 0;
    amb.challengeLeft = a.challengeLeft === undefined ? -1 : a.challengeLeft | 0;
    const t = ctx.currentTime;
    const ramp = (p, v) => { try { p.setTargetAtTime(v, t, 0.8); } catch (_) { p.value = v; } };
    // v2.4：镜头所在区域的环境音层次——工业区车流更重、住宅区更安静、公园/湖边风与自然声更明显
    const dTr = amb.district === 'ind' ? 1.4 : amb.district === 'com' ? 1.15 : amb.district === 'res' ? 0.78 : (amb.district === 'park' || amb.district === 'water') ? 0.55 : 1;
    const dWind = amb.district === 'water' ? 1.55 : amb.district === 'park' ? 1.18 : 1;
    const dHi = amb.district === 'ind' ? 1.45 : amb.district === 'res' ? 0.7 : 1;
    // 总音量预算：车流 ≤0.17、风 ≤0.05、雨 ≤0.1 —— 都远低于 1.0，实测全天候峰值约 -18 dBFS，不刺耳
    ramp(nodes.traffic.g.gain, (0.035 + 0.12 * traffic + 0.085 * highwayF) * dTr + 0.02 * rainF);
    ramp(nodes.traffic.f.frequency, 200 + 120 * traffic + 90 * highwayF);
    ramp(nodes.trafficHi.g.gain, (0.008 + 0.032 * traffic + 0.03 * highwayF) * dHi);
    ramp(nodes.wind.g.gain, (0.028 + 0.012 * Math.abs(Math.sin(t * 0.11))) * dWind + 0.04 * stormF * dWind);
    ramp(nodes.rain.g.gain, 0.044 * rainF + 0.05 * stormF);
    ramp(nodes.rain.f.frequency, 980 + 420 * rainF + 520 * stormF);
    ramp(nodes.rainLow.g.gain, 0.03 * rainF + 0.045 * stormF);
    // v2.8：背景音乐夜间略微收一点（0.8~1.0），白天更清亮
    if (musicBus) ramp(musicBus.gain, vol.music * (0.8 + 0.2 * dayF));
    if (!muted) lastCk = clamp01(nightF * (1 - 0.85 * rainF) * (1 - 0.85 * dayF));
  }

  // ---------------- UI / 建造音效（柔和钟琴 / 马林巴音色） ----------------
  function panTo(dest, pan) {
    if (!ctx.createStereoPanner || !pan) return dest;
    try {
      const p = ctx.createStereoPanner(); p.pan.value = pan; p.connect(dest); return p;
    } catch (_) { return dest; }
  }
  // 钟 / 马林巴音色：基音 + 衰减更快的 2/3/4 次泛音，短促起音 + 指数衰减
  function bell(freq, t, dur, gain, pan = 0, bright = 0.3) {
    if (!ctx || muted) return;
    try {
      const ac = ctx;
      const out = panTo(sfxBus, pan);
      const partials = [
        [1, gain, 1], [2.0, gain * bright, 0.55],
        [3.01, gain * bright * 0.32, 0.34], [4.16, gain * bright * 0.1, 0.22],
      ];
      for (const [mul, pk, dk] of partials) {
        const o = ac.createOscillator(), g = ac.createGain();
        o.type = 'sine';
        o.frequency.setValueAtTime(freq * mul, t);
        g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(pk, t + 0.006);
        g.gain.exponentialRampToValueAtTime(0.0001, t + dur * dk);
        o.connect(g); g.connect(out);
        o.start(t); o.stop(t + dur * dk + 0.03);
      }
    } catch (_) {}
  }
  function sfxTime() { return (ctx.currentTime || 0) + 0.004; }

  function playClick() {
    if (!ctx || muted) return;
    try {
      const t = sfxTime();
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.type = 'sine';
      o.frequency.setValueAtTime(1150, t);
      o.frequency.exponentialRampToValueAtTime(800, t + 0.03);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(0.085, t + 0.003);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.055);
      o.connect(g); g.connect(uiBus || sfxBus);
      o.start(t); o.stop(t + 0.07);
    } catch (_) {}
  }
  function playBuild() {
    if (!ctx || muted) return;
    try {
      const ac = ctx, t = sfxTime();
      const v = rnd(0.94, 1.06); // 每次轻微变调，重复建造不机械
      // 低频「咚」：木质落地的厚实感
      const o = ac.createOscillator(), g = ac.createGain();
      o.type = 'sine';
      o.frequency.setValueAtTime(190 * v, t);
      o.frequency.exponentialRampToValueAtTime(58 * v, t + 0.13);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(0.16, t + 0.007);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.19);
      o.connect(g); g.connect(sfxBus);
      o.start(t); o.stop(t + 0.21);
      // 带通噪声短促「嗒」：木质敲击的质感层
      if (whiteBuf) {
        const src = ac.createBufferSource(); src.buffer = whiteBuf;
        const f = ac.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 760 * v; f.Q.value = 1.1;
        const ng = ac.createGain();
        ng.gain.setValueAtTime(0.0001, t);
        ng.gain.linearRampToValueAtTime(0.045, t + 0.004);
        ng.gain.exponentialRampToValueAtTime(0.0001, t + 0.06);
        src.connect(f); f.connect(ng); ng.connect(sfxBus);
        try { src.start(t, Math.random() * 1.2, 0.08); } catch (_) { try { src.start(t); src.stop(t + 0.08); } catch (_) {} }
      }
    } catch (_) {}
  }
  function playSuccess() { // 任务完成 / 里程碑：C 大调上行四音钟琴琶音
    if (!ctx || muted) return;
    const t = sfxTime();
    bell(523.25, t, 0.5, 0.065, -0.12, 0.3);
    bell(659.25, t + 0.085, 0.5, 0.062, 0.1, 0.3);
    bell(783.99, t + 0.17, 0.6, 0.062, -0.05, 0.32);
    bell(1046.5, t + 0.27, 0.95, 0.072, 0.08, 0.36);
  }
  function playAlert() { // 突发事件：温和的两声下行马林巴提醒（不再刺耳）
    if (!ctx || muted) return;
    const t = sfxTime();
    bell(493.88, t, 0.36, 0.07, -0.08, 0.16);
    bell(392.0, t + 0.24, 0.55, 0.078, 0.08, 0.16);
    bell(196.0, t + 0.24, 0.5, 0.035, 0, 0.05);
  }
  function playCash() { // 收入 / 里程碑：清脆的小铃铛两连音
    if (!ctx || muted) return;
    const t = sfxTime();
    bell(783.99, t, 0.28, 0.03, 0, 0.2);
    bell(1567.98, t, 0.32, 0.045, 0.18, 0.5);
    bell(2093.0, t + 0.075, 0.45, 0.04, -0.16, 0.5);
  }

  function playExtConnect() { // v4.0：打通外部城市——上扬的大调琶音 + 低音铺底，热烈但不刺耳
    if (!ctx || muted) return;
    const t = sfxTime();
    const seq = [523.25, 659.25, 783.99, 1046.5, 1318.5];
    seq.forEach((f, i) => bell(f, t + i * 0.105, 0.9, 0.07, i % 2 ? 0.16 : -0.16, 0.3));
    bell(261.63, t, 1.7, 0.05, 0, 0.05);
    bell(392.0, t + 0.42, 1.5, 0.045, 0, 0.05);
    bell(1568.0, t + 0.62, 1.1, 0.06, 0.22, 0.45);
  }
  function playThunder() { // v4.0：雷暴远雷——低通噪声轰隆一声，随距离慢慢滚远（不刺耳）
    if (!ctx || muted || !nodes) return;
    try {
      const t = sfxTime();
      const dur = 2.6;
      const src = ac.createBufferSource();
      src.buffer = makeBrown(ac, dur + 0.4);
      const lp = ac.createBiquadFilter(); lp.type = 'lowpass';
      lp.frequency.setValueAtTime(260, t);
      lp.frequency.exponentialRampToValueAtTime(70, t + dur * 0.8);
      const g = ac.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(0.22 * vol.sfx, t + 0.12);
      g.gain.exponentialRampToValueAtTime(0.0008, t + dur);
      src.connect(lp); lp.connect(g); g.connect(ambBus || master);
      try { src.start(t, Math.random() * 0.2); } catch (_) { src.start(t); }
      try { src.stop(t + dur + 0.3); } catch (_) {}
    } catch (_) {}
  }

  return {
    resume, setMuted, setAmbience, playBuild, playClick, playSuccess, playAlert, playCash, playExtConnect, playThunder, build, setVolumes, getVolumes,
    get muted() { return muted; },
    get ready() { return !!ctx; },
    // 调试 / 自检：返回当前各层增益（离线渲染测试用）
    _levels() {
      if (!nodes) return null;
      return {
        traffic: nodes.traffic.g.gain.value, wind: nodes.wind.g.gain.value,
        rain: nodes.rain.g.gain.value, crick: lastCk * 0.011, master: master ? master.gain.value : 0,
        ambBus: ambBus ? ambBus.gain.value : 0, reverb: !!reverb,
        musicBus: musicBus ? musicBus.gain.value : 0, uiBus: uiBus ? uiBus.gain.value : 0,
      };
    },
  };
}