import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { canvasTex, mulberry32 } from './textures.js';

// ---------------------------------------------------------------------------
// 几何小工具（全部带顶点色，合并成一个 trim 几何体，共用一份材质）
// ---------------------------------------------------------------------------
function colored(geo, hex) {
  if (geo.index) geo = geo.toNonIndexed();
  const c = new THREE.Color(hex);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

function box(w, h, d, x, y, z, hex) {
  const g = new THREE.BoxGeometry(w, h, d);
  g.translate(x, y, z);
  return colored(g, hex);
}

function cyl(rTop, rBot, h, seg, x, y, z, hex) {
  const g = new THREE.CylinderGeometry(rTop, rBot, h, seg);
  g.translate(x, y, z);
  return colored(g, hex);
}

// 双坡屋顶（山墙），原点在底面中心
function gable(w, d, rh, hex, ox = 0, oy = 0, oz = 0) {
  const hw = w / 2, hd = d / 2;
  const raw = [
    -hw, 0, -hd, hw, 0, -hd, hw, rh, 0,
    -hw, 0, -hd, hw, rh, 0, -hw, rh, 0,
    -hw, 0, hd, -hw, rh, 0, hw, rh, 0,
    -hw, 0, hd, hw, rh, 0, hw, 0, hd,
    -hw, 0, -hd, -hw, rh, 0, -hw, 0, hd,
    hw, 0, -hd, hw, 0, hd, hw, rh, 0,
  ];
  const pos = new Float32Array(raw.length);
  for (let i = 0; i < raw.length; i += 3) {
    pos[i] = raw[i] + ox; pos[i + 1] = raw[i + 1] + oy; pos[i + 2] = raw[i + 2] + oz;
  }
  const uv = new Float32Array((raw.length / 3) * 2);
  for (let i = 0, k = 0; i < raw.length; i += 3, k += 2) {
    uv[k] = (raw[i] + hw) / w;
    uv[k + 1] = raw[i + 1] / Math.max(rh, 0.01);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.computeVertexNormals();
  return colored(geo, hex);
}

// ---------------------------------------------------------------------------
// 成对立面贴图：主贴图（白天颜色）+ 自发光贴图（夜晚亮灯窗户）
// ---------------------------------------------------------------------------
function canvasPair(W, H, draw) {
  const c1 = document.createElement('canvas'); c1.width = W; c1.height = H;
  const c2 = document.createElement('canvas'); c2.width = W; c2.height = H;
  const g = c1.getContext('2d');
  const e = c2.getContext('2d');
  e.fillStyle = '#000';
  e.fillRect(0, 0, W, H);
  draw(g, e, W, H);
  const map = new THREE.CanvasTexture(c1);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 8;
  map.needsUpdate = true;
  const emissiveMap = new THREE.CanvasTexture(c2);
  emissiveMap.colorSpace = THREE.SRGBColorSpace;
  emissiveMap.anisotropy = 8;
  emissiveMap.needsUpdate = true;
  return { map, emissiveMap };
}

// 夜晚亮灯：暖光或冷白办公室灯
function litWindow(e, x, y, w, h, rnd, cool = false) {
  const grd = e.createLinearGradient(0, y, 0, y + h);
  if (cool) { grd.addColorStop(0, '#eef3ff'); grd.addColorStop(1, '#a9bce0'); }
  else {
    const warm = rnd();
    grd.addColorStop(0, warm < 0.5 ? '#ffe3a8' : '#ffd28a');
    grd.addColorStop(1, warm < 0.5 ? '#c7934f' : '#a6763c');
  }
  e.fillStyle = grd;
  e.fillRect(x, y, w, h);
  // 窗框遮罩
  e.fillStyle = '#000';
  e.fillRect(x + w / 2 - 1, y, 2, h);
}

function paintResidential(rnd, floors, bays, level) {
  const W = 256, H = 512;
  return canvasPair(W, H, (g, e) => {
    const palettes = [
      ['#d8c9b0', '#b7a488'], ['#cbb79c', '#a89377'], ['#e3d8c6', '#c2b49e'],
      ['#c9b7a3', '#a58f78'], ['#bfae9a', '#9e8871'], ['#d3c3ae', '#b09a82'],
      ['#e0d3bd', '#bcab90'], ['#c2ad9b', '#9c8574'], ['#d6c2ae', '#b39a86'],
      ['#d9cfc0', '#b3a691'], ['#c6b19b', '#9f866f'],
    ];
    const [wall, trim] = palettes[Math.floor(rnd() * palettes.length)];
    g.fillStyle = wall; g.fillRect(0, 0, W, H);
    // 墙面细噪点与色斑
    for (let i = 0; i < 1400; i++) {
      g.fillStyle = rnd() < 0.5 ? `rgba(255,255,255,${0.02 + rnd() * 0.04})` : `rgba(0,0,0,${0.015 + rnd() * 0.035})`;
      g.fillRect(rnd() * W, rnd() * H, 1 + rnd() * 3, 1 + rnd() * 7);
    }
    for (let i = 0; i < 12; i++) {
      const x = rnd() * W, y = rnd() * H * 0.6, hh = 30 + rnd() * 110;
      const grd = g.createLinearGradient(0, y, 0, y + hh);
      grd.addColorStop(0, 'rgba(60,50,40,0.10)');
      grd.addColorStop(1, 'rgba(60,50,40,0)');
      g.fillStyle = grd; g.fillRect(x, y, 2 + rnd() * 4, hh);
    }
    for (let b = 1; b < bays; b++) {
      g.fillStyle = 'rgba(0,0,0,0.05)';
      g.fillRect(b * (W / bays) - 1, 0, 2, H);
    }
    const fh = H / floors, bw = W / bays;
    const doorBay = floors % bays;
    for (let f = 0; f < floors; f++) {
      const y0 = H - (f + 1) * fh;
      g.fillStyle = trim; g.fillRect(0, y0 + fh - 4, W, 4);
      for (let b = 0; b < bays; b++) {
        const cx = b * bw + bw / 2;
        if (f === 0 && b === doorBay) {
          const dw = bw * 0.34, dh = fh * 0.72;
          g.fillStyle = '#4c3a2a'; g.fillRect(cx - dw / 2 - 3, y0 + fh - dh - 3, dw + 6, dh + 3);
          g.fillStyle = '#6b4f37'; g.fillRect(cx - dw / 2, y0 + fh - dh, dw, dh);
          g.fillStyle = '#8fb3d6'; g.fillRect(cx - dw / 2 + 4, y0 + fh - dh + 5, dw - 8, dh * 0.42);
          g.fillStyle = '#d8c48c'; g.fillRect(cx + dw / 2 - 7, y0 + fh - dh * 0.5, 3, 3);
          // 门厅灯
          const grd = e.createLinearGradient(0, y0, 0, y0 + fh * 0.3);
          grd.addColorStop(0, '#ffe2a0'); grd.addColorStop(1, '#3a2a14');
          e.fillStyle = grd; e.fillRect(cx - bw * 0.2, y0 + 2, bw * 0.4, fh * 0.22);
          continue;
        }
        const ww = bw * (0.42 + rnd() * 0.08), wh = fh * 0.5;
        const wx = cx - ww / 2, wy = y0 + fh * 0.17;
        g.fillStyle = '#f0ede6'; g.fillRect(wx - 3, wy - 3, ww + 6, wh + 6);
        g.fillStyle = '#d2cabb'; g.fillRect(wx - 6, wy + wh + 4, ww + 12, 4);
        const grd = g.createLinearGradient(0, wy, 0, wy + wh);
        if (rnd() < 0.12) { grd.addColorStop(0, '#f4e4b4'); grd.addColorStop(1, '#c8aa6c'); }
        else { grd.addColorStop(0, '#aecbe8'); grd.addColorStop(0.55, '#7193b3'); grd.addColorStop(1, '#4c6987'); }
        g.fillStyle = grd; g.fillRect(wx, wy, ww, wh);
        g.fillStyle = '#f0ede6'; g.fillRect(wx + ww / 2 - 1, wy, 2, wh);
        if (rnd() < 0.5) { g.fillStyle = 'rgba(238,231,214,0.8)'; g.fillRect(wx + 1, wy + 1, ww * (0.2 + rnd() * 0.28), wh - 2); }
        // 夜晚亮灯概率
        if (rnd() < 0.46) {
          litWindow(e, wx, wy, ww, wh, rnd, false);
          if (rnd() < 0.5) { e.fillStyle = 'rgba(0,0,0,0.55)'; e.fillRect(wx, wy + wh * (0.55 + rnd() * 0.3), ww, wh); }
        }
        if (f >= 1 && rnd() < (level >= 2 ? 0.6 : 0.4)) {
          const bwid = bw * 0.88, bh = fh * 0.28;
          const slabY = y0 + fh - 3;
          g.fillStyle = '#dcd7cd'; g.fillRect(cx - bwid / 2, slabY, bwid, 5);
          g.fillStyle = 'rgba(160,185,210,0.45)'; g.fillRect(cx - bwid / 2 + 2, slabY - bh + 2, bwid - 4, bh - 2);
          g.strokeStyle = '#6f757c'; g.lineWidth = 2; g.strokeRect(cx - bwid / 2, slabY - bh, bwid, bh);
          for (let k = 1; k < 4; k++) {
            g.beginPath(); g.moveTo(cx - bwid / 2 + (bwid * k) / 4, slabY - bh); g.lineTo(cx - bwid / 2 + (bwid * k) / 4, slabY); g.stroke();
          }
        }
      }
    }
    g.fillStyle = trim; g.fillRect(0, 0, W, 6);
    g.fillStyle = 'rgba(70,60,50,0.35)'; g.fillRect(0, H - 8, W, 8);
  });
}

function paintCommercial(rnd, floors, bays, level) {
  const W = 256, H = 512;
  return canvasPair(W, H, (g, e) => {
    if (level === 1) {
      const pal = [['#d8d2c6', '#b3aa99'], ['#cfd3d8', '#9aa3ad'], ['#e0d5c4', '#b9a88e'], ['#c9c0b4', '#a3968a'], ['#d5cdbf', '#ada18c']][Math.floor(rnd() * 5)];
      const wall = pal[0], trim = pal[1];
      g.fillStyle = wall; g.fillRect(0, 0, W, H);
      for (let i = 0; i < 800; i++) {
        g.fillStyle = rnd() < 0.5 ? `rgba(255,255,255,${rnd() * 0.05})` : `rgba(0,0,0,${rnd() * 0.05})`;
        g.fillRect(rnd() * W, rnd() * H, 1 + rnd() * 2, 1 + rnd() * 5);
      }
      const fh = H / floors;
      const gy = H - fh;
      g.fillStyle = '#484d54'; g.fillRect(0, gy, W, fh);
      e.fillStyle = '#40372a'; e.fillRect(0, gy, W, fh);
      const n = 3, sw = W / n;
      for (let i = 0; i < n; i++) {
        const x = i * sw + 8, w = sw - 16, y = gy + fh * 0.18, h = fh * 0.6;
        const grd = g.createLinearGradient(0, y, 0, y + h);
        grd.addColorStop(0, '#c3dcee'); grd.addColorStop(0.5, '#82a3c1'); grd.addColorStop(1, '#48627e');
        g.fillStyle = grd; g.fillRect(x, y, w, h);
        if (rnd() < 0.65) { g.fillStyle = 'rgba(246,216,150,0.4)'; g.fillRect(x + 3, y + h * 0.42, w - 6, h * 0.55); }
        g.strokeStyle = '#2b3037'; g.lineWidth = 3; g.strokeRect(x, y, w, h);
        // 店面夜晚几乎全亮
        litWindow(e, x + 1, y + 1, w - 2, h - 2, rnd, rnd() < 0.3);
      }
      const awn = ['#b0413e', '#2f6b4f', '#2f5a8a', '#b07a2a', '#5a4d7a'][Math.floor(rnd() * 5)];
      g.fillStyle = awn; g.fillRect(0, gy + fh * 0.07, W, fh * 0.1);
      g.fillStyle = 'rgba(255,255,255,0.28)';
      for (let x = 0; x < W; x += 18) g.fillRect(x, gy + fh * 0.07, 9, fh * 0.1);
      for (let f = 1; f < floors; f++) {
        const y0 = H - (f + 1) * fh;
        g.fillStyle = trim; g.fillRect(0, y0 + fh - 4, W, 4);
        for (let b = 0; b < bays; b++) {
          const bw = W / bays, cx = b * bw + bw / 2, ww = bw * 0.56, wh = fh * 0.48;
          const wx = cx - ww / 2, wy = y0 + fh * 0.22;
          g.fillStyle = '#e9e7e0'; g.fillRect(wx - 3, wy - 3, ww + 6, wh + 6);
          const grd = g.createLinearGradient(0, wy, 0, wy + wh);
          grd.addColorStop(0, '#abc8e2'); grd.addColorStop(1, '#557390');
          g.fillStyle = grd; g.fillRect(wx, wy, ww, wh);
          g.fillStyle = '#e9e7e0'; g.fillRect(wx + ww / 2 - 1, wy, 2, wh);
          if (rnd() < 0.5) litWindow(e, wx, wy, ww, wh, rnd, rnd() < 0.5);
        }
      }
      g.fillStyle = trim; g.fillRect(0, 0, W, 7);
      return;
    }
    // 高层玻璃幕墙
    const cols = bays * 2, rows = floors;
    const cw = W / cols, rh = H / rows;
    const grd = g.createLinearGradient(0, 0, 0, H);
    const tint = rnd();
    if (tint < 0.34) { grd.addColorStop(0, '#93b9dc'); grd.addColorStop(0.5, '#6089af'); grd.addColorStop(1, '#3c5c7d'); }
    else if (tint < 0.68) { grd.addColorStop(0, '#a3c3d2'); grd.addColorStop(0.5, '#6d98aa'); grd.addColorStop(1, '#456b7e'); }
    else { grd.addColorStop(0, '#acbdd2'); grd.addColorStop(0.5, '#738caa'); grd.addColorStop(1, '#4a6282'); }
    g.fillStyle = grd; g.fillRect(0, 0, W, H);
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const x = c * cw, y = r * rh;
        g.fillStyle = rnd() < 0.5 ? `rgba(255,255,255,${rnd() * 0.15})` : `rgba(8,22,42,${rnd() * 0.2})`;
        g.fillRect(x + 2, y + 2, cw - 4, rh - 4);
        // 夜晚亮灯的办公隔间（约 38%）
        if (rnd() < 0.38) {
          const cool = rnd() < 0.55;
          const lit = e.createLinearGradient(0, y + 3, 0, y + rh - 3);
          if (cool) { lit.addColorStop(0, '#e8efff'); lit.addColorStop(1, '#9fb4d8'); }
          else { lit.addColorStop(0, '#ffe0a2'); lit.addColorStop(1, '#b98748'); }
          e.fillStyle = lit;
          e.fillRect(x + 3, y + rh * 0.25, cw - 6, rh * 0.72);
        }
      }
    }
    g.strokeStyle = '#2c3948'; g.lineWidth = 2;
    for (let c = 0; c <= cols; c++) { g.beginPath(); g.moveTo(c * cw, 0); g.lineTo(c * cw, H); g.stroke(); }
    for (let r = 0; r <= rows; r++) { g.beginPath(); g.moveTo(0, r * rh); g.lineTo(W, r * rh); g.stroke(); }
    g.fillStyle = 'rgba(226,231,237,0.8)';
    for (let r = 0; r <= rows; r++) g.fillRect(0, r * rh - 2, W, 4);
    const gh = rh * 1.25;
    g.fillStyle = '#2f3b49'; g.fillRect(0, H - gh, W, gh);
    for (let c = 0; c < 3; c++) {
      const x = c * (W / 3) + 10, w = W / 3 - 20, y = H - gh * 0.86, h = gh * 0.68;
      const grd2 = g.createLinearGradient(0, y, 0, y + h);
      grd2.addColorStop(0, '#cfe3f2'); grd2.addColorStop(1, '#5f7d99');
      g.fillStyle = grd2; g.fillRect(x, y, w, h);
      g.fillStyle = 'rgba(248,222,160,0.35)'; g.fillRect(x + 2, y + h * 0.5, w - 4, h * 0.45);
      const lit = e.createLinearGradient(0, y, 0, y + h);
      lit.addColorStop(0, '#fff0c8'); lit.addColorStop(1, '#c79a55');
      e.fillStyle = lit; e.fillRect(x + 2, y + 3, w - 4, h - 6);
    }
    g.fillStyle = '#dde2e8'; g.fillRect(0, H - gh - 5, W, 6);
    g.fillStyle = '#e0e5ea'; g.fillRect(0, 0, W, 7);
  });
}

function paintIndustrial(rnd, floors, bays, level) {
  const W = 256, H = 512;
  return canvasPair(W, H, (g, e) => {
    const pal = [['#9aa0a6', '#7e848b'], ['#a4a79e', '#878b82'], ['#8f959d', '#747a82'], ['#b0aa9c', '#948d7f'], ['#97948d', '#7a776f']][Math.floor(rnd() * 5)];
    g.fillStyle = pal[0]; g.fillRect(0, 0, W, H);
    for (let x = 0; x < W; x += 6) {
      g.fillStyle = 'rgba(0,0,0,0.11)'; g.fillRect(x, 0, 2, H);
      g.fillStyle = 'rgba(255,255,255,0.10)'; g.fillRect(x + 2, 0, 2, H);
    }
    for (let i = 0; i < 20; i++) {
      const x = rnd() * W, y = rnd() * H * 0.6, hh = 40 + rnd() * 170;
      const grd = g.createLinearGradient(0, y, 0, y + hh);
      grd.addColorStop(0, 'rgba(112,70,40,0.24)');
      grd.addColorStop(1, 'rgba(112,70,40,0)');
      g.fillStyle = grd; g.fillRect(x, y, 2 + rnd() * 6, hh);
    }
    const rows = Math.max(1, Math.floor(floors / 2));
    for (let r = 0; r < rows; r++) {
      const y = H * 0.1 + r * (H * 0.3 / rows);
      for (let b = 0; b < bays; b++) {
        const bw = W / bays, x = b * bw + bw * 0.16, w = bw * 0.68, wh = 22;
        g.fillStyle = '#3d4853'; g.fillRect(x - 3, y - 3, w + 6, wh + 6);
        const grd = g.createLinearGradient(0, y, 0, y + wh);
        grd.addColorStop(0, '#aac4dc'); grd.addColorStop(1, '#506b85');
        g.fillStyle = grd; g.fillRect(x, y, w, wh);
        g.fillStyle = '#3d4853';
        for (let k = 1; k < 4; k++) g.fillRect(x + (w * k) / 4 - 1, y, 2, wh);
        if (rnd() < 0.3) { e.fillStyle = '#9fb3d6'; e.fillRect(x, y, w, wh * 0.6); }
      }
    }
    g.fillStyle = pal[1]; g.fillRect(0, H * 0.78, W, H * 0.22);
    const dw = W * 0.42, dh = H * 0.19, dx = W * 0.5 - dw / 2, dy = H - dh;
    g.fillStyle = '#63686f'; g.fillRect(dx - 5, dy - 5, dw + 10, dh + 5);
    g.fillStyle = '#8f959e'; g.fillRect(dx, dy, dw, dh);
    g.strokeStyle = 'rgba(0,0,0,0.28)'; g.lineWidth = 2;
    for (let y = dy + 5; y < dy + dh; y += 7) { g.beginPath(); g.moveTo(dx, y); g.lineTo(dx + dw, y); g.stroke(); }
    // 卷帘门上方的工作灯
    const wl = e.createLinearGradient(0, dy - 26, 0, dy);
    wl.addColorStop(0, '#ffdf9c'); wl.addColorStop(1, '#5a4520');
    e.fillStyle = wl; e.fillRect(dx + dw * 0.1, dy - 20, dw * 0.8, 14);
    g.fillStyle = 'rgba(238,238,236,0.88)'; g.fillRect(W * 0.07, H * 0.09, W * 0.3, 22);
    g.fillStyle = '#3b4652'; g.font = 'bold 15px sans-serif';
    g.fillText('No.' + (1 + Math.floor(rnd() * 99)), W * 0.1, H * 0.09 + 17);
  });
}

// ---------------------------------------------------------------------------
// 变体构建
// ---------------------------------------------------------------------------
const TRIM = {
  concrete: 0xb9b6ad,
  darkConcrete: 0x8f8d86,
  roof: 0x87867f,
  metal: 0x9aa1a8,
  metalDark: 0x6e747b,
  tank: 0xbab3a3,
  chimney: 0xb5a79a,
  antenna: 0x7c8288,
  rail: 0x8fa2b3,
};

function addBalconies(parts, rnd, w, d, floors, fh) {
  // 在前后立面上交错加 3D 阳台（楼板 + 玻璃栏板）
  for (let f = 1; f < floors; f += 2) {
    const front = f % 4 === 1;
    const zSign = front ? 1 : -1;
    const ox = (rnd() - 0.5) * (w - 3.0);
    const slabY = f * fh + 0.08;
    const out = 0.55;
    parts.push(box(2.5, 0.16, 0.95, ox, slabY, zSign * (d / 2 + out * 0.48), TRIM.concrete));
    parts.push(box(2.5, 0.78, 0.07, ox, slabY + 0.47, zSign * (d / 2 + out), TRIM.rail));
    parts.push(box(0.07, 0.78, 0.9, ox - 1.215, slabY + 0.47, zSign * (d / 2 + out * 0.48), TRIM.rail));
    parts.push(box(0.07, 0.78, 0.9, ox + 1.215, slabY + 0.47, zSign * (d / 2 + out * 0.48), TRIM.rail));
  }
}

const pick = (arr, i) => arr[i % arr.length];

function makeResidential(level, idx) {
  const rnd = mulberry32(1000 + level * 100 + idx);
  let w, d, floors;
  if (level === 1) {
    w = pick([4.6, 5.3, 4.9, 5.6, 4.2], idx) + rnd() * 0.4;
    d = pick([5.7, 5.1, 5.0, 5.4, 5.9], idx) + rnd() * 0.4;
    floors = pick([2, 3, 2, 3, 2], idx);
  } else if (level === 2) {
    w = d = pick([5.9, 6.2, 6.0, 6.4, 6.1], idx) + rnd() * 0.35;
    floors = pick([6, 8, 9, 5, 11], idx);
  } else {
    w = d = pick([6.4, 6.6, 6.3, 6.5, 6.2], idx) + rnd() * 0.35;
    floors = pick([12, 15, 18, 22, 10], idx);
  }
  const fh = 3.0;
  const h = floors * fh;
  const bays = Math.max(2, Math.round(w / 3.0));
  const tex = paintResidential(rnd, floors, bays, level);
  const wallGeo = new THREE.BoxGeometry(w, h, d);
  wallGeo.translate(0, h / 2, 0);
  const parts = [];
  parts.push(box(w - 0.2, 0.22, d - 0.2, 0, h + 0.11, 0, TRIM.roof));
  if (level === 1) {
    const rh = 1.7 + rnd() * 0.7;
    const roofHex = [0xa04a32, 0x8d4230, 0x7d4a3a, 0xa8563a, 0x6f4b40][Math.floor(rnd() * 5)];
    parts.push(gable(w + 0.55, d + 0.55, rh, roofHex, 0, h + 0.2, 0));
    // 老虎窗（山墙上的小凸起）
    if (idx !== 1) {
      parts.push(box(1.1, 0.9, 1.1, 0, h + 0.2 + rh * 0.45, d * 0.18, 0xe7dfd0));
      parts.push(box(1.25, 0.14, 1.25, 0, h + 0.2 + rh * 0.45 + 0.52, d * 0.18, roofHex));
    }
    const cx = (rnd() - 0.5) * w * 0.5;
    parts.push(box(0.55, rh + 0.9, 0.55, cx, h + 0.2 + (rh + 0.9) / 2, -d * 0.2, 0x8a5a4a));
  } else {
    const pt = 0.24, ph = 0.6;
    parts.push(box(w, ph, pt, 0, h + ph / 2, -d / 2 + pt / 2, TRIM.concrete));
    parts.push(box(w, ph, pt, 0, h + ph / 2, d / 2 - pt / 2, TRIM.concrete));
    parts.push(box(pt, ph, d, -w / 2 + pt / 2, h + ph / 2, 0, TRIM.concrete));
    parts.push(box(pt, ph, d, w / 2 - pt / 2, h + ph / 2, 0, TRIM.concrete));
    const ux = (rnd() - 0.5) * (w - 3.2), uz = (rnd() - 0.5) * (d - 3.2);
    parts.push(box(1.6, 0.9, 1.15, ux, h + 0.65, uz, TRIM.metal));
    parts.push(box(0.5, 0.35, 0.5, ux, h + 1.25, uz, TRIM.metalDark));
    if (level === 2) {
      parts.push(cyl(0.62, 0.62, 1.5, 10, -ux * 0.7, h + 0.95, -uz * 0.6, TRIM.tank));
      parts.push(box(0.9, 0.3, 0.9, -ux * 0.7, h + 0.15, -uz * 0.6, TRIM.metalDark));
      addBalconies(parts, rnd, w, d, floors, fh);
    } else {
      parts.push(box(w * 0.52, 1.7, d * 0.52, 0, h + 1.05, 0, TRIM.concrete));
      parts.push(box(w * 0.3, 0.9, d * 0.3, 0, h + 2.35, 0, TRIM.metal));
      parts.push(cyl(0.05, 0.09, 4.4, 6, 0.5, h + 1.9 + 2.2, 0.4, TRIM.antenna));
      addBalconies(parts, rnd, w, d, Math.min(floors, 10), fh);
    }
  }
  return {
    type: 1, level, w, d, h, wallGeo, ...tex,
    trimGeo: mergeGeometries(parts, false),
    roughness: 0.84, metalness: 0.0,
  };
}

function makeCommercial(level, idx) {
  const rnd = mulberry32(2000 + level * 100 + idx);
  let w, d, floors;
  if (level === 1) {
    w = d = pick([5.8, 5.6, 6.1, 5.9, 5.5], idx) + rnd() * 0.4;
    floors = pick([2, 2, 3, 2, 3], idx);
  } else if (level === 2) {
    w = d = pick([6.0, 6.3, 6.1, 6.4, 6.2], idx) + rnd() * 0.35;
    floors = pick([7, 9, 10, 6, 12], idx);
  } else {
    w = d = pick([6.6, 6.8, 6.5, 6.7, 6.4], idx) + rnd() * 0.35;
    floors = pick([15, 20, 24, 12, 28], idx);
  }
  const fh = level === 1 ? 3.4 : 3.5;
  const h = floors * fh;
  const bays = Math.max(2, Math.round(w / 2.9));
  const tex = paintCommercial(rnd, floors, bays, level);
  const wallGeo = new THREE.BoxGeometry(w, h, d);
  wallGeo.translate(0, h / 2, 0);
  const parts = [];
  parts.push(box(w - 0.15, 0.22, d - 0.15, 0, h + 0.11, 0, TRIM.roof));
  const pt = 0.24, ph = level === 3 ? 0.9 : 0.55;
  if (level === 1) {
    // 雨棚 + 店招
    parts.push(box(w + 0.7, 0.26, d + 0.7, 0, h * 0.335, 0, 0x8a8f96));
    const signHex = [0xb23a34, 0x2a5fa8, 0x2c7a52, 0xc07a22, 0x6a468c][Math.floor(rnd() * 5)];
    parts.push(box(w * 0.62, 0.72, 0.14, 0, h * 0.335 + 0.62, d / 2 + 0.07, signHex));
    parts.push(box(w * 0.55, 0.52, 0.1, 0, h * 0.335 + 0.62, d / 2 + 0.10, 0xf6f1e2));
    parts.push(box(w - 0.8, 0.5, d - 0.8, 0, h + 0.4, 0, TRIM.metal));
  }
  parts.push(box(w, ph, pt, 0, h + ph / 2, -d / 2 + pt / 2, TRIM.concrete));
  parts.push(box(w, ph, pt, 0, h + ph / 2, d / 2 - pt / 2, TRIM.concrete));
  parts.push(box(pt, ph, d, -w / 2 + pt / 2, h + ph / 2, 0, TRIM.concrete));
  parts.push(box(pt, ph, d, w / 2 - pt / 2, h + ph / 2, 0, TRIM.concrete));
  if (level >= 2) {
    const ux = (rnd() - 0.5) * (w - 3.4), uz = (rnd() - 0.5) * (d - 3.4);
    parts.push(box(1.9, 1.0, 1.3, ux, h + 0.75, uz, TRIM.metal));
    parts.push(box(0.7, 0.4, 0.7, ux, h + 1.45, uz, TRIM.metalDark));
    if (level === 3) {
      parts.push(box(w * 0.62, 2.0, d * 0.62, 0, h + 1.3, 0, TRIM.concrete));
      parts.push(box(w * 0.4, 1.1, d * 0.4, 0, h + 2.85, 0, TRIM.metal));
      parts.push(cyl(0.05, 0.1, 5.5, 6, 0, h + 3.4 + 2.75, 0, TRIM.antenna));
    }
  }
  return {
    type: 2, level, w, d, h, wallGeo, ...tex,
    trimGeo: mergeGeometries(parts, false),
    roughness: 0.3, metalness: 0.4,
  };
}

function makeIndustrial(level, idx) {
  const rnd = mulberry32(3000 + level * 100 + idx);
  let w, d, h;
  if (level === 1) {
    w = d = pick([6.0, 6.2, 5.8, 6.1, 5.9], idx) + rnd() * 0.4; h = pick([5.0, 5.6, 5.2, 6.0, 4.8], idx) + rnd() * 0.9;
  } else if (level === 2) {
    w = d = pick([6.2, 6.4, 6.0, 6.3, 6.1], idx) + rnd() * 0.4; h = pick([8.4, 9.2, 8.8, 10.0, 7.6], idx) + rnd() * 1.2;
  } else {
    w = d = pick([6.4, 6.6, 6.3, 6.5, 6.2], idx) + rnd() * 0.4; h = pick([13, 15, 16.5, 12, 18], idx) + rnd() * 1.6;
  }
  const tex = paintIndustrial(rnd, level * 2, 3, level);
  const wallGeo = new THREE.BoxGeometry(w, h, d);
  wallGeo.translate(0, h / 2, 0);
  const parts = [];
  parts.push(box(w - 0.15, 0.22, d - 0.15, 0, h + 0.11, 0, TRIM.roof));
  if (level === 1) {
    parts.push(gable(w + 0.4, d + 0.4, 1.3 + rnd() * 0.4, 0x8a949c, 0, h + 0.2, 0));
    parts.push(cyl(0.28, 0.28, 0.9, 8, w * 0.25, h + 1.55, -d * 0.2, TRIM.metalDark));
    parts.push(cyl(0.28, 0.28, 0.9, 8, -w * 0.22, h + 1.55, d * 0.18, TRIM.metalDark));
  } else if (level === 2) {
    parts.push(gable(w + 0.4, d + 0.4, 1.7 + rnd() * 0.3, 0x7f8991, 0, h + 0.2, 0));
    parts.push(box(w * 0.5, 0.85, d * 0.36, 0, h + 1.9, 0, TRIM.metal));
    parts.push(cyl(0.32, 0.32, 1.2, 8, w * 0.26, h + 1.5, -d * 0.24, TRIM.metalDark));
  } else {
    const pt = 0.26, ph = 0.7;
    parts.push(box(w, ph, pt, 0, h + ph / 2, -d / 2 + pt / 2, TRIM.concrete));
    parts.push(box(w, ph, pt, 0, h + ph / 2, d / 2 - pt / 2, TRIM.concrete));
    parts.push(box(pt, ph, d, -w / 2 + pt / 2, h + ph / 2, 0, TRIM.concrete));
    parts.push(box(pt, ph, d, w / 2 - pt / 2, h + ph / 2, 0, TRIM.concrete));
    const sx = w * 0.3, sz = -d * 0.26;
    parts.push(cyl(0.42, 0.62, 8.5, 10, sx, h + 4.25, sz, TRIM.chimney));
    parts.push(cyl(0.5, 0.5, 0.4, 10, sx, h + 8.6, sz, 0x8a4a3a));
    parts.push(cyl(1.0, 1.0, 2.0, 12, -w * 0.2, h + 1.2, d * 0.2, TRIM.tank));
    parts.push(box(1.8, 0.8, 1.1, -w * 0.16, h + 0.6, -d * 0.2, TRIM.metal));
  }
  return {
    type: 3, level, w, d, h, wallGeo, ...tex,
    trimGeo: mergeGeometries(parts, false),
    roughness: 0.66, metalness: 0.28,
  };
}

// 生成套件：3 类 × 3 级 × 5 变体 = 45 种建筑
export const BUILDING_VARIANTS = 5;
export function createBuildingKit() {
  const variants = { 1: [[], [], []], 2: [[], [], []], 3: [[], [], []] };
  for (let level = 1; level <= 3; level++) {
    for (let idx = 0; idx < BUILDING_VARIANTS; idx++) {
      variants[1][level - 1].push(makeResidential(level, idx));
      variants[2][level - 1].push(makeCommercial(level, idx));
      variants[3][level - 1].push(makeIndustrial(level, idx));
    }
  }
  return { variants };
}