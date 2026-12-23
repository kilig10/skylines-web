// v5.0 深度模拟扩展：天气种类（暴雨/暴雪/雾/大风）、水资源动态、人口结构与教育、交通事故、
// 真实通勤、原料产业链、地标旅游联动、地价约束、灾后恢复期、货运铁路、每日挑战与自定义难度。
// 全部为纯逻辑（不依赖 DOM / Three.js），由 sim.js 的 onDay / settleMonth / growBuildings 等接入。
import { N, CELL, WORLD, idx, clamp, PLANT_SPECS, IND_SPECS, ZONE_R, ZONE_C, ZONE_I, ZONE_O, ROAD_INFO } from './config.js';
import { computeCap } from './city.js';

export const PATH_TYPE = 13; // 步行 / 骑行道

// 确定性伪随机（同一天 / 同一盐值结果固定，便于存档复现与每日挑战）
export function hash2(n, salt = 0) {
  const x = Math.sin((n + 1) * 12.9898 + (salt + 1) * 78.233) * 43758.5453;
  return x - Math.floor(x);
}

// ---------------------------------------------------------------------------
// 1) 天气系统（v5.0）：晴 / 小雨 / 暴雨雷暴 / 小雪 / 暴雪 / 雾 / 大风
// ---------------------------------------------------------------------------
export const WEATHER = {
  clear:    { label: '晴',       icon: '☀️', rain: 0, snow: 0, fog: 0, windMul: 1.0, slow: 1.0,  traffic: 1.0 },
  rain:     { label: '小到中雨', icon: '🌧️', rain: 0.7, snow: 0, fog: 0.15, windMul: 1.1, slow: 1.12, traffic: 1.12 },
  storm:    { label: '暴雨雷暴', icon: '⛈️', rain: 1.0, snow: 0, fog: 0.3, windMul: 1.6, slow: 1.22, traffic: 1.22 },
  snow:     { label: '小雪',     icon: '🌨️', rain: 0, snow: 0.65, fog: 0.2, windMul: 1.0, slow: 1.18, traffic: 1.18 },
  blizzard: { label: '暴雪寒潮', icon: '❄️', rain: 0, snow: 1.0, fog: 0.55, windMul: 1.7, slow: 1.3, traffic: 1.3 },
  fog:      { label: '大雾',     icon: '🌫️', rain: 0, snow: 0, fog: 1.0, windMul: 0.25, slow: 1.1, traffic: 1.1 },
  windy:    { label: '大风',     icon: '💨', rain: 0, snow: 0, fog: 0, windMul: 2.2, slow: 1.0, traffic: 1.0 },
};
export const WEATHER_KEYS = Object.keys(WEATHER);

// 与 v2.8 相同的降水节奏：每 15 天里第 10.0~14.4 天为降水日；非降水日在春秋冬偶发大雾 / 大风
export function weatherForDay(day, season) {
  const dd = ((day % 15) + 15) % 15;
  const wet = dd >= 10.0 && dd < 14.4;
  const wetT = clamp((dd - 10.0) / 4.4, 0, 1);
  if (wet) {
    if (season === 0) {
      const h = hash2(day, 31);
      return h < 0.34 ? 'blizzard' : 'snow';
    }
    const h = hash2(day, 17);
    const stormChance = season === 2 ? 0.5 : 0.18;
    return h < stormChance ? 'storm' : 'rain';
  }
  const h = hash2(day, 7);
  const fogChance = season === 0 ? 0.1 : season === 1 ? 0.13 : season === 2 ? 0.05 : 0.14;
  if (h < fogChance) return 'fog';
  if (h < fogChance + 0.12) return 'windy';
  return 'clear';
}

// 在 onDay 里代替原来固定 15 天周期：写入 s.wx（完整天气信息）并同步旧字段 s.weather / s.weatherSlow / s.weatherPower
export function applyWeather(s, weatherPowerFor) {
  const season = s.season || 0;
  const kind = weatherForDay(s.day, season);
  const w = WEATHER[kind];
  let power = weatherPowerFor ? weatherPowerFor(s.day) : 1;
  // 暴雨 / 暴雪把强度抬高；雾天大风天使原有降水强度不再生效
  if (kind === 'storm') power = Math.max(1.7, power * 1.5);
  else if (kind === 'blizzard') power = Math.max(1.6, power * 1.4);
  else if (w.rain === 0 && w.snow === 0) power = 1;
  const temp = season === 0 ? -4 + hash2(s.day, 3) * 5 : season === 1 ? 8 + hash2(s.day, 3) * 8 : season === 2 ? 22 + hash2(s.day, 3) * 9 : 10 + hash2(s.day, 3) * 8;
  s.wx = {
    kind, label: w.label, icon: w.icon, rain: w.rain, snow: w.snow, fog: w.fog, windMul: w.windMul,
    trafficSlow: w.slow, power, temp: Math.round(temp), season,
  };
  s.weather = w.snow > 0 ? 'snow' : w.rain > 0 ? 'rain' : 'clear'; // 兼容旧逻辑（满意度 / 车速 / 渲染）
  s.weatherKind = kind;
  s.weatherSlow = w.slow;
  s.weatherPower = power;
  s.weatherLabel = w.label;
  s.weatherIcon = w.icon;
  // 雾 / 风：雾天湿雾让污染更难扩散、风天加速扩散
  s.windMul = w.windMul;
  s.fogLevel = w.fog;
  s.weatherRain = w.rain;
  s.weatherSnow = w.snow;
  return s.wx;
}

// ---------------------------------------------------------------------------
// 2) 水资源动态（v5.0）：暴雨涨水 / 旱季水位下降 / 污水超载
// ---------------------------------------------------------------------------
export function updateWaterState(s) {
  const kind = s.weatherKind || 'clear';
  const season = s.season || 0;
  // 旱季：夏 / 秋每 50 天里有一段 14 天左右的少雨窗口（由确定性哈希决定）
  let drought = 0;
  const block = Math.floor(s.day / 50);
  const dh = hash2(block, 91);
  if ((season === 2 || season === 3) && dh < 0.55) {
    const start = block * 50 + 18 + Math.floor(dh * 20);
    if (s.day >= start && s.day < start + 14) drought = Math.sin(clamp((s.day - start) / 14, 0, 1) * Math.PI);
  }
  let lvl = 0;
  if (kind === 'rain') lvl = 0.35;
  else if (kind === 'storm') lvl = 0.9;
  else if (kind === 'blizzard') lvl = 0.3;
  if (s.day >= 25 && s.maxPop >= 80 && hash2(s.day, 55) < 0.02 * 0.6 && lvl === 0) { /* 事件由 events.js 管理 */ }
  // 暴雨 / 洪水事件叠加
  const floodLvl = s.floodLvl || 0;
  if (floodLvl > 0) lvl = Math.max(lvl, 0.6 + floodLvl * 0.6);
  lvl = clamp(lvl - drought * 0.55, 0, 1.6);
  if (season === 0) lvl = Math.max(lvl, 0.15); // 冬季枯水期也有基础水位
  const st = s.stats || {};
  const sewCap = st.sewageCap || 0, sewUse = st.sewageUsed || 0;
  const sewOver = sewCap > 0 ? clamp((sewUse / sewCap - 0.85) / 0.15, 0, 1) : 0;
  // 抽水站效率：水位低（旱季）效率下降最多 35%，洪水时满负荷
  const supplyF = drought > 0.05 ? 1 - 0.35 * drought : 1;
  s.envWater = { lvl, drought, supplyF, sewOver, flood: lvl > 0.6 };
  s.waterLvl = lvl;
  s.drought = drought;
  s.sewOver = sewOver;
  return s.envWater;
}

// 污水超载 → 河流变色（渲染读 s.sewOver）+ 地价惩罚
export function waterLandPenalty(s) {
  return (s.sewOver || 0) * 12 + (s.drought || 0) * 4;
}

// ---------------------------------------------------------------------------
// 3) 人口结构与教育（v5.0）
// ---------------------------------------------------------------------------
export function updateSociety(s, st) {
  const pop = s.pop || 0;
  const total = st.total || 0;
  const eduF = total ? st.coveredEdu / total : 0;
  // 学校学位：小学 1 座 420 人、大学 1 座 1100 人（随预算拨款浮动）
  let schoolCap = 0, uniCount = 0, priCount = 0;
  for (const p of (s.plants || [])) {
    const def = PLANT_SPECS[p.spec];
    if (!def) continue;
    const adj = s.budgetAdj && s.budgetAdj.edu !== undefined ? clamp(Number(s.budgetAdj.edu) || 100, 50, 150) : 100;
    if (def.kind !== 'edu') continue;
    if (p.spec === 'edu2') { uniCount++; schoolCap += 1100 * adj / 100; } else { priCount++; schoolCap += 420 * adj / 100; }
  }
  const eduCapRatio = pop > 0 ? clamp(schoolCap / (pop * 0.62), 0, 1) : 0;
  const eduRatio = clamp(eduF * 0.55 + eduCapRatio * 0.45, 0, 1);
  // 年龄分层：少儿 18%、劳动年龄 62%、老年 20%（教育越普及，可就业劳动力比例略升）
  s.society = {
    kids: Math.round(pop * 0.18),
    working: Math.round(pop * (0.58 + 0.06 * eduRatio)),
    elderly: Math.round(pop * 0.20),
    eduF, eduCapRatio, eduRatio, schoolCap: Math.round(schoolCap), priCount, uniCount,
  };
  s.eduRatio = eduRatio;
  return s.society;
}

// 教育驱动的税收 / 岗位质量：高学历劳动力比例提升税收上限（最多 +12%）
export function eduTaxMul(s) {
  return 1 + (s.eduRatio || 0) * 0.12;
}

// ---------------------------------------------------------------------------
// 4) 交通事故与故障车（v5.0）
// ---------------------------------------------------------------------------
export function accidentChance(s) {
  const k = s.weatherKind || 'clear';
  const wx = k === 'storm' ? 2.8 : k === 'blizzard' ? 3.2 : k === 'rain' ? 1.7 : k === 'snow' ? 2.1 : k === 'fog' ? 1.8 : k === 'windy' ? 1.25 : 1;
  const cong = 0.5 + (s.congestionBase || 0) * 1.8;
  const safe = (s.v6 && s.v6.ordinances && s.v6.ordinances.workSafety) ? 0.6 : 1; // v6.0 安全生产法令 −40%
  return 0.10 * wx * cong * safe;
}

export function updateAccidents(s) {
  if (!s.accidents) s.accidents = [];
  s.accidents = s.accidents.filter((a) => a.until > s.day);
  const list = s._roadList;
  if (list && list.length && s.accidents.length < 4) {
    const n = list.length;
    const nTry = Math.round(accidentChance(s) * 4);
    for (let k = 0; k < nTry && s.accidents.length < 4; k++) {
      if (hash2(s.day * 31 + k, 401) > accidentChance(s) * 0.4) continue;
      const i = list[Math.floor(hash2(s.day * 17 + k, 402) * n) % n];
      const t = s.roads[i];
      if (!t || !ROAD_INFO[t] || ROAD_INFO[t].kind === 'tunnel' || (s.traffic && (s.traffic[i] || 0) < 0.2)) continue;
      if (s.accidents.some((a) => a.i === i)) continue;
      const x = i % N, z = (i / N) | 0;
      const type = hash2(i + s.day, 403) < 0.55 ? 'crash' : 'stall';
      const dur = 1 + Math.floor(hash2(i + s.day, 404) * 2);
      s.accidents.push({ i, x, z, type, until: s.day + dur, since: s.day });
    }
  }
  // 占用车道 → 该路段流量放大，供 traffic.js 读取
  s._accMap = s._accMap || new Map();
  s._accMap.clear();
  for (const a of s.accidents) s._accMap.set(a.i, 1.6);
  return s.accidents;
}

// ---------------------------------------------------------------------------
// 5) 公交 / 地铁真实通勤计时 + 步行骑行道
// ---------------------------------------------------------------------------
export function updateCommute(s, st) {
  const total = st.total || 0;
  const parkCover = total ? st.coveredPark / total : 0;
  const busLines = (s.busRoutes || []).filter((r) => r && r.stops && r.stops.length >= 2).length;
  const metroLines = (s.metroRoutes || []).length;
  const congest = clamp((s.congestionBase || 0), 0, 1.3);
  const wxK = s.weatherKind || 'clear';
  const wxSlow = wxK === 'storm' ? 1.25 : wxK === 'blizzard' ? 1.3 : wxK === 'fog' ? 1.12 : 1;
  // 步行 / 骑行道：每 20 格有效路径减少 6% 的短途汽车出行（最多 −24%）
  let pathCells = 0;
  if (s._pathCount === undefined || s._roadCount !== s._pathRoadCount) {
    pathCells = 0;
    const R = s.roads;
    for (let i = 0; i < R.length; i++) if (R[i] === PATH_TYPE) pathCells++;
    s._pathCount = pathCells; s._pathRoadCount = s._roadCount;
  } else pathCells = s._pathCount;
  const pathF = clamp(1 - Math.min(0.24, pathCells / 20 * 0.06), 0.76, 1);
  // 分担率
  let busShare = clamp(busLines * 0.09 * (1 + (s.busExtra && Object.keys(s.busExtra).length ? 0.1 : 0)), 0, 0.36);
  let metroShare = clamp(metroLines * 0.12, 0, 0.42);
  let walkShare = clamp(0.12 + (1 - pathF) + parkCover * 0.06, 0, 0.34);
  if (busShare + metroShare + walkShare > 0.82) { const k = 0.82 / (busShare + metroShare + walkShare); busShare *= k; metroShare *= k; walkShare *= k; }
  const carShare = clamp(1 - busShare - metroShare - walkShare, 0.15, 1);
  // 单程通勤分钟：步行 6~15 分钟 + 车程受拥堵 / 天气影响；乘车还要算候车 / 换乘
  const carMin = (10 + congest * 20 - 2) * wxSlow * pathF;
  const busMin = 8 + congest * 6 + 5 + Math.max(0, 2 - busLines * 0.3);
  const metroMin = 6 + congest * 2 + 4;
  const walkMin = 9 + 4 * pathF - parkCover * 2;
  const minutes = carShare * carMin + busShare * busMin + metroShare * metroMin + walkShare * walkMin;
  s.commuteAvgMin = Math.round(clamp(minutes, 6, 60));
  s._pathCells = pathCells;
  s.commute = {
    minutes: s.commuteAvgMin, car: Math.round(carShare * 100), bus: Math.round(busShare * 100),
    metro: Math.round(metroShare * 100), walk: Math.round(walkShare * 100),
    carMin: Math.round(carMin), busMin: Math.round(busMin), metroMin: Math.round(metroMin), walkMin: Math.round(walkMin),
    pathCells, pathF: +pathF.toFixed(3), parks: Math.round(parkCover * 100),
  };
  return s.commute;
}

// ---------------------------------------------------------------------------
// 6) 产业分工再深一层：原料 → 本地工厂加工（原料不足工厂减产）
// ---------------------------------------------------------------------------
export function updateRawChain(s, st) {
  let rawProd = 0, materialProd = 0, factoryCap = 0;
  const rawSectors = {}; // 1 农业 / 2 林业 / 3 矿业 / 4 石油
  for (const b of s.buildings) {
    if (b.type !== ZONE_I || !b.powered || !b.watered) continue;
    const cap = computeCap(b.type, b.level, b.dens === undefined ? 1 : b.dens);
    const sp = IND_SPECS[b.spec || 0] || IND_SPECS[0];
    if (sp.id === 0) factoryCap += cap;
    else {
      let f = 0.4 * sp.prod;
      if (sp.id === 1 && s.season === 0) f *= 0.5; else if (sp.id === 1 && (s.season === 2 || s.season === 3)) f *= 1.15;
      const v = cap * f;
      rawProd += v; rawSectors[sp.id] = (rawSectors[sp.id] || 0) + v;
    }
  }
  // 综合工厂每天每岗位消耗 0.55 单位原料；库存缓冲 3 天
  const need = factoryCap * 0.55;
  if (s.rawStock === undefined) s.rawStock = 0;
  const stockCap = Math.max(40, factoryCap * 1.8);
  s.rawStock = clamp(s.rawStock + rawProd - Math.min(need, rawProd + s.rawStock), 0, stockCap);
  let ratio = 1;
  if (factoryCap > 0) {
    if (rawProd >= need) ratio = 1 + Math.min(0.12, ((rawProd - need) / Math.max(1, need)) * 0.1);
    else ratio = clamp(0.55 + (s.rawStock / Math.max(1, need * 2)) * 0.45, 0.5, 0.95);
  }
  const prevShort = !!(s.raw && s.raw.shortage);
  s.raw = { prod: Math.round(rawProd), need: Math.round(need), factoryCap: Math.round(factoryCap), stock: Math.round(s.rawStock), ratio: +ratio.toFixed(3), shortage: ratio < 0.9 && factoryCap > 0, sectors: rawSectors };
  if (s.raw.shortage && !prevShort && s.day > 5) {
    s.lastEvent = { day: s.day, text: '🏭 原料不足：本地综合工厂减产中（原料库存偏低）—— 多划农业 / 林业 / 矿业 / 石油区为工厂供料，或在HUD「📊 城市数据」查看原料链' };
    s.lastEventKind = 'warn';
  }
  return s.raw;
}

// 综合工厂（spec 0）产出系数：原料越充足产出越高（0.6~1.12）
export function rawFactorFor(s, b) {
  if (!b || b.type !== ZONE_I) return 1;
  const sp = IND_SPECS[b.spec || 0] || IND_SPECS[0];
  if (sp.id === 0) return (s.raw && s.raw.ratio) || 1;
  return 1;
}

// ---------------------------------------------------------------------------
// 7) 地标联动旅游：游客目的地 = 地标 + 公园 + 商业街（地标周边 8 格内商铺）
// ---------------------------------------------------------------------------
export function updateTourism(s, st) {
  const landmarks = [], parks = [];
  for (const p of (s.plants || [])) {
    const def = PLANT_SPECS[p.spec];
    if (!def) continue;
    if (def.kind === 'landmark') landmarks.push({ x: p.x, z: p.z, spec: p.spec, value: def.tourism || 200 });
    else if (def.kind === 'park') parks.push({ x: p.x, z: p.z, spec: p.spec });
  }
  // 商业街：地标 10 格内的商业 / 办公建筑
  let shops = 0;
  for (const b of s.buildings) {
    if (b.type !== ZONE_C && b.type !== ZONE_O) continue;
    for (const L of landmarks) if (Math.abs(L.x - b.x) + Math.abs(L.z - b.z) <= 10) { shops++; break; }
  }
  const nightMul = (s.policies && s.policies.nightLight ? 1.2 : 1) * ((s.v6 && s.v6.ordinances && s.v6.ordinances.nightEconomy) ? 1.14 : 1);
  const pop = s.pop || 0;
  let visitors = Math.round((landmarks.reduce((a, l) => a + l.value, 0) * (0.5 + Math.min(2.2, pop / 3200)) + parks.length * 45 + shops * 12) * nightMul * (s.external && s.external.connected ? 1.25 : 1));
  // v6.0：旅游局法令 +20% 游客
  if (s.v6 && s.v6.ordinances && s.v6.ordinances.tourismBureau) visitors = Math.round(visitors * 1.2);
  // 商业税加成：每处地标 +2.5%，每 20 家地标周边商业 +1%，上限 +18%
  const boost = clamp(landmarks.length * 0.025 + Math.min(0.06, shops * 0.0005) + ((s.policies && s.policies.nightLight) ? 0.03 : 0), 0, 0.18);
  // 游客目的地（供小地图 / 渲染）：地标 + 公园 + 商业街
  const spots = [];
  for (const L of landmarks) spots.push({ x: L.x, z: L.z, kind: 'landmark' });
  for (const p of parks.slice(0, 12)) spots.push({ x: p.x, z: p.z, kind: 'park' });
  let n = 0;
  for (const b of s.buildings) {
    if (n >= 14) break;
    if (b.type !== ZONE_C) continue;
    for (const L of landmarks) if (Math.abs(L.x - b.x) + Math.abs(L.z - b.z) <= 10) { spots.push({ x: b.x, z: b.z, kind: 'shop' }); n++; break; }
  }
  s.tourism = { visitors, landmarks: landmarks.length, parks: parks.length, shops, boost: +boost.toFixed(3), spots, night: nightMul };
  s.tourists = visitors;
  return s.tourism;
}

export function tourismComMul(s) { return 1 + ((s.tourism && s.tourism.boost) || 0); }

// ---------------------------------------------------------------------------
// 8) 灾后恢复期（v5.0）：道路限速、建筑减速修复、应急支出
// ---------------------------------------------------------------------------
export const RECOVERY_DAYS = 4;
export function startRecovery(s, days = RECOVERY_DAYS) {
  s.recoveryUntil = Math.max(s.recoveryUntil || 0, (s.day || 0) + days);
  s.recoveryFrom = s.day || 0;
}
export function recoveryInfo(s) {
  const left = Math.max(0, (s.recoveryUntil || 0) - (s.day || 0));
  return { active: left > 0, daysLeft: left, total: RECOVERY_DAYS };
}

// ---------------------------------------------------------------------------
// 9) 跨城货运铁路 / 货运站（v5.0）
// ---------------------------------------------------------------------------
export const RAIL_SPEC = 'rail1';
export function updateRail(s) {
  const stations = [];
  for (const p of (s.plants || [])) if (p.spec === RAIL_SPEC) stations.push({ x: p.x, z: p.z });
  const pairs = [];
  for (let i = 0; i < stations.length; i++) {
    for (let j = i + 1; j < stations.length; j++) {
      const d = Math.hypot(stations[j].x - stations[i].x, stations[j].z - stations[i].z);
      if (d >= 10 && d <= 140) pairs.push([d, i, j]);
    }
  }
  pairs.sort((a, b) => a[0] - b[0]);
  const used = new Set(), routes = [];
  for (const [, i, j] of pairs) {
    if (used.has(i) || used.has(j)) continue;
    used.add(i); used.add(j);
    routes.push({ a: stations[i], b: stations[j] });
  }
  s.rail = { stations: stations.length, routes, open: routes.length > 0, connected: !!(s.external && s.external.connected) };
  s.railBonus = routes.length ? clamp(0.12 * routes.length + (s.rail.connected ? 0.18 : 0.05), 0, 0.6) : 0;
  return s.rail;
}
export function railMonthlyIncome(s) {
  const r = s.rail || {};
  if (!r.routes || !r.routes.length) return 0;
  return Math.round(r.routes.length * (s.rail.connected ? 2200 : 900) * (0.6 + Math.min(1.8, (s.pop || 0) / 4000)));
}

// ---------------------------------------------------------------------------
// 10) 收费站排队与 ETC（v5.0）
// ---------------------------------------------------------------------------
export const ETC_COST = 26000;
export function etcOn(s) { return !!(s.v5flags && s.v5flags.etc); }
export function buyEtc(s) {
  if (etcOn(s)) return 'ETC 车道已经升级过了';
  if (!(s.policies && s.policies.extToll)) return '请先开启「城际收费站」政策，再升级 ETC';
  if (s.money < ETC_COST) return `资金不足（ETC 车道需要 ¥${ETC_COST.toLocaleString('zh-CN')}）`;
  s.money -= ETC_COST;
  if (!s.v5flags) s.v5flags = {};
  s.v5flags.etc = true;
  s.lastEvent = { day: s.day, text: '🎫 ETC 车道已开通：收费站排队大幅缓解，边贸收入 +8%' };
  return null;
}
// 收费站排队系数：开启收费站且已打通外部 → 高速入口 / 出口路段流量放大，ETC 后大幅降低
export function tollQueueFactor(s) {
  if (!(s.policies && s.policies.extToll) || !(s.external && s.external.connected)) return 1;
  const q = etcOn(s) ? 0.28 : 1.0;
  const popF = clamp((s.pop || 0) / 1500, 0.25, 1.2);
  return 1 + q * 0.55 * popF;
}
export function etcIncomeMul(s) {
  if (!(s.policies && s.policies.extToll) || !(s.external && s.external.connected)) return 1;
  return etcOn(s) ? 1.08 : 1;
}

// ---------------------------------------------------------------------------
// 11) 需求链延伸（v5.0）：R 受岗位空缺 + 通勤时间 + 公园覆盖；C 受游客 + 消费力
// ---------------------------------------------------------------------------
export function demandBias(s, st) {
  const total = st.total || 0;
  const parkF = total ? st.coveredPark / total : 0;
  const employ = (s.pop || 0) > 5 ? clamp((s.jobsFilled || 0) / Math.max(1, (s.pop || 0) * 0.55), 0, 1.2) : 0.6;
  const commute = s.commuteAvgMin || 12;
  const tours = (s.tourism && s.tourism.visitors) || 0;
  const out = { r: 0, c: 0, i: 0, o: 0, why: {} };
  // 住宅：岗位空缺多 → 更多人愿意搬来；通勤太长、缺公园 → 抑制
  const vac = Math.max(0, st.jobCap - (s.jobsFilled || 0));
  out.r += clamp(vac * 0.12, 0, 7) + parkF * 8 - clamp((commute - 16) * 0.55, 0, 8);
  if (commute > 22 && parkF < 0.4) { out.r -= 3; out.why.r = `通勤 ${Math.round(commute)} 分钟偏长、公园覆盖 ${Math.round(parkF * 100)}% 偏低`; }
  // 商业：游客 + 消费力（就业率）
  out.c += Math.min(9, tours / 220) + (employ - 0.7) * 10 - (s.raw && s.raw.shortage ? 2 : 0);
  if (tours > 150 && employ > 0.75) out.why.c = `游客 ${tours} 人、就业率 ${Math.round(employ * 100)}% 带动消费`;
  // 工业：原料不足 → 鼓励原料型产业；岗位不足略升
  out.i += st.iJobs < (s.pop || 0) * 0.22 ? 3 : 0;
  if (s.raw && s.raw.shortage) { out.i += 4; out.why.i = `本地工厂缺原料（原料 ${s.raw.prod}/需求 ${s.raw.need}）→ 多划农业/林业/矿业/石油`; }
  // 办公：受教育劳动力比例越高，办公需求越旺；学位不足则受限
  const eduR = s.eduRatio || 0;
  out.o += eduR * 16 - ((s.society && s.society.eduCapRatio < 0.5) ? 4 : 0);
  if ((s.society && s.society.eduCapRatio < 0.5) && s.pop > 300) out.why.o = `学校学位不足（${s.society.schoolCap} 个学位）→ 多建小学 / 大学`;
  return out;
}

// 满意度附加：通勤 / 教育 / 公园 / 游客 / 恢复期 / 污水 / 旱季 / 地价约束
export function happinessDelta(s, st) {
  const total = st.total || 0;
  let d = 0;
  const mins = s.commuteAvgMin || 12;
  d -= clamp((mins - 14) * 0.28, 0, 8);
  d += (s.eduRatio || 0) * 4;
  const tours = (s.tourism && s.tourism.visitors) || 0;
  d += Math.min(4, tours / 400);
  d -= (s.sewOver || 0) * 4;
  d -= (s.drought || 0) * 2;
  if (recoveryInfo(s).active) d -= 3;
  d -= Math.min(5, (s.accidents ? s.accidents.length : 0) * 1.2);
  if (total && st.coveredPark !== undefined) d += (st.coveredPark / total) * 3;
  return d;
}

// 每日统一入口（在 onDay 的 computeStats 之后调用）
export function v5OnDay(s, st) {
  if (!s.v5flags) s.v5flags = {};
  if (!s.accidents) s.accidents = [];
  updateSociety(s, st);
  updateRawChain(s, st);
  updateCommute(s, st);
  updateTourism(s, st);
  updateRail(s);
  updateAccidents(s);
  return { recovery: recoveryInfo(s), society: s.society, raw: s.raw, tourism: s.tourism, commute: s.commute, rail: s.rail };
}

// 月结：返回 v5 附加收入项（货运铁路）与地价 / 污水惩罚信息
export function v5Monthly(s) {
  updateRail(s);
  updateTourism(s, s.stats || {});
  const railInc = railMonthlyIncome(s);
  return {
    railInc,
    tourBoost: (s.tourism && s.tourism.boost) || 0,
    eduTax: eduTaxMul(s),
    waterPenalty: waterLandPenalty(s),
  };
}

// ---------------------------------------------------------------------------
// 12) 每日挑战与分享码 / 自定义难度新游戏+
// ---------------------------------------------------------------------------
export function todayKey(d = new Date()) {
  const y = d.getFullYear(), m = String(d.getMonth() + 1).padStart(2, '0'), dd = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${dd}`;
}
export function dailySeed(key) {
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) { h ^= key.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0) % 2000000000 + 1;
}
export const DAILY_KEY = 'skylines-daily';
export function dailyChallenge(key = todayKey()) {
  const seed = dailySeed(key);
  const target = 380 + Math.floor(hash2(seed, 1) * 6) * 45; // 380 ~ 605 人
  const days = 120 + Math.floor(hash2(seed, 2) * 3) * 15;
  const money = 36000 + Math.floor(hash2(seed, 3) * 4) * 3000;
  return {
    id: 'daily', daily: true, date: key, seed, days, money, reward: 12000,
    icon: '📅', name: `每日挑战 ${key}`, goal: { pop: target },
    desc: `${days} 天内让城市人口达到 ${target} 人（今日种子 ${seed}，所有玩家同一张图）。`,
    hint: '修路 → 划住宅区 → 建电厂和水站；别忘了城际高速可以打通外部客源',
  };
}
export function loadDailyRecord(key = todayKey()) {
  try {
    const o = JSON.parse(localStorage.getItem(DAILY_KEY) || '{}');
    return o && o.date === key ? o : null;
  } catch (_) { return null; }
}
export function saveDailyRecord(rec) {
  try { localStorage.setItem(DAILY_KEY, JSON.stringify(rec)); } catch (_) {}
}
// 分享码：日期 + 人口 + 天数 + 满意度 → base36 紧凑串（可从成绩卡分享）
export function makeShareCode({ date, pop, day, happy, stars }) {
  const parts = [date.replace(/-/g, ''), Math.round(pop), Math.round(day), Math.round(happy || 0), stars || 0];
  return 'SK5-' + parts.map((v) => Number(v).toString(36).toUpperCase()).join('-');
}
export function parseShareCode(code) {
  const m = /^SK5-([0-9A-Z]+)-([0-9A-Z]+)-([0-9A-Z]+)-([0-9A-Z]+)-([0-9A-Z]+)$/i.exec(String(code || '').trim());
  if (!m) return null;
  const d = m[1];
  return { date: `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`, pop: parseInt(m[2], 36), day: parseInt(m[3], 36), happy: parseInt(m[4], 36), stars: parseInt(m[5], 36) };
}

export const CUSTOM_DEFAULT = { money: 200000, eventMul: 1, demandMul: 1, taxMul: 1, seed: 0 };
export function normalizeCustom(c) {
  const o = { ...CUSTOM_DEFAULT, ...(c || {}) };
  o.money = clamp(Math.round(Number(o.money) || 200000), 10000, 2000000);
  o.eventMul = clamp(Number(o.eventMul) || 1, 0.2, 3);
  o.demandMul = clamp(Number(o.demandMul) || 1, 0.5, 2);
  o.taxMul = clamp(Number(o.taxMul) || 1, 0.6, 1.6);
  o.seed = Math.abs(Math.round(Number(o.seed) || 0)) % 2000000000;
  return o;
}
// 新游戏+：完成过挑战 / 拥有成就时，继承部分成就并额外获得启动资金
export function ngPlusBonus(s) {
  const ach = (s.ach || []).length;
  const ch = s.challenge && s.challenge.done ? 1 : 0;
  if (!ach && !ch) return 0;
  return 30000 + Math.min(90000, ach * 6000 + ch * 20000);
}