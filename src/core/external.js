// ============ v3.1：对外城际高速 —— 像 CS2 一样，车辆从地图边界沿高速驶来，玩家把路接到高速末端就能「打通外部城市」 ============
// · 新游戏 / 旧存档读入时，在地图上自动铺设两条通向城外的单向高速（西侧 / 北侧），终点停在初始解锁城区（[200,300)²）外 1 格处；
// · 高速会绕开河湖 / 山坡 / 已有建筑；已有存档里玩家已经修过的路不会被覆盖（也就等于已接通）；
// · 只要玩家的任何一条路与高速任意一格四邻相接 → 该高速判定为「已打通」→ 发放首次打通奖励，之后每月有边贸收入、商业/工业/办公需求提升；
// · 车辆本身由渲染层（view.js）按「过境车流 + 外部通勤/游客」模拟：未打通时车只在高速上跑过境，打通后才会拐进城市。
import { N, idx, inBounds, isBankCell } from './config.js';

export const EXT_VERSION = 1;
const U0 = 200, U1 = 300; // 初始解锁的城区范围 [200, 300)
const EXTDIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];

// 高速路线是否可占用该格（避开水面 / 山坡 / 已有规划 / 建筑 / 非高速道路）
function stubBlocked(s, x, z) {
  if (!inBounds(x, z)) return true;
  if (isBankCell(x, z)) return true;
  const i = idx(x, z);
  if (s.zones && s.zones[i]) return true;
  if (s.bGrid && s.bGrid[i] >= 0) return true;
  if (s.uGrid && s.uGrid[i] >= 0) return true;
  const r = s.roads ? s.roads[i] : 0;
  if (r && r !== 8) return true; // 玩家已修的其它道路：不覆盖，让路线绕开
  return false;
}

// 小顶堆 Dijkstra：在 (格, 行进方向) 状态空间里找一条尽量笔直、少拐弯的路线
// pref: 行进主方向（西侧高速向东 = 0，北侧高速向南 = 2）
function routeStub(s, sources, isGoal, pref, name) {
  const nState = N * N * 4;
  const dist = new Map();
  const prev = new Map();
  const hId = [], hF = [];
  const push = (id, f) => {
    let i = hId.length; hId.push(id); hF.push(f);
    while (i > 0) { const p = (i - 1) >> 1; if (hF[p] <= hF[i]) break; [hId[p], hId[i]] = [hId[i], hId[p]]; [hF[p], hF[i]] = [hF[i], hF[p]]; i = p; }
  };
  const pop = () => {
    const top = hId[0];
    const lid = hId.pop(), lf = hF.pop();
    if (hId.length) {
      hId[0] = lid; hF[0] = lf;
      let i = 0;
      for (;;) {
        const l = i * 2 + 1, r = l + 1; let m = i;
        if (l < hId.length && hF[l] < hF[m]) m = l;
        if (r < hId.length && hF[r] < hF[m]) m = r;
        if (m === i) break;
        [hId[m], hId[i]] = [hId[i], hId[m]]; [hF[m], hF[i]] = [hF[i], hF[m]]; i = m;
      }
    }
    return top;
  };
  const prefDx = EXTDIRS[pref][0], prefDz = EXTDIRS[pref][1];
  for (const [x, z] of sources) {
    if (stubBlocked(s, x, z)) continue;
    const cell = idx(x, z);
    const id = (cell << 2) | pref;
    if (dist.has(id)) continue;
    dist.set(id, 0); prev.set(id, -1);
    push(id, 0);
  }
  let found = -1, iter = 0;
  while (hId.length && iter++ < 400000) {
    const id = pop();
    const cell = id >> 2, dir = id & 3;
    const x = cell % N, z = (cell / N) | 0;
    if (isGoal(x, z)) { found = id; break; }
    const d0 = dist.get(id);
    for (let nd = 0; nd < 4; nd++) {
      const dx = EXTDIRS[nd][0], dz = EXTDIRS[nd][1];
      const nx = x + dx, nz = z + dz;
      if (!inBounds(nx, nz)) continue;
      // 主干道上不贴着地图边线走（除起点本身）
      if (pref === 0 && nx === 0) continue;
      if (pref === 2 && nz === 0) continue;
      if (stubBlocked(s, nx, nz)) continue;
      // 方向代价：顺着进城方向最便宜，横移略贵，逆行很贵 → 路线基本笔直、只在必要时绕水绕山
      let w;
      if (dx === prefDx && dz === prefDz) w = 1;
      else if (dx === -prefDx && dz === -prefDz) w = 7;
      else w = 1.55;
      if (nd !== dir) w += 2.6; // 拐弯惩罚
      const ncell = idx(nx, nz);
      const nid = (ncell << 2) | nd;
      const ncost = d0 + w;
      const old = dist.get(nid);
      if (old === undefined || ncost < old - 1e-9) {
        dist.set(nid, ncost); prev.set(nid, id);
        const h = Math.abs(nx - (pref === 0 ? U0 - 1 : nx)) + Math.abs(nz - (pref === 2 ? U0 - 1 : nz));
        push(nid, ncost + h * 0.25);
      }
    }
  }
  if (found < 0) return null;
  const cells = [];
  for (let id = found; id !== -1 && id !== undefined; id = prev.get(id)) {
    const cell = id >> 2;
    cells.push([cell % N, (cell / N) | 0]);
  }
  cells.reverse();
  return cells.length >= 8 ? { id: pref === 0 ? 'west' : 'north', name, cells } : null;
}

function buildStub(s, pref) {
  if (pref === 0) {
    const sources = [];
    for (let z = 205; z < 295; z++) sources.push([0, z]);
    return routeStub(s, sources, (x, z) => x === U0 - 1 && z >= U0 && z < U1, 0, '西侧城际高速');
  }
  const sources = [];
  for (let x = 205; x < 295; x++) sources.push([x, 0]);
  return routeStub(s, sources, (x, z) => z === U0 - 1 && x >= U0 && x < U1, 2, '北侧城际高速');
}

function stubSetOf(st) {
  const set = new Set();
  for (const c of st.cells) set.add(c[0] + c[1] * N);
  return set;
}

// 重新判定每条高速是否已和玩家路网接通：高速任意一格的 4 邻格里有「不属于高速的道路」即视为接通
function refreshConn(s) {
  const ext = s.external;
  if (!ext) return;
  let any = false;
  for (const st of ext.stubs || []) {
    const set = stubSetOf(st);
    let conn = false;
    for (const [x, z] of st.cells) {
      for (const [dx, dz] of EXTDIRS) {
        const nx = x + dx, nz = z + dz;
        if (!inBounds(nx, nz)) continue;
        const ni = idx(nx, nz);
        if (set.has(ni)) continue;
        if (s.roads[ni] > 0) { conn = true; break; }
      }
      if (conn) break;
    }
    st.connected = conn;
    if (conn) any = true;
  }
  ext.connected = any;
  ext.connStubs = (ext.stubs || []).filter((st) => st.connected).length;
  ext._sig = s.roadCount;
}

// 确保 state 上有对外高速数据（新游戏 / 读旧存档 / 导入存档时调用；幂等）
export function ensureExternal(s) {
  if (!s) return null;
  if (s.external && s.external.version === EXT_VERSION && Array.isArray(s.external.stubs)) {
    if (s.external._sig !== s.roadCount) refreshConn(s);
    return s.external;
  }
  const stubs = [];
  for (const pref of [0, 2]) {
    try {
      const st = buildStub(s, pref);
      if (st) stubs.push(st);
    } catch (_) { /* 地形异常时跳过着一条 */ }
  }
  // 铺高速：只填空格为高速公路（8），不动玩家已有道路
  let add = 0;
  for (const st of stubs) {
    for (const [x, z] of st.cells) {
      const i = idx(x, z);
      if (s.roads[i] === 0) {
        s.roads[i] = 8;
        if (s.zones) s.zones[i] = 0;
        add++;
      }
    }
    st.entry = st.cells[0];
    st.end = st.cells[st.cells.length - 1];
    st.connected = false;
  }
  if (add > 0) {
    s.roadCount = (s.roadCount || 0) + add;
    s._roadList = null;
    if (s.traffic && s.traffic.length === N * N) { /* 新格流量为 0，无需处理 */ }
    s.dirtyRoads = true;
  }
  s.external = { version: EXT_VERSION, stubs, connected: false, connStubs: 0, rewarded: false, connDay: null, reward: 0, _sig: -1 };
  refreshConn(s);
  return s.external;
}

// 每帧调用（内部按道路数变化做门控，开销可忽略）：刷新接通状态；首次打通时发奖励 + 全城提示
export function checkExternal(s) {
  const ext = ensureExternal(s);
  if (!ext) return null;
  if (ext._sig !== s.roadCount) refreshConn(s);
  if (ext.connected && !ext.rewarded) {
    ext.rewarded = true;
    ext.connDay = s.day || 0;
    ext.reward = 5000;
    s.money = (s.money || 0) + ext.reward;
    s.lastEvent = { day: s.day, text: '🎉 已打通外部城市！奖励 ¥5,000 —— 城外通勤车与游客会沿高速驶入，商业 / 工业 / 办公需求提升，每月还有边贸收入' };
    s.lastEventKind = 'ext';
    ext._justConnected = true;
  }
  return ext;
}

// 对外高速格的索引集合（养护费不走玩家账；由「省里」维护）
export function externalOwnSet(s) {
  const set = new Set();
  const ext = s && s.external;
  if (!ext || !ext.stubs) return set;
  for (const st of ext.stubs) for (const c of st.cells) set.add(c[0] + c[1] * N);
  return set;
}