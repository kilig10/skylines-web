import { N, isBankCell, terrainMap, PLANT_SPECS, ECO, clamp, isElevType, isGroundType, ROAD_INFO, isTunnelType, BUS_ROUTE_COLORS, MAX_BUS_ROUTES, MAX_ROUTE_STOPS, TILES, TILE, terraRaw, terraSetAll, terraReset, getActiveMapId, setActiveMap } from './config.js';
import { rebuildBGrid, recountRoads, computeStats, underRoad } from './city.js';
import { updateTraffic } from './traffic.js';
import { updateFerryRoutes, updateMetroRoutes } from './sim.js';
import { ensureV6 } from './v6.js';

const KEY = 'skylines-web-autosave-v1';
export const SLOTS = 5;
const slotKey = (n) => `skylines-web-slot-${n}`;
// ---- v2.9 存档安全：schemaVersion + 自动快照 3 份轮转 + 坏档自动回退 ----
export const SCHEMA_VERSION = 2;
export const SNAPS = 5; // v6.0：自动快照从 3 份扩到 5 份，可回滚到任意一份
const SNAP_KEY = (i) => `skylines-web-snap-${i}`;
const SNAP_IDX = 'skylines-web-snap-idx';
let lastLoadNote = '';
export function consumeLoadNote() { const n = lastLoadNote; lastLoadNote = ''; return n; }
export function listSnaps() {
  const out = [];
  for (let i = 0; i < SNAPS; i++) {
    try {
      const raw = localStorage.getItem(SNAP_KEY(i));
      if (!raw) { out.push(null); continue; }
      const o = JSON.parse(raw);
      const d = o && o.data;
      out.push(d ? { i, t: o.t || 0, schemaVersion: o.schemaVersion || 1, day: d.day || 0, pop: Math.round(d.pop || 0), money: Math.round(d.money || 0) } : null);
    } catch (_) { out.push(null); }
  }
  return out;
}
export function restoreSnap(s, i) {
  try {
    const raw = localStorage.getItem(SNAP_KEY(i));
    if (!raw) return false;
    const o = JSON.parse(raw);
    if (!o || !o.data) return false;
    applyData(s, o.data);
    lastLoadNote = `已回滚到自动快照 #${i + 1}（第 ${o.data.day || 0} 天）`;
    return true;
  } catch (e) { return false; }
}
function restoreFromSnaps(s) {
  const cand = [];
  for (let i = 0; i < SNAPS; i++) {
    try {
      const raw = localStorage.getItem(SNAP_KEY(i));
      if (!raw) continue;
      const o = JSON.parse(raw);
      if (o && o.data) cand.push({ i, t: o.t || 0, data: o.data });
    } catch (_) {}
  }
  cand.sort((a, b) => b.t - a.t);
  for (const c of cand) {
    try {
      applyData(s, c.data);
      lastLoadNote = `主存档损坏，已自动回退到快照 #${c.i + 1}（第 ${c.data.day || 0} 天）`;
      return c;
    } catch (_) {}
  }
  return null;
}

// ---- v2.2 存档压缩：roads / zones 每张 25 万格的数组按「值 + 连续个数(≤255)」做游程编码再转 base64 ----
// 空地图的 zones 从 50 万字符压到 ~2.6KB，城市存档一般也只有几 KB~几十 KB，localStorage 5MB 配额足够放下自动存档 + 5 个手动槽。
export function rleEnc(arr) {
  let bin = '';
  const n = arr.length;
  let i = 0;
  const buf = [];
  while (i < n) {
    const v = arr[i];
    let c = 1;
    while (i + c < n && arr[i + c] === v && c < 255) c++;
    buf.push(v & 255, c);
    i += c;
  }
  // 分块拼接，避免超长参数栈溢出
  const CH = 0x8000;
  for (let k = 0; k < buf.length; k += CH) bin += String.fromCharCode.apply(null, buf.slice(k, k + CH));
  return 'r1:' + btoa(bin);
}
export function rleDec(str) {
  if (typeof str !== 'string' || str.slice(0, 3) !== 'r1:') return null;
  const bin = atob(str.slice(3));
  const out = new Uint8Array(N * N);
  let p = 0;
  for (let k = 0; k + 1 < bin.length; k += 2) {
    const v = bin.charCodeAt(k), c = bin.charCodeAt(k + 1);
    for (let j = 0; j < c && p < out.length; j++) out[p++] = v;
  }
  return out.subarray(0, p);
}

export function serialize(s) {
  return {
    v: 1,
    schemaVersion: SCHEMA_VERSION,
    savedAt: Date.now(),
    difficulty: s.difficulty || 'normal',
    size: N, // v2.2：写明地图尺寸，读取时按尺寸自动迁移旧存档（96 / 144 → 500）
    enc: 'rle',
    roads: rleEnc(s.roads),
    zones: rleEnc(s.zones),
    // ---- v2.3 ----
    under: { ...(s.under || {}) },             // 高架立交：被高架压住的地面路
    terra: rleEnc(terraRaw()),                 // 地形改造叠层（128 = 原样）
    unlocked: Array.from(s.unlocked || [], (v, i) => (v ? i : -1)).filter((i) => i >= 0), // 已解锁区块编号
    loan: { amount: (s.loan && s.loan.amount) || 0 },
    policies: { busSub: false, indLimit: false, congFee: false, ecoZone: false, quakeProof: false, oddEven: false, wasteSort: false, nightLight: false, extToll: false, renew: false, ...(s.policies || {}) },
    // v4.0：对外 / 货运 / 访客长期统计
    cargoDelivered: s.cargoDelivered || 0,
    extVisitorsPeak: s.extVisitorsPeak || 0,
    commuteAvgMin: s.commuteAvgMin || 0,
    // v5.0：ETC 等升级标记 / 自定义难度参数 / 工厂原料库存
    v5flags: { ...(s.v5flags || {}) },
    custom: s.custom ? { ...s.custom } : null,
    rawStock: s.rawStock || 0,
    mapId: getActiveMapId(), // v6.0：地图预设（valley/coast/basin/delta/canyon/archipelago）
    v6: s.v6 ? JSON.parse(JSON.stringify(s.v6)) : null, // v6.0：街区政策 / 法令 / 债券 / 订单 / 保险 / 顾问 / 评级
    // ---- v2.8 ----
    budgetAdj: { health: 100, edu: 100, fire: 100, police: 100, park: 100, ...(s.budgetAdj || {}) },
    challenge: s.challenge ? { ...s.challenge } : null,
    // ---- v2.4 ----
    indSpec: { ...(s.indSpec || {}) },   // 工业区产业细分 { 格号: id }
    ach: s.ach || [],                    // 已解锁成就
    terraCount: s.terraCount || 0,       // 地形改造次数
    buildings: s.buildings.map((b) => ({ ...b })),
    plants: (s.plants || []).map((p) => ({ x: p.x, z: p.z, spec: p.spec })),
    taxes: { ...s.taxes },
    money: s.money,
    day: s.day,
    pop: s.pop,
    jobsFilled: s.jobsFilled,
    demand: { ...s.demand },
    happiness: s.happiness,
    speed: s.speed,
    paused: s.paused,
    maxPop: s.maxPop || 0,
    milestones: s.milestones || [],
    ledger: s.ledger || [],
    budget: s.budget || null,
    // v1.8 新增
    quests: s.quests || [],
    questHidden: !!s.questHidden,
    busRoutes: (s.busRoutes || []).map((r) => ({ stops: r.stops.map((p) => [p[0], p[1]]) })),
    busExtra: { ...(s.busExtra || {}) },   // v2.8：各条公交线加开班次档位
    activeEvents: (s.activeEvents || []).map((e) => ({ ...e })),
    eventCooldown: s.eventCooldown || 0,
    // v3.1：对外城际高速（路线 / 是否已打通 / 是否已发奖励）
    external: (s.external && s.external.version === 1 && Array.isArray(s.external.stubs))
      ? { version: 1, stubs: s.external.stubs.map((st) => ({ id: st.id, name: st.name, cells: st.cells, entry: st.entry, end: st.end, connected: !!st.connected })), connected: !!s.external.connected, rewarded: !!s.external.rewarded, connDay: s.external.connDay || null, reward: s.external.reward || 0 }
      : null,
  };
}

function normRoutes(data, roads, off = 0) {
  const out = [];
  const oldN = N - off * 2; // 迁移旧存档时站点坐标仍是旧网格，需要平移 off 格
  if (!Array.isArray(data)) return out;
  for (const r of data) {
    if (!Array.isArray(r && r.stops)) continue;
    const stops = [];
    for (const p of r.stops) {
      if (!Array.isArray(p)) continue;
      const ox = p[0] | 0, oz = p[1] | 0;
      if (ox < 0 || oz < 0 || ox >= oldN || oz >= oldN) continue;
      const x = ox + off, z = oz + off;
      if (x >= 0 && z >= 0 && x < N && z < N && isGroundType(roads[z * N + x])) stops.push([x, z]);
      if (stops.length >= MAX_ROUTE_STOPS) break;
    }
    if (stops.length >= 2) out.push({ stops, color: BUS_ROUTE_COLORS[out.length % BUS_ROUTE_COLORS.length] });
    if (out.length >= MAX_BUS_ROUTES) break;
  }
  return out;
}

function normPlant(p) {
  if (!p || !Number.isInteger(p.x) || !Number.isInteger(p.z)) return null;
  // 旧版存档：{kind:'power'|'water'} → 换成对应的 1 级设施 spec
  let spec = p.spec;
  if (!spec) spec = p.kind === 'power' ? 'power1' : p.kind === 'water' ? 'water1' : null;
  if (!spec || !PLANT_SPECS[spec]) return null;
  return { x: p.x, z: p.z, spec };
}

export function applyData(s, data) {
  if (!data || data.v !== 1) throw new Error('存档格式不兼容');
  const total = N * N;
  // ---- v2.1 旧存档迁移：96×96 地图 → 128×128 地图 ----
  // 旧地图居中嵌入新地图（两侧各多出 16 格）；由于世界坐标以地图中心为原点，旧的道路 / 建筑 / 设施 / 河流位置
  // 在迁移后分毫不差（x' = x + 16, z' = z + 16），新增的湖泊和山丘全部在旧地图范围之外，不会冲突。
  let roadsRaw = typeof data.roads === 'string' ? rleDec(data.roads) : Array.isArray(data.roads) ? data.roads : null;
  let zonesRaw = typeof data.zones === 'string' ? rleDec(data.zones) : Array.isArray(data.zones) ? data.zones : [];
  if (!roadsRaw || !roadsRaw.length) throw new Error('道路数据损坏');
  if (!zonesRaw || !zonesRaw.length) zonesRaw = [];
  let off = 0, oldN = N;
  if (roadsRaw.length !== total) {
    oldN = Math.round(Math.sqrt(roadsRaw.length));
    if (oldN * oldN !== roadsRaw.length || oldN > N || (N - oldN) % 2 !== 0) throw new Error('存档地图尺寸不兼容');
    off = (N - oldN) >> 1;
    const up = (arr, def = 0) => {
      const out = new Array(total).fill(def);
      for (let z = 0; z < oldN; z++) for (let x = 0; x < oldN; x++) out[(z + off) * N + (x + off)] = arr[z * oldN + x] ?? def;
      return out;
    };
    roadsRaw = up(roadsRaw);
    zonesRaw = up(zonesRaw, 0);
  }
  const inOld = (x, z) => Number.isInteger(x) && Number.isInteger(z) && x >= 0 && z >= 0 && x < oldN && z < oldN;
  const roads = Uint8Array.from(roadsRaw, (v) => (v >= 0 && v <= 13 && ROAD_INFO[v] ? v : 0));
  // ---- v2.3 地形叠层：先恢复（后面清岸坡/水域逻辑依赖最新地貌）；旧存档没有该字段 → 归零 ----
  // v6.0：先切到存档记录的地图预设（terra 叠层是在那张地图上改的）
  {
    const mid = (typeof data.mapId === 'string') ? data.mapId : 'valley';
    if (mid !== getActiveMapId()) { try { setActiveMap(mid); } catch (_) {} }
  }
  {
    const tr = typeof data.terra === 'string' ? rleDec(data.terra) : null;
    if (tr && tr.length === total) terraSetAll(tr); else terraReset();
  }
  // ---- v2.3 高架立交 under 层：旧存档没有 → 空表；迁移旧网格时键号按偏移平移 ----
  {
    const u = (data.under && typeof data.under === 'object') ? data.under : {};
    const nu = {};
    for (const k of Object.keys(u)) {
      const oi = parseInt(k, 10);
      if (!Number.isFinite(oi) || oi < 0 || oi >= oldN * oldN) continue;
      const ox = oi % oldN, oz = (oi / oldN) | 0;
      const t = u[k] | 0;
      if (!isGroundType(t)) continue;
      const ni = (oz + off) * N + (ox + off);
      if (isElevType(roads[ni])) nu[ni] = t;
    }
    s.under = nu;
  }
  s.roads.set(roads);
  s.zones.set(Uint8Array.from(zonesRaw, (v) => (v >= 0 && v <= 12 ? v : 0)));
  // v2.4 工业产业细分（旧存档没有 → 空表；迁移旧网格时键号按偏移平移）
  {
    const sp = (data.indSpec && typeof data.indSpec === 'object') ? data.indSpec : {};
    const nsp = {};
    for (const k of Object.keys(sp)) {
      const oi = parseInt(k, 10);
      if (!Number.isFinite(oi) || oi < 0 || oi >= oldN * oldN) continue;
      const ox = oi % oldN, oz = (oi / oldN) | 0;
      const v = sp[k] | 0;
      if (v <= 0 || v > 4) continue;
      const ni = (oz + off) * N + (ox + off);
      if (s.zones[ni] >= 7 && s.zones[ni] <= 9) nsp[ni] = v;
    }
    s.indSpec = nsp;
  }
  // ---- v2.3 区域解锁：旧存档没有该字段 → 默认全图已解锁（不破坏之前的大地图城市） ----
  {
    const un = new Uint8Array(TILES * TILES);
    if (Array.isArray(data.unlocked)) {
      for (const t of data.unlocked) if (Number.isInteger(t) && t >= 0 && t < TILES * TILES) un[t] = 1;
    } else un.fill(1);
    s.unlocked = un;
  }
  s.loan = { amount: clamp(Number((data.loan && data.loan.amount) || 0), 0, 200000) };
  s.policies = { busSub: false, indLimit: false, congFee: false, ecoZone: false, quakeProof: false, oddEven: false, wasteSort: false, nightLight: false, extToll: false, renew: false, ...(data.policies && typeof data.policies === 'object' ? data.policies : {}) };
  s.cargoDelivered = Number(data.cargoDelivered) || 0;
  s.extVisitorsPeak = Number(data.extVisitorsPeak) || 0;
  s.commuteAvgMin = Number(data.commuteAvgMin) || 0;
  // v5.0：ETC 等升级标记 / 自定义难度参数 / 原料库存
  s.v5flags = (data.v5flags && typeof data.v5flags === 'object') ? { etc: !!data.v5flags.etc } : { etc: false };
  s.custom = (data.custom && typeof data.custom === 'object') ? { ...data.custom } : null;
  s.rawStock = Number(data.rawStock) || 0;
  // v6.0：街区政策 / 法令 / 债券 / 订单 / 保险等（旧存档给默认值）
  delete s.v6;
  s._v6FlipSet = null;
  if (data.v6 && typeof data.v6 === 'object') {
    s.v6 = JSON.parse(JSON.stringify(data.v6));
    ensureV6(s);
    s._v6FlipSet = new Set(s.v6.flipped || []);
  } else {
    ensureV6(s);
  }
  s.v6._lastEvLoss = 0;
  s.accidents = []; s.recoveryUntil = 0; s.raw = null; s.society = null; s.tourism = null; s.commute = null; s.rail = null; s.raw = null;
  s.weatherPower = 1; s.eventWarn = null; s._evLoss = 0; s._freight = null; s._extCellSet = null;
  s.difficulty = ['easy', 'normal', 'hard', 'custom'].includes(data.difficulty) ? data.difficulty : 'normal';
  s.ach = Array.isArray(data.ach) ? data.ach.slice() : [];
  // v2.8：预算拨款 / 市长挑战（旧存档给默认值）；四季与天气缓存清零，下一帧重算
  s.budgetAdj = { health: 100, edu: 100, fire: 100, police: 100, park: 100 };
  if (data.budgetAdj && typeof data.budgetAdj === 'object') {
    for (const k of Object.keys(s.budgetAdj)) {
      const v = Number(data.budgetAdj[k]);
      if (Number.isFinite(v)) s.budgetAdj[k] = clamp(Math.round(v / 5) * 5, 50, 150);
    }
  }
  s.challenge = (data.challenge && typeof data.challenge.id === 'string' && Number.isFinite(data.challenge.deadline))
    ? { id: data.challenge.id, startDay: Number(data.challenge.startDay) || 0, deadline: Number(data.challenge.deadline) || 120, done: !!data.challenge.done, failed: !!data.challenge.failed, stars: Number(data.challenge.stars) || 0 }
    : null;
  s._seasonPowerMul = 1; s.weatherSlow = 1; s.weather = 'clear'; s.busStats = null; s.busCrowded = 0; s.metroTransfers = 0;
  s.terraCount = Number(data.terraCount) || 0;
  s.reliefFor = -1;
  s.floodLvl = 0;
  s.wind = { x: 1, z: 0, deg: 0 };
  s.buildings = (data.buildings || [])
    .filter((b) => b && inOld(b.x, b.z))
    .map((b) => ({ dens: 1, ...b, x: b.x + off, z: b.z + off }));
  s.plants = (data.plants || []).filter((p) => p && inOld(p.x, p.z)).map((p) => normPlant({ ...p, x: p.x + off, z: p.z + off })).filter(Boolean);
  const t = data.taxes || {};
  s.taxes = {
    r: clamp(Number.isFinite(t.r) ? t.r : ECO.baseTax, 0, ECO.maxTax),
    c: clamp(Number.isFinite(t.c) ? t.c : ECO.baseTax, 0, ECO.maxTax),
    i: clamp(Number.isFinite(t.i) ? t.i : ECO.baseTax, 0, ECO.maxTax),
  };
  // 河岸 / 河湖面 / 山坡上不能有普通道路、规划、建筑、设施（旧存档可能落在新增水域或山体上）：清掉
  // v2.2：25 万格逐格做椭圆判定太慢，直接查静态地貌缓存（水深 / 山高）
  const TM = terrainMap();
  for (let z = 0; z < N; z++) {
    for (let x = 0; x < N; x++) {
      const i = z * N + x;
      if (TM.depth[i] <= 0.02 && TM.hill[i] <= 0.6) { continue; }
      if (s.roads[i] && !isElevType(s.roads[i]) && !isTunnelType(s.roads[i])) s.roads[i] = 0; // 高架桥与隧道允许跨河 / 穿山
      if (s.roads[i] && isElevType(s.roads[i]) && s.under && s.under[i] && isElevType(s.roads[i])) {
        // 桥下的地面路落在新增水域 / 山坡上：去掉，只保留高架
        const ut = s.under[i];
        if (isElevType(s.roads[i])) delete s.under[i];
      }
      if (!isElevType(s.roads[i])) s.zones[i] = 0;
    }
  }
  s.buildings = s.buildings.filter((b) => !isBankCell(b.x, b.z) && !isGroundType(s.roads[b.z * N + b.x]));
  s.plants = s.plants.filter((p) => !isBankCell(p.x, p.z) && !s.roads[p.z * N + p.x]);
  s.money = Number(data.money) || 0;
  s.day = Number(data.day) || 0;
  s.pop = Number(data.pop) || 0;
  s.jobsFilled = Number(data.jobsFilled) || 0;
  s.demand = { r: 60, c: 45, i: 40, o: 10, ...(data.demand || {}) };
  s.happiness = Number(data.happiness) || 75;
  s.speed = data.speed || 1;
  s.paused = !!data.paused;
  s.maxPop = Number(data.maxPop) || Math.round(s.pop || 0);
  s.milestones = Array.isArray(data.milestones) ? data.milestones.slice() : [];
  s.ledger = Array.isArray(data.ledger) ? data.ledger.slice(-60) : [];
  s.budget = data.budget || null;
  s.lastEvent = null;
  // v1.8：新手引导 / 公交线路 / 随机事件（旧存档给默认值）
  s.quests = Array.isArray(data.quests) ? data.quests.slice() : [];
  s.questHidden = !!data.questHidden;
  s.busRoutes = normRoutes(data.busRoutes, s.roads, off).filter((r) => r.stops.every(([x, z]) => !isBankCell(x, z)));
  s.busRoutes.forEach((r, i) => { r.color = BUS_ROUTE_COLORS[i % BUS_ROUTE_COLORS.length]; });
  s.busExtra = (data.busExtra && typeof data.busExtra === 'object') ? { ...data.busExtra } : {};
  s.activeEvents = Array.isArray(data.activeEvents) ? data.activeEvents.filter((e) => e && typeof e.type === 'string' && Number.isFinite(e.until)) : [];
  s.eventCooldown = Number(data.eventCooldown) || 0;
  s.powerMul = 1; s.trafficMul = 1; s.eventHap = 0;
  recountRoads(s);
  rebuildBGrid(s);
  // v2.6：读档 / 导入后，路网稀疏索引、环境模拟的包围盒与地价底数全部作废，由下一帧重新计算
  s._roadList = null; s._tBuf = null; s._trafficCells = null;
  s.land = null; s.poll = null; s.noise = null; s._landBase = null; s._envBox = null; s._envBuf = null;
  s.diag = null;
  s.stats = computeStats(s);
  updateTraffic(s);
  try { updateFerryRoutes(s); } catch (_) { s.ferryRoutes = []; }
  try { updateMetroRoutes(s); } catch (_) { s.metroRoutes = []; }
  s.dirtyRoads = true;
  s.dirtyZones = true;
  s.dirtyBuildings = true;
  s.terrainReloaded = true; // 主循环据此重建地面 / 雪遮罩
  s._dayAcc = 0;
  // v3.1：对外高速（旧存档没有 → 置空，resyncAll → ensureExternal 会按当前地貌重新铺一条）
  if (data.external && data.external.version === 1 && Array.isArray(data.external.stubs) && data.external.stubs.length) {
    s.external = { version: 1, stubs: data.external.stubs, connected: !!data.external.connected, connStubs: 0, rewarded: !!data.external.rewarded, connDay: data.external.connDay || null, reward: data.external.reward || 0, _sig: -1 };
  } else s.external = null;
}

export function saveLocal(s) {
  try {
    const json = JSON.stringify(serialize(s));
    // v2.9：覆盖主存档前，把上一份完好的主存档轮转进 3 个快照位（配额不足 / 解析失败时静默跳过，不影响主存档）
    try {
      const prev = localStorage.getItem(KEY);
      if (prev && prev !== json) {
        const idx = (parseInt(localStorage.getItem(SNAP_IDX) || '0', 10) || 0) % SNAPS;
        localStorage.setItem(SNAP_KEY(idx), JSON.stringify({ t: Date.now(), schemaVersion: SCHEMA_VERSION, data: JSON.parse(prev) }));
        localStorage.setItem(SNAP_IDX, String((idx + 1) % SNAPS));
      }
    } catch (_) {}
    localStorage.setItem(KEY, json);
    return true;
  } catch (e) {
    return false;
  }
}

export function loadLocal(s) {
  lastLoadNote = '';
  let mainErr = null;
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      try { applyData(s, JSON.parse(raw)); return true; }
      catch (e) { mainErr = e; }
    }
  } catch (e) { mainErr = e; }
  // v2.9：主存档损坏 → 自动回退到最近一份可用快照
  const snap = restoreFromSnaps(s);
  if (snap) {
    try { localStorage.setItem(KEY, JSON.stringify(snap.data)); } catch (_) {}
    return true;
  }
  if (mainErr) { try { console.warn('[save] loadLocal failed:', mainErr && (mainErr.stack || mainErr.message || mainErr)); } catch (_) {} }
  return false;
}

export function hasLocal() {
  try { return !!localStorage.getItem(KEY); } catch (e) { return false; }
}

export function exportFile(s) {
  const blob = new Blob([JSON.stringify(serialize(s))], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const d = new Date();
  const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}_${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}`;
  a.href = url;
  a.download = `skylines-${stamp}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
// ---------------- 多存档槽（v1.8）：5 个手动槽位，互相独立，不影响自动存档 ----------------
export function slotInfo(n) {
  try {
    const raw = localStorage.getItem(slotKey(n));
    if (!raw) return null;
    const o = JSON.parse(raw);
    const d = o && o.data;
    if (!d || d.v !== 1) return null;
    return { n, savedAt: o.savedAt || 0, day: d.day || 0, pop: Math.round(d.pop || 0), money: Math.round(d.money || 0), maxPop: d.maxPop || 0, name: o.name || '', thumb: typeof o.thumb === 'string' ? o.thumb : '' };
  } catch (e) { return null; }
}
export function listSlots() {
  const out = [];
  for (let n = 1; n <= SLOTS; n++) out.push(slotInfo(n));
  return out;
}
export function saveSlot(n, s, thumb) {
  try {
    const d = serialize(s);
    const o = { savedAt: Date.now(), data: d };
    if (typeof thumb === 'string' && thumb.length < 60000) o.thumb = thumb;
    localStorage.setItem(slotKey(n), JSON.stringify(o));
    return true;
  } catch (e) { return false; }
}
export function loadSlot(n, s) {
  try {
    const raw = localStorage.getItem(slotKey(n));
    if (!raw) return false;
    const o = JSON.parse(raw);
    applyData(s, o.data);
    return true;
  } catch (e) { return false; }
}
export function deleteSlot(n) {
  try { localStorage.removeItem(slotKey(n)); return true; } catch (e) { return false; }
}
