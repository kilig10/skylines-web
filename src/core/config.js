// 全局配置：地图规模、经济数值都集中在这里，调平衡只改这个文件
export const N = 96;            // 网格边长（格）
export const CELL = 8;          // 每格对应的世界单位
export const WORLD = N * CELL;  // 地图边长（世界单位）

export const ZONE_NONE = 0;
export const ZONE_R = 1; // 住宅
export const ZONE_C = 2; // 商业
export const ZONE_I = 3; // 工业

export const ZONE_INFO = {
  1: { key: 'r', name: '住宅', color: 0x4caf50, css: '#4caf50' },
  2: { key: 'c', name: '商业', color: 0x2f8fe6, css: '#2f8fe6' },
  3: { key: 'i', name: '工业', color: 0xf2b632, css: '#f2b632' },
};

// 密度：0 低 / 1 中 / 2 高。规划格用 1..9 的编码存：code = (type-1)*3 + dens + 1
export const DENS_INFO = [
  { name: '低密度', scale: 0.84, capMul: 0.8, maxLevel: 1 },
  { name: '中密度', scale: 1.0, capMul: 1.0, maxLevel: 2 },
  { name: '高密度', scale: 1.14, capMul: 1.45, maxLevel: 3 },
];
export function zoneCode(type, dens) { return (type - 1) * 3 + dens + 1; }
export function codeType(code) { return Math.floor((code - 1) / 3) + 1; }
export function codeDens(code) { return (code - 1) % 3; }

// 建筑等级对应的容量：R 住人，C/I 提供岗位（再乘密度系数）
export const CAP_R = [0, 16, 36, 72];
export const CAP_C = [0, 8, 18, 36];
export const CAP_I = [0, 10, 22, 40];

// 道路等级：roads 数组里存的就是这里的编号（0 = 无路）
export const ROAD_INFO = {
  1: { name: '双车道', cost: 30, upkeep: 1.2, speed: 1.0, desc: '双向两车道，两侧人行道' },
  2: { name: '单行道', cost: 24, upkeep: 1.0, speed: 1.05, desc: '单向通行，便宜、占地小' },
  3: { name: '六车道', cost: 70, upkeep: 2.8, speed: 1.45, desc: '双向六车道大道，通行快' },
  4: { name: '高架桥', cost: 160, upkeep: 5.0, speed: 1.7, desc: '凌空架设，可跨河、跨路' },
};
export const ELEVATED_Y = 4.75; // 高架桥面离地高度

export const COST = {
  road: 30,
  zone: 8,
};

export const START_MONEY = 200000;

// 电力 / 供水消耗（下标为等级 1..3）
export const POWER_USE = { 1: [0, 3, 6, 11], 2: [0, 3, 7, 13], 3: [0, 5, 10, 17] };
export const WATER_USE = { 1: [0, 2, 5, 9], 2: [0, 2, 5, 9], 3: [0, 4, 8, 14] };
// 垃圾产生量（每栋每天，简化为按等级）
export const GARBAGE_USE = { 1: [0, 1, 2, 4], 2: [0, 1, 2, 4], 3: [0, 2, 4, 6] };

// 各类厂站 / 服务设施：
//  kind: power 发电 | water 自来水 | sewage 污水处理 | garbage 垃圾 | fire 消防 | health 医疗 | edu 教育
//  cap: 处理容量（power MW / water·sewage m³ / garbage 吨）；radius: 沿路网覆盖距离（格）
export const PLANT_SPECS = {
  power1: { kind: 'power', name: '燃气电厂', cost: 25000, cap: 220, upkeep: 220, icon: '⚡', needRiver: false, radius: 0 },
  power2: { kind: 'power', name: '燃煤电厂', cost: 70000, cap: 620, upkeep: 560, icon: '⚡', needRiver: false, radius: 0 },
  power3: { kind: 'power', name: '核电站', cost: 280000, cap: 2600, upkeep: 1400, icon: '☢️', needRiver: false, radius: 0 },
  water1: { kind: 'water', name: '小型水站', cost: 12000, cap: 260, upkeep: 90, icon: '💧', needRiver: true, radius: 0 },
  water2: { kind: 'water', name: '大型水厂', cost: 38000, cap: 820, upkeep: 240, icon: '💧', needRiver: true, radius: 0 },
  sewage1: { kind: 'sewage', name: '小型污水厂', cost: 15000, cap: 320, upkeep: 120, icon: '🚽', needRiver: true, radius: 0 },
  sewage2: { kind: 'sewage', name: '大型污水厂', cost: 46000, cap: 980, upkeep: 300, icon: '🚽', needRiver: true, radius: 0 },
  garbage1: { kind: 'garbage', name: '垃圾中转站', cost: 8000, cap: 140, upkeep: 60, icon: '🗑️', needRiver: false, radius: 22 },
  garbage2: { kind: 'garbage', name: '垃圾焚烧厂', cost: 28000, cap: 520, upkeep: 190, icon: '🗑️', needRiver: false, radius: 36 },
  fire1: { kind: 'fire', name: '消防局', cost: 12000, cap: 0, upkeep: 110, icon: '🚒', needRiver: false, radius: 26 },
  health1: { kind: 'health', name: '社区诊所', cost: 10000, cap: 0, upkeep: 90, icon: '🏥', needRiver: false, radius: 20 },
  health2: { kind: 'health', name: '综合医院', cost: 30000, cap: 0, upkeep: 220, icon: '🏥', needRiver: false, radius: 36 },
  edu1: { kind: 'edu', name: '小学', cost: 10000, cap: 0, upkeep: 90, icon: '🏫', needRiver: false, radius: 20 },
  edu2: { kind: 'edu', name: '大学', cost: 34000, cap: 0, upkeep: 240, icon: '🎓', needRiver: false, radius: 36 },
};
export const PLANT_KINDS = ['power', 'water', 'sewage', 'garbage', 'fire', 'health', 'edu'];
export function plantKind(spec) { return (PLANT_SPECS[spec] || PLANT_SPECS.power1).kind; }

export const ECO = {
  roadUpkeep: 1.2,
  buildingUpkeep: 0.6,
  taxPop: 5,            // 9% 税率下每个居民每月税收
  taxJob: 7,            // 9% 税率下每个就业岗位每月税收
  baseTax: 9,           // 基准税率 %
  maxTax: 16,
};

export const DAY_SECONDS = 0.7; // 1x 速度下，游戏内 1 天对应的真实秒数

// ---------------------------------------------------------------------------
// 河流：从地图北侧蜿蜒流向南侧的带状河道（世界坐标，x 向东、z 向南）
// ---------------------------------------------------------------------------
export const RIVER = { core: 15, bank: 29, depth: 2.4, waterY: -0.55 };
export function riverCenter(wz) {
  return 150 + 60 * Math.sin(wz * 0.0105 + 0.3) + 22 * Math.sin(wz * 0.027 + 1.1);
}
// 0 = 干地，1 = 河心（越接近 1 地势越低）
export function riverDepth(wx, wz) {
  const d = Math.abs(wx - riverCenter(wz));
  if (d >= RIVER.bank) return 0;
  const t = clamp((d - RIVER.core) / (RIVER.bank - RIVER.core), 0, 1);
  return 1 - t * t * (3 - 2 * t);
}
function cellW(x, z) { return [(x + 0.5) * CELL - WORLD / 2, (z + 0.5) * CELL - WORLD / 2]; }
// 河面（被水淹没的格子）
export function isWaterCell(x, z) {
  const [wx, wz] = cellW(x, z);
  return riverDepth(wx, wz) > (0.55 / RIVER.depth);
}
// 河岸坡或河面（不可建造普通建筑）
export function isBankCell(x, z) {
  if (x < 0 || z < 0 || x >= N || z >= N) return true;
  const [wx, wz] = cellW(x, z);
  return riverDepth(wx, wz) > 0.02;
}

export function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
export function idx(x, z) { return z * N + x; }
export function inBounds(x, z) { return x >= 0 && z >= 0 && x < N && z < N; }