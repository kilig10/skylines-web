import { N, DAY_SECONDS, ECO, ZONE_R, ZONE_C, ZONE_I, ZONE_INFO, clamp, idx, inBounds } from './config.js';
import { computeStats, computeCap, adjacentToRoad, hasRoad, roadServices } from './city.js';

function demandOf(s, type) {
  if (type === ZONE_R) return s.demand.r;
  if (type === ZONE_C) return s.demand.c;
  return s.demand.i;
}

// 推进模拟。dtReal 为真实秒数（已包含帧间隔上限），内部按速度倍率折算游戏时间
export function simStep(s, dtReal) {
  if (s._dayAcc === undefined) s._dayAcc = 0;
  if (s.paused) return;
  s._dayAcc += (dtReal * s.speed) / DAY_SECONDS;
  let guard = 0;
  while (s._dayAcc >= 1 && guard < 60) {
    s._dayAcc -= 1;
    guard++;
    s.day++;
    onDay(s);
  }
}

// 调试/压力测试用：直接推进 n 天
export function advanceDays(s, n) {
  for (let i = 0; i < n; i++) { s.day++; onDay(s); }
}

function onDay(s) {
  const st = computeStats(s);
  s.stats = st;

  // 居民与岗位逐步填充，避免数字瞬间跳变
  const workTarget = Math.min(st.jobCap, st.resCap * 0.55);
  s.pop += (st.resCap - s.pop) * 0.1;
  if (s.pop < 0.05) s.pop = 0;
  s.jobsFilled += (workTarget - s.jobsFilled) * 0.1;
  if (s.jobsFilled < 0.05) s.jobsFilled = 0;

  // RCI 需求：岗位多于劳动力 → 住宅需求高；空置多 → 住宅需求低；人口多 → 商业/工业需求高
  const workforce = s.pop * 0.55;
  const vacancy = st.resCap > 0 ? Math.max(0, 1 - s.pop / st.resCap) : 0;
  const rd = 45 + clamp((st.jobCap - workforce) * 1.2, -40, 30) - vacancy * 80;
  const cd = 46 + clamp(s.pop * 0.22 - st.cJobs * 1.0, -42, 28);
  const id = 42 + clamp(s.pop * 0.20 - st.iJobs * 1.0, -42, 26);
  s.demand.r = clamp(rd, 0, 100);
  s.demand.c = clamp(cd, 0, 100);
  s.demand.i = clamp(id, 0, 100);

  growBuildings(s);
  levelUpBuildings(s);

  // 满意度：缺电/缺水（电或水没通到的建筑占比）扣分
  const employ = workforce > 0 ? Math.min(1, st.jobCap / Math.max(workforce, 0.001)) : 1;
  const unserved = st.total > 0 ? (st.total - Math.min(st.powered, st.watered)) / st.total : 0;
  let hap = 45 + employ * 40 - unserved * 32 + (s.money >= 0 ? 12 : -20);
  s.happiness = Math.round(clamp(hap, 0, 100));

  if (s.day % 30 === 0) settleMonth(s, st);
}

function growBuildings(s) {
  const maxPerDay = 10;
  let built = 0;
  const bs = s.buildings;
  for (let z = 1; z < N - 1 && built < maxPerDay; z++) {
    for (let x = 1; x < N - 1 && built < maxPerDay; x++) {
      const i = idx(x, z);
      const t = s.zones[i];
      if (!t || s.bGrid[i] >= 0) continue;
      const d = demandOf(s, t);
      if (d < 12) continue;
      if (!adjacentToRoad(s, x, z)) continue;
      // 新建筑只会长在“通电 + 通水”的道路旁（先修路 → 建电厂/水站 → 再规划）
      if (!roadServices(s, x, z)) continue;
      if (Math.random() < d * 0.0008) {
        bs.push({ x, z, type: t, level: 1, seed: (Math.random() * 1e9) | 0, born: s.day });
        s.bGrid[i] = bs.length - 1;
        built++;
        s.dirtyBuildings = true;
      }
    }
  }
}

function levelUpBuildings(s) {
  const bs = s.buildings;
  for (let k = 0; k < bs.length; k++) {
    const b = bs[k];
    if (b.level >= 3) continue;
    if (!b.powered || !b.watered) continue; // 缺电或缺水的楼不会升级
    if (s.day - b.born < 18) continue;
    const d = demandOf(s, b.type);
    if (d < 35) continue;
    // 等级越高越难升级；附近同类型建筑越多越容易成片升级
    let near = 0;
    for (let dz = -2; dz <= 2; dz++) for (let dx = -2; dx <= 2; dx++) {
      if (!dx && !dz) continue;
      const nx = b.x + dx, nz = b.z + dz;
      if (inBounds(nx, nz)) {
        const bi = s.bGrid[idx(nx, nz)];
        if (bi >= 0 && bs[bi] && bs[bi].type === b.type && bs[bi].level >= b.level) near++;
      }
    }
    const p = 0.0008 * (d / 100) * (1 + near * 0.15) * (b.level === 1 ? 1 : 0.55);
    if (Math.random() < p) {
      b.level++;
      s.dirtyBuildings = true;
    }
  }
}

function settleMonth(s, st) {
  const income = s.pop * ECO.taxPop + s.jobsFilled * ECO.taxJob;
  const plants = s.plants || [];
  let pPow = 0, pWat = 0;
  for (const p of plants) { if (p.kind === 'power') pPow++; else pWat++; }
  const expense = s.roadCount * ECO.roadUpkeep + s.buildings.length * ECO.buildingUpkeep + pPow * ECO.powerUpkeep + pWat * ECO.waterUpkeep;
  s.income = Math.round(income);
  s.expense = Math.round(expense);
  s.money += income - expense;
}

export function getDate(s) {
  const year = 2026 + Math.floor(s.day / 360);
  const month = Math.floor((s.day % 360) / 30) + 1;
  const d = (s.day % 30) + 1;
  return { year, month, day: d };
}

export { ZONE_INFO, hasRoad, computeCap };