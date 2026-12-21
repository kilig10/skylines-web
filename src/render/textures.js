import * as THREE from 'three';

// 确定性随机数（同一 seed 每次生成同样的贴图/造型）
export function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function canvasTex(w, h, draw, { repeat = false, anisotropy = 8 } = {}) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d');
  draw(g, w, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  if (repeat) {
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = anisotropy;
  }
  t.needsUpdate = true;
  return t;
}

export function makeGrassTexture() {
  return canvasTex(512, 512, (g, w, h) => {
    g.fillStyle = '#6f9d54';
    g.fillRect(0, 0, w, h);
    const rnd = mulberry32(7);
    // 大块深浅斑
    for (let i = 0; i < 46; i++) {
      const x = rnd() * w, y = rnd() * h, r = 24 + rnd() * 60;
      const grd = g.createRadialGradient(x, y, 0, x, y, r);
      const dark = rnd() < 0.5;
      grd.addColorStop(0, dark ? 'rgba(78,112,58,0.28)' : 'rgba(152,186,105,0.22)');
      grd.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = grd;
      g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill();
    }
    // 细碎草点
    for (let i = 0; i < 14000; i++) {
      const x = rnd() * w, y = rnd() * h, s = 1 + rnd() * 2.2;
      g.fillStyle = rnd() < 0.5 ? `rgba(52,86,40,${0.06 + rnd() * 0.12})` : `rgba(150,188,104,${0.05 + rnd() * 0.12})`;
      g.fillRect(x, y, s, s * (0.8 + rnd()));
    }
    // 很淡的格子边界，方便规划时辨认
    g.strokeStyle = 'rgba(38,66,32,0.14)';
    g.lineWidth = 2;
    g.strokeRect(1, 1, w - 2, h - 2);
  }, { repeat: true, anisotropy: 8 });
}

export function makeAsphaltTexture() {
  return canvasTex(256, 256, (g, w, h) => {
    g.fillStyle = '#3c4047';
    g.fillRect(0, 0, w, h);
    const rnd = mulberry32(21);
    for (let i = 0; i < 6000; i++) {
      const x = rnd() * w, y = rnd() * h;
      g.fillStyle = rnd() < 0.5 ? `rgba(20,22,26,${0.08 + rnd() * 0.16})` : `rgba(130,136,145,${0.05 + rnd() * 0.10})`;
      g.fillRect(x, y, 1 + rnd() * 1.6, 1 + rnd() * 1.6);
    }
    // 补丁与轮迹
    for (let i = 0; i < 4; i++) {
      const x = rnd() * w, y = rnd() * h;
      g.fillStyle = `rgba(0,0,0,${0.06 + rnd() * 0.06})`;
      g.fillRect(x, y, 30 + rnd() * 60, 18 + rnd() * 40);
    }
    g.strokeStyle = 'rgba(15,16,18,0.35)';
    g.lineWidth = 1.5;
    for (let i = 0; i < 3; i++) {
      g.beginPath();
      let x = rnd() * w, y = rnd() * h;
      g.moveTo(x, y);
      for (let k = 0; k < 5; k++) { x += (rnd() - 0.5) * 60; y += 10 + rnd() * 30; g.lineTo(x, y); }
      g.stroke();
    }
  }, { repeat: true, anisotropy: 8 });
}

// 河面法线贴图：几组不同方向的波叠加，滚动 offset 就有流动的水纹
export function makeWaterNormalTexture() {
  const S = 128;
  const data = new Uint8Array(S * S * 4);
  const height = (x, y) =>
    Math.sin(x * 0.11 + y * 0.045) +
    0.6 * Math.sin(x * 0.05 - y * 0.16 + 1.3) +
    0.45 * Math.sin((x + y) * 0.21 + 0.5) +
    0.3 * Math.sin(x * 0.31 - y * 0.27);
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const dx = height(x + 1, y) - height(x - 1, y);
      const dy = height(x, y + 1) - height(x, y - 1);
      const nx = -dx * 1.4, ny = -dy * 1.4, nz = 1;
      const l = Math.hypot(nx, ny, nz);
      const i = (y * S + x) * 4;
      data[i] = Math.round(((nx / l) * 0.5 + 0.5) * 255);
      data[i + 1] = Math.round(((ny / l) * 0.5 + 0.5) * 255);
      data[i + 2] = Math.round(((nz / l) * 0.5 + 0.5) * 255);
      data[i + 3] = 255;
    }
  }
  const t = new THREE.DataTexture(data, S, S, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.needsUpdate = true;
  return t;
}

// 缺电 ⚡ / 缺水 💧 / 缺污水 🚽 / 缺垃圾 🗑️ 的提示图标（带圆形底，远看也醒目）
const ICON_STYLE = {
  power: { bg: 'rgba(34,40,54,0.94)', ring: '#ffd23f', glyph: '⚡' },
  water: { bg: 'rgba(240,248,255,0.96)', ring: '#2a8fe0', glyph: '💧' },
  sewage: { bg: 'rgba(52,38,24,0.94)', ring: '#c98a2e', glyph: '🚽' },
  garbage: { bg: 'rgba(30,48,36,0.94)', ring: '#5ed47a', glyph: '🗑️' },
};
export function makeIconTexture(kind) {
  const st = ICON_STYLE[kind] || ICON_STYLE.power;
  return canvasTex(96, 96, (g, w, h) => {
    const cx = w / 2, cy = h / 2;
    g.beginPath(); g.arc(cx, cy, 42, 0, Math.PI * 2);
    g.fillStyle = st.bg;
    g.fill();
    g.lineWidth = 5; g.strokeStyle = st.ring; g.stroke();
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.font = '50px "Segoe UI Emoji", "Apple Color Emoji", "Noto Color Emoji", sans-serif';
    g.fillStyle = '#ffffff';
    g.fillText(st.glyph, cx, cy + 3);
  });
}

// 单行道箭头贴图（箭头朝上，对应贴到路面上朝 -Z 的方向）
export function makeArrowTexture() {
  const t = canvasTex(64, 128, (g, w, h) => {
    g.clearRect(0, 0, w, h);
    g.fillStyle = 'rgba(240,240,235,0.92)';
    g.beginPath();
    g.moveTo(w * 0.5, h * 0.08);
    g.lineTo(w * 0.9, h * 0.48);
    g.lineTo(w * 0.66, h * 0.48);
    g.lineTo(w * 0.66, h * 0.92);
    g.lineTo(w * 0.34, h * 0.92);
    g.lineTo(w * 0.34, h * 0.48);
    g.lineTo(w * 0.1, h * 0.48);
    g.closePath();
    g.fill();
  });
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  return t;
}

// 建筑用的小贴图：玻璃幕墙 / 工业屋顶等噪点（可选，用于墙面质感）
export function makeNoiseTexture(base = '#ffffff', strength = 0.06, seed = 5) {
  return canvasTex(128, 128, (g, w, h) => {
    g.fillStyle = base;
    g.fillRect(0, 0, w, h);
    const rnd = mulberry32(seed);
    for (let i = 0; i < 2200; i++) {
      const v = rnd() < 0.5 ? 0 : 255;
      g.fillStyle = `rgba(${v},${v},${v},${rnd() * strength})`;
      g.fillRect(rnd() * w, rnd() * h, 1 + rnd() * 3, 1 + rnd() * 2);
    }
  }, { repeat: true, anisotropy: 4 });
}

export function makeConcreteTexture() {
  return canvasTex(128, 128, (g, w, h) => {
    g.fillStyle = '#b9b6ae';
    g.fillRect(0, 0, w, h);
    const rnd = mulberry32(33);
    for (let i = 0; i < 1400; i++) {
      g.fillStyle = rnd() < 0.5 ? `rgba(60,60,60,${rnd() * 0.08})` : `rgba(255,255,255,${rnd() * 0.08})`;
      g.fillRect(rnd() * w, rnd() * h, 1 + rnd() * 2, 1 + rnd() * 2);
    }
    // 铺砖缝
    g.strokeStyle = 'rgba(70,68,62,0.35)';
    g.lineWidth = 2;
    for (let x = 0; x <= w; x += 32) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, h); g.stroke(); }
    for (let y = 0; y <= h; y += 32) { g.beginPath(); g.moveTo(0, y); g.lineTo(w, y); g.stroke(); }
  }, { repeat: true, anisotropy: 8 });
}