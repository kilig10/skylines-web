import { N, idx, inBounds, COST, START_MONEY, ZONE_R, ZONE_C, ZONE_I, CAP_R, CAP_C, CAP_I, clamp, UTIL, POWER_USE, WATER_USE, isBankCell, isWaterCell } from './config.js';

const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];

export function createState() {
  const s = {
    v: 1,
    roads: new Uint8Array(N * N),
    zones: new Uint8Array(N * N),
    buildings: [],            // { x, z, type, level, seed, born, powered, watered }
    bGrid: new Int32Array(N * N).fill(-1),
    plants: [],               // 公共设施：{ x, z, kind: 'power' | 'water' }
    uGrid: new Int32Array(N * N).fill(-1),
    money: START_MONEY,
    day: 0,
    pop: 0,
    jobsFilled: 0,
    demand: { r: 60, c: 45, i: 40 },
    happiness: 75,
    roadCount: 0,
    speed: 1,
    paused: false,
    stats: null,
    // 运行时统计（不存档）
    income: 0,
    expense: 0,
    dirtyRoads: true,
    dirtyZones: true,
    dirtyBuildings: true,
  };
  s.stats = computeStats(s);
  return s;
}

export function hasRoad(s, x, z) {
  return inBounds(x, z) && s.roads[idx(x, z)] === 1;
}

export function adjacentToRoad(s, x, z) {
  return hasRoad(s, x - 1, z) || hasRoad(s, x + 1, z) || hasRoad(s, x, z - 1) || hasRoad(s, x, z + 1);
}

// 紧邻的道路里，是否有同时通电、通水的（新建筑只会在这种路边长出来）
export function roadServices(s, x, z) {
  const elec = s._elecNet, wnet = s._waterNet;
  if (!elec || !wnet) return false;
  for (const [dx, dz] of DIRS) {
    const nx = x + dx, nz = z + dz;
    if (!hasRoad(s, nx, nz)) continue;
    const ni = idx(nx, nz);
    if (elec[ni] && wnet[ni]) return true;
  }
  return false;
}

export function recountRoads(s) {
  let c = 0;
  for (let i = 0; i < s.roads.length; i++) if (s.roads[i]) c++;
  s.roadCount = c;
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

// 返回 null 表示成功，否则返回失败原因文本
export function buildRoad(s, x, z) {
  if (!inBounds(x, z)) return '越界';
  if (isBankCell(x, z)) return '河岸和河面上不能修路';
  const i = idx(x, z);
  if (s.roads[i]) return null;
  if (s.uGrid[i] >= 0) return '这里有设施，请先用推土机拆除';
  if (s.money < COST.road) return '资金不足';
  s.money -= COST.road;
  s.roads[i] = 1;
  s.roadCount++;
  // 道路会移除该格的建筑与规划
  removeBuildingAt(s, i);
  if (s.zones[i]) { s.zones[i] = 0; s.dirtyZones = true; }
  s.dirtyRoads = true;
  s.stats = computeStats(s);
  return null;
}

export function zoneAt(s, x, z, type) {
  if (!inBounds(x, z)) return '越界';
  if (isBankCell(x, z)) return '河岸和河面上不能规划';
  const i = idx(x, z);
  if (s.roads[i]) return '道路上不能规划';
  if (s.uGrid[i] >= 0) return '这里有设施，请先用推土机拆除';
  if (s.zones[i] === type) return null;
  if (s.zones[i] === 0) {
    if (s.money < COST.zone) return '资金不足';
    s.money -= COST.zone;
  }
  removeBuildingAt(s, i);
  s.zones[i] = type;
  s.dirtyZones = true;
  s.stats = computeStats(s);
  return null;
}

export function computeCap(type, level) {
  if (type === ZONE_R) return CAP_R[level] || 0;
  if (type === ZONE_C) return CAP_C[level] || 0;
  if (type === ZONE_I) return CAP_I[level] || 0;
  return 0;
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

// 水站必须挨着河：以该格为中心 3 格外范围内有河面即算靠河
export function nearRiver(x, z) {
  for (let dz = -3; dz <= 3; dz++) {
    for (let dx = -3; dx <= 3; dx++) {
      if (isWaterCell(x + dx, z + dz)) return true;
    }
  }
  return false;
}

// 建造公共设施：kind = 'power'（电厂，紧挨任意道路即可）| 'water'（水站，紧挨道路且靠河）
export function placePlant(s, x, z, kind) {
  if (!inBounds(x, z)) return '越界';
  if (isBankCell(x, z)) return kind === 'water' ? '水站要建在河边的陆地上' : '河岸和河面上不能建造';
  const i = idx(x, z);
  if (s.roads[i]) return '道路上不能建造';
  if (s.uGrid[i] >= 0) return '这里已经有设施了';
  if (!adjacentToRoad(s, x, z)) return '必须紧挨道路建造';
  if (kind === 'water' && !nearRiver(x, z)) return '水站必须建在河边（离河面 3 格以内）';
  const cost = kind === 'power' ? COST.power : COST.water;
  if (s.money < cost) return '资金不足';
  s.money -= cost;
  removeBuildingAt(s, i);
  if (s.zones[i]) { s.zones[i] = 0; s.dirtyZones = true; }
  s.plants.push({ x, z, kind });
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
  if (s.roads[i]) { s.roads[i] = 0; s.roadCount--; s.dirtyRoads = true; changed = true; }
  if (changed) s.stats = computeStats(s);
  return changed;
}

// 沿道路铺开两张管网：从每座电厂/水站旁边的道路格出发做 BFS，能连到的道路格即“通电 / 通水”
export function computeNetworks(s) {
  const n = N * N;
  if (!s._elecNet) { s._elecNet = new Uint8Array(n); s._waterNet = new Uint8Array(n); }
  const elec = s._elecNet, wnet = s._waterNet;
  elec.fill(0); wnet.fill(0);
  const st = { powerCap: 0, waterCap: 0 };
  const plants = s.plants || [];
  for (const kind of ['power', 'water']) {
    const net = kind === 'power' ? elec : wnet;
    const q = [];
    for (const p of plants) {
      if (p.kind !== kind) continue;
      if (kind === 'power') st.powerCap += UTIL.powerCap; else st.waterCap += UTIL.waterCap;
      for (const [dx, dz] of DIRS) {
        const nx = p.x + dx, nz = p.z + dz;
        if (!hasRoad(s, nx, nz)) continue;
        const ni = idx(nx, nz);
        if (!net[ni]) { net[ni] = 1; q.push(ni); }
      }
    }
    for (let head = 0; head < q.length; head++) {
      const ci = q[head];
      const cx = ci % N, cz = (ci / N) | 0;
      for (const [dx, dz] of DIRS) {
        const nx = cx + dx, nz = cz + dz;
        if (!hasRoad(s, nx, nz)) continue;
        const ni = idx(nx, nz);
        if (!net[ni]) { net[ni] = 1; q.push(ni); }
      }
    }
  }
  return st;
}

export function computeStats(s) {
  const net = computeNetworks(s);
  const elec = s._elecNet, wnet = s._waterNet;
  const bs = s.buildings;
  let pDem = 0, wDem = 0;
  for (let k = 0; k < bs.length; k++) {
    const b = bs[k];
    pDem += (POWER_USE[b.type] && POWER_USE[b.type][b.level]) || 0;
    wDem += (WATER_USE[b.type] && WATER_USE[b.type][b.level]) || 0;
  }
  let resCap = 0, cJobs = 0, iJobs = 0;
  let powered = 0, watered = 0, pCum = 0, wCum = 0;
  const connected = (b, net) => {
    for (const [dx, dz] of DIRS) {
      const nx = b.x + dx, nz = b.z + dz;
      if (hasRoad(s, nx, nz) && net[idx(nx, nz)]) return true;
    }
    return false;
  };
  for (let k = 0; k < bs.length; k++) {
    const b = bs[k];
    const pu = (POWER_USE[b.type] && POWER_USE[b.type][b.level]) || 0;
    const wu = (WATER_USE[b.type] && WATER_USE[b.type][b.level]) || 0;
    // 连着管网且容量还够 → 通；容量不够时超出的建筑轮流停电/停水
    const okP = connected(b, elec) && pCum + pu <= net.powerCap + 1e-6;
    if (okP) pCum += pu;
    const okW = connected(b, wnet) && wCum + wu <= net.waterCap + 1e-6;
    if (okW) wCum += wu;
    b.powered = okP;
    b.watered = okW;
    if (okP) powered++;
    if (okW) watered++;
    if (okP && okW) {
      const cap = computeCap(b.type, b.level);
      if (b.type === ZONE_R) resCap += cap;
      else if (b.type === ZONE_C) cJobs += cap;
      else if (b.type === ZONE_I) iJobs += cap;
    }
  }
  return {
    resCap, cJobs, iJobs, jobCap: cJobs + iJobs,
    powerCap: net.powerCap, waterCap: net.waterCap,
    powerDemand: Math.round(pDem), waterDemand: Math.round(wDem),
    powerUsed: Math.round(pCum), waterUsed: Math.round(wCum),
    powered, watered, total: bs.length,
  };
}

export { clamp };