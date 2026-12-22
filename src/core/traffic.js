import { N, idx, inBounds, ZONE_R, ZONE_C, ZONE_I, ROAD_INFO, clamp, isOneWayType, isGroundType } from './config.js';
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
  return clamp(f * night, 0.3, 1.75);
}

// 单行道方向：横向优先向东，否则向南（与渲染层车辆寻路一致）
export function oneWayDirOf(s, x, z) {
  const has = (dx, dz) => inBounds(x + dx, z + dz) && s.roads[idx(x + dx, z + dz)] > 0;
  if (has(1, 0) || has(-1, 0)) return [1, 0];
  if (has(0, 1) || has(0, -1)) return [0, 1];
  return [1, 0];
}

// 由饱和度算拥堵度 0..1
export function jamOfLoad(load, rush = 1) {
  return smooth(JAM_LO, JAM_HI, load * rush);
}

// 每日结算一次：按建筑分布生成出行源，沿路网做多轮扩散得到每条道路的流量
export function updateTraffic(s) {
  const n = N * N;
  if (!s.traffic || s.traffic.length !== n) s.traffic = new Float32Array(n);
  const R = s.roads;
  const src = new Float32Array(n);
  const bs = s.buildings;
  for (let k = 0; k < bs.length; k++) {
    const b = bs[k];
    if (!b.powered || !b.watered) continue;
    const cap = computeCap(b.type, b.level, b.dens === undefined ? 1 : b.dens);
    // 住宅按居民出行、商业/工业按岗位通勤折算日出行量
    const trips = b.type === ZONE_R ? cap * 0.9 : b.type === ZONE_C ? cap * 1.1 : cap * 0.85;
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
      if (isGroundType(t)) src[idx(nx, nz)] += per;
    }
  }
  // 出行量沿路网做 8 轮扩散：流量 = 随机步行者期望经过次数（单行道只顺向流出）
  let cur = src;
  const flow = new Float32Array(n);
  for (let it = 0; it < 8; it++) {
    const nxt = new Float32Array(n);
    let any = false;
    for (let z = 0; z < N; z++) {
      for (let x = 0; x < N; x++) {
        const i = idx(x, z);
        const v = cur[i];
        if (v <= 0.0001 || !R[i]) continue;
        flow[i] += v;
        if (isOneWayType(R[i])) {
          const d = oneWayDirOf(s, x, z);
          const nx = x + d[0], nz = z + d[1];
          if (inBounds(nx, nz) && R[idx(nx, nz)] > 0) { nxt[idx(nx, nz)] += v; any = true; }
        } else {
          let c = 0;
          for (const [dx, dz] of DIRS) {
            const nx = x + dx, nz = z + dz;
            if (inBounds(nx, nz) && R[idx(nx, nz)] > 0) c++;
          }
          if (!c) continue;
          const share = v / c;
          for (const [dx, dz] of DIRS) {
            const nx = x + dx, nz = z + dz;
            if (inBounds(nx, nz) && R[idx(nx, nz)] > 0) { nxt[idx(nx, nz)] += share; any = true; }
          }
        }
      }
    }
    cur = nxt;
    if (!any) break;
  }
  let jamSum = 0, cnt = 0, maxLoad = 0;
  for (let i = 0; i < n; i++) {
    const t = R[i];
    if (!t) { s.traffic[i] = 0; continue; }
    let load = flow[i] * FLOW_K / capOf(t);
    // 公交覆盖 / 公交专用道：把一部分私家车出行转移到公交，路段流量打八折
    if (s._net && s._net.bus && s._net.bus[i]) load *= 0.78;
    if (ROAD_INFO[t] && ROAD_INFO[t].kind === 'bus') load *= 0.9;
    // v1.8：公交线路把沿线出行转到公交（每条线路 −4%，最多 −16%）；随机事件（暴雪 / 大型活动）整体放大或缩小车流
    const nRoute = s.busRoutes ? s.busRoutes.length : 0;
    if (nRoute) load *= 1 - Math.min(0.16, 0.04 * nRoute);
    if (s.trafficMul && s.trafficMul !== 1) load *= s.trafficMul;
    s.traffic[i] = load;
    if (load > maxLoad) maxLoad = load;
    jamSum += smooth(JAM_LO, JAM_HI, load);
    cnt++;
  }
  s.congestionBase = cnt ? jamSum / cnt : 0;   // 平峰时的平均拥堵度 0..1
  s.congestion = clamp(s.congestionBase * rushFactor(s), 0, 1);
  s.trafficMax = maxLoad;
  s.trafficVersion = (s.trafficVersion || 0) + 1;
  return s.congestion;
}