import * as THREE from 'three';
import { N, CELL, WORLD, ZONE_R, ZONE_C, ZONE_I, clamp, ROAD_INFO, DENS_INFO, PLANT_SPECS, zoneCode, ECO, isGroundType, BUS_ROUTE_COLORS, MAX_BUS_ROUTES, MAX_ROUTE_STOPS } from './core/config.js';
import { createState, buildRoad, zoneAt, bulldozeAt, placePlant } from './core/city.js';
import { simStep, advanceDays } from './core/sim.js';
import { updateEnvironment } from './core/environment.js';
import { rushFactor } from './core/traffic.js';
import { saveLocal, loadLocal, hasLocal, exportFile, applyData, serialize, SLOTS, listSlots, saveSlot, loadSlot, deleteSlot } from './core/save.js';
import { createAudio } from './core/audio.js';
import { questState } from './core/quests.js';
import { activeEvents } from './core/events.js';
import { createView } from './render/view.js';
import { createHud } from './ui/hud.js';
import { loadUiPref, setUiPref, uiPref, isMobileUI, applyUiMode, onUiModeChange, isCoarsePointer } from './ui/uimode.js';

let state = createState();
let tool = 'none';
let lastEventShown = -1;
const audio = createAudio();
let view = null;   // 在 boot() 中异步创建（v1.8：先显示加载进度条）
let hud = null;
let canvas = null;

// ---------- 画质 / 音效 / 帧率偏好（记忆在浏览器本地） ----------
const readPref = (k, d) => { try { const v = localStorage.getItem(k); return v === null ? d : v; } catch (_) { return d; } };
const writePref = (k, v) => { try { localStorage.setItem(k, v); } catch (_) {} };
let mutedPref = readPref('skylines-mute', '0') === '1';
audio.setMuted(mutedPref);
let qualityPref = 'auto';
let fpsCap = Number(readPref('skylines-fpscap', '0')) || 0;
const coarsePointer = () => isMobileUI() || isCoarsePointer();
const touchPanUI = () => isMobileUI() || isCoarsePointer();

// 把所有「当前城市」视图重新同步（读档 / 导入 / 撤销 / 新游戏后调用）
function resyncAll() {
  lastEventShown = -1;
  busDraftStops = [];
  if (view) {
    view.resetCars();
    view.setBusDraft([]);
    view.syncBusRoutes(state);
  }
}

hud = createHud({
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
    autoGrace = AUTO_GRACE_S; autoUpHold = 0; autoUpAt = -1e9;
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
  // v1.8：多存档槽
  onSlotSave: (n) => {
    const ok = saveSlot(n, state);
    hud.toast(ok ? `💾 已保存到存档槽 ${n}` : '保存失败：浏览器存储空间不足或被禁用');
    if (ok) audio.playCash();
    hud.renderSlots();
  },
  onSlotLoad: (n) => {
    pushUndo();
    if (loadSlot(n, state)) {
      resyncAll();
      hud.hideSlots();
      hud.hideMenu();
      hud.toast(`📂 已读取存档槽 ${n}`, 1800);
      audio.playSuccess();
      setTool(tool);
    } else {
      hud.toast('读取失败：该槽位没有可用存档');
    }
    hud.update(state, tool);
  },
  onSlotDelete: (n) => {
    deleteSlot(n);
    hud.renderSlots();
    hud.toast(`已删除存档槽 ${n}`);
  },
  onQuestHide: () => {
    pushUndo();
    state.questHidden = true;
    hud.update(state, tool);
    hud.toast('已隐藏新手引导，可在「☰ 菜单 → 新建城市」重新体验', 2200);
  },
  onFpsCap: (v) => {
    fpsCap = Math.max(0, Number(v) || 0);
    writePref('skylines-fpscap', String(fpsCap));
    lastFrame = performance.now();
    hud.toast(fpsCap > 0 ? `帧率上限：${fpsCap} FPS` : '帧率上限：不限制', 1500);
  },
});

// ---------- 界面模式（v1.9）：主菜单里自由切换 PC / 手机界面 ----------
function refreshUiSeg() {
  const cur = uiPref();
  for (const b of document.querySelectorAll('#ui-seg button')) b.classList.toggle('active', b.dataset.ui === cur);
  const note = document.getElementById('ui-mode-note');
  if (note) {
    const eff = isMobileUI() ? '手机界面' : 'PC 界面';
    const head = cur === 'auto' ? `当前：自动 → 正在使用${eff}` : (cur === 'pc' ? '当前：💻 PC 界面（强制）' : '当前：📱 手机界面（强制）');
    note.textContent = head + '。手机界面：底部大按钮工具坞 + 右侧浮动按钮，面板从底部弹出；触屏单指拖动平移、双指缩放旋转，选中工具后单指拖动建造，再点一次当前工具可取消。';
  }
}
function measureDock() {
  const tb = document.getElementById('toolbar');
  if (tb) document.documentElement.style.setProperty('--dock-h', tb.offsetHeight + 'px');
}
function syncUiRuntime() {
  refreshUiSeg();
  if (view) view.controls.touches.ONE = (tool === 'none' && touchPanUI()) ? THREE.TOUCH.PAN : null;
  measureDock();
  if (hud) hud.update(state, tool);
}
loadUiPref();
applyUiMode();
onUiModeChange(() => {
  if (hud) { hud.closeSheets(); hud.hideMenu(); }
  syncUiRuntime();
});
for (const b of document.querySelectorAll('#ui-seg button')) {
  b.addEventListener('click', () => {
    setUiPref(b.dataset.ui);   // 记住选择 + 立即应用（触发 onUiModeChange 做运行时同步）
    b.blur();
    const m = b.dataset.ui === 'auto' ? `自动（当前：${isMobileUI() ? '手机界面' : 'PC 界面'}）` : (b.dataset.ui === 'pc' ? 'PC 界面' : '手机界面');
    hud.toast(`界面模式已切换：${m}`, 1800);
  });
}
// 手机界面：点击左上城市概况卡片 → 展开 / 收起详情（等级 / 就业 / 收支 / 水电污水 / 交通 / 日期）
document.getElementById('topbar')?.addEventListener('click', (e) => {
  if (!isMobileUI()) return;
  if (e.target.closest('button')) return;
  e.currentTarget.classList.toggle('expanded');
  hud.update(state, tool); // 立即重排任务条位置（不等下一帧 HUD 刷新）
});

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
document.getElementById('btn-home')?.addEventListener('click', (e) => { hud.hideMenu(); homeCamera(); e.currentTarget.blur(); });
// v1.9 手机界面右侧浮动「撤销」按钮
document.getElementById('m-undo')?.addEventListener('click', (e) => { e.stopPropagation(); undo(); e.currentTarget.blur(); });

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

// 按钮点击音效（轻量的 UI 反馈）
document.addEventListener('click', (e) => {
  const t = e.target;
  if (t && t.closest && t.closest('button, .q-line, .dvbtn')) audio.playClick();
}, true);

// 调试入口：控制台可用 __skylines.state 查看/修改游戏状态
window.__skylines = {
  get state() { return state; }, get view() { return view; }, get hud() { return hud; }, audio, advanceDays: (n) => advanceDays(state, n),
  buildRoad: (x, z, t = 1) => buildRoad(state, x, z, t),
  zoneAt: (x, z, t, d = 0) => zoneAt(state, x, z, zoneCode(t, d)),
  placePlant: (x, z, spec) => placePlant(state, x, z, spec),
  bulldozeAt: (x, z) => bulldozeAt(state, x, z),
  undo, savePhoto, setPhotoMode, applyPerf: (q) => view && view.applyPerf(q),
  setDataView: (m) => { view.setDataView(m); hud.setDataViewActive(m); }, renderReport: () => { hud.renderReport(state); hud.showReport(); },
  homeCamera, centerCameraAt,
  setTool: (t) => setTool(t), applyToolAt: (x, z) => applyToolAt(x, z), refreshSubbar: () => refreshSubbar(),
  syncBusRoutes: () => { if (view) view.syncBusRoutes(state); },
  quests: () => questState(state), events: () => activeEvents(state), slots: () => listSlots(),
  saveSlot: (n) => saveSlot(n, state), loadSlot: (n) => { const ok = loadSlot(n, state); if (ok) resyncAll(); return ok; },
  get serviceStats() { return view ? view.serviceStats : null; },
  get routeBusCount() { return view ? view.routeBusCount : 0; },
  get ready() { return !!view && !!window.__skylinesFrame; },
  perf: () => ({ qualityPref, effPerf: view ? view.effPerf : null, fpsCap, fps: lastFps }),
  ui: { pref: () => uiPref(), mode: () => (isMobileUI() ? 'mobile' : 'pc'), set: (v) => { setUiPref(v); syncUiRuntime(); return uiPref(); }, sync: () => syncUiRuntime() },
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
    resyncAll();
    hud.toast('已撤销上一步');
    hud.update(state, tool);
  } catch (e) {
    hud.toast('撤销失败');
  }
}

// 各工具的二级选项（道路等级 / 密度 / 设施种类 / 地标 / 公交线路）
const opt = { road: 1, power: 'power1', water: 'water1', service: 'garbage1', landmark: 'lm_ferris' };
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
  landmark: 0xe8b34a,
  busroute: 0x2e86ff,
};
const isPlantTool = (t) => t === 'power' || t === 'water' || t === 'service' || t === 'landmark';

const SERVICE_ICON = { garbage: '🗑️', sewage: '♻️', fire: '🚒', health: '🏥', edu: '🏫', police: '🚓', park: '🌳', bus: '🚌', landmark: '🗼' };
const ROAD_ICON = { 1: '↔️', 2: '➡️', 3: '🛣️', 4: '🌉', 5: '➡️', 6: '🛣️', 7: '➡️', 8: '🏎️', 9: '🚌', 10: '🌉', 11: '🔄', 12: '🚇' };
const fmtMoney = (v) => (v >= 10000 ? `¥${+(v / 10000).toFixed(1)}万` : `¥${v}`);

// ---------- 公交线路（v1.8）：在道路上点选站点，点「完成线路」开通 ----------
let busDraftStops = [];
function toggleBusStop(x, z) {
  const i = z * N + x;
  if (!isGroundType(state.roads[i])) { hud.toast('站点必须放在地面道路上'); return; }
  const net = state._net;
  if (!net || !net.bus || !net.bus[i]) { hud.toast('这里没有公交覆盖：先建一座公交总站（市政服务 → 公交）'); return; }
  const k = busDraftStops.findIndex((p) => p[0] === x && p[1] === z);
  if (k >= 0) { busDraftStops.splice(k, 1); audio.playClick(); }
  else {
    if (busDraftStops.length >= MAX_ROUTE_STOPS) { hud.toast(`每条线路最多 ${MAX_ROUTE_STOPS} 个站点，先点「完成线路」`); return; }
    busDraftStops.push([x, z]);
    audio.playBuild();
  }
  if (view) view.setBusDraft(busDraftStops);
  refreshSubbar();
}
function handleBusRoutePick(key) {
  if (key === 'hint') return;
  if (key === 'undo') {
    if (!busDraftStops.length) return;
    busDraftStops.pop();
    view.setBusDraft(busDraftStops);
    refreshSubbar();
    return;
  }
  if (key === 'clear') {
    busDraftStops = [];
    view.setBusDraft([]);
    refreshSubbar();
    return;
  }
  if (key === 'finish') {
    if (busDraftStops.length < 2) { hud.toast('至少需要 2 个站点才能开通线路'); return; }
    if ((state.busRoutes || []).length >= MAX_BUS_ROUTES) { hud.toast(`最多同时开通 ${MAX_BUS_ROUTES} 条公交线路`); return; }
    pushUndo();
    if (!state.busRoutes) state.busRoutes = [];
    const idxR = state.busRoutes.length;
    state.busRoutes.push({ stops: busDraftStops.map((p) => [p[0], p[1]]), color: BUS_ROUTE_COLORS[idxR % BUS_ROUTE_COLORS.length] });
    const nStops = busDraftStops.length;
    busDraftStops = [];
    view.setBusDraft([]);
    view.syncBusRoutes(state);
    audio.playSuccess();
    hud.toast(`🚌 已开通公交线路 ${idxR + 1}（${nStops} 站）：线路覆盖的路段车流 −4%（每条线路上限 −16%，最多叠加 4 条）`, 3000);
    hud.update(state, tool);
    refreshSubbar();
    if (isMobileUI()) hud.setSubbarOpen(false);
    return;
  }
  if (typeof key === 'string' && key.startsWith('del:')) {
    const ri = Number(key.slice(4));
    if (!(state.busRoutes || [])[ri]) return;
    pushUndo();
    state.busRoutes.splice(ri, 1);
    // 重新分配线路颜色（与存档一致）
    state.busRoutes.forEach((r, i) => { r.color = BUS_ROUTE_COLORS[i % BUS_ROUTE_COLORS.length]; });
    view.syncBusRoutes(state);
    hud.toast(`已删除公交线路 ${ri + 1}`);
    refreshSubbar();
  }
}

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
  } else if (tool === 'power' || tool === 'water' || tool === 'service' || tool === 'landmark') {
    const specs = Object.keys(PLANT_SPECS).filter((sp) => {
      const k = PLANT_SPECS[sp].kind;
      if (tool === 'power') return k === 'power';
      if (tool === 'water') return k === 'water';
      if (tool === 'landmark') return k === 'landmark';
      return k !== 'power' && k !== 'water' && k !== 'landmark';
    });
    for (const sp of specs) {
      const def = PLANT_SPECS[sp];
      const built = def.unique && (state.plants || []).some((p) => p.spec === sp);
      const capTxt = def.kind === 'power' ? `${def.cap}MW` : def.kind === 'water' || def.kind === 'sewage' ? `${def.cap}m³` : def.kind === 'garbage' ? `${def.cap}吨` : def.kind === 'landmark' ? `旅游+${def.tourism} · 满意度+${def.satisfy}` : `覆盖${def.radius}格`;
      const lock = (def.minPop || 0) > (state.maxPop || 0) ? ` · 人口${def.minPop}解锁` : '';
      items.push({
        key: sp, icon: SERVICE_ICON[def.kind] || def.icon,
        label: def.name + (built ? ' ✅' : lock ? ' 🔒' : ''),
        sub: built ? '已建成（每城限一座）' : `${fmtMoney(def.cost)} · ${capTxt}${lock}`,
        active: opt[tool] === sp,
        title: `${def.name} · 造价 ¥${def.cost} · 维护 ¥${def.upkeep}/月 · ${capTxt}${def.needRiver ? ' · 需建在河边' : ''}${def.minPop ? ` · 人口达到 ${def.minPop} 解锁` : ''}${def.desc ? ` · ${def.desc}` : ''}${def.unique ? ' · 每座城市限建一座' : ''}`,
      });
    }
  } else if (tool === 'busroute') {
    const routes = state.busRoutes || [];
    if (busDraftStops.length) {
      items.push({ key: 'finish', icon: '✅', label: `完成线路（${busDraftStops.length} 站）`, sub: '开通后生效', active: busDraftStops.length >= 2, title: '把草稿站点连成一条公交线路（至少 2 站）' });
      items.push({ key: 'undo', icon: '↩️', label: '撤销上一站', sub: '', active: false, title: '去掉最后一个草稿站点' });
      items.push({ key: 'clear', icon: '🗑️', label: '清空草稿', sub: '', active: false, title: '清空所有尚未成线的草稿站点' });
    } else if (!routes.length) {
      items.push({ key: 'hint', icon: '🚌', label: '点击道路添加站点', sub: '至少 2 站 · 需公交覆盖', active: false, title: '先建一座公交总站让道路获得公交覆盖，再在覆盖的道路上点选站点（点已有草稿站点可取消）' });
    }
    routes.forEach((r, i) => {
      items.push({ key: 'del:' + i, icon: '🚏', label: `线路 ${i + 1} · ${r.stops.length} 站`, sub: '点击删除', active: false, title: `已开通的公交线路 ${i + 1}：${r.stops.length} 个站点，点一下删除这条线路` });
    });
  }
  return items;
}

const SUBBAR_TITLE = { road: '🛣️ 道路类型', zone1: '🏠 住宅密度', zone2: '🏬 商业密度', zone3: '🏭 工业密度', power: '⚡ 电厂类型', water: '💧 水务 / 污水设施', service: '🏥 市政设施', landmark: '🗼 地标（每城限一座）', busroute: '🚌 公交线路' };
function refreshSubbar() {
  hud.renderSubbar(subItems(), (key) => {
    if (tool === 'busroute') { handleBusRoutePick(key); hud.update(state, tool); return; }
    if ((tool === 'zone1' || tool === 'zone2' || tool === 'zone3') && typeof key === 'number') {
      dens[Number(tool.slice(4))] = key;
    } else {
      opt[tool] = key;
    }
    hud.update(state, tool);
    refreshSubbar();
    // 手机界面：选好选项后自动收起底部选项抽屉，回到地图继续建造
    if (isMobileUI()) hud.setSubbarOpen(false);
  }, SUBBAR_TITLE[tool] || '选项');
}

// ---------- 工具 ----------
function setTool(t) {
  if (tool === 'busroute' && t !== 'busroute' && busDraftStops.length) {
    busDraftStops = [];
    if (view) view.setBusDraft([]);
  }
  tool = t;
  lastPaintKey = '';
  boxStart = null; boxCur = null;
  if (view) {
    // 视角工具下允许左键拖动旋转镜头；选中建造工具时左键留给建造
    view.controls.mouseButtons.LEFT = t === 'none' ? THREE.MOUSE.ROTATE : null;
    // 触屏（v1.8）：视角工具下单指拖动平移（旋转/缩放用双指），建造工具下单指拖动留给建造
    view.controls.touches.ONE = (t === 'none' && touchPanUI()) ? THREE.TOUCH.PAN : null;
  }
  hud.update(state, tool);
  refreshSubbar();
  if (isMobileUI()) {
    // 手机界面：选中带二级选项的工具（道路 / 分区 / 设施 / 地标）时自动弹出底部选项抽屉；
    // 回到「视角」时收起所有抽屉
    if (t === 'none') hud.closeSheets();
    else if (t !== 'busroute' && subItems().length) hud.setSubbarOpen(true);
  }
}

function currentRoadType() { return opt.road; }

let lastBuildSound = 0;
function applyToolAt(x, z) {
  if (tool === 'busroute') { toggleBusStop(x, z); return; }
  let err = null;
  if (tool === 'road') err = buildRoad(state, x, z, currentRoadType());
  else if (tool === 'zone1') err = zoneAt(state, x, z, zoneCode(ZONE_R, dens[1]));
  else if (tool === 'zone2') err = zoneAt(state, x, z, zoneCode(ZONE_C, dens[2]));
  else if (tool === 'zone3') err = zoneAt(state, x, z, zoneCode(ZONE_I, dens[3]));
  else if (tool === 'bulldoze') bulldozeAt(state, x, z);
  else if (tool === 'power') err = placePlant(state, x, z, opt.power);
  else if (tool === 'water') err = placePlant(state, x, z, opt.water);
  else if (tool === 'service') err = placePlant(state, x, z, opt.service);
  else if (tool === 'landmark') {
    const def = PLANT_SPECS[opt.landmark];
    err = placePlant(state, x, z, opt.landmark);
    if (!err && def) { hud.toast(`✨ 地标「${def.name}」落成！旅游收入 +¥${def.tourism}/月，满意度 +${def.satisfy}`, 2600); audio.playSuccess(); }
  }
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

// ---------- 鼠标 / 触屏交互 ----------
const touchIds = new Set();
function bindCanvasEvents() {
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());

  canvas.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'touch') {
      touchIds.add(e.pointerId);
      // 双指：第二根手指按下说明在做捏合缩放 / 双指旋转，取消正在进行的建造拖动
      if (touchIds.size > 1) { painting = false; boxStart = null; boxCur = null; lastPaintCell = null; return; }
    }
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
    // 设施 / 地标 / 公交站点：只点击一次，不进入连续拖动（公交站点由「完成线路 / 删除线路」时统一记撤销）
    if (isPlantTool(tool) || tool === 'busroute') {
      if (tool !== 'busroute') pushUndo();
      applyToolAt(cell[0], cell[1]);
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
    if (e.pointerType === 'touch' && touchIds.size > 1) return; // 双指手势中不更新笔刷预览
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

  function endPaint(e) {
    if (e && e.pointerType === 'touch') {
      touchIds.delete(e.pointerId);
      // 触屏没有 hover：抬手后把笔刷预览清掉
      if (touchIds.size === 0) view.setHover(null, null);
    }
    if (boxStart && boxCur) {
      pushUndo();
      applyRect(boxStart, boxCur);
    }
    boxStart = null; boxCur = null;
    painting = false; lastPaintKey = ''; lastPaintCell = null;
  }
  canvas.addEventListener('pointerup', endPaint);
  canvas.addEventListener('pointercancel', endPaint);
  window.addEventListener('pointerup', (e) => { if (e.pointerType === 'touch') touchIds.delete(e.pointerId); });
  window.addEventListener('blur', () => touchIds.clear());
}

// ---------- 按钮 ----------
for (const btn of document.querySelectorAll('.tool')) {
  btn.addEventListener('click', () => {
    // 手机界面：再点一次当前工具 = 取消工具回到「视角」（触屏上没有 Esc 键）
    if (isMobileUI() && tool === btn.dataset.tool && tool !== 'none') setTool('none');
    else setTool(btn.dataset.tool);
    btn.blur();
  });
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
  if (hasLocal()) {
    pushUndo();
    if (loadLocal(state)) {
      resyncAll();
      hud.toast('已读取存档');
    } else {
      hud.toast('读取失败：存档损坏');
    }
  } else {
    hud.toast('没有找到本地存档');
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
    resyncAll();
    hud.toast('导入成功');
  } catch (err) {
    hud.toast('导入失败：文件不是有效的存档');
  }
  fileInput.value = '';
  hud.update(state, tool);
  hud.hideMenu();
});
document.getElementById('btn-slots').addEventListener('click', (e) => {
  hud.hideMenu();
  hud.showSlots();
  e.currentTarget.blur();
});
document.getElementById('btn-new').addEventListener('click', (e) => {
  e.currentTarget.blur();
  if (!window.confirm('确定要重新开始吗？当前进度不会自动保留（建议先导出）。')) return;
  pushUndo();
  state = createState();
  resyncAll();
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
  else if (e.code === 'KeyL') setTool('landmark');
  else if (e.code === 'KeyU') setTool('busroute');
  else if (e.code === 'KeyP') setPhotoMode(!photoMode);
  else if (e.code === 'Enter') { if (photoMode) savePhoto(); }
  else if (e.code === 'Home') { e.preventDefault(); homeCamera(); }
  else if (e.code === 'Escape') {
    if (hud.isSheetOpen()) hud.closeSheets();
    else if (hud.isSlotsOpen()) hud.hideSlots();
    else if (hud.isMenuOpen()) hud.hideMenu();
    else if (hud.isReportOpen()) hud.hideReport();
    else if (photoMode) setPhotoMode(false);
    else setTool('none');
  }
  else if (e.code === 'KeyT') { state.day += 20; hud.toast('时间快进 4 小时'); } // 快速切换昼夜看效果（20 天 = 4 小时）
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

// ---------- 主循环 ----------
let lastFrame = performance.now();
let hudAcc = 0, autoAcc = 0, ambAcc = 0;
let fpsFrames = 0, fpsT = 0, lowStreak = 0, lowWarned = false, lastFps = 0;
// v1.7 自适应画质（仅「自动」模式）：连续两个 0.6s 窗口低于阈值 → 自动降一档；长时间高于阈值 → 自动升回
// v2.0：刚启动 / 刚切档后先给 4 秒宽限期（避开着色器编译、缓冲重建的抖动）；降档后 45 秒内不再自动升回，
// 若升回后 25 秒内又被迫降档（说明这档撑不住）则冷却 120 秒，杜绝高/中两档来回跳的「乒乓」现象
const PERF_NAMES = { auto: '自动', low: '低', medium: '中', high: '高', ultra: '极致' };
const AUTO_GRACE_S = 4, AUTO_UP_HOLD_S = 45, AUTO_FLAP_HOLD_S = 120;
let autoBad = 0, autoGood = 0, autoCool = 0, autoFloorWarned = false;
let autoGrace = AUTO_GRACE_S, autoUpHold = 0, autoUpAt = -1e9;

function frame() {
  requestAnimationFrame(frame);
  window.__skylinesFrame = (window.__skylinesFrame || 0) + 1;
  const now = performance.now();
  // 帧率上限（v1.8）：按 rAF 刷新节奏跳过多余的帧，省电、降噪、稳帧
  if (fpsCap > 0 && now - lastFrame < (1000 / fpsCap) - 1.5) return;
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
    if (autoUpHold > 0) autoUpHold -= rawDt;
    if (autoGrace > 0) autoGrace -= rawDt;
    if (fpsT >= 0.6) {
      const fps = fpsFrames / fpsT;
      lastFps = fps;
      fpsFrames = 0; fpsT = 0;
      // 设了帧率上限时，阈值跟着上限走（例如 30 帧上限下 28 帧算「充足」，不应反复升降档）
      const lowTh = fpsCap > 0 ? Math.min(38, fpsCap * 0.62) : 38;
      const highTh = fpsCap > 0 ? Math.min(56, fpsCap * 0.93) : 56;
      if (qualityPref === 'auto' && autoGrace <= 0) {
        if (autoCool <= 0) {
          if (fps < lowTh) {
            autoBad++; autoGood = 0;
            if (autoBad >= 2) {
              autoBad = 0;
              const r = view.autoStep(1);
              if (r) {
                // 刚升回不到 25 秒又撑不住 → 这一档明显不合适，拉长冷却；否则普通冷却
                const wasFlap = performance.now() - autoUpAt < 25000;
                autoUpHold = wasFlap ? AUTO_FLAP_HOLD_S : AUTO_UP_HOLD_S;
                autoCool = 2.6; lowStreak = 0; autoGrace = 1.5;
                hud.toast(`帧率偏低，已自动把画质降到「${PERF_NAMES[r]}」`, 2600);
              }
            }
          } else if (fps > highTh && autoUpHold <= 0) {
            autoGood++; autoBad = 0;
            if (autoGood >= 10) {
              autoGood = 0;
              const r = view.autoStep(-1);
              if (r) {
                autoCool = 5; autoGrace = 2.5;
                autoUpAt = performance.now(); // 「刚升回」的计时起点：之后 25 秒内若又被降档就判为乒乓
                hud.toast(`帧率充足，已自动把画质升回「${PERF_NAMES[r]}」`, 1800);
              }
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
    // v1.8：事件 / 任务完成时给一点声音反馈
    if (state.lastEventKind === 'quest') audio.playSuccess();
    else if (state.lastEvent.event) audio.playAlert();
    else if (String(state.lastEvent.text || '').includes('里程碑')) audio.playCash();
  }

  hudAcc += dt;
  if (hudAcc >= 0.15) { hudAcc = 0; hud.update(state, tool); }
  ambAcc += dt;
  if (ambAcc >= 1.0) { ambAcc = 0; if (audioStarted) audio.setAmbience(currentAmbience()); }
  autoAcc += dt;
  if (autoAcc >= 15) { autoAcc = 0; saveLocal(state); }
}

// ---------- PWA（v1.8）：注册 Service Worker，支持离线打开 / 安装到桌面 ----------
function registerPWA() {
  if (!('serviceWorker' in navigator)) return;
  const ok = location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1';
  if (!ok) return;
  try {
    navigator.serviceWorker.register('./sw.js', { scope: './' }).catch(() => {});
  } catch (_) {}
}

// ---------- 启动（v1.8）：带进度条的异步引导 + 着色器预热 ----------
async function boot() {
  const ldEl = document.getElementById('loading');
  const ldFill = document.getElementById('ld-fill');
  const ldText = document.getElementById('ld-text');
  const setLd = (p, t) => {
    if (ldFill) ldFill.style.width = Math.round(p * 100) + '%';
    if (ldText && t) ldText.textContent = t;
  };
  const nextFrame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 16)));

  try {
    setLd(0.08, '正在准备渲染器…');
    await nextFrame();
    loadUiPref();
    applyUiMode();
    view = createView(document.getElementById('viewport'));
    canvas = view.renderer.domElement;

    setLd(0.45, '正在生成城市模型、贴图与管线…');
    await nextFrame();

    // 初始化画质 / 静音 / 帧率上限控件
    const qs = document.getElementById('quality');
    const savedPerf = readPref('skylines-perf', 'auto');
    qualityPref = savedPerf;
    if (qs) qs.value = savedPerf;
    const mb = document.getElementById('btn-mute');
    if (mb) mb.textContent = mutedPref ? '🔇 音效关' : '🔊 音效开';
    const fs = document.getElementById('fpscap');
    if (fs) { fs.value = String([0, 30, 60, 90, 120].includes(fpsCap) ? fpsCap : 0); if (fs.value !== String(fpsCap)) fpsCap = Number(fs.value) || 0; }

    setLd(0.7, '正在编译着色器（首次启动会慢几秒）…');
    await nextFrame();
    view.applyPerf(savedPerf);
    view.controls.mouseButtons.LEFT = THREE.MOUSE.ROTATE;
    view.controls.touches.ONE = touchPanUI() ? THREE.TOUCH.PAN : null;
    view.controls.touches.TWO = THREE.TOUCH.DOLLY_ROTATE;
    view.warmup();

    setLd(0.9, '正在载入存档…');
    await nextFrame();
    if (hasLocal() && loadLocal(state)) {
      setTimeout(() => hud.toast('已载入上次的进度'), 500);
    }
    bindCanvasEvents();
    view.syncBusRoutes(state);
    syncUiRuntime();
    try { new ResizeObserver(measureDock).observe(document.getElementById('toolbar')); } catch (_) {}
    let rzRaf = 0;
    window.addEventListener('resize', () => {
      cancelAnimationFrame(rzRaf);
      rzRaf = requestAnimationFrame(() => { if (uiPref() === 'auto') applyUiMode(); measureDock(); });
    });
    registerPWA();

    lastFrame = performance.now();
    frame();
    setLd(1, '准备就绪');
    await nextFrame();
    if (ldEl) { ldEl.classList.add('done'); setTimeout(() => { try { ldEl.remove(); } catch (_) {} }, 700); }
  } catch (err) {
    // 启动失败时把错误展示在遮罩上，方便排查（而不是一直卡在「正在初始化」）
    setLd(1, '启动失败：' + (err && err.message ? err.message : err));
    if (ldEl) ldEl.classList.add('error');
    throw err;
  }
}

window.addEventListener('beforeunload', () => { try { saveLocal(state); } catch (_) {} });
boot();