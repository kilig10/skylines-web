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

// 草地：多尺度色斑 + 细碎草叶笔触，低饱和的自然绿
export function makeGrassTexture() {
  // v2.0：1024 光栅 + 2× 逻辑缩放（布局坐标仍按 512 写，细节翻倍：草叶边缘更清晰）
  return canvasTex(1024, 1024, (g, w, h) => {
    g.scale(1024 / 512, 1024 / 512); w = 512; h = 512;
    g.fillStyle = '#6d8f55';
    g.fillRect(0, 0, w, h);
    const rnd = mulberry32(7);
    // 大块干湿/明暗斑（四方向回绕，避免接缝）
    for (let i = 0; i < 70; i++) {
      const x = rnd() * w, y = rnd() * h, r = 22 + rnd() * 64;
      const dark = rnd() < 0.52;
      const col = dark ? [70, 100, 56] : [150, 168, 92];
      for (const [ox, oy] of [[0, 0], [w, 0], [-w, 0], [0, h], [0, -h]]) {
        const grd = g.createRadialGradient(x + ox, y + oy, 0, x + ox, y + oy, r);
        grd.addColorStop(0, `rgba(${col[0]},${col[1]},${col[2]},${dark ? 0.26 : 0.2})`);
        grd.addColorStop(1, 'rgba(0,0,0,0)');
        g.fillStyle = grd;
        g.beginPath(); g.arc(x + ox, y + oy, r, 0, Math.PI * 2); g.fill();
      }
    }
    // 细碎草点与草叶笔触
    for (let i = 0; i < 16000; i++) {
      const x = rnd() * w, y = rnd() * h;
      const s = 0.8 + rnd() * 1.8;
      const light = rnd() < 0.5;
      g.fillStyle = light
        ? `rgba(156,186,108,${0.05 + rnd() * 0.11})`
        : `rgba(50,80,42,${0.05 + rnd() * 0.12})`;
      g.fillRect(x, y, s, s * (0.9 + rnd() * 2.2));
    }
    // 草叶短划线（略带角度）
    g.lineWidth = 1;
    for (let i = 0; i < 5200; i++) {
      const x = rnd() * w, y = rnd() * h;
      const a = (rnd() - 0.5) * 1.4, len = 2 + rnd() * 4;
      g.strokeStyle = rnd() < 0.45
        ? `rgba(168,196,112,${0.10 + rnd() * 0.16})`
        : `rgba(42,72,38,${0.08 + rnd() * 0.14})`;
      g.beginPath(); g.moveTo(x, y); g.lineTo(x + Math.sin(a) * len, y - Math.cos(a) * len); g.stroke();
    }
  }, { repeat: true, anisotropy: 8 });
}

// 草地法线贴图：周期函数叠加做可平铺的高度场
export function makeGrassNormalTexture() {
  const S = 512; // v2.0：256 → 512，近景草地法线更细腻
  const data = new Uint8Array(S * S * 4);
  const T = Math.PI * 2;
  const c1 = T / S;
  const hgt = (x, y) =>
    Math.sin(x * c1 * 3 + Math.sin(y * c1 * 2) * 1.2) * 0.5 +
    Math.sin(y * c1 * 5 + Math.cos(x * c1 * 3) * 1.1) * 0.35 +
    Math.sin((x + y) * c1 * 9 + 0.7) * 0.22 +
    Math.sin((x - y * 2) * c1 * 13 + 1.9) * 0.12 +
    Math.sin(x * c1 * 23 + y * c1 * 17) * 0.08;
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const dx = hgt(x + 1, y) - hgt(x - 1, y);
      const dy = hgt(x, y + 1) - hgt(x, y - 1);
      const nx = -dx * 2.2, ny = -dy * 2.2, nz = 1;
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

// 沥青：均匀的骨料颗粒 + 轻微补丁与细裂纹，低对比避免逐格重复显眼
export function makeAsphaltTexture() {
  // v2.0：1024 光栅（2× 逻辑缩放），骨料颗粒 / 裂纹 / 磨损更锐利
  return canvasTex(1024, 1024, (g, w, h) => {
    g.scale(1024 / 512, 1024 / 512); w = 512; h = 512;
    g.fillStyle = '#34373d';
    g.fillRect(0, 0, w, h);
    const rnd = mulberry32(21);
    // 大块色差（回绕）
    for (let i = 0; i < 26; i++) {
      const x = rnd() * w, y = rnd() * h, r = 40 + rnd() * 90;
      const grd = g.createRadialGradient(x, y, 0, x, y, r);
      const dark = rnd() < 0.5;
      grd.addColorStop(0, dark ? 'rgba(18,20,24,0.16)' : 'rgba(120,126,136,0.10)');
      grd.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = grd;
      g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill();
    }
    // 骨料颗粒
    for (let i = 0; i < 26000; i++) {
      const x = rnd() * w, y = rnd() * h;
      const s = 0.8 + rnd() * 1.6;
      g.fillStyle = rnd() < 0.55
        ? `rgba(16,18,22,${0.1 + rnd() * 0.2})`
        : `rgba(150,156,166,${0.05 + rnd() * 0.12})`;
      g.fillRect(x, y, s, s);
    }
    // v1.8 路面磨损：轮迹带（纵向两条被磨亮的行车轨迹 + 中央油渍带）
    const wear = (cx, width, alpha) => {
      const grd = g.createLinearGradient(cx - width, 0, cx + width, 0);
      grd.addColorStop(0, 'rgba(0,0,0,0)');
      grd.addColorStop(0.5, `rgba(0,0,0,${alpha})`);
      grd.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = grd;
      g.fillRect(cx - width, 0, width * 2, h);
    };
    for (const cx of [w * 0.27, w * 0.73]) {
      g.save(); g.globalCompositeOperation = 'source-over';
      const grd = g.createLinearGradient(cx - 34, 0, cx + 34, 0);
      grd.addColorStop(0, 'rgba(0,0,0,0)'); grd.addColorStop(0.5, 'rgba(150,156,168,0.10)'); grd.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = grd; g.fillRect(cx - 34, 0, 68, h);
      g.restore();
      wear(cx - 26, 8, 0.22); wear(cx + 26, 8, 0.22); // 轮胎磨痕两侧更暗
    }
    for (const v of [0, 1]) wear(w * 0.5, 38, 0.14); // 车行道中央滴油变暗
    // 油渍斑
    for (let i = 0; i < 14; i++) {
      const x = w * (0.3 + rnd() * 0.4), y = rnd() * h, r = 5 + rnd() * 13;
      const grd = g.createRadialGradient(x, y, 0, x, y, r);
      grd.addColorStop(0, `rgba(8,9,11,${0.22 + rnd() * 0.16})`);
      grd.addColorStop(1, 'rgba(8,9,11,0)');
      g.fillStyle = grd; g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill();
    }
    // 细裂纹（分叉）
    for (let i = 0; i < 9; i++) {
      g.strokeStyle = `rgba(12,13,15,${0.3 + rnd() * 0.25})`;
      g.lineWidth = 0.8 + rnd() * 1.1;
      let x = rnd() * w, y = rnd() * h;
      g.beginPath(); g.moveTo(x, y);
      const steps = 6 + (rnd() * 6 | 0);
      for (let k = 0; k < steps; k++) {
        const nx = x + (rnd() - 0.5) * 40, ny = y + 10 + rnd() * 26;
        g.lineTo(nx, ny);
        if (rnd() < 0.22) { // 分叉
          const bx = nx + (rnd() - 0.5) * 30, by = ny + 14 + rnd() * 20;
          g.lineTo(bx, by); g.moveTo(nx, ny);
        }
        x = nx; y = ny;
      }
      g.stroke();
    }
    // 修补补丁：深色沥青块 + 接缝描边
    for (let i = 0; i < 4; i++) {
      const px = rnd() * (w - 120), py = rnd() * (h - 90), pw = 50 + rnd() * 70, ph = 30 + rnd() * 44;
      g.fillStyle = `rgba(22,24,28,${0.22 + rnd() * 0.12})`;
      g.fillRect(px, py, pw, ph);
      g.strokeStyle = 'rgba(10,11,13,0.4)'; g.lineWidth = 1.4;
      g.strokeRect(px + 0.5, py + 0.5, pw - 1, ph - 1);
    }
    // 柏油封缝（弯曲的黑色焦油线）
    g.strokeStyle = 'rgba(10,10,12,0.5)';
    for (let i = 0; i < 3; i++) {
      g.lineWidth = 2 + rnd() * 1.6;
      let x = rnd() * w, y = 0;
      g.beginPath(); g.moveTo(x, y);
      while (y < h) { y += 30 + rnd() * 40; x += (rnd() - 0.5) * 30; g.lineTo(x, y); }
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

// 屋面瓦片：灰度底（由顶点色染色），横向成排、错缝铺贴，带瓦片下沿阴影与明暗差
export function makeRoofTileTexture() {
  // v2.0：512 光栅（2× 逻辑缩放），瓦片边缘与阴影更干净
  return canvasTex(512, 512, (g, w, h) => {
    g.scale(512 / 256, 512 / 256); w = 256; h = 256;
    g.fillStyle = '#d9d9d9';
    g.fillRect(0, 0, w, h);
    const rnd = mulberry32(91);
    const rowH = 32, tileW = 32;
    for (let r = 0; r < h / rowH; r++) {
      const off = (r % 2) * (tileW / 2);
      for (let c = -1; c < w / tileW + 1; c++) {
        const x = c * tileW + off, y = r * rowH;
        const v = 200 + Math.floor((rnd() - 0.5) * 46);
        g.fillStyle = `rgb(${v},${v},${v})`;
        g.fillRect(x + 1, y, tileW - 2, rowH - 2);
        // 左缘受光、右缘略暗，形成瓦片微立体
        const grd = g.createLinearGradient(x, 0, x + tileW, 0);
        grd.addColorStop(0, 'rgba(255,255,255,0.14)');
        grd.addColorStop(0.5, 'rgba(255,255,255,0)');
        grd.addColorStop(1, 'rgba(0,0,0,0.14)');
        g.fillStyle = grd; g.fillRect(x, y, tileW, rowH - 2);
        // 每排瓦片的下沿阴影
        g.fillStyle = 'rgba(0,0,0,0.34)';
        g.fillRect(x, y + rowH - 4, tileW, 4);
        g.fillStyle = 'rgba(255,255,255,0.22)';
        g.fillRect(x, y, tileW, 2);
      }
    }
    // 风化污渍
    for (let i = 0; i < 500; i++) {
      g.fillStyle = rnd() < 0.5 ? `rgba(0,0,0,${rnd() * 0.07})` : `rgba(255,255,255,${rnd() * 0.06})`;
      g.fillRect(rnd() * w, rnd() * h, 1 + rnd() * 3, 1 + rnd() * 6);
    }
  }, { repeat: true, anisotropy: 8 });
}

// 建筑用的小贴图：噪点（可选，用于墙面质感）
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

// 混凝土 / 人行道铺砖
export function makeConcreteTexture() {
  // v2.0：512 光栅（2× 逻辑缩放），人行道铺砖缝与颗粒更清晰
  return canvasTex(512, 512, (g, w, h) => {
    g.scale(512 / 256, 512 / 256); w = 256; h = 256;
    g.fillStyle = '#bcb8ae';
    g.fillRect(0, 0, w, h);
    const rnd = mulberry32(33);
    // 每块砖轻微色差
    const step = 64;
    for (let y = 0; y < h; y += step) {
      for (let x = 0; x < w; x += step) {
        const v = Math.floor((rnd() - 0.5) * 16);
        g.fillStyle = `rgba(${v > 0 ? 255 : 0},${v > 0 ? 255 : 0},${v > 0 ? 255 : 0},${Math.abs(v) / 190})`;
        g.fillRect(x, y, step, step);
      }
    }
    for (let i = 0; i < 4200; i++) {
      g.fillStyle = rnd() < 0.5 ? `rgba(50,50,46,${rnd() * 0.10})` : `rgba(255,255,250,${rnd() * 0.10})`;
      g.fillRect(rnd() * w, rnd() * h, 1 + rnd() * 2, 1 + rnd() * 2);
    }
    // 铺砖缝：砖缝灰色 + 靠上高光
    for (let p = 0; p <= w; p += step) {
      g.fillStyle = 'rgba(74,72,66,0.55)';
      g.fillRect(p - 1.5, 0, 3, h);
      g.fillRect(0, p - 1.5, w, 3);
      g.fillStyle = 'rgba(255,255,250,0.20)';
      g.fillRect(p + 1.5, 0, 1.5, h);
      g.fillRect(0, p + 1.5, w, 1.5);
    }
  }, { repeat: true, anisotropy: 8 });
}