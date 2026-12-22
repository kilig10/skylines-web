// 环境模拟（v1.2）：工业 / 电厂 / 焚烧厂 / 污水厂 / 车流产生「污染」与「噪音」，
// 沿网格扩散后与临河、公园、市政覆盖共同决定每个格子的「地价」。
// 结果写进 state.poll / state.noise / state.land（0..100 的 Uint8Array）与 state.env（全城平均）。
import { N, CELL, WORLD, idx, clamp, terrainMap, ZONE_C, ZONE_I, IND_SPECS, ROAD_INFO, PLANT_SPECS } from './config.js';
import { computeStats } from './city.js';

const N2 = N * N;
const HALF = WORLD / 2;

// 4 邻域扩散（自身 0.6 + 四邻合计 0.4，每轮总和仍为 1），每轮乘衰减系数；返回结果数组
// v2.3：带风向偏置——上风向邻格权重 0.15、下风向 0.05，污染羽流会往下风向拉长（windX/windZ 指向风吹去的方向）
function diffuse(base, iters, decay, windX = 0, windZ = 0) {
  let a = base;
  let b = new Float32Array(N2);
  const wW = 0.1 + 0.05 * windX, wE = 0.1 - 0.05 * windX;
  const wN = 0.1 + 0.05 * windZ, wS = 0.1 - 0.05 * windZ;
  for (let it = 0; it < iters; it++) {
    for (let z = 0; z < N; z++) {
      const row = z * N;
      for (let x = 0; x < N; x++) {
        const i = row + x;
        let sum = a[i] * 0.6;
        if (x > 0) sum += a[i - 1] * wW;
        if (x < N - 1) sum += a[i + 1] * wE;
        if (z > 0) sum += a[i - N] * wN;
        if (z < N - 1) sum += a[i + N] * wS;
        b[i] = sum * decay;
      }
    }
    const t = a; a = b; b = t;
  }
  return a;
}

const COV_KEYS = ['edu', 'health', 'police', 'fire', 'bus'];
const COV_W = [8, 7, 5, 4, 5];

export function updateEnvironment(s, stIn) {
  const st = stIn || s.stats || computeStats(s);
  if (!s.land || s.land.length !== N2) s.land = new Uint8Array(N2);
  if (!s.poll || s.poll.length !== N2) s.poll = new Uint8Array(N2);
  if (!s.noise || s.noise.length !== N2) s.noise = new Uint8Array(N2);
  const R = s.roads;
  const tr = s.traffic;
  const polSrc = new Float32Array(N2);
  const noiSrc = new Float32Array(N2);

  // 1) 建筑：工业排污 + 噪音；商业主要产生少量噪音
  // v2.3 政策：「重污染工业限制」工业排污 ×0.65；「环保限行」道路尾气 ×0.55、道路噪音 ×0.8
  const pol = s.policies || {};
  const indMul = pol.indLimit ? 0.65 : 1;
  const roadPolMul = pol.ecoZone ? 0.55 : 1;
  const roadNoiMul = pol.ecoZone ? 0.8 : 1;
  const bs = s.buildings;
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
  const sewageOver = st.sewageCap > 0 && st.sewageUsed >= st.sewageCap * 0.95;
  for (const p of (s.plants || [])) {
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

  // 3) 道路：车流噪音（高速最吵，高架其次）+ 尾气污染
  for (let i = 0; i < N2; i++) {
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

  const polF = diffuse(polSrc, 6, 0.95, s.wind ? s.wind.x : 0, s.wind ? s.wind.z : 0); // 污染：扩散较远（约 2~4 格）+ 下风向漂移
  const noiF = diffuse(noiSrc, 3, 0.9);  // 噪音：更贴近源头

  // 4) 公园加成（离公园越近地价越高）
  const parkB = new Float32Array(N2);
  for (const p of (s.plants || [])) {
    const def = PLANT_SPECS[p.spec];
    if (!def || def.kind !== 'park') continue;
    const rad = def.radius;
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

  // 5) 逐格写结果：地价 = 45 + 临河 + 公园 + 市政覆盖 − 污染×0.3 − 噪音×0.12
  const net = s._net;
  const TM = terrainMap(); // v2.2：25 万格直接查水深缓存，不再逐格遍历 50 多处湖山
  let lSum = 0, pSum = 0, nSum = 0, cN = 0;
  for (let z = 0; z < N; z++) {
    for (let x = 0; x < N; x++) {
      const i = z * N + x;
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