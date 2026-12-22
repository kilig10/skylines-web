import * as THREE from 'three';
import { N, CELL, WORLD, ZONE_R, ZONE_C, ZONE_I, clamp, ROAD_INFO, DENS_INFO, PLANT_SPECS, zoneCode, ECO } from './core/config.js';
import { createState, buildRoad, zoneAt, bulldozeAt, placePlant } from './core/city.js';
import { simStep, advanceDays } from './core/sim.js';
import { updateEnvironment } from './core/environment.js';
import { rushFactor } from './core/traffic.js';
import { saveLocal, loadLocal, hasLocal, exportFile, applyData, serialize } from './core/save.js';
import { createAudio } from './core/audio.js';
import { createView } from './render/view.js';
import { createHud } from './ui/hud.js';

let state = createState();
let tool = 'none';
let lastEventShown = -1;
const audio = createAudio();
const view = createView(document.getElementById('viewport'));

// ---------- 画质 / 音效偏好（记忆在浏览器本地） ----------
const readPref = (k, d) => { try { const v = localStorage.getItem(k); return v === null ? d : v; } catch (_) { return d; } };
const writePref = (k, v) => { try { localStorage.setItem(k, v); } catch (_) {} };
let mutedPref = readPref('skylines-mute', '0') === '1';
audio.setMuted(mutedPref);

const hud = createHud({
  onTax: (k, d) => {
    state.taxes[k] = clamp(state.taxes[k] + d, 0, ECO.maxTax);
    hud.update(state, tool);
  },
  onDataView: (mode) => { view.setDataView(mode); },
  onQuality: (q) => {
    qualityPref = q;
    writePref('skylines-perf', q);
    view.applyPerf(q);
    autoBad = 0; autoGood = 0; autoCool = 0; autoFloorWarned = false;
    const eff = q === 'auto' ? `（自动选中：${PERF_NAMES[view.effPerf]}）` : '';
    hud.toast(`画质预设：${PERF_NAMES[q] || q}${eff}`, 1800);
  },
  onMute: () => {
    mutedPref = !audio.muted;
    audio.setMuted(mutedPref);
    writePref('skylines-mute', mutedPref ? '1' : '0');
    return mutedPref;
  },
  onPhoto: () => savePhoto(),
  onUndo: () => undo(),
  onReport: () => { hud.renderReport(state); hud.showReport(); },
});
const canvas = view.renderer.domElement;
let qualityPref = 'auto';

// ---------- 镜头定位（Home 回城 / 调试用；小地图已移除） ----------
function centerCameraAt(wx, wz) {
  const c = view.camera, t = view.controls.target;
  const lim = WORLD / 2 + 40;
  const nx = clamp(wx, -lim, lim), nz = clamp(wz, -lim, lim);
  c.position.x += nx - t.x; c.position.z += nz - t.z;
  t.x = nx; t.z = nz;
  view.controls.update();
}
const cellToWorldXZ = (x, z) => [(x + 0.5) * CELL - WORLD / 2, (z + 0.5) * CELL - WORLD / 2];
function homeCamera() {
  let sx = 0, sz = 0, n = 0;
  for (const b of state.buildings) { const [wx, wz] = cellToWorldXZ(b.x, b.z); sx += wx; sz += wz; n++; }
  if (!n) {
    for (let i = 0; i < N * N; i++) {
      if (!state.roads[i]) continue;
      const [wx, wz] = cellToWorldXZ(i % N, (i / N) | 0);
      sx += wx; sz += wz; n++;
    }
  }
  centerCameraAt(n ? sx / n : 0, n ? sz / n : 0);
  hud.toast('镜头已回到城市中心', 1200);
}

// 初始化画质与静音按钮
{
  const qs = document.getElementById('quality');
  const savedPerf = readPref('skylines-perf', 'auto');
  qualityPref = savedPerf;
  if (qs) qs.value = savedPerf;
  view.applyPerf(savedPerf);
  const mb = document.getElementById('btn-mute');
  if (mb) mb.textContent = mutedPref ? '🔇 音效关' : '🔊 音效开';
}
document.getElementById('btn-home')?.addEventListener('click', (e) => { hud.hideMenu(); homeCamera(); e.currentTarget.blur(); });

// 首次用户手势后启动音频（浏览器的自动播放策略）
let audioStarted = false;
function startAudioOnce() {
  if (audioStarted) return;
  audioStarted = true;
  audio.resume();
  audio.setMuted(mutedPref);
}
window.addEventListener('pointerdown', startAudioOnce, { capture: true });
window.addEventListener('keydown', startAudioOnce, { capture: true });

// 调试入口：控制台可用 __skylines.state 查看/修改游戏状态
window.__skylines = {
  get state() { return state; }, view, audio, advanceDays: (n) => advanceDays(state, n),
  buildRoad: (x, z, t = 1) => buildRoad(state, x, z, t),
  zoneAt: (x, z, t, d = 0) => zoneAt(state, x, z, zoneCode(t, d)),
  placePlant: (x, z, spec) => placePlant(state, x, z, spec),
  bulldozeAt: (x, z) => bulldozeAt(state, x, z),
  undo, savePhoto, setPhotoMode, applyPerf: (q) => view.applyPerf(q),
  setDataView: (m) => { view.setDataView(m); hud.setDataViewActive(m); }, renderReport: () => { hud.renderReport(state); hud.showReport(); },
  homeCamera, centerCameraAt,
};

// ---------- 撤销栈 ----------
const undoStack = [];
function pushUndo() {
  try {
    undoStack.push(JSON.stringify(serialize(state)));
    if (undoStack.length > 25) undoStack.shift();
  } catch (_) {}
}
function undo() {
  if (!undoStack.length) { hud.toast('没有可撤销的操作'); return; }
  const snap = undoStack.pop();
  try {
    applyData(state, JSON.parse(snap));
    view.resetCars();
    lastEventShown = -1;
    hud.toast('已撤销上一步');
    hud.update(state, tool);
  } catch (e) {
    hud.toast('撤销失败');
  }
}

// 各工具的二级选项（道路等级 / 密度 / 设施种类）
const opt = { road: 1, power: 'power1', water: 'water1', service: 'garbage1' };
const dens = { 1: 0, 2: 0, 3: 0 }; // 住宅/商业/工业各自选中的密度

let painting = false;
let lastPaintKey = '';
let lastPaintCell = null;
let boxStart = null, boxCur = null; // Shift+拖动 框选
const BOX_TOOLS = new Set(['zone1', 'zone2', 'zone3', 'bulldoze']);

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

function applyRect(a, b) {
  const x0 = Math.min(a[0], b[0]), x1 = Math.max(a[0], b[0]);
  const z0 = Math.min(a[1], b[1]), z1 = Math.max(a[1], b[1]);
  if ((x1 - x0 + 1) * (z1 - z0 + 1) > 1600) { hud.toast('框选范围太大（最多 40×40 格）'); return; }
  for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) applyToolAt(x, z);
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
  service: 0x7ddc7a,
};
const isPlantTool = (t) => t === 'power' || t === 'water' || t === 'service';

const SERVICE_ICON = { garbage: '🗑️', sewage: '♻️', fire: '🚒', health: '🏥', edu: '🏫', police: '🚓', park: '🌳', bus: '🚌' };
const ROAD_ICON = { 1: '↔️', 2: '➡️', 3: '🛣️', 4: '🌉', 5: '➡️', 6: '🛣️', 7: '➡️', 8: '🏎️', 9: '🚌', 10: '🌉', 11: '🔄', 12: '🚇' };
const fmtMoney = (v) => (v >= 10000 ? `¥${+(v / 10000).toFixed(1)}万` : `¥${v}`);

// ---------- 二级选项栏 ----------
function subItems() {
  const items = [];
  if (tool === 'road') {
    for (const k of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]) {
      const r = ROAD_INFO[k];
      const sub = `¥${r.cost} · ${r.kind === 'round' ? '环形' : r.kind === 'tunnel' ? '地下' : `${r.lanes}车道`}${r.kind === 'elev' ? ' · 桥' : r.kind === 'oneway' ? ' · 单行' : r.kind === 'highway' ? ' · 高速' : r.kind === 'bus' ? ' · 公交' : r.kind === 'round' ? ' · 无红绿灯' : r.kind === 'tunnel' ? ' · 穿河' : ''}`;
      items.push({ key: k, icon: ROAD_ICON[k] || '🛣️', label: r.name, sub, active: opt.road === k, title: `${r.name}：${r.desc}（造价 ¥${r.cost}/格，维护 ¥${r.upkeep}/月）` });
    }
  } else if (tool === 'zone1' || tool === 'zone2' || tool === 'zone3') {
    const t = Number(tool.slice(4));
    for (let dd = 0; dd < 3; dd++) {
      items.push({ key: dd, icon: dd === 0 ? '▫️' : dd === 1 ? '◽' : '⬜', label: DENS_INFO[dd].name, sub: `最高 ${DENS_INFO[dd].maxLevel} 级`, active: dens[t] === dd, title: `${DENS_INFO[dd].name}：${dd === 0 ? '占地小、长得快，人口/岗位容量低' : dd === 1 ? '中等密度，容量与生长速度均衡' : '高密度，容量最大但长出最慢'}（最高 ${DENS_INFO[dd].maxLevel} 级）` });
    }
  } else if (tool === 'power' || tool === 'water' || tool === 'service') {
    const specs = Object.keys(PLANT_SPECS).filter((sp) => {
      const k = PLANT_SPECS[sp].kind;
      if (tool === 'power') return k === 'power';
      if (tool === 'water') return k === 'water';
      return k !== 'power' && k !== 'water';
    });
    for (const sp of specs) {
      const def = PLANT_SPECS[sp];
      const capTxt = def.kind === 'power' ? `${def.cap}MW` : def.kind === 'water' || def.kind === 'sewage' ? `${def.cap}m³` : def.kind === 'garbage' ? `${def.cap}吨` : `覆盖${def.radius}格`;
      const lock = (def.minPop || 0) > (state.maxPop || 0) ? ` · 人口${def.minPop}解锁` : '';
      items.push({ key: sp, icon: SERVICE_ICON[def.kind] || def.icon, label: def.name + (lock ? ' 🔒' : ''), sub: `${fmtMoney(def.cost)} · ${capTxt}${lock}`, active: opt[tool] === sp, title: `${def.name} · 造价 ¥${def.cost} · 维护 ¥${def.upkeep}/月 · ${capTxt}${def.needRiver ? ' · 需建在河边' : ''}${def.minPop ? ` · 人口达到 ${def.minPop} 解锁` : ''}` });
    }
  }
  return items;
}

function refreshSubbar() {
  hud.renderSubbar(subItems(), (key) => {
    if ((tool === 'zone1' || tool === 'zone2' || tool === 'zone3') && typeof key === 'number') {
      dens[Number(tool.slice(4))] = key;
    } else {
      opt[tool] = key;
    }
    hud.update(state, tool);
    refreshSubbar();
  });
}

// ---------- 工具 ----------
function setTool(t) {
  tool = t;
  lastPaintKey = '';
  boxStart = null; boxCur = null;
  // 视角工具下允许左键拖动旋转镜头；选中建造工具时左键留给建造
  view.controls.mouseButtons.LEFT = t === 'none' ? THREE.MOUSE.ROTATE : null;
  hud.update(state, tool);
  refreshSubbar();
}
view.controls.mouseButtons.LEFT = THREE.MOUSE.ROTATE;

function currentRoadType() { return opt.road; }

let lastBuildSound = 0;
function applyToolAt(x, z) {
  let err = null;
  if (tool === 'road') err = buildRoad(state, x, z, currentRoadType());
  else if (tool === 'zone1') err = zoneAt(state, x, z, zoneCode(ZONE_R, dens[1]));
  else if (tool === 'zone2') err = zoneAt(state, x, z, zoneCode(ZONE_C, dens[2]));
  else if (tool === 'zone3') err = zoneAt(state, x, z, zoneCode(ZONE_I, dens[3]));
  else if (tool === 'bulldoze') bulldozeAt(state, x, z);
  else if (tool === 'power') err = placePlant(state, x, z, opt.power);
  else if (tool === 'water') err = placePlant(state, x, z, opt.water);
  else if (tool === 'service') err = placePlant(state, x, z, opt.service);
  if (err) hud.toast(err);
  else if (tool !== 'bulldoze' && tool !== 'none') {
    const now = performance.now();
    if (now - lastBuildSound > 130) { lastBuildSound = now; audio.playBuild(); }
  }
}

// ---------- 照片模式 ----------
let photoMode = false;
function setPhotoMode(v) {
  photoMode = !!v;
  document.body.classList.toggle('photo', photoMode);
  if (photoMode) hud.toast('照片模式：按 Enter 导出 2× 高清 PNG，按 P 退出', 2400);
  else hud.toast('已退出照片模式', 1400);
}
function savePhoto() {
  try {
    const url = view.capturePhoto(2);
    if (!url) { hud.toast('截图失败'); return; }
    const a = document.createElement('a');
    a.href = url;
    a.download = `skylines-day${Math.round(state.day || 0)}.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    hud.toast('已导出高清截图（2× 分辨率）', 2200);
  } catch (e) {
    hud.toast('截图失败');
  }
}

// ---------- 鼠标交互 ----------
canvas.addEventListener('contextmenu', (e) => e.preventDefault());

canvas.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || tool === 'none') return;
  const cell = view.pickCell(e.clientX, e.clientY);
  if (!cell) return;
  // Shift + 拖动：区划/推土机框选
  if (e.shiftKey && BOX_TOOLS.has(tool)) {
    boxStart = cell; boxCur = cell;
    painting = false;
    try { canvas.setPointerCapture(e.pointerId); } catch (_) {}
    return;
  }
  pushUndo();
  painting = !isPlantTool(tool); // 厂站/设施只单击放置一座，不随拖动连建
  lastPaintKey = cell[0] + ',' + cell[1];
  lastPaintCell = cell;
  applyToolAt(cell[0], cell[1]);
  try { canvas.setPointerCapture(e.pointerId); } catch (_) {}
});

canvas.addEventListener('pointermove', (e) => {
  const cell = view.pickCell(e.clientX, e.clientY);
  view.setHover(cell, TOOL_COLOR[tool]);
  if (boxStart) { if (cell) boxCur = cell; return; }
  if (!painting || !cell) return;
  const key = cell[0] + ',' + cell[1];
  if (key === lastPaintKey) return;
  lastPaintKey = key;
  if (lastPaintCell) paintLine(lastPaintCell, cell);
  else applyToolAt(cell[0], cell[1]);
  lastPaintCell = cell;
});

function endPaint() {
  if (boxStart && boxCur) {
    pushUndo();
    applyRect(boxStart, boxCur);
  }
  boxStart = null; boxCur = null;
  painting = false; lastPaintKey = ''; lastPaintCell = null;
}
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
  hud.hideMenu();
  e.currentTarget.blur();
});
document.getElementById('btn-load').addEventListener('click', (e) => {
  if (loadLocal(state)) {
    pushUndo();
    view.resetCars();
    lastEventShown = -1;
    hud.toast('已读取存档');
  } else {
    hud.toast(hasLocal() ? '读取失败：存档损坏' : '没有找到本地存档');
  }
  hud.update(state, tool);
  hud.hideMenu();
  e.currentTarget.blur();
});
document.getElementById('btn-export').addEventListener('click', (e) => {
  exportFile(state);
  hud.toast('已导出存档文件，可发给朋友导入');
  hud.hideMenu();
  e.currentTarget.blur();
});
const fileInput = document.getElementById('file-input');
document.getElementById('btn-import').addEventListener('click', (e) => { fileInput.click(); e.currentTarget.blur(); });
fileInput.addEventListener('change', async () => {
  const f = fileInput.files && fileInput.files[0];
  if (!f) return;
  try {
    const text = await f.text();
    pushUndo();
    applyData(state, JSON.parse(text));
    view.resetCars();
    lastEventShown = -1;
    hud.toast('导入成功');
  } catch (err) {
    hud.toast('导入失败：文件不是有效的存档');
  }
  fileInput.value = '';
  hud.update(state, tool);
  hud.hideMenu();
});
document.getElementById('btn-new').addEventListener('click', (e) => {
  e.currentTarget.blur();
  if (!window.confirm('确定要重新开始吗？当前进度不会自动保留（建议先导出）。')) return;
  pushUndo();
  state = createState();
  view.resetCars();
  lastEventShown = -1;
  hud.toast('新的城市开始了');
  hud.update(state, tool);
  hud.hideMenu();
});

// ---------- 键盘 ----------
const keys = new Set();
window.addEventListener('keydown', (e) => {
  const tag = e.target && e.target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
  keys.add(e.code);
  if (e.code === 'KeyZ' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); undo(); }
  else if (e.code === 'Space') { e.preventDefault(); togglePause(); }
  else if (e.code === 'KeyR') setTool('road');
  else if (e.code === 'KeyB' || e.code === 'KeyX') setTool('bulldoze');
  else if (e.code === 'Digit1') setTool('zone1');
  else if (e.code === 'Digit2') setTool('zone2');
  else if (e.code === 'Digit3') setTool('zone3');
  else if (e.code === 'KeyP') setPhotoMode(!photoMode);
  else if (e.code === 'Enter') { if (photoMode) savePhoto(); }
  else if (e.code === 'Home') { e.preventDefault(); homeCamera(); }
  else if (e.code === 'Escape') {
    if (hud.isMenuOpen()) hud.hideMenu();
    else if (hud.isReportOpen()) hud.hideReport();
    else if (photoMode) setPhotoMode(false);
    else setTool('none');
  }
  else if (e.code === 'KeyT') { state.day += 15; hud.toast('时间快进 4 小时'); } // 快速切换昼夜看效果
  else if (e.code === 'KeyM') { // 一键静音 / 恢复音效
    mutedPref = !audio.muted;
    audio.setMuted(mutedPref);
    writePref('skylines-mute', mutedPref ? '1' : '0');
    const mb = document.getElementById('btn-mute');
    if (mb) mb.textContent = mutedPref ? '🔇 音效关' : '🔊 音效开';
    hud.toast(mutedPref ? '🔇 音效已关闭（按 M 恢复）' : '🔊 音效已开启', 1600);
  }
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

// ---------- 环境音 ----------
function currentAmbience() {
  const dayF0 = state.day + (state._dayAcc || 0);
  const frac = (((dayF0 / 120) + 0.375) % 1 + 1) % 1;
  const hour = frac * 24;
  const elev = Math.sin(((hour - 6) / 12) * Math.PI);
  const dayF = clamp((elev + 0.05) / 0.25, 0, 1);
  const dd = ((dayF0 % 15) + 15) % 15;
  const rainF = clamp((dd - 10.0) / 0.8, 0, 1) * (1 - clamp((dd - 13.6) / 0.8, 0, 1));
  const rush = rushFactor(state);
  const popF = Math.min(1, (state.pop || 0) / 1500);
  const cong = Math.min(1, (state.congestionBase || 0) * rush);
  return { dayF, nightF: 1 - dayF, rainF, traffic: clamp(0.1 + popF * 0.7 * (0.55 + 0.45 * rush) + cong * 0.15, 0, 1) };
}

// ---------- 启动时自动读取本地存档 ----------
if (hasLocal() && loadLocal(state)) {
  setTimeout(() => hud.toast('已载入上次的进度'), 400);
}

// ---------- 主循环 ----------
let lastFrame = performance.now();
let hudAcc = 0, autoAcc = 0, ambAcc = 0;
let fpsFrames = 0, fpsT = 0, lowStreak = 0, lowWarned = false;
// v1.7 自适应画质（仅「自动」模式）：连续两个 0.6s 窗口低于 38 FPS → 自动降一档；长时间 >56 FPS → 自动升回
const PERF_NAMES = { auto: '自动', low: '低', medium: '中', high: '高', ultra: '极致' };
let autoBad = 0, autoGood = 0, autoCool = 0, autoFloorWarned = false;

function frame() {
  requestAnimationFrame(frame);
  const now = performance.now();
  const rawDt = Math.max(0.0005, (now - lastFrame) / 1000);
  const dt = Math.min(rawDt, 0.1);
  lastFrame = now;

  simStep(state, dt);

  // 读档 / 导入 / 撤销 / 新游戏后（环境数组未生成时）立即补算一次污染 / 噪音 / 地价
  if (!state.land) { try { updateEnvironment(state); } catch (_) {} }

  const roadsDirty = state.dirtyRoads, zonesDirty = state.dirtyZones, bDirty = state.dirtyBuildings;
  if (roadsDirty) { view.syncRoads(state); state.dirtyRoads = false; }
  if (zonesDirty) { view.syncZones(state); state.dirtyZones = false; }
  if (bDirty) { view.syncBuildings(state); view.syncUtilities(state); state.dirtyBuildings = false; }
  if (roadsDirty || zonesDirty || bDirty) {
    view.syncTrees(state);
  }

  view.updateCars(dt, state);
  view.updatePeds(dt, state);
  updateCameraPan(dt);
  view.controls.update();
  view.updateEnv(state, dt);
  view.render();

  // 帧率监测（不显示在界面上）：自动模式下按帧率自动升降档；已到最低档仍低于 24 FPS 才提示手动处理
  if (!document.hidden) {
    fpsFrames++; fpsT += rawDt;
    if (autoCool > 0) autoCool -= rawDt;
    if (fpsT >= 0.6) {
      const fps = fpsFrames / fpsT;
      fpsFrames = 0; fpsT = 0;
      if (qualityPref === 'auto') {
        if (autoCool <= 0) {
          if (fps < 38) {
            autoBad++; autoGood = 0;
            if (autoBad >= 2) {
              autoBad = 0;
              const r = view.autoStep(1);
              if (r) { autoCool = 2.6; lowStreak = 0; hud.toast(`帧率偏低，已自动把画质降到「${PERF_NAMES[r]}」`, 2600); }
            }
          } else if (fps > 56) {
            autoGood++; autoBad = 0;
            if (autoGood >= 10) {
              autoGood = 0;
              const r = view.autoStep(-1);
              if (r) { autoCool = 5; hud.toast(`帧率充足，已自动把画质升回「${PERF_NAMES[r]}」`, 1800); }
            }
          } else { autoBad = 0; autoGood = 0; }
        }
      }
      if (fps < 24) {
        lowStreak++;
        if (lowStreak >= 5 && !lowWarned) {
          lowWarned = true;
          if (qualityPref === 'auto' && view.effPerf !== 'low') hud.toast('当前帧率偏低，正在自动降低画质…', 2600);
          else hud.toast('帧率仍然偏低：可在「☰ 菜单」把画质调到「低」，或关闭其它占显卡的程序', 3200);
        }
      } else lowStreak = 0;
    }
  }

  if (state.lastEvent && state.lastEvent.day !== lastEventShown) {
    lastEventShown = state.lastEvent.day;
    hud.toast(state.lastEvent.text, 3200);
  }

  hudAcc += dt;
  if (hudAcc >= 0.15) { hudAcc = 0; hud.update(state, tool); }
  ambAcc += dt;
  if (ambAcc >= 1.0) { ambAcc = 0; if (audioStarted) audio.setAmbience(currentAmbience()); }
  autoAcc += dt;
  if (autoAcc >= 15) { autoAcc = 0; saveLocal(state); }
}
hud.update(state, tool);
frame();

window.addEventListener('beforeunload', () => saveLocal(state));