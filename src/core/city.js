import {
  N, idx, inBounds, COST, START_MONEY, ZONE_R, ZONE_C, ZONE_I, ZONE_O, CAP_R, CAP_C, CAP_I, CAP_O, clamp,
  POWER_USE, WATER_USE, GARBAGE_USE, PLANT_SPECS, plantKind, isBankCell, isWaterCell, isHillCell,
  ROAD_INFO, DENS_INFO, codeType, codeDens, ECO, isOneWayType, isElevType, isGroundType,
  isTunnelType, isRoundType, TILES, START_TILES, tileOfCell, tileCost, DIFFICULTY, getActiveMapId,
} from './config.js';
import { updateTraffic } from './traffic.js';
import { getMapTrait } from './maps.js';

const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const COV_KINDS = ['garbage', 'fire', 'health', 'edu', 'police', 'park', 'bus'];
const NET_KINDS = ['power', 'water', 'sewage'];

// ---------------- v2.3 区域解锁 ----------------
export function tileUnlocked(s, tid) { return !!(s.unlocked && s.unlocked[tid]); }
export function isUnlocked(s, x, z) {
  if (!s.unlocked) return true;
  return !!s.unlocked[tileOfCell(x, z)];
}
export function unlockedTiles(s) {
  let c = 0;
  if (s.unlocked) for (let i = 0; i < s.unlocked.length; i++) if (s.unlocked[i]) c++;
  return c;
}
// 解锁区块：必须与已解锁区块四邻相邻；花费随已解锁数量上涨
export function unlockTile(s, tid) {
  if (!s.unlocked) s.unlocked = makeStartUnlocked();
  if (tid < 0 || tid >= TILES * TILES) return '区块不存在';
  if (s.unlocked[tid]) return '这块地已经解锁了';
  const tx = tid % TILES, tz = (tid / TILES) | 0;
  let adj = false;
  for (const [dx, dz] of DIRS) {
    const nx = tx + dx, nz = tz + dz;
    if (nx < 0 || nz < 0 || nx >= TILES || nz >= TILES) continue;
    if (s.unlocked[nz * TILES + nx]) { adj = true; break; }
  }
  if (!adj) return '只能解锁紧挨着已解锁区域的地块';
  const cost = tileCost(unlockedTiles(s));
  if (s.money < cost) return `资金不足（解锁这块地需要 ¥${cost.toLocaleString('zh-CN')}）`;
  s.money -= cost;
  s.unlocked[tid] = 1;
  s.stats = computeStats(s);
  return null;
}
export function makeStartUnlocked() {
  const u = new Uint8Array(TILES * TILES);
  for (const t of START_TILES) u[t] = 1;
  return u;
}

// ---------------- v2.3 高架立交：被高架压住的地面道路存在 s.under（稀疏表 { 格号: 道路类型 }） ----------------
export function underRoad(s, i) { return (s.under && s.under[i]) || 0; }
// 该格（不管在地面还是桥下）的地面道路类型
export function groundRoadAt(s, x, z) {
  if (!inBounds(x, z)) return 0;
  if (!s.roads.length) return 0;
  const i = idx(x, z);
  const t = s.roads[i];
  if (isGroundType(t)) return t;
  if (isElevType(t)) return (s.under && s.under[i]) || 0;
  if (isRoundType(t)) return t;
  return 0;
}

export function createState(difficulty = 'normal') {
  const diff = DIFFICULTY[difficulty] ? difficulty : 'normal';
  const s = {
    v: 1,
    difficulty: diff,              // v2.9：难度预设名（easy / normal / hard）
    roads: new Uint8Array(N * N),  // 0 无路；1 双车道 2 单行道 3 六车道 4 高架桥
    under: {},                     // v2.3 高架立交：被高架压住的地面道路 { 格号: 道路类型 }
    zones: new Uint8Array(N * N),  // 0 无；1..9 = (类型-1)*3 + 密度 + 1
    buildings: [],                 // { x, z, type, level, dens, seed, born, powered, watered... }
    bGrid: new Int32Array(N * N).fill(-1),
    plants: [],                    // 厂站：{ x, z, spec }
    uGrid: new Int32Array(N * N).fill(-1),
    taxes: { r: ECO.baseTax, c: ECO.baseTax, i: ECO.baseTax },
    money: Math.round(START_MONEY * DIFFICULTY[diff].money),
    day: 0,
    pop: 0,
    jobsFilled: 0,
    demand: { r: 60, c: 45, i: 40 },
    happiness: 75,
    roadCount: 0,
    speed: 1,
    paused: false,
    stats: null,
    lastEvent: null,
    income: 0,
    expense: 0,
    traffic: new Float32Array(N * N), // 每条道路的流量饱和度（每日由 core/traffic.js 重算）
    congestion: 0,
    congestionBase: 0,
    maxPop: 0,          // 历史最高人口（设施解锁 / 里程碑用）
    milestones: [],     // 已达成的里程碑编号
    ledger: [],         // 财政月报（最近 12 个月）
    budget: null,       // 当月收支明细
    dirtyRoads: true,
    dirtyZones: true,
    dirtyBuildings: true,
    // ---- v2.3 新增 ----
    unlocked: makeStartUnlocked(), // 区域解锁：10×10 区块，初始中心 2×2 已开
    loan: { amount: 0 },           // 银行贷款余额（月息 1.5%）
    policies: { busSub: false, indLimit: false, congFee: false, ecoZone: false, quakeProof: false, oddEven: false, wasteSort: false, nightLight: false }, // 政策法令开关
    wind: { x: 1, z: 0, deg: 0 },  // 当前风向（单位向量，deg = 风吹向的角度）
    ferryRoutes: [],               // 自动渡轮航线 [[{x,z},{x,z}]...]
    dirtyTerrain: false,
    // ---- v2.4 新增 ----
    demand: { r: 60, c: 45, i: 40, o: 10 }, // 办公需求
    indSpec: {},                   // 工业细分：{ 格号: 产业 id }
    metroRoutes: [],               // 自动地铁线 [{ a:{x,z}, b:{x,z}, len }]
    ach: [],                       // 已解锁成就
    terraCount: 0,                 // 地形改造次数（成就用）
    floodLvl: 0,                   // 洪水水位（0..1，渲染水面抬升）
    reliefFor: -1,                 // 已领取应急拨款的事件起始日
    // ---- v2.8 新增 ----
    budgetAdj: { health: 100, edu: 100, fire: 100, police: 100, park: 100 }, // 预算拨款（%）：影响对应设施维护费与覆盖半径
    busExtra: {},                  // v2.8：各条公交线加开班次档位（0~3，每档运力 +35%、运营费 ¥220/月）
    challenge: null,               // 进行中的市长挑战 { id, startDay, deadline, done, failed, stars }
    _seasonPowerMul: 1,            // 四季用电倍率（冬季取暖 1.25 / 夏季空调 1.12）
    weatherSlow: 1,                // 雨雪天车速 / 拥堵系数
    season: 0,                     // 0 冬 1 春 2 夏 3 秋（与 events.seasonOfDay 一致）
    weather: 'clear',              // clear / rain / snow
    // ---- v5.0 新增 ----
    v5flags: { etc: false },       // ETC 车道等升级标记
    accidents: [],                 // 当日交通事故 / 抛锚车 [{ i, x, z, type, until }]
    recoveryUntil: 0,              // 灾后恢复期截止日
    rawStock: 0,                   // 工厂原料库存
  };
  s.stats = computeStats(s);
  return s;
}

const roadType = (s, x, z) => (inBounds(x, z) ? s.roads[idx(x, z)] : 0);
// 任何道路（含高架）：供电网/车流用
export function hasRoad(s, x, z) { return roadType(s, x, z) > 0; }
// 地面道路（含水下/桥下地面路）：建筑只能贴着这种路，行人只走这种路
export function hasGroundRoad(s, x, z) {
  const t = roadType(s, x, z);
  if (isGroundType(t)) return true;
  if (isElevType(t)) return underRoad(s, idx(x, z)) > 0;
  return false;
}

export function adjacentToRoad(s, x, z) {
  return hasGroundRoad(s, x - 1, z) || hasGroundRoad(s, x + 1, z) || hasGroundRoad(s, x, z - 1) || hasGroundRoad(s, x, z + 1);
}

// 紧邻的地面道路里，是否有同时通电、通水的（新建筑只会在这种路边长出来）
export function roadServices(s, x, z) {
  const net = s._net;
  if (!net) return false;
  for (const [dx, dz] of DIRS) {
    const nx = x + dx, nz = z + dz;
    if (!hasGroundRoad(s, nx, nz)) continue;
    const ni = idx(nx, nz);
    if (net.power[ni] && net.water[ni]) return true;
  }
  return false;
}

export function recountRoads(s) {
  let c = 0;
  for (let i = 0; i < s.roads.length; i++) if (s.roads[i]) c++;
  s.roadCount = c;
  s._roadList = null; // v2.6：道路索引失效，下次 updateTraffic / updateEnvironment 时重建
  return c;
}

export function rebuildBGrid(s) {
  s.bGrid.fill(-1);
  for (let i = 0; i < s.buildings.length; i++) {
    const b = s.buildings[i];
    s.bGrid[idx(b.x, b.z)] = i;
  }
  if (!s.plants) s.plants = [];
  s.uGrid.fill(-1);
  for (let i = 0; i < s.plants.length; i++) {
    const p = s.plants[i];
    s.uGrid[idx(p.x, p.z)] = i;
  }
}

// 修路 / 改路 / 升级：type 见 config.ROAD_INFO（1..12）。返回 null 表示成功
export function buildRoad(s, x, z, type = 1) {
  if (!inBounds(x, z)) return '越界';
  if (!ROAD_INFO[type]) type = 1;
  if (!isUnlocked(s, x, z)) return '这块地还没解锁（用「🗺 扩地」工具解锁相邻地块）';
  const i = idx(x, z);
  const cur = s.roads[i];
  const curUnder = underRoad(s, i);
  if (cur === type) return null;
  const elevNew = isElevType(type), elevCur = isElevType(cur);
  const tunNew = isTunnelType(type), tunCur = isTunnelType(cur);
  if (elevNew) {
    // 高架桥（v2.3 立交）：可以跨河、跨河岸，也可以从地面道路 / 隧道正上方跨过（地面路存入 under 层保留）；
    // 但不能叠在建筑 / 设施上；高架之间可升级
    if (s.uGrid[i] >= 0) return '这里有设施，不能架高架桥';
    if (s.bGrid[i] >= 0) return '这里有建筑，不能架高架桥';
    if (isHillCell(x, z)) return '山坡上不能架高架桥（可绕行，或改用隧道穿山）';
  } else if (tunNew) {
    // 隧道：可穿过河面、河岸（河底/水下隧道），也可从丘陵下方穿过（v2.1）；不能与已有道路/建筑/设施重叠（隧道之间可升级）
    if (cur && !tunCur) return '这里已有道路，隧道不能重叠（可先拆除）';
    if (s.uGrid[i] >= 0) return '这里有设施，不能修隧道';
    if (s.bGrid[i] >= 0) return '这里有建筑，不能修隧道';
  } else {
    // 地面道路：如果这里已有一座高架桥跨过，还能改/升级桥下的地面道路（写入 under 层）
    if (elevCur) { /* 桥下地面路：允许（写入 under 层，见下） */ }
    if (tunCur) return '这里已是隧道，不能直接改成地面道路（可先拆除）';
    if (!elevCur && isBankCell(x, z)) return isHillCell(x, z) ? '山坡上不能修路（可绕行，或改用隧道穿山）' : '河岸、河面和湖面上不能修路（改用高架桥或隧道可跨河）';
    if (!elevCur && s.uGrid[i] >= 0) return '这里有设施，请先用推土机拆除';
  }
  // 同类道路之间直接改建只补差价（升级 / 降级）：地面↔地面、高架↔高架、隧道↔隧道、桥下地面↔桥下地面
  let cost = ROAD_INFO[type].cost;
  if (elevNew && elevCur) cost = Math.max(0, cost - ROAD_INFO[cur].cost);
  else if (!elevNew && !tunNew && elevCur && curUnder > 0 && ROAD_INFO[curUnder]) cost = Math.max(0, cost - ROAD_INFO[curUnder].cost);
  else if (cur && elevCur === elevNew && tunCur === tunNew) cost = Math.max(0, cost - ROAD_INFO[cur].cost);
  // v6.2：地图专属机制——跨水高架/桥梁造价与隧道造价按地图特性浮动
  {
    const trait = getMapTrait(getActiveMapId());
    if (elevNew && cost > 0) cost = Math.round(cost * (trait.bridgeMul || 1));
    if (tunNew && cost > 0) cost = Math.round(cost * (trait.tunnelMul || 1));
  }
  if (s.money < cost) return '资金不足';
  s.money -= cost;
  if (elevNew) {
    // 高架架到已有道路 / 隧道上方：原道路存进 under 层，不再覆盖
    if (cur && !elevCur) { s.under = s.under || {}; s.under[i] = cur; }
    s.roads[i] = type;
  } else if (elevCur) {
    // 桥下地面道路：写入 under 层（河岸 / 山坡上不允许铺地面路）
    if (isBankCell(x, z)) return isHillCell(x, z) ? '山坡上不能修路（可绕行，或改用隧道穿山）' : '河岸、河面和湖面上不能修路（改用高架桥或隧道可跨河）';
    s.under = s.under || {};
    s.under[i] = type;
  } else {
    s.roads[i] = type;
  }
  if (!cur) s.roadCount++;
  // 地面道路会移除该格的建筑与规划（高架桥跨线时不清除桥下的地面道路与规划）
  if (!elevNew) {
    removeBuildingAt(s, i);
    if (s.zones[i]) { s.zones[i] = 0; s.dirtyZones = true; }
  }
  s.dirtyRoads = true;
  s._roadList = null; // v2.6：道路格变动，稀疏索引重建
  s.stats = computeStats(s);
  return null;
}

// code = (类型-1)*3 + 密度 + 1；v2.4：indSpec 为工业区产业细分 id（0 综合 / 1 农业 / 2 林业 / 3 矿业 / 4 石油）
export function zoneAt(s, x, z, code, indSpec) {
  if (!inBounds(x, z)) return '越界';
  if (!isUnlocked(s, x, z)) return '这块地还没解锁（用「🗺 扩地」工具解锁相邻地块）';
  if (isBankCell(x, z)) return isHillCell(x, z) ? '山坡上不能规划' : '河岸、河面和湖面上不能规划';
  const i = idx(x, z);
  if (s.roads[i]) return '道路上不能规划';
  if (s.uGrid[i] >= 0) return '这里有设施，请先用推土机拆除';
  const type = codeType(code);
  const sp = type === ZONE_I ? (indSpec | 0) : 0;
  const curSp = (s.indSpec && s.indSpec[i]) || 0;
  if (s.zones[i] === code && curSp === sp) return null;
  if (s.zones[i] === 0) {
    if (s.money < COST.zone) return '资金不足';
    s.money -= COST.zone;
  }
  removeBuildingAt(s, i);
  s.zones[i] = code;
  if (!s.indSpec) s.indSpec = {};
  if (sp) s.indSpec[i] = sp; else delete s.indSpec[i];
  s.dirtyZones = true;
  s.stats = computeStats(s);
  return null;
}

export function computeCap(type, level, dens = 1) {
  const mul = (DENS_INFO[dens] || DENS_INFO[1]).capMul;
  let base = 0;
  if (type === ZONE_R) base = CAP_R[level] || 0;
  else if (type === ZONE_C) base = CAP_C[level] || 0;
  else if (type === ZONE_I) base = CAP_I[level] || 0;
  else if (type === ZONE_O) base = CAP_O[level] || 0;
  return Math.round(base * mul);
}

export function removeBuildingAt(s, i) {
  const bi = s.bGrid[i];
  if (bi < 0) return false;
  const last = s.buildings.pop();
  if (bi < s.buildings.length) {
    s.buildings[bi] = last;
    s.bGrid[idx(last.x, last.z)] = bi;
  }
  s.bGrid[i] = -1;
  s.dirtyBuildings = true;
  return true;
}

function removePlantAt(s, i) {
  const pi = s.uGrid[i];
  if (pi < 0) return false;
  s.uGrid[i] = -1;
  const last = s.plants.pop();
  if (pi < s.plants.length) {
    s.plants[pi] = last;
    s.uGrid[idx(last.x, last.z)] = pi;
  }
  s.dirtyBuildings = true;
  return true;
}

// 是否靠河：以该格为中心 3 格范围内有河面
export function nearRiver(x, z) {
  for (let dz = -3; dz <= 3; dz++) {
    for (let dx = -3; dx <= 3; dx++) {
      if (isWaterCell(x + dx, z + dz)) return true;
    }
  }
  return false;
}

// 建造厂站 / 服务设施。spec 见 config.PLANT_SPECS
export function placePlant(s, x, z, spec) {
  const def = PLANT_SPECS[spec];
  if (!def) return '未知的设施类型';
  if (!inBounds(x, z)) return '越界';
  if (!isUnlocked(s, x, z)) return '这块地还没解锁（用「🗺 扩地」工具解锁相邻地块）';
  if (isBankCell(x, z)) {
    if (isHillCell(x, z)) return '山坡上不能建造';
    return def.needRiver ? `${def.name}要建在河边或湖畔的陆地上` : '河岸、河面和湖面上不能建造';
  }
  const i = idx(x, z);
  if (s.roads[i]) return '道路上不能建造';
  if (s.uGrid[i] >= 0) return '这里已经有设施了';
  if (!adjacentToRoad(s, x, z)) return '必须紧挨地面道路建造';
  if (def.needRiver && !nearRiver(x, z)) return `${def.name}必须建在河边或湖边（离水面 3 格以内）`;
  if ((def.minPop || 0) > (s.maxPop || 0)) return `${def.name}需要人口达到 ${def.minPop} 才解锁`;
  if (def.unique && (s.plants || []).some((p) => p.spec === spec)) return `${def.name}是地标，每座城市只能建造一座`;
  if (s.money < def.cost) return '资金不足';
  s.money -= def.cost;
  removeBuildingAt(s, i);
  if (s.zones[i]) { s.zones[i] = 0; s.dirtyZones = true; }
  if (s.indSpec && s.indSpec[i] !== undefined) delete s.indSpec[i];
  s.plants.push({ x, z, spec });
  s.uGrid[i] = s.plants.length - 1;
  s.dirtyBuildings = true;
  s.stats = computeStats(s);
  return null;
}

export function bulldozeAt(s, x, z) {
  if (!inBounds(x, z)) return false;
  const i = idx(x, z);
  let changed = false;
  if (s.bGrid[i] >= 0) { removeBuildingAt(s, i); changed = true; }
  if (s.uGrid[i] >= 0) { removePlantAt(s, i); changed = true; }
  if (s.zones[i]) { s.zones[i] = 0; s.dirtyZones = true; changed = true; }
  if (s.indSpec && s.indSpec[i] !== undefined) { delete s.indSpec[i]; changed = true; }
  if (s.roads[i]) {
    // 高架压着地面路（立交）：先拆高架，桥下地面路恢复；再拆一次才清掉地面路
    if (isElevType(s.roads[i]) && s.under && s.under[i]) {
      s.roads[i] = s.under[i];
      delete s.under[i];
    } else {
      s.roads[i] = 0;
      s.roadCount--;
      if (s.under && s.under[i]) delete s.under[i];
    }
    s.dirtyRoads = true;
    s._roadList = null;
    changed = true;
  }
  if (changed) s.stats = computeStats(s);
  return changed;
}

// 沿道路铺开各类管网：
//   power / water / sewage：从厂站旁的道路格 BFS 扩散（能连到的道路格 = 1）
//   garbage / fire / health / edu：按路网距离扩散，格子里记录剩余覆盖半径（0 = 未覆盖）
export function computeNetworks(s) {
  const n = N * N;
  if (!s._net) {
    s._net = {};
    for (const k of [...NET_KINDS, ...COV_KINDS]) s._net[k] = new Uint8Array(n);
  }
  const net = s._net;
  for (const k of [...NET_KINDS, ...COV_KINDS]) net[k].fill(0);
  const caps = { power: 0, water: 0, sewage: 0, garbage: 0 };
  const plants = s.plants || [];
  const pushAdj = (arr, p, val) => {
    for (const [dx, dz] of DIRS) {
      const nx = p.x + dx, nz = p.z + dz;
      if (!hasRoad(s, nx, nz)) continue;
      const ni = idx(nx, nz);
      if (val > arr[ni]) arr[ni] = val;
    }
  };
  for (const kind of NET_KINDS) {
    const arr = net[kind];
    const q = [];
    for (const p of plants) {
      const def = PLANT_SPECS[p.spec];
      if (!def || def.kind !== kind) continue;
      caps[kind] += def.cap * ((kind === 'power' && s.v6 && s.v6.ordinances && s.v6.ordinances.smartGrid) ? 1.1 : 1); // v6.0 智能电网 +10%
      for (const [dx, dz] of DIRS) {
        const nx = p.x + dx, nz = p.z + dz;
        if (!hasRoad(s, nx, nz)) continue;
        const ni = idx(nx, nz);
        if (!arr[ni]) { arr[ni] = 1; q.push(ni); }
      }
    }
    for (let head = 0; head < q.length; head++) {
      const ci = q[head];
      const cx = ci % N, cz = (ci / N) | 0;
      for (const [dx, dz] of DIRS) {
        const nx = cx + dx, nz = cz + dz;
        if (!hasRoad(s, nx, nz)) continue;
        const ni = idx(nx, nz);
        if (!arr[ni]) { arr[ni] = 1; q.push(ni); }
      }
    }
  }
  for (const kind of COV_KINDS) {
    const arr = net[kind];
    const q = [];
    for (const p of plants) {
      const def = PLANT_SPECS[p.spec];
      if (!def || def.kind !== kind) continue;
      if (kind === 'garbage') caps.garbage += def.cap;
      // v2.8 预算拨款：医疗 / 教育 / 消防 / 治安 / 公园 50%~150% → 覆盖半径 ×0.8~×1.2
      let r = def.radius;
      if (s.budgetAdj && s.budgetAdj[kind] !== undefined) {
        const adj = clamp(Number(s.budgetAdj[kind]) || 100, 50, 150);
        r = Math.max(1, Math.round(r * (0.6 + 0.4 * adj / 100)));
      }
      if (r <= 0) continue;
      for (const [dx, dz] of DIRS) {
        const nx = p.x + dx, nz = p.z + dz;
        if (!hasRoad(s, nx, nz)) continue;
        const ni = idx(nx, nz);
        if (arr[ni] < r) { arr[ni] = r; q.push(ni); }
      }
    }
    for (let head = 0; head < q.length; head++) {
      const ci = q[head];
      const rem = arr[ci];
      if (rem <= 1) continue;
      const cx = ci % N, cz = (ci / N) | 0;
      for (const [dx, dz] of DIRS) {
        const nx = cx + dx, nz = cz + dz;
        if (!hasRoad(s, nx, nz)) continue;
        const ni = idx(nx, nz);
        if (arr[ni] < rem - 1) { arr[ni] = rem - 1; q.push(ni); }
      }
    }
  }
  return caps;
}

const use = (table, type, level) => (table[type] && table[type][level]) || 0;

export function computeStats(s) {
  const caps = computeNetworks(s);
  // v5.0 水资源动态：旱季水位下降 → 抽水站效率降低（最多 −35%）
  if (s.envWater && s.envWater.supplyF && s.envWater.supplyF !== 1 && caps.water > 0) caps.water = Math.round(caps.water * s.envWater.supplyF);
  const net = s._net;
  const bs = s.buildings;
  let pDem = 0, wDem = 0, sDem = 0, gDem = 0;
  // v2.9：垃圾分类政策 → 垃圾产生量 −28%
  const gSortF = s.policies && s.policies.wasteSort ? 0.72 : 1;
  // v1.8：随机事件可能让用电需求上升（热浪 / 寒潮），先把倍数乘进来
  // v2.8：四季用电倍率（冬季取暖 ×1.25 / 夏季空调 ×1.12）叠加在事件倍率上
  const pMul = (s.powerMul || 1) * (s._seasonPowerMul || 1);
  for (let k = 0; k < bs.length; k++) {
    const b = bs[k];
    pDem += use(POWER_USE, b.type, b.level) * pMul;
    wDem += use(WATER_USE, b.type, b.level);
    sDem += use(WATER_USE, b.type, b.level);
    gDem += use(GARBAGE_USE, b.type, b.level) * gSortF;
  }
  let resCap = 0, cJobs = 0, iJobs = 0, oJobs = 0;
  let powered = 0, watered = 0, sewered = 0, garbaged = 0;
  let coveredFire = 0, coveredHealth = 0, coveredEdu = 0, coveredPolice = 0, coveredPark = 0, coveredBus = 0;
  let pCum = 0, wCum = 0, sCum = 0, gCum = 0;
  let landmarkCount = 0, ferryDocks = 0;
  for (const p of (s.plants || [])) {
    const d = PLANT_SPECS[p.spec];
    if (d && d.kind === 'landmark') landmarkCount++;
    if (d && d.kind === 'ferry') ferryDocks++;
  }
  const reach = (b, netKind) => {
    for (const [dx, dz] of DIRS) {
      const nx = b.x + dx, nz = b.z + dz;
      if (hasGroundRoad(s, nx, nz) && net[netKind][idx(nx, nz)]) return true;
    }
    return false;
  };
  for (let k = 0; k < bs.length; k++) {
    const b = bs[k];
    const pu = use(POWER_USE, b.type, b.level) * pMul;
    const wu = use(WATER_USE, b.type, b.level);
    const su = use(WATER_USE, b.type, b.level);
    const gu = use(GARBAGE_USE, b.type, b.level) * gSortF;
    const okP = reach(b, 'power') && pCum + pu <= caps.power + 1e-6; if (okP) pCum += pu;
    const okW = reach(b, 'water') && wCum + wu <= caps.water + 1e-6; if (okW) wCum += wu;
    const okS = reach(b, 'sewage') && sCum + su <= caps.sewage + 1e-6; if (okS) sCum += su;
    const okG = reach(b, 'garbage') && gCum + gu <= caps.garbage + 1e-6; if (okG) gCum += gu;
    b.powered = okP; b.watered = okW; b.sewered = okS; b.garbage = okG;
    b.covFire = reach(b, 'fire');
    b.covHealth = reach(b, 'health');
    b.covEdu = reach(b, 'edu');
    b.covPolice = reach(b, 'police');
    b.covPark = reach(b, 'park');
    b.covBus = reach(b, 'bus');
    if (okP) powered++;
    if (okW) watered++;
    if (okS) sewered++;
    if (okG) garbaged++;
    if (b.covFire) coveredFire++;
    if (b.covHealth) coveredHealth++;
    if (b.covEdu) coveredEdu++;
    if (b.covPolice) coveredPolice++;
    if (b.covPark) coveredPark++;
    if (b.covBus) coveredBus++;
    if (okP && okW) {
      const cap = computeCap(b.type, b.level, b.dens === undefined ? 1 : b.dens);
      if (b.type === ZONE_R) resCap += cap;
      else if (b.type === ZONE_C) cJobs += cap;
      else if (b.type === ZONE_I) iJobs += cap;
      else if (b.type === ZONE_O) oJobs += cap;
    }
  }
  const out = {
    resCap, cJobs, iJobs, oJobs, jobCap: cJobs + iJobs + oJobs,
    powerCap: caps.power, waterCap: caps.water, sewageCap: caps.sewage, garbageCap: caps.garbage,
    powerDemand: Math.round(pDem), waterDemand: Math.round(wDem), sewageDemand: Math.round(sDem), garbageDemand: Math.round(gDem),
    powerUsed: Math.round(pCum), waterUsed: Math.round(wCum), sewageUsed: Math.round(sCum), garbageUsed: Math.round(gCum),
    powered, watered, sewered, garbaged, coveredFire, coveredHealth, coveredEdu,
    coveredPolice, coveredPark, coveredBus, total: bs.length, landmarkCount, ferryDocks,
  };
  // 道路或建筑变化后立刻重算交通流量，界面和路面颜色不用等到第二天
  updateTraffic(s);
  return out;
}

export { clamp, ZONE_R, ZONE_C, ZONE_I, ZONE_O, codeType, codeDens, plantKind };