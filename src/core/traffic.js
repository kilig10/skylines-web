import { N, idx, inBounds, ZONE_R, ZONE_C, ZONE_I, ZONE_O, ROAD_INFO, clamp, isOneWayType, isGroundType, isPathType, IND_SPECS } from './config.js';
import { computeCap } from './city.js';

const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];

// 道路通行能力（相对值，取自 ROAD_INFO.cap：双车道 1.0 → 高速 2.6）
const capOf = (t) => (ROAD_INFO[t] && ROAD_INFO[t].cap) || 1;
// 流量校准系数：把扩散后的出行量换算成「饱和度」（1.0 ≈ 刚好满载）
export const FLOW_K = 0.0034;
export const JAM_LO = 0.55;
export const JAM_HI = 1.35;

function smooth(a, b, x) {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
}

// 当前是几点（与 view.js 的昼夜循环同一套 120 天周期）
export function hourOf(s) {
  const CYCLE_DAYS = 120;
  const frac = ((((s.day + (s._dayAcc || 0)) / CYCLE_DAYS) + 0.375) % 1 + 1) % 1;
  return frac * 24;
}

// 早晚高峰系数：早高峰 7:30 前后、晚高峰 17:45 前后，深夜车少
export function rushFactor(s) {
  const h = hourOf(s);
  const g = (c, w) => Math.exp(-((h - c) * (h - c)) / (2 * w * w));
  const night = 1 - 0.62 * smooth(21.5, 23.5, h) * (1 - smooth(4.0, 5.5, h));
  const f = 0.52 + 0.9 * g(7.6, 1.25) + 1.0 * g(17.8, 1.45);
  // v2.9：限行政策（oddEven）把高峰车流削掉约 18%
  const oddF = s && s.policies && s.policies.oddEven ? 0.82 : 1;
  return clamp(f * night * oddF, 0.3, 1.75);
}

// 单行道方向：横向优先向东，否则向南（与渲染层车辆寻路一致）
export function oneWayDirOf(s, x, z) {
  const has = (dx, dz) => inBounds(x + dx, z + dz) && s.roads[idx(x + dx, z + dz)] > 0 && !isPathType(s.roads[idx(x + dx, z + dz)]);
  let d = null;
  if (has(1, 0) || has(-1, 0)) d = [1, 0];
  else if (has(0, 1) || has(0, -1)) d = [0, 1];
  else d = [1, 0];
  // v6.0：单行道一键翻转（s._v6FlipSet 由 v6.js 维护）
  const fs = s && s._v6FlipSet;
  if (fs && fs.size && fs.has(z * N + x)) d = [-d[0], -d[1]];
  return d;
}

// v2.4：地铁走廊——每条地铁线沿线 ±3 格内的道路格记录经过的线路数（多线换乘路段减流更多）
function metroCorridor(s) {
  const routes = s.metroRoutes || [];
  if (!routes.length) return null;
  const map = new Map();
  for (const r of routes) {
    if (!r || !r.a || !r.b) continue;
    const x0 = Math.min(r.a.x, r.b.x) - 3, x1 = Math.max(r.a.x, r.b.x) + 3;
    const z0 = Math.min(r.a.z, r.b.z) - 3, z1 = Math.max(r.a.z, r.b.z) + 3;
    const dx = r.b.x - r.a.x, dz = r.b.z - r.a.z;
    const l2 = dx * dx + dz * dz || 1;
    for (let z = Math.max(0, z0); z <= Math.min(N - 1, z1); z++) {
      for (let x = Math.max(0, x0); x <= Math.min(N - 1, x1); x++) {
        const t = clamp(((x - r.a.x) * dx + (z - r.a.z) * dz) / l2, 0, 1);
        const px = r.a.x + dx * t, pz = r.a.z + dz * t;
        if (Math.hypot(x - px, z - pz) > 3.2) continue;
        const i = z * N + x;
        map.set(i, (map.get(i) || 0) + 1);
      }
    }
  }
  return map;
}

// 由饱和度算拥堵度 0..1
export function jamOfLoad(load, rush = 1) {
  return smooth(JAM_LO, JAM_HI, load * rush);
}

// v2.6：道路格稀疏索引（挂在 state 上，道路增删时把 s._roadList 置空，下次用到时重建一次）
// 原来 updateTraffic / updateEnvironment 每天对 500×500=25 万格做 8 轮扩散 + 每次新分配 3 个 1MB 数组，
// 小城（几十格路）也要 30~50ms/天（12x 快进 = 每 5 秒卡一下，拖路时每格卡一下）；改成只遍历道路格后小城是微秒级
export function ensureRoadList(s) {
  if (s._roadList && s._roadCount === s.roadCount) return s._roadList;
  const n = N * N, R = s.roads;
  let cnt = 0;
  for (let i = 0; i < n; i++) if (R[i]) cnt++;
  const list = new Int32Array(cnt);
  const rc = s._rcIdx && s._rcIdx.length === n ? s._rcIdx : new Int32Array(n);
  rc.fill(-1);
  let k = 0;
  for (let i = 0; i < n; i++) if (R[i]) { list[k] = i; rc[i] = k; k++; }
  s._roadList = list; s._rcIdx = rc; s._roadCount = s.roadCount;
  return list;
}

// 每日结算一次：按建筑分布生成出行源，沿路网做多轮扩散得到每条道路的流量
// v2.6：只遍历道路格（稀疏），缓冲区挂在 state 上复用
export function updateTraffic(s) {
  const n = N * N;
  if (!s.traffic || s.traffic.length !== n) s.traffic = new Float32Array(n);
  const R = s.roads;
  const list = ensureRoadList(s);
  const rc = s._rcIdx;
  const m = list.length;
  // 道路被拆后遗留的流量值清掉（只清上一次写入过、现在已不是道路的格）
  const prev = s._trafficCells;
  if (prev && prev !== list) { for (let k = 0; k < prev.length; k++) { const c = prev[k]; if (rc[c] < 0) s.traffic[c] = 0; } }
  s._trafficCells = list;
  if (!m) {
    s.congestionBase = 0; s.congestion = 0; s.trafficMax = 0;
    s.trafficVersion = (s.trafficVersion || 0) + 1;
    return 0;
  }
  let buf = s._tBuf;
  if (!buf || buf.m !== m) buf = s._tBuf = { m, src: new Float32Array(m), cur: new Float32Array(m), nxt: new Float32Array(m), flow: new Float32Array(m) };
  buf.src.fill(0); buf.flow.fill(0);
  const src = buf.src;
  const bs = s.buildings;
  for (let k = 0; k < bs.length; k++) {
    const b = bs[k];
    if (!b.powered || !b.watered) continue;
    const cap = computeCap(b.type, b.level, b.dens === undefined ? 1 : b.dens);
    // 住宅按居民出行、商业/办公按岗位通勤、工业按产业类型折算日出行量
    let trips;
    if (b.type === ZONE_R) trips = cap * 0.9;
    else if (b.type === ZONE_C) trips = cap * 1.1;
    else if (b.type === ZONE_O) trips = cap * 1.05;
    else trips = cap * 0.85 * ((IND_SPECS[b.spec || 0] || IND_SPECS[0]).prod);
    if (trips <= 0) continue;
    let cnt = 0;
    for (const [dx, dz] of DIRS) {
      const nx = b.x + dx, nz = b.z + dz;
      if (!inBounds(nx, nz)) continue;
      const t = R[idx(nx, nz)];
      if (isGroundType(t)) cnt++;
    }
    if (!cnt) continue;
    const per = trips / cnt;
    for (const [dx, dz] of DIRS) {
      const nx = b.x + dx, nz = b.z + dz;
      if (!inBounds(nx, nz)) continue;
      const t = R[idx(nx, nz)];
      if (isGroundType(t)) src[rc[idx(nx, nz)]] += per;
    }
  }
  // 出行量沿路网做 8 轮扩散：流量 = 随机步行者期望经过次数（单行道只顺向流出）
  let cur = src, nxt = buf.nxt;
  const flow = buf.flow;
  for (let it = 0; it < 8; it++) {
    nxt.fill(0);
    let any = false;
    for (let k = 0; k < m; k++) {
      const v = cur[k];
      if (v <= 0.0001) continue;
      const i = list[k];
      const t = R[i];
      if (!t || isPathType(t)) continue;
      flow[k] += v;
      const x = i % N, z = (i / N) | 0;
      if (isOneWayType(t)) {
        const d = oneWayDirOf(s, x, z);
        const nx = x + d[0], nz = z + d[1];
        if (inBounds(nx, nz)) { const ni = idx(nx, nz); if (R[ni] > 0 && !isPathType(R[ni])) { nxt[rc[ni]] += v; any = true; } }
      } else {
        let c = 0;
        for (let q = 0; q < 4; q++) {
          const nx = x + DIRS[q][0], nz = z + DIRS[q][1];
          if (inBounds(nx, nz) && R[idx(nx, nz)] > 0 && !isPathType(R[idx(nx, nz)])) c++;
        }
        if (!c) continue;
        const share = v / c;
        for (let q = 0; q < 4; q++) {
          const nx = x + DIRS[q][0], nz = z + DIRS[q][1];
          if (inBounds(nx, nz) && R[idx(nx, nz)] > 0 && !isPathType(R[idx(nx, nz)])) { nxt[rc[idx(nx, nz)]] += share; any = true; }
        }
      }
    }
    const tmp = cur; cur = nxt; nxt = tmp;
    if (!any) break;
  }
  let jamSum = 0, maxLoad = 0;
  const metroMap = metroCorridor(s);
  const nRoute = s.busRoutes ? s.busRoutes.length : 0;
  const netBus = s._net && s._net.bus;
  const mul = s.trafficMul && s.trafficMul !== 1 ? s.trafficMul : 1;
  for (let k = 0; k < m; k++) {
    const i = list[k];
    const t = R[i];
    // v5.0：步行 / 骑行道不走汽车，流量恒为 0
    if (isPathType(t)) { s.traffic[i] = 0; continue; }
    let load = flow[k] * FLOW_K / capOf(t);
    // 公交覆盖 / 公交专用道：把一部分私家车出行转移到公交，路段流量打八折
    if (netBus && netBus[i]) load *= 0.78;
    const v6o = s.v6 && s.v6.ordinances;
    if (ROAD_INFO[t] && ROAD_INFO[t].kind === 'bus') load *= (v6o && v6o.transitFirst) ? 0.82 : 0.9;
    // v6.0：交通管理 —— 红绿灯相位策略
    const sig = s.v6 && s.v6.signal;
    if (sig === 'mainPriority') load *= capOf(t) >= 1.45 ? 0.93 : 1.015;
    else if (sig === 'greenWave') load *= isOneWayType(t) ? 0.92 : 0.96;
    // v1.8：公交线路把沿线出行转到公交（每条线路 −4%，最多 −16%）；随机事件（暴雪 / 大型活动）整体放大或缩小车流
    if (nRoute) load *= 1 - Math.min(0.16, 0.04 * nRoute);
    // v2.4：地铁沿线分流——每条地铁线 −10%，最多 −30%
    if (metroMap) { const mc = metroMap.get(i); if (mc) load *= 1 - Math.min(0.30, 0.10 * mc); }
    if (mul !== 1) load *= mul;
    // v2.8：雨雪天路面湿滑，车速下降、拥堵 +12% / 雪天 +18%
    if (s.weatherSlow && s.weatherSlow !== 1) load *= s.weatherSlow;
    // v5.0：交通事故 / 抛锚车占用车道 → 该路段通行能力下降；收费站排队（ETC 可缓解）
    if (s._accMap && s._accMap.has(i)) load *= s._accMap.get(i);
    if (s._extCellSet && s._extCellSet.has(i) && s._tollF && s._tollF !== 1) load *= s._tollF;
    s.traffic[i] = load;
    if (load > maxLoad) maxLoad = load;
    jamSum += smooth(JAM_LO, JAM_HI, load);
  }
  s.congestionBase = jamSum / m;   // 平峰时的平均拥堵度 0..1
  s.congestion = clamp(s.congestionBase * rushFactor(s), 0, 1);
  s.trafficMax = maxLoad;
  s.trafficVersion = (s.trafficVersion || 0) + 1;
  return s.congestion;
}

// v2.4：当前最拥堵的道路格（交通管理工具「定位最堵路口」用）
export function worstJamCell(s) {
  if (!s.traffic) return null;
  let best = -1, bi = -1;
  const R = s.roads;
  for (let i = 0; i < s.traffic.length; i++) {
    if (!R[i]) continue;
    const v = s.traffic[i];
    if (v > best) { best = v; bi = i; }
  }
  if (bi < 0 || best <= 0.3) return null;
  return { x: bi % N, z: (bi / N) | 0, load: best, jam: jamOfLoad(best, rushFactor(s)) };
}