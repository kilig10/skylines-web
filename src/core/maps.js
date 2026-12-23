// v6.0：可选地图预设 + 真实河流（Catmull-Rom 样条河道 / 宽度渐变 / 城市河湾与分汊 / 沙洲）
// 坐标与世界一致：x 向东、z 向南，范围 ±2000。valley（河谷平原）沿用 config.js 里的旧地貌函数，保证老存档一致。
export const MAP_LIST = [
  { id: 'valley', name: '河谷平原', icon: '🏞️', desc: '经典地图：南北向大河蜿蜒穿过中央平原，湖湾与丘陵散布四周，最适合新手起步。', tags: ['平原', '大河', '经典'] },
  { id: 'coast', name: '海湾半岛', icon: '🌊', desc: '东侧与南侧是开阔海湾，一条河口河自北向南注入海湾，西侧背靠雪山。适合做港口旅游城市。', tags: ['海岸', '河口', '半岛'] },
  { id: 'basin', name: '山间盆地', icon: '🏔️', desc: '雪山环绕的中央盆地，大河从北侧山口流入、在盆地内摆出大弯后向西南流出。城市只能向盆地内部生长。', tags: ['盆地', '雪山', '河曲'] },
  { id: 'delta', name: '千岛三角洲', icon: '🏝️', desc: '两条主河道与多条汊流交错，切出大小不一的河心岛与沙洲。修桥成本高，但水运和景观得天独厚。', tags: ['三角洲', '群岛', '汊流'] },
  { id: 'canyon', name: '高原峡谷', icon: '⛰️', desc: '红土高原被一条深切峡谷河一分为二，两岸是台地，跨河通道稀缺。开局需要尽快修桥连通两岸。', tags: ['高原', '峡谷', '台地'] },
  { id: 'archipelago', name: '群岛海湾', icon: '🧭', desc: '大片海面中散布多座岛屿，中央主岛平坦适合建城，四周小岛可乘渡轮到达。', tags: ['海岛', '渡轮', '群岛'] },
];

// v6.2：每张地图的专属机制（桥隧造价、维护费、冬季供暖、水运补贴等），让 6 张图不只是地形不同
export const MAP_TRAITS = {
  valley:    { name: '沃土平原', desc: '农产与居住需求旺盛：住宅需求 +6%，道路维护 −8%', bridgeMul: 1.0,  roadUpkeepMul: 0.92, resBonus: 1.06, winterHeat: 1.0, ferrySub: 0 },
  coast:     { name: '港口贸易', desc: '港口城市：商业需求 +8%，渡轮运营补贴 +25%', bridgeMul: 1.05, roadUpkeepMul: 1.0,  comBonus: 1.08, winterHeat: 1.0, ferrySub: 0.25 },
  basin:     { name: '严寒供暖', desc: '冬季严寒：供暖压力更大，但山谷防风度好——高架/桥梁造价 −5%', bridgeMul: 0.95, roadUpkeepMul: 1.0,  winterHeat: 1.25, ferrySub: 0 },
  delta:     { name: '水乡泽国', desc: '河网密布：桥梁/高架造价 +28%，渡轮运营补贴 +40%，景观满意度 +3', bridgeMul: 1.28, roadUpkeepMul: 1.05, ferrySub: 0.40, happyBonus: 3 },
  canyon:    { name: '峡谷飞虹', desc: '深切峡谷：桥梁/高架造价 +35%，隧道造价 −15%，跨河通道稀缺', bridgeMul: 1.35, tunnelMul: 0.85, roadUpkeepMul: 1.0, ferrySub: 0 },
  archipelago: { name: '海岛渡轮', desc: '群岛城市：渡轮运营补贴 +60%，桥梁/高架造价 +20%，旅游收入 +10%', bridgeMul: 1.20, roadUpkeepMul: 1.0, ferrySub: 0.60, tourBonus: 1.10 },
};
export function getMapTrait(id) { return MAP_TRAITS[id] || MAP_TRAITS.valley; }

// 每条河道：pts 控制点，core/bank 河心与河岸半宽，taper [上游, 下游] 宽度倍率，braid 分汊
const RAW = {
  valley: { legacy: true },
  coast: {
    channels: [
      { pts: [[-560, -2120], [-420, -1500], [-210, -980], [60, -640], [360, -420], [620, -170], [770, 180], [700, 560], [860, 900], [1120, 1040]], core: 11, bank: 23, taper: [0.55, 1.5], meander: 0.22, braid: true },
    ],
    lakes: [
      // 外海：东侧与南侧（超大椭圆，中心在地图外）
      { x: 2750, z: 1450, rx: 1150, rz: 2100 },
      { x: 2450, z: -1250, rx: 800, rz: 1050 },
      { x: 1500, z: 2550, rx: 1900, rz: 780 },
      { x: 150, z: 1020, rx: 120, rz: 96 },     // 内陆小湖
      { x: -780, z: 420, rx: 95, rz: 150 },     // 西麓湖
    ],
    hills: [
      { x: -1450, z: -900, rx: 260, rz: 320, h: 48 }, { x: -1650, z: 250, rx: 220, rz: 260, h: 36 },
      { x: -900, z: -1550, rx: 240, rz: 190, h: 42 }, { x: 1240, z: -620, rx: 170, rz: 210, h: 30 },
      { x: -380, z: -620, rx: 120, rz: 95, h: 18 }, { x: 980, z: -1100, rx: 150, rz: 110, h: 20 },
      { x: -620, z: 1180, rx: 190, rz: 140, h: 26 },
    ],
  },
  basin: {
    channels: [
      { pts: [[120, -2140], [60, -1500], [-40, -1160], [-180, -880], [-60, -620], [240, -380], [400, 20], [180, 400], [-160, 620], [-380, 900], [-520, 1360], [-620, 2120]], core: 11, bank: 24, taper: [0.55, 1.35], meander: 0.2, braid: true },
    ],
    lakes: [
      { x: 560, z: 760, rx: 150, rz: 105 }, { x: -660, z: -560, rx: 110, rz: 80 }, { x: 120, z: 1320, rx: 130, rz: 90 },
    ],
    hills: [
      // 环形山脉（留出北侧与西南两个山口）
      { x: -1150, z: -1250, rx: 300, rz: 240, h: 56 }, { x: -1560, z: -420, rx: 280, rz: 320, h: 52 },
      { x: -1500, z: 700, rx: 250, rz: 260, h: 40 }, { x: -1080, z: 1520, rx: 240, rz: 230, h: 38 },
      { x: 980, z: -1450, rx: 260, rz: 230, h: 50 }, { x: 1500, z: -650, rx: 260, rz: 320, h: 58 },
      { x: 1560, z: 480, rx: 240, rz: 300, h: 44 }, { x: 1040, z: 1460, rx: 280, rz: 260, h: 46 },
      { x: -60, z: -1660, rx: 260, rz: 150, h: 30 }, { x: 420, z: 1700, rx: 240, rz: 170, h: 34 },
      { x: 430, z: -1080, rx: 150, rz: 110, h: 22 },
    ],
  },
  delta: {
    channels: [
      { pts: [[-360, -2120], [-180, -1480], [-330, -920], [-120, -320], [110, 160], [70, 760], [270, 1380], [420, 2120]], core: 12, bank: 27, taper: [0.6, 1.35], meander: 0.2, braid: true },
      { pts: [[520, -2120], [460, -1500], [320, -1000], [480, -420], [640, 60], [470, 560], [600, 1160], [820, 2050]], core: 10, bank: 22, taper: [0.5, 1.25], meander: 0.22, braid: true },
      { pts: [[-180, -1480], [120, -1260], [460, -1500]], core: 6, bank: 13, taper: [0.8, 0.8], meander: 0.1, braid: false },
      { pts: [[-330, -920], [90, -740], [320, -1000]], core: 6, bank: 14, taper: [0.85, 0.85], meander: 0.1, braid: false },
      { pts: [[-120, -320], [200, -120], [480, -420]], core: 6, bank: 13, taper: [0.85, 0.85], meander: 0.1, braid: false },
      { pts: [[110, 160], [390, 360], [640, 60]], core: 6, bank: 15, taper: [0.9, 0.9], meander: 0.1, braid: false },
      { pts: [[70, 760], [340, 930], [600, 1160]], core: 6, bank: 14, taper: [0.9, 0.9], meander: 0.1, braid: false },
      { pts: [[270, 1380], [480, 1560], [820, 1520], [1020, 1760]], core: 7, bank: 18, taper: [0.9, 1.2], meander: 0.12, braid: false },
    ],
    lakes: [
      { x: 1020, z: 1760, rx: 230, rz: 190 }, { x: -880, z: -260, rx: 140, rz: 170 }, { x: -120, z: 1560, rx: 150, rz: 110 },
      { x: 1180, z: 460, rx: 160, rz: 130 }, { x: 1320, z: 2100, rx: 1400, rz: 780 },
    ],
    hills: [
      { x: -1350, z: -1450, rx: 250, rz: 220, h: 40 }, { x: 1400, z: -1300, rx: 260, rz: 230, h: 44 },
      { x: -1480, z: 1050, rx: 260, rz: 240, h: 34 }, { x: 1280, z: -260, rx: 170, rz: 160, h: 20 },
      { x: 860, z: 860, rx: 150, rz: 130, h: 16 },
    ],
  },
  canyon: {
    channels: [
      { pts: [[70, -2140], [150, -1660], [40, -1220], [190, -820], [60, -420], [170, 0], [40, 430], [190, 870], [60, 1320], [170, 2140]], core: 11, bank: 22, taper: [0.65, 1.3], meander: 0.18, braid: true },
    ],
    lakes: [
      { x: 720, z: 620, rx: 130, rz: 90 }, { x: -820, z: -500, rx: 140, rz: 100 }, { x: 960, z: -1320, rx: 150, rz: 120 },
    ],
    hills: [
      // 西岸高原台地（宽顶）
      { x: -620, z: -1250, rx: 380, rz: 420, h: 34 }, { x: -680, z: -200, rx: 420, rz: 480, h: 40 },
      { x: -640, z: 980, rx: 400, rz: 440, h: 36 }, { x: -1250, z: -1500, rx: 300, rz: 260, h: 54 },
      { x: -1320, z: 150, rx: 280, rz: 360, h: 50 }, { x: -1260, z: 1550, rx: 300, rz: 270, h: 48 },
      // 东岸高原台地
      { x: 820, z: -1300, rx: 390, rz: 430, h: 36 }, { x: 880, z: -180, rx: 430, rz: 470, h: 42 },
      { x: 820, z: 1080, rx: 400, rz: 430, h: 38 }, { x: 1480, z: -1400, rx: 280, rz: 280, h: 52 },
      { x: 1520, z: 320, rx: 260, rz: 360, h: 46 }, { x: 1420, z: 1600, rx: 290, rz: 260, h: 50 },
    ],
  },
  // v6.1：群岛海湾重做——整片海面 + 多座自然岛屿（不再用“四角海+补集”拼接），主岛跨河建城、外岛有山可登
// 每个岛屿可给多个重叠椭圆，形成不规则海岸与半岛、泻湖；内河横穿主岛形成天然水道
  archipelago: {
    channels: [
      { pts: [[-1500, 110], [-980, 20], [-560, 130], [-120, 40], [320, 150], [760, 30], [1180, 120], [1560, 70]], core: 8, bank: 19, taper: [0.75, 1.15], meander: 0.2, braid: false },
      { pts: [[170, 200], [360, 330], [540, 520], [660, 780]], core: 5, bank: 13, taper: [0.9, 1.25], meander: 0.14, braid: false },
    ],
    lakes: [
      { x: 0, z: 0, rx: 4600, rz: 4600 },   // 整片海域底
    ],
    islands: [
      // 中央主岛：三块重叠椭圆，东西向展开，中部平坦可建城
      { x: -280, z: 70, rx: 560, rz: 390 },
      { x: 140, z: 20, rx: 500, rz: 360 },
      { x: 520, z: 130, rx: 330, rz: 260 },
      { x: -660, z: -110, rx: 310, rz: 270 },
      { x: 40, z: 250, rx: 300, rz: 170 },
      // 东北岛（带山）
      { x: 1080, z: -880, rx: 360, rz: 280 }, { x: 1300, z: -720, rx: 240, rz: 200 },
      // 西北岛
      { x: -1080, z: -820, rx: 330, rz: 250 }, { x: -1290, z: -660, rx: 200, rz: 170 },
      // 东南岛（双叶形）
      { x: 1120, z: 920, rx: 380, rz: 290 }, { x: 1360, z: 760, rx: 230, rz: 190 },
      // 西南岛
      { x: -1080, z: 960, rx: 350, rz: 260 }, { x: -1320, z: 790, rx: 210, rz: 180 },
      // 北侧长条小岛、南侧沙洲
      { x: 60, z: -1320, rx: 260, rz: 170 }, { x: 250, z: -1200, rx: 150, rz: 120 },
      { x: -140, z: 1360, rx: 290, rz: 190 },
      // 远景孤岛（东西边缘）
      { x: 1680, z: 180, rx: 200, rz: 160 }, { x: -1700, z: 210, rx: 180, rz: 150 },
      // 东南/西北迷你礁屿
      { x: 700, z: -1500, rx: 120, rz: 95 }, { x: -760, z: 1520, rx: 130, rz: 100 },
    ],
    hills: [
      { x: 40, z: -90, rx: 130, rz: 100, h: 12 },
      { x: -420, z: 250, rx: 150, rz: 110, h: 16 },
      { x: 430, z: 250, rx: 140, rz: 110, h: 14 },
      { x: 1080, z: -880, rx: 250, rz: 200, h: 40 },
      { x: -1080, z: -820, rx: 230, rz: 170, h: 34 },
      { x: 1120, z: 920, rx: 260, rz: 200, h: 36 },
      { x: -1080, z: 960, rx: 240, rz: 180, h: 32 },
      { x: 60, z: -1320, rx: 160, rz: 100, h: 18 },
      { x: 1680, z: 180, rx: 140, rz: 110, h: 22 },
      { x: -1700, z: 210, rx: 120, rz: 100, h: 20 },
    ],
  },
};

// v6.1：各预设地图的生物群系配色（草地 / 沙滩 / 岩石 / 水色），供渲染层统一着色
export const MAP_PALETTES = {
  valley:      { grass: 0x5d8c46, sand: 0xdcc892, rock: 0x8c8477, water: 0x2c6f9e, mud: 0x3d4a3a },
  coast:       { grass: 0x668f4a, sand: 0xe6d29b, rock: 0x938b7c, water: 0x2878a8, mud: 0x3c4a42 },
  basin:       { grass: 0x527c54, sand: 0xd2c397, rock: 0x878880, water: 0x296a99, mud: 0x36433f },
  delta:       { grass: 0x589848, sand: 0xdfd09b, rock: 0x8b8376, water: 0x2e84a6, mud: 0x3a4c40 },
  canyon:      { grass: 0x8a8a4a, sand: 0xd8b47c, rock: 0xa45b3c, water: 0x2c7c98, mud: 0x4a3b2e },
  archipelago: { grass: 0x57a04b, sand: 0xeedfb0, rock: 0x918775, water: 0x2398b4, mud: 0x3d5a4a },
};
export function getMapPalette(id) { return MAP_PALETTES[id] || MAP_PALETTES.valley; }

for (const h of RAW.canyon.hills) h.flat = true;
function clamp01(v) { return v < 0 ? 0 : v > 1 ? 1 : v; }
function smooth(t) { return t * t * (3 - 2 * t); }

// Catmull-Rom 加密控制点 → 每 ~6 世界单位的采样点
function buildChannel(def) {
  const P = def.pts;
  const dense = [];
  const STEP = 6;
  for (let i = 0; i < P.length - 1; i++) {
    const p0 = P[Math.max(0, i - 1)], p1 = P[i], p2 = P[i + 1], p3 = P[Math.min(P.length - 1, i + 2)];
    const segLen = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
    const n = Math.max(2, Math.ceil(segLen / STEP));
    for (let k = 0; k < n; k++) {
      const t = k / n, t2 = t * t, t3 = t2 * t;
      const x = 0.5 * ((2 * p1[0]) + (-p0[0] + p2[0]) * t + (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 + (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3);
      const z = 0.5 * ((2 * p1[1]) + (-p0[1] + p2[1]) * t + (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 + (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3);
      dense.push([x, z]);
    }
  }
  dense.push(P[P.length - 1]);
  // 累计弧长 → 归一化 t 用于宽度渐变与自然摆动
  let total = 0;
  const cum = [0];
  for (let i = 1; i < dense.length; i++) { total += Math.hypot(dense[i][0] - dense[i - 1][0], dense[i][1] - dense[i - 1][1]); cum.push(total); }
  const taper = def.taper || [1, 1];
  const meander = def.meander === undefined ? 0.16 : def.meander;
  const phase = (def.phase !== undefined ? def.phase : (dense[0][0] * 0.013 + dense[0][1] * 0.007));
  const samples = [];
  for (let i = 0; i < dense.length; i++) {
    const t = total > 0 ? cum[i] / total : 0;
    const wScale = (taper[0] + (taper[1] - taper[0]) * t) * (1 + meander * Math.sin(t * Math.PI * 7 + phase) * 0.55 + meander * 0.45 * Math.sin(t * Math.PI * 17 + phase * 2.3));
    samples.push({ x: dense[i][0], z: dense[i][1], t, core: Math.max(3, def.core * wScale), bank: Math.max(8, def.bank * wScale), depth: (def.depth || 1) * (0.85 + 0.3 * t) });
  }
  // 分段（segment i: samples[i] → samples[i+1]）
  const segs = [];
  let minX = 1e9, maxX = -1e9, minZ = 1e9, maxZ = -1e9;
  for (let i = 0; i < samples.length - 1; i++) {
    const a = samples[i], b = samples[i + 1];
    const dx = b.x - a.x, dz = b.z - a.z;
    const len2 = dx * dx + dz * dz || 1e-6;
    const bank = Math.max(a.bank, b.bank);
    const s = { ax: a.x, az: a.z, bx: b.x, bz: b.z, dx, dz, len2, ac: a.core, bc: b.core, ab: a.bank, bb: b.bank, ad: a.depth, bd: b.depth, bank };
    segs.push(s);
    minX = Math.min(minX, a.x, b.x); maxX = Math.max(maxX, a.x, b.x);
    minZ = Math.min(minZ, a.z, b.z); maxZ = Math.max(maxZ, a.z, b.z);
  }
  return { samples, segs, bbox: { minX: minX - 90, maxX: maxX + 90, minZ: minZ - 90, maxZ: maxZ + 90 }, total };
}

// 海岸/群岛等大水面 & 山峰：复用椭圆扰动轮廓，数值更自然
function ellipseNoise(dx, dz, rx, rz, seed) {
  const ex = dx / rx, ez = dz / rz;
  const q = Math.hypot(ex, ez);
  if (q > 1.4) return 9;
  const a = Math.atan2(ez, ex);
  const w = 1 + 0.085 * Math.sin(a * 3 + seed * 0.11) + 0.05 * Math.sin(a * 5 + seed * 0.07) + 0.03 * Math.sin(a * 8 + seed * 0.31);
  return q / w;
}

const _cache = new Map();
function getMapEngine(id) {
  if (_cache.has(id)) return _cache.get(id);
  const raw = RAW[id] || RAW.valley;
  if (raw.legacy) { const e = { legacy: true }; _cache.set(id, e); return e; }
  const channels = (raw.channels || []).map(buildChannel);
  const eng = { legacy: false, channels, lakes: raw.lakes || [], hills: raw.hills || [], islands: raw.islands || [] };
  // 河道空间网格：48 单位一格，加速 25 万格地形构建
  const GS = 48, HALF = 2000;
  const gw = Math.ceil(4000 / GS) + 2;
  const grid = new Array(gw * gw);
  for (const ch of channels) {
    for (let i = 0; i < ch.segs.length; i++) {
      const s = ch.segs[i];
      const x0 = Math.floor((Math.min(s.ax, s.bx) - s.bank + HALF) / GS) + 1, x1 = Math.floor((Math.max(s.ax, s.bx) + s.bank + HALF) / GS) + 1;
      const z0 = Math.floor((Math.min(s.az, s.bz) - s.bank + HALF) / GS) + 1, z1 = Math.floor((Math.max(s.az, s.bz) + s.bank + HALF) / GS) + 1;
      for (let gz = Math.max(0, z0); gz <= Math.min(gw - 1, z1); gz++) for (let gx = Math.max(0, x0); gx <= Math.min(gw - 1, x1); gx++) {
        const gi = gz * gw + gx; if (!grid[gi]) grid[gi] = []; grid[gi].push(s);
      }
    }
  }
  eng.GS = GS; eng.gw = gw; eng.grid = grid; eng.HALF = HALF;
  _cache.set(id, eng);
  return eng;
}

export function getMapDef(id) { return MAP_LIST.find((m) => m.id === id) || MAP_LIST[0]; }
export function mapEngine(id) { return getMapEngine(id); }

// 河道水深 0..1（支持多河道/分汊/宽度渐变，取最大）
export function channelDepth(eng, wx, wz) {
  const gx = Math.floor((wx + eng.HALF) / eng.GS) + 1, gz = Math.floor((wz + eng.HALF) / eng.GS) + 1;
  if (gx < 0 || gz < 0 || gx >= eng.gw || gz >= eng.gw) return 0;
  const list = eng.grid[gz * eng.gw + gx];
  if (!list) return 0;
  let best = 0;
  for (let i = 0; i < list.length; i++) {
    const s = list[i];
    let t = ((wx - s.ax) * s.dx + (wz - s.az) * s.dz) / s.len2;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const px = s.ax + s.dx * t, pz = s.az + s.dz * t;
    const d = Math.hypot(wx - px, wz - pz);
    const bank = s.ab + (s.bb - s.ab) * t;
    if (d >= bank) continue;
    const core = s.ac + (s.bc - s.ac) * t;
    if (d <= core) { const dp = (s.ad + (s.bd - s.ad) * t) * 0.48; if (dp > best) best = dp; continue; }
    const u = (d - core) / Math.max(1e-3, bank - core);
    const v = (1 - smooth(u)) * (s.ad + (s.bd - s.ad) * t);
    if (v > best) best = v;
  }
  return Math.min(1, best);
}

export function mapLakeDepth(eng, wx, wz) {
  if (eng.legacy) return 0;
  let d = 0;
  for (let k = 0; k < eng.lakes.length; k++) {
    const L = eng.lakes[k];
    const dx = wx - L.x, dz = wz - L.z;
    if (Math.abs(dx) > L.rx * 1.4 || Math.abs(dz) > L.rz * 1.4) continue;
    const q = ellipseNoise(dx, dz, L.rx, L.rz, L.rx + L.x * 0.01);
    if (q >= 1) continue;
    const t = clamp01((1 - q) / 0.55);
    const v = smooth(t);
    if (v > d) d = v;
  }
  // v6.1：群岛陆地（多椭圆重叠成岛，边缘自然沙滩过渡；陆地内部把海水深度压为 0）
  if (eng.islands && eng.islands.length && d > 0) {
    let landF = 0;
    for (let k = 0; k < eng.islands.length; k++) {
      const I = eng.islands[k];
      const dx = wx - I.x, dz = wz - I.z;
      if (Math.abs(dx) > I.rx * 1.45 || Math.abs(dz) > I.rz * 1.45) continue;
      const q = ellipseNoise(dx, dz, I.rx, I.rz, I.rx * 0.6 + I.x * 0.013);
      if (q >= 1.0) continue;
      const f = 1 - smooth(clamp01((q - 0.84) / 0.16));
      if (f > landF) landF = f;
    }
    d *= 1 - landF;
  }
  return d;
}

export function mapHillHeight(eng, wx, wz) {
  if (eng.legacy) return 0;
  let h = 0;
  for (let k = 0; k < eng.hills.length; k++) {
    const H = eng.hills[k];
    const dx = wx - H.x, dz = wz - H.z;
    if (Math.abs(dx) > H.rx * 1.7 || Math.abs(dz) > H.rz * 1.7) continue;
    const q = ellipseNoise(dx, dz, H.rx, H.rz, H.rx * 0.7 + H.z * 0.01);
    if (q >= 1) continue;
    let t = 1 - q;
    // 台地（高原/峡谷）用「平顶」剖面；普通山丘用圆顶
    if (H.flat) t = Math.min(1, t * 3.2);
    let v = H.h * smooth(t);
    // 山脊 / 沟壑起伏
    v *= 0.82 + 0.18 * Math.abs(Math.sin(wx * 0.083 + wz * 0.057) * Math.sin(wz * 0.101 - wx * 0.047 + 1.3));
    h += v;
  }
  return h;
}

// 供渲染层构建河面网格：每条河道返回 { left:[{x,z}], right:[{x,z}], widthBase }
export function riverRibbonPath(channel) {
  const out = [];
  const S = channel.samples;
  for (let i = 0; i < S.length; i++) {
    const a = S[Math.max(0, i - 1)], b = S[Math.min(S.length - 1, i + 1)];
    let tx = b.x - a.x, tz = b.z - a.z; const l = Math.hypot(tx, tz) || 1; tx /= l; tz /= l;
    const nx = -tz, nz = tx;
    const hw = Math.max(4, S[i].bank - 1.5);
    out.push({ x: S[i].x, z: S[i].z, nx, nz, hw, t: S[i].t });
  }
  return out;
}