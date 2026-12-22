// 程序化音效：全部用 Web Audio 实时合成，不需要任何音频文件
// 层次：白天鸟鸣 / 夜晚虫鸣 / 车流底噪 / 风声 / 雨声 / 施工放置音
export function createAudio() {
  let ctx = null, master = null, muted = false;
  let nodes = null;
  let ambAcc = 9;

  function build() {
    if (ctx) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    try {
      ctx = new AC();
    } catch (_) { ctx = null; return; }
    master = ctx.createGain();
    master.gain.value = muted ? 0 : 0.55;
    master.connect(ctx.destination);
    // 一段 2 秒白噪声循环，各层用不同滤波器塑形
    const buf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    const mkNoise = (type, freq, q) => {
      const src = ctx.createBufferSource(); src.buffer = buf; src.loop = true;
      const f = ctx.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q;
      const g = ctx.createGain(); g.gain.value = 0;
      src.connect(f); f.connect(g); g.connect(master); src.start();
      return { g, f };
    };
    const traffic = mkNoise('lowpass', 380, 0.6);
    const rain = mkNoise('bandpass', 2300, 0.45);
    const wind = mkNoise('bandpass', 520, 1.1);
    // 虫鸣：高频正弦 + 颤音调幅
    const crick = ctx.createOscillator(); crick.type = 'sine'; crick.frequency.value = 4300;
    const cg = ctx.createGain(); cg.gain.value = 0;
    const trem = ctx.createOscillator(); trem.frequency.value = 27;
    const tremG = ctx.createGain(); tremG.gain.value = 0.5;
    crick.connect(cg); trem.connect(tremG); tremG.connect(cg.gain); cg.connect(master);
    crick.start(); trem.start();
    nodes = { traffic, rain, wind, crickG: cg };
  }

  function resume() {
    build();
    if (ctx && ctx.state === 'suspended') ctx.resume().catch(() => {});
  }
  function setMuted(m) {
    muted = !!m;
    if (master) master.gain.setTargetAtTime(muted ? 0 : 0.55, ctx.currentTime, 0.08);
  }
  function chirp(v) {
    if (!ctx) return;
    try {
      const o = ctx.createOscillator(), g = ctx.createGain();
      const t = ctx.currentTime;
      const f0 = 2300 + Math.random() * 1400;
      o.type = 'sine';
      o.frequency.setValueAtTime(f0, t);
      o.frequency.exponentialRampToValueAtTime(f0 * (1.15 + Math.random() * 0.2), t + 0.07);
      o.frequency.exponentialRampToValueAtTime(f0 * 0.92, t + 0.15);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(0.045 * v, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0006, t + 0.17);
      o.connect(g); g.connect(master);
      o.start(t); o.stop(t + 0.2);
    } catch (_) {}
  }
  // 每秒左右调用一次，平滑更新各层音量；amb = { dayF, nightF, rainF, traffic }
  function setAmbience(amb) {
    if (!ctx || !nodes || muted) return;
    ambAcc += 1;
    if (ambAcc < 1.2) return;
    ambAcc = 0;
    const t = ctx.currentTime;
    const dayF = amb.dayF || 0, nightF = amb.nightF || 0, rainF = amb.rainF || 0, traffic = amb.traffic || 0.3;
    const ramp = (p, v) => { try { p.setTargetAtTime(v, t, 0.5); } catch (_) { p.value = v; } };
    ramp(nodes.traffic.g.gain, (0.04 + 0.2 * traffic) * (1 + rainF * 0.35));
    ramp(nodes.traffic.f.frequency, 330 + 260 * traffic);
    ramp(nodes.rain.g.gain, 0.26 * rainF);
    ramp(nodes.wind.g.gain, 0.03 + 0.02 * Math.abs(Math.sin(t * 0.23)));
    ramp(nodes.crickG.gain, 0.02 * nightF * (1 - rainF));
    if (dayF > 0.3 && rainF < 0.3 && Math.random() < 0.4) chirp(dayF * (1 - rainF));
  }
  function playBuild() {
    if (!ctx || muted) return;
    try {
      const t = ctx.currentTime;
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.type = 'triangle';
      o.frequency.setValueAtTime(150, t);
      o.frequency.exponentialRampToValueAtTime(52, t + 0.12);
      g.gain.setValueAtTime(0.12, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.16);
      o.connect(g); g.connect(master);
      o.start(t); o.stop(t + 0.18);
    } catch (_) {}
  }
  return {
    resume, setMuted, setAmbience, playBuild,
    get muted() { return muted; },
    get ready() { return !!ctx; },
  };
}