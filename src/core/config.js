import { getMapDef, mapEngine, channelDepth, mapLakeDepth, mapHillHeight } from './maps.js';
// 全局配置：地图规模、经济数值都集中在这里，调平衡只改这个文件
// v2.2：地图从 144 格扩大到 500 格（250,000 格，面积约 12 倍），外圈继续布置湖泊与丘陵山地，
// 凑成 14 片湖泊 + 21 处丘陵 / 山脉；旧存档（96 / 144 格）按世界坐标居中嵌入，原有河流与中心区地貌分毫不差。
export const N = 500;           // 网格边长（格）
export const OLD_N = 96;        // v2.0 及以前的网格边长（旧存档迁移时按世界坐标居中嵌入）
export const CELL = 8;          // 每格对应的世界单位
export const WORLD = N * CELL;  // 地图边长（世界单位）

// 区域解锁（v2.3）：地图划成 10×10 个 50×50 格的大区块，新城市只开放中心 2×2 区块，其余花钱逐个解锁
export const TILE = 50;
export const TILES = N / TILE;
export const START_TILES = [44, 45, 54, 55]; // 中心 2×2（tid = 区块行 tz * TILES + 区块列 tx）
export function tileOfCell(x, z) { return Math.floor(z / TILE) * TILES + Math.floor(x / TILE); }
export function tileCost(unlockedCount) { return 8000 + Math.max(0, unlockedCount - 4) * 3000; }

export const ZONE_NONE = 0;
export const ZONE_R = 1; // 住宅
export const ZONE_C = 2; // 商业
export const ZONE_I = 3; // 工业

export const ZONE_O = 4; // 办公（v2.4）
export const ZONE_INFO = {
  1: { key: 'r', name: '住宅', color: 0x4caf50, css: '#4caf50' },
  2: { key: 'c', name: '商业', color: 0x2f8fe6, css: '#2f8fe6' },
  3: { key: 'i', name: '工业', color: 0xf2b632, css: '#f2b632' },
  4: { key: 'o', name: '办公', color: 0x2fb6a8, css: '#2fb6a8' },
};

// v2.4 工业区细分（s.indSpec[格号] = id）：不同产业税收、污染、出口产出各不相同
export const IND_SPECS = [
  { id: 0, name: '综合工业', icon: '🏭', tax: 1, poll: 1, prod: 1, desc: '综合工厂：岗位与税收均衡，污染 1.0 倍' },
  { id: 1, name: '农业', icon: '🌾', tax: 0.7, poll: 0.35, prod: 1.3, desc: '农田：污染只有 0.35 倍，税收 ×0.7，农产品出口 ×1.3' },
  { id: 2, name: '林业', icon: '🌲', tax: 0.75, poll: 0.25, prod: 1.15, desc: '林场：污染 0.25 倍，税收 ×0.75，木材出口 ×1.15' },
  { id: 3, name: '矿业', icon: '⛏️', tax: 1.35, poll: 1.6, prod: 1.3, desc: '矿区：税收 ×1.35、矿石出口 ×1.3，但污染 1.6 倍' },
  { id: 4, name: '石油', icon: '🛢️', tax: 1.55, poll: 1.8, prod: 1.45, desc: '油田：税收最高 ×1.55、出口 ×1.45，污染最重 1.8 倍' },
];
export function indSpecOf(s, i) { return IND_SPECS[(s.indSpec && s.indSpec[i]) || 0] || IND_SPECS[0]; }

// 密度：0 低 / 1 中 / 2 高。规划格用 1..12 的编码存：code = (type-1)*3 + dens + 1（住宅 1..3 / 商业 4..6 / 工业 7..9 / 办公 10..12）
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
export const CAP_O = [0, 10, 22, 44]; // v2.4 办公区岗位容量

// 道路等级：roads 数组里存的就是这里的编号（0 = 无路）
// kind: street 双向地面道路 / oneway 单向地面道路 / highway 单向高速 / bus 含公交专用道 / elev 高架桥
// lanes: 车道数（仅渲染与说明用）；cap: 交通容量系数（core/traffic.js 使用）；speed: 车速系数
export const ROAD_INFO = {
  1: { name: '双车道', cost: 30, upkeep: 1.2, speed: 1.0, cap: 1.0, lanes: 2, kind: 'street', desc: '双向两车道，两侧人行道' },
  2: { name: '单行道', cost: 24, upkeep: 1.0, speed: 1.05, cap: 1.05, lanes: 2, kind: 'oneway', desc: '两车道单向通行，便宜、占地小' },
  3: { name: '四车道', cost: 52, upkeep: 1.9, speed: 1.2, cap: 1.45, lanes: 4, kind: 'street', desc: '双向四车道，中央双黄线' },
  4: { name: '高架双车道', cost: 160, upkeep: 5.0, speed: 1.7, cap: 1.95, lanes: 2, kind: 'elev', desc: '两车道高架桥，可跨河、跨河岸' },
  5: { name: '四车道单行', cost: 46, upkeep: 1.7, speed: 1.3, cap: 1.5, lanes: 4, kind: 'oneway', desc: '四车道单向，路口通行效率高' },
  6: { name: '六车道', cost: 76, upkeep: 3.0, speed: 1.45, cap: 2.1, lanes: 6, kind: 'street', desc: '双向六车道大道，通行快' },
  7: { name: '六车道单行', cost: 66, upkeep: 2.6, speed: 1.55, cap: 2.3, lanes: 6, kind: 'oneway', desc: '六车道单向主干道' },
  8: { name: '高速公路', cost: 110, upkeep: 4.2, speed: 1.95, cap: 2.6, lanes: 3, kind: 'highway', desc: '三车道单向高速，带硬路肩' },
  9: { name: '公交专用道', cost: 58, upkeep: 2.0, speed: 1.15, cap: 1.4, lanes: 4, kind: 'bus', desc: '双向四车道，外侧设公交专用道' },
  10: { name: '高架四车道', cost: 230, upkeep: 7.0, speed: 1.8, cap: 2.4, lanes: 4, kind: 'elev', desc: '四车道高架桥，运力更大' },
  11: { name: '环岛', cost: 42, upkeep: 1.7, speed: 0.82, cap: 1.7, lanes: 2, kind: 'round', desc: '单格环形交叉口：四向自由进出，不需要红绿灯，中央带绿岛' },
  12: { name: '隧道', cost: 120, upkeep: 3.4, speed: 1.6, cap: 1.5, lanes: 2, kind: 'tunnel', desc: '河底/地下隧道，两端带混凝土洞门，可穿过河面与河岸' },
  // v5.0：步行 / 骑行道——不走汽车，只给行人/骑行者用；建成后减少短途汽车出行（通勤分担率提升）
  13: { name: '步行/骑行道', cost: 14, upkeep: 0.4, speed: 0.42, cap: 3.0, lanes: 1, kind: 'path', desc: '林荫步道 + 自行车道：不能通行汽车，每 20 格有效步道减少 6% 短途汽车出行（最多 −24%）' },
};
export const ELEVATED_Y = 4.75; // 高架桥面离地高度
export const TUNNEL_Y = -1.75; // 隧道内路面高度
export const isOneWayType = (t) => t === 2 || t === 5 || t === 7 || t === 8;
export const isElevType = (t) => t === 4 || t === 10;
export const isTunnelType = (t) => t === 12;
export const isRoundType = (t) => t === 11;
export const isPathType = (t) => t === 13;
export const isGroundType = (t) => t >= 1 && !!ROAD_INFO[t] && t !== 11 && t !== 12 && t !== 13 && !isElevType(t);
export const roadLanes = (t) => (ROAD_INFO[t] && ROAD_INFO[t].lanes) || 2;

export const COST = {
  road: 30,
  zone: 8,
};

export const START_MONEY = 200000;

// 电力 / 供水消耗（下标为等级 1..3）
export const POWER_USE = { 1: [0, 3, 6, 11], 2: [0, 3, 7, 13], 3: [0, 5, 10, 17] };
POWER_USE[4] = [0, 4, 8, 14];
export const WATER_USE = { 1: [0, 2, 5, 9], 2: [0, 2, 5, 9], 3: [0, 4, 8, 14] };
WATER_USE[4] = [0, 3, 6, 11];
// 垃圾产生量（每栋每天，简化为按等级）
export const GARBAGE_USE = { 1: [0, 1, 2, 4], 2: [0, 1, 2, 4], 3: [0, 2, 4, 6] };
GARBAGE_USE[4] = [0, 1, 2, 3];

// 各类厂站 / 服务设施：
//  kind: power 发电 | water 自来水 | sewage 污水处理 | garbage 垃圾 | fire 消防 | health 医疗 | edu 教育 | police 治安 | park 公园 | bus 公交
//  cap: 处理容量（power MW / water·sewage m³ / garbage 吨）；radius: 沿路网覆盖距离（格）；minPop: 解锁所需人口
export const PLANT_SPECS = {
  power1: { kind: 'power', name: '燃气电厂', cost: 25000, cap: 220, upkeep: 220, icon: '⚡', needRiver: false, radius: 0, minPop: 0 },
  power2: { kind: 'power', name: '燃煤电厂', cost: 70000, cap: 620, upkeep: 560, icon: '⚡', needRiver: false, radius: 0, minPop: 900 },
  power3: { kind: 'power', name: '核电站', cost: 280000, cap: 2600, upkeep: 1400, icon: '☢️', needRiver: false, radius: 0, minPop: 4000 },
  water1: { kind: 'water', name: '小型水站', cost: 12000, cap: 260, upkeep: 90, icon: '💧', needRiver: true, radius: 0, minPop: 0 },
  water2: { kind: 'water', name: '大型水厂', cost: 38000, cap: 820, upkeep: 240, icon: '💧', needRiver: true, radius: 0, minPop: 600 },
  sewage1: { kind: 'sewage', name: '小型污水厂', cost: 15000, cap: 320, upkeep: 120, icon: '🚽', needRiver: true, radius: 0, minPop: 0 },
  sewage2: { kind: 'sewage', name: '大型污水厂', cost: 46000, cap: 980, upkeep: 300, icon: '🚽', needRiver: true, radius: 0, minPop: 600 },
  garbage1: { kind: 'garbage', name: '垃圾中转站', cost: 8000, cap: 140, upkeep: 60, icon: '🗑️', needRiver: false, radius: 22, minPop: 0 },
  garbage2: { kind: 'garbage', name: '垃圾焚烧厂', cost: 28000, cap: 520, upkeep: 190, icon: '🗑️', needRiver: false, radius: 36, minPop: 700 },
  fire1: { kind: 'fire', name: '消防局', cost: 12000, cap: 0, upkeep: 110, icon: '🚒', needRiver: false, radius: 26, minPop: 0 },
  police1: { kind: 'police', name: '派出所', cost: 14000, cap: 0, upkeep: 110, icon: '🚓', needRiver: false, radius: 18, minPop: 350 },
  police2: { kind: 'police', name: '警察总局', cost: 36000, cap: 0, upkeep: 240, icon: '🚓', needRiver: false, radius: 34, minPop: 1500 },
  park1: { kind: 'park', name: '社区公园', cost: 6000, cap: 0, upkeep: 45, icon: '🌳', needRiver: false, radius: 14, minPop: 200 },
  park2: { kind: 'park', name: '中央公园', cost: 22000, cap: 0, upkeep: 160, icon: '🌳', needRiver: false, radius: 28, minPop: 900 },
  bus1: { kind: 'bus', name: '公交总站', cost: 15000, cap: 0, upkeep: 130, icon: '🚌', needRiver: false, radius: 18, minPop: 500 },
  bus2: { kind: 'bus', name: '公交枢纽', cost: 38000, cap: 0, upkeep: 260, icon: '🚌', needRiver: false, radius: 30, minPop: 1600 },
  health1: { kind: 'health', name: '社区诊所', cost: 10000, cap: 0, upkeep: 90, icon: '🏥', needRiver: false, radius: 20, minPop: 0 },
  health2: { kind: 'health', name: '综合医院', cost: 30000, cap: 0, upkeep: 220, icon: '🏥', needRiver: false, radius: 36, minPop: 1100 },
  edu1: { kind: 'edu', name: '小学', cost: 10000, cap: 0, upkeep: 90, icon: '🏫', needRiver: false, radius: 20, minPop: 300 },
  edu2: { kind: 'edu', name: '大学', cost: 34000, cap: 0, upkeep: 240, icon: '🎓', needRiver: false, radius: 36, minPop: 1800 },
  // ---- 地铁（v2.4）：两座地铁站相距 10~46 格自动开通一条地铁线 ----
  metro1: { kind: 'metro', name: '地铁站', cost: 26000, cap: 0, upkeep: 220, icon: '🚇', needRiver: false, radius: 20, minPop: 800, desc: '每两座相距 10~46 格的地铁站自动开通一条地铁线：沿线车流 −10%/线（最多 −30%），月票收入 +¥620/线，满意度提升' },
  // ---- 渡轮（v2.3）：码头 + 同水域两座以上自动开通航线 ----
  ferry1: { kind: 'ferry', name: '渡轮码头', cost: 18000, cap: 0, upkeep: 160, icon: '⛴️', needRiver: true, radius: 0, minPop: 500, desc: '建在河岸或湖畔；两座以上位于同一片水域的码头会自动开通渡轮航线（旅游收入 + 满意度）' },
  // ---- 地标（v1.8）：每座城市只能建一座，提供满意度（每座 +1.5，最多 +8）和旅游收入 ----
  lm_ferris: { kind: 'landmark', name: '滨江摩天轮', cost: 90000, cap: 0, upkeep: 320, icon: '🎡', needRiver: true, radius: 0, minPop: 400, unique: true, tourism: 260, satisfy: 1.5, desc: '建在河边的城市地标，夜景灯光璀璨' },
  lm_tv: { kind: 'landmark', name: '广播电视塔', cost: 180000, cap: 0, upkeep: 650, icon: '🗼', needRiver: false, radius: 0, minPop: 900, unique: true, tourism: 460, satisfy: 1.5, desc: '高耸入云的城市名片，带旋转观光层' },
  lm_port: { kind: 'landmark', name: '客运码头', cost: 130000, cap: 0, upkeep: 500, icon: '⚓', needRiver: true, radius: 0, minPop: 1100, unique: true, tourism: 300, satisfy: 1.5, desc: '滨河客运码头，带灯塔与栈桥' },
  lm_stadium: { kind: 'landmark', name: '奥体中心', cost: 160000, cap: 0, upkeep: 700, icon: '🏟️', needRiver: false, radius: 0, minPop: 1600, unique: true, tourism: 380, satisfy: 1.5, desc: '大型体育场，椭圆看台 + 环形顶棚' },
  lm_station: { kind: 'landmark', name: '中央火车站', cost: 220000, cap: 0, upkeep: 800, icon: '🚄', needRiver: false, radius: 0, minPop: 2600, unique: true, tourism: 360, satisfy: 1.5, desc: '带钟楼与玻璃穹顶的枢纽车站' },
  lm_airport: { kind: 'landmark', name: '国际机场', cost: 320000, cap: 0, upkeep: 1200, icon: '✈️', needRiver: false, radius: 0, minPop: 4000, unique: true, tourism: 620, satisfy: 1.5, desc: '航站楼 + 塔台 + 停机坪上的客机' },
  // ---- v5.0 货运铁路：两座货运站相距 10~140 格自动开通货运班列，打通后边贸 / 货运再上一档 ----
  rail1: { kind: 'rail', name: '货运站', cost: 45000, cap: 0, upkeep: 320, icon: '🚂', needRiver: false, radius: 0, minPop: 800, desc: '两座货运站相距 10~140 格自动开通货运班列：每月货运收入 +¥（打通城际高速后再 +50%），并增强边贸' },
};
export const PLANT_KINDS = ['power', 'water', 'sewage', 'garbage', 'fire', 'police', 'park', 'bus', 'health', 'edu', 'ferry', 'metro', 'landmark', 'rail'];
export const MAX_METRO_ROUTES = 8;
export const METRO_MIN_LEN = 10, METRO_MAX_LEN = 46;
// 公交线路配色（v1.8）
export const BUS_ROUTE_COLORS = [0x2e86ff, 0xe64a3c, 0x22b573, 0xf2a51f, 0xa25bd6, 0x18a6b8, 0xe86aa6, 0x7a8a2e];
export const MAX_BUS_ROUTES = 12;   // 最多线路数
export const MAX_ROUTE_STOPS = 14;  // 每条线路最多站点数
export function plantKind(spec) { return (PLANT_SPECS[spec] || PLANT_SPECS.power1).kind; }

// 城市里程碑：人口达到阈值时发奖励并弹提示（设施解锁由 PLANT_SPECS.minPop 控制）
export const MILESTONES = [
  { pop: 150, name: '小村庄', reward: 15000 },
  { pop: 400, name: '乡镇', reward: 25000 },
  { pop: 900, name: '小城市', reward: 40000 },
  { pop: 1600, name: '中型城市', reward: 60000 },
  { pop: 2600, name: '大城市', reward: 90000 },
  { pop: 4000, name: '大都市', reward: 140000 },
  { pop: 6500, name: '巨型都市', reward: 220000 },
];

export const ECO = {
  roadUpkeep: 1.2,
  buildingUpkeep: 0.6,
  taxPop: 5,            // 9% 税率下每个居民每月税收
  taxJob: 7,            // 9% 税率下每个就业岗位每月税收
  baseTax: 9,           // 基准税率 %
  maxTax: 16,
};

export const DAY_SECONDS = 60; // 1x 速度下，游戏内 1 天对应的真实秒数（v2.2：1.5 → 60，一整天走完 1 分钟：白天 30 秒、夜晚 30 秒；月份 / 年度结算按月推进）

// ---------------------------------------------------------------------------
// 河流：从地图北侧蜿蜒流向南侧的带状河道（世界坐标，x 向东、z 向南）
// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// 自然地貌（v2.1）：湖泊 + 丘陵山地（世界坐标，x 向东、z 向南，地图中心为 0）
// 全部布置在 v2.0 旧地图范围（|x|、|z| ≤ OLD_N*CELL/2 = 384）之外的新扩展区：
//  - 旧存档迁移到 128 格地图后只是居中嵌入，原来修的路、河道位置分毫不差，也不会撞上新地貌；
//  - 新城市在这些湖 / 山脚周边都有大片可建造的平地。
// ---------------------------------------------------------------------------
export const LAKES = [
  // ---- 中心区（v2.1，世界坐标 |x|、|z| ≤ 576 的内圈）----
  { x: -486, z: 40, rx: 54, rz: 118 },    // 西湖（西侧）
  { x: 490, z: -90, rx: 52, rz: 102 },    // 东湖（东侧）
  { x: -170, z: 496, rx: 94, rz: 50 },    // 南湖（南侧偏西，避开河道）
  { x: -286, z: -506, rx: 74, rz: 44 },   // 北潭（西北角的小湖）
  // ---- 外圈（v2.2，500 格地图新增）----
  { x: -860, z: -300, rx: 120, rz: 86 },  // 西月湖
  { x: -1320, z: 520, rx: 150, rz: 100 }, // 西望湖（大）
  { x: -980, z: 1180, rx: 110, rz: 88 },  // 西南湖
  { x: -1560, z: -760, rx: 120, rz: 110 },// 西北长湖
  { x: -1080, z: -1240, rx: 130, rz: 130 },// 北原湖
  { x: -1700, z: 210, rx: 90, rz: 120 },  // 西境湖
  { x: -520, z: 1460, rx: 120, rz: 78 },  // 南溪湖
  { x: -1740, z: 1470, rx: 96, rz: 86 }, // 远南湖
  { x: 860, z: 420, rx: 110, rz: 86 },    // 东湾湖
  { x: 1370, z: -330, rx: 140, rz: 100 }, // 东望湖（大）
  { x: 760, z: 1440, rx: 120, rz: 80 },   // 东南湖
  { x: 1500, z: 880, rx: 120, rz: 110 },  // 东洲湖
  { x: 1080, z: -1180, rx: 110, rz: 130 },// 北岭湖
  { x: 1620, z: -1350, rx: 100, rz: 90 }, // 东北湖
  { x: 470, z: -1180, rx: 100, rz: 70 },  // 北湾湖
  { x: 1250, z: 1480, rx: 95, rz: 110 },  // 南洲湖
  { x: 1780, z: 120, rx: 80, rz: 110 },   // 东境湖
  { x: 930, z: -640, rx: 70, rz: 64 },    // 东月潭
];
export const HILLS = [
  // ---- 中心区（v2.1）----
  // 东北山脉：主峰 + 两条次峰连成山脊
  { x: 500, z: -500, rx: 90, rz: 90, h: 32 },
  { x: 428, z: -522, rx: 74, rz: 50, h: 20 },
  { x: 540, z: -420, rx: 44, rz: 68, h: 24 },
  // 西北山丘
  { x: -496, z: -380, rx: 62, rz: 88, h: 22 },
  { x: -520, z: -232, rx: 42, rz: 62, h: 12 },
  // 西南丘陵
  { x: -390, z: 512, rx: 84, rz: 50, h: 15 },
  // 北部小山
  { x: 40, z: -520, rx: 90, rz: 48, h: 16 },
  // 东南丘陵
  { x: 370, z: 512, rx: 100, rz: 46, h: 18 },
  { x: 240, z: 532, rx: 56, rz: 26, h: 9 },
  // ---- 外圈（v2.2）----
  // 西北大山脉（雪山群）
  { x: -1550, z: -1520, rx: 240, rz: 180, h: 50 },
  { x: -1150, z: -1730, rx: 180, rz: 110, h: 28 },
  { x: -1790, z: -900, rx: 130, rz: 170, h: 34 },
  { x: -700, z: -1760, rx: 150, rz: 100, h: 22 },
  // 西南大山脉
  { x: -1450, z: 1620, rx: 200, rz: 140, h: 42 },
  { x: -1020, z: 1760, rx: 150, rz: 100, h: 24 },
  { x: -1780, z: 950, rx: 120, rz: 170, h: 30 },
  { x: -760, z: 1770, rx: 130, rz: 90, h: 20 },
  // 东南大山脉
  { x: 1500, z: 1700, rx: 220, rz: 150, h: 46 },
  { x: 1050, z: 1770, rx: 160, rz: 100, h: 26 },
  { x: 1800, z: 1350, rx: 110, rz: 140, h: 28 },
  { x: 640, z: 1780, rx: 120, rz: 90, h: 18 },
  // 东北大山脉
  { x: 1620, z: -1700, rx: 210, rz: 150, h: 44 },
  { x: 1250, z: -1800, rx: 150, rz: 90, h: 24 },
  { x: 1800, z: -900, rx: 100, rz: 160, h: 26 },
  { x: 620, z: -1770, rx: 150, rz: 100, h: 20 },
  // 外圈散布的丘陵
  { x: -800, z: 640, rx: 90, rz: 70, h: 14 },
  { x: 820, z: 1000, rx: 110, rz: 80, h: 16 },
  { x: -720, z: -840, rx: 100, rz: 80, h: 16 },
  { x: 1050, z: -220, rx: 90, rz: 70, h: 12 },
  { x: -260, z: 1020, rx: 90, rz: 60, h: 12 },
  { x: 260, z: -1000, rx: 90, rz: 60, h: 12 },
];
// 椭圆轮廓 + 角度扰动，让湖岸 / 山脚不是规则椭圆而是自然的凹凸形状；返回 <1 表示在轮廓内
function ellipseQ(dx, dz, rx, rz) {
  const ex = dx / rx, ez = dz / rz;
  const q = Math.hypot(ex, ez);
  if (q > 1.35) return 9;
  const a = Math.atan2(ez, ex);
  const w = 1 + 0.075 * Math.sin(a * 3 + rx * 0.11) + 0.045 * Math.sin(a * 5 + rz * 0.07);
  return q / w;
}
// 湖盆深度 0..1（0 = 干地，1 = 湖心）
export function lakeDepth(wx, wz) {
  if (activeMapId !== 'valley') return mapLakeDepth(mapEngine(activeMapId), wx, wz);
  let d = 0;
  for (let k = 0; k < LAKES.length; k++) {
    const L = LAKES[k];
    const dx = wx - L.x, dz = wz - L.z;
    if (Math.abs(dx) > L.rx * 1.35 || Math.abs(dz) > L.rz * 1.35) continue;
    const q = ellipseQ(dx, dz, L.rx, L.rz);
    if (q >= 1) continue;
    const t = clamp((1 - q) / 0.62, 0, 1);
    const v = t * t * (3 - 2 * t);
    if (v > d) d = v;
  }
  return d;
}
// 丘陵 / 山地高度（世界单位，0 = 平地）。紧支撑：椭圆轮廓外严格为 0
export function hillHeight(wx, wz) {
  if (activeMapId !== 'valley') return mapHillHeight(mapEngine(activeMapId), wx, wz);
  let h = 0;
  for (let k = 0; k < HILLS.length; k++) {
    const H = HILLS[k];
    const dx = wx - H.x, dz = wz - H.z;
    if (Math.abs(dx) > H.rx * 1.35 || Math.abs(dz) > H.rz * 1.35) continue;
    const q = ellipseQ(dx, dz, H.rx, H.rz);
    if (q >= 1) continue;
    const t = 1 - q;
    let v = H.h * t * t * (3 - 2 * t);
    // 山体表面起伏：叠一点山脊 / 沟谷噪声，避免光秃秃的馒头山
    v *= 0.84 + 0.16 * Math.abs(Math.sin(wx * 0.083 + wz * 0.057) * Math.sin(wz * 0.101 - wx * 0.047 + 1.3));
    h += v;
  }
  return h;
}

export const RIVER = { core: 15, bank: 29, depth: 2.4, waterY: -0.55 };
// v6.0：当前地图预设（valley 沿用旧地貌；其余走 maps.js 的样条河道 / 湖泊 / 山体）
let activeMapId = 'valley';
export function getActiveMapId() { return activeMapId; }
export function setActiveMap(id) {
  const def = getMapDef(id);
  activeMapId = def.id;
  TERRA.fill(TERRA_MID);
  rebuildTerrainMap();
  return activeMapId;
}
export function riverCenter(wz) {
  return 150 + 60 * Math.sin(wz * 0.0105 + 0.3) + 22 * Math.sin(wz * 0.027 + 1.1);
}
// 0 = 干地，1 = 河心（越接近 1 地势越低）
export function riverDepth(wx, wz) {
  if (activeMapId !== 'valley') return channelDepth(mapEngine(activeMapId), wx, wz);
  const d = Math.abs(wx - riverCenter(wz));
  if (d >= RIVER.bank) return 0;
  const t = clamp((d - RIVER.core) / (RIVER.bank - RIVER.core), 0, 1);
  return 1 - t * t * (3 - 2 * t);
}
// 所有水面（河道 + 湖泊）的深度 0..1
export function waterDepth(wx, wz) {
  const r = riverDepth(wx, wz);
  if (r > 0) return r;
  return lakeDepth(wx, wz);
}
// 地表高度：水面处下挖（河床 / 湖盆），其余为丘陵高度（平地 = 0）
export function terrainY(wx, wz) {
  const w = waterDepth(wx, wz);
  return w > 0 ? -RIVER.depth * w : hillHeight(wx, wz);
}

// ---------------------------------------------------------------------------
// 地形改造叠层（v2.3）：玩家用「⛰ 地形」工具在任意格上加减高度。
// TERRA 每格 1 字节：128 = 原样，每 ±1 = ±0.5m（范围 ±64m），RLE 压缩后空图只有几十字节。
// 所有「这里能不能建 / 是不是水 / 山高多少」都改为先查 terrainMap 缓存（叠层已并入）。
// ---------------------------------------------------------------------------
export const TERRA_MID = 128;
export const TERRA_STEP = 0.5;
const TERRA = new Uint8Array(N * N).fill(TERRA_MID);
export function terraRaw() { return TERRA; }
export function terraReset() {
  TERRA.fill(TERRA_MID);
  if (_terrainMap) rebuildTerrainMap();
}
export function terraSetAll(u8) {
  if (!u8 || u8.length !== N * N) return;
  TERRA.set(u8);
  rebuildTerrainMap();
}
export function terraDeltaAt(wx, wz) {
  const cx = clamp(Math.floor((wx + WORLD / 2) / CELL), 0, N - 1);
  const cz = clamp(Math.floor((wz + WORLD / 2) / CELL), 0, N - 1);
  const v = TERRA[cz * N + cx] - TERRA_MID;
  return v === 0 ? 0 : v * TERRA_STEP;
}
export function terraGetCell(x, z) { return inBounds(x, z) ? TERRA[z * N + x] : TERRA_MID; }
export function terraSetCell(x, z, v) {
  if (!inBounds(x, z)) return;
  const i = z * N + x;
  const nv = clamp(Math.round(v), 0, 255);
  if (TERRA[i] === nv) return;
  TERRA[i] = nv;
  if (_terrainMap) {
    const t = terrainYAt((x + 0.5) * CELL - WORLD / 2, (z + 0.5) * CELL - WORLD / 2);
    _terrainMap.depth[i] = t.d;
    _terrainMap.hill[i] = t.hill;
    _terrainMap.ver++; // v2.6：地貌变了，环境模拟里的静态地价底数需要重建
  }
}
// 叠加了地形改造后的地表信息：y = 最终地表高度，d = 等效水深 0..1（y<0 时），hill = 等效山高
export function terrainYAt(wx, wz) {
  const w = waterDepth(wx, wz);
  const base = w > 0 ? -RIVER.depth * w : hillHeight(wx, wz);
  const y = base + terraDeltaAt(wx, wz);
  if (y < 0) return { y, d: clamp(-y / RIVER.depth, 0, 1), hill: 0 };
  return { y, d: 0, hill: y };
}
function cellW(x, z) { return [(x + 0.5) * CELL - WORLD / 2, (z + 0.5) * CELL - WORLD / 2]; }
// 水格（被水淹没的格子：河道、湖泊或玩家挖出来的水）
export function isWaterCell(x, z) {
  if (x < 0 || z < 0 || x >= N || z >= N) return false;
  return terrainMap().depth[z * N + x] > (0.55 / RIVER.depth);
}
// 不可建造格：水域 / 岸坡 / 山坡
export function isBankCell(x, z) {
  if (x < 0 || z < 0 || x >= N || z >= N) return true;
  const i = z * N + x;
  const TM = terrainMap();
  if (TM.depth[i] > 0.02) return true;
  return TM.hill[i] > 0.6;
}
// 是否是山坡格（用于提示文案）
export function isHillCell(x, z) {
  if (x < 0 || z < 0 || x >= N || z >= N) return false;
  const TM = terrainMap();
  const i = z * N + x;
  return TM.depth[i] <= 0.02 && TM.hill[i] > 0.6;
}

// 静态地貌缓存（v2.2）：500×500 = 25 万格，把每格中心的「水深」「山高」预先算一遍，
// 供每日环境模拟 / 积雪遮罩 / 树木放置等全图循环直接查表；v2.3 起同时包含玩家地形改造叠层
let _terrainMap = null;
function rebuildTerrainMap() {
  const n2 = N * N;
  const depth = new Float32Array(n2);
  const hill = new Float32Array(n2);
  for (let z = 0; z < N; z++) {
    const wz = (z + 0.5) * CELL - WORLD / 2;
    for (let x = 0; x < N; x++) {
      const wx = (x + 0.5) * CELL - WORLD / 2;
      const i = z * N + x;
      const t = terrainYAt(wx, wz);
      depth[i] = t.d;
      hill[i] = t.hill;
    }
  }
  _terrainMap = { depth, hill, ver: ((_terrainMap && _terrainMap.ver) || 0) + 1 };
}
export function terrainMap() {
  if (_terrainMap) return _terrainMap;
  rebuildTerrainMap();
  return _terrainMap;
}

export function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
// v2.9：新游戏难度预设——影响开局资金、需求强度、事件 / 灾害概率（不影响存档兼容，存档里只记难度名）
export const DIFFICULTY = {
  easy: { name: '轻松', icon: '🌱', money: 1.5, demand: 1.2, event: 0.5, desc: '开局资金 ×1.5、需求 +20%、事件与灾害概率减半' },
  normal: { name: '标准', icon: '⚖', money: 1.0, demand: 1.0, event: 1.0, desc: '标准平衡参数' },
  hard: { name: '硬核', icon: '🔥', money: 0.65, demand: 0.85, event: 1.6, desc: '开局资金 ×0.65、需求 −15%、事件与灾害概率 ×1.6' },
  // v5.0：自定义难度（金额 / 税率倍率 / 灾害频率 / 需求强度 / 地图种子保存在 s.custom）
  custom: { name: '自定义', icon: '🎛', money: 1.0, demand: 1.0, event: 1.0, desc: '自定义初始资金、税率倍率、灾害频率、需求倍率与地图种子' },
};
export function diffOf(s) {
  if (s && s.difficulty === 'custom') {
    const c = s.custom || {};
    return { name: '自定义', icon: '🎛', money: 1.0, demand: Number(c.demandMul) || 1, event: Number(c.eventMul) || 1, taxMul: Number(c.taxMul) || 1, desc: '自定义难度' };
  }
  return DIFFICULTY[(s && s.difficulty) || 'normal'] || DIFFICULTY.normal;
}
// v2.9：色弱友好配色映射（红绿色弱）：绿 → 蓝青、红 → 品红、黄 → 亮黄白、蓝系与灰阶保持不变
export function cvdRGB(r, g, b) {
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
  if (mx - mn < 26) return [r, g, b];
  if (b >= g && b >= r) return [r, g, b];
  if (r > 150 && g > 150 && b < 140 && Math.abs(r - g) < 80) return [255, 238, 130];
  if (g >= r) { const k = g / 255; return [Math.round(60 + 30 * k), Math.round(110 + 110 * k), Math.round(210 + 45 * k)]; }
  const k = r / 255; return [Math.round(230 + 25 * k), Math.round(50 + 60 * k), Math.round(190 + 40 * k)];
}
export function cvdHex(hex) {
  if (typeof hex !== 'string') return hex;
  const m = /^#([0-9a-fA-F]{6})$/.exec(hex.trim());
  if (!m) return hex;
  const n = parseInt(m[1], 16);
  const out = cvdRGB((n >> 16) & 255, (n >> 8) & 255, n & 255);
  return '#' + out.map((v) => Math.max(0, Math.min(255, v | 0)).toString(16).padStart(2, '0')).join('');
}
export function idx(x, z) { return z * N + x; }
export function inBounds(x, z) { return x >= 0 && z >= 0 && x < N && z < N; }