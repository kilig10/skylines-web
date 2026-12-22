// 2D 小地图：河流 / 道路 / 建筑 / 设施 + 相机视野，点击可让镜头跳过去
import { N, WORLD, idx, riverDepth, ROAD_INFO, PLANT_SPECS, ZONE_R, ZONE_C, isElevType, isOneWayType, codeType, codeDens } from '../core/config.js';

const CELL_W = 3; // 基础图每格 3 像素（288 × 288）

const PLANT_COLOR = {
  power: '#ffd23f', water: '#35c4f0', sewage: '#a78bfa', garbage: '#c9a07a', fire: '#ff5a45',
  health: '#ff7d9e', edu: '#9be37a', police: '#5b8cff', park: '#3ddc97', bus: '#7fe3ff',
};

export function createMinimap({ canvas, onJump }) {
  const ctx = canvas.getContext('2d');
  const base = document.createElement('canvas');
  const BW = N * CELL_W;
  base.width = BW; base.height = BW;
  const bctx = base.getContext('2d');
  const riverMask = new Uint8Array(N * N);
  for (let z = 0; z < N; z++) for (let x = 0; x < N; x++) {
    const wx = (x - (N - 1) / 2) * 8, wz = (z - (N - 1) / 2) * 8;
    const d = riverDepth(wx, wz);
    riverMask[z * N + x] = d > 0.55 ? 2 : d > 0.06 ? 1 : 0;
  }
  let dirty = true;
  let lastSig = '';

  // 把游戏状态画到 1 像素/格的基础图上
  function rebuildBase(s) {
    bctx.fillStyle = '#1c2b24';
    bctx.fillRect(0, 0, BW, BW);
    // 河流
    for (let z = 0; z < N; z++) {
      for (let x = 0; x < N; x++) {
        const m = riverMask[z * N + x];
        if (!m) continue;
        bctx.fillStyle = m === 2 ? '#1d5d8c' : '#2a6079';
        bctx.fillRect(x * CELL_W, z * CELL_W, CELL_W, CELL_W);
      }
    }
    // 区划（很淡的底色）
    if (s.zones) {
      for (let i = 0; i < N * N; i++) {
        const c = s.zones[i];
        if (!c) continue;
        const t = codeType(c), d = codeDens(c);
        bctx.fillStyle = t === ZONE_R ? 'rgba(70,140,86,.42)' : t === ZONE_C ? 'rgba(64,120,190,.42)' : 'rgba(170,140,50,.42)';
        bctx.fillRect((i % N) * CELL_W, ((i / N) | 0) * CELL_W, CELL_W, CELL_W);
        if (d >= 1) { bctx.fillStyle = 'rgba(255,255,255,.07)'; bctx.fillRect((i % N) * CELL_W, ((i / N) | 0) * CELL_W, CELL_W, CELL_W); }
      }
    }
    // 道路
    if (s.roads) {
      for (let i = 0; i < N * N; i++) {
        const t = s.roads[i];
        if (!t) continue;
        const def = ROAD_INFO[t];
        let col = '#d8dee5';
        if (isElevType(t)) col = '#ff9d42';
        else if (def && def.kind === 'highway') col = '#f7c948';
        else if (def && def.kind === 'bus') col = '#47c1a8';
        else if (isOneWayType(t)) col = '#aebccd';
        bctx.fillStyle = col;
        bctx.fillRect((i % N) * CELL_W, ((i / N) | 0) * CELL_W, CELL_W, CELL_W);
      }
    }
    // 建筑
    if (s.buildings) {
      for (const b of s.buildings) {
        const lv = Math.min(1, (b.level || 1) / 4);
        const base3 = b.type === ZONE_R ? [88, 208, 106] : b.type === ZONE_C ? [74, 163, 240] : [242, 182, 50];
        const boost = 0.72 + lv * 0.5;
        const r = Math.min(255, base3[0] * boost) | 0, g = Math.min(255, base3[1] * boost) | 0, bl = Math.min(255, base3[2] * boost) | 0;
        bctx.fillStyle = `rgb(${r},${g},${bl})`;
        bctx.fillRect(b.x * CELL_W, b.z * CELL_W, CELL_W, CELL_W);
      }
    }
    // 设施
    if (s.plants) {
      for (const p of s.plants) {
        const def = PLANT_SPECS[p.spec];
        bctx.fillStyle = (def && PLANT_COLOR[def.kind]) || '#ffffff';
        bctx.fillRect(p.x * CELL_W, p.z * CELL_W, CELL_W + 1, CELL_W + 1);
      }
    }
  }

  function w2p(wx, wz) {
    return [((wx / WORLD) + 0.5) * canvas.width, ((wz / WORLD) + 0.5) * canvas.height];
  }

  function draw(s, view) {
    const W = canvas.width;
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, W, W);
    ctx.drawImage(base, 0, 0, W, W);
    if (!view) return;
    const cam = view.camera, tg = view.controls.target;
    // 视野锥（近似）：从相机地面投影点（限制在地图内）穿过注视点向前展开
    const [tx, tz] = w2p(tg.x, tg.z);
    let [cx, cz] = w2p(cam.position.x, cam.position.z);
    cx = Math.min(W - 3, Math.max(3, cx));
    cz = Math.min(W - 3, Math.max(3, cz));
    const dx = tx - cx, dz = tz - cz;
    const len = Math.hypot(dx, dz) || 1;
    const ux = dx / len, uz = dz / len;
    const ex = tx + ux * len * 0.5, ez = tz + uz * len * 0.5; // 视野向注视点前方再延伸一点
    const half = Math.max(15, len * 0.46);
    const nx = -uz, nz = ux;
    ctx.beginPath();
    ctx.moveTo(cx, cz);
    ctx.lineTo(ex + nx * half, ez + nz * half);
    ctx.lineTo(ex - nx * half, ez - nz * half);
    ctx.closePath();
    ctx.fillStyle = 'rgba(255,255,255,.10)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,.55)';
    ctx.lineWidth = 1.2;
    ctx.stroke();
    // 注视点
    ctx.beginPath();
    ctx.arc(tx, tz, 3.6, 0, Math.PI * 2);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.strokeStyle = 'rgba(0,0,0,.55)';
    ctx.lineWidth = 1;
    ctx.stroke();
    // 指北针
    ctx.fillStyle = 'rgba(255,255,255,.85)';
    ctx.font = 'bold 13px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('N', W - 16, 18);
    ctx.beginPath();
    ctx.moveTo(W - 16, 5); ctx.lineTo(W - 20, 11); ctx.lineTo(W - 12, 11);
    ctx.closePath(); ctx.fill();
  }

  function update(s, dt, view, force = false) {
    const sig = `${s.roadCount || 0}|${s.buildings ? s.buildings.length : 0}|${s.plants ? s.plants.length : 0}`;
    if (sig !== lastSig) { lastSig = sig; dirty = true; }
    if (dirty) { rebuildBase(s); dirty = false; }
    draw(s, view);
  }

  // 点击 / 拖动小地图 → 移动镜头
  let dragging = false;
  function jump(e) {
    const r = canvas.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return;
    const u = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    const v = Math.min(1, Math.max(0, (e.clientY - r.top) / r.height));
    if (onJump) onJump((u - 0.5) * WORLD, (v - 0.5) * WORLD);
  }
  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    dragging = true;
    try { canvas.setPointerCapture(e.pointerId); } catch (_) {}
    jump(e);
  });
  canvas.addEventListener('pointermove', (e) => { if (dragging) jump(e); });
  const end = () => { dragging = false; };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);
  window.addEventListener('pointerup', end);

  return { update, markDirty() { dirty = true; } };
}