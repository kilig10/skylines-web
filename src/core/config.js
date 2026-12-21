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

// 建筑等级对应的容量：R 住人，C/I 提供岗位
export const CAP_R = [0, 16, 36, 72];
export const CAP_C = [0, 8, 18, 36];
export const CAP_I = [0, 10, 22, 40];

export const COST = {
  road: 30,       // 每格道路造价
  zone: 8,        // 每格规划造价
  power: 25000,   // 燃气/燃煤电厂
  water: 12000,   // 河畔抽水站
};

export const START_MONEY = 200000;

// 公共设施：单座容量 + 每栋建筑每级的消耗（下标为等级 1..3）
export const UTIL = {
  powerCap: 220,   // 每座电厂 MW
  waterCap: 260,   // 每座水站 m³
  powerUse: { 1: [0, 3, 6, 11], 2: [0, 3, 7, 13], 3: [0, 5, 10, 17] },
  waterUse: { 1: [0, 2, 5, 9], 2: [0, 2, 5, 9], 3: [0, 4, 8, 14] },
};
export const POWER_USE = UTIL.powerUse;
export const WATER_USE = UTIL.waterUse;

export const ECO = {
  roadUpkeep: 1.2,      // 每格道路每月维护
  buildingUpkeep: 0.6,  // 每栋建筑每月维护
  powerUpkeep: 220,     // 每座电厂每月维护
  waterUpkeep: 90,      // 每座水站每月维护
  taxPop: 5,            // 每个居民每月税收
  taxJob: 7,            // 每个就业岗位每月税收
};

export const DAY_SECONDS = 0.7; // 1x 速度下，游戏内 1 天对应的真实秒数

// ---------------------------------------------------------------------------
// 河流：从地图北侧蜿蜒流向南侧的带状河道（世界坐标，x 向东、z 向南）
// 河道中心线：x = riverCenter(z)；|x - 中心| < core 为河心，core..bank 为河岸缓坡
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
// 河岸坡或河面（不可建造）
export function isBankCell(x, z) {
  if (x < 0 || z < 0 || x >= N || z >= N) return true;
  const [wx, wz] = cellW(x, z);
  return riverDepth(wx, wz) > 0.02;
}

export function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
export function idx(x, z) { return z * N + x; }
export function inBounds(x, z) { return x >= 0 && z >= 0 && x < N && z < N; }