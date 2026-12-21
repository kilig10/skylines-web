import * as THREE from 'three';
import { WORLD, ZONE_R, ZONE_C, ZONE_I, clamp } from './core/config.js';
import { createState, buildRoad, zoneAt, bulldozeAt, placePlant } from './core/city.js';
import { simStep, advanceDays } from './core/sim.js';
import { saveLocal, loadLocal, hasLocal, exportFile, applyData } from './core/save.js';
import { createView } from './render/view.js';
import { createHud } from './ui/hud.js';

const view = createView(document.getElementById('viewport'));
const hud = createHud();
const canvas = view.renderer.domElement;

let state = createState();
let tool = 'none';
// 调试入口：控制台可用 __skylines.state 查看/修改游戏状态
window.__skylines = {
  get state() { return state; }, view, advanceDays: (n) => advanceDays(state, n),
  // 调试用：按格子坐标直接调用游戏操作
  buildRoad: (x, z) => buildRoad(state, x, z),
  zoneAt: (x, z, t) => zoneAt(state, x, z, t),
  placePlant: (x, z, kind) => placePlant(state, x, z, kind),
  bulldozeAt: (x, z) => bulldozeAt(state, x, z),
};
let painting = false;
let lastPaintKey = '';
let lastPaintCell = null;

// 鼠标快速拖动时事件会跳格，用 Bresenham 补齐中间经过的格子
function paintLine(from, to) {
  let x0 = from[0], z0 = from[1];
  const x1 = to[0], z1 = to[1];
  const dx = Math.abs(x1 - x0), dz = Math.abs(z1 - z0);
  const sx = x0 < x1 ? 1 : -1, sz = z0 < z1 ? 1 : -1;
  let err = dx - dz;
  let guard = 0;
  while (guard++ < 512) {
    applyToolAt(x0, z0);
    if (x0 === x1 && z0 === z1) break;
    const e2 = 2 * err;
    let stepX = 0, stepZ = 0;
    if (e2 > -dz) { err -= dz; stepX = sx; }
    if (e2 < dx) { err += dx; stepZ = sz; }
    if (stepX && stepZ) {
      // 四连通：斜向走时拆成两小步（先横后纵），避免道路/道路网只在角上相接
      x0 += stepX;
      applyToolAt(x0, z0);
      z0 += stepZ;
    } else {
      x0 += stepX; z0 += stepZ;
    }
  }
}

const TOOL_COLOR = {
  none: null,
  road: 0xf4f4f4,
  zone1: 0x4caf50,
  zone2: 0x2f8fe6,
  zone3: 0xf2b632,
  bulldoze: 0xf44336,
  power: 0xffd23f,
  water: 0x35c4f0,
};
const isPlantTool = (t) => t === 'power' || t === 'water';

// ---------- 工具 ----------
function setTool(t) {
  tool = t;
  lastPaintKey = '';
  // 视角工具下允许左键拖动旋转镜头；选中建造工具时左键留给建造
  view.controls.mouseButtons.LEFT = t === 'none' ? THREE.MOUSE.ROTATE : null;
  hud.update(state, tool);
}
view.controls.mouseButtons.LEFT = THREE.MOUSE.ROTATE;

function applyToolAt(x, z) {
  let err = null;
  if (tool === 'road') err = buildRoad(state, x, z);
  else if (tool === 'zone1') err = zoneAt(state, x, z, ZONE_R);
  else if (tool === 'zone2') err = zoneAt(state, x, z, ZONE_C);
  else if (tool === 'zone3') err = zoneAt(state, x, z, ZONE_I);
  else if (tool === 'bulldoze') bulldozeAt(state, x, z);
  else if (tool === 'power') err = placePlant(state, x, z, 'power');
  else if (tool === 'water') err = placePlant(state, x, z, 'water');
  if (err) hud.toast(err);
}

// ---------- 鼠标交互 ----------
canvas.addEventListener('contextmenu', (e) => e.preventDefault());

canvas.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || tool === 'none') return;
  const cell = view.pickCell(e.clientX, e.clientY);
  if (!cell) return;
  painting = !isPlantTool(tool); // 电厂/水站只单击放置一座，不随拖动连建
  lastPaintKey = cell[0] + ',' + cell[1];
  lastPaintCell = cell;
  applyToolAt(cell[0], cell[1]);
  try { canvas.setPointerCapture(e.pointerId); } catch (_) {}
});

canvas.addEventListener('pointermove', (e) => {
  const cell = view.pickCell(e.clientX, e.clientY);
  view.setHover(cell, TOOL_COLOR[tool]);
  if (!painting || !cell) return;
  const key = cell[0] + ',' + cell[1];
  if (key === lastPaintKey) return;
  lastPaintKey = key;
  if (lastPaintCell) paintLine(lastPaintCell, cell);
  else applyToolAt(cell[0], cell[1]);
  lastPaintCell = cell;
});

function endPaint() { painting = false; lastPaintKey = ''; lastPaintCell = null; }
canvas.addEventListener('pointerup', endPaint);
canvas.addEventListener('pointercancel', endPaint);
window.addEventListener('pointerup', endPaint);

// ---------- 按钮 ----------
for (const btn of document.querySelectorAll('.tool')) {
  btn.addEventListener('click', () => { setTool(btn.dataset.tool); btn.blur(); });
}
for (const btn of document.querySelectorAll('.speed')) {
  btn.addEventListener('click', () => {
    state.paused = false;
    state.speed = Number(btn.dataset.speed);
    hud.update(state, tool);
    btn.blur();
  });
}
const pauseBtn = document.getElementById('btn-pause');
function togglePause() {
  state.paused = !state.paused;
  hud.update(state, tool);
}
pauseBtn.addEventListener('click', () => { togglePause(); pauseBtn.blur(); });

document.getElementById('btn-save').addEventListener('click', (e) => {
  hud.toast(saveLocal(state) ? '已保存到浏览器本地' : '保存失败：浏览器存储不可用');
  e.currentTarget.blur();
});
document.getElementById('btn-load').addEventListener('click', (e) => {
  if (loadLocal(state)) {
    view.resetCars();
    hud.toast('已读取存档');
  } else {
    hud.toast(hasLocal() ? '读取失败：存档损坏' : '没有找到本地存档');
  }
  hud.update(state, tool);
  e.currentTarget.blur();
});
document.getElementById('btn-export').addEventListener('click', (e) => {
  exportFile(state);
  hud.toast('已导出存档文件，可发给朋友导入');
  e.currentTarget.blur();
});
const fileInput = document.getElementById('file-input');
document.getElementById('btn-import').addEventListener('click', (e) => { fileInput.click(); e.currentTarget.blur(); });
fileInput.addEventListener('change', async () => {
  const f = fileInput.files && fileInput.files[0];
  if (!f) return;
  try {
    const text = await f.text();
    applyData(state, JSON.parse(text));
    view.resetCars();
    hud.toast('导入成功');
  } catch (err) {
    hud.toast('导入失败：文件不是有效的存档');
  }
  fileInput.value = '';
  hud.update(state, tool);
});
document.getElementById('btn-new').addEventListener('click', (e) => {
  e.currentTarget.blur();
  if (!window.confirm('确定要重新开始吗？当前进度不会自动保留（建议先导出）。')) return;
  state = createState();
  view.resetCars();
  hud.toast('新的城市开始了');
  hud.update(state, tool);
});

// ---------- 键盘 ----------
const keys = new Set();
window.addEventListener('keydown', (e) => {
  const tag = e.target && e.target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA') return;
  keys.add(e.code);
  if (e.code === 'Space') { e.preventDefault(); togglePause(); }
  else if (e.code === 'KeyR') setTool('road');
  else if (e.code === 'KeyB' || e.code === 'KeyX') setTool('bulldoze');
  else if (e.code === 'Digit1') setTool('zone1');
  else if (e.code === 'Digit2') setTool('zone2');
  else if (e.code === 'Digit3') setTool('zone3');
  else if (e.code === 'Escape') setTool('none');
  else if (e.code === 'KeyT') { state.day += 15; hud.toast('时间快进 4 小时'); } // 快速切换昼夜看效果
});
window.addEventListener('keyup', (e) => keys.delete(e.code));
window.addEventListener('blur', () => keys.clear());

// ---------- 镜头键盘平移 ----------
const fwd = new THREE.Vector3();
const right = new THREE.Vector3();
function updateCameraPan(dt) {
  let mx = 0, mz = 0;
  if (keys.has('KeyW') || keys.has('ArrowUp')) mz += 1;
  if (keys.has('KeyS') || keys.has('ArrowDown')) mz -= 1;
  if (keys.has('KeyD') || keys.has('ArrowRight')) mx += 1;
  if (keys.has('KeyA') || keys.has('ArrowLeft')) mx -= 1;
  if (!mx && !mz) return;
  const c = view.camera, t = view.controls.target;
  fwd.subVectors(t, c.position);
  fwd.y = 0; fwd.normalize();
  right.set(-fwd.z, 0, fwd.x);
  const sp = c.position.distanceTo(t) * 0.9 * dt;
  const dx = (fwd.x * mz + right.x * mx) * sp;
  const dz = (fwd.z * mz + right.z * mx) * sp;
  const lim = WORLD / 2 + 40;
  const nx = clamp(t.x + dx, -lim, lim), nz = clamp(t.z + dz, -lim, lim);
  c.position.x += nx - t.x; c.position.z += nz - t.z;
  t.x = nx; t.z = nz;
}

// ---------- 启动时自动读取本地存档 ----------
if (hasLocal() && loadLocal(state)) {
  setTimeout(() => hud.toast('已载入上次的进度'), 400);
}

// ---------- 主循环 ----------
let lastFrame = performance.now();
let hudAcc = 0, autoAcc = 0;

function frame() {
  requestAnimationFrame(frame);
  const now = performance.now();
  const dt = Math.min((now - lastFrame) / 1000, 0.1);
  lastFrame = now;

  simStep(state, dt);

  const roadsDirty = state.dirtyRoads, zonesDirty = state.dirtyZones, bDirty = state.dirtyBuildings;
  if (roadsDirty) { view.syncRoads(state); state.dirtyRoads = false; }
  if (zonesDirty) { view.syncZones(state); state.dirtyZones = false; }
  if (bDirty) { view.syncBuildings(state); view.syncUtilities(state); state.dirtyBuildings = false; }
  if (roadsDirty || zonesDirty || bDirty) view.syncTrees(state);

  view.updateCars(dt, state);
  view.updatePeds(dt, state);
  updateCameraPan(dt);
  view.controls.update();
  view.updateEnv(state, dt);
  view.render();

  hudAcc += dt;
  if (hudAcc >= 0.15) { hudAcc = 0; hud.update(state, tool); }
  autoAcc += dt;
  if (autoAcc >= 15) { autoAcc = 0; saveLocal(state); }
}
hud.update(state, tool);
frame();

window.addEventListener('beforeunload', () => saveLocal(state));