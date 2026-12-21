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