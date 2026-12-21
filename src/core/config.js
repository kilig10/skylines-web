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
  road: 30,     // 每格道路造价
  zone: 8,      // 每格规划造价
};

export const START_MONEY = 200000;

export const ECO = {
  roadUpkeep: 1.2,      // 每格道路每月维护
  buildingUpkeep: 0.6,  // 每栋建筑每月维护
  taxPop: 5,            // 每个居民每月税收
  taxJob: 7,            // 每个就业岗位每月税收
};

export const DAY_SECONDS = 0.7; // 1x 速度下，游戏内 1 天对应的真实秒数

export function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
export function idx(x, z) { return z * N + x; }
export function inBounds(x, z) { return x >= 0 && z >= 0 && x < N && z < N; }