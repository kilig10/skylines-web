import { N, idx, inBounds, COST, START_MONEY, ZONE_R, ZONE_C, ZONE_I, CAP_R, CAP_C, CAP_I, clamp } from './config.js';

export function createState() {
  const s = {
    v: 1,
    roads: new Uint8Array(N * N),
    zones: new Uint8Array(N * N),
    buildings: [],            // { x, z, type, level, seed, born }
    bGrid: new Int32Array(N * N).fill(-1),
    money: START_MONEY,
    day: 0,
    pop: 0,
    jobsFilled: 0,
    demand: { r: 60, c: 45, i: 40 },
    happiness: 75,
    roadCount: 0,
    speed: 1,
    paused: false,
    // 运行时统计（不存档）
    income: 0,
    expense: 0,
    dirtyRoads: true,
    dirtyZones: true,
    dirtyBuildings: true,
  };
  return s;
}

export function hasRoad(s, x, z) {
  return inBounds(x, z) && s.roads[idx(x, z)] === 1;
}

export function adjacentToRoad(s, x, z) {
  return hasRoad(s, x - 1, z) || hasRoad(s, x + 1, z) || hasRoad(s, x, z - 1) || hasRoad(s, x, z + 1);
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
}

// 返回 null 表示成功，否则返回失败原因文本
export function buildRoad(s, x, z) {
  if (!inBounds(x, z)) return '越界';
  const i = idx(x, z);
  if (s.roads[i]) return null;
  if (s.money < COST.road) return '资金不足';
  s.money -= COST.road;
  s.roads[i] = 1;
  s.roadCount++;
  // 道路会移除该格的建筑与规划
  removeBuildingAt(s, i);
  if (s.zones[i]) { s.zones[i] = 0; s.dirtyZones = true; }
  s.dirtyRoads = true;
  return null;
}

export function zoneAt(s, x, z, type) {
  if (!inBounds(x, z)) return '越界';
  const i = idx(x, z);
  if (s.roads[i]) return '道路上不能规划';
  if (s.zones[i] === type) return null;
  if (s.zones[i] === 0) {
    if (s.money < COST.zone) return '资金不足';
    s.money -= COST.zone;
  }
  removeBuildingAt(s, i);
  s.zones[i] = type;
  s.dirtyZones = true;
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

export function bulldozeAt(s, x, z) {
  if (!inBounds(x, z)) return false;
  const i = idx(x, z);
  let changed = false;
  if (s.bGrid[i] >= 0) { removeBuildingAt(s, i); changed = true; }
  if (s.zones[i]) { s.zones[i] = 0; s.dirtyZones = true; changed = true; }
  if (s.roads[i]) { s.roads[i] = 0; s.roadCount--; s.dirtyRoads = true; changed = true; }
  return changed;
}

export function computeStats(s) {
  let resCap = 0, cJobs = 0, iJobs = 0, upkeep = 0;
  const bs = s.buildings;
  for (let k = 0; k < bs.length; k++) {
    const b = bs[k];
    const cap = computeCap(b.type, b.level);
    if (b.type === ZONE_R) resCap += cap;
    else if (b.type === ZONE_C) cJobs += cap;
    else if (b.type === ZONE_I) iJobs += cap;
  }
  return { resCap, cJobs, iJobs, jobCap: cJobs + iJobs };
}

export { clamp };