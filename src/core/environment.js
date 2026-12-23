// 环境模拟（v1.2）：工业 / 电厂 / 焚烧厂 / 污水厂 / 车流产生「污染」与「噪音」，
// 沿网格扩散后与临河、公园、市政覆盖共同决定每个格子的「地价」。
// 结果写进 state.poll / state.noise / state.land（0..100 的 Uint8Array）与 state.env（全城平均）。
//
// v2.6 性能重写：原来每天对 500×500 = 25 万格做 6 轮污染扩散 + 3 轮噪音扩散 + 5 项覆盖逐格判定，
// 并且每次新分配 5 个 1MB 的 Float32Array；小城（几十格路）也要 40~80ms/天 → 12x 快进时每 5 秒卡一下。
// 现在：
//   · 只算「活跃包围盒」= 所有道路 / 建筑 / 设施的外接矩形外扩 30 格（污染 6 轮扩散 + 公园最大半径 28 格都在这个范围内），
//     包围盒外没有污染源、没有覆盖、没有公园 → 地价 = 静态底数（45 + 临湖/临河加成），污染 = 噪音 = 0；
//   · 扩散用的 5 个缓冲挂在 state 上复用，不再每天分配；
//   · 包围盒缩小时，把上一次算过、这次在盒外的格子重置回静态值，不会残留旧数据。
import { N, CELL, WORLD, idx, clamp, terrainMap, ZONE_C, ZONE_I, IND_SPECS, ROAD_INFO, PLANT_SPECS } from './config.js';
import { computeStats } from './city.js';
import { ensureRoadList } from './traffic.js';

const N2 = N * N;
const ENV_PAD = 30;

// 4 邻域扩散（自身 0.6 + 四邻合计 0.4，每轮总和仍为 1），每轮乘衰减系数；只在 [x0..x1]×[z0..z1] 的包围盒内计算，返回结果数组
// v2.3：带风向偏置——上风向邻格权重 0.15、下风向 0.05，污染羽流会往下风向拉长（windX/windZ 指向风吹去的方向）
function diffuseBox(a, b, x0, x1, z0, z1, iters, decay, windX = 0, windZ = 0) {
  const wW = 0.1 + 0.05 * windX, wE = 0.1 - 0.05 * windX;
  const wN = 0.1 + 0.05 * windZ, wS = 0.1 - 0.05 * windZ;
  let src = a, dst = b;
  for (let it = 0; it < iters; it++) {
    for (let z = z0; z <= z1; z++) {
      const row = z * N;
      for (let x = x0; x <= x1; x++) {
        const i = row + x;
        let sum = src[i] * 0.6;
        if (x > x0) sum += src[i - 1] * wW;
        if (x < x1) sum += src[i + 1] * wE;
        if (z > z0) sum += src[i - N] * wN;
        if (z < z1) sum += src[i + N] * wS;
        dst[i] = sum * decay;
      }
    }
    const t = src; src = dst; dst = t;
  }
  return src;
}

// 把某个矩形区域重置为「无源状态」：污染 / 噪音 = 0，地价 = 静态底数
function clearBox(s, bb) {
  if (!bb) return;
  const base = s._landBase, land = s.land, poll = s.poll, noise = s.noise;
  for (let z = bb.z0; z <= bb.z1; z++) {
    const row = z * N;
    for (let x = bb.x0; x <= bb.x1; x++) {
      const i = row + x;
      poll[i] = 0; noise[i] = 0; land[i] = Math.round(clamp(base[i], 5, 100));
    }
  }
}

const COV_KEYS = ['edu', 'health', 'police', 'fire', 'bus'];
const COV_W = [8, 7, 5, 4, 5];

export function updateEnvironment(s, stIn) {
  const st = stIn || s.stats || computeStats(s);
  if (!s.land || s.land.length !== N2) { s.land = new Uint8Array(N2); s._landBase = null; s._envBox = null; }
  if (!s.poll || s.poll.length !== N2) s.poll = new Uint8Array(N2);
  if (!s.noise || s.noise.length !== N2) s.noise = new Uint8Array(N2);
  const R = s.roads;
  const tr = s.traffic;
  const TM = terrainMap(); // v2.2：25 万格直接查水深缓存，不再逐格遍历 50 多处湖山
  // 静态「地价底数」= 45 + 临河 / 临湖加成（只算一次；玩家地形改造后会重建）
  if (!s._landBase || s._landBaseVer !== TM.ver) {
    const base = s._landBase && s._landBase.length === N2 ? s._landBase : new Float32Array(N2);
    for (let i = 0; i < N2; i++) {
      const b = 45 + Math.min(1, TM.depth[i] * 2.2) * 12;
      base[i] = b;
      s.land[i] = Math.round(clamp(b, 5, 100));
    }
    s._landBase = base; s._landBaseVer = TM.ver; s._envBox = null;
  }
  // 缓冲挂在 state 上复用
  let B = s._envBuf;
  if (!B) B = s._envBuf = { polSrc: new Float32Array(N2), polTmp: new Float32Array(N2), noiSrc: new Float32Array(N2), noiTmp: new Float32Array(N2), park: new Float32Array(N2) };
  const polSrc = B.polSrc, noiSrc = B.noiSrc, parkB = B.park;
  const bs = s.buildings;
  const plants = s.plants || [];
  const list = ensureRoadList(s);

  // 0) 活跃包围盒：道路 + 建筑 + 设施的外接矩形，外扩 ENV_PAD 格
  // v4.0 性能：v3.1 的城际高速（省里养护、单向、不归玩家）不参与环境模拟——否则包围盒会被从城区一直拉到地图边缘（约 9 倍面积）
  let extSet = s._extCellSet;
  if (!extSet || extSet._stubs !== (s.external && s.external.stubs)) {
    extSet = null;
    if (s.external && s.external.stubs && s.external.stubs.length) {
      extSet = new Set();
      for (const st of s.external.stubs) for (const c of st.cells) extSet.add(c[0] + c[1] * N);
    }
    s._extCellSet = extSet || new Set();
    s._extCellSet._stubs = s.external && s.external.stubs;
  }
  const extSkip = s._extCellSet;
  let minx = N, maxx = -1, minz = N, maxz = -1;
  for (let k = 0; k < list.length; k++) { const i = list[k]; if (extSkip.has(i)) continue; const x = i % N, z = (i / N) | 0; if (x < minx) minx = x; if (x > maxx) maxx = x; if (z < minz) minz = z; if (z > maxz) maxz = z; }
  for (let k = 0; k < bs.length; k++) { const b = bs[k]; if (b.x < minx) minx = b.x; if (b.x > maxx) maxx = b.x; if (b.z < minz) minz = b.z; if (b.z > maxz) maxz = b.z; }
  for (let k = 0; k < plants.length; k++) { const p = plants[k]; if (p.x < minx) minx = p.x; if (p.x > maxx) maxx = p.x; if (p.z < minz) minz = p.z; if (p.z > maxz) maxz = p.z; }
  const sewageOver = st.sewageCap > 0 && st.sewageUsed >= st.sewageCap * 0.95;
  if (maxx < 0) {
    // 空地图：没有任何源
    clearBox(s, s._envBox);
    s._envBox = null;
    s.env = { land: 50, poll: 0, noise: 0, sewageOver };
    s.envVersion = (s.envVersion || 0) + 1;
    return s.env;
  }
  const x0 = Math.max(0, minx - ENV_PAD), x1 = Math.min(N - 1, maxx + ENV_PAD);
  const z0 = Math.max(0, minz - ENV_PAD), z1 = Math.min(N - 1, maxz + ENV_PAD);
  // 上一次算过、这次落到新包围盒之外的格子重置（包围盒一般是只增不减，缩小时才会走到这里）
  const ob = s._envBox;
  if (ob) {
    const base = s._landBase, land = s.land, poll = s.poll, noise = s.noise;
    for (let z = ob.z0; z <= ob.z1; z++) {
      const row = z * N;
      for (let x = ob.x0; x <= ob.x1; x++) {
        if (x >= x0 && x <= x1 && z >= z0 && z <= z1) continue;
        const i = row + x;
        poll[i] = 0; noise[i] = 0; land[i] = Math.round(clamp(base[i], 5, 100));
      }
    }
  }
  s._envBox = { x0, x1, z0, z1 };
  // 把包围盒内的源数组清零（逐行 fill，很快）
  for (let z = z0; z <= z1; z++) { const a = z * N + x0, b2 = z * N + x1 + 1; polSrc.fill(0, a, b2); noiSrc.fill(0, a, b2); parkB.fill(0, a, b2); }

  // 1) 建筑：工业排污 + 噪音；商业主要产生少量噪音
  // v2.3 政策：「重污染工业限制」工业排污 ×0.65；「环保限行」道路尾气 ×0.55、道路噪音 ×0.8
  const pol = s.policies || {};
  const indMul = pol.indLimit ? 0.65 : 1;
  const roadPolMul = pol.ecoZone ? 0.55 : 1;
  const roadNoiMul = pol.ecoZone ? 0.8 : 1;
  for (let k = 0; k < bs.length; k++) {
    const b = bs[k];
    const i = idx(b.x, b.z);
    const lv = (b.level || 1) - 1;
    const dm = b.dens === 2 ? 1.5 : b.dens === 1 ? 1.15 : 1;
    if (b.type === ZONE_I) {
      // v2.4：按产业类型区分污染（农业 / 林业很干净，矿业 / 石油污染更重）
      const sp = (b.spec && IND_SPECS[b.spec]) || IND_SPECS[0];
      polSrc[i] += (220 + lv * 80) * dm * indMul * sp.poll;
      noiSrc[i] += (70 + lv * 20) * dm * (0.7 + 0.3 * sp.poll);
    } else if (b.type === ZONE_C) {
      noiSrc[i] += 22 + lv * 10;
    }
  }

  // 2) 设施：电厂 / 焚烧厂 / 污水厂 排放（污水厂满负荷时排放约为正常 2.6 倍）
  for (let k = 0; k < plants.length; k++) {
    const p = plants[k];
    const i = idx(p.x, p.z);
    switch (p.spec) {
      case 'power1': polSrc[i] += 150; noiSrc[i] += 70; break;
      case 'power2': polSrc[i] += 430; noiSrc[i] += 150; break;
      case 'power3': polSrc[i] += 45; noiSrc[i] += 50; break;
      case 'garbage1': polSrc[i] += 110; noiSrc[i] += 55; break;
      case 'garbage2': polSrc[i] += 330; noiSrc[i] += 110; break;
      case 'sewage1': polSrc[i] += sewageOver ? 380 : 140; break;
      case 'sewage2': polSrc[i] += sewageOver ? 640 : 240; break;
      default: break;
    }
  }

  // 3) 道路：车流噪音（高速最吵，高架其次）+ 尾气污染（只遍历道路格）；城际高速不计入
  for (let k = 0; k < list.length; k++) {
    const i = list[k];
    if (extSkip.has(i)) continue;
    const t = R[i];
    if (!t) continue;
    const def = ROAD_INFO[t];
    const load = tr ? Math.min(tr[i] || 0, 2.2) : 0;
    const kind = def ? def.kind : 'street';
    if (kind === 'tunnel') continue; // 隧道在地下：不产生地面噪音与尾气
    const nk = kind === 'highway' ? 300 : kind === 'elev' ? 120 : kind === 'bus' ? 140 : kind === 'round' ? 95 : 150;
    noiSrc[i] += Math.min(620, 30 + load * nk) * roadNoiMul;
    polSrc[i] += load * (kind === 'highway' ? 42 : 18) * roadPolMul;
  }

  const windX = s.wind ? s.wind.x : 0, windZ = s.wind ? s.wind.z : 0;
  const polF = diffuseBox(polSrc, B.polTmp, x0, x1, z0, z1, 6, 0.95, windX, windZ); // 污染：扩散较远（约 2~4 格）+ 下风向漂移
  const noiF = diffuseBox(noiSrc, B.noiTmp, x0, x1, z0, z1, 3, 0.9);  // 噪音：更贴近源头

  // 4) 公园加成（离公园越近地价越高）
  for (let k = 0; k < plants.length; k++) {
    const p = plants[k];
    const def = PLANT_SPECS[p.spec];
    if (!def || def.kind !== 'park') continue;
    // v2.8：公园预算拨款同样影响地价加成半径
    let rad = def.radius;
    if (s.budgetAdj && s.budgetAdj.park !== undefined) rad = Math.max(1, Math.round(rad * (0.6 + 0.4 * Math.max(50, Math.min(150, s.budgetAdj.park || 100)) / 100)));
    const strength = p.spec === 'park2' ? 20 : 12;
    for (let dz = -rad; dz <= rad; dz++) {
      const z = p.z + dz;
      if (z < 0 || z >= N) continue;
      for (let dx = -rad; dx <= rad; dx++) {
        const x = p.x + dx;
        if (x < 0 || x >= N) continue;
        const d = Math.sqrt(dx * dx + dz * dz);
        if (d > rad) continue;
        const i = z * N + x;
        const v = strength * (1 - 0.7 * (d / rad));
        if (v > parkB[i]) parkB[i] = v;
      }
    }
  }

  // 5) 逐格写结果（只在包围盒内）：地价 = 45 + 临河 + 公园 + 市政覆盖 − 污染×0.3 − 噪音×0.12
  const net = s._net;
  let lSum = 0, pSum = 0, nSum = 0, cN = 0;
  for (let z = z0; z <= z1; z++) {
    const row = z * N;
    for (let x = x0; x <= x1; x++) {
      const i = row + x;
      const poll = clamp(polF[i], 0, 100);
      const noi = clamp(noiF[i], 0, 100);
      s.poll[i] = Math.round(poll);
      s.noise[i] = Math.round(noi);
      const rd = TM.depth[i]; // 临河 / 临湖（v2.1 湖泊同样抬升地价）
      let lv = 45 + Math.min(1, rd * 2.2) * 12 + parkB[i];
      for (let k = 0; k < COV_KEYS.length; k++) {
        const arr = net && net[COV_KEYS[k]];
        let ok = false;
        if (arr) {
          ok = !!arr[i];
          if (!ok) {
            if (x > 0 && arr[i - 1]) ok = true;
            else if (x < N - 1 && arr[i + 1]) ok = true;
            else if (z > 0 && arr[i - N]) ok = true;
            else if (z < N - 1 && arr[i + N]) ok = true;
          }
        } else {
          const bi = s.bGrid[i];
          const b = bi >= 0 ? bs[bi] : null;
          if (b) {
            const key = COV_KEYS[k];
            ok = !!(key === 'edu' ? b.covEdu : key === 'health' ? b.covHealth : key === 'police' ? b.covPolice : key === 'fire' ? b.covFire : b.covBus);
          }
        }
        if (ok) lv += COV_W[k];
      }
      lv -= poll * 0.3 + noi * 0.12;
      // v5.0：污水超载 / 旱季缺水 → 地价下降（沿河最明显）
      lv -= ((s.sewOver || 0) * 12 + (s.drought || 0) * 4) * (0.4 + Math.min(1, rd * 2.2) * 0.6);
      const lvf = clamp(lv, 5, 100);
      s.land[i] = Math.round(lvf);
      const bi = s.bGrid[i];
      if (bi >= 0) { lSum += lvf; pSum += poll; nSum += noi; cN++; }
    }
  }

  s.env = {
    land: cN ? Math.round(lSum / cN) : 50,
    poll: cN ? Math.round(pSum / cN) : 0,
    noise: cN ? Math.round(nSum / cN) : 0,
    sewageOver,
  };
  s.envVersion = (s.envVersion || 0) + 1;
  return s.env;
}