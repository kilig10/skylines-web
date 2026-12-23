// v2.7：首屏拆包——three 与渲染层（view.js）改为在 boot() 里动态 import，主包只含玩法 / 界面逻辑，首屏更快
import { N, CELL, WORLD, ZONE_R, ZONE_C, ZONE_I, ZONE_O, ZONE_INFO, DENS_INFO, clamp, ROAD_INFO, PLANT_SPECS, IND_SPECS, zoneCode, ECO, isGroundType, BUS_ROUTE_COLORS, MAX_BUS_ROUTES, MAX_ROUTE_STOPS, inBounds, terrainY, terraGetCell, terraSetCell, terraReset, TERRA_STEP, tileOfCell, tileCost, DIFFICULTY, cvdHex, getActiveMapId, setActiveMap } from './core/config.js';
import { createState, buildRoad, zoneAt, bulldozeAt, placePlant, unlockTile, isUnlocked, unlockedTiles, computeStats, computeCap, roadServices } from './core/city.js';
import { simStep, advanceDays, takeLoan, repayLoan, updateFerryRoutes, updateMetroRoutes, getDate, growthDiag, computeBusEconomy } from './core/sim.js';
import { CHALLENGES, getChallenge, loadChallengeRecords, saveChallengeRecord, starsFor, buildChallengeStart, evalChallenge } from './core/challenge.js';
import { updateEnvironment } from './core/environment.js';
import { rushFactor, worstJamCell } from './core/traffic.js';
import { saveLocal, loadLocal, hasLocal, exportFile, applyData, serialize, SLOTS, listSlots, saveSlot, loadSlot, deleteSlot, consumeLoadNote, listSnaps, restoreSnap } from './core/save.js';
import { createAudio } from './core/audio.js';
import { questState } from './core/quests.js';
import { activeEvents, claimRelief, seasonOfDay } from './core/events.js';
import { achState } from './core/achievements.js';
import { ensureExternal, checkExternal, EXT_VERSION } from './core/external.js'; // v3.1：对外城际高速 / 外部城市连接
import { extStage, EXT_STAGE_NAMES, freightSummary } from './core/freight.js'; // v4.0：对外阶段 / 货运 / 老化
// v5.0：深度模拟（天气 / 水 / 教育 / 事故 / 铁路 / 每日挑战 / 自定义难度）与 v5 UI
import {
  weatherForDay, WEATHER, etcOn, buyEtc, ETC_COST, dailyChallenge, todayKey, loadDailyRecord, saveDailyRecord,
  makeShareCode, parseShareCode, normalizeCustom, CUSTOM_DEFAULT, ngPlusBonus, recoveryInfo, updateAccidents, PATH_TYPE,
  dailySeed,
} from './core/expansion.js';
import { cityDataHtml, dailyHtml, customHtml, keybindHtml, shareCardHtml, toCsv, KEY_ACTIONS } from './ui/v5ui.js';
// v6.0：街区政策 / 法令 / 交通管理 / 公交经营 2.0 / 财政 / 出口订单 / 保险 / 顾问 / 评级
import {
  ensureV6, toggleOrdinance, setDistrictPol, setDistrictName, setSignal, flipOneWaysNear, setFare, setInsurance, buyBond, repayBond,
  issueExportOrders, v6Rating, v6MonthlyReport, v6ComputeAdvisor, creditLabel, bondDebt, bondLimit, insurancePremium, v6FareMul, v6RidershipMul,
} from './core/v6.js';
import { MAP_LIST, getMapDef } from './core/maps.js';
import {
  mapsHtml, districtHtml, ordinanceHtml, trafficHtml, transitHtml, financeHtml, supplyHtml, insuranceHtml, advisorHtml, ratingHtml,
  snapsHtml, settingsHtml, v6StatsHtml, makeRatingPoster, setCurTile, getCurTile, V6_TITLES,
} from './ui/v6ui.js';
import { createHud } from './ui/hud.js';
import { loadUiPref, setUiPref, uiPref, isMobileUI, applyUiMode, onUiModeChange, isCoarsePointer } from './ui/uimode.js';
// OrbitControls 的鼠标 / 触控模式常量（与 three 的 MOUSE.ROTATE / TOUCH.PAN / TOUCH.DOLLY_ROTATE 数值一致）
const MOUSE_ROTATE = 0, TOUCH_PAN = 1, TOUCH_DOLLY_ROTATE = 3;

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

// ---------- v2.7 / v2.8：音量分轨（音效 / 环境音 / 界面音 / 音乐 各自记忆与调节） ----------
const VOL_KEYS = { sfx: 'skylines-vol-sfx', amb: 'skylines-vol-amb', ui: 'skylines-vol-ui', music: 'skylines-vol-music' };
const VOL_DEFAULT = { sfx: 100, amb: 100, ui: 100, music: 70 };
const volPref = { sfx: 100, amb: 100, ui: 100, music: 70 };
for (const k of ['sfx', 'amb', 'ui', 'music']) {
  const raw = readPref(VOL_KEYS[k], null);
  volPref[k] = raw === null ? VOL_DEFAULT[k] : clamp(Number(raw) || 0, 0, 100);
}
function applyVolumes(persist) {
  audio.setVolumes({ sfx: volPref.sfx / 100, amb: volPref.amb / 100, ui: volPref.ui / 100, music: volPref.music / 100 });
  for (const k of ['sfx', 'amb', 'ui', 'music']) {
    const sl = document.getElementById('vol-' + k), lb = document.getElementById('vol-' + k + '-v');
    if (sl && String(sl.value) !== String(Math.round(volPref[k]))) sl.value = String(Math.round(volPref[k]));
    if (lb) lb.textContent = String(Math.round(volPref[k]));
    if (persist) writePref(VOL_KEYS[k], String(Math.round(volPref[k])));
  }
}
applyVolumes(false);
for (const k of ['sfx', 'amb', 'ui', 'music']) {
  const sl = document.getElementById('vol-' + k);
  if (!sl) continue;
  sl.addEventListener('input', () => { volPref[k] = clamp(Number(sl.value) || 0, 0, 100); applyVolumes(true); });
  sl.addEventListener('change', () => { try { sl.blur(); } catch (_) {} });
}

// ---------- v2.7：省电模式（手动开关 / 手机低电量未充电时自动开启：30 帧上限 + 低画质） ----------
let powerSave = false, psSavedCap = 0, psAuto = false;
function applyPowerSave(on, auto) {
  on = !!on;
  if (on === powerSave) return;
  powerSave = on;
  psAuto = on && !!auto;
  const btn = document.getElementById('btn-powersave');
  if (btn) btn.textContent = powerSave ? '🔋 省电：开' : '🔋 省电：关';
  if (powerSave) {
    psSavedCap = fpsCap;
    fpsCap = fpsCap > 0 ? Math.min(fpsCap, 30) : 30;
    if (view) view.applyPerf('low');
    if (auto && hud) hud.toast('🔋 手机电量偏低且未在充电：已自动开启省电模式（30 帧 + 低画质），可在菜单关闭', 3400);
  } else {
    fpsCap = psSavedCap; psSavedCap = 0;
    if (view) view.applyPerf(qualityPref);
  }
  lastFrame = performance.now(); nextRenderAt = 0;
}
function setupPowerSave() {
  const btn = document.getElementById('btn-powersave');
  if (btn) {
    btn.textContent = powerSave ? '🔋 省电：开' : '🔋 省电：关';
    btn.addEventListener('click', (e) => {
      applyPowerSave(!powerSave, false);
      writePref('skylines-powersave', powerSave ? '1' : '0');
      if (hud) hud.toast(powerSave ? '🔋 已开启省电模式：30 帧上限 + 低画质' : '🔋 已关闭省电模式，画质与帧率上限已恢复', 2000);
      e.currentTarget.blur();
    });
  }
  if (readPref('skylines-powersave', '0') === '1') applyPowerSave(true, false);
  // 低电量自动：仅手机界面且未充电且电量 ≤ 20% 时自动开（不写偏好，充电后自动恢复）
  try {
    if (navigator.getBattery) navigator.getBattery().then((bat) => {
      const check = () => {
        const low = !bat.charging && bat.level <= 0.2;
        if (low && !powerSave && isMobileUI()) applyPowerSave(true, true);
        else if (!low && powerSave && psAuto) { applyPowerSave(false, false); if (hud) hud.toast('🔋 已恢复充电，退出自动省电模式', 2200); }
      };
      check();
      bat.addEventListener('levelchange', check);
      bat.addEventListener('chargingchange', check);
    }).catch(() => {});
  } catch (_) {}
}

// ---------- v2.7：手机竖屏横屏提示 & 紧凑工具坞 ----------
function updateLandHint() {
  let dismissed = false;
  try { dismissed = localStorage.getItem('skylines-land-hint') === '1'; } catch (_) {}
  const portrait = window.innerHeight > window.innerWidth * 1.05;
  document.body.classList.toggle('show-land', isMobileUI() && portrait && !dismissed);
  const tb = document.getElementById('toolbar');
  if (tb) {
    const compact = isMobileUI() && readPref('skylines-dock-compact', '1') === '1';
    tb.classList.toggle('compact', compact);
    const dm = document.getElementById('dock-more');
    if (dm) { dm.querySelector('b').textContent = compact ? '⋯' : '▾'; dm.querySelector('span').textContent = compact ? '更多' : '收起'; }
  }
}
document.getElementById('land-hint-x')?.addEventListener('click', (e) => {
  writePref('skylines-land-hint', '1');
  document.body.classList.remove('show-land');
  e.currentTarget.blur();
});
document.getElementById('dock-more')?.addEventListener('click', (e) => {
  const cur = readPref('skylines-dock-compact', '1') === '1';
  writePref('skylines-dock-compact', cur ? '0' : '1');
  updateLandHint();
  measureDock();
  e.currentTarget.blur();
});

// ---------- v2.8：数据图层悬停读数 tooltip ----------
let dvTipRaf = 0;
function hideDvTip() { document.getElementById('dv-tip')?.classList.add('hidden'); }
function bindDvTip() {
  const tip = document.getElementById('dv-tip');
  const vp = document.getElementById('viewport');
  if (!tip || !vp) return;
  const hide = () => tip.classList.add('hidden');
  vp.addEventListener('pointermove', (e) => {
    if (e.pointerType === 'touch') { hide(); return; }
    if (!view || view.dataView === 'none' || tool !== 'none' || photoMode) { hide(); return; }
    const cx = e.clientX, cy = e.clientY;
    if (dvTipRaf) return;
    dvTipRaf = requestAnimationFrame(() => {
      dvTipRaf = 0;
      if (!view || view.dataView === 'none') { hide(); return; }
      const cell = view.pickCell(cx, cy);
      const r = cell && view.dvReadout ? view.dvReadout(cell[0], cell[1], state) : null;
      if (!r) { hide(); return; }
      tip.innerHTML = `<b>${r.label}</b><span><i style="background:${r.color}"></i>${r.val}</span>`;
      tip.classList.remove('hidden');
      const w = tip.offsetWidth || 170, h = tip.offsetHeight || 40;
      tip.style.left = Math.min(window.innerWidth - w - 8, cx + 16) + 'px';
      tip.style.top = Math.min(window.innerHeight - h - 8, cy + 16) + 'px';
    });
  });
  vp.addEventListener('pointerleave', hide);
  vp.addEventListener('pointerdown', hide);
}

// ---------- v2.8：建筑外观主题（现代玻璃 / 暖色欧式 / 工业砖混） ----------
const THEME_NAMES = { modern: '现代玻璃', europe: '暖色欧式', industrial: '工业砖混', neon: '未来霓虹' };
let themePref = readPref('skylines-theme', 'modern');
if (!THEME_NAMES[themePref]) themePref = 'modern';
function refreshThemeSeg() {
  for (const b of document.querySelectorAll('#theme-seg button')) b.classList.toggle('active', b.dataset.theme === themePref);
}
function applyTheme(name, persist = true) {
  if (!THEME_NAMES[name]) name = 'modern';
  themePref = name;
  if (view && view.setTheme) view.setTheme(name);
  refreshThemeSeg();
  if (persist) writePref('skylines-theme', name);
}
for (const b of document.querySelectorAll('#theme-seg button')) {
  b.addEventListener('click', () => {
    applyTheme(b.dataset.theme);
    b.blur();
    if (hud) hud.toast(`🏗 建筑风格已切换：${THEME_NAMES[themePref]}`, 1800);
  });
}
refreshThemeSeg();

// ---------- v2.9：难度选择 / 色弱配色 / 减少动画 / PWA 安装 ----------
let diffPref = readPref('skylines-difficulty', 'normal');
if (!DIFFICULTY[diffPref]) diffPref = 'normal';
let cvdPref = readPref('skylines-cvd', '0') === '1';
let rmPref = readPref('skylines-rmotion', 'auto'); // auto（跟随系统）/ on / off
const sysReduce = (() => { try { return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch (_) { return false; } })();
const motionReduced = () => rmPref === 'on' || (rmPref === 'auto' && sysReduce);
function refreshDiffSeg() { for (const b of document.querySelectorAll('#diff-seg button')) b.classList.toggle('active', b.dataset.diff === diffPref); }
for (const b of document.querySelectorAll('#diff-seg button')) {
  b.addEventListener('click', () => {
    diffPref = DIFFICULTY[b.dataset.diff] ? b.dataset.diff : 'normal';
    writePref('skylines-difficulty', diffPref);
    refreshDiffSeg();
    b.blur();
    const d = DIFFICULTY[diffPref];
    if (hud) hud.toast(`新游戏难度：${d.icon} ${d.name}（${d.desc}）· 下次「新游戏 / 市长挑战」生效`, 2800);
  });
}
refreshDiffSeg();
function refreshA11yBtns() {
  const b1 = document.getElementById('btn-cvd'); if (b1) b1.textContent = `🎨 色弱配色：${cvdPref ? '开' : '关'}`;
  const b2 = document.getElementById('btn-rmotion'); if (b2) b2.textContent = motionReduced() ? '🎞 减少动画：开' : '🎞 减少动画：关';
}
function applyA11y() {
  refreshA11yBtns();
  if (hud && hud.setCvd) hud.setCvd(cvdPref);
  if (view) {
    if (view.setCvd) view.setCvd(cvdPref);
    if (view.setReducedMotion) view.setReducedMotion(motionReduced());
  }
}
document.getElementById('btn-cvd')?.addEventListener('click', (e) => {
  cvdPref = !cvdPref; writePref('skylines-cvd', cvdPref ? '1' : '0'); applyA11y(); hideDvTip();
  if (hud) hud.toast(cvdPref ? '🎨 色弱配色已开启：图层改用蓝青 / 品红 / 亮黄高对比配色' : '色弱配色已关闭', 2400);
  e.currentTarget.blur();
});
document.getElementById('btn-rmotion')?.addEventListener('click', (e) => {
  rmPref = motionReduced() ? 'off' : 'on'; writePref('skylines-rmotion', rmPref); applyA11y();
  if (hud) hud.toast(motionReduced() ? '🎞 减少动画已开启：关闭长楼弹跳与施工扬尘' : '动画效果已恢复', 2200);
  e.currentTarget.blur();
});
// PWA 安装（beforeinstallprompt）
let installPrompt = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  installPrompt = e;
  const b = document.getElementById('btn-install');
  if (b) { b.disabled = false; b.title = '把游戏安装到桌面 / 主屏幕，像原生应用一样离线启动'; }
});
document.getElementById('btn-install')?.addEventListener('click', async (e) => {
  const b = e.currentTarget;
  if (!installPrompt) { if (hud) hud.toast('当前浏览器未提供安装入口：可在浏览器地址栏右侧点「安装」，或手机上「添加到主屏幕」', 3200); b.blur(); return; }
  try { installPrompt.prompt(); await installPrompt.userChoice; } catch (_) {}
  installPrompt = null;
  b.blur();
});
window.addEventListener('appinstalled', () => { if (hud) hud.toast('📲 已安装到桌面 / 主屏幕，可以离线启动啦', 2600); });

// ---------- v2.8：市长挑战关卡（固定种子地图 + 限时目标 + 星级） ----------
let challengeCheckDay = -1;
function startChallenge(id) {
  const ch = getChallenge(id);
  if (!ch) return;
  pushUndo();
  const ns = createState(diffPref);
  buildChallengeStart(ns, ch);
  ns.money = ch.money;
  ns.challenge = { id: ch.id, startDay: 0, deadline: ch.days, done: false, failed: false, stars: 0 };
  state = ns;
  challengeCheckDay = -1;
  resyncAll();
  hud.hideMenu();
  if (hud.hideChallenge) hud.hideChallenge();
  hideDvTip();
  if (tool !== 'none') setTool('none');
  homeCamera();
  hud.update(state, tool);
  hud.toast(`🎯 挑战开始：${ch.icon} ${ch.name} — ${ch.desc}（限时 ${ch.days} 天）`, 4200);
  audio.playSuccess();
}
function exitChallenge() {
  if (!state.challenge) return;
  pushUndo();
  state.challenge = null;
  hud.update(state, tool);
  hud.toast('已退出市长挑战，可以继续自由建设（Ctrl+Z 可撤销）', 2200);
}
function evalChallengeNow() {
  const c = state.challenge;
  if (!c || c.done || c.failed) return;
  if (c.daily) return; // v5.0：每日挑战由 updateV5Frame 单独结算
  const ch = getChallenge(c.id);
  if (!ch) { state.challenge = null; return; }
  const ev = evalChallenge(state, ch);
  if (ev.all) {
    const elapsed = Math.max(0, state.day - c.startDay);
    c.done = true; c.stars = starsFor(ch, elapsed); c.doneDay = elapsed;
    state.money += ch.reward;
    saveChallengeRecord(ch.id, c.stars, elapsed);
    hud.toast(`🎉 挑战「${ch.name}」完成！用时 ${elapsed} 天 ${'⭐'.repeat(c.stars)}，奖励 ¥${ch.reward.toLocaleString('zh-CN')} 已入账`, 5200);
    audio.playSuccess();
  } else if (ev.daysLeft <= 0) {
    c.failed = true;
    hud.toast(`⌛ 挑战「${ch.name}」超时未完成——打开「☰ 菜单 → 🎯 市长挑战」可重新开始`, 4400);
    audio.playAlert();
  }
  hud.update(state, tool);
}
// 城市问题清单点击：镜头跳到问题建筑并弹出详情卡
function jumpToIssue(kind, x, z) {
  const [wx, wz] = cellToWorldXZ(x, z);
  centerCameraAt(wx, wz);
  const inf = buildInfoAt(x, z);
  if (inf) { infoSel = { x, z }; infoRefreshAt = 0; hud.showBuildingInfo(inf); }
  const names = { power: '缺电', water: '缺水', sewage: '未接污水', garbage: '未接垃圾清运', poll: '重污染住宅' };
  hud.toast(`已定位到一处「${names[kind] || kind}」建筑（已打开详情卡）`, 2200);
}

// 把所有「当前城市」视图重新同步（读档 / 导入 / 撤销 / 新游戏后调用）
function resyncAll() {
  lastEventShown = -1;
  busDraftStops = [];
  terrainBox = null;
  if (state) state.dirtyTerrain = false;
  lastFerrySig = '';
  // v3.1：新游戏 / 读旧档 / 导入 / 撤销后，确保城外高速已铺好（旧档没有就补铺；已有道路不覆盖）
  try { ensureExternal(state); } catch (_) {}
  if (view) {
    view.resetCars();
    if (view.skipBuildAnim) view.skipBuildAnim();
    view.setBusDraft([]);
    view.syncBusRoutes(state);
    view.refreshTerrain();            // v2.3：读档 / 撤销 / 新游戏后重建地面（地形叠层可能变了）
    view.syncFerries(state);
    view.syncMetro(state);
    view.syncUnlock(state, tool === 'expand');
  }
  refreshDiag();
}
// v2.6：立即刷新「规划区为什么没长楼」诊断（不等下一天的结算），提醒条随之更新
function refreshDiag() {
  try { if (state) state.diag = growthDiag(state); } catch (_) {}
  if (hud) hud.update(state, tool);
}

hud = createHud({
  onTax: (k, d) => {
    state.taxes[k] = clamp(state.taxes[k] + d, 0, ECO.maxTax);
    hud.update(state, tool);
  },
  onDataView: (mode) => { hideDvTip(); view.setDataView(mode); },
  onQuality: (q) => {
    if (powerSave) applyPowerSave(false, false);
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
  // v1.8：多存档槽（v2.3：带缩略图）
  onSlotSave: (n) => {
    const ok = saveSlot(n, state, view ? view.thumbnail() : undefined);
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
    hud.toast('已隐藏新手引导，可在「☰ 菜单 → 🎯 恢复新手引导」重新显示', 2200);
  },
  onFpsCap: (v) => {
    if (powerSave) applyPowerSave(false, false);
    fpsCap = Math.max(0, Number(v) || 0);
    writePref('skylines-fpscap', String(fpsCap));
    lastFrame = performance.now(); nextRenderAt = 0;
    hud.toast(fpsCap > 0 ? `帧率上限：${fpsCap} FPS` : '帧率上限：不限制', 1500);
  },
  // v2.3：政策与贷款
  onPolicy: (key) => {
    if (!state.policies) state.policies = {};
    state.policies[key] = !state.policies[key];
    const names = { busSub: '公交补贴', indLimit: '重污染工业限制', congFee: '拥堵费', ecoZone: '环保限行', quakeProof: '抗震设防', oddEven: '尾号限行', wasteSort: '垃圾分类', nightLight: '夜景灯光' };
    hud.toast(`${state.policies[key] ? '✅ 已开启' : '已关闭'}政策：${names[key] || key}`);
    try { updateEnvironment(state); } catch (_) {}
    hud.renderPolicy(state);
    hud.update(state, tool);
  },
  onLoan: (act) => {
    const err = act === 'borrow' ? takeLoan(state, 50000) : repayLoan(state);
    if (err) hud.toast(err, 2200);
    else { hud.toast(act === 'borrow' ? '💰 贷款 ¥50,000 已到账（月息 1.5%）' : '✅ 已还清全部贷款', 2200); audio.playCash(); }
    hud.renderPolicy(state);
    hud.update(state, tool);
  },
  // v2.4：应急拨款 / 分享码 / 最堵路口 / 单行箭头
  onRelief: () => {
    const res = claimRelief(state);
    if (typeof res === 'string') hud.toast(res, 2200);
    else { hud.toast(`🚨 应急拨款 ¥${res.amt.toLocaleString('zh-CN')} 已到账`, 2400); audio.playCash(); }
    if (hud.isPolicyOpen()) hud.renderPolicy(state);
    hud.update(state, tool);
  },
  onShare: () => copyShareCode(),
  onShareImport: () => promptImportShare(),
  onJam: () => gotoWorstJam(),
  onOneWay: () => toggleOneWayHighlight(),
  // v2.6：建设提醒条上的「去建电厂 / 去建水站 / 去修路 / 看污染」：切到对应工具并把镜头带到第一格被卡住的规划地
  onGrowFix: (kind) => {
    const d = state.diag;
    const fp = d && d.first ? d.first : null;
    if (kind === 'power') { opt.power = opt.power || 'power1'; setTool('power'); hud.toast('⚡ 选好电厂类型后，点空地建造（电厂要建在紧邻道路的位置）', 3000, fp); }
    else if (kind === 'water') { opt.water = opt.water || 'water1'; setTool('water'); hud.toast('💧 选好水站后，点在「河边 / 湖边且紧邻道路」的空地上', 3200, fp); }
    else if (kind === 'road') { setTool('road'); hud.toast('🛣 在规划格旁边修一条地面道路', 2600, fp); }
    else if (kind === 'poll') { view.setDataView('poll'); hud.setDataViewActive('poll'); hud.toast('🏭 污染图层：重污染地块不长住宅，把住宅挪到上风向或加绿化', 3200, fp); }
    if (d && d.first && kind !== 'poll') { const [wx, wz] = cellToWorldXZ(d.first[0], d.first[1]); centerCameraAt(wx, wz); }
  },
  onInfoClose: () => { infoSel = null; },
  // ---- v2.8 ----
  onBudget: (k, v) => {
    if (!state.budgetAdj) state.budgetAdj = { health: 100, edu: 100, fire: 100, police: 100, park: 100 };
    state.budgetAdj[k] = clamp(Math.round(Number(v) / 5) * 5, 50, 150);
    try { state.stats = computeStats(state); } catch (_) {}
    try { updateEnvironment(state); } catch (_) {}
    hud.update(state, tool);
  },
  onChallengeStart: (id) => startChallenge(id),
  onChallengeExit: () => exitChallenge(),
  onIssue: (kind, x, z) => jumpToIssue(kind, x, z),
  onMsgGoto: (pos) => {
    if (!pos || pos[0] === undefined) return;
    hud.hideMsg();
    const [wx, wz] = cellToWorldXZ(pos[0], pos[1]);
    centerCameraAt(wx, wz);
    const inf = buildInfoAt(pos[0], pos[1]);
    if (inf) { infoSel = { x: pos[0], z: pos[1] }; infoRefreshAt = 0; hud.showBuildingInfo(inf); }
  },
  // ---- v2.9 ----
  onRoutesAct: (act, i) => {
    if (!Number.isInteger(i) || i < 0) return;
    if (act !== 'add' && act !== 'del') return;
    handleBusRoutePick(act + ':' + i);
    hud.renderRoutes(state);
    hud.update(state, tool);
  },
  getBusEco: () => computeBusEconomy(state),
  onQuestGo: (t) => {
    if (!toolBtnsMap[t]) return;
    if (t === 'power' && !opt.power) opt.power = 'power1';
    if (t === 'water' && !opt.water) opt.water = 'water1';
    setTool(t);
    hud.toast(`🎯 已切到「${toolBtnsMap[t]}」工具，按任务提示操作即可`, 2400);
  },
});
const toolBtnsMap = { road: '道路', power: '电力', water: '供水', zone1: '住宅', zone2: '商业' };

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
  // v2.3.1：实时量右上时间控制条宽度 → 左上城市概况按它留出右边距，任何窗口宽度都不再被时间选项压住
  const rt = document.getElementById('right-top');
  if (rt) {
    let w = 0;
    for (const ch of rt.children) {
      if (!ch || ch.offsetParent === null) continue;
      const r = ch.getBoundingClientRect();
      if (r.width > w) w = r.width;
    }
    document.documentElement.style.setProperty('--rt-w', Math.ceil(w || rt.offsetWidth || 0) + 'px');
  }
}
function syncUiRuntime() {
  refreshUiSeg();
  if (view) view.controls.touches.ONE = (tool === 'none' && touchPanUI()) ? TOUCH_PAN : null;
  updateLandHint();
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
// v1.9 手机界面右侧浮动「撤销」按钮在 bindUndoHold 中统一绑定（v2.4：支持长按连续撤销）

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

// ===========================================================================
// v5.0：自定义键位 / 电台播报 / 电影镜头 / 小地图 / 城市数据面板 / CSV / 每日挑战 / 自定义难度
// ===========================================================================
const KEY_STORE = 'skylines-keybinds';
function loadKeyBinds() { try { const o = JSON.parse(localStorage.getItem(KEY_STORE) || '{}'); return o && typeof o === 'object' ? o : {}; } catch (_) { return {}; } }
let keyBinds = loadKeyBinds();
function saveKeyBinds() { writePref(KEY_STORE, JSON.stringify(keyBinds)); }
let keyCapture = null;
function keyActionFromCode(code) {
  for (const [id, , def] of KEY_ACTIONS) { const b = keyBinds[id] || def; if (b === code) return id; }
  return null;
}
function runKeyAction(id) {
  switch (id) {
    case 'road': setTool('road'); return true;
    case 'bulldoze': setTool('bulldoze'); return true;
    case 'zone1': setTool('zone1'); return true;
    case 'zone2': setTool('zone2'); return true;
    case 'zone3': setTool('zone3'); return true;
    case 'zone4': setTool('zone4'); return true;
    case 'landmark': setTool('landmark'); return true;
    case 'busroute': setTool('busroute'); return true;
    case 'terrain': setTool('terrain'); return true;
    case 'expand': setTool('expand'); return true;
    case 'photo': setPhotoMode(!photoMode); return true;
    case 'pause': togglePause(); return true;
    case 'undo': undo(); return true;
    case 'home': homeCamera(); return true;
    case 'cam': setCamMode((camMode + 1) % 4); return true;
    default: return false;
  }
}

// ---- 电台播报（Web Speech API，可开关） ----
let radioOn = readPref('skylines-radio', '0') === '1';
function radioSpeak(text) {
  if (!radioOn || typeof window === 'undefined' || !('speechSynthesis' in window)) return;
  try {
    const clean = String(text || '').replace(/[^\u4e00-\u9fa5A-Za-z0-9%¥.,，。！？：、\s-]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!clean) return;
    const u = new SpeechSynthesisUtterance(clean);
    u.lang = 'zh-CN'; u.rate = 1.05; u.pitch = 1.0; u.volume = 0.9;
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(u);
  } catch (_) {}
}
function refreshRadioBtn() { const b = document.getElementById('btn-radio'); if (b) b.textContent = `📻 电台：${radioOn ? '开' : '关'}`; }
refreshRadioBtn();

// ---- 电影镜头（1 跟车 / 2 第一人称街景 / 3 自由飞行；C 切换） ----
let camMode = 0;
const CAM_NAMES = ['关', '跟车', '街景', '自由飞行'];
function setCamMode(m) {
  camMode = ((m | 0) % 4 + 4) % 4;
  if (view) {
    try { view.controls.enabled = camMode === 0; } catch (_) {}
    if (camMode === 2) {
      const t = view.controls.target;
      view.camera.position.set(t.x + 11, 2.7, t.z + 11);
    }
  }
  const b = document.getElementById('btn-cam');
  if (b) b.textContent = `🎥 电影镜头：${CAM_NAMES[camMode]}`;
  if (hud) hud.toast(camMode === 0 ? '🎥 电影镜头已关闭（恢复自由视角）' : `🎥 电影镜头：${CAM_NAMES[camMode]}（按 C 切换下一种，WASD 平移${camMode === 3 ? ' / QE 升降' : ''}）`, 2400);
  return camMode;
}
function updateV5Camera(dt) {
  if (!view || !camMode) return;
  const cam = view.camera, tgt = view.controls.target;
  if (camMode === 1) {
    const lead = view.carLead ? view.carLead(tgt.x, tgt.z) : null;
    const L = lead || { x: tgt.x, z: tgt.z, dx: 1, dz: 0 };
    const tx = L.x - L.dx * 15, ty = 8.2, tz = L.z - L.dz * 15;
    const k = Math.min(1, dt * 2.6);
    cam.position.x += (tx - cam.position.x) * k; cam.position.y += (ty - cam.position.y) * k; cam.position.z += (tz - cam.position.z) * k;
    tgt.x += (L.x - tgt.x) * 0.12; tgt.z += (L.z - tgt.z) * 0.12;
    cam.lookAt(L.x + L.dx * 6, 2.4, L.z + L.dz * 6);
  } else if (camMode === 2) {
    const cx = tgt.x, cz = tgt.z;
    cam.position.y += (2.7 - cam.position.y) * Math.min(1, dt * 4);
    const dx = cam.position.x - cx, dz = cam.position.z - cz, l = Math.hypot(dx, dz) || 1;
    // 站在街角，朝街道纵深看过去（镜头外围 → 注视点方向再延伸 30 米）
    cam.lookAt(cx - (dx / l) * 12, 3.4, cz - (dz / l) * 12);
  } else if (camMode === 3) {
    const sp = (keys.has('ShiftLeft') || keys.has('ShiftRight') ? 55 : 24) * dt;
    const e = cam.matrixWorld.elements;
    let fx = -e[8], fz = -e[10]; const fl = Math.hypot(fx, fz) || 1; fx /= fl; fz /= fl;
    const rx = -fz, rz = fx;
    let mx = 0, mz = 0, my = 0;
    if (keys.has('KeyW') || keys.has('ArrowUp')) mz += 1;
    if (keys.has('KeyS') || keys.has('ArrowDown')) mz -= 1;
    if (keys.has('KeyD') || keys.has('ArrowRight')) mx += 1;
    if (keys.has('KeyA') || keys.has('ArrowLeft')) mx -= 1;
    if (keys.has('KeyE') || keys.has('Space')) my += 1;
    if (keys.has('KeyQ')) my -= 1;
    cam.position.x += (fx * mz + rx * mx) * sp; cam.position.z += (fz * mz + rz * mx) * sp; cam.position.y += my * sp * 0.8;
    cam.position.y = Math.max(2, cam.position.y);
    tgt.x = cam.position.x + fx * 22; tgt.y = cam.position.y; tgt.z = cam.position.z + fz * 22;
  }
}

// ---- v5.0 小地图（重现 + 升级：道路 / 建筑 / 水域 / 视野框 / 问题点闪烁 / 点击跳转） ----
const mmCanvas = document.createElement('canvas');
mmCanvas.id = 'v5-minimap'; mmCanvas.width = 360; mmCanvas.height = 360; mmCanvas.title = '小地图：点击跳转镜头；红点=事故，橙点=火灾，黄点=未接通高速';
document.body.appendChild(mmCanvas);
const mmCtx = mmCanvas.getContext('2d');
let mmAcc = 0;
let mmIssues = [];
function drawMiniMap(now) {
  if (!mmCtx || !state) return;
  const S = mmCanvas.width;
  const k = S / N;
  mmCtx.fillStyle = '#0e1a22'; mmCtx.fillRect(0, 0, S, S);
  // 水域
  try {
    const TM = terrainMap();
    mmCtx.fillStyle = '#1b5570';
    for (let z = 0; z < N; z += 3) for (let x = 0; x < N; x += 3) if (TM.depth[z * N + x] > 0.08) mmCtx.fillRect(x * k, z * k, 3 * k + 0.6, 3 * k + 0.6);
  } catch (_) {}
  // 已解锁区域边界（暗色上叠一点亮）
  mmCtx.fillStyle = 'rgba(255,255,255,0.04)';
  if (state.unlocked) {
    for (let t = 0; t < state.unlocked.length; t++) if (state.unlocked[t]) mmCtx.fillRect((t % 10) * 10 * k, Math.floor(t / 10) * 10 * k, 10 * k, 10 * k);
  }
  // 道路
  const R = state.roads; const list = state._roadList;
  mmCtx.fillStyle = '#c8d2da';
  if (list && list.length) { for (let q = 0; q < list.length; q++) { const i = list[q]; mmCtx.fillRect((i % N) * k, ((i / N) | 0) * k, Math.max(1, k), Math.max(1, k)); } }
  else { for (let z = 0; z < N; z++) for (let x = 0; x < N; x++) { const t = R[z * N + x]; if (t) { mmCtx.fillStyle = t === PATH_TYPE ? '#7fbf8a' : '#c8d2da'; mmCtx.fillRect(x * k, z * k, Math.max(1, k), Math.max(1, k)); } } }
  // 建筑
  const bc = { 1: '#56c46a', 2: '#4aa3ff', 3: '#f0b03a', 4: '#35c9b6' };
  for (const b of (state.buildings || [])) { mmCtx.fillStyle = bc[b.type] || '#aaa'; mmCtx.fillRect(b.x * k, b.z * k, Math.max(1.2, k * 1.2), Math.max(1.2, k * 1.2)); }
  // 城际高速
  if (state.external && state.external.stubs) {
    for (const st of state.external.stubs) {
      mmCtx.fillStyle = st.connected ? '#48d17a' : '#ffb03a';
      for (const c of st.cells) mmCtx.fillRect(c[0] * k, c[1] * k, Math.max(1.2, k * 1.3), Math.max(1.2, k * 1.3));
    }
  }
  // 问题点
  mmIssues = [];
  const fl = 0.45 + 0.55 * (0.5 + 0.5 * Math.sin((now || performance.now()) / 220));
  for (const a of (state.accidents || [])) mmIssues.push({ x: a.x, z: a.z, color: '#ff4d4d', label: '交通事故' });
  for (const f of (state.fires || [])) mmIssues.push({ x: f.x, z: f.z, color: '#ff9a2e', label: '火灾' });
  for (const st of ((state.external && state.external.stubs) || [])) if (!st.connected && st.end) mmIssues.push({ x: st.end[0], z: st.end[1], color: '#ffd24a', label: '未接通城际高速' });
  for (const it of mmIssues) {
    it.nx = (it.x + 0.5) / N; it.ny = (it.z + 0.5) / N;
    mmCtx.globalAlpha = fl; mmCtx.fillStyle = it.color;
    mmCtx.beginPath(); mmCtx.arc(it.nx * S, it.ny * S, 6, 0, Math.PI * 2); mmCtx.fill();
    mmCtx.strokeStyle = '#fff'; mmCtx.lineWidth = 1.5; mmCtx.stroke();
  }
  mmCtx.globalAlpha = 1;
  // 视野框
  if (view) {
    const t = view.controls.target;
    const dc = view.camera.position.distanceTo(t);
    const rad = clamp(dc * 0.55 / CELL, 6, N * 0.45);
    const cx = clamp(((t.x + WORLD / 2) / CELL) * k, 0, S), cz = clamp(((t.z + WORLD / 2) / CELL) * k, 0, S), rr = rad * k;
    mmCtx.strokeStyle = '#ffffff'; mmCtx.lineWidth = 2; mmCtx.globalAlpha = 0.85;
    mmCtx.strokeRect(clamp(cx - rr, 0, S), clamp(cz - rr, 0, S), Math.min(rr * 2, S), Math.min(rr * 2, S));
    mmCtx.globalAlpha = 1;
  }
  mmCtx.strokeStyle = 'rgba(255,255,255,0.25)'; mmCtx.lineWidth = 2; mmCtx.strokeRect(0, 0, S, S);
}
mmCanvas.addEventListener('click', (e) => {
  if (!view) return;
  const r = mmCanvas.getBoundingClientRect();
  const nx = clamp((e.clientX - r.left) / r.width, 0, 1), nz = clamp((e.clientY - r.top) / r.height, 0, 1);
  let hit = null;
  for (const it of mmIssues) { if (Math.hypot((it.nx - nx) * r.width, (it.ny - nz) * r.height) < 12) { hit = it; break; } }
  const tx = hit ? hit.x : Math.floor(nx * N), tz = hit ? hit.z : Math.floor(nz * N);
  centerCameraAt((tx + 0.5) * CELL - WORLD / 2, (tz + 0.5) * CELL - WORLD / 2);
  if (hit && hud) hud.toast(`📍 已跳转到：${hit.label}（${hit.x}, ${hit.z}）`, 2000);
});

// ---- v5.0 面板与按钮 ----
function openCityPanel() {
  if (!hud) return;
  hud.hideMenu();
  hud.showV5('📊 城市数据（v5.0）', cityDataHtml(state));
}
function openDailyPanel() {
  if (!hud) return;
  hud.hideMenu();
  hud.showV5('📅 每日挑战 / 成绩卡', dailyHtml(state));
}
function openCustomPanel() {
  if (!hud) return;
  hud.hideMenu();
  hud.showV5('🎛 自定义难度 / 新游戏+', customHtml(state));
}
function openKeybindPanel() {
  if (!hud) return;
  hud.hideMenu();
  hud.showV5('⌨ 自定义快捷键', keybindHtml(keyBinds));
}

// ---- v6.0 面板 / 设置 / 交互 ----
let coverMode = null; // null | 'all' | 数组（教育/医疗/消防/治安/公园/公交）
let lastAdvisorDay = -1;
const COVER_MODES = [null, 'all', ['edu', 'health'], ['fire', 'police'], ['park', 'bus']];
const COVER_LABEL = { 'null': '⭕ 覆盖圈', all: '⭕ 覆盖圈：全部', 'edu,health': '⭕ 覆盖圈：教育医疗', 'fire,police': '⭕ 覆盖圈：消防治安', 'park,bus': '⭕ 覆盖圈：公园公交' };
const coverKeyOf = (m) => (m === null ? 'null' : Array.isArray(m) ? m.join(',') : m);
function hapticOn() { return readPref('skylines-haptic', '1') === '1'; }
function haptic(ms = 12) { try { if (hapticOn() && navigator.vibrate) navigator.vibrate(ms); } catch (_) {} }
function uiScalePref() { return clamp(Number(readPref('skylines-uiscale', '1')) || 1, 0.85, 1.15); }
function applyUiScale(z) { const v = z === undefined ? uiScalePref() : z; try { document.body.style.zoom = String(v); document.documentElement.style.setProperty('--ui-scale', String(v)); } catch (_) {} return v; }
function applyCoverage(mode) {
  coverMode = mode;
  if (view && view.setCoverage) { try { view.setCoverage(state, coverMode); } catch (_) {} }
  const btn = document.getElementById('btn-v6-cover');
  if (btn) btn.textContent = COVER_LABEL[coverKeyOf(coverMode)] || '⭕ 覆盖圈';
  return coverMode;
}
function openV6Panel(kind) {
  if (!hud) return;
  hud.hideMenu();
  ensureV6(state);
  let html = '';
  if (kind === 'maps') html = mapsHtml(getActiveMapId());
  else if (kind === 'district') html = districtHtml(state);
  else if (kind === 'ordinance') html = ordinanceHtml(state);
  else if (kind === 'traffic') html = trafficHtml(state);
  else if (kind === 'transit') html = transitHtml(state);
  else if (kind === 'finance') html = financeHtml(state);
  else if (kind === 'supply') html = supplyHtml(state);
  else if (kind === 'insurance') html = insuranceHtml(state);
  else if (kind === 'advisor') html = advisorHtml(state);
  else if (kind === 'rating') html = ratingHtml(state);
  else if (kind === 'snaps') html = snapsHtml(listSnaps());
  else if (kind === 'settings') html = settingsHtml({ haptic: hapticOn(), uiScale: uiScalePref() });
  else if (kind === 'stats') html = v6StatsHtml(state);
  hud.showV5(V6_TITLES[kind] || 'v6.0', html);
}
// 切换地图并开新局（v6.0）
function startMapGame(mapId) {
  const def = getMapDef(mapId);
  pushUndo();
  setActiveMap(def.id);
  terraReset();
  ensureV6(state);
  // 新城市：清掉旧城的街区/法令/债券等 v6 状态
  state = createState(diffPref);
  ensureV6(state);
  try { ensureExternal(state); } catch (_) {}
  resyncAll();
  if (view && view.rebuildMapVisuals) { try { view.rebuildMapVisuals(); } catch (_) {} }
  if (view && view.refreshTerrain) { try { view.refreshTerrain(); } catch (_) {} }
  if (view && view.syncUnlock) view.syncUnlock(state, tool === 'expand');
  if (view && view.setCoverage) view.setCoverage(state, coverMode);
  homeCamera();
  refreshDiag();
  lastAdvisorDay = -1;
  if (hud) { hud.hideMenu(); hud.hideV5 && hud.hideV5(); hud.update(state, tool); hud.toast(`${def.icon} 已切换到地图「${def.name}」：${def.tags.join(' · ')} —— 用「道路」把城区接到城外高速末端即可打通外部城市`, 5200); }
  audio.playSuccess();
  return { map: def.id, name: def.name, money: state.money };
}
// 工具栏自定义排序（长按拖动，data-tool 作为顺序键）
function applyToolbarOrder() {
  const bar = document.getElementById('toolbar');
  if (!bar) return;
  const order = (() => { try { return JSON.parse(readPref('skylines-toolbar-order', '[]')); } catch (_) { return []; } })();
  if (!Array.isArray(order) || !order.length) return;
  const btns = Array.from(bar.children);
  const byKey = new Map(); btns.forEach((b) => byKey.set(b.dataset.tool || b.id || '', b));
  const dockMore = byKey.get('dock-more') || document.getElementById('dock-more');
  for (const k of order) { const b = byKey.get(k); if (b && b !== dockMore) bar.appendChild(b); }
  if (dockMore) bar.appendChild(dockMore);
}
function bindToolbarDrag() {
  const bar = document.getElementById('toolbar');
  if (!bar) return;
  let dragBtn = null, holdTimer = 0, dragging = false, startX = 0, startY = 0;
  const keyOf = (b) => b.dataset.tool || b.id || '';
  const saveNow = () => { const arr = Array.from(bar.children).map(keyOf).filter((k) => k && k !== 'dock-more'); writePref('skylines-toolbar-order', JSON.stringify(arr)); };
  const findTarget = (x, y) => { const el = document.elementFromPoint(x, y); return el && el.closest ? el.closest('#toolbar .tool') : null; };
  bar.addEventListener('pointerdown', (e) => {
    const b = e.target && e.target.closest ? e.target.closest('#toolbar .tool') : null;
    if (!b || b.id === 'dock-more') return;
    startX = e.clientX; startY = e.clientY; dragBtn = b; dragging = false;
    clearTimeout(holdTimer);
    holdTimer = setTimeout(() => { if (!dragBtn) return; dragging = true; dragBtn.classList.add('tb-dragging'); } , 380);
  }, true);
  bar.addEventListener('pointermove', (e) => {
    if (!dragBtn) return;
    if (!dragging) { if (Math.hypot(e.clientX - startX, e.clientY - startY) > 14) { clearTimeout(holdTimer); dragBtn = null; } return; }
    e.preventDefault();
    const tgt = findTarget(e.clientX, e.clientY);
    if (tgt && tgt !== dragBtn && tgt.id !== 'dock-more') {
      const kids = Array.from(bar.children);
      if (kids.indexOf(tgt) > kids.indexOf(dragBtn)) bar.insertBefore(dragBtn, tgt.nextSibling); else bar.insertBefore(dragBtn, tgt);
    }
  }, { passive: false });
  const end = () => {
    clearTimeout(holdTimer); holdTimer = 0;
    if (dragBtn && dragging) { dragBtn.classList.remove('tb-dragging'); saveNow(); if (hud) hud.toast('📱 工具栏顺序已保存', 1600); haptic(16); }
    dragBtn = null; dragging = false;
  };
  bar.addEventListener('pointerup', end, true);
  bar.addEventListener('pointercancel', end, true);
}
function restoreFromSnapshot(i) {
  const ok = restoreSnap(state, i);
  if (!ok) { if (hud) hud.toast('⚠️ 该快照不存在或已损坏', 2200); return false; }
  ensureV6(state);
  try { ensureExternal(state); } catch (_) {}
  resyncAll();
  if (view && view.rebuildMapVisuals) { try { view.rebuildMapVisuals(); } catch (_) {} }
  if (view && view.setCoverage) view.setCoverage(state, coverMode);
  homeCamera();
  refreshDiag();
  if (hud) { hud.hideV5 && hud.hideV5(); hud.update(state, tool); hud.toast(consumeLoadNote() || `⏪ 已回滚到快照 #${i + 1}`, 3200); }
  audio.playSuccess();
  return true;
}
function savePosterPng(s, name) {
  try {
    const url = makeRatingPoster(s);
    if (!url) return false;
    const a = document.createElement('a'); a.href = url; a.download = name || `skylines-rating-day${s.day}.png`;
    document.body.appendChild(a); a.click(); a.remove();
    return true;
  } catch (_) { return false; }
}
function downloadText(filename, text, mime = 'text/csv;charset=utf-8') {
  try {
    const blob = new Blob([text], { type: mime });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = filename;
    document.body.appendChild(a); a.click();
    setTimeout(() => { try { URL.revokeObjectURL(a.href); a.remove(); } catch (_) {} }, 800);
  } catch (_) {}
}
function exportCityCsv() { downloadText(`skylines-day${state.day}.csv`, toCsv(state)); if (hud) hud.toast('📑 已导出 CSV（月报 / 预算 / 城市指标）', 2400); }

function startCustomGame(custom, ng = false) {
  const c = normalizeCustom(custom);
  pushUndo();
  terraReset();
  const prevAch = (state.ach || []).slice();
  const bonus = ng ? ngPlusBonus(state) : 0;
  const ns = createState('custom');
  ns.difficulty = 'custom';
  ns.custom = c;
  ns.money = c.money + bonus;
  if (ng) { ns.ngPlus = true; ns.ach = prevAch; ns.money = c.money + bonus; }
  state = ns;
  challengeCheckDay = -1;
  resyncAll();
  if (hud) { hud.hideMenu(); hud.hideV5 && hud.hideV5(); }
  hud.update(state, tool);
  hud.toast(`🎛 自定义新游戏开始：资金 ¥${Math.round(state.money).toLocaleString('zh-CN')} · 税率 ×${c.taxMul} · 灾害 ×${c.eventMul} · 需求 ×${c.demandMul}${ng ? ' · 新游戏+ 已继承成就' : ''}`, 4200);
  audio.playSuccess();
  return state;
}
function startDailyRun() {
  const ch = dailyChallenge(todayKey());
  pushUndo();
  terraReset();
  const ns = createState('normal');
  buildChallengeStart(ns, ch);
  ns.money = ch.money;
  ns.challenge = { id: 'daily', daily: true, date: ch.date, seed: ch.seed, startDay: 0, deadline: ch.days, done: false, failed: false, stars: 0 };
  state = ns;
  challengeCheckDay = -1;
  resyncAll();
  if (hud) { hud.hideMenu(); hud.hideV5 && hud.hideV5(); hud.hideChallenge && hud.hideChallenge(); }
  hideDvTip();
  if (tool !== 'none') setTool('none');
  homeCamera();
  hud.update(state, tool);
  hud.toast(`📅 每日挑战 ${ch.date} 开始：${ch.days} 天内人口达到 ${ch.goal.pop}（今日种子 ${ch.seed}）`, 4600);
  audio.playSuccess();
}
function renderShareCard() {
  const out = document.getElementById('v5-share-out');
  if (!out) return;
  out.innerHTML = shareCardHtml(state);
  const code = makeShareCode({ date: todayKey(), pop: state.pop || 0, day: state.day || 0, happy: state.happiness || 0, stars: (state.challenge && state.challenge.stars) || 0 });
  const cv = document.getElementById('v5-share-cv');
  if (cv) {
    const c = cv.getContext('2d');
    const g = c.createLinearGradient(0, 0, 640, 360); g.addColorStop(0, '#0f2027'); g.addColorStop(1, '#2c5364');
    c.fillStyle = g; c.fillRect(0, 0, 640, 360);
    c.fillStyle = '#ffd24a'; c.font = 'bold 34px sans-serif'; c.fillText('天际线 Web · 城市成绩卡', 36, 64);
    c.fillStyle = '#ffffff'; c.font = 'bold 54px sans-serif'; c.fillText(`人口 ${Math.round(state.pop || 0).toLocaleString('zh-CN')}`, 36, 150);
    c.font = '24px sans-serif'; c.fillStyle = '#cfe3ef';
    c.fillText(`第 ${Math.round(state.day || 0)} 天 · 满意度 ${state.happiness || 0}% · 资产 ¥${Math.round(state.money || 0).toLocaleString('zh-CN')}`, 36, 205);
    c.fillText(`天气 ${(state.wx && state.wx.label) || ''} · 通勤 ${state.commuteAvgMin || 0} 分钟 · 游客 ${state.tourists || 0} 人`, 36, 245);
    c.fillStyle = '#9fe8c5'; c.font = 'bold 26px monospace'; c.fillText(code, 36, 312);
  }
  const dl = out.querySelector('[data-act="share-dl"]');
  if (dl) dl.addEventListener('click', () => {
    const cv2 = document.getElementById('v5-share-cv');
    if (!cv2) return;
    try { const a = document.createElement('a'); a.href = cv2.toDataURL('image/png'); a.download = `skylines-score-${todayKey()}.png`; document.body.appendChild(a); a.click(); a.remove(); } catch (_) {}
  });
}
function closeAllModals() { try { hud && hud.hideV5 && hud.hideV5(); } catch (_) {} }

// 面板内事件委托（按钮 / 键位录制）
document.addEventListener('click', (e) => {
  const t = e.target && e.target.closest ? e.target.closest('[data-act]') : null;
  if (!t) return;
  const act = t.dataset.act;
  if (act === 'etc') { const err = buyEtc(state); if (hud) hud.toast(err || '🎫 ETC 车道已开通（边贸 +8%，排队大幅缓解）', 2600); hud.update(state, tool); openCityPanel(); }
  else if (act === 'daily-start') { startDailyRun(); }
  else if (act === 'share-card') { renderShareCard(); }
  else if (act === 'custom-start') {
    const gv = (id, d) => { const el = document.getElementById(id); return el ? Number(el.value) : d; };
    startCustomGame({ money: gv('v5-c-money', 200000), eventMul: gv('v5-c-event', 1), demandMul: gv('v5-c-demand', 1), taxMul: gv('v5-c-tax', 1), seed: gv('v5-c-seed', 0) }, false);
  }
  else if (act === 'ngplus') {
    const gv = (id, d) => { const el = document.getElementById(id); return el ? Number(el.value) : d; };
    startCustomGame({ money: gv('v5-c-money', 200000), eventMul: gv('v5-c-event', 1), demandMul: gv('v5-c-demand', 1), taxMul: gv('v5-c-tax', 1), seed: gv('v5-c-seed', 0) }, true);
  }
  else if (act === 'keys-reset') { keyBinds = {}; saveKeyBinds(); openKeybindPanel(); if (hud) hud.toast('↺ 快捷键已恢复默认', 1800); }
  // ---- v6.0 面板事件 ----
  else if (act === 'v6-map') {
    const id = t.dataset.map;
    const def = getMapDef(id);
    if (hud) hud.hideV5 && hud.hideV5();
    if (id === getActiveMapId()) {
      if (!window.confirm(`当前已经是「${def.name}」。要在这张地图上重新开始吗？（当前进度不会保留）`)) return;
    } else if (!window.confirm(`切换到「${def.name}」并开始新游戏？\n当前城市的进度不会保留（建议先保存到存档槽）。`)) return;
    startMapGame(id);
  }
  else if (act === 'v6-ord') {
    const r = toggleOrdinance(state, t.dataset.id);
    if (hud) hud.toast(r.msg, 3000);
    if (r.ok) { audio.playClick(); haptic(); }
    hud.update(state, tool);
    openV6Panel('ordinance');
  }
  else if (act === 'v6-dtile') { setCurTile(Number(t.dataset.tid)); openV6Panel('district'); }
  else if (act === 'v6-dpol') {
    const v = ensureV6(state);
    const key = t.dataset.key, tid = getCurTile();
    const d = v.districts[tid];
    const on = !!(d && d.pol && d.pol[key]);
    setDistrictPol(state, tid, key, !on);
    const meta = DISTRICT_POL_NAMES[key] || key;
    if (hud) hud.toast(`🏘 街区 ${String.fromCharCode(65 + (tid % 10))}${Math.floor(tid / 10) + 1}「${meta}」已${!on ? '开启' : '关闭'}`, 1900);
    audio.playClick(); haptic();
    refreshDiag();
    openV6Panel('district');
  }
  else if (act === 'v6-dname-save') {
    const inp = document.getElementById('v6-dname');
    setDistrictName(state, getCurTile(), inp ? inp.value : '');
    if (hud) hud.toast('🏘 街区名称已保存', 1600);
    audio.playClick();
    openV6Panel('district');
  }
  else if (act === 'v6-signal') {
    const id = t.dataset.id;
    setSignal(state, id);
    if (hud) hud.toast(`🚦 红绿灯相位：${id === 'mainPriority' ? '主干道优先（干道 −7% 车流）' : id === 'greenWave' ? '绿波协调（全网 −5% 车流）' : '均衡相位'}`, 2400);
    audio.playClick(); haptic();
    refreshDiag();
    openV6Panel('traffic');
  }
  else if (act === 'v6-flip') {
    const cx = view ? Math.floor((view.controls.target.x + WORLD / 2) / CELL) : N >> 1;
    const cz = view ? Math.floor((view.controls.target.z + WORLD / 2) / CELL) : N >> 1;
    const n = flipOneWaysNear(state, cx, cz, 30);
    if (hud) hud.toast(n ? `🔄 已翻转镜头附近 ${n} 格单行道方向（车辆与流量立即重算）` : '镜头附近 30 格内没有单行道（先修 🛣 单行道再翻转）', 2800);
    audio.playClick(); haptic();
    if (view && view.syncRoads) { try { state.dirtyRoads = true; view.syncRoads(state); } catch (_) {} }
    refreshDiag();
    openV6Panel('traffic');
  }
  else if (act === 'v6-bond-buy') { const r = buyBond(state, 50000); if (hud) hud.toast(r.msg, 3000); if (r.ok) audio.playCash(); hud.update(state, tool); openV6Panel('finance'); }
  else if (act === 'v6-bond-repay') { const r = repayBond(state); if (hud) hud.toast(r.msg, 3000); if (r.ok) audio.playCash(); hud.update(state, tool); openV6Panel('finance'); }
  else if (act === 'v6-ins') { const r = setInsurance(state, t.dataset.on === '1'); if (hud) hud.toast(r.msg, 3200); audio.playClick(); openV6Panel('insurance'); }
  else if (act === 'v6-adv-jump') { const x = Number(t.dataset.x), z = Number(t.dataset.z); centerCameraAt((x + 0.5) * CELL - WORLD / 2, (z + 0.5) * CELL - WORLD / 2); if (hud) { hud.hideV5 && hud.hideV5(); hud.toast(`📍 已定位到 (${x}, ${z})`, 1800); } }
  else if (act === 'v6-adv-refresh') { ensureV6(state); state.v6.advisor = v6ComputeAdvisor(state); state.v6.advisorDay = state.day; openV6Panel('advisor'); }
  else if (act === 'v6-rating-now') {
    ensureV6(state);
    const r = v6Rating(state, state.stats || computeStats(state), state.budget);
    state.v6.rating = { grade: r.grade, score: r.score, day: state.day, parts: r.parts, pop: r.pop, happy: r.happy };
    if (hud) hud.toast(`🏅 当前城市评级：${r.grade} 级（${r.score} 分）`, 2600);
    audio.playSuccess();
    openV6Panel('rating');
  }
  else if (act === 'v6-rating-poster') {
    const ok = savePosterPng(state, `skylines-rating-day${state.day}.png`);
    if (hud) hud.toast(ok ? '🖼 已导出城市评级长图（PNG，720×980）' : '导出失败：浏览器不允许保存图片', 2600);
  }
  else if (act === 'v6-snap') { const i = Number(t.dataset.i); if (window.confirm(`回滚到自动快照 #${i + 1}？当前进度会丢失（可先保存到存档槽）。`)) restoreFromSnapshot(i); }
  else if (act === 'v6-tb-reset') { writePref('skylines-toolbar-order', '[]'); location.reload(); }
  else if (act === 'v6-uiscale') { const v = clamp(Number(t.dataset.v) || 1, 0.85, 1.15); writePref('skylines-uiscale', String(v)); applyUiScale(v); if (hud) hud.toast(`🔍 UI 缩放：${v === 0.9 ? '小 90%' : v === 1.1 ? '大 110%' : '中 100%'}`, 1600); openV6Panel('settings'); }
  else if (act === 'v6-haptic') { const on = !hapticOn(); writePref('skylines-haptic', on ? '1' : '0'); if (on) haptic(20); if (hud) hud.toast(on ? '📳 按钮触感反馈已开启' : '📳 按钮触感反馈已关闭', 1600); openV6Panel('settings'); }
});
const DISTRICT_POL_NAMES = { noHeavy: '禁重工业', lowRise: '限高', green: '绿化要求', biz: '鼓励商业' };
// v6.0：公交票价滑杆（input 实时生效并更新读数）
document.addEventListener('input', (e) => {
  const el = e.target;
  if (el && el.id === 'v6-fare') {
    const f = setFare(state, Number(el.value));
    const lb = document.getElementById('v6-fare-v'); if (lb) lb.textContent = `×${f.toFixed(2)}`;
  }
});
document.addEventListener('change', (e) => {
  const el = e.target;
  if (el && el.id === 'v6-fare') { if (hud) hud.toast(`🚌 票价调整为 ×${(state.v6.fare).toFixed(2)}：票款 ×${v6FareMul(state).toFixed(2)} · 客流 ×${v6RidershipMul(state).toFixed(2)}`, 2600); openV6Panel('transit'); }
});
document.addEventListener('focusin', (e) => {
  const t = e.target;
  if (t && t.dataset && t.dataset.keyId) { keyCapture = t.dataset.keyId; t.value = '按下新按键…'; }
});
document.addEventListener('focusout', (e) => {
  const t = e.target;
  if (t && t.dataset && t.dataset.keyId) { keyCapture = null; t.value = (keyBinds[t.dataset.keyId] || t.dataset.def); }
});

// 菜单按钮绑定
document.getElementById('btn-city')?.addEventListener('click', (e) => { openCityPanel(); e.currentTarget.blur(); });
document.getElementById('btn-csv')?.addEventListener('click', (e) => { exportCityCsv(); e.currentTarget.blur(); });
document.getElementById('btn-daily')?.addEventListener('click', (e) => { openDailyPanel(); e.currentTarget.blur(); });
document.getElementById('btn-custom')?.addEventListener('click', (e) => { openCustomPanel(); e.currentTarget.blur(); });
document.getElementById('btn-keybind')?.addEventListener('click', (e) => { openKeybindPanel(); e.currentTarget.blur(); });
document.getElementById('btn-cam')?.addEventListener('click', (e) => { hud && hud.hideMenu(); setCamMode((camMode + 1) % 4); e.currentTarget.blur(); });
document.getElementById('btn-radio')?.addEventListener('click', (e) => { radioOn = !radioOn; writePref('skylines-radio', radioOn ? '1' : '0'); refreshRadioBtn(); if (radioOn) radioSpeak('城市播报电台已开启'); if (hud) hud.toast(radioOn ? '📻 电台播报已开启（里程碑 / 灾害预警 / 收费站收入）' : '📻 电台播报已关闭', 2000); e.currentTarget.blur(); });
document.getElementById('btn-etc')?.addEventListener('click', (e) => { hud && hud.hideMenu(); const err = buyEtc(state); if (hud) hud.toast(err || '🎫 ETC 车道已开通（边贸 +8%，收费站排队大幅缓解）', 2800); hud.update(state, tool); e.currentTarget.blur(); });
// v6.0 菜单按钮
for (const [id, kind] of [['btn-maps', 'maps'], ['btn-v6-district', 'district'], ['btn-v6-ordinance', 'ordinance'], ['btn-v6-traffic', 'traffic'], ['btn-v6-transit', 'transit'], ['btn-v6-finance', 'finance'], ['btn-v6-supply', 'supply'], ['btn-v6-insurance', 'insurance'], ['btn-v6-advisor', 'advisor'], ['btn-v6-rating', 'rating'], ['btn-v6-snaps', 'snaps'], ['btn-v6-toolbar', 'settings'], ['btn-v6-stats', 'stats']]) {
  document.getElementById(id)?.addEventListener('click', (e) => { openV6Panel(kind); e.currentTarget.blur(); });
}
document.getElementById('btn-v6-cover')?.addEventListener('click', (e) => {
  const i = COVER_MODES.findIndex((m) => coverKeyOf(m) === coverKeyOf(coverMode));
  const nextMode = COVER_MODES[(i + 1) % COVER_MODES.length];
  applyCoverage(nextMode);
  if (hud) { hud.hideMenu(); hud.toast(nextMode === null ? '⭕ 服务覆盖圈已关闭' : `⭕ 服务覆盖圈：${COVER_LABEL[coverKeyOf(nextMode)].replace('⭕ 覆盖圈：', '')}（半透明圆盘 = 设施实际覆盖半径）`, 2400); }
  audio.playClick(); haptic();
  e.currentTarget.blur();
});

// v5.0 每帧钩子：电影镜头 / 小地图 / 火灾与事故派车 / 除雪车 / 事故派清障 / 每日挑战结算
let v5DispAcc = 0;
function updateV5Frame(dt, now) {
  if (camMode) updateV5Camera(dt);
  // 火灾：消防车沿 A* 路网赶赴现场
  if (state.fireDispatch && view && view.dispatchServiceAt) {
    try { view.dispatchServiceAt(state, 1, state.fireDispatch.x, state.fireDispatch.z, 'fire'); } catch (_) {}
    state.fireDispatch = null;
  }
  // 事故：清障车（警务服务车辆）赶往事故点；暴雪天环卫车沿主干道除雪作业
  v5DispAcc += dt;
  if (v5DispAcc > 3.5) {
    v5DispAcc = 0;
    try {
      if (view && view.dispatchServiceAt) {
        if (state.accidents && state.accidents.length) { const a = state.accidents[0]; view.dispatchServiceAt(state, 4, a.x, a.z, 'police'); }
        const wkind = state.weatherKind || 'clear';
        if ((wkind === 'snow' || wkind === 'blizzard') && state.plants && state.plants.some((p) => p.spec === 'garbage1' || p.spec === 'garbage2')) {
          const rc = state._roadList || [];
          if (rc.length) {
            const idxR = rc[Math.floor(Math.random() * rc.length)];
            view.dispatchServiceAt(state, 3, idxR % N, (idxR / N) | 0, 'garbage');
          }
        }
      }
    } catch (_) {}
  }
  // 每日挑战结算
  if (state.challenge && state.challenge.daily && !state.challenge.done && !state.challenge.failed) {
    const dch = dailyChallenge(state.challenge.date || todayKey());
    if ((state.pop || 0) >= dch.goal.pop) {
      const c = state.challenge;
      c.done = true; c.stars = Math.max(1, 3 - Math.floor((state.day - c.startDay) / (dch.days * 0.35)));
      state.money += dch.reward;
      const code = makeShareCode({ date: dch.date, pop: state.pop, day: state.day, happy: state.happiness, stars: c.stars });
      const prev = loadDailyRecord(dch.date);
      if (!prev || (state.day < prev.day)) saveDailyRecord({ date: dch.date, pop: Math.round(state.pop), day: state.day, happy: state.happiness, stars: c.stars, code });
      if (hud) hud.toast(`🎉 每日挑战完成！${'⭐'.repeat(c.stars)} 奖励 ¥${dch.reward.toLocaleString('zh-CN')}，分享码 ${code}`, 5200);
      audio.playSuccess(); radioSpeak(`每日挑战完成，人口${Math.round(state.pop)}人，分享码已生成`);
    } else if (state.day - state.challenge.startDay >= dch.days) {
      state.challenge.failed = true;
      if (hud) hud.toast('⌛ 每日挑战超时未完成——可在菜单「📅 每日挑战」重新开始', 4200);
    }
  }
  // 小地图 4Hz
  mmAcc += dt;
  if (mmAcc >= 0.25) { mmAcc = 0; try { drawMiniMap(now); } catch (_) {} }
  // 状态自动刷新（城市数据面板开着时每 0.5 秒刷新内容）
  if (hud && hud.isV5Open && hud.isV5Open()) {
    v5PanelAcc += dt;
    if (v5PanelAcc > 0.6) {
      v5PanelAcc = 0;
      // v6.0：覆盖圈随设施增删自动同步
      if (coverMode && view && view.setCoverage) { try { view.setCoverage(state, coverMode); } catch (_) {} }
      const title = document.getElementById('v5-title');
      const tt = title ? title.textContent : '';
      if (tt.includes('城市数据')) hud.showV5(tt, cityDataHtml(state));
      else if (tt.includes('自定义')) { const act = document.activeElement; if (!act || !/INPUT|TEXTAREA/.test(act.tagName)) hud.showV5(tt, customHtml(state)); }
      else if (tt.includes('市长顾问')) { const act = document.activeElement; if (!act || !/INPUT|TEXTAREA/.test(act.tagName)) hud.showV5(tt, advisorHtml(state)); }
      else if (tt.includes('公交地铁经营')) { const act = document.activeElement; if (!act || !/INPUT|TEXTAREA/.test(act.tagName)) hud.showV5(tt, transitHtml(state)); }
    }
  } else if (coverMode && view && view.setCoverage && (v5PanelAcc += dt) > 1.2) { v5PanelAcc = 0; try { view.setCoverage(state, coverMode); } catch (_) {} }
  // v6.0：市长顾问每 7 天评估 → 推送第一条最值得做的事
  {
    ensureV6(state);
    const v6s = state.v6;
    if (v6s.advisorDay !== lastAdvisorDay) {
      lastAdvisorDay = v6s.advisorDay;
      const tp = v6s.advisor && v6s.advisor[0];
      if (tp && v6s.advisorDay >= 0 && tp.w > 60 && hud) hud.toast(`🧠 市长顾问：${tp.text}`, 5200);
    }
  }
}
let v5PanelAcc = 0;
// v5.0 自检入口
function v5Info() {
  const w = state.wx || weatherForDay(state.day, state.season || 0);
  return {
    weather: w, weatherKind: state.weatherKind, weatherLabel: state.weatherLabel, weatherSlow: state.weatherSlow,
    weatherPower: state.weatherPower, fog: state.fogLevel, windMul: state.windMul,
    water: state.envWater || null, waterLvl: state.waterLvl, drought: state.drought, sewOver: state.sewOver,
    society: state.society || null, eduRatio: state.eduRatio, raw: state.raw || null, tourism: state.tourism || null,
    commute: state.commute || null, rail: state.rail || null, accidents: (state.accidents || []).length,
    fires: (state.fires || []).length, recovery: recoveryInfo(state), etc: etcOn(state), tollF: state._tollF || 1,
    custom: state.custom || null, ngPlus: !!state.ngPlus, pathCells: (() => { let n = 0; const R = state.roads; for (let i = 0; i < R.length; i++) if (R[i] === PATH_TYPE) n++; return n; })(),
    view: view && view.v5stats ? view.v5stats() : null,
  };
}

// 调试入口：控制台可用 __skylines.state 查看/修改游戏状态
window.__skylines = {
  get state() { return state; }, get view() { return view; }, get hud() { return hud; }, audio, advanceDays: (n) => advanceDays(state, n),
  buildRoad: (x, z, t = 1) => buildRoad(state, x, z, t),
  zoneAt: (x, z, t, d = 0) => zoneAt(state, x, z, zoneCode(t, d)),
  placePlant: (x, z, spec) => placePlant(state, x, z, spec),
  bulldozeAt: (x, z) => bulldozeAt(state, x, z),
  undo, savePhoto, setPhotoMode, applyPerf: (q) => view && view.applyPerf(q),
  setDataView: (m) => { hideDvTip(); view.setDataView(m); hud.setDataViewActive(m); }, renderReport: () => { hud.renderReport(state); hud.showReport(); },
  homeCamera, centerCameraAt,
  setTool: (t) => setTool(t), applyToolAt: (x, z) => applyToolAt(x, z), refreshSubbar: () => refreshSubbar(),
  syncBusRoutes: () => { if (view) view.syncBusRoutes(state); },
  quests: () => questState(state), events: () => activeEvents(state), slots: () => listSlots(),
  saveSlot: (n) => saveSlot(n, state), loadSlot: (n) => { const ok = loadSlot(n, state); if (ok) resyncAll(); return ok; },
  get serviceStats() { return view ? view.serviceStats : null; },
  get routeBusCount() { return view ? view.routeBusCount : 0; },
  agentStats: () => view ? view.agentStats() : null, // v3.0：人车出行自检
  // v3.1：对外高速 / 外部城市连接自检
  externalInfo: () => {
    const ext = checkExternal(state);
    const cs = view && view.extStats ? view.extStats() : { extCars: 0, extVisitors: 0, extThrough: 0 };
    const stg = extStage(state);
    const fs = freightSummary(state);
    return {
      connected: !!(ext && ext.connected), connStubs: ext ? ext.connStubs : 0, rewarded: !!(ext && ext.rewarded), reward: ext ? ext.reward : 0, connDay: ext ? ext.connDay : null,
      stage: stg, stageName: EXT_STAGE_NAMES[stg] || '', toll: !!(state.policies && state.policies.extToll),
      stubs: ((ext && ext.stubs) || []).map((st) => ({ id: st.id, name: st.name, entry: st.entry, end: st.end, len: st.cells.length, connected: !!st.connected })),
      extCars: cs.extCars, extVisitors: cs.extVisitors, extThrough: cs.extThrough, extFreight: cs.extFreight || 0, extTourists: cs.extTourists || 0, cargoTrucks: cs.cargoLocal || 0,
      cargoDelivered: state.cargoDelivered || 0, peakVisitors: state.extVisitorsPeak || 0, cargoShort: fs.shortN, cargoOver: fs.overN, oldN: fs.oldN,
    };
  },
  get ready() { return !!view && !!window.__skylinesFrame; },
  // v2.3 测试 / 调试入口
  unlockTile: (tid) => { const e = unlockTile(state, tid); return e || null; },
  tileOfCell, tileCost: () => tileCost(unlockedTiles(state)), unlockedTiles: () => unlockedTiles(state),
  applyTerrainAt: (x, z, opKey) => { if (opKey) { opt.terrain = opKey; } setTool('terrain'); applyTerrainAt(x, z); return { terra: terraGetCell(x, z), dirty: !!state.dirtyTerrain }; },
  flushTerrain: () => { if (view) { view.refreshTerrain(); if (terrainBox) view.refreshTerrain(terrainBox[0] - 1, terrainBox[1] - 1, terrainBox[2] + 1, terrainBox[3] + 1); terrainBox = null; state.dirtyTerrain = false; view.syncTrees(state); view.syncUnlock(state, tool === 'expand'); view.syncFerries(state); } },
  takeLoan: (amt) => takeLoan(state, amt), repayLoan: () => repayLoan(state),
  togglePolicy: (k) => { state.policies[k] = !state.policies[k]; return state.policies[k]; },
  policy: (s) => { if (s) hud.showPolicy(); return hud.isPolicyOpen(); },
  syncFerries: () => { if (view) view.syncFerries(state); },
  // v2.4 调试 / 自检入口
  relief: () => claimRelief(state),
  achievements: () => achState(state),
  ach: () => { hud.showAch(); return hud.isAchOpen(); },
  metroRoutes: () => state.metroRoutes || [],
  gotoWorstJam,
  oneWay: (on) => { oneWayHi = typeof on === 'boolean' ? on : !oneWayHi; if (view) view.setOneWayHighlight(oneWayHi); return oneWayHi; },
  shareCode: () => encodeShare(state),
  importShare: async (code) => { try { const d = await decodeShare(code); pushUndo(); applyData(state, d); resyncAll(); hud.update(state, tool); return true; } catch (e) { return false; } },
  photoFilter: (n) => { applyPhotoFilter(n); return photoFilter; },
  makePoster,
  worstJam: () => worstJamCell(state),
  syncMetro: () => { if (view) view.syncMetro(state); return (state.metroRoutes || []).length; },
  amb: () => currentAmbience(),
  zone4At: (x, z, d = 1) => zoneAt(state, x, z, zoneCode(ZONE_O, d)),
  zone3At: (x, z, d = 1, sp = 0) => zoneAt(state, x, z, zoneCode(ZONE_I, d), sp),
  flood: (lv = 1) => { state.floodLvl = lv; return state.floodLvl; },
  skipToMonthEnd: () => { const rem = state.day % 30; advanceDays(state, rem === 0 ? 30 : 30 - rem); hud.update(state, tool); },
  perf: () => ({ qualityPref, effPerf: view ? view.effPerf : null, fpsCap, fps: lastFps, hw: view ? view.hw.gpu : '', hwLevel: view ? view.hw.level : '', autoIdx: view ? view.hw.autoIdx : 0, info: view ? view.renderInfo : null }),
  // v4.0：新界面功能自检（高速指引 / 气泡 / 性能面板 / 延时摄影 / 语言）
  get v4() { return { guide: guideInfo, bubbles: bubbles.length, perfOpen, timelapse: tlOn, lang: langCur }; },
  // v5.0：深度扩展自检与操作入口
  get v5() { return { ...v5Info(), camMode, camName: CAM_NAMES[camMode], radio: radioOn, keyBinds: { ...keyBinds } }; },
  v5act: (name, a, b) => {
    if (name === 'panel') { if (a === 'city') openCityPanel(); else if (a === 'daily') openDailyPanel(); else if (a === 'custom') openCustomPanel(); else if (a === 'keys') openKeybindPanel(); return hud && hud.isV5Open ? hud.isV5Open() : false; }
    if (name === 'cam') return setCamMode(a === undefined ? (camMode + 1) % 4 : a);
    if (name === 'radio') { radioOn = typeof a === 'boolean' ? a : !radioOn; writePref('skylines-radio', radioOn ? '1' : '0'); refreshRadioBtn(); return radioOn; }
    if (name === 'csv') { exportCityCsv(); return toCsv(state).length; }
    if (name === 'daily') { startDailyRun(); return state.challenge; }
    if (name === 'custom') { startCustomGame(a || CUSTOM_DEFAULT, !!b); return { money: state.money, difficulty: state.difficulty, custom: state.custom, ngPlus: !!state.ngPlus, ach: (state.ach || []).length }; }
    if (name === 'keybind') { if (a === 'reset') { keyBinds = {}; saveKeyBinds(); } else if (a && b) { const conflict = KEY_ACTIONS.find(([id, , def]) => id !== a && (keyBinds[id] || def) === b); if (conflict) return { ok: false, conflict: conflict[1] }; keyBinds[a] = b; saveKeyBinds(); } return { ok: true, keys: { ...keyBinds } }; }
    if (name === 'share') { renderShareCard(); return true; }
    if (name === 'etc') { return buyEtc(state) || 'ok'; }
    if (name === 'minimap') { drawMiniMap(performance.now()); return { issues: mmIssues.length }; }
    if (name === 'dispatch') { if (view && view.dispatchServiceAt) return view.dispatchServiceAt(state, a || 1, b ? b[0] : (view.controls.target.x + WORLD / 2) / CELL, b ? b[1] : (view.controls.target.z + WORLD / 2) / CELL, 'fire'); return false; }
    return null;
  },
  v5Info,
  // v6.0：地图 / 街区 / 法令 / 交通 / 经营 / 财政 / 保险 / 顾问 / 评级 自检与操作入口
  get v6() {
    ensureV6(state);
    return {
      map: getActiveMapId(), maps: MAP_LIST.map((m) => ({ id: m.id, name: m.name })), cover: coverKeyOf(coverMode), uiScale: uiScalePref(), haptic: hapticOn(),
      signals: state.v6.signal, districts: state.v6.districts, ordinances: { ...state.v6.ordinances }, flipped: (state.v6.flipped || []).length, fare: state.v6.fare,
      bonds: state.v6.bonds, debt: bondDebt(state), credit: state.v6.credit, creditLabel: creditLabel(state.v6.credit), bondLimit: bondLimit(state),
      insurance: state.v6.insurance, prem: insurancePremium(state), orders: state.v6.orders, advisor: state.v6.advisor, rating: state.v6.rating, history: state.v6.history,
      stats: state.v6.stats, aftershock: state.v6.aftershock,
      view: { coverage: view && view.coverageInfo ? view.coverageInfo() : null, lod: view && view.lodStats ? view.lodStats() : null, construction: view && view.constructionInfo ? view.constructionInfo() : null, sky: view && view.skyStats ? view.skyStats() : null },
    };
  },
  v6act: (name, a, b, c) => {
    ensureV6(state);
    if (name === 'panel') { openV6Panel(a); return hud && hud.isV5Open ? hud.isV5Open() : false; }
    if (name === 'map') { if (a === 'get') return getActiveMapId(); return startMapGame(a); }
    if (name === 'ord') return toggleOrdinance(state, a);
    if (name === 'district') { if (a === 'name') return setDistrictName(state, b !== undefined ? b : getCurTile(), c || ''); setCurTile(a); const tid = getCurTile(); setDistrictPol(state, tid, b, true); return { tile: tid, pol: state.v6.districts[tid] }; }
    if (name === 'dpol') { setDistrictPol(state, a, b, true); return state.v6.districts[a]; }
    if (name === 'signal') { setSignal(state, a); return state.v6.signal; }
    if (name === 'flip') { const cx = a !== undefined ? a : Math.floor((view.controls.target.x + WORLD / 2) / CELL), cz = b !== undefined ? b : Math.floor((view.controls.target.z + WORLD / 2) / CELL); return flipOneWaysNear(state, cx, cz, 30); }
    if (name === 'fare') return setFare(state, a);
    if (name === 'ins') return setInsurance(state, a === undefined ? !state.v6.insurance : !!a);
    if (name === 'bond') return buyBond(state, a || 50000);
    if (name === 'repay') return repayBond(state);
    if (name === 'adv') { state.v6.advisor = v6ComputeAdvisor(state); state.v6.advisorDay = state.day; return state.v6.advisor; }
    if (name === 'rating') { const r = v6Rating(state, state.stats || computeStats(state), state.budget); state.v6.rating = { grade: r.grade, score: r.score, day: state.day, parts: r.parts, pop: r.pop, happy: r.happy }; return r; }
    if (name === 'poster') return { url: makeRatingPoster(state).length, ok: savePosterPng(state) };
    if (name === 'cover') { const m = a === 'off' || a === null ? null : a === 'all' ? 'all' : Array.isArray(a) ? a : COVER_MODES[(Math.max(0, COVER_MODES.findIndex((x) => coverKeyOf(x) === coverKeyOf(coverMode))) + 1) % COVER_MODES.length]; applyCoverage(m); return coverKeyOf(coverMode); }
    if (name === 'snap') return restoreFromSnapshot(a | 0);
    if (name === 'uiscale') { writePref('skylines-uiscale', String(a)); return applyUiScale(a); }
    if (name === 'haptic') { writePref('skylines-haptic', a ? '1' : '0'); return hapticOn(); }
    if (name === 'storedOrder') { writePref('skylines-toolbar-order', JSON.stringify(a || [])); applyToolbarOrder(); return readPref('skylines-toolbar-order', '[]'); }
    if (name === 'collision') { return { advisory: state.v6.advisor, rating: state.v6.rating, fareMul: v6FareMul(state), rideMul: v6RidershipMul(state) }; }
    return null;
  },
  toggleDiag: () => { if (btnDiagEl) btnDiagEl.click(); return perfOpen; },
  setLang: (l) => { applyLang(l); return langCur; },
  timelapse: (on) => { if (on === false) stopTimelapse(true, false); else if (!tlOn) startTimelapse(); return tlOn; },
  ui: { pref: () => uiPref(), mode: () => (isMobileUI() ? 'mobile' : 'pc'), set: (v) => { setUiPref(v); syncUiRuntime(); return uiPref(); }, sync: () => syncUiRuntime() },
  powerSave: (on) => { applyPowerSave(typeof on === 'boolean' ? on : !powerSave, false); return powerSave; },
  infoAt: (x, z) => buildInfoAt(x, z),
  infoTap: (cx, cy) => handleInfoTap(cx, cy),
  get infoOpen() { return !!infoSel; },
  // v2.8 调试 / 自检入口
  themes: () => Object.keys(THEME_NAMES),
  theme: (name) => { if (name) { applyTheme(name); return themePref; } return themePref; },
  challenges: () => ({ list: CHALLENGES.map((c) => ({ id: c.id, name: c.name, days: c.days, goal: c.goal })), records: loadChallengeRecords(), current: state.challenge }),
  startChallenge, exitChallenge, evalChallenge: () => evalChallengeNow(),
  showChallenge: () => { hud.showChallenge(); return hud.isChallengeOpen(); },
  showKeys: () => { hud.showKeys(); return hud.isKeysOpen(); },
  showMsg: () => { hud.showMsg(); return hud.isMsgOpen(); },
  msgLog: () => hud.msgLog ? hud.msgLog() : [],
  budget: (k, v) => { if (!state.budgetAdj) state.budgetAdj = { health: 100, edu: 100, fire: 100, police: 100, park: 100 }; if (v !== undefined) state.budgetAdj[k] = clamp(Number(v), 50, 150); return { ...state.budgetAdj }; },
  busEco: () => computeBusEconomy(state),
  dvReadout: (x, z) => { const r = view && view.dvReadout ? view.dvReadout(x, z, state) : null; return r && cvdPref && r.color ? { ...r, color: cvdHex(r.color) } : r; },
  // v2.9 调试 / 自检入口
  appVersion: () => (typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : ''),
  difficulty: (v) => { if (v) { diffPref = DIFFICULTY[v] ? v : 'normal'; writePref('skylines-difficulty', diffPref); refreshDiffSeg(); } return { pref: diffPref, current: state.difficulty || 'normal', preset: DIFFICULTY[state.difficulty || 'normal'] }; },
  newGame: (d) => { if (d) diffPref = DIFFICULTY[d] ? d : 'normal'; terraReset(); state = createState(diffPref); ensureExternal(state); resyncAll(); hud.update(state, tool); return { money: state.money, difficulty: state.difficulty, ext: (state.external.stubs || []).map((st) => ({ id: st.id, entry: st.entry, end: st.end, len: st.cells.length })) }; },
  cvd: (on) => { if (typeof on === 'boolean') { cvdPref = on; writePref('skylines-cvd', cvdPref ? '1' : '0'); applyA11y(); hideDvTip(); } return cvdPref; },
  reducedMotion: (v) => { if (v) { rmPref = v; writePref('skylines-rmotion', rmPref); applyA11y(); } return { pref: rmPref, active: motionReduced() }; },
  snaps: () => listSnaps(),
  saveNow: () => saveLocal(state),
  loadNow: () => loadLocal(state),
  showRoutes: () => { hud.showRoutes(); return hud.isRoutesOpen(); },
  routesAct: (act, i) => { handleBusRoutePick(act + ':' + i); hud.renderRoutes(state); hud.update(state, tool); return computeBusEconomy(state); },
  showArchive: () => { hud.showArchive(); return hud.isArchiveOpen(); },
  policies: () => ({ ...state.policies }),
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
const opt = { road: 1, power: 'power1', water: 'water1', service: 'garbage1', landmark: 'lm_ferris', terrain: 'up1', expand: 'tile', zone3Ind: 0 };
let terrainBox = null;        // v2.3：地形改造后需要局部刷新的格范围 [x0,z0,x1,z1]
let lastFerrySig = '';        // 渡轮航线签名（变化才重建码头间航线）
let lastMetroSig = '';        // 地铁线路签名（v2.4）
let oneWayHi = false;         // 单行道箭头高亮开关（v2.4）
let lastTerrainRefresh = 0;
const dens = { 1: 0, 2: 0, 3: 0, 4: 0 }; // 住宅/商业/工业/办公各自选中的密度

let painting = false;
let lastPaintKey = '';
let lastPaintCell = null;
let boxStart = null, boxCur = null; // Shift+拖动 框选
const BOX_TOOLS = new Set(['zone1', 'zone2', 'zone3', 'zone4', 'bulldoze']);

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
  zone4: 0x2fb6a8,
  bulldoze: 0xf44336,
  power: 0xffd23f,
  water: 0x35c4f0,
  service: 0x7ddc7a,
  landmark: 0xe8b34a,
  busroute: 0x2e86ff,
  terrain: 0x9c7b55,
  expand: 0xffd23f,
};
const isPlantTool = (t) => t === 'power' || t === 'water' || t === 'service' || t === 'landmark';
const TERRAIN_OPS = {
  up1: { name: '抬高一点', icon: '⬆️', sub: '单击 +0.5m', d: 1, mode: 0, desc: '把这一格地面抬高 0.5m（每格 ¥110）' },
  up3: { name: '隆起一片', icon: '⛰️', sub: '3×3 +0.5m · ¥990', d: 1, mode: 1, desc: '把周围 3×3 格一起抬高 0.5m，慢慢堆出小山丘' },
  down1: { name: '降低一点', icon: '⬇️', sub: '单击 −0.5m', d: -1, mode: 0, desc: '把这一格地面降低 0.5m（每格 ¥110）' },
  down3: { name: '下挖一片', icon: '🕳️', sub: '3×3 −0.5m · ¥990', d: -1, mode: 1, desc: '把周围 3×3 格一起降低 0.5m' },
  water3: { name: '挖湖', icon: '💧', sub: '3×3 挖到水面以下', mode: 2, desc: '把 3×3 格挖到水面以下形成湖泊（挖低的地方自动变成水）' },
  flat3: { name: '整平', icon: '▬', sub: '3×3 恢复到原始地表', mode: 3, desc: '把 3×3 格恢复到原始地形高度' },
};
function applyTerrainAt(x, z) {
  if (!inBounds(x, z)) return;
  const op = TERRAIN_OPS[opt.terrain] || TERRAIN_OPS.up1;
  const cells = [];
  if (op.mode === 0) cells.push([x, z]);
  else for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) if (Math.abs(dx) + Math.abs(dz) <= 2) cells.push([x + dx, z + dz]);
  let changed = 0, cost = 0, locked = 0;
  let bx0 = 1e9, bz0 = 1e9, bx1 = -1e9, bz1 = -1e9;
  for (const [cx, cz] of cells) {
    if (!inBounds(cx, cz)) continue;
    if (!isUnlocked(state, cx, cz)) { locked++; continue; }
    const i = cz * N + cx;
    if (state.roads[i] || state.zones[i] || (state.bGrid && state.bGrid[i] >= 0) || (state.uGrid && state.uGrid[i] >= 0)) continue;
    const cur = terraGetCell(cx, cz);
    let nv = cur;
    if (op.mode === 0 || op.mode === 1) nv = cur + op.d;
    else if (op.mode === 2) {
      // 目标：地表挖到约 -2.2m（低于水面 -1.4m），四舍五入到 0.5m 步长
      const base = terrainY((cx + 0.5) * CELL - WORLD / 2, (cz + 0.5) * CELL - WORLD / 2);
      const want = 128 + Math.round((-2.2 - base) / TERRA_STEP);
      nv = Math.min(cur, want);
    } else if (op.mode === 3) nv = 128;
    if (nv < 0) nv = 0; else if (nv > 255) nv = 255;
    if (nv !== cur) {
      terraSetCell(cx, cz, nv);
      changed++; cost += 80 + Math.abs(nv - cur) * 60;
      if (cx < bx0) bx0 = cx; if (cx > bx1) bx1 = cx;
      if (cz < bz0) bz0 = cz; if (cz > bz1) bz1 = cz;
    }
  }
  if (!changed) {
    if (locked) hud.toast('这里是未解锁区域：先用「🗺 扩地」工具解锁这块地');
    else hud.toast('这里无法改造地形（道路 / 建筑 / 设施 / 规划中的格子不能动）');
    return;
  }
  state.money -= cost;
  state.terraCount = (state.terraCount || 0) + changed;
  state.dirtyTerrain = true;
  if (!terrainBox) terrainBox = [bx0, bz0, bx1, bz1];
  else { terrainBox[0] = Math.min(terrainBox[0], bx0); terrainBox[1] = Math.min(terrainBox[1], bz0); terrainBox[2] = Math.max(terrainBox[2], bx1); terrainBox[3] = Math.max(terrainBox[3], bz1); }
  try { state.stats = computeStats(state); } catch (_) {}
  const now = performance.now();
  if (now - lastBuildSound > 130) { lastBuildSound = now; audio.playBuild(); }
}

const SERVICE_ICON = { garbage: '🗑️', sewage: '♻️', fire: '🚒', health: '🏥', edu: '🏫', police: '🚓', park: '🌳', bus: '🚌', ferry: '⛴️', metro: '🚇', landmark: '🗼' };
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
    if (state.busExtra) {
      const ne = {};
      let k = 0;
      for (let i = 0; i < state.busRoutes.length + 1; i++) { if (i === ri) continue; if (state.busExtra[i]) ne[k] = state.busExtra[i]; k++; }
      state.busExtra = ne;
    }
    view.syncBusRoutes(state);
    hud.toast(`已删除公交线路 ${ri + 1}`);
    refreshSubbar();
    return;
  }
  // v2.8：给某条公交线加开一档班次（+35% 运力，运营费 +¥220/月，最多 3 档）
  if (typeof key === 'string' && key.startsWith('add:')) {
    const ri = Number(key.slice(4));
    if (!(state.busRoutes || [])[ri]) return;
    if (!state.busExtra) state.busExtra = {};
    const cur = state.busExtra[ri] | 0;
    if (cur >= 3) { hud.toast(`线路 ${ri + 1} 已是最大班次（3 档），拥挤需另开线路或加站`); return; }
    pushUndo();
    state.busExtra[ri] = cur + 1;
    try { state.busStats = computeBusEconomy(state).lines; } catch (_) {}
    hud.toast(`🚌 线路 ${ri + 1} 已加开 1 档班次（运力 +35%，运营费 +¥220/月）`, 2400);
    audio.playBuild();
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
  } else if (tool === 'zone1' || tool === 'zone2' || tool === 'zone3' || tool === 'zone4') {
    const t = Number(tool.slice(4));
    for (let dd = 0; dd < 3; dd++) {
      items.push({ key: dd, icon: dd === 0 ? '▫️' : dd === 1 ? '◽' : '⬜', label: DENS_INFO[dd].name, sub: `最高 ${DENS_INFO[dd].maxLevel} 级`, active: dens[t] === dd, title: `${DENS_INFO[dd].name}：${dd === 0 ? '占地小、长得快，人口/岗位容量低' : dd === 1 ? '中等密度，容量与生长速度均衡' : '高密度，容量最大但长出最慢'}（最高 ${DENS_INFO[dd].maxLevel} 级）` });
    }
    // v2.4：工业区细分产业（农业 / 林业 / 矿业 / 石油）
    if (t === 3) {
      for (const sp of IND_SPECS) {
        items.push({ key: 'ind:' + sp.id, icon: sp.icon, label: sp.name, sub: `税×${sp.tax} · 污染×${sp.poll}`, active: (opt.zone3Ind || 0) === sp.id, title: `${sp.name}：${sp.desc}` });
      }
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
      const capTxt = def.kind === 'power' ? `${def.cap}MW` : def.kind === 'water' || def.kind === 'sewage' ? `${def.cap}m³` : def.kind === 'garbage' ? `${def.cap}吨` : def.kind === 'landmark' ? `旅游+${def.tourism} · 满意度+${def.satisfy}` : def.kind === 'metro' ? '两站自动成线' : `覆盖${def.radius}格`;
      const lock = (def.minPop || 0) > (state.maxPop || 0) ? ` · 人口${def.minPop}解锁` : '';
      items.push({
        key: sp, icon: SERVICE_ICON[def.kind] || def.icon,
        label: def.name + (built ? ' ✅' : lock ? ' 🔒' : ''),
        sub: built ? '已建成（每城限一座）' : `${fmtMoney(def.cost)} · ${capTxt}${lock}`,
        active: opt[tool] === sp,
        title: `${def.name} · 造价 ¥${def.cost} · 维护 ¥${def.upkeep}/月 · ${capTxt}${def.needRiver ? ' · 需建在河边' : ''}${def.minPop ? ` · 人口达到 ${def.minPop} 解锁` : ''}${def.desc ? ` · ${def.desc}` : ''}${def.unique ? ' · 每座城市限建一座' : ''}`,
      });
    }
  } else if (tool === 'terrain') {
    for (const k of Object.keys(TERRAIN_OPS)) {
      const o = TERRAIN_OPS[k];
      items.push({ key: k, icon: o.icon, label: o.name, sub: o.sub, active: opt.terrain === k, title: o.desc });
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
    let busEco = null;
    try { busEco = routes.length ? computeBusEconomy(state) : null; } catch (_) {}
    routes.forEach((r, i) => {
      const ln = busEco ? busEco.lines[i] : null;
      if (ln && ln.stops >= 2) {
        const crowdPct = Math.round(ln.crowd * 100);
        const stTxt = ln.crowded ? `⚠️拥挤 ${crowdPct}%` : `满载 ${crowdPct}%`;
        items.push({
          key: 'del:' + i, icon: '🚏', label: `线路 ${i + 1} · ${r.stops.length} 站`, sub: `${stTxt} · 客 ${ln.riders} · ¥${ln.inc}/月${ln.extra ? ` · 加开${ln.extra}档` : ''}`, active: false,
          title: `已开通的公交线路 ${i + 1}：${r.stops.length} 个站点 · 月客流 ${ln.riders}/${ln.cap} 人次（${stTxt}）· 月票款 ¥${ln.inc}。点一下删除这条线路（删除前会保存撤销点）`,
        });
        if (ln.crowded || ln.crowd > 0.8) {
          items.push({
            key: 'add:' + i, icon: '➕', label: `线路 ${i + 1} 加开班次${ln.extra ? `（已 ${ln.extra}/3 档）` : ''}`, sub: '运力 +35% · +¥220/月', active: false,
            title: `给线路 ${i + 1} 加开 1 档班次：运力 +35%（满载率降到约 ${Math.round(ln.riders / (ln.cap * 1.35) * 100)}%），运营费 +¥220/月，最多 3 档`,
          });
        }
      } else {
        items.push({ key: 'del:' + i, icon: '🚏', label: `线路 ${i + 1} · ${r.stops.length} 站`, sub: '点击删除', active: false, title: `已开通的公交线路 ${i + 1}：${r.stops.length} 个站点，点一下删除这条线路` });
      }
    });
  }
  return items;
}

const SUBBAR_TITLE = { road: '🛣️ 道路类型', zone1: '🏠 住宅密度', zone2: '🏬 商业密度', zone3: '🏭 工业密度与产业', zone4: '🏢 办公密度', power: '⚡ 电厂类型', water: '💧 水务 / 污水设施', service: '🏥 市政设施', landmark: '🗼 地标（每城限一座）', busroute: '🚌 公交线路', terrain: '⛰️ 地形改造' };
function refreshSubbar() {
  hud.renderSubbar(subItems(), (key) => {
    if (tool === 'busroute') { handleBusRoutePick(key); hud.update(state, tool); return; }
    if ((tool === 'zone1' || tool === 'zone2' || tool === 'zone3' || tool === 'zone4') && typeof key === 'number') {
      dens[Number(tool.slice(4))] = key;
    } else if (tool === 'zone3' && typeof key === 'string' && key.startsWith('ind:')) {
      opt.zone3Ind = Number(key.slice(4)) || 0;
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
  infoDown = null;
  lastPaintKey = '';
  boxStart = null; boxCur = null;
  if (view) {
    // v2.3：扩地工具下显示未解锁地块高亮 + 界桩；其他工具收起高亮
    view.syncUnlock(state, t === 'expand');
    view.setHover(null, null);
  }
  if (t === 'terrain') hud.toast('⛰️ 地形改造：选好抬高 / 降低 / 挖湖 / 整平后，在地面点击或拖动', 3000);
  else if (t === 'expand') hud.toast(`🗺️ 扩地：点击黄色地块解锁（下一块 ${fmtMoney(tileCost(unlockedTiles(state)))}）`, 3000);
  if (view) {
    // 视角工具下允许左键拖动旋转镜头；选中建造工具时左键留给建造
    view.controls.mouseButtons.LEFT = t === 'none' ? MOUSE_ROTATE : null;
    // 触屏（v1.8）：视角工具下单指拖动平移（旋转/缩放用双指），建造工具下单指拖动留给建造
    view.controls.touches.ONE = (t === 'none' && touchPanUI()) ? TOUCH_PAN : null;
  }
  // v2.7：选中分区工具时自动切到「可生长」图层（已规划未建楼的格子按卡点染色），离开分区工具时自动收起
  if (view) {
    const isZoneTool = t === 'zone1' || t === 'zone2' || t === 'zone3' || t === 'zone4';
    const curDv = view.dataView || 'none';
    if (isZoneTool && curDv !== 'grow') { view.setDataView('grow'); hud.setDataViewActive('grow'); }
    else if (!isZoneTool && curDv === 'grow') { view.setDataView('none'); hud.setDataViewActive('none'); }
  }
  // v2.7：切工具时收起建筑详情卡
  if (hud && t !== 'none') { hud.hideBuildingInfo(); infoSel = null; }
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
  if (tool === 'terrain') { applyTerrainAt(x, z); return; }
  if (tool === 'expand') {
    const tid = tileOfCell(x, z);
    const err = unlockTile(state, tid);
    if (err) hud.toast(err, 2200);
    else {
      if (view) view.syncUnlock(state, true);
      hud.toast(`🗺️ 新地块已解锁！下一块 ${fmtMoney(tileCost(unlockedTiles(state)))}`, 1800);
      audio.playSuccess();
    }
    return;
  }
  let err = null;
  if (tool === 'road') err = buildRoad(state, x, z, currentRoadType());
  else if (tool === 'zone1') err = zoneAt(state, x, z, zoneCode(ZONE_R, dens[1]));
  else if (tool === 'zone2') err = zoneAt(state, x, z, zoneCode(ZONE_C, dens[2]));
  else if (tool === 'zone3') err = zoneAt(state, x, z, zoneCode(ZONE_I, dens[3]), opt.zone3Ind || 0);
  else if (tool === 'zone4') err = zoneAt(state, x, z, zoneCode(ZONE_O, dens[4]));
  else if (tool === 'bulldoze') {
    const chg = bulldozeAt(state, x, z);
    // v6.0：拆除扬尘 + 触感反馈
    if (chg && view && view.puffDust) { try { view.puffDust((x + 0.5) * CELL - WORLD / 2, (z + 0.5) * CELL - WORLD / 2, 4.5); } catch (_) {} haptic(10); }
  }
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
    haptic(8); // v6.0：建造 / 规划触感反馈（可在 v6 设置关闭）
    // v2.6：建造后立刻刷新诊断（下个 HUD 周期 0.15s 内提醒条更新）
    try { state.diag = growthDiag(state); } catch (_) {}
    // v2.6：划完区如果这格旁边没有「通电 + 通水」的道路，立刻提示原因（最多 4 秒提示一次，不刷屏）
    if (tool === 'zone1' || tool === 'zone2' || tool === 'zone3' || tool === 'zone4') {
      if (now - lastZoneHint > 4000) {
        if (!roadServices(state, x, z)) {
          lastZoneHint = now;
          hud.toast('🏗 已划区！注意：新楼只会长在紧邻「通电 + 通水」地面道路的规划格里（缺电建电厂、缺水建水站）', 3600);
        }
      }
    }
  }
}
let lastZoneHint = 0;

// ---------- 照片模式（v2.4：滤镜 + 分享海报） ----------
let photoMode = false;
let photoFilter = 'none';
const PHOTO_FILTERS = {
  none: { label: '原图', css: 'none', ctx: 'none' },
  warm: { label: '暖阳', css: 'saturate(1.15) contrast(1.04) sepia(0.16) brightness(1.04)', ctx: 'saturate(1.15) contrast(1.04) sepia(0.16) brightness(1.04)' },
  cool: { label: '冷调', css: 'saturate(1.05) contrast(1.06) hue-rotate(-12deg) brightness(1.02)', ctx: 'saturate(1.05) contrast(1.06) hue-rotate(-12deg) brightness(1.02)' },
  film: { label: '胶片', css: 'contrast(1.12) saturate(0.86) sepia(0.12) brightness(0.98)', ctx: 'contrast(1.12) saturate(0.86) sepia(0.12) brightness(0.98)' },
  bw: { label: '黑白', css: 'grayscale(1) contrast(1.12) brightness(1.03)', ctx: 'grayscale(1) contrast(1.12) brightness(1.03)' },
  night: { label: '夜色', css: 'contrast(1.1) saturate(1.25) brightness(0.94) hue-rotate(8deg)', ctx: 'contrast(1.1) saturate(1.25) brightness(0.94) hue-rotate(8deg)' },
};
function applyPhotoFilter(name) {
  photoFilter = PHOTO_FILTERS[name] ? name : 'none';
  if (canvas) canvas.style.filter = PHOTO_FILTERS[photoFilter].css === 'none' ? '' : PHOTO_FILTERS[photoFilter].css;
  for (const b of document.querySelectorAll('#photo-bar button[data-filter]')) b.classList.toggle('active', b.dataset.filter === photoFilter);
}
function setPhotoMode(v) {
  photoMode = !!v;
  document.body.classList.toggle('photo', photoMode);
  if (photoMode) {
    if (!photoFilter || photoFilter === 'none') applyPhotoFilter('warm');
    hud.toast('照片模式：底部可选滤镜 / 分享海报，Enter 导出 2× 高清 PNG，P 退出', 2600);
  } else {
    applyPhotoFilter('none');
    hud.toast('已退出照片模式', 1400);
  }
}
function savePhoto() {
  try {
    const raw = view.capturePhoto(2);
    if (!raw) { hud.toast('截图失败'); return; }
    const a = document.createElement('a');
    a.href = raw;
    a.download = `skylines-day${Math.round(state.day || 0)}.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    hud.toast('已导出高清截图（2× 分辨率）', 2200);
  } catch (e) {
    hud.toast('截图失败');
  }
}
// 分享海报：把当前画面 + 城市信息排版成 1280×720 海报
function makePoster() {
  try {
    const raw = view.capturePhoto(1.5);
    if (!raw) { hud.toast('海报生成失败'); return; }
    const img = new Image();
    img.onload = () => {
      try {
        const W = 1280, H = 720;
        const cv = document.createElement('canvas');
        cv.width = W; cv.height = H;
        const g = cv.getContext('2d');
        const f = PHOTO_FILTERS[photoFilter] || PHOTO_FILTERS.none;
        try { g.filter = f.ctx; } catch (_) {}
        const sc = Math.max(W / img.width, H / img.height);
        const dw = img.width * sc, dh = img.height * sc;
        g.drawImage(img, (W - dw) / 2, (H - dh) / 2, dw, dh);
        g.filter = 'none';
        const grad = g.createLinearGradient(0, H - 190, 0, H);
        grad.addColorStop(0, 'rgba(8,14,22,0)');
        grad.addColorStop(1, 'rgba(8,14,22,0.86)');
        g.fillStyle = grad; g.fillRect(0, H - 190, W, 190);
        g.fillStyle = '#ffffff';
        g.font = '700 40px "Microsoft YaHei", "PingFang SC", sans-serif';
        g.fillText('🏙 天际线 Web · 我的城市', 40, H - 92);
        const d = getDate(state);
        const info = `${d.year} 年 ${d.month} 月 ${d.day} 日 · 人口 ${Math.round(state.pop || 0).toLocaleString('zh-CN')} · 满意度 ${state.happiness || 0}% · 资金 ¥${Math.round(state.money || 0).toLocaleString('zh-CN')} · 滤镜：${f.label}`;
        g.font = '400 22px "Microsoft YaHei", "PingFang SC", sans-serif';
        g.fillStyle = 'rgba(230,240,250,0.92)';
        g.fillText(info, 42, H - 46);
        cv.toBlob((blob) => {
          if (!blob) { hud.toast('海报生成失败'); return; }
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = `skylines-poster-day${Math.round(state.day || 0)}.png`;
          document.body.appendChild(a); a.click(); a.remove();
          setTimeout(() => URL.revokeObjectURL(url), 3000);
          hud.toast('🖼 分享海报已生成（1280×720）', 2200);
          audio.playCash();
        }, 'image/png');
      } catch (e) { hud.toast('海报生成失败'); }
    };
    img.onerror = () => hud.toast('海报生成失败');
    img.src = raw;
  } catch (e) { hud.toast('海报生成失败'); }
}
for (const b of document.querySelectorAll('#photo-bar button[data-filter]')) {
  b.addEventListener('click', () => { applyPhotoFilter(b.dataset.filter); b.blur(); });
}
document.getElementById('btn-poster')?.addEventListener('click', (e) => { makePoster(); e.currentTarget.blur(); });
document.getElementById('btn-photo-png')?.addEventListener('click', (e) => { savePhoto(); e.currentTarget.blur(); });
document.getElementById('btn-photo-exit')?.addEventListener('click', (e) => { setPhotoMode(false); e.currentTarget.blur(); });

// ---------- v2.4 城市工具：最堵路口 / 单行道箭头 / 分享码 ----------
function gotoWorstJam() {
  const w = worstJamCell(state);
  if (!w) { hud.toast('当前道路都很通畅，没有明显堵点 🚗', 1800); return; }
  const [wx, wz] = cellToWorldXZ(w.x, w.z);
  centerCameraAt(wx, wz);
  view.setDataView('traffic');
  hud.setDataViewActive('traffic');
  hud.toast(`🚦 已定位最堵路口（${w.x}, ${w.z}）：饱和度 ${Math.round(w.load * 100)}%，拥堵度 ${Math.round(w.jam * 100)}%`, 2800);
}
function toggleOneWayHighlight() {
  oneWayHi = !oneWayHi;
  if (view) view.setOneWayHighlight(oneWayHi);
  hud.toast(oneWayHi ? '➡️ 已高亮单行道箭头（青蓝色为行车方向）' : '已关闭单行道箭头高亮', 1800);
}
// 分享码：JSON → gzip（浏览器支持时）→ base64，前缀 SKY2G:（压缩）/ SKY2R:（未压缩）
function bytesToB64(bytes) {
  let bin = '';
  const CH = 0x8000;
  for (let i = 0; i < bytes.length; i += CH) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
  return btoa(bin);
}
function b64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
async function encodeShare(s) {
  const json = JSON.stringify(serialize(s));
  const bytes = new TextEncoder().encode(json);
  if (typeof CompressionStream !== 'undefined') {
    try {
      const cs = new CompressionStream('gzip');
      const w = cs.writable.getWriter();
      w.write(bytes); w.close();
      const buf = await new Response(cs.readable).arrayBuffer();
      return 'SKY2G:' + bytesToB64(new Uint8Array(buf));
    } catch (_) {}
  }
  return 'SKY2R:' + bytesToB64(bytes);
}
async function decodeShare(code) {
  const c = String(code || '').trim();
  if (c.startsWith('SKY2G:')) {
    if (typeof DecompressionStream === 'undefined') throw new Error('当前浏览器不支持解压分享码');
    const bytes = b64ToBytes(c.slice(6));
    const ds = new DecompressionStream('gzip');
    const w = ds.writable.getWriter();
    w.write(bytes); w.close();
    const json = await new Response(ds.readable).text();
    return JSON.parse(json);
  }
  if (c.startsWith('SKY2R:')) return JSON.parse(new TextDecoder().decode(b64ToBytes(c.slice(6))));
  return JSON.parse(c); // 也接受直接粘贴存档 JSON
}
async function copyShareCode() {
  try {
    const code = await encodeShare(state);
    let ok = false;
    try { await navigator.clipboard.writeText(code); ok = true; } catch (_) {}
    if (ok) hud.toast(`🔗 城市分享码已复制到剪贴板（${code.length} 字符），粘贴给朋友即可导入`, 3000);
    else { window.prompt('复制下面这段城市分享码发给朋友（Ctrl+C）：', code); }
  } catch (e) { hud.toast('分享码生成失败', 2000); }
}
async function promptImportShare() {
  let code = '';
  try { if (navigator.clipboard && navigator.clipboard.readText) code = await navigator.clipboard.readText(); } catch (_) {}
  if (!code || !/^SKY2|^\{/.test(code.trim())) code = window.prompt('粘贴城市分享码：', code || '') || '';
  if (!code.trim()) return;
  try {
    const data = await decodeShare(code);
    pushUndo();
    applyData(state, data);
    resyncAll();
    hud.toast('📥 分享城市已导入（当前进度可用撤销返回）', 2600);
    audio.playSuccess();
    hud.update(state, tool);
  } catch (e) {
    hud.toast('分享码无效或已损坏', 2200);
  }
}

// ---------- v2.7：建筑 / 设施详情卡（视角工具下点击建筑或设施弹出，再点空地收起） ----------
let infoSel = null, infoDown = null, infoRefreshAt = 0;
function buildInfoAt(x, z) {
  if (!state || !inBounds(x, z)) return null;
  const i = z * N + x;
  const bi = state.bGrid ? state.bGrid[i] : -1;
  if (bi >= 0 && state.buildings[bi]) {
    const b = state.buildings[bi];
    const zi = ZONE_INFO[b.type] || ZONE_INFO[1];
    const di = DENS_INFO[b.dens === undefined ? 1 : b.dens] || DENS_INFO[1];
    const cap = computeCap(b.type, b.level, b.dens === undefined ? 1 : b.dens);
    let icon = { 1: '🏠', 2: '🏬', 3: '🏭', 4: '🏢' }[b.type] || '🏠';
    let title = `${zi.name} · ${di.name}`;
    let desc = b.type === 1 ? '住宅：通电通水后才会继续长高，升级受住宅需求与满意度影响。' : b.type === 2 ? '商业：为居民提供购物与就业岗位，受人口规模和商业税率影响。' : '办公：岗位多、污染低，受地铁线路与教育覆盖率加成。';
    if (b.type === 3) {
      const sp = IND_SPECS[b.spec || 0] || IND_SPECS[0];
      icon = sp.icon; title = `${zi.name} · ${sp.name}`; desc = sp.desc || '';
    }
    const st = state.stats || {};
    const rows = [];
    if (b.type === 1) {
      const occ = st.resCap > 0 ? Math.min(1, state.pop / st.resCap) : 0;
      rows.push(['住户（估）', `${Math.round(cap * occ)} / ${cap} 人`]);
    } else {
      const tot = (st.cJobs || 0) + (st.iJobs || 0) + (st.oJobs || 0);
      const fill = tot > 0 ? Math.min(1.1, (state.jobsFilled || 0) / tot) : 0;
      rows.push(['岗位（估）', `${Math.round(cap * fill)} / ${cap} 个`]);
    }
    rows.push(['等级', `Lv.${b.level} / ${di.maxLevel}${b.level < di.maxLevel ? '（通电通水后继续长大）' : '（已满级）'}`]);
    rows.push(['建成', `第 ${Math.round(b.born || 0)} 天`]);
    rows.push(['地价 / 污染', `${Math.round(state.land ? state.land[i] : 0)} / ${Math.round(state.poll ? state.poll[i] : 0)}`]);
    if (state.noise) rows.push(['噪音', `${Math.round(state.noise[i])}`]);
    const tags = [
      ['⚡ 电', !!b.powered], ['💧 水', !!b.watered], ['🚿 污水', !!b.sewered], ['🗑 垃圾', !!b.garbage],
      ['🎓 教育', !!b.covEdu], ['🏥 医疗', !!b.covHealth], ['🛡 治安', !!b.covPolice], ['🚒 消防', !!b.covFire], ['🌳 公园', !!b.covPark], ['🚌 公交', !!b.covBus],
    ].map(([label, ok]) => ({ label, ok }));
    return { icon, title, sub: `${zi.name}区 · (${x}, ${z})`, tags, rows, desc };
  }
  const ui = state.uGrid ? state.uGrid[i] : -1;
  if (ui >= 0 && state.plants && state.plants[ui]) {
    const p = state.plants[ui];
    const def = PLANT_SPECS[p.spec];
    if (!def) return null;
    const capTxt = def.kind === 'power' ? `发电 ${def.cap} MW` : (def.kind === 'water' || def.kind === 'sewage') ? `处理 ${def.cap} m³` : def.kind === 'garbage' ? `处理 ${def.cap} 吨` : def.kind === 'landmark' ? `旅游 +¥${def.tourism}/月 · 满意度 +${def.satisfy}` : def.kind === 'metro' ? '两站自动成线' : `覆盖半径 ${def.radius} 格`;
    const kindName = { power: '能源', water: '水务', sewage: '污水', garbage: '环卫', health: '医疗', edu: '教育', fire: '消防', police: '治安', park: '公园', bus: '公交', metro: '地铁', ferry: '渡轮', landmark: '地标' }[def.kind] || '市政设施';
    return { icon: def.icon || '🏛️', title: def.name, sub: `${kindName} · (${x}, ${z})`, tags: [{ label: '✅ 运行中', ok: true }], rows: [['运行维护', `¥${def.upkeep}/月`], ['规模', capTxt]], desc: def.desc || '' };
  }
  return null;
}
function handleInfoTap(cx, cy) {
  if (!view) return;
  // v2.7：用三维点选（沿视线按高度采样），点在高楼的楼层/屋顶上也能准确选中；没点中建筑就落到地面格子
  const cell = view.pickCellStack ? view.pickCellStack(cx, cy, (x, z) => !!buildInfoAt(x, z)) : (view.pickCell ? view.pickCell(cx, cy) : null);
  if (!cell) { infoSel = null; hud.hideBuildingInfo(); return; }
  const info = buildInfoAt(cell[0], cell[1]);
  if (info) {
    infoSel = { x: cell[0], z: cell[1] }; hud.showBuildingInfo(info);
    // v5.0：点开缺货商店 → 高亮最近的供货工厂并画出货车路线（10 秒自动隐藏）
    try {
      const bidx = state.bGrid ? state.bGrid[cell[1] * N + cell[0]] : -1;
      const b = bidx >= 0 ? state.buildings[bidx] : null;
      if (b && b.type === 2 && (b.stock === undefined ? 0.7 : b.stock) < 0.3 && view.showSupplyRoute) {
        let best = null, bd = 1e9;
        for (const f of state.buildings) {
          if (f.type !== 3) continue;
          if ((f.outStock || 0) < 0.35 && f.level < 2) continue;
          const d = Math.abs(f.x - cell[0]) + Math.abs(f.z - cell[1]);
          if (d < bd) { bd = d; best = f; }
        }
        if (best) {
          view.showSupplyRoute(best.x, best.z, cell[0], cell[1]);
          hud.toast(`🚚 该商店缺货（库存 ${Math.round((b.stock || 0) * 100)}%）→ 已高亮最近供货工厂（${best.x}, ${best.z}，距 ${bd} 格）并显示货车路线`, 4200);
        } else hud.toast('🚚 该商店缺货，但城内暂时没有余货工厂——多划工业区并打通道路', 3200);
      }
    } catch (_) {}
  }
  else { infoSel = null; hud.hideBuildingInfo(); }
}

// ---------- 鼠标 / 触屏交互 ----------
const touchIds = new Set();
let lpTimer = 0, lpStart = null; // v5.0：手机长按 → 框选 / 连续作业
let lastTapT = -1e9, lastTapPos = { x: 0, y: 0 }; // v6.0：双击空地回正镜头
function bindCanvasEvents() {
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());

  canvas.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'touch') {
      touchIds.add(e.pointerId);
      // 双指：第二根手指按下说明在做捏合缩放 / 双指旋转，取消正在进行的建造拖动
      if (touchIds.size > 1) { painting = false; boxStart = null; boxCur = null; lastPaintCell = null; infoDown = null; return; }
    }
    // v2.7：视角工具下按下左键先记下位置，抬起时位移 < 7px 视为「点选建筑 / 设施」而不是拖动镜头
    if (e.button === 0 && tool === 'none') { infoDown = { x: e.clientX, y: e.clientY, id: e.pointerId }; return; }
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
    // 设施 / 地标 / 公交站点 / 地形 / 扩地：只点击一次，不进入连续拖动（公交站点由「完成线路 / 删除线路」时统一记撤销）
    if (isPlantTool(tool) || tool === 'busroute' || tool === 'terrain' || tool === 'expand') {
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
    // v5.0 手机手势：单指按住 0.42 秒 → 进入框选（区划 / 推土机 / 道路），随后拖动框选区域松手批量应用；不松手直接拖动则保持连续铺路
    if (e.pointerType === 'touch' && BOX_TOOLS.has(tool)) {
      lpStart = { x: e.clientX, y: e.clientY };
      clearTimeout(lpTimer);
      lpTimer = setTimeout(() => {
        lpTimer = 0;
        if (lpStart && BOX_TOOLS.has(tool)) {
          painting = false; boxStart = cell; boxCur = cell; lastPaintCell = null;
          view.setHover(null, null);
          hud.toast('▭ 框选模式：继续拖动选择区域，松手批量应用', 1800);
        }
      }, 420);
    }
    try { canvas.setPointerCapture(e.pointerId); } catch (_) {}
  });

  canvas.addEventListener('pointermove', (e) => {
    if (lpStart && Math.hypot(e.clientX - lpStart.x, e.clientY - lpStart.y) > 12) { clearTimeout(lpTimer); lpTimer = 0; lpStart = null; }
    if (infoDown && e.pointerId === infoDown.id && Math.hypot(e.clientX - infoDown.x, e.clientY - infoDown.y) > 7) infoDown = null; // 在拖镜头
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
    clearTimeout(lpTimer); lpTimer = 0; lpStart = null;
    if (e && e.pointerType === 'touch') {
      touchIds.delete(e.pointerId);
      // 触屏没有 hover：抬手后把笔刷预览清掉
      if (touchIds.size === 0) view.setHover(null, null);
    }
    // v2.7：视角工具下「原地点击」→ 建筑 / 设施详情卡
    if (infoDown && e && e.pointerId === infoDown.id) {
      const d = infoDown; infoDown = null;
      if (Math.hypot(e.clientX - d.x, e.clientY - d.y) < 7) {
        // v6.0：双击 / 双点空地（360ms 内同一点）→ 镜头回正到城市中心
        const nowT = performance.now();
        if (nowT - lastTapT < 360 && Math.hypot(e.clientX - lastTapPos.x, e.clientY - lastTapPos.y) < 30) {
          lastTapT = -1e9;
          homeCamera();
          if (hud) hud.toast('⌂ 镜头已回正到城市中心（双击空地）', 1400);
        } else {
          lastTapT = nowT; lastTapPos = { x: e.clientX, y: e.clientY };
          handleInfoTap(e.clientX, e.clientY);
        }
      }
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
  // v2.4 手机手势：双指双击（两次双指点击间隔 < 360ms）→ 镜头回到城市中心
  let lastTwoUp = -1e9;
  canvas.addEventListener('pointerup', (e) => {
    if (e.pointerType !== 'touch') return;
    if (touchIds.size >= 2) {
      const now = performance.now();
      if (now - lastTwoUp < 360) { lastTwoUp = -1e9; homeCamera(); }
      else lastTwoUp = now;
    }
  });
  window.addEventListener('pointerup', (e) => { if (e.pointerType === 'touch') touchIds.delete(e.pointerId); });
  window.addEventListener('blur', () => touchIds.clear());
}

// ---------- 按钮 ----------
for (const btn of document.querySelectorAll('.tool')) {
  if (btn.id === 'dock-more') continue; // 「更多 / 收起」单独绑定（见 updateLandHint 附近）
  btn.addEventListener('click', () => {
    // 手机界面：再点一次当前工具 = 取消工具回到「视角」（触屏上没有 Esc 键）
    if (isMobileUI() && tool === btn.dataset.tool && tool !== 'none') setTool('none');
    else setTool(btn.dataset.tool);
    // v2.7：在展开的「更多」里选好工具后自动收回紧凑工具坞，少挡地图
    if (isMobileUI() && btn.classList.contains('more-item') && readPref('skylines-dock-compact', '1') !== '1') {
      writePref('skylines-dock-compact', '1'); updateLandHint(); measureDock();
    }
    btn.blur();
  });
}
for (const btn of document.querySelectorAll('.speed')) {
  btn.addEventListener('click', () => {
    state.paused = false;
    if (isMobileUI()) {
      // 手机界面：时间条只显示当前速度按钮，点一下循环切换 1x → 2x → 3x → 6x → 12x
      const SPEEDS = [1, 2, 3, 6, 12];
      const cur = SPEEDS.indexOf(Number(btn.dataset.speed));
      state.speed = SPEEDS[(cur + 1) % SPEEDS.length];
      hud.toast(`⏩ 速度 ${state.speed}x`, 900);
    } else {
      state.speed = Number(btn.dataset.speed);
    }
    hud.update(state, tool);
    measureDock();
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
  terraReset();                       // v2.3：新游戏清空地形改造
  state = createState(diffPref);
  resyncAll();
  refreshDiag();
  const dInfo = DIFFICULTY[diffPref];
  hud.toast(`新的城市开始了（难度：${dInfo.icon} ${dInfo.name} · 已解锁中心 2×2 地块，用 🗺 扩地解锁更多）`, 3000);
  hud.update(state, tool);
  hud.hideMenu();
  // v3.1：提示城外高速位置
  setTimeout(() => {
    if (!state || !state.external) return;
    const st = (state.external.stubs || []).map((x) => x.name + ' 终点 (' + x.end[0] + ',' + x.end[1] + ')').join('、');
    if (st) hud.toast(`🛣 城外高速已铺到城区边缘：${st} —— 用「道路」接到高速末端就能打通外部城市`, 6500);
  }, 3400);
});
// v2.6：恢复被隐藏的新手引导任务条
document.getElementById('btn-quest')?.addEventListener('click', (e) => {
  e.currentTarget.blur();
  state.questHidden = false;
  hud.hideMenu();
  hud.update(state, tool);
  hud.toast('🎯 新手引导已恢复显示（提示：新楼只长在紧邻「通电 + 通水」地面道路的规划格里）', 3200);
});

// v2.3：政策与贷款弹窗、跳到月底、提示栏收起
document.getElementById('btn-policy')?.addEventListener('click', (e) => {
  hud.hideMenu(); hud.showPolicy(); e.currentTarget.blur();
});
document.getElementById('btn-eom')?.addEventListener('click', (e) => {
  e.currentTarget.blur();
  const rem = state.day % 30;
  const n = rem === 0 ? 30 : 30 - rem;  // 下个月 1 日
  if (tool !== 'none' && tool !== 'road') setTool('none');
  advanceDays(state, n);
  const d = getDate(state);
  hud.toast(`⏭ 已跳到 ${d.year} 年 ${d.month} 月 1 日（月末财政已结算）`, 2000);
  hud.update(state, tool);
  if (hud.isPolicyOpen()) hud.renderPolicy(state);
});
{
  const hintEl = document.getElementById('hint');
  const applyHint = (min) => {
    if (!hintEl) return;
    hintEl.classList.toggle('min', min);
    const b = document.getElementById('hint-x');
    if (b) b.textContent = min ? '❔' : '收起';
  };
  let hintMin = readPref('skylines-hint-min', '0') === '1';
  applyHint(hintMin);
  document.getElementById('hint-x')?.addEventListener('click', (e) => {
    e.stopPropagation();
    hintMin = !hintMin;
    writePref('skylines-hint-min', hintMin ? '1' : '0');
    applyHint(hintMin);
  });
}

// v2.4：撤销按钮长按连续撤销（PC 顶部 ↩ 撤销 与 手机右侧 ↩ 都支持：点一下撤 1 步，按住 0.42s 后每 0.3s 撤一步）
function bindUndoHold(el) {
  if (!el) return;
  let holdTimer = 0, repTimer = 0, held = false;
  const stop = () => { clearTimeout(holdTimer); clearInterval(repTimer); holdTimer = 0; repTimer = 0; };
  el.addEventListener('pointerdown', (e) => {
    if (e.button !== undefined && e.button !== 0) return;
    held = false;
    holdTimer = setTimeout(() => {
      held = true;
      hud.toast('⏩ 连续撤销中（松开停止）', 1200);
      undo();
      repTimer = setInterval(() => { undo(); }, 300);
    }, 420);
  });
  const end = () => stop();
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
  el.addEventListener('pointerleave', end);
  el.addEventListener('click', (e) => {
    e.stopPropagation();
    if (held) { held = false; el.blur(); return; }
    stop();
    undo();
    el.blur();
  });
}
bindUndoHold(document.getElementById('btn-undo'));
bindUndoHold(document.getElementById('m-undo'));

// v2.4 手机体验：长按工具按钮 0.5 秒弹出该工具的用法说明（触屏没有 hover 提示）
const TOOL_TIPS = {
  none: '🖱 视角：拖动旋转 / 平移镜头，滚轮或双指缩放',
  road: '🛣️ 道路：在二级选项里选 12 种 CS2 风格道路（含高架 / 隧道 / 环岛 / 公交道）',
  zone1: '🏠 住宅：划在通电通水的路边，居民会自己盖房',
  zone2: '🏬 商业：提供岗位与税收，挨着住宅需求更旺',
  zone3: '🏭 工业：可选综合 / 农业 / 林业 / 矿业 / 石油；污染大的放城市下风向',
  zone4: '🏢 办公：提供白领岗位，受教育和地铁带动，按商业税率征税',
  power: '⚡ 电力：紧挨道路建电厂，缺电的建筑不会长也不会升级',
  water: '💧 供水：水站要建在河边或湖边 3 格以内',
  service: '🏥 市政服务：垃圾 / 污水 / 消防 / 医疗 / 教育 / 治安 / 公园 / 公交 / 渡轮 / 地铁',
  landmark: '🗼 地标：每座城市限建一座，旅游收入 + 满意度',
  busroute: '🚌 公交线路：先在道路上点站点，再点「完成线路」开通',
  terrain: '⛰️ 地形：抬高 / 降低 / 挖湖 / 整平（每格 ¥110 起）',
  expand: '🗺️ 扩地：点击黄色高亮地块解锁周边区域，越往外越贵',
  bulldoze: '💥 推土机：拆除道路 / 建筑 / 设施 / 规划；在地图上按住拖动可连续拆',
};
for (const btn of document.querySelectorAll('.tool')) {
  let tipTimer = 0, hinted = false;
  btn.addEventListener('pointerdown', () => {
    hinted = false;
    tipTimer = setTimeout(() => { hinted = true; hud.toast(TOOL_TIPS[btn.dataset.tool] || btn.dataset.tool, 2800); }, 500);
  });
  const cancel = () => clearTimeout(tipTimer);
  btn.addEventListener('pointerup', cancel);
  btn.addEventListener('pointercancel', cancel);
  btn.addEventListener('pointerleave', cancel);
  btn.addEventListener('contextmenu', (e) => e.preventDefault());
}

// ---------- 键盘 ----------
const keys = new Set();
window.addEventListener('keydown', (e) => {
  const tag = e.target && e.target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
    // v5.0：键位录制中（只读输入框，焦点在其上时照常处理）
    if (keyCapture) {
      e.preventDefault(); e.stopPropagation();
      const code = e.code;
      if (code === 'Escape') { const t = document.activeElement; if (t && t.blur) t.blur(); keyCapture = null; return; }
      const conflict = KEY_ACTIONS.find(([id, , def]) => id !== keyCapture && (keyBinds[id] || def) === code);
      const msg = document.getElementById('v5-key-msg');
      if (conflict) {
        if (msg) msg.textContent = `⚠ 冲突：${code} 已被「${conflict[1]}」占用，请换一个按键（或先修改那一项）`;
        const t = document.activeElement; if (t && t.blur) t.blur(); keyCapture = null; return;
      }
      keyBinds[keyCapture] = code; saveKeyBinds(); keyCapture = null;
      const t = document.activeElement; if (t && t.blur) t.blur();
      openKeybindPanel();
      if (hud) hud.toast('⌨ 快捷键已保存', 1600);
      return;
    }
    return;
  }
  keys.add(e.code);
  if (keyCapture) { e.preventDefault(); return; }
  // v5.0：自定义键位（不按 Ctrl 的纯按键先走键位映射，映射不到则落到下方旧默认键）
  if (!e.ctrlKey && !e.altKey && !e.metaKey) {
    const v5act = keyActionFromCode(e.code);
    if (v5act === 'pause' || v5act === 'home' || v5act === 'cam') e.preventDefault();
    if (v5act && runKeyAction(v5act)) return;
  }
  if (e.code === 'KeyZ' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); undo(); }
  else if (e.code === 'Space') { e.preventDefault(); togglePause(); }
  else if (e.code === 'KeyR') setTool('road');
  else if (e.code === 'KeyB' || e.code === 'KeyX') setTool('bulldoze');
  else if (e.code === 'Digit1') setTool('zone1');
  else if (e.code === 'Digit2') setTool('zone2');
  else if (e.code === 'Digit3') setTool('zone3');
  else if (e.code === 'Digit4') setTool('zone4');
  else if (e.code === 'KeyL') setTool('landmark');
  else if (e.code === 'KeyU') setTool('busroute');
  else if (e.code === 'KeyP') setPhotoMode(!photoMode);
  else if (e.code === 'KeyG') setTool('terrain');
  else if (e.code === 'KeyY') setTool('expand');
  else if (e.code === 'Enter') { if (photoMode) savePhoto(); }
  else if (e.code === 'Home') { e.preventDefault(); homeCamera(); }
  else if (e.code === 'Escape') {
    if (hud.isV5Open && hud.isV5Open()) hud.hideV5();
    else if (camMode) setCamMode(0);
    else if (hud.isKeysOpen && hud.isKeysOpen()) hud.hideKeys();
    else if (hud.isMsgOpen && hud.isMsgOpen()) hud.hideMsg();
    else if (hud.isChallengeOpen && hud.isChallengeOpen()) hud.hideChallenge();
    else if (hud.isSheetOpen()) hud.closeSheets();
    else if (hud.isSlotsOpen()) hud.hideSlots();
    else if (hud.isPolicyOpen && hud.isPolicyOpen()) hud.hidePolicy();
    else if (hud.isAchOpen && hud.isAchOpen()) hud.hideAch();
    else if (hud.isMenuOpen()) hud.hideMenu();
    else if (hud.isReportOpen()) hud.hideReport();
    else if (photoMode) setPhotoMode(false);
    else setTool('none');
  }
  // v2.8：? 打开快捷键帮助；Tab 隐藏 / 显示全部界面（纯净截图）
  else if (e.key === '?') { e.preventDefault(); hud.showKeys(); }
  else if (e.code === 'Tab') {
    e.preventDefault();
    const hidden = document.body.classList.toggle('hide-hud');
    hud.toast(hidden ? '👁 已隐藏界面（按 Tab 恢复）' : '👁 界面已恢复显示', 1400, null, true);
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

// ---------- 镜头键盘平移（v2.7：不再依赖 THREE.Vector3，手算即可） ----------
const fwd = { x: 0, y: 0, z: 0 };
const right = { x: 0, y: 0, z: 0 };
function updateCameraPan(dt) {
  if (camMode) return; // v5.0：电影镜头接管时不由自由镜头平移
  let mx = 0, mz = 0;
  if (keys.has('KeyW') || keys.has('ArrowUp')) mz += 1;
  if (keys.has('KeyS') || keys.has('ArrowDown')) mz -= 1;
  if (keys.has('KeyD') || keys.has('ArrowRight')) mx += 1;
  if (keys.has('KeyA') || keys.has('ArrowLeft')) mx -= 1;
  if (!mx && !mz) return;
  const c = view.camera, t = view.controls.target;
  fwd.x = t.x - c.position.x; fwd.y = 0; fwd.z = t.z - c.position.z;
  const fl = Math.hypot(fwd.x, fwd.z) || 1;
  fwd.x /= fl; fwd.z /= fl;
  right.x = -fwd.z; right.z = fwd.x;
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
  // v4.0：雨声与画面同步（直接用渲染层实际的雨 / 雪强度；下雪时只有很轻的雪声）
  let rainF = 0;
  try { const wi = view && view.weatherInfo ? view.weatherInfo() : null; rainF = wi ? clamp(wi.rainF + wi.snowF * 0.12, 0, 1) : 0; } catch (_) {}
  const rush = rushFactor(state);
  const popF = Math.min(1, (state.pop || 0) / 1500);
  const cong = Math.min(1, (state.congestionBase || 0) * rush);
  // v2.4：镜头所在区域（住宅 / 商业 / 工业 / 公园 / 湖边）→ 环境音层次；季节 → 虫鸟活跃度与夜曲
  let district = '';
  if (view) {
    const tx = clamp(Math.floor((view.controls.target.x + WORLD / 2) / CELL), 0, N - 1);
    const tz = clamp(Math.floor((view.controls.target.z + WORLD / 2) / CELL), 0, N - 1);
    const cnt = { 1: 0, 2: 0, 3: 0, 4: 0 };
    let water = 0, tot = 0;
    for (let dz = -14; dz <= 14; dz += 2) {
      for (let dx = -14; dx <= 14; dx += 2) {
        const x = tx + dx, z = tz + dz;
        if (!inBounds(x, z)) continue;
        tot++;
        const c = state.zones[z * N + x];
        if (c) cnt[Math.floor((c - 1) / 3) + 1]++;
        if (state.plants) {
          // 湖边 / 河边：按地形改造叠层与水深粗判
          const dry = terrainY((x + 0.5) * CELL - WORLD / 2, (z + 0.5) * CELL - WORLD / 2) < -0.9;
          if (dry) water++;
        }
      }
    }
    if (tot) {
      const fr = (k) => cnt[k] / tot;
      if (fr(3) > 0.22) district = 'ind';
      else if (fr(4) + fr(2) > 0.28) district = 'com';
      else if (fr(1) > 0.22) district = 'res';
      else if (water / tot > 0.25) district = 'water';
      else district = 'park';
    }
  }
  const chLeft = state.challenge && !state.challenge.done && !state.challenge.failed ? Math.max(0, state.challenge.deadline - state.day) : -1;
  // v4.0：离城际高速越近 / 已打通且人口越多，车流底噪越明显
  const hwOn = !!(state.external && state.external.connected);
  const highway = clamp((hwOn ? 0.35 + 0.5 * popF : 0.12) * (0.6 + 0.4 * dayF), 0, 1);
  // v5.0：雨声分层——小雨 / 暴雨 / 雷暴（storm 层 + 更密的溅水声）
  let storm = 0, kind = '';
  try { const wi = view && view.weatherInfo ? view.weatherInfo() : null; kind = wi ? (wi.kind || '') : ''; } catch (_) {}
  if (kind === 'storm') storm = 1; else if (kind === 'blizzard') storm = 0.45;
  return { dayF, nightF: 1 - dayF, rainF, storm, traffic: clamp(0.1 + popF * 0.7 * (0.55 + 0.45 * rush) + cong * 0.15, 0, 1), district, season: seasonOfDay(state.day), challengeLeft: chLeft, highway };
}

// ---------- v4.0：城际高速指引 / 市民气泡 / 性能诊断 / 延时摄影 / 界面语言 ----------
// 1) 高速末端边缘指引：未打通时在屏幕边缘（或末端正上方）显示方向箭头 + 距镜头米数
const extGuideEl = document.getElementById('ext-guide');
let extArrowEl = null, extRingEl = null, extTagEl = null;
const guideInfo = { visible: false, x: 0, y: 0, tag: '', mode: '' };
if (extGuideEl) {
  extArrowEl = document.createElement('div');
  extArrowEl.className = 'ext-arrow';
  extArrowEl.innerHTML = '<div class="ext-ring">➤</div><span class="ext-tag"></span>';
  extArrowEl.style.display = 'none';
  extGuideEl.appendChild(extArrowEl);
  extRingEl = extArrowEl.querySelector('.ext-ring'); extTagEl = extArrowEl.querySelector('.ext-tag');
}
let extGuideSig = '';
function hideExtGuide() {
  if (extArrowEl && extArrowEl.style.display !== 'none') { extArrowEl.style.display = 'none'; }
  guideInfo.visible = false;
}
function updateExtGuide() {
  if (!extArrowEl || !view || !view.projectCell) { hideExtGuide(); return; }
  const ext = state.external;
  if (!ext || !ext.stubs || !ext.stubs.length || ext.connected) { hideExtGuide(); return; }
  const t = view.controls.target;
  let best = null, bestD = Infinity;
  for (const st of ext.stubs) {
    if (st.connected || !st.end) continue;
    const wx = (st.end[0] + 0.5) * CELL - WORLD / 2, wz = (st.end[1] + 0.5) * CELL - WORLD / 2;
    const d = Math.hypot(wx - t.x, wz - t.z);
    if (d < bestD) { bestD = d; best = { cx: st.end[0], cz: st.end[1] }; }
  }
  if (!best) { hideExtGuide(); return; }
  const p = view.projectCell(best.cx, best.cz, 6);
  const w = window.innerWidth, h = window.innerHeight;
  const meters = Math.max(1, Math.round(bestD));
  let sx, sy, mode, tag, deg = 0, glyph = '➤';
  if (p.onScreen && !p.behind) {
    sx = p.x; sy = p.y; mode = 'point'; glyph = '▼'; tag = `高速末端 · 距镜头 ${meters} m`;
  } else {
    let dx = p.nx, dy = -p.ny;
    if (p.behind) { dx = -dx; dy = -dy; }
    if (!isFinite(dx) || !isFinite(dy) || (Math.abs(dx) < 1e-4 && Math.abs(dy) < 1e-4)) { dx = 0; dy = 1; }
    const pad = isMobileUI() ? 54 : 84;
    const k = Math.min((w / 2 - pad) / Math.max(1e-4, Math.abs(dx)), (h / 2 - pad) / Math.max(1e-4, Math.abs(dy)));
    sx = clamp(w / 2 + dx * k, pad, w - pad); sy = clamp(h / 2 + dy * k, pad, h - pad);
    deg = Math.atan2(dy, dx) * 180 / Math.PI;
    mode = 'edge'; tag = `外部城市高速 · ${meters} m`;
  }
  const sig = `${Math.round(sx)},${Math.round(sy)},${mode},${tag}`;
  guideInfo.visible = true; guideInfo.x = Math.round(sx); guideInfo.y = Math.round(sy); guideInfo.tag = tag; guideInfo.mode = mode;
  if (sig === extGuideSig) return;
  extGuideSig = sig;
  extArrowEl.style.display = '';
  extArrowEl.classList.toggle('at-point', mode === 'point');
  extArrowEl.style.left = Math.round(sx) + 'px';
  if (isMobileUI()) extArrowEl.style.top = ''; else extArrowEl.style.top = Math.round(sy) + 'px';
  extRingEl.textContent = glyph;
  extRingEl.style.transform = mode === 'point' ? '' : `rotate(${deg.toFixed(0)}deg)`;
  extTagEl.textContent = tag;
}

// 2) 市民气泡：缺货商店 / 堆货工厂 / 停电停水建筑的实时抱怨
const bubEl = document.getElementById('bubbles');
const bubbles = [];
let bubScan = 0, bubNextMs = 1200, bubFrame = 0;
const BUB_TXT = {
  short: ['缺货了 😟', '进不到货…', '货架空了', '快补货吧'],
  over: ['货堆成山了 📦', '货车快来啊', '仓库要爆了'],
  power: ['停电了 ⚡', '黑灯瞎火…'],
  water: ['没水了 💧', '水龙头干了'],
};
function pickBubbleTarget() {
  const bs = state.buildings || [];
  if (!bs.length) return null;
  const now = state.day || 0;
  for (let n = 0; n < 70; n++) {
    if (++bubScan >= bs.length) bubScan = 0;
    const b = bs[bubScan];
    if (!b || b.x === undefined) continue;
    // 已经被别的气泡占着就跳过
    if (bubbles.some((q) => q.b === b)) continue;
    if (b.powered === false) return { b, cls: 'bad', kind: 'power', wy: 10 };
    if (b.watered === false) return { b, cls: 'bad', kind: 'water', wy: 10 };
    const typeC = b.type === 2 || b.type === 'C', typeI = b.type === 3 || b.type === 'I';
    if (typeC && b.stock !== undefined && b.stock < 0.22) return { b, cls: 'warn', kind: 'short', wy: 8 };
    if (typeI && b.outStock !== undefined && b.outStock >= 0.9) return { b, cls: 'warn', kind: 'over', wy: 8 };
  }
  return null;
}
function updateBubbles(dt, now) {
  if (!bubEl || !view || !view.projectCell || photoMode) { return; }
  if (now >= bubNextMs) {
    bubNextMs = now + 1500 + Math.random() * 1200;
    if (bubbles.length < 3) {
      const t = pickBubbleTarget();
      if (t) {
        // 只给镜头附近的建筑冒泡（太远的投影也在外面，直接跳过）
        const p = view.projectCell(t.b.x, t.b.z, t.wy);
        if (p.onScreen && !p.behind) {
          const el = document.createElement('div');
          el.className = 'cbub ' + t.cls;
          const arr = BUB_TXT[t.kind];
          el.textContent = arr[(Math.random() * arr.length) | 0];
          bubEl.appendChild(el);
          bubbles.push({ el, b: t.b, wy: t.wy, life: 3.6, dom: true });
        }
      }
    }
  }
  bubFrame++;
  for (let i = bubbles.length - 1; i >= 0; i--) {
    const q = bubbles[i];
    q.life -= dt;
    if (q.life <= 0) { try { q.el.remove(); } catch (_) {} bubbles.splice(i, 1); continue; }
    if (q.life < 0.55 && !q.faded) { q.faded = true; q.el.classList.add('fade'); }
    if (bubFrame % 2 === 0) {
      const p = view.projectCell(q.b.x, q.b.z, q.wy);
      if (!p.onScreen || p.behind) { q.el.style.display = 'none'; }
      else { q.el.style.display = ''; q.el.style.left = Math.round(p.x) + 'px'; q.el.style.top = Math.round(p.y) + 'px'; }
    }
  }
}

// 3) 性能诊断面板（📊 按钮开关）：FPS / 帧时间 / Draw call / 三角形 / 车辆 / 建筑 / 画质档位
const perfPanelEl = document.getElementById('perf-panel');
let perfOpen = false, perfPanelAcc = 0, perfMinFps = 999, perfMaxMs = 0;
function renderPerfPanel() {
  if (!perfPanelEl || !perfOpen) return;
  const fps = lastFps || 0, ms = fps > 0 ? 1000 / fps : 0;
  perfMinFps = Math.min(perfMinFps, fps || 999); perfMaxMs = Math.max(perfMaxMs, ms);
  const info = (view && view.renderInfo) || {};
  let calls = 0, tris = 0, geo = 0, tex = 0;
  try { const ri = view.renderer.info; calls = ri.render.calls; tris = ri.render.triangles; geo = ri.memory.geometries; tex = ri.memory.textures; } catch (_) {}
  const as = (view && view.agentStats) ? view.agentStats() : {};
  const bs = (state.buildings || []).length;
  const wi = (view && view.weatherInfo) ? view.weatherInfo() : null;
  const q = PERF_NAMES[info.preset || (view && view.effPerf) || ''] || (info.preset || '-');
  const load = Math.max(0, Math.min(100, Math.round((ms / 33.4) * 100)));
  const col = ms <= 17 ? '#7ee08a' : ms <= 25 ? '#ffd166' : '#ff8a7a';
  perfPanelEl.innerHTML = ''
    + `<h4>📊 性能诊断 <span style="float:right;color:#93a4bd">${q} 档</span></h4>`
    + `<div class="pv"><span>FPS</span><b style="color:${col}">${fps.toFixed(0)}</b></div>`
    + `<div class="pv"><span>帧时间</span><b>${ms.toFixed(1)} ms</b></div>`
    + `<div class="bar"><i style="width:${load}%;background:${col}"></i></div>`
    + `<div class="pv"><span>最低 FPS / 峰值帧</span><b>${perfMinFps === 999 ? '-' : perfMinFps.toFixed(0)} / ${perfMaxMs.toFixed(0)} ms</b></div>`
    + `<div class="pv"><span>Draw calls</span><b>${calls}</b></div>`
    + `<div class="pv"><span>三角形</span><b>${(tris / 1000).toFixed(0)}k</b></div>`
    + `<div class="pv"><span>几何 / 贴图</span><b>${geo} / ${tex}</b></div>`
    + `<div class="pv"><span>渲染分辨率</span><b>${info.size ? info.size[0] + '×' + info.size[1] : '-'}（×${info.resScale !== undefined ? info.resScale : 1}）</b></div>`
    + `<div class="pv"><span>车辆（含货车 / 外部）</span><b>${as.cars !== undefined ? as.cars : '-'}（${as.cargoTrucks || 0} / ${as.extCars || 0}）</b></div>`
    + `<div class="pv"><span>行人 / 建筑</span><b>${as.peds !== undefined ? as.peds : '-'} / ${bs}</b></div>`
    + (wi ? `<div class="pv"><span>天气</span><b>雨 ${Math.round(wi.rainF * 100)}% · 雪 ${Math.round(wi.snowF * 100)}%</b></div>` : '')
    + `<div style="margin-top:4px;color:#93a4bd;font-size:11px;line-height:1.45">FPS 持续 &lt; 24 时可在「☰ 菜单 → 画质」手动降档</div>`;
  perfPanelEl.classList.remove('hidden');
}
const btnDiagEl = document.getElementById('btn-diag');
if (btnDiagEl) btnDiagEl.addEventListener('click', (e) => {
  perfOpen = !perfOpen;
  perfMinFps = 999; perfMaxMs = 0;
  if (perfPanelEl) perfPanelEl.classList.toggle('hidden', !perfOpen);
  btnDiagEl.classList.toggle('primary', perfOpen);
  if (perfOpen) renderPerfPanel();
  audio.playClick(); e.currentTarget.blur();
});

// 4) 延时摄影（🎬）：镜头绕城市中心环绕 12 秒；浏览器支持时同时录成 WebM（不支持的只播镜头）
let tlOn = false, tlT = 0, tlAz = 0, tlR = 0, tlH = 0, tlTarget = null, tlRec = null, tlChunks = [], tlPrevPos = null, tlPrevTarget = null, tlPrevAz = 0, tlPrevPol = 0;
const btnTlEl = document.getElementById('btn-timelapse');
function stopTimelapse(restore, save) {
  if (!tlOn && !tlRec) return;
  tlOn = false;
  if (btnTlEl) { btnTlEl.classList.remove('recording'); btnTlEl.textContent = '🎬 延时摄影'; }
  if (restore && view && tlPrevPos) {
    try {
      view.camera.position.copy(tlPrevPos);
      view.controls.target.copy(tlPrevTarget);
      view.controls.update();
    } catch (_) {}
  }
  if (tlRec && tlRec.state !== 'inactive') { tlAutoSave = save !== false; try { tlRec.stop(); } catch (_) {} }
  else { tlChunks = []; if (tlRec) tlRec = null; }
  tlPrevPos = null; tlPrevTarget = null; tlTarget = null;
}
function startTimelapse() {
  if (!view || tlOn) return;
  const cam = view.camera, ct = view.controls.target;
  tlPrevPos = cam.position.clone(); tlPrevTarget = ct.clone();
  tlTarget = { x: ct.x, y: ct.y, z: ct.z };
  tlR = Math.hypot(cam.position.x - ct.x, cam.position.z - ct.z);
  tlH = cam.position.y - ct.y;
  tlAz = Math.atan2(cam.position.x - ct.x, cam.position.z - ct.z);
  tlT = 0; tlOn = true; tlChunks = []; tlRec = null;
  if (btnTlEl) { btnTlEl.classList.add('recording'); btnTlEl.textContent = '⏹ 停止'; }
  // 可选录制：canvas.captureStream + MediaRecorder（失败 / 不支持不影响环绕镜头）
  try {
    if (typeof MediaRecorder !== 'undefined' && canvas && canvas.captureStream) {
      const stream = canvas.captureStream(30);
      const types = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
      const mt = types.find((t) => { try { return MediaRecorder.isTypeSupported(t); } catch (_) { return false; } }) || '';
      tlRec = mt ? new MediaRecorder(stream, { mimeType: mt, videoBitsPerSecond: 6000000 }) : new MediaRecorder(stream);
      tlRec.ondataavailable = (ev) => { if (ev.data && ev.data.size) tlChunks.push(ev.data); };
      tlRec.onstop = () => {
        try {
          tlRec = null;
          if (tlAutoSave === false || !tlChunks.length) { tlChunks = []; return; }
          const blob = new Blob(tlChunks, { type: tlRecMime || 'video/webm' });
          tlChunks = [];
          const a = document.createElement('a');
          a.href = URL.createObjectURL(blob);
          a.download = `skylines-timelapse-${getDate({ day: state.day }).year}-${String(getDate({ day: state.day }).month).padStart(2, '0')}-${String(getDate({ day: state.day }).day || 1).padStart(2, '0')}.webm`;
          document.body.appendChild(a); a.click();
          setTimeout(() => { try { a.remove(); URL.revokeObjectURL(a.href); } catch (_) {} }, 1500);
          if (hud) hud.toast('🎬 延时视频已保存到下载文件夹', 2600);
        } catch (err) { if (hud) hud.toast('延时视频保存失败，但镜头已播放完成', 2400); }
      };
      tlRecMime = tlRec.mimeType || mt || 'video/webm';
      tlRec.start(200);
    }
  } catch (err) { tlRec = null; }
  if (hud) hud.toast('🎬 延时摄影中：镜头环绕 12 秒' + (tlRec ? '，同时录制视频' : '（当前浏览器不支持网页录制，仅播放镜头）'), 3000);
}
let tlRecMime = 'video/webm';
let tlAutoSave = true;
const btnTlH = () => btnTlEl && btnTlEl.addEventListener('click', (e) => {
  if (tlOn) { stopTimelapse(true, true); } else { startTimelapse(); }
  e.currentTarget.blur();
});
btnTlH();
function updateTimelapse(dt) {
  if (!tlOn || !view || !tlTarget) return;
  tlT += dt;
  const SPAN = 12, ang = Math.PI * 0.5; // 12 秒转 90°
  tlAz += dt * (ang / SPAN);
  const cam = view.camera;
  const x = tlTarget.x + Math.sin(tlAz) * tlR, z = tlTarget.z + Math.cos(tlAz) * tlR;
  // 镜头高度缓缓抬高约 30%，画面更有「延时」纵深感
  const y = tlTarget.y + tlH * (1 + 0.3 * Math.min(1, tlT / SPAN));
  cam.position.set(x, y, z);
  cam.lookAt(tlTarget.x, tlTarget.y + 2, tlTarget.z);
  if (tlT >= SPAN) stopTimelapse(true, true);
}

// 5) 界面语言（🌐）：核心按钮与菜单项中 / 英切换（写入本地偏好）
const LANG_MAP = {
  '⏭ 月底': '⏭ Month', '↩ 撤销': '↩ Undo', '📊 月报': '📊 Report', '☰ 菜单': '☰ Menu',
  '💾 保存': '💾 Save', '📂 读取': '📂 Load', '📤 导出': '📤 Export', '📥 导入': '📥 Import',
  '🗂 存档槽（5 座城市）': '🗂 Saves (5 cities)', '🏛 政策与贷款': '🏛 Policies & Loans',
  '🎯 市长挑战（v2.8）': '🎯 Challenges', '🚦 最堵路口': '🚦 Worst Jam', '➡️ 单行箭头': '➡️ One-way',
  '🏆 成就': '🏆 Achievements', '🔗 分享码': '🔗 Share Code', '🔔 消息中心': '🔔 Notifications',
  '⌨ 快捷键': '⌨ Hotkeys', '🚌 线路管理': '🚌 Routes', '📈 城市档案': '📈 City Archive',
  '📊 性能诊断': '📊 Perf Stats', '📋 粘贴分享码导入': '📋 Import Share Code', '🔄 新游戏': '🔄 New Game',
  '🎯 恢复新手引导': '🎯 Restart Tutorial', '🎨 色弱配色：关': '🎨 Colorblind: Off', '🎨 色弱配色：开': '🎨 Colorblind: On',
  '🎞 减少动画：关': '🎞 Less Motion: Off', '🎞 减少动画：开': '🎞 Less Motion: On', '📲 安装到主屏幕': '📲 Install App',
  '🔊 音效': '🔊 Sound', '🔇 音效': '🔇 Sound', '🔊 音效开': '🔊 Sound On', '🔇 音效关': '🔇 Sound Off',
  '🔋 省电：关': '🔋 Power Saver: Off', '🔋 省电：开': '🔋 Power Saver: On', '📷 拍照': '📷 Photo',
  '⌂ 回城': '⌂ Home', '🖼 分享海报': '🖼 Poster', '🎬 延时摄影': '🎬 Timelapse',
  '📷 高清截图': '📷 HQ PNG', '✕ 退出': '✕ Exit', '⏹ 停止': '⏹ Stop',
  '🚗 交通': '🚗 Traffic', '🛣 对外交通': '🛣 External', '🌱 地价': '🌱 Land Value', '🏭 污染': '🏭 Pollution',
  '🔇 噪音': '🔇 Noise', '💧 供水': '💧 Water', '⚡ 电力': '⚡ Power', '🚌 公交': '🚌 Bus', '🚇 地铁': '🚇 Metro',
};
let langCur = readPref('skylines-lang', 'zh') === 'en' ? 'en' : 'zh';
const btnLangEl = document.getElementById('btn-lang');
function applyLang(lang) {
  langCur = lang === 'en' ? 'en' : 'zh';
  writePref('skylines-lang', langCur);
  const en = langCur === 'en';
  const walk = (root) => {
    if (!root || !root.querySelectorAll) return;
    const els = root.querySelectorAll('button, .tool, .dvbtn');
    for (const el of els) {
      if (el.id === 'btn-lang') continue;
      if (el.dataset.zh === undefined) el.dataset.zh = el.textContent.trim();
      const zh = el.dataset.zh;
      if (en) { const tr = LANG_MAP[zh]; if (tr) el.textContent = tr; }
      else if (el.dataset.zh !== undefined) el.textContent = zh;
    }
  };
  try { walk(document); } catch (_) {}
  if (btnLangEl) { btnLangEl.dataset.zh = '🌐 语言：中文'; btnLangEl.textContent = en ? '🌐 Lang: EN' : '🌐 语言：中文'; }
}
if (btnLangEl) btnLangEl.addEventListener('click', (e) => {
  applyLang(langCur === 'en' ? 'zh' : 'en');
  if (hud) hud.toast(langCur === 'en' ? '🌐 Language switched to English (core buttons)' : '🌐 界面语言已切换为中文', 1800);
  e.currentTarget.blur();
});

function updateV4Ui(dt, now) {
  guideAccV4 += dt;
  if (guideAccV4 >= 0.08) { guideAccV4 = 0; try { updateExtGuide(); } catch (_) {} }
  try { updateBubbles(dt, now); } catch (_) {}
  try { updateTimelapse(dt); } catch (_) {}
  if (perfOpen) {
    perfPanelAcc += dt;
    if (perfPanelAcc >= 0.25) { perfPanelAcc = 0; renderPerfPanel(); }
  }
}
let guideAccV4 = 0;

// ---------- 主循环 ----------
let lastFrame = performance.now();
let nextRenderAt = 0;   // v2.7：帧率上限的「节奏时钟」（高刷屏 120/144Hz 上不再因 rAF 抖动多跳帧）
let contextLost = false; // v2.9：WebGL 上下文丢失（显存不足 / 驱动重置）容错
let hudAcc = 0, autoAcc = 0, ambAcc = 0;
let fpsFrames = 0, fpsT = 0, lowStreak = 0, lowWarned = false, lastFps = 0;
// v1.7 自适应画质（仅「自动」模式）：连续两个 0.6s 窗口低于阈值 → 自动降一档；长时间高于阈值 → 自动升回
// v2.0：刚启动 / 刚切档后先给 4 秒宽限期（避开着色器编译、缓冲重建的抖动）；降档后 45 秒内不再自动升回，
// 若升回后 25 秒内又被迫降档（说明这档撑不住）则冷却 120 秒，杜绝高/中两档来回跳的「乒乓」现象
const PERF_NAMES = { auto: '自动', minimal: '极简', low: '低', medium: '中', high: '高', ultra: '极致' };
// v2.5：宽限期从 4 秒缩短到 2.6 秒（着色器已在启动时预热，进图后很快就能测出真实帧率），
// 严重卡顿（< 24 帧）单个窗口就直接降档，不再等满两个窗口；最低档「极简」仍撑不住时继续降渲染分辨率
const AUTO_GRACE_S = 2.6, AUTO_UP_HOLD_S = 45, AUTO_FLAP_HOLD_S = 120;
let autoBad = 0, autoGood = 0, autoCool = 0, autoFloorWarned = false, autoResToastAt = -1e9;
let autoGrace = AUTO_GRACE_S, autoUpHold = 0, autoUpAt = -1e9;
// v2.5：单帧超长（> 300ms，例如点「月底」快进、读档、导入、切换画质时主线程被占住）会污染帧率采样，
// 不能因此误判成「显卡撑不住」而自动降档：含长帧的窗口连续出现不到 3 次时直接跳过，不计入升降档
let hitchSeen = false, hitchWins = 0;

function frame() {
  requestAnimationFrame(frame);
  // v2.9：页面隐藏时暂停模拟与渲染（省电、避免后台回来时时间跳一大截）；WebGL 上下文丢失期间直接跳过，等 restored 后恢复
  if (document.hidden) { lastFrame = performance.now(); return; }
  if (contextLost) { lastFrame = performance.now(); return; }
  const now = performance.now();
  // 帧率上限（v2.7 重做）：用累积节奏时钟 nextRenderAt，而不是「距上一帧不足间隔就跳过」——
  // 后者在 120/144Hz 高刷屏上 rAF 间隔天然抖动，动辄多跳一帧，设 60 上限实际只有 40 帧且节奏不匀。
  if (fpsCap > 0) {
    const iv = 1000 / fpsCap;
    if (nextRenderAt === 0) nextRenderAt = now + iv;
    if (now < nextRenderAt - 1.5) return;
    nextRenderAt += iv;
    if (nextRenderAt < now - iv) nextRenderAt = now + iv;  // 长卡顿后重新对齐，不追帧
  } else nextRenderAt = 0;
  window.__skylinesFrame = (window.__skylinesFrame || 0) + 1;
  const rawDt = Math.max(0.0005, (now - lastFrame) / 1000);
  const dt = Math.min(rawDt, 0.1);
  lastFrame = now;

  simStep(state, dt);
  // v3.1：对外高速接通判定（内部按 roadCount 门控，几乎零开销）；首次打通发奖励 + toast
  try { checkExternal(state); } catch (_) {}
  // v2.8：市长挑战每日判定（达成目标即通关，超时则失败）
  if (state.challenge && state.day !== challengeCheckDay) { challengeCheckDay = state.day; evalChallengeNow(); }

  // 读档 / 导入 / 撤销 / 新游戏后（环境数组未生成时）立即补算一次污染 / 噪音 / 地价
  if (!state.land) { try { updateEnvironment(state); } catch (_) {} }
  // v2.6：还没诊断过「规划区为什么没长楼」时补算一次（读档后第一帧提醒条就能出来）
  if (!state.diag) { try { state.diag = growthDiag(state); } catch (_) {} }

  // v2.3：读档后重建地面 / 地形改造节流刷新（地形叠层变化 → 重刷顶点高度、颜色与法线，并更新树）
  if (state.terrainReloaded) {
    state.terrainReloaded = false; state.dirtyTerrain = false; terrainBox = null;
    view.refreshTerrain();
    view.syncTrees(state);
    view.syncFerries(state);
    if (view.syncUnlock) view.syncUnlock(state, tool === 'expand');
  }
  if (state.dirtyTerrain && now - lastTerrainRefresh > 280) {
    lastTerrainRefresh = now;
    if (terrainBox) view.refreshTerrain(terrainBox[0] - 1, terrainBox[1] - 1, terrainBox[2] + 1, terrainBox[3] + 1);
    else view.refreshTerrain();
    terrainBox = null;
    state.dirtyTerrain = false;
    view.syncTrees(state);
  }

  const roadsDirty = state.dirtyRoads, zonesDirty = state.dirtyZones, bDirty = state.dirtyBuildings;
  if (roadsDirty) { view.syncRoads(state); state.dirtyRoads = false; }
  if (zonesDirty) { view.syncZones(state); state.dirtyZones = false; }
  if (bDirty) { view.syncBuildings(state); view.syncUtilities(state); state.dirtyBuildings = false; }
  if (roadsDirty || zonesDirty || bDirty) {
    view.syncTrees(state);
  }
  // v2.3：渡轮航线变化（或码头 / 道路变化）时重建船只
  const fsig = (state.ferryRoutes || []).map((r) => `${r[0].x},${r[0].z}>${r[1].x},${r[1].z}`).join('|');
  if (fsig !== lastFerrySig || bDirty || roadsDirty) {
    lastFerrySig = fsig;
    view.syncFerries(state);
  }
  // v2.4：地铁线路变化时重建线路 / 站台 / 列车
  const msig = (state.metroRoutes || []).map((r) => `${r.a.x},${r.a.z}>${r.b.x},${r.b.z}`).join('|');
  if (msig !== lastMetroSig || bDirty) {
    lastMetroSig = msig;
    view.syncMetro(state);
  }

  view.updateCars(dt, state);
  view.updatePeds(dt, state);
  if (view.updateMetro) view.updateMetro(dt);
  updateCameraPan(dt);
  if (!camMode) view.controls.update();
  try { view.renderer.info.reset(); } catch (_) {}
  view.updateEnv(state, dt);
  view.render();
  // v4.0：高速指引箭头 / 市民气泡 / 延时摄影 / 性能诊断面板
  try { updateV4Ui(dt, now); } catch (_) {}
  // v5.0：电影镜头 / 小地图 / 消防与清障派车 / 除雪车 / 每日挑战结算 / 面板刷新
  try { updateV5Frame(dt, now); } catch (_) {}
  // v4.0：雷暴闪电 → 远雷音效（低通噪声，不刺耳）
  if (view.consumeLightning) { try { if (view.consumeLightning() > 0) audio.playThunder(); } catch (_) {} }

  // 帧率监测（不显示在界面上）：自动模式下按帧率自动升降档；已到最低档仍低于 24 FPS 才提示手动处理
  if (!document.hidden) {
    fpsFrames++; fpsT += rawDt;
    if (rawDt > 0.3) hitchSeen = true;
    if (autoCool > 0) autoCool -= rawDt;
    if (autoUpHold > 0) autoUpHold -= rawDt;
    if (autoGrace > 0) autoGrace -= rawDt;
    if (fpsT >= 0.6) {
      const fps = fpsFrames / fpsT;
      lastFps = fps;
      fpsFrames = 0; fpsT = 0;
      const hitch = hitchSeen; hitchSeen = false;
      if (hitch) hitchWins++; else hitchWins = 0;
      const contaminated = hitch && hitchWins < 3; // 偶发长帧（不是持续低帧）→ 这个窗口的帧率不作数
      // 设了帧率上限时，阈值跟着上限走（例如 30 帧上限下 28 帧算「充足」，不应反复升降档）
      const lowTh = fpsCap > 0 ? Math.min(38, fpsCap * 0.62) : 38;
      const highTh = fpsCap > 0 ? Math.min(56, fpsCap * 0.93) : 56;
      if (contaminated) { autoBad = 0; autoGood = 0; }
      else if (qualityPref === 'auto' && autoGrace <= 0) {
        if (autoCool <= 0) {
          if (fps < lowTh) {
            autoBad++; autoGood = 0;
            const severe = fps < 24; // 严重卡顿：一个窗口就降，不等第二个
            if (autoBad >= (severe ? 1 : 2)) {
              autoBad = 0;
              const r = view.autoStep(1);
              if (r) {
                // 刚升回不到 25 秒又撑不住 → 这一档明显不合适，拉长冷却；否则普通冷却
                const wasFlap = performance.now() - autoUpAt < 25000;
                autoUpHold = wasFlap ? AUTO_FLAP_HOLD_S : AUTO_UP_HOLD_S;
                autoCool = severe ? 1.0 : 2.2; lowStreak = 0; autoGrace = severe ? 0.7 : 1.4;
                hud.toast(`帧率偏低，已自动把画质降到「${PERF_NAMES[r]}」`, 2600);
              } else if (view.autoRes) {
                // 已在最低档「极简」：继续按 ×0.85 降低渲染分辨率，直到帧率恢复或触底
                const prNow = view.autoRes(1);
                if (prNow) {
                  autoCool = severe ? 1.0 : 1.6; autoGrace = 0.6;
                  if (performance.now() - autoResToastAt > 20000) {
                    autoResToastAt = performance.now();
                    hud.toast(`帧率仍然偏低，已自动把渲染分辨率降到 ${Math.round(prNow * 100)}%`, 2400);
                  }
                }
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
              } else if (view.autoRes && view.renderInfo && view.renderInfo.resScale < 1) {
                // 已在最高可用档：把之前为保帧率压低的渲染分辨率逐步升回去
                const prUp = view.autoRes(-1);
                if (prUp) { autoCool = 4; autoGrace = 1.6; autoUpAt = performance.now(); }
              }
            }
          } else { autoBad = 0; autoGood = 0; }
        }
      }
      if (fps < 24 && !contaminated) {
        lowStreak++;
        if (lowStreak >= 5 && !lowWarned) {
          lowWarned = true;
          if (qualityPref === 'auto') hud.toast('当前帧率偏低，仍在自动降低画质 / 分辨率…', 2600);
          else hud.toast('帧率仍然偏低：可在「☰ 菜单」把画质调到「低 / 极简」，或检查浏览器的「图形加速」是否已开启', 3600);
        }
      } else lowStreak = 0;
    }
  }

  if (state.lastEvent && state.lastEvent.day !== lastEventShown) {
    lastEventShown = state.lastEvent.day;
    hud.toast(state.lastEvent.text, 3200);
    // v5.0：城市播报电台（里程碑 / 灾害预警 / 任务完成 / 收费站与边贸收入）
    if (state.lastEventKind === 'quest' || state.lastEventKind === 'ext' || state.lastEvent.event || String(state.lastEvent.text || '').includes('里程碑') || String(state.lastEvent.text || '').includes('边贸') || String(state.lastEvent.text || '').includes('收费站')) radioSpeak(state.lastEvent.text);
    // v1.8：事件 / 任务完成时给一点声音反馈
    if (state.lastEventKind === 'quest') audio.playSuccess();
    else if (state.lastEventKind === 'ext') {
      // v4.0：打通外部城市 —— 热烈和弦 + 高速末端烟花
      audio.playExtConnect();
      try {
        const stubs = (state.external && state.external.stubs) || [];
        for (const st of stubs) {
          if (st.connected && st.end) {
            const wx = (st.end[0] + 0.5) * CELL - WORLD / 2, wz = (st.end[1] + 0.5) * CELL - WORLD / 2;
            view.celebrate(wx, wz, 26);
            setTimeout(() => { try { view.celebrate(wx + 14, wz - 8, 34); } catch (_) {} }, 520);
            break;
          }
        }
      } catch (_) {}
    }
    else if (state.lastEvent.event) audio.playAlert();
    else if (String(state.lastEvent.text || '').includes('里程碑')) {
      audio.playCash();
      try {
        const tx = view.controls.target.x, tz = view.controls.target.z;
        view.celebrate(tx, tz, 40);
        setTimeout(() => { try { view.celebrate(tx + 22, tz + 12, 46); } catch (_) {} }, 450);
      } catch (_) {}
    }
  }

  hudAcc += dt;
  if (hudAcc >= 0.15) {
    hudAcc = 0; hud.update(state, tool);
    // v2.7：建筑详情卡开着时顺手刷新（人口 / 覆盖 / 等级可能刚变）
    if (infoSel && now - infoRefreshAt > 400) {
      infoRefreshAt = now;
      const inf = buildInfoAt(infoSel.x, infoSel.z);
      if (inf) hud.showBuildingInfo(inf); else { infoSel = null; hud.hideBuildingInfo(); }
    }
  }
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
    const hadCtrl = !!navigator.serviceWorker.controller;
    let reloaded = false;
    // v2.9：新版本发布后自动提示并刷新（首次安装时 hadCtrl=false，不会误刷新）
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadCtrl || reloaded) return;
      reloaded = true;
      if (hud) hud.toast('✨ 检测到新版本，正在刷新更新…', 2200);
      setTimeout(() => { try { location.reload(); } catch (_) {} }, 900);
    });
    navigator.serviceWorker.register('./sw.js', { scope: './' }).then((reg) => {
      const check = () => {
        try { reg.update(); } catch (_) {}
        const nw = reg.installing || reg.waiting;
        if (nw && hadCtrl) {
          if (hud) hud.toast('✨ 发现新版本，正在后台下载更新…', 2600);
        }
      };
      if (reg.waiting && hadCtrl && hud) hud.toast('✨ 新版本已就绪，刷新页面即可使用最新版本', 4200);
      reg.addEventListener('updatefound', () => {
        const nw = reg.installing;
        if (!nw) return;
        nw.addEventListener('statechange', () => {
          if (nw.state === 'installed' && hadCtrl && hud) hud.toast('✨ 新版本已下载，即将自动刷新更新…', 2400);
        });
      });
      // 回到前台 / 每 30 分钟检查一次更新
      document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
      setInterval(check, 30 * 60 * 1000);
    }).catch(() => {});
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
    // v2.7：首屏拆包——渲染层（含 three.js）按需动态加载
    setLd(0.16, '正在加载渲染引擎…');
    const { createView } = await import('./render/view.js');
    view = createView(document.getElementById('viewport'));
    canvas = view.renderer.domElement;
    // v4.0：Draw call / 三角形按整帧累计（性能诊断面板用），每帧 render 前手动 reset
    try { view.renderer.info.autoReset = false; } catch (_) {}
    // v2.9：WebGL 上下文丢失容错（防止显存紧张 / 驱动重置后整页黑屏卡死）
    canvas.addEventListener('webglcontextlost', (e) => {
      try { e.preventDefault(); } catch (_) {}
      contextLost = true;
      if (hud) hud.toast('⚠️ 渲染上下文丢失（显存不足或驱动重置），正在等待显卡恢复…若长时间无反应请刷新页面', 6000);
    }, false);
    canvas.addEventListener('webglcontextrestored', () => {
      contextLost = false;
      lastFrame = performance.now(); nextRenderAt = 0;
      try { resyncAll(); } catch (_) {}
      if (hud) hud.toast('✅ 渲染已恢复', 2400);
    }, false);
    applyA11y();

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
    if (view.setTheme) view.setTheme(themePref);
    view.controls.mouseButtons.LEFT = MOUSE_ROTATE;
    view.controls.touches.ONE = touchPanUI() ? TOUCH_PAN : null;
    view.controls.touches.TWO = TOUCH_DOLLY_ROTATE;
    view.warmup();
    // v2.5：识别到浏览器在用 CPU 软件渲染（未开图形加速 / 远程桌面）时明确告诉用户原因，否则极简档也会很卡却不知道为什么
    if (savedPerf === 'auto' && view.hw && view.hw.level === 'minimal') {
      setTimeout(() => hud.toast('⚠️ 未检测到显卡加速（浏览器正在用 CPU 软件渲染），画面会非常卡。请在 Edge「设置 → 系统和性能」里打开「使用图形加速」并重启浏览器', 7000), 1500);
    }

    setLd(0.9, '正在载入存档…');
    await nextFrame();
    if (hasLocal() && loadLocal(state)) {
      const note = consumeLoadNote();
      // v6.0：存档可能记录了其它地图预设 → 重建河道 / 地面
      if (view && view.rebuildMapVisuals) { try { view.rebuildMapVisuals(); } catch (_) {} }
      if (note) setTimeout(() => hud.toast('🛟 ' + note + '（原存档已损坏，已自动恢复快照）', 5200), 500);
      else setTimeout(() => hud.toast('已载入上次的进度'), 500);
    }
    bindCanvasEvents();
    bindDvTip();
    // v6.0：UI 缩放 / 工具栏自定义排序（长按拖动）/ 覆盖圈图层初始关闭
    try { ensureV6(state); applyUiScale(); applyToolbarOrder(); bindToolbarDrag(); applyCoverage(null); } catch (_) {}
    view.syncBusRoutes(state);
    syncUiRuntime();
    applyVolumes(false);
    setupPowerSave();
    updateLandHint();
    try { new ResizeObserver(measureDock).observe(document.getElementById('toolbar')); } catch (_) {}
    try { new ResizeObserver(measureDock).observe(document.getElementById('right-top')); } catch (_) {}
    let rzRaf = 0;
    window.addEventListener('resize', () => {
      cancelAnimationFrame(rzRaf);
      rzRaf = requestAnimationFrame(() => { if (uiPref() === 'auto') applyUiMode(); updateLandHint(); measureDock(); });
    });
    window.addEventListener('orientationchange', () => setTimeout(() => { updateLandHint(); measureDock(); }, 250));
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