import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { mulberry32 } from './textures.js';

// ---------------------------------------------------------------------------
// 几何小工具（全部带顶点色，合并成一个 trim / roof 几何体，共用材质）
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

// 双坡屋顶（山墙），原点在底面中心；uv 按真实尺寸铺瓦（u 每 1.9m 一循环、v 每 2.4m 一循环）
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
    uv[k] = (raw[i] + hw) / 1.9;
    uv[k + 1] = raw[i + 1] / 2.4;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.computeVertexNormals();
  return colored(geo, hex);
}

// ---------------------------------------------------------------------------
// 成对立面贴图：主贴图（白天颜色）+ 自发光贴图（夜晚亮灯窗户）
// 同时绘制高度图与粗糙度/金属度图，运行时生成法线贴图 → 整套 PBR 贴图
// ---------------------------------------------------------------------------
function heightToNormal(hCanvas, W, H, strength = 5.0) {
  // 半分辨率生成法线（法线本身低对比，半分辨率足够且省内存/时间）
  const W2 = Math.max(1, W >> 1), H2 = Math.max(1, H >> 1);
  const src = hCanvas.getContext('2d').getImageData(0, 0, W, H).data;
  const c = document.createElement('canvas'); c.width = W2; c.height = H2;
  const ctx = c.getContext('2d');
  const out = ctx.createImageData(W2, H2);
  const d = out.data;
  const at = (x, y) => {
    if (x < 0) x = 0; else if (x >= W) x = W - 1;
    if (y < 0) y = 0; else if (y >= H) y = H - 1;
    return src[(y * W + x) * 4];
  };
  for (let y = 0; y < H2; y++) {
    const sy = y * 2;
    for (let x = 0; x < W2; x++) {
      const sx = x * 2;
      const dx = (at(sx + 1, sy) - at(sx - 1, sy)) / 255;
      const dy = (at(sx, sy + 1) - at(sx, sy - 1)) / 255;
      // 画布 y 向下 = 贴图 v 向下取反，因此 ny 取 +dy
      const nx = -dx * strength, ny = dy * strength, nz = 1;
      const l = Math.hypot(nx, ny, nz);
      const i = (y * W2 + x) * 4;
      d[i] = Math.round((nx / l * 0.5 + 0.5) * 255);
      d[i + 1] = Math.round((ny / l * 0.5 + 0.5) * 255);
      d[i + 2] = Math.round((nz / l * 0.5 + 0.5) * 255);
      d[i + 3] = 255;
    }
  }
  ctx.putImageData(out, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.anisotropy = 4;
  t.needsUpdate = true;
  return t;
}

function canvasPair(W, H, draw) {
  const mk = (fill) => {
    const c = document.createElement('canvas'); c.width = W; c.height = H;
    const x = c.getContext('2d');
    if (fill) { x.fillStyle = fill; x.fillRect(0, 0, W, H); }
    return c;
  };
  const c1 = mk(null), c2 = mk('#000000'), ch = mk('#808080'), cm = mk('#00e100');
  const g = c1.getContext('2d');
  const e = c2.getContext('2d');
  const aux = { h: ch.getContext('2d'), mr: cm.getContext('2d') };
  draw(g, e, W, H, aux);
  const map = new THREE.CanvasTexture(c1);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 8;
  map.needsUpdate = true;
  const emissiveMap = new THREE.CanvasTexture(c2);
  emissiveMap.colorSpace = THREE.SRGBColorSpace;
  emissiveMap.anisotropy = 8;
  emissiveMap.needsUpdate = true;
  const normalMap = heightToNormal(ch, W, H);
  // 粗糙度（G 通道）/ 金属度（B 通道）合并贴图
  const mrMap = new THREE.CanvasTexture(cm);
  mrMap.anisotropy = 4;
  mrMap.needsUpdate = true;
  return { map, emissiveMap, normalMap, mrMap };
}

// 同时往高度图和粗糙度/金属度图上画一块矩形
function auxRect(aux, x, y, w, h, hv, rough, metal = 0) {
  if (!aux) return;
  const v = Math.max(0, Math.min(255, Math.round(hv)));
  aux.h.fillStyle = `rgb(${v},${v},${v})`;
  aux.h.fillRect(x, y, w, h);
  aux.mr.fillStyle = `rgb(0,${Math.round(rough * 255)},${Math.round(metal * 255)})`;
  aux.mr.fillRect(x, y, w, h);
}

// 玻璃：天空渐变 + 斜向反光条 + 室内暗部 + 窗帘/百叶
function drawGlass(g, x, y, w, h, rnd, { curtains = 0.38, blinds = 0.16, aux = null } = {}) {
  // 玻璃：凹进墙面、光滑、高金属度（反射环境贴图）
  auxRect(aux, x, y, w, h, 100, 0.07, 0.5);
  const pal = [
    ['#b7d0e6', '#7ea1c1', '#4a6a8b', '#2f4a68'],
    ['#c5d8e5', '#89a6bb', '#54708a', '#344a5f'],
    ['#a9c5dd', '#6e92b3', '#3f5e80', '#27405c'],
    ['#d0dee9', '#92adbe', '#5b748a', '#3b5165'],
  ][Math.floor(rnd() * 4)];
  const grd = g.createLinearGradient(x, y, x + w * 0.28, y + h);
  grd.addColorStop(0, pal[0]); grd.addColorStop(0.42, pal[1]); grd.addColorStop(0.8, pal[2]); grd.addColorStop(1, pal[3]);
  g.fillStyle = grd; g.fillRect(x, y, w, h);
  // 斜向天空反光条
  if (rnd() < 0.7) {
    g.save(); g.beginPath(); g.rect(x, y, w, h); g.clip();
    const sx = x + w * (rnd() * 0.7 - 0.15);
    g.fillStyle = `rgba(255,255,255,${0.07 + rnd() * 0.10})`;
    g.beginPath();
    g.moveTo(sx, y + h); g.lineTo(sx + w * 0.30, y); g.lineTo(sx + w * 0.48, y); g.lineTo(sx + w * 0.18, y + h);
    g.closePath(); g.fill();
    g.restore();
  }
  // 室内暗部（下半截）
  const inGrd = g.createLinearGradient(0, y + h * 0.5, 0, y + h);
  inGrd.addColorStop(0, 'rgba(16,24,36,0)');
  inGrd.addColorStop(1, `rgba(16,24,36,${0.22 + rnd() * 0.26})`);
  g.fillStyle = inGrd; g.fillRect(x, y + h * 0.5, w, h * 0.5);
  // 窗帘
  if (curtains > 0 && rnd() < curtains) {
    const side = rnd() < 0.5 ? 0 : 1;
    const cw = w * (0.22 + rnd() * 0.32);
    const cx = side === 0 ? x : x + w - cw;
    g.fillStyle = rnd() < 0.5 ? 'rgba(236,228,210,0.86)' : 'rgba(212,208,198,0.86)';
    g.fillRect(cx, y, cw, h);
    g.fillStyle = 'rgba(110,100,88,0.26)';
    for (let k = 3; k < cw; k += 5) g.fillRect(cx + k, y, 1.4, h);
  }
  // 百叶
  if (blinds > 0 && rnd() < blinds) {
    const bh = h * (0.3 + rnd() * 0.45);
    g.fillStyle = 'rgba(224,221,212,0.74)';
    g.fillRect(x, y, w, bh);
    g.fillStyle = 'rgba(88,88,86,0.30)';
    for (let yy = y + 2; yy < y + bh; yy += 4) g.fillRect(x, yy, w, 1);
  }
}

// 夜晚亮灯窗户（自发光贴图）
function drawLit(e, x, y, w, h, rnd, { cool = false, dim = 1 } = {}) {
  const grd = e.createLinearGradient(0, y, 0, y + h);
  if (cool) {
    grd.addColorStop(0, '#f4f8ff'); grd.addColorStop(0.55, '#cfdcf4'); grd.addColorStop(1, '#8ea6cc');
  } else {
    const warm = rnd();
    grd.addColorStop(0, warm < 0.5 ? '#ffe8b6' : '#ffd996');
    grd.addColorStop(0.6, warm < 0.5 ? '#e8b76c' : '#d8a25a');
    grd.addColorStop(1, '#8a5f30');
  }
  e.fillStyle = grd; e.fillRect(x, y, w, h);
  // 顶部更亮（吸顶灯）
  const top = e.createLinearGradient(0, y, 0, y + h * 0.55);
  top.addColorStop(0, `rgba(255,250,238,${0.4 * dim})`); top.addColorStop(1, 'rgba(255,250,238,0)');
  e.fillStyle = top; e.fillRect(x, y, w, h * 0.55);
  // 窗帘挡住一部分光
  if (rnd() < 0.5) {
    const side = rnd() < 0.5 ? 0 : 1;
    const cw = w * (0.2 + rnd() * 0.34);
    e.fillStyle = 'rgba(0,0,0,0.48)';
    e.fillRect(side === 0 ? x : x + w - cw, y, cw, h);
  }
  // 室内家具/人影的暗块
  if (rnd() < 0.35) {
    e.fillStyle = 'rgba(0,0,0,0.35)';
    e.fillRect(x + w * (0.15 + rnd() * 0.4), y + h * 0.62, w * 0.22, h * 0.38);
  }
}

// 带窗框/窗台/亮灯 的整扇窗
function drawWindow(g, e, wx, wy, ww, wh, rnd, opts = {}) {
  const {
    frame = '#efebe2', litP = 0.42, coolP = 0.22, curtainP = 0.42,
    sill = true, frameW = 3, mullion = true, cross = 0.42, aux = null,
  } = opts;
  // 过梁阴影
  g.fillStyle = 'rgba(24,21,17,0.34)'; g.fillRect(wx - frameW - 2, wy - frameW - 2, ww + frameW * 2 + 4, 4);
  // 窗框（外框略亮）
  g.fillStyle = frame; g.fillRect(wx - frameW, wy - frameW, ww + frameW * 2, wh + frameW * 2);
  g.fillStyle = 'rgba(0,0,0,0.16)'; g.fillRect(wx - 1, wy - 1, ww + 2, wh + 2);
  // 凸出的窗框 + 凹进去的玻璃
  auxRect(aux, wx - frameW, wy - frameW, ww + frameW * 2, wh + frameW * 2, 178, 0.45, 0.3);
  auxRect(aux, wx - frameW - 2, wy - frameW - 2, ww + frameW * 2 + 4, 4, 110, 0.8, 0);
  // 玻璃
  drawGlass(g, wx, wy, ww, wh, rnd, { curtains: curtainP, blinds: 0.18, aux });
  // 窗扇分隔
  g.fillStyle = frame;
  if (mullion) g.fillRect(wx + ww * 0.5 - 1.5, wy, 3, wh);
  if (cross) g.fillRect(wx, wy + wh * cross, ww, 2.5);
  if (mullion) auxRect(aux, wx + ww * 0.5 - 1.5, wy, 3, wh, 170, 0.45, 0.3);
  if (cross) auxRect(aux, wx, wy + wh * cross, ww, 2.5, 170, 0.45, 0.3);
  // 窗台（浅色石材 + 下方投影）
  if (sill) {
    g.fillStyle = 'rgba(255,255,250,0.6)'; g.fillRect(wx - frameW - 3, wy + wh + frameW, ww + frameW * 2 + 6, 5);
    g.fillStyle = 'rgba(18,16,14,0.32)'; g.fillRect(wx - frameW - 2, wy + wh + frameW + 5, ww + frameW * 2 + 4, 3);
    auxRect(aux, wx - frameW - 3, wy + wh + frameW, ww + frameW * 2 + 6, 5, 215, 0.62, 0.04);
  }
  // 夜景亮灯
  if (rnd() < litP) {
    const cool = rnd() < coolP;
    drawLit(e, wx, wy, ww, wh, rnd, { cool, dim: 0.55 + rnd() * 0.5 });
    e.fillStyle = '#000';
    if (mullion) e.fillRect(wx + ww * 0.5 - 1.5, wy, 3, wh);
    if (cross) e.fillRect(wx, wy + wh * cross, ww, 2.5);
  }
}

// 空调外机（画在墙面上，立面细节）
function drawAC(g, x, y, w = 26, h = 17, aux = null) {
  auxRect(aux, x, y, w, h, 225, 0.42, 0.55);
  g.fillStyle = 'rgba(16,14,12,0.35)'; g.fillRect(x - 2, y + 2, w + 4, h + 4);
  g.fillStyle = '#d7d8d4'; g.fillRect(x, y, w, h);
  g.fillStyle = '#b9bbb7'; g.fillRect(x, y + h - 3, w, 3);
  g.strokeStyle = '#7c7f80'; g.lineWidth = 1.5;
  g.beginPath(); g.arc(x + w * 0.36, y + h * 0.52, h * 0.32, 0, Math.PI * 2); g.stroke();
  g.fillStyle = 'rgba(90,94,96,0.5)';
  for (let k = 0; k < 3; k++) g.fillRect(x + w * 0.66, y + 3 + k * 4, w * 0.26, 1.5);
}

// 墙面一般污渍与边角压暗
function weatherWall(g, rnd, W, H, n = 22, alpha = 0.12) {
  for (let i = 0; i < n; i++) {
    const x = rnd() * W, y = rnd() * H * 0.5, hh = 50 + rnd() * H * 0.35, wid = 2 + rnd() * 8;
    const grd = g.createLinearGradient(0, y, 0, y + hh);
    grd.addColorStop(0, `rgba(50,42,34,${alpha})`);
    grd.addColorStop(1, 'rgba(50,42,34,0)');
    g.fillStyle = grd; g.fillRect(x, y, wid, hh);
  }
}
function wallGrain(g, rnd, W, H, count = 2600) {
  for (let i = 0; i < count; i++) {
    g.fillStyle = rnd() < 0.5 ? `rgba(255,252,244,${0.015 + rnd() * 0.045})` : `rgba(0,0,0,${0.012 + rnd() * 0.04})`;
    g.fillRect(rnd() * W, rnd() * H, 1 + rnd() * 3, 1 + rnd() * 6);
  }
}
function edgeShade(g, W, H) {
  let grd = g.createLinearGradient(0, 0, 30, 0);
  grd.addColorStop(0, 'rgba(18,16,14,0.30)'); grd.addColorStop(1, 'rgba(18,16,14,0)');
  g.fillStyle = grd; g.fillRect(0, 0, 30, H);
  grd = g.createLinearGradient(W, 0, W - 30, 0);
  grd.addColorStop(0, 'rgba(18,16,14,0.30)'); grd.addColorStop(1, 'rgba(18,16,14,0)');
  g.fillStyle = grd; g.fillRect(W - 30, 0, 30, H);
  grd = g.createLinearGradient(0, 0, 0, H * 0.3);
  grd.addColorStop(0, 'rgba(18,16,14,0.26)'); grd.addColorStop(1, 'rgba(18,16,14,0)');
  g.fillStyle = grd; g.fillRect(0, 0, W, H * 0.3);
  grd = g.createLinearGradient(0, H, 0, H * 0.86);
  grd.addColorStop(0, 'rgba(18,16,14,0.20)'); grd.addColorStop(1, 'rgba(18,16,14,0)');
  g.fillStyle = grd; g.fillRect(0, H * 0.86, W, H * 0.14);
}

// ---------------------------------------------------------------------------
// 住宅立面：抹灰/石材墙面 + 带窗框窗台的窗户 + 门厅 + 阳台 + 空调外机
// ---------------------------------------------------------------------------
function paintResidential(rnd, floors, bays, level) {
  const W = 512, H = 1024;
  return canvasPair(W, H, (g, e, _W, _H, aux) => {
    const palettes = [
      ['#ddd1bf', '#b9ab96'], ['#d2c5b2', '#ab9b83'], ['#e3d9ca', '#c1b49f'],
      ['#cbbba7', '#a28f78'], ['#c2b4a1', '#9d8b75'], ['#d7cab7', '#b29f86'],
      ['#ded4c4', '#b9ac97'], ['#c6b5a2', '#9b8872'], ['#dbc8b4', '#b69d85'],
      ['#d5cdc0', '#b0a796'], ['#ccb8a2', '#a28c74'], ['#bdac9c', '#98877c'],
    ];
    const [wall, trim] = palettes[Math.floor(rnd() * palettes.length)];
    g.fillStyle = wall; g.fillRect(0, 0, W, H);
    wallGrain(g, rnd, W, H, 3200);
    // 墙面淡色块（修补/风化）
    for (let i = 0; i < 10; i++) {
      g.fillStyle = rnd() < 0.5 ? `rgba(255,255,250,${0.03 + rnd() * 0.05})` : `rgba(70,60,48,${0.02 + rnd() * 0.05})`;
      g.fillRect(rnd() * W, rnd() * H, 30 + rnd() * 120, 20 + rnd() * 90);
    }
    weatherWall(g, rnd, W, H, 26, 0.12);
    for (let b = 1; b < bays; b++) {
      g.fillStyle = 'rgba(0,0,0,0.07)';
      g.fillRect(b * (W / bays) - 1.5, 0, 3, H);
    }
    const fh = H / floors, bw = W / bays;
    const doorBay = floors % bays;
    for (let f = 0; f < floors; f++) {
      const y0 = H - (f + 1) * fh;
      // 楼层线（腰线 + 阴影）
      g.fillStyle = trim; g.fillRect(0, y0 + fh - 5, W, 5);
      g.fillStyle = 'rgba(0,0,0,0.16)'; g.fillRect(0, y0 + fh, W, 3);
      g.fillStyle = 'rgba(255,255,250,0.18)'; g.fillRect(0, y0 + fh - 7, W, 2);
      auxRect(aux, 0, y0 + fh - 7, W, 7, 158, 0.82, 0);
      auxRect(aux, 0, y0 + fh, W, 3, 108, 0.86, 0);
      for (let b = 0; b < bays; b++) {
        const cx = b * bw + bw / 2;
        if (f === 0 && b === doorBay) {
          // 单元门厅：门套 + 木门 + 玻璃 + 台阶 + 雨棚 + 壁灯
          const dw = bw * 0.4, dh = fh * 0.76, dx = cx - dw / 2, dy = y0 + fh - dh - 6;
          auxRect(aux, dx - 7, dy - 5, dw + 14, dh + 5, 164, 0.7, 0);       // 门套
          auxRect(aux, dx - 2, dy - 1, dw + 4, dh + 3, 104, 0.35, 0.1);    // 门洞（凹）
          auxRect(aux, dx + 7, dy + 8, dw - 14, dh * 0.36, 92, 0.08, 0.5); // 门上玻璃
          auxRect(aux, cx - bw * 0.42, dy - 14, bw * 0.84, 7, 190, 0.7, 0); // 雨棚
          auxRect(aux, cx - bw * 0.3, y0 + fh - 8, bw * 0.6, 8, 168, 0.78, 0); // 台阶
          g.fillStyle = 'rgba(0,0,0,0.28)'; g.fillRect(dx - 8, dy - 10, dw + 16, 10);
          g.fillStyle = '#b9b2a4'; g.fillRect(dx - 7, dy - 5, dw + 14, dh + 5);
          g.fillStyle = '#3c3026'; g.fillRect(dx - 2, dy - 1, dw + 4, dh + 3);
          g.fillStyle = '#6a4c34'; g.fillRect(dx + 2, dy + 2, dw - 4, dh - 2);
          g.fillStyle = '#8fb6da'; g.fillRect(dx + 7, dy + 8, dw - 14, dh * 0.36);
          g.fillStyle = 'rgba(255,255,255,0.25)'; g.fillRect(dx + 7, dy + 8, (dw - 14) * 0.4, dh * 0.36);
          g.fillStyle = '#2b2622'; g.fillRect(dx + dw * 0.5 - 1, dy + 2, 2, dh - 2);
          g.fillStyle = '#d9c083'; g.fillRect(dx + dw - 14, dy + dh * 0.52, 4, 4);
          // 台阶
          g.fillStyle = '#cfcac0'; g.fillRect(cx - bw * 0.3, y0 + fh - 8, bw * 0.6, 8);
          g.fillStyle = 'rgba(0,0,0,0.25)'; g.fillRect(cx - bw * 0.3, y0 + fh - 2, bw * 0.6, 2);
          // 门厅雨棚
          g.fillStyle = trim; g.fillRect(cx - bw * 0.42, dy - 14, bw * 0.84, 7);
          g.fillStyle = 'rgba(0,0,0,0.30)'; g.fillRect(cx - bw * 0.42, dy - 7, bw * 0.84, 5);
          // 门厅灯（夜晚发光）
          const grd = e.createLinearGradient(0, dy - 10, 0, dy + dh * 0.5);
          grd.addColorStop(0, '#ffe6ac'); grd.addColorStop(0.45, '#8a6a38'); grd.addColorStop(1, '#1c1408');
          e.fillStyle = grd; e.fillRect(cx - bw * 0.26, dy - 12, bw * 0.52, dh * 0.5);
          continue;
        }
        const ww = bw * (0.42 + rnd() * 0.08), wh = fh * 0.5;
        const wx = cx - ww / 2, wy = y0 + fh * 0.16;
        drawWindow(g, e, wx, wy, ww, wh, rnd, { litP: 0.42, coolP: 0.16, curtainP: 0.48, aux });
        // 随机空调外机（在窗侧或窗下）
        if (f > 0 && rnd() < 0.32) {
          drawAC(g, cx + ww * 0.5 + 4, wy + wh - 16, 24, 16, aux);
        }
        // 阳台（高密度更多），画成带投影的楼板 + 栏杆
        if (f >= 1 && rnd() < (level >= 2 ? 0.62 : 0.42)) {
          const bwid = bw * 0.9, bh = fh * 0.30;
          const slabY = y0 + fh - 5;
          auxRect(aux, cx - bwid / 2, slabY, bwid, 8, 205, 0.72, 0);            // 阳台楼板
          auxRect(aux, cx - bwid / 2 + 3, slabY - bh + 2, bwid - 6, bh - 2, 150, 0.14, 0.35); // 玻璃栏板
          auxRect(aux, cx - bwid / 2, slabY - bh, bwid, 3, 185, 0.45, 0.4);     // 扶手
          g.fillStyle = 'rgba(0,0,0,0.22)'; g.fillRect(cx - bwid / 2 + 2, slabY + 5, bwid - 4, 6);
          g.fillStyle = '#ddd8ce'; g.fillRect(cx - bwid / 2, slabY, bwid, 6);
          g.fillStyle = '#f0ece2'; g.fillRect(cx - bwid / 2, slabY, bwid, 2);
          // 玻璃/栏杆
          g.fillStyle = 'rgba(150,180,208,0.42)'; g.fillRect(cx - bwid / 2 + 3, slabY - bh + 2, bwid - 6, bh - 2);
          g.strokeStyle = '#6a7178'; g.lineWidth = 2;
          g.strokeRect(cx - bwid / 2, slabY - bh, bwid, bh);
          g.fillStyle = '#7a8188';
          for (let k = 1; k < 5; k++) g.fillRect(cx - bwid / 2 + (bwid * k) / 5 - 1, slabY - bh, 2, bh);
          // 阳台上的杂物剪影（花盆/箱子）
          if (rnd() < 0.4) {
            g.fillStyle = ['#7a5a40', '#5c6e4a', '#8a4a3c'][Math.floor(rnd() * 3)];
            g.fillRect(cx - bwid / 2 + 8 + rnd() * (bwid - 40), slabY - 10, 10, 10);
          }
        }
      }
    }
    // 顶部檐口
    auxRect(aux, 0, 0, W, 17, 150, 0.82, 0);
    auxRect(aux, 0, 0, W, 4, 200, 0.75, 0);
    g.fillStyle = trim; g.fillRect(0, 0, W, 12);
    g.fillStyle = 'rgba(255,255,250,0.35)'; g.fillRect(0, 0, W, 3);
    g.fillStyle = 'rgba(0,0,0,0.28)'; g.fillRect(0, 12, W, 5);
    // 底部勒脚（石材基座）
    const plinth = Math.max(26, H * 0.035);
    auxRect(aux, 0, H - plinth, W, plinth, 138, 0.8, 0);
    g.fillStyle = 'rgba(86,80,70,0.82)'; g.fillRect(0, H - plinth, W, plinth);
    g.fillStyle = 'rgba(255,255,250,0.10)'; g.fillRect(0, H - plinth, W, 2);
    for (let x = 0; x < W; x += 42) { g.fillStyle = 'rgba(0,0,0,0.18)'; g.fillRect(x, H - plinth, 1.5, plinth); }
    wallGrain(g, rnd, W, plinth, 300);
    edgeShade(g, W, H);
  });
}

// ---------------------------------------------------------------------------
// 商业立面：低层沿街商铺 / 高层玻璃幕墙（单片玻璃反射 + 竖向分格 + 裙房大堂）
// ---------------------------------------------------------------------------
function paintCommercial(rnd, floors, bays, level) {
  const W = 512, H = 1024;
  return canvasPair(W, H, (g, e, _W, _H, aux) => {
    if (level === 1) {
      const pal = [['#d2cbc0', '#aea594'], ['#c4c9ce', '#95a0aa'], ['#d9cfc0', '#b3a48c'], ['#c6bdb2', '#9e9286'], ['#bdb5aa', '#93897c']][Math.floor(rnd() * 5)];
      const wall = pal[0], trim = pal[1];
      g.fillStyle = wall; g.fillRect(0, 0, W, H);
      wallGrain(g, rnd, W, H, 3000);
      // 淡淡的砖缝
      g.fillStyle = 'rgba(0,0,0,0.05)';
      for (let y = 0; y < H; y += 11) g.fillRect(0, y, W, 1);
      weatherWall(g, rnd, W, H, 20, 0.12);
      const fh = H / floors;
      const gy = H - fh;
      // 一层石材基座
      auxRect(aux, 0, gy, W, fh, 150, 0.62, 0.04);
      g.fillStyle = '#5d6268'; g.fillRect(0, gy, W, fh);
      const sg = g.createLinearGradient(0, gy, 0, H);
      sg.addColorStop(0, 'rgba(255,255,255,0.14)'); sg.addColorStop(0.1, 'rgba(255,255,255,0)'); sg.addColorStop(1, 'rgba(0,0,0,0.25)');
      g.fillStyle = sg; g.fillRect(0, gy, W, fh);
      for (let x = 0; x < W; x += 64) { g.fillStyle = 'rgba(0,0,0,0.2)'; g.fillRect(x, gy, 2, fh); }
      // 两间店面
      const n = 2, sw = W / n;
      for (let i = 0; i < n; i++) {
        const sx = i * sw;
        // 橱窗
        const x = sx + 16, w = sw - 32, y = gy + fh * 0.2, h = fh * 0.62;
        auxRect(aux, x - 6, y - 6, w + 12, h + 12, 172, 0.45, 0.45); // 橱窗框（凸）
        g.fillStyle = '#1d2228'; g.fillRect(x - 6, y - 6, w + 12, h + 12);
        drawGlass(g, x, y, w, h, rnd, { curtains: 0, blinds: 0, aux });
        // 橱窗里的暖色陈列（白天也透出室内）
        g.fillStyle = 'rgba(244,210,150,0.22)'; g.fillRect(x + 4, y + h * 0.45, w - 8, h * 0.5);
        g.fillStyle = 'rgba(70,52,34,0.45)';
        for (let k = 0; k < 4; k++) g.fillRect(x + 10 + k * (w - 20) / 4, y + h * 0.62 + rnd() * 10, (w - 20) / 4 - 8, h * 0.3);
        // 中梃
        g.fillStyle = '#262b31';
        g.fillRect(x + w * 0.5 - 2, y, 4, h);
        g.fillRect(x, y + h * 0.28, w, 3);
        auxRect(aux, x + w * 0.5 - 2, y, 4, h, 176, 0.4, 0.5);
        auxRect(aux, x, y + h * 0.28, w, 3, 176, 0.4, 0.5);
        // 玻璃门
        g.fillStyle = '#2b3036'; g.fillRect(x + w * 0.5 - 26, y + h * 0.34, 52, h * 0.66);
        drawGlass(g, x + w * 0.5 - 22, y + h * 0.38, 44, h * 0.56, rnd, { curtains: 0, blinds: 0, aux });
        // 夜晚橱窗几乎全亮（暖光，带陈列剪影）
        const lit = e.createLinearGradient(0, y, 0, y + h);
        lit.addColorStop(0, '#fff0cc'); lit.addColorStop(0.55, '#f0c078'); lit.addColorStop(1, '#a06a30');
        e.fillStyle = lit; e.fillRect(x + 1, y + 1, w - 2, h - 2);
        e.fillStyle = '#000';
        e.fillRect(x + w * 0.5 - 2, y, 4, h); e.fillRect(x, y + h * 0.28, w, 3);
        e.fillStyle = 'rgba(0,0,0,0.45)';
        for (let k = 0; k < 4; k++) e.fillRect(x + 10 + k * (w - 20) / 4, y + h * 0.62 + rnd() * 10, (w - 20) / 4 - 8, h * 0.3);
        // 招牌：底色 + 抽象字块
        const signCol = ['#a8372f', '#28568f', '#2a6a4a', '#b07424', '#5c4480', '#2a6d76'][Math.floor(rnd() * 6)];
        auxRect(aux, sx + 12, gy + fh * 0.02, sw - 24, fh * 0.13, 186, 0.5, 0.1);
        g.fillStyle = signCol; g.fillRect(sx + 12, gy + fh * 0.02, sw - 24, fh * 0.13);
        g.fillStyle = 'rgba(255,255,255,0.9)';
        let tx = sx + 26;
        for (let k = 0; k < 5 + Math.floor(rnd() * 3); k++) {
          const tw = 10 + rnd() * 18;
          g.fillRect(tx, gy + fh * 0.055, tw, fh * 0.065);
          tx += tw + 8;
        }
        e.fillStyle = 'rgba(255,240,210,0.55)'; e.fillRect(sx + 12, gy + fh * 0.02, sw - 24, fh * 0.13);
        // 遮阳棚
        const awn = ['#8f3a34', '#2c5a48', '#2f4f7a', '#9a6a28', '#54467a'][Math.floor(rnd() * 5)];
        auxRect(aux, sx + 4, gy + fh * 0.155, sw - 8, fh * 0.09 + 6, 196, 0.78, 0.02); // 遮阳棚（挑出）
        g.fillStyle = 'rgba(0,0,0,0.32)'; g.fillRect(sx + 8, gy + fh * 0.155 + 4, sw - 16, 8);
        g.fillStyle = awn; g.fillRect(sx + 8, gy + fh * 0.155, sw - 16, fh * 0.09);
        g.fillStyle = 'rgba(255,255,255,0.26)';
        for (let ax = sx + 8; ax < sx + sw - 8; ax += 22) g.fillRect(ax, gy + fh * 0.155, 10, fh * 0.09);
      }
      // 二层及以上：窗 + 空调 + 腰线
      for (let f = 1; f < floors; f++) {
        const y0 = H - (f + 1) * fh;
        g.fillStyle = trim; g.fillRect(0, y0 + fh - 4, W, 4);
        g.fillStyle = 'rgba(0,0,0,0.16)'; g.fillRect(0, y0 + fh, W, 3);
        for (let b = 0; b < bays * 2; b++) {
          const bw = W / (bays * 2), cx = b * bw + bw / 2, ww = bw * 0.58, wh = fh * 0.5;
          drawWindow(g, e, cx - ww / 2, y0 + fh * 0.2, ww, wh, rnd, { litP: 0.3, coolP: 0.4, curtainP: 0.35, aux });
          if (rnd() < 0.25) drawAC(g, cx + ww * 0.5 + 2, y0 + fh * 0.68, 22, 15, aux);
        }
      }
      auxRect(aux, 0, 0, W, 18, 152, 0.8, 0);
      g.fillStyle = trim; g.fillRect(0, 0, W, 14);
      g.fillStyle = 'rgba(0,0,0,0.3)'; g.fillRect(0, 14, W, 4);
      edgeShade(g, W, H);
      return;
    }
    // ---------------- 高层玻璃幕墙 ----------------
    const cols = bays * 2, rows = floors;
    const cw = W / cols, rh = H / rows;
    const styles = [
      { top: '#9fc2e2', mid: '#5d87b2', bot: '#35577c', sp: '#c3cad2', spD: '#8a95a1', mull: '#2c3947' },
      { top: '#a3c8d8', mid: '#5e8fa4', bot: '#37657b', sp: '#cfd2d0', spD: '#939a9a', mull: '#2a3a44' },
      { top: '#b8c6d8', mid: '#7389a8', bot: '#475f82', sp: '#d2d5d9', spD: '#98a0a9', mull: '#2f3844' },
      { top: '#7f9fb8', mid: '#466784', bot: '#2a4660', sp: '#6b7683', spD: '#4c5560', mull: '#1c242e' },
    ];
    const st = styles[Math.floor(rnd() * styles.length)];
    // 玻璃区与层间墙（spandrel）
    const winTop = 0.10, winBot = 0.80;
    for (let r = 0; r < rows; r++) {
      const y = r * rh;
      // 层间墙（凸出于玻璃面）
      auxRect(aux, 0, y + rh * winBot, W, rh * (1 - winBot), 146, 0.48, 0.28);
      const sg = g.createLinearGradient(0, y + rh * winBot, 0, y + rh);
      sg.addColorStop(0, st.sp); sg.addColorStop(0.75, st.spD); sg.addColorStop(1, st.sp);
      g.fillStyle = sg; g.fillRect(0, y + rh * winBot, W, rh * (1 - winBot));
      g.fillStyle = 'rgba(0,0,0,0.22)'; g.fillRect(0, y + rh * winBot, W, 2.5);
      g.fillStyle = 'rgba(255,255,255,0.28)'; g.fillRect(0, y + rh * winBot + 2.5, W, 1.5);
      for (let c = 0; c < cols; c++) {
        const x = c * cw, wy = y + rh * winTop, wh = rh * (winBot - winTop);
        auxRect(aux, x + 1, wy, cw - 2, wh, 96, 0.05, 0.62); // 玻璃片：凹、光滑、高金属
        const grd = g.createLinearGradient(x, wy, x + cw * 0.3, wy + wh);
        grd.addColorStop(0, st.top); grd.addColorStop(0.5, st.mid); grd.addColorStop(1, st.bot);
        g.fillStyle = grd; g.fillRect(x + 1, wy, cw - 2, wh);
        // 每片玻璃亮度差（真实幕墙每块反射角度不同）
        g.fillStyle = rnd() < 0.5 ? `rgba(255,255,255,${rnd() * 0.15})` : `rgba(6,16,34,${rnd() * 0.22})`;
        g.fillRect(x + 1, wy, cw - 2, wh);
        // 百叶 / 室内吊顶
        if (rnd() < 0.2) {
          const bh = wh * (0.25 + rnd() * 0.4);
          auxRect(aux, x + 2, wy + 1, cw - 4, bh, 130, 0.55, 0.05);
          g.fillStyle = 'rgba(226,228,226,0.5)'; g.fillRect(x + 2, wy + 1, cw - 4, bh);
          g.fillStyle = 'rgba(96,100,104,0.32)';
          for (let yy = wy + 3; yy < wy + bh; yy += 3.5) g.fillRect(x + 2, yy, cw - 4, 1);
        }
        // 斜向高光
        if (rnd() < 0.35) {
          g.save(); g.beginPath(); g.rect(x + 1, wy, cw - 2, wh); g.clip();
          g.fillStyle = 'rgba(255,255,255,0.13)';
          g.beginPath();
          g.moveTo(x + cw * 0.1, wy + wh); g.lineTo(x + cw * 0.55, wy); g.lineTo(x + cw * 0.85, wy); g.lineTo(x + cw * 0.4, wy + wh);
          g.closePath(); g.fill(); g.restore();
        }
        // 夜晚亮灯办公室
        if (rnd() < 0.34) {
          const cool = rnd() < 0.52;
          const lit = e.createLinearGradient(0, wy, 0, wy + wh);
          if (cool) { lit.addColorStop(0, '#eef4ff'); lit.addColorStop(0.5, '#c2d2ec'); lit.addColorStop(1, '#7e95ba'); }
          else { lit.addColorStop(0, '#ffe6b0'); lit.addColorStop(0.6, '#d8a65c'); lit.addColorStop(1, '#7e5a30'); }
          e.fillStyle = lit; e.fillRect(x + 2, wy + 1, cw - 4, wh - 2);
          // 吊顶灯带更亮
          e.fillStyle = 'rgba(255,252,240,0.55)'; e.fillRect(x + cw * 0.16, wy + wh * 0.12, cw * 0.68, wh * 0.1);
          // 百叶遮挡
          if (rnd() < 0.3) { e.fillStyle = 'rgba(0,0,0,0.45)'; e.fillRect(x + 2, wy + 1, cw - 4, wh * (0.25 + rnd() * 0.3)); }
        }
      }
    }
    // 竖向分格（细）/ 结构竖梃（每开间一根，粗）
    for (let c = 0; c <= cols; c++) {
      const x = c * cw;
      if (c % 2 === 0) {
        auxRect(aux, x - 3, 0, 6, H, 194, 0.4, 0.6);
        g.fillStyle = st.mull; g.fillRect(x - 3, 0, 6, H);
        g.fillStyle = 'rgba(255,255,255,0.14)'; g.fillRect(x - 3, 0, 1.5, H);
        e.fillStyle = '#000'; e.fillRect(x - 3, 0, 6, H);
      } else {
        auxRect(aux, x - 1.5, 0, 3, H, 186, 0.42, 0.6);
        g.fillStyle = st.mull; g.fillRect(x - 1.5, 0, 3, H);
        e.fillStyle = '#000'; e.fillRect(x - 1.5, 0, 3, H);
      }
    }
    // 横向层线
    for (let r = 0; r <= rows; r++) {
      const y = r * rh;
      auxRect(aux, 0, y + rh * winBot - 2, W, 5, 198, 0.4, 0.6);
      auxRect(aux, 0, y, W, 6, 172, 0.46, 0.35);
      g.fillStyle = 'rgba(20,28,38,0.65)'; g.fillRect(0, y + rh * winBot - 2, W, 3);
      g.fillStyle = 'rgba(235,240,246,0.6)'; g.fillRect(0, y, W, 4);
      g.fillStyle = 'rgba(0,0,0,0.35)'; g.fillRect(0, y + 4, W, 2);
    }
    // 整面幕墙的大尺度斜向天光反射
    g.save();
    const sheen = g.createLinearGradient(0, H * 0.1, W, H * 0.75);
    sheen.addColorStop(0, 'rgba(255,255,255,0)');
    sheen.addColorStop(0.42, 'rgba(255,255,255,0.10)');
    sheen.addColorStop(0.5, 'rgba(255,255,255,0.16)');
    sheen.addColorStop(0.58, 'rgba(255,255,255,0.09)');
    sheen.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = sheen; g.fillRect(0, 0, W, H);
    g.restore();
    // 裙房 / 大堂（底层，双倍层高）
    const gh = rh * 1.7;
    const gy = H - gh;
    auxRect(aux, 0, gy, W, gh, 170, 0.42, 0.5);
    g.fillStyle = '#39414b'; g.fillRect(0, gy, W, gh);
    const dg = g.createLinearGradient(0, gy, 0, H);
    dg.addColorStop(0, 'rgba(255,255,255,0.16)'); dg.addColorStop(0.15, 'rgba(255,255,255,0)'); dg.addColorStop(1, 'rgba(0,0,0,0.3)');
    g.fillStyle = dg; g.fillRect(0, gy, W, gh);
    // 入口雨棚
    g.fillStyle = '#20262e'; g.fillRect(0, gy - 2, W, 10);
    const pillars = 3;
    for (let c = 0; c < pillars; c++) {
      const px = c * (W / pillars);
      g.fillStyle = '#4a535e'; g.fillRect(px, gy, 16, gh); g.fillRect(px + W / pillars - 16, gy, 16, gh);
      e.fillStyle = '#000'; e.fillRect(px, gy, 16, gh); e.fillRect(px + W / pillars - 16, gy, 16, gh);
    }
    for (let c = 0; c < pillars; c++) {
      const x = c * (W / pillars) + 16, w = W / pillars - 32, y = gy + gh * 0.16, h = gh * 0.72;
      drawGlass(g, x, y, w, h, rnd, { curtains: 0, blinds: 0, aux });
      g.fillStyle = 'rgba(250,220,160,0.30)'; g.fillRect(x + 2, y + h * 0.35, w - 4, h * 0.62);
      g.fillStyle = '#232930';
      g.fillRect(x + w * 0.5 - 2, y, 4, h);
      g.fillRect(x, y + h * 0.3, w, 3);
      // 大堂夜景：明亮暖光
      const lit = e.createLinearGradient(0, y, 0, y + h);
      lit.addColorStop(0, '#fff3d4'); lit.addColorStop(0.5, '#f4c886'); lit.addColorStop(1, '#b8844a');
      e.fillStyle = lit; e.fillRect(x + 1, y + 1, w - 2, h - 2);
      e.fillStyle = '#000';
      e.fillRect(x + w * 0.5 - 2, y, 4, h); e.fillRect(x, y + h * 0.3, w, 3);
    }
    g.fillStyle = '#dde2e8'; g.fillRect(0, gy - 8, W, 6);
    // 顶部女儿墙
    auxRect(aux, 0, 0, W, 20, 156, 0.55, 0.2);
    g.fillStyle = st.sp; g.fillRect(0, 0, W, 16);
    g.fillStyle = 'rgba(255,255,255,0.35)'; g.fillRect(0, 0, W, 3);
    g.fillStyle = 'rgba(0,0,0,0.35)'; g.fillRect(0, 16, W, 4);
    edgeShade(g, W, H);
  });
}

// ---------------------------------------------------------------------------
// 工业立面：压型钢板 + 锈迹 + 高窗 + 卷帘门 + 管道与警示条
// ---------------------------------------------------------------------------
function paintIndustrial(rnd, floors, bays, level) {
  const W = 384, H = 768;
  return canvasPair(W, H, (g, e, _W, _H, aux) => {
    const pal = [['#9aa0a6', '#7e848b'], ['#a4a79e', '#878b82'], ['#8f959d', '#747a82'], ['#b0aa9c', '#948d7f'], ['#97948d', '#7a776f']][Math.floor(rnd() * 5)];
    g.fillStyle = pal[0]; g.fillRect(0, 0, W, H);
    // 压型钢板竖肋：亮肋 + 暗槽（凹槽 + 凸肋写入高度/粗糙度）
    for (let x = 0; x < W; x += 8) {
      g.fillStyle = 'rgba(0,0,0,0.16)'; g.fillRect(x, 0, 2.5, H);
      g.fillStyle = 'rgba(255,255,255,0.13)'; g.fillRect(x + 4, 0, 2, H);
      auxRect(aux, x, 0, 2.5, H, 96, 0.52, 0.55);
      auxRect(aux, x + 4, 0, 2, H, 164, 0.46, 0.55);
    }
    wallGrain(g, rnd, W, H, 2200);
    // 锈迹（从板缝往下流）
    for (let i = 0; i < 26; i++) {
      const x = rnd() * W, y = rnd() * H * 0.55, hh = 40 + rnd() * 200;
      const grd = g.createLinearGradient(0, y, 0, y + hh);
      grd.addColorStop(0, 'rgba(118,70,38,0.30)');
      grd.addColorStop(1, 'rgba(118,70,38,0)');
      g.fillStyle = grd; g.fillRect(x, y, 2 + rnd() * 7, hh);
    }
    // 高窗
    const rows = Math.max(1, Math.floor(floors / 2));
    for (let r = 0; r < rows; r++) {
      const y = H * 0.09 + r * (H * 0.28 / rows);
      for (let b = 0; b < bays; b++) {
        const bw = W / bays, x = b * bw + bw * 0.15, w = bw * 0.7, wh = 30;
        auxRect(aux, x - 4, y - 4, w + 8, wh + 8, 176, 0.45, 0.5);
        g.fillStyle = 'rgba(0,0,0,0.3)'; g.fillRect(x - 4, y - 4, w + 8, wh + 8);
        g.fillStyle = '#3d4853'; g.fillRect(x - 3, y - 3, w + 6, wh + 6);
        drawGlass(g, x, y, w, wh, rnd, { curtains: 0, blinds: 0.2, aux });
        g.fillStyle = '#3d4853';
        for (let k = 1; k < 4; k++) {
          g.fillRect(x + (w * k) / 4 - 1.5, y, 3, wh);
          auxRect(aux, x + (w * k) / 4 - 1.5, y, 3, wh, 178, 0.42, 0.5);
        }
        auxRect(aux, x - 4, y + wh + 3, w + 8, 3, 196, 0.6, 0.05);
        g.fillStyle = 'rgba(255,255,255,0.5)'; g.fillRect(x - 4, y + wh + 3, w + 8, 3);
        if (rnd() < 0.32) {
          e.fillStyle = '#b8c8e8'; e.fillRect(x, y, w, wh * 0.75);
          e.fillStyle = '#000';
          for (let k = 1; k < 4; k++) e.fillRect(x + (w * k) / 4 - 1.5, y, 3, wh);
        }
      }
    }
    // 墙裙（下部混凝土 + 污渍）
    const skirtY = H * 0.74;
    auxRect(aux, 0, skirtY, W, H - skirtY, 150, 0.78, 0.04);
    auxRect(aux, 0, skirtY, W, 5, 104, 0.85, 0);
    g.fillStyle = pal[1]; g.fillRect(0, skirtY, W, H - skirtY);
    g.fillStyle = 'rgba(0,0,0,0.25)'; g.fillRect(0, skirtY, W, 4);
    for (let x = 0; x < W; x += 72) { g.fillStyle = 'rgba(0,0,0,0.16)'; g.fillRect(x, skirtY, 2, H - skirtY); }
    for (let i = 0; i < 30; i++) {
      const x = rnd() * W, y = H - rnd() * 120;
      g.fillStyle = `rgba(52,44,36,${0.06 + rnd() * 0.12})`;
      g.fillRect(x, y, 2 + rnd() * 9, 20 + rnd() * 100);
    }
    // 卷帘门 + 门套 + 防撞条
    const dw = W * 0.44, dh = H * 0.2, dx = W * 0.5 - dw / 2, dy = H - dh;
    auxRect(aux, dx - 9, dy - 8, dw + 18, dh + 8, 190, 0.42, 0.5);
    g.fillStyle = 'rgba(0,0,0,0.35)'; g.fillRect(dx - 9, dy - 8, dw + 18, dh + 8);
    g.fillStyle = '#596068'; g.fillRect(dx - 6, dy - 6, dw + 12, dh + 6);
    // 卷帘门片（每片独立高度，形成阶梯状凹凸）
    for (let y = dy; y < dy + dh; y += 8) auxRect(aux, dx, y, dw, 7, 116, 0.36, 0.7);
    const mg = g.createLinearGradient(0, dy, 0, dy + dh);
    mg.addColorStop(0, '#9aa1aa'); mg.addColorStop(1, '#7c848d');
    g.fillStyle = mg; g.fillRect(dx, dy, dw, dh);
    g.strokeStyle = 'rgba(0,0,0,0.30)'; g.lineWidth = 2;
    for (let y = dy + 6; y < dy + dh; y += 8) { g.beginPath(); g.moveTo(dx, y); g.lineTo(dx + dw, y); g.stroke(); }
    // 门两侧黄黑警示柱
    for (const px of [dx - 13, dx + dw + 5]) {
      auxRect(aux, px, dy - 4, 8, dh + 4, 208, 0.42, 0.5);
      g.fillStyle = '#d8b22a'; g.fillRect(px, dy - 4, 8, dh + 4);
      g.fillStyle = '#23262a';
      for (let y = dy; y < dy + dh; y += 16) g.fillRect(px, y, 8, 8);
    }
    // 工作灯（夜晚发光）
    const wl = e.createLinearGradient(0, dy - 30, 0, dy);
    wl.addColorStop(0, '#ffe0a0'); wl.addColorStop(0.6, '#a07838'); wl.addColorStop(1, '#3a2a10');
    e.fillStyle = wl; e.fillRect(dx + dw * 0.08, dy - 24, dw * 0.84, 16);
    g.fillStyle = '#343b42'; g.fillRect(dx + dw * 0.04, dy - 28, dw * 0.92, 6);
    // 外墙管道（竖管 + 卡箍）
    const px0 = rnd() < 0.5 ? W * 0.08 : W * 0.9;
    auxRect(aux, px0, H * 0.06, 10, H * 0.9, 214, 0.38, 0.72);
    g.fillStyle = 'rgba(0,0,0,0.3)'; g.fillRect(px0 + 4, H * 0.06, 10, H * 0.9);
    g.fillStyle = '#8c949c'; g.fillRect(px0, H * 0.06, 10, H * 0.9);
    g.fillStyle = 'rgba(255,255,255,0.3)'; g.fillRect(px0 + 1.5, H * 0.06, 2.5, H * 0.9);
    for (let y = H * 0.1; y < H * 0.95; y += 70) { g.fillStyle = '#5b626a'; g.fillRect(px0 - 2, y, 14, 5); }
    // 铭牌
    g.fillStyle = '#e6e4dc'; g.fillRect(W * 0.1, skirtY + 14, W * 0.26, 26);
    g.fillStyle = '#2f3844'; g.fillRect(W * 0.115, skirtY + 21, W * 0.09, 12);
    g.fillStyle = '#6a7280'; g.fillRect(W * 0.225, skirtY + 23, W * 0.115, 4); g.fillRect(W * 0.225, skirtY + 30, W * 0.08, 4);
    edgeShade(g, W, H);
  });
}

// ---------------------------------------------------------------------------
// 变体构建
// ---------------------------------------------------------------------------
const TRIM = {
  concrete: 0xbdb9ae,
  concreteLight: 0xd2cec4,
  darkConcrete: 0x8f8d86,
  roof: 0x87867f,
  metal: 0x9aa1a8,
  metalLight: 0xc2c7cc,
  metalDark: 0x6e747b,
  tank: 0xc4beb0,
  chimney: 0xb5a79a,
  antenna: 0x7c8288,
  rail: 0x8fa2b3,
  pipe: 0x88909a,
};

function addBalconies(parts, rnd, w, d, floors, fh) {
  // 在前后立面上交错加 3D 阳台（楼板 + 玻璃栏板）
  for (let f = 1; f < floors; f += 2) {
    const front = f % 4 === 1;
    const zSign = front ? 1 : -1;
    const ox = (rnd() - 0.5) * (w - 3.0);
    const slabY = f * fh + 0.08;
    const out = 0.55;
    parts.push(box(2.5, 0.16, 0.95, ox, slabY, zSign * (d / 2 + out * 0.48), TRIM.concreteLight));
    parts.push(box(2.5, 0.78, 0.07, ox, slabY + 0.47, zSign * (d / 2 + out), TRIM.rail));
    parts.push(box(0.07, 0.78, 0.9, ox - 1.215, slabY + 0.47, zSign * (d / 2 + out * 0.48), TRIM.rail));
    parts.push(box(0.07, 0.78, 0.9, ox + 1.215, slabY + 0.47, zSign * (d / 2 + out * 0.48), TRIM.rail));
    // 阳台上的花箱
    if (rnd() < 0.4) parts.push(box(0.9, 0.35, 0.3, ox + (rnd() - 0.5) * 1.2, slabY + 0.36, zSign * (d / 2 + out * 0.8), 0x5f7a4a));
  }
}

// 墙挂空调外机（3D 小盒子）
function addACUnits(parts, rnd, w, d, floors, fh) {
  const n = 2 + Math.floor(rnd() * 3);
  for (let k = 0; k < n; k++) {
    const f = 1 + Math.floor(rnd() * Math.max(1, floors - 1));
    const side = rnd() < 0.5 ? -1 : 1;
    const z = (rnd() - 0.5) * (d - 1.6);
    parts.push(box(0.42, 0.6, 0.85, side * (w / 2 + 0.21), f * fh + 1.25, z, TRIM.metalLight));
    parts.push(box(0.05, 0.5, 0.6, side * (w / 2 + 0.44), f * fh + 1.25, z, TRIM.metalDark));
  }
}

// 落水管
function addDrainPipes(parts, w, d, h) {
  parts.push(cyl(0.06, 0.06, h, 6, w / 2 - 0.1, h / 2, d / 2 + 0.06, TRIM.metalDark));
  parts.push(cyl(0.06, 0.06, h, 6, -w / 2 + 0.1, h / 2, -d / 2 - 0.06, TRIM.metalDark));
}

// 屋顶水箱（带支架）
function addWaterTank(parts, x, y, z, r = 0.62, hgt = 1.5) {
  parts.push(cyl(r, r, hgt, 12, x, y + 0.45 + hgt / 2, z, TRIM.tank));
  parts.push(cyl(r + 0.06, r + 0.06, 0.1, 12, x, y + 0.45 + hgt, z, TRIM.metalDark));
  parts.push(cyl(r * 0.2, r + 0.04, 0.32, 12, x, y + 0.45 + hgt + 0.2, z, TRIM.metalDark));
  for (const [lx, lz] of [[-0.7, -0.7], [0.7, -0.7], [-0.7, 0.7], [0.7, 0.7]]) {
    parts.push(box(0.12, 0.5, 0.12, x + lx * r, y + 0.25, z + lz * r, TRIM.metalDark));
  }
}

// 平屋面女儿墙
function addParapet(parts, w, d, h, ph = 0.6, pt = 0.24) {
  parts.push(box(w, ph, pt, 0, h + ph / 2, -d / 2 + pt / 2, TRIM.concrete));
  parts.push(box(w, ph, pt, 0, h + ph / 2, d / 2 - pt / 2, TRIM.concrete));
  parts.push(box(pt, ph, d, -w / 2 + pt / 2, h + ph / 2, 0, TRIM.concrete));
  parts.push(box(pt, ph, d, w / 2 - pt / 2, h + ph / 2, 0, TRIM.concrete));
  // 压顶
  parts.push(box(w + 0.08, 0.08, pt + 0.08, 0, h + ph + 0.04, -d / 2 + pt / 2, TRIM.concreteLight));
  parts.push(box(w + 0.08, 0.08, pt + 0.08, 0, h + ph + 0.04, d / 2 - pt / 2, TRIM.concreteLight));
  parts.push(box(pt + 0.08, 0.08, d + 0.08, -w / 2 + pt / 2, h + ph + 0.04, 0, TRIM.concreteLight));
  parts.push(box(pt + 0.08, 0.08, d + 0.08, w / 2 - pt / 2, h + ph + 0.04, 0, TRIM.concreteLight));
}

function addRoofAC(parts, rnd, w, d, h, count = 1) {
  for (let k = 0; k < count; k++) {
    const ux = (rnd() - 0.5) * (w - 3.0), uz = (rnd() - 0.5) * (d - 3.0);
    parts.push(box(1.5, 0.85, 1.1, ux, h + 0.6, uz, TRIM.metal));
    parts.push(cyl(0.34, 0.34, 0.2, 10, ux - 0.3, h + 1.12, uz, TRIM.metalDark));
    parts.push(cyl(0.34, 0.34, 0.2, 10, ux + 0.3, h + 1.12, uz, TRIM.metalDark));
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
  const roofParts = [];
  parts.push(box(w - 0.2, 0.22, d - 0.2, 0, h + 0.11, 0, TRIM.roof));
  if (level === 1) {
    const rh = 1.7 + rnd() * 0.7;
    const roofHex = [0x9c4a34, 0x8a4438, 0x7d4c3c, 0xa2583c, 0x73503f][Math.floor(rnd() * 5)];
    // 屋檐挑出 + 瓦面
    parts.push(box(w + 0.7, 0.16, d + 0.7, 0, h + 0.24, 0, 0xd8d2c6));
    roofParts.push(gable(w + 0.62, d + 0.62, rh, roofHex, 0, h + 0.3, 0));
    // 屋脊瓦
    roofParts.push(box(0.28, 0.14, d + 0.66, 0, h + 0.3 + rh + 0.04, 0, 0x6b4436));
    // 老虎窗
    if (idx !== 1) {
      const dz = d * 0.2;
      parts.push(box(1.1, 0.95, 1.1, 0, h + 0.3 + rh * 0.42, dz, 0xe9e1d2));
      roofParts.push(gable(1.3, 1.3, 0.45, roofHex, 0, h + 0.3 + rh * 0.42 + 0.47, dz));
    }
    const cx = (rnd() - 0.5) * w * 0.5;
    parts.push(box(0.55, rh + 0.9, 0.55, cx, h + 0.3 + (rh + 0.9) / 2 - 0.2, -d * 0.2, 0x8a5a4a));
    parts.push(box(0.66, 0.12, 0.66, cx, h + 0.3 + rh + 0.72, -d * 0.2, 0x6f4a3c));
    addDrainPipes(parts, w, d, h);
  } else {
    addParapet(parts, w, d, h, 0.62, 0.24);
    addRoofAC(parts, rnd, w, d, h, 1);
    addDrainPipes(parts, w, d, h);
    addACUnits(parts, rnd, w, d, floors, fh);
    if (level === 2) {
      // 楼梯间 + 水箱
      parts.push(box(w * 0.3, 1.6, d * 0.32, w * 0.18, h + 0.8, -d * 0.12, TRIM.concreteLight));
      parts.push(box(w * 0.3 + 0.16, 0.12, d * 0.32 + 0.16, w * 0.18, h + 1.66, -d * 0.12, TRIM.roof));
      parts.push(box(0.7, 1.1, 0.08, w * 0.18, h + 0.6, -d * 0.12 + d * 0.16 + 0.03, 0x5c5348));
      addWaterTank(parts, -w * 0.2, h + 0.62, d * 0.16, 0.62, 1.45);
      addBalconies(parts, rnd, w, d, floors, fh);
    } else {
      // 高层：退台塔冠 + 设备层 + 天线
      const pw = w * 0.56, pd = d * 0.56;
      parts.push(box(pw, 1.9, pd, 0, h + 1.05, 0, TRIM.concreteLight));
      parts.push(box(pw + 0.2, 0.16, pd + 0.2, 0, h + 2.08, 0, TRIM.concrete));
      parts.push(box(pw * 0.62, 1.0, pd * 0.62, 0, h + 2.6, 0, TRIM.metal));
      parts.push(box(pw * 0.62 + 0.14, 0.1, pd * 0.62 + 0.14, 0, h + 3.14, 0, TRIM.metalLight));
      parts.push(cyl(0.05, 0.1, 5.0, 6, 0.45, h + 3.1 + 2.5, 0.35, TRIM.antenna));
      parts.push(cyl(0.04, 0.07, 3.2, 6, -0.5, h + 3.1 + 1.6, -0.3, TRIM.antenna));
      parts.push(box(1.6, 0.12, 0.12, 0.45, h + 6.4, 0.35, TRIM.antenna));
      addBalconies(parts, rnd, w, d, Math.min(floors, 12), fh);
      addWaterTank(parts, -w * 0.3, h + 0.62, -d * 0.28, 0.55, 1.3);
    }
  }
  return {
    type: 1, level, w, d, h, wallGeo, ...tex,
    trimGeo: mergeGeometries(parts, false),
    roofGeo: roofParts.length ? mergeGeometries(roofParts, false) : null,
    roughness: 1.0, metalness: 1.0,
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
  if (level === 1) {
    // 入口雨棚 + 立式店招 + 屋顶空调机组
    parts.push(box(w + 0.8, 0.22, d + 0.8, 0, h * 0.335, 0, 0x8d939a));
    parts.push(box(w + 0.86, 0.08, d + 0.86, 0, h * 0.335 + 0.14, 0, TRIM.metalLight));
    const signHex = [0xb23a34, 0x2a5fa8, 0x2c7a52, 0xc07a22, 0x6a468c][Math.floor(rnd() * 5)];
    parts.push(box(w * 0.62, 0.78, 0.16, 0, h * 0.335 + 0.66, d / 2 + 0.08, signHex));
    parts.push(box(w * 0.56, 0.58, 0.1, 0, h * 0.335 + 0.66, d / 2 + 0.12, 0xf6f1e2));
    for (let k = 0; k < 4; k++) parts.push(box(w * 0.07, 0.3, 0.04, -w * 0.17 + k * w * 0.115, h * 0.335 + 0.66, d / 2 + 0.18, signHex));
    addParapet(parts, w, d, h, 0.5, 0.24);
    addRoofAC(parts, rnd, w, d, h, 2);
    addDrainPipes(parts, w, d, h);
  } else {
    addParapet(parts, w, d, h, level === 3 ? 0.95 : 0.6, 0.26);
    if (level === 2) {
      addRoofAC(parts, rnd, w, d, h, 2);
      parts.push(box(w * 0.3, 1.2, d * 0.26, -w * 0.18, h + 0.6, d * 0.16, TRIM.concreteLight));
      addWaterTank(parts, w * 0.22, h + 0.05, -d * 0.2, 0.55, 1.3);
    } else {
      // 高层写字楼：竖向装饰肋 + 退台塔冠 + 桅杆
      for (const [sx, sz] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
        parts.push(box(0.42, h - 9, 0.42, sx * (w / 2 - 0.1), 4.5 + (h - 9) / 2, sz * (d / 2 - 0.1), TRIM.metalLight));
      }
      parts.push(box(w * 0.64, 2.2, d * 0.64, 0, h + 1.2, 0, TRIM.concreteLight));
      parts.push(box(w * 0.64 + 0.24, 0.16, d * 0.64 + 0.24, 0, h + 2.38, 0, TRIM.metalLight));
      parts.push(box(w * 0.42, 1.2, d * 0.42, 0, h + 3.0, 0, TRIM.metal));
      parts.push(cyl(0.06, 0.12, 6.5, 6, 0, h + 3.6 + 3.25, 0, TRIM.antenna));
      parts.push(cyl(0.03, 0.05, 2.4, 6, 0, h + 3.6 + 6.5 + 1.0, 0, 0xb84a3a));
      addRoofAC(parts, rnd, w * 0.8, d * 0.8, h + 2.4, 2);
    }
  }
  return {
    type: 2, level, w, d, h, wallGeo, ...tex,
    trimGeo: mergeGeometries(parts, false),
    roofGeo: null,
    roughness: 1.0, metalness: 1.0,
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
  // 侧墙外挂管道
  parts.push(cyl(0.12, 0.12, h * 0.86, 8, w / 2 + 0.16, h * 0.45, -d * 0.25, TRIM.pipe));
  parts.push(cyl(0.12, 0.12, h * 0.86, 8, w / 2 + 0.16, h * 0.45, -d * 0.05, TRIM.pipe));
  if (level === 1) {
    parts.push(gable(w + 0.4, d + 0.4, 1.3 + rnd() * 0.4, 0x8a949c, 0, h + 0.2, 0));
    parts.push(box(0.3, 0.12, d + 0.44, 0, h + 1.58, 0, 0x6e7880));
    parts.push(cyl(0.26, 0.3, 1.1, 10, w * 0.25, h + 1.75, -d * 0.2, TRIM.metalDark));
    parts.push(cyl(0.36, 0.3, 0.16, 10, w * 0.25, h + 2.36, -d * 0.2, TRIM.metal));
    parts.push(cyl(0.26, 0.3, 1.1, 10, -w * 0.22, h + 1.75, d * 0.18, TRIM.metalDark));
    parts.push(cyl(0.36, 0.3, 0.16, 10, -w * 0.22, h + 2.36, d * 0.18, TRIM.metal));
  } else if (level === 2) {
    parts.push(gable(w + 0.4, d + 0.4, 1.7 + rnd() * 0.3, 0x7f8991, 0, h + 0.2, 0));
    parts.push(box(0.34, 0.14, d + 0.44, 0, h + 2.02, 0, 0x66707a));
    // 屋面通风天窗（顺坡长条）
    parts.push(box(w * 0.5, 0.85, d * 0.3, 0, h + 1.9, 0, TRIM.metalLight));
    parts.push(box(w * 0.52, 0.12, d * 0.32, 0, h + 2.36, 0, TRIM.metalDark));
    parts.push(cyl(0.32, 0.34, 1.4, 10, w * 0.26, h + 1.8, -d * 0.24, TRIM.metalDark));
  } else {
    addParapet(parts, w, d, h, 0.72, 0.28);
    // 烟囱（带箍）
    const sx = w * 0.3, sz = -d * 0.26;
    parts.push(cyl(0.42, 0.64, 9.0, 12, sx, h + 4.5, sz, TRIM.chimney));
    for (const ry of [h + 2.2, h + 5.2, h + 8.2]) parts.push(cyl(0.56, 0.6, 0.22, 12, sx, ry, sz, 0x8a6a5a));
    parts.push(cyl(0.48, 0.48, 0.5, 12, sx, h + 9.1, sz, 0x8a4a3a));
    // 储罐 + 管廊 + 机组
    parts.push(cyl(1.0, 1.0, 2.2, 14, -w * 0.22, h + 1.3, d * 0.2, TRIM.tank));
    parts.push(cyl(1.04, 1.04, 0.14, 14, -w * 0.22, h + 1.0, d * 0.2, TRIM.metalDark));
    parts.push(cyl(0.3, 1.02, 0.5, 14, -w * 0.22, h + 2.65, d * 0.2, TRIM.metal));
    parts.push(box(1.8, 0.9, 1.2, -w * 0.16, h + 0.65, -d * 0.22, TRIM.metal));
    parts.push(cyl(0.3, 0.3, 0.22, 10, -w * 0.16, h + 1.2, -d * 0.22, TRIM.metalDark));
    parts.push(box(w * 0.62, 0.28, 0.36, 0, h + 0.8, -d * 0.02, TRIM.pipe));
    parts.push(box(0.36, 0.8, 0.36, -w * 0.28, h + 0.4, -d * 0.02, TRIM.metalDark));
    parts.push(box(0.36, 0.8, 0.36, w * 0.26, h + 0.4, -d * 0.02, TRIM.metalDark));
  }
  return {
    type: 3, level, w, d, h, wallGeo, ...tex,
    trimGeo: mergeGeometries(parts, false),
    roofGeo: null,
    roughness: 1.0, metalness: 1.0,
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