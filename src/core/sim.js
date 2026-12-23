import { N, CELL, WORLD, DAY_SECONDS, ECO, ZONE_R, ZONE_C, ZONE_I, ZONE_O, ZONE_INFO, clamp, idx, inBounds, codeType, codeDens, DENS_INFO, ROAD_INFO, PLANT_SPECS, MILESTONES, isWaterCell, IND_SPECS, indSpecOf, METRO_MIN_LEN, METRO_MAX_LEN, MAX_METRO_ROUTES, diffOf } from './config.js';
import { computeStats, computeCap, adjacentToRoad, hasRoad, hasGroundRoad, roadServices, removeBuildingAt } from './city.js';
import { updateTraffic, rushFactor } from './traffic.js';
import { getMapTrait } from './maps.js';
import { getActiveMapId } from './config.js';
import { updateEnvironment } from './environment.js';
import { tickEvents, floodCheck, hasEvent, seasonOfDay } from './events.js';
import { updateQuests } from './quests.js';
import { updateAchievements } from './achievements.js';
import { weatherPowerFor, onDayFreight, freightSummary, freightTaxMul, extMonthlyIncome } from './freight.js';
import {
  applyWeather, updateWaterState, v5OnDay, demandBias, happinessDelta, v5Monthly,
  rawFactorFor, tourismComMul, eduTaxMul, tollQueueFactor, etcIncomeMul, recoveryInfo, PATH_TYPE,
} from './expansion.js';
import { v6OnDay, v6Mods, v6CanGrow, v6TaxMul, v6Monthly, v6MonthlyReport, v6SettleLoss } from './v6.js';

function demandOf(s, type) {
  if (type === ZONE_R) return s.demand.r;
  if (type === ZONE_C) return s.demand.c;
  if (type === ZONE_O) return s.demand.o === undefined ? 0 : s.demand.o;
  return s.demand.i;
}

// 推进模拟。dtReal 为真实秒数（已包含帧间隔上限），内部按速度倍率折算游戏时间
export function simStep(s, dtReal) {
  if (s._dayAcc === undefined) s._dayAcc = 0;
  if (s.paused) return;
  s._dayAcc += (dtReal * s.speed) / DAY_SECONDS;
  let guard = 0;
  while (s._dayAcc >= 1 && guard < 60) {
    s._dayAcc -= 1;
    guard++;
    s.day++;
    onDay(s);
  }
}

// 调试/压力测试用：直接推进 n 天
export function advanceDays(s, n) {
  for (let i = 0; i < n; i++) { s.day++; onDay(s); }
}

// v2.3：波动风向（每 5 天左右转一次，肉眼可见污染羽流往下风向漂）
function updateWind(s) {
  const ang = 0.7 + Math.sin(s.day * 0.021) * 1.15 + Math.sin(s.day * 0.0071 + 1.3) * 0.5;
  const nx = Math.cos(ang), nz = Math.sin(ang);
  if (!s.wind) s.wind = { x: 1, z: 0, deg: 0 };
  s.wind.x = nx; s.wind.z = nz;
  s.wind.deg = ((ang * 180 / Math.PI) % 360 + 360) % 360;
}

// v2.3：渡轮航线——两座码头之间连线（8 个采样点）全在水面上且距离 ≤ 17 格，就自动配对成一条航线
function updateFerryRoutes(s) {
  const docks = [];
  for (const p of (s.plants || [])) {
    const def = PLANT_SPECS[p.spec];
    if (def && def.kind === 'ferry') docks.push(p);
  }
  const routes = [];
  const used = new Set();
  for (let i = 0; i < docks.length; i++) {
    if (used.has(i)) continue;
    let best = -1, bd = 1e9;
    for (let j = i + 1; j < docks.length; j++) {
      if (used.has(j)) continue;
      const dx = docks[j].x - docks[i].x, dz = docks[j].z - docks[i].z;
      const d = Math.hypot(dx, dz);
      if (d > 17 || d < 5) continue;
      let ok = true;
      for (let k = 1; k < 8; k++) {
        const cx = Math.floor(docks[i].x + dx * k / 8 + 0.5);
        const cz = Math.floor(docks[i].z + dz * k / 8 + 0.5);
        if (!isWaterCell(cx, cz)) { ok = false; break; }
      }
      if (ok && d < bd) { bd = d; best = j; }
    }
    if (best >= 0) {
      used.add(i); used.add(best);
      routes.push([{ x: docks[i].x, z: docks[i].z }, { x: docks[best].x, z: docks[best].z }]);
    }
  }
  s.ferryRoutes = routes;
  if (s.stats) s.stats.ferryRoutes = routes.length;
  return routes;
}
export { updateFerryRoutes };

// v2.4：地铁线路——每两座相距 10~46 格的地铁站自动配对成一条地铁线（按距离从近到远贪心配对）
function updateMetroRoutes(s) {
  const st = [];
  for (const p of (s.plants || [])) {
    const def = PLANT_SPECS[p.spec];
    if (def && def.kind === 'metro') st.push(p);
  }
  const pairs = [];
  for (let i = 0; i < st.length; i++) {
    for (let j = i + 1; j < st.length; j++) {
      const d = Math.hypot(st[j].x - st[i].x, st[j].z - st[i].z);
      if (d >= METRO_MIN_LEN && d <= METRO_MAX_LEN) pairs.push([d, i, j]);
    }
  }
  pairs.sort((a, b) => a[0] - b[0]);
  const used = new Set(), routes = [];
  for (const [d, i, j] of pairs) {
    if (routes.length >= MAX_METRO_ROUTES) break;
    if (used.has(i) || used.has(j)) continue;
    used.add(i); used.add(j);
    routes.push({ a: { x: st[i].x, z: st[i].z }, b: { x: st[j].x, z: st[j].z }, len: +d.toFixed(1) });
  }
  s.metroRoutes = routes;
  if (s.stats) s.stats.metroRoutes = routes.length;
  return routes;
}
export { updateMetroRoutes };

// v2.8 公交经营化：每条公交线统计沿线（站点曼哈顿 6 格内）住宅人口 → 月度客流 / 满载率 / 票款
// 满载率 ≥ 0.95 判为拥挤（满意度扣分，提示加站）；票款 ¥2/人次（开了「公交补贴」政策打 7 折）
export function computeBusEconomy(s) {
  const routes = s.busRoutes || [];
  const lines = [];
  let totalInc = 0, crowded = 0, totalRiders = 0, opsCost = 0;
  for (let r = 0; r < routes.length; r++) {
    const stops = (routes[r] && routes[r].stops) || [];
    if (stops.length < 2) { lines.push({ stops: stops.length, served: 0, riders: 0, cap: 0, crowd: 0, inc: 0, crowded: false, extra: 0 }); continue; }
    const extra = Math.min(3, Math.max(0, (s.busExtra && s.busExtra[r]) | 0));
    opsCost += extra * 220; // 每加开 1 档班次（+35% 运力）每月运营费 ¥220
    let served = 0;
    for (const b of s.buildings) {
      if (b.type !== ZONE_R || !b.powered || !b.watered) continue;
      for (let k = 0; k < stops.length; k++) {
        if (Math.abs(stops[k][0] - b.x) + Math.abs(stops[k][1] - b.z) <= 6) {
          served += computeCap(b.type, b.level, b.dens === undefined ? 1 : b.dens);
          break;
        }
      }
    }
    const cap = Math.round(stops.length * 140 * (1 + 0.35 * extra));
    const riders = Math.min(cap, Math.round(served * 0.5 + stops.length * 14));
    const crowd = cap ? riders / cap : 0;
    const fare = (s.policies && s.policies.busSub) ? 0.7 : 1;
    const inc = Math.round(riders * 2 * fare);
    const isCrowded = crowd >= 0.95;
    if (isCrowded) crowded++;
    totalInc += inc; totalRiders += riders;
    lines.push({ stops: stops.length, served, riders, cap, crowd: +crowd.toFixed(2), inc, crowded: isCrowded, extra });
  }
  return { lines, totalInc, crowded, totalRiders, opsCost };
}

// v2.8 地铁换乘加成：两条不同地铁线共用同一座车站（端点相距 ≤ 4 格）→ 计 1 处换乘
export function countMetroTransfers(routes) {
  const mr = routes || [];
  let n = 0;
  for (let i = 0; i < mr.length; i++) {
    for (let j = i + 1; j < mr.length; j++) {
      const ends = [[mr[i].a, mr[j].a], [mr[i].a, mr[j].b], [mr[i].b, mr[j].a], [mr[i].b, mr[j].b]];
      for (const [p, q] of ends) {
        if (p && q && Math.hypot(p.x - q.x, p.z - q.z) <= 4) { n++; break; }
      }
    }
  }
  return n;
}

export function takeLoan(s, amt = 50000) {
  if (!s.loan) s.loan = { amount: 0 };
  if (s.loan.amount + amt > 200000) return '贷款总额不能超过 ¥200,000';
  s.loan.amount += amt;
  s.money += amt;
  return null;
}
export function repayLoan(s) {
  const a = (s.loan && s.loan.amount) || 0;
  if (a <= 0) return '当前没有贷款';
  if (s.money < a) return `资金不足，还清需要 ¥${a.toLocaleString('zh-CN')}`;
  s.money -= a;
  s.loan.amount = 0;
  return null;
}

function onDay(s) {
  // v1.8：先处理随机事件（过期 / 触发 / 全局倍率），再算城市统计，这样热浪的用电倍率当天就生效
  v6SettleLoss(s); // v6.0：tickEvents 清零 _evLoss 之前先结算灾害保险理赔
  tickEvents(s);
  // v2.8 四季与天气：季节（0 冬 1 春 2 夏 3 秋）影响用电 / 农业 / 满意度；降水日（与渲染层同一节奏：每 15 天 10.0~14.4 天下雨，冬天变雪）影响车速拥堵
  {
    const mn = Math.floor((s.day % 360) / 30) + 1;
    s.season = seasonOfDay(s.day);
    s._seasonPowerMul = (mn === 12 || mn === 1 || mn === 2) ? 1.25 : (mn === 6 || mn === 7 || mn === 8) ? 1.12 : 1;
    // v5.0：天气系统升级为 7 种：晴 / 雨 / 暴雨雷暴 / 小雪 / 暴雪 / 大雾 / 大风
    applyWeather(s, weatherPowerFor);
    updateWaterState(s);
  }
  updateWind(s);
  // v5.0：大风天风速放大、大雾天风速减弱（污染羽流与树摆 / 云速都读 s.wind / s.windMul）
  if (s.wx) { const wm = s.wx.windMul || 1; s.wind.x *= wm; s.wind.z *= wm; }
  // 收费站排队系数（ETC 可大幅缓解）—— traffic.js 读 s._tollF
  s._tollF = tollQueueFactor(s);
  const st = computeStats(s);
  s.stats = st;
  // v5.0：灾后恢复期 — 道路限速 + 建筑减速修复
  const rec = recoveryInfo(s);
  if (rec.active) s.weatherSlow *= 1.06;
  {
    const wf = Math.max(0.001, (s.pop || 0) * 0.55);
    s.unemployment = (s.pop || 0) > 5 ? clamp(1 - (s.jobsFilled || 0) / wf, 0, 1) : 0;
    s.vacancies = Math.max(0, st.jobCap - (s.jobsFilled || 0));
  }
  updateFerryRoutes(s);
  updateMetroRoutes(s);
  // v5.0：人口结构 / 教育、原料链、真实通勤、旅游联动、货运铁路、交通事故
  v5OnDay(s, st);
  // v6.0：街区政策 / 法令 / 出口订单 / 灾害保险 / 顾问 / 信用评级
  v6OnDay(s, st);

  // 居民与岗位逐步填充，避免数字瞬间跳变
  const workTarget = Math.min(st.jobCap, st.resCap * 0.55);
  s.pop += (st.resCap - s.pop) * 0.1;
  if (s.pop < 0.05) s.pop = 0;
  s.jobsFilled += (workTarget - s.jobsFilled) * 0.1;
  if (s.jobsFilled < 0.05) s.jobsFilled = 0;
  s.maxPop = Math.max(s.maxPop || 0, s.pop);
  checkMilestones(s);
  // 流感（v1.8）：医疗覆盖率不足 55% 时，居民每天流失 1.5%
  if (hasEvent(s, 'flu')) {
    const covH = st.total ? st.coveredHealth / st.total : 1;
    if (covH < 0.55) {
      s.pop *= 0.985;
      if (!s._fluMsgDay || s.day - s._fluMsgDay >= 5) {
        s._fluMsgDay = s.day;
        s.lastEvent = { day: s.day, text: `🤒 流感蔓延：医疗覆盖率只有 ${Math.round(covH * 100)}%，部分居民离开城市（多建诊所 / 医院）` };
      }
    }
  }

  // RCI 需求：岗位多于劳动力 → 住宅需求高；空置多 → 住宅需求低；人口多 → 商业/工业需求高；加税会抑制对应需求
  const tx = s.taxes;
  const workforce = s.pop * 0.55;
  const vacancy = st.resCap > 0 ? Math.max(0, 1 - s.pop / st.resCap) : 0;
  const rd = 40 + clamp((st.jobCap - workforce) * 1.0, -25, 35) - vacancy * 70 - (tx.r - ECO.baseTax) * 1.8;
  const pol = s.policies || {};
  const cd = 48 + clamp(s.pop * 0.28 - st.cJobs, -25, 30) - (tx.c - ECO.baseTax) * 1.8 + (pol.busSub ? 4 : 0) + ((s.ferryRoutes && s.ferryRoutes.length) ? 3 : 0);
  const id = 44 + clamp(s.pop * 0.26 - st.iJobs, -25, 28) - (tx.i - ECO.baseTax) * 1.8 - (pol.indLimit ? 16 : 0);
  const eduF = st.total ? st.coveredEdu / st.total : 0;
  const od = 24 + clamp(s.pop * 0.24 - (st.oJobs || 0), -20, 32) - (tx.c - ECO.baseTax) * 1.2 + eduF * 16 + ((s.metroRoutes && s.metroRoutes.length) ? 4 : 0);
  // v6.2：地图专属机制——住宅/商业需求加成
  const mapT = getMapTrait(getActiveMapId());
  const rd2 = mapT.resBonus ? rd * mapT.resBonus : rd;
  const cd2 = mapT.comBonus ? cd * mapT.comBonus : cd;
  // v2.9：难度需求系数（轻松 +20%、硬核 −15%）
  const dMul = diffOf(s).demand || 1;
  s.demand.r = clamp(rd2 * dMul, 0, 100);
  s.demand.c = clamp(cd2 * dMul, 0, 100);
  s.demand.i = clamp(id * dMul, 0, 100);
  s.demand.o = clamp(od * dMul, 0, 100);
  // v3.1：已打通外部城市 → 外部客流 / 消费带动商业、工业、办公需求
  if (s.external && s.external.connected) {
    s.demand.c = clamp(s.demand.c + 6, 0, 100);
    s.demand.i = clamp(s.demand.i + 6, 0, 100);
    s.demand.o = clamp(s.demand.o + 4, 0, 100);
  }
  // v5.0：需求链延伸（R 受岗位空缺+通勤+公园；C 受游客+消费力；I 受原料链；O 受教育学位）
  {
    const bias = demandBias(s, st);
    s.demand.r = clamp(s.demand.r + bias.r, 0, 100);
    s.demand.c = clamp(s.demand.c + bias.c, 0, 100);
    s.demand.i = clamp(s.demand.i + bias.i, 0, 100);
    s.demand.o = clamp(s.demand.o + bias.o, 0, 100);
    if (!s.demandWhy) s.demandWhy = {};
    if (bias.why.r && s.demand.r < 35) s.demandWhy.r = (s.demandWhy.r ? s.demandWhy.r + '；' : '') + bias.why.r;
    if (bias.why.c && s.demand.c < 35) s.demandWhy.c = (s.demandWhy.c ? s.demandWhy.c + '；' : '') + bias.why.c;
    if (bias.why.i && s.demand.i < 35) s.demandWhy.i = (s.demandWhy.i ? s.demandWhy.i + '；' : '') + bias.why.i;
    if (bias.why.o && s.demand.o < 35) s.demandWhy.o = (s.demandWhy.o ? s.demandWhy.o + '；' : '') + bias.why.o;
  }
      // 办公需求受地铁与教育带动：已有办公区越多，需求越趋饱和
  // v6.0：法令与街区政策带来的需求修正
  {
    const m6 = v6Mods(s);
    s.demand.r = clamp(s.demand.r + m6.demandR, 0, 100);
    s.demand.c = clamp(s.demand.c + m6.demandC, 0, 100);
    s.demand.i = clamp(s.demand.i + m6.demandI, 0, 100);
    s.demand.o = clamp(s.demand.o + m6.demandO, 0, 100);
  }
  // v2.7：需求偏低时把原因写出来（HUD 需求面板直接显示，告诉玩家下一步该做什么）
  {
    const why = {};
    const gapR = st.jobCap - workforce;
    if (s.demand.r < 28) {
      const p = [];
      if (vacancy > 0.22) p.push(`空房偏多（空置 ${Math.round(vacancy * 100)}%）`);
      if (gapR < 5 || st.jobCap < 20) p.push(`岗位不足（岗位 ${Math.round(st.jobCap)} / 劳动力 ${Math.round(workforce)}）`);
      if (tx.r - ECO.baseTax > 1) p.push(`住宅税 ${tx.r}% 偏高`);
      why.r = p.length ? p.join('、') + ' → 多划商业 / 工业区创造岗位，或适当降低住宅税' : '需求偏低 → 先多划商业 / 工业区创造岗位，人口才会继续增长';
    }
    if (s.demand.c < 28) {
      const p = [];
      if (s.pop < 120) p.push(`人口太少（${Math.round(s.pop)} 人），购买力不足`);
      else if (st.cJobs > s.pop * 0.28 + 2) p.push(`商业岗位已饱和（${Math.round(st.cJobs)} 个岗位）`);
      if (tx.c - ECO.baseTax > 1) p.push(`商业税 ${tx.c}% 偏高`);
      why.c = p.length ? p.join('、') + ' → 多划住宅区增加居民，或降低商业税' : '需求偏低 → 增加人口 / 适当降低商业税';
    }
    if (s.demand.i < 28) {
      const p = [];
      if (s.pop < 100) p.push(`人口太少（${Math.round(s.pop)} 人），缺少劳动力`);
      else if (st.iJobs > s.pop * 0.26 + 2) p.push(`工业岗位已饱和（${Math.round(st.iJobs)} 个岗位）`);
      if (tx.i - ECO.baseTax > 1) p.push(`工业税 ${tx.i}% 偏高`);
      if (pol.indLimit) p.push('已开启「重污染工业限制」政策（−16）');
      why.i = p.length ? p.join('、') + ' → 多划住宅 / 降低工业税' : '需求偏低 → 增加人口 / 降低工业税';
    }
    if (s.demand.o < 28) {
      const p = [];
      if (eduF < 0.35) p.push(`教育覆盖低（${Math.round(eduF * 100)}%），建学校可提升办公需求`);
      if (s.pop < 200) p.push(`人口偏少（${Math.round(s.pop)} 人）`);
      else if ((st.oJobs || 0) > s.pop * 0.24 + 2) p.push(`办公岗位已饱和（${Math.round(st.oJobs || 0)} 个岗位）`);
      if (tx.c - ECO.baseTax > 1) p.push(`商业税（办公同税）${tx.c}% 偏高`);
      why.o = p.length ? p.join('、') : '需求偏低 → 建学校 / 地铁提升办公需求';
    }
    s.demandWhy = why;
  }
  growBuildings(s);
  levelUpBuildings(s);
  onDayFreight(s); // v4.0：货物流转（商店消耗库存 / 工厂出货）+ 建筑老化
  fireRisk(s);
  // 暴雨内涝（v1.8）：临河低洼建筑有概率被淹损毁
  {
    const lost = floodCheck(s);
    if (lost) {
      const cells = [];
      for (const b of s.buildings) if (b._flooded) { cells.push(idx(b.x, b.z)); b._flooded = false; }
      let n = 0;
      for (const ci of cells) if (removeBuildingAt(s, ci)) n++;
      if (n) {
        s._evLoss = (s._evLoss || 0) + n * 3200;
        s.lastEvent = { day: s.day, text: `🌊 暴雨内涝：河边 ${n} 栋低洼建筑被淹损毁（远离河岸重建更安全）` };
        s.stats = computeStats(s);
      }
    }
  }
  crimeRisk(s);
  utilityRisk(s);
  // 交通：按最新建筑分布重算每条路的流量与拥堵
  updateTraffic(s);
  // 环境：污染 / 噪音扩散 + 地价（依赖最新建筑、设施与车流）
  updateEnvironment(s, st);
  // v2.6：诊断「已规划但没长出建筑」的格子卡在哪一步，供 HUD 提醒条给出下一步操作
  s.diag = growthDiag(s);
  const cong = Math.min(1.2, (s.congestionBase || 0) * rushFactor(s));

  // 满意度：就业、财政 + 各项市政服务覆盖率 − 缺电缺水 − 税负 − 交通拥堵
  const employ = Math.min(1, st.jobCap / Math.max(workforce, 0.001));
  const total = st.total || 0;
  const ratio = (k) => (total ? k / total : 1);
  const unserved = total ? (total - Math.min(st.powered, st.watered)) / total : 0;
  const avgTax = (tx.r + tx.c + tx.i) / 3;
  let hap = 30 + employ * 24 + (s.money >= 0 ? 8 : -15)
    - unserved * 30
    + ratio(st.sewered) * 6 + ratio(st.garbaged) * 6
    + ratio(st.coveredFire) * 3 + ratio(st.coveredHealth) * 7 + ratio(st.coveredEdu) * 5
    + ratio(st.coveredPolice) * 4 + ratio(st.coveredPark) * 5 + ratio(st.coveredBus) * 4
    - (avgTax - ECO.baseTax) * 2.2
    - cong * 9
    + (s.eventHap || 0)                        // 随机事件（热浪 −4 / 庆典 +8 …）
    + Math.min(8, (st.landmarkCount || 0) * 1.5) // 地标提升城市自豪感
    + (pol.busSub ? 3 : 0) + (pol.ecoZone ? 2 : 0) - (pol.congFee ? 4 : 0) // v2.3 政策
    + (pol.wasteSort ? 2 : 0) + (pol.nightLight ? 2 : 0) - (pol.oddEven ? 1 : 0) + (pol.renew ? 2 : 0) // v2.9 新政策：垃圾分类 / 夜景灯光 / 限行
    + Math.min(6, (s.ferryRoutes ? s.ferryRoutes.length : 0) * 2)           // 渡轮航线
    + Math.min(6, (s.metroRoutes ? s.metroRoutes.length : 0) * 1.5)       // v2.4 地铁线
    + Math.min(3, (s.metroTransfers || 0) * 1.5)                         // v2.8 地铁换乘加成
    - Math.min(4, (s.busCrowded || 0) * 2)                               // v2.8 公交线路拥挤（满载率 ≥95% 扣分）
    - (s.weather === 'rain' ? 0.8 : s.weather === 'snow' ? 1.6 : 0);     // v2.8 雨雪天出行不便
  // 垃圾 / 污水处理厂持续满载：居民不满（额外 −4 满意度各）
  if (st.garbageCap > 0 && st.garbageUsed >= st.garbageCap - 0.5) hap -= 4;
  if (st.sewageCap > 0 && st.sewageUsed >= st.sewageCap - 0.5) hap -= 4;
  // 环境：地价高更满意（最多 ±7），污染 / 噪音拉低满意度（最多 −7 / −6）
  const env = s.env;
  if (env) {
    hap += clamp((env.land - 50) * 0.14, -7, 7) - Math.min(7, env.poll * 0.07) - Math.min(6, env.noise * 0.055);
  }
  // v5.0：通勤时长 / 教育 / 游客 / 污水超载 / 旱季 / 恢复期 / 交通事故
  hap += happinessDelta(s, st);
  hap += v6Mods(s).hap; // v6.0：法令满意度（绿色城市 / 高福利 / 教育强国 / 防洪 / 街区绿化）
  s.happiness = Math.round(clamp(hap, 0, 100));

  if (s.day % 30 === 0) settleMonth(s, st);
  // 新手引导任务链（v1.8）：满足条件自动完成并发奖励
  updateQuests(s);
  // 长期成就（v2.4）
  updateAchievements(s);
}

// v2.6：为什么还不长楼？统计「已规划 + 还没建筑」的格子各自被什么卡住
// （新建筑只会在紧邻「通电 + 通水」的地面道路旁长出来；重污染地块不长住宅）
export function growthDiag(s) {
  const net = s._net;
  if (!net) return null;
  const zones = s.zones, bg = s.bGrid, pw = net.power, wt = net.water;
  const d = { zoned: 0, ok: 0, noRoad: 0, noPower: 0, noWater: 0, noBoth: 0, polluted: 0, first: null };
  const mark = (x, z) => { if (!d.first) d.first = [x, z]; };
  for (let z = 1; z < N - 1; z++) {
    const row = z * N;
    for (let x = 1; x < N - 1; x++) {
      const i = row + x;
      if (!zones[i] || bg[i] >= 0) continue;
      d.zoned++;
      let roadN = false, hp = false, hw = false;
      for (let k = 0; k < 4; k++) {
        const nx = k === 0 ? x - 1 : k === 1 ? x + 1 : x;
        const nz = k === 2 ? z - 1 : k === 3 ? z + 1 : z;
        if (!hasGroundRoad(s, nx, nz)) continue;
        roadN = true;
        const ni = nz * N + nx;
        if (pw[ni]) hp = true;
        if (wt[ni]) hw = true;
      }
      if (!roadN) { d.noRoad++; mark(x, z); }
      else if (hp && hw) {
        if (codeType(zones[i]) === ZONE_R && s.poll && s.poll[i] > 55) { d.polluted++; mark(x, z); }
        else d.ok++;
      } else if (!hp && !hw) { d.noBoth++; mark(x, z); }
      else if (!hp) { d.noPower++; mark(x, z); }
      else { d.noWater++; mark(x, z); }
    }
  }
  return d;
}

function growBuildings(s) {
  const maxPerDay = 10;
  let built = 0;
  const bs = s.buildings;
  for (let z = 1; z < N - 1 && built < maxPerDay; z++) {
    for (let x = 1; x < N - 1 && built < maxPerDay; x++) {
      const i = idx(x, z);
      const code = s.zones[i];
      if (!code || s.bGrid[i] >= 0) continue;
      const t = codeType(code);
      const dens = codeDens(code);
      const d = demandOf(s, t);
      if (d < 12) continue;
      if (!adjacentToRoad(s, x, z)) continue;
      // 新建筑只会长在“通电 + 通水”的地面道路旁
      if (!roadServices(s, x, z)) continue;
      // 重污染地块不长住宅（工业 / 商业不受限）
      if (t === ZONE_R && s.poll && s.poll[i] > 55) continue;
      // v5.0：高密度建筑只在周边地价达标（≥42）时出现
      if (dens === 2 && s.land && s.land[i] < 42) continue;
      // v6.0：街区政策「限高 / 禁重工业」
      const specCand = t === ZONE_I ? ((s.indSpec && s.indSpec[i]) || 0) : 0;
      if (!v6CanGrow(s, x, z, t, dens, 1, specCand)) continue;
      // 密度越高，长出一栋越慢（但容量大得多）；灾后恢复期建筑生长明显放慢
      const densSlow = dens === 2 ? 0.55 : dens === 1 ? 0.85 : 1.05;
      const recSlow = recoveryInfo(s).active ? 0.5 : 1;
      if (Math.random() < d * 0.002 * densSlow * recSlow) {
        const nb = { x, z, type: t, level: 1, dens, seed: (Math.random() * 1e9) | 0, born: s.day };
        if (t === ZONE_I) nb.spec = specCand; // v2.4：记住这栋工厂的产业类型
        bs.push(nb);
        s.bGrid[i] = bs.length - 1;
        built++;
        s.dirtyBuildings = true;
      }
    }
  }
}

function levelUpBuildings(s) {
  const bs = s.buildings;
  for (let k = 0; k < bs.length; k++) {
    const b = bs[k];
    const dens = b.dens === undefined ? 1 : b.dens;
    const maxLevel = DENS_INFO[dens].maxLevel;
    if (b.level >= maxLevel) continue;
    if (!v6CanGrow(s, b.x, b.z, b.type, dens, b.level + 1, b.spec)) continue; // v6.0 街区「限高」
    if (!b.powered || !b.watered) continue; // 缺电或缺水的楼不会升级
    if (s.day - b.born < 18) continue;
    const d = demandOf(s, b.type);
    if (d < 15) continue;
    // 等级越高越难升级；附近同类型建筑越多越容易成片升级；有教育覆盖升级更快；没污水/垃圾处理会拖慢
    let near = 0;
    for (let dz = -2; dz <= 2; dz++) for (let dx = -2; dx <= 2; dx++) {
      if (!dx && !dz) continue;
      const nx = b.x + dx, nz = b.z + dz;
      if (inBounds(nx, nz)) {
        const bi = s.bGrid[idx(nx, nz)];
        if (bi >= 0 && bs[bi] && bs[bi].type === b.type && bs[bi].level >= b.level) near++;
      }
    }
    let p = 0.018 * (d / 100) * (1 + near * 0.15) * (b.level === 1 ? 1 : 0.7);
    if (b.covEdu) p *= 1.35;
    if (!b.sewered) p *= 0.5;
    if (!b.garbage) p *= 0.6;
    // 地价越高升级越快（0.72× ~ 1.44×）；住宅在重污染 / 高噪音地块明显放慢
    const li = idx(b.x, b.z);
    if (s.land) p *= 0.72 + (s.land[li] / 100) * 0.72;
    // v5.0：高等级建筑需要周边地价达标（三级楼要求地价 ≥55）；灾后恢复期修复放慢
    if (b.level >= 2 && s.land && s.land[li] < 55) continue;
    if (recoveryInfo(s).active) p *= 0.5;
    if (b.type === ZONE_R) {
      if (s.poll && s.poll[li] > 50) p *= 0.45;
      if (s.noise && s.noise[li] > 65) p *= 0.6;
    }
    if (Math.random() < p) {
      b.level++;
      s.dirtyBuildings = true;
    }
  }
}

// 没有消防覆盖的楼：每天极小概率起火；v5.0：火灾改为「延迟到场」机制——消防车沿路网 A* 赶赴现场，
// 堵车 / 事故会让到场延误一天，延误期间火势会向四邻蔓延；及时到场则扑灭、不蔓延。
function fireRisk(s) {
  if (!s.buildings.length && !(s.fires && s.fires.length)) return;
  if (!s.fires) s.fires = [];
  for (let i = s.fires.length - 1; i >= 0; i--) {
    const f = s.fires[i];
    if (s.day < f.due) continue;
    s.fires.splice(i, 1);
    const fi = idx(f.x, f.z);
    if (s.bGrid[fi] < 0) continue;
    removeBuildingAt(s, fi);
    let spread = 0;
    if (!f.contained) {
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        if (spread >= 2) break;
        const nx = f.x + dx, nz = f.z + dz;
        if (!inBounds(nx, nz)) continue;
        const ni = idx(nx, nz);
        const bi = s.bGrid[ni];
        if (bi < 0) continue;
        const nb = s.buildings[bi];
        if (!nb || nb.covFire) continue;
        if (Math.random() < 0.35) { removeBuildingAt(s, ni); spread++; }
      }
    }
    s.lastEvent = {
      day: s.day,
      text: f.contained
        ? '🚒 消防队及时到场，一栋起火的建筑已被扑灭（未蔓延）'
        : `🔥 一栋建筑着火${f.delay > 1 ? '（消防车被堵在路上，延误到场）' : ''}，已被烧毁` + (spread ? `，火势蔓延又烧毁了相邻 ${spread} 栋建筑` : ''),
    };
    s.lastEventKind = 'warn';
    s.stats = computeStats(s);
  }
  if (!s.buildings.length) return;
  if (Math.random() > 0.004 * v6Mods(s).fire) return; // 大多数日子直接跳过，省性能（安全生产法令降低火灾）
  for (let k = 0; k < s.buildings.length; k++) {
    const b = s.buildings[k];
    if (b.covFire) continue;
    if (s.fires.some((f) => f.x === b.x && f.z === b.z)) continue;
    if (Math.random() < 0.03) {
      // 到场时间：道路拥堵 / 有事故 → 延误 1 天；附近有消防局且道路通畅 → 当天扑灭（不蔓延）
      const delayed = (s.congestionBase || 0) > 0.45 || (s.accidents && s.accidents.length > 0);
      let nearFire = false;
      for (const p of (s.plants || [])) {
        const def = PLANT_SPECS[p.spec];
        if (!def || def.kind !== 'fire') continue;
        if (Math.abs(p.x - b.x) + Math.abs(p.z - b.z) <= (def.radius || 26) + 6) { nearFire = true; break; }
      }
      const delay = delayed ? 2 : 1;
      s.fires.push({ x: b.x, z: b.z, due: s.day + delay, day: s.day, delay, contained: nearFire && !delayed });
      s.fireDispatch = { x: b.x, z: b.z, kind: 1, day: s.day };
      s.lastEvent = { day: s.day, text: `🚒 一栋未在消防覆盖范围内的建筑起火！${delayed ? '道路拥堵 / 事故导致消防车被堵，可能延误到场并蔓延…' : '消防车已出发赶往现场'}`, event: true };
      s.lastEventKind = 'event';
      return;
    }
  }
}

// 里程碑：人口达到阈值 → 发奖励 + 弹提示
function checkMilestones(s) {
  if (!s.milestones) s.milestones = [];
  for (let i = 0; i < MILESTONES.length; i++) {
    if (s.milestones.includes(i)) continue;
    const m = MILESTONES[i];
    if ((s.maxPop || 0) >= m.pop) {
      s.milestones.push(i);
      s.money += m.reward;
      s.lastEvent = { day: s.day, text: `🏆 里程碑「${m.name}」达成（人口 ${m.pop}）！奖励 ¥${m.reward.toLocaleString('zh-CN')}` };
    }
  }
}

// 没有治安覆盖的楼：偶尔发生盗窃案（破财 + 提示）
function crimeRisk(s) {
  if (!s.buildings.length) return;
  if (Math.random() > 0.012) return;
  for (let k = 0; k < s.buildings.length; k++) {
    const b = s.buildings[k];
    if (b.covPolice) continue;
    if (Math.random() < 0.06) {
      s.money -= 300;
      s.lastEvent = { day: s.day, text: '🚓 一栋没有治安覆盖的建筑失窃，损失 ¥300（建派出所 / 警察总局可覆盖）' };
      return;
    }
  }
}

// 垃圾 / 污水处理能力不足时的事件提示
function utilityRisk(s) {
  const st = s.stats;
  if (!st) return;
  if (st.garbageCap > 0 && st.garbageUsed >= st.garbageCap - 0.5 && s.day % 30 === 15) {
    s.lastEvent = { day: s.day, text: '🗑️ 垃圾处理能力已满，部分垃圾无人清运（加建垃圾中转站 / 焚烧厂）' };
  } else if (st.sewageCap > 0 && st.sewageUsed >= st.sewageCap - 0.5 && s.day % 30 === 5) {
    s.lastEvent = { day: s.day, text: '🚽 污水厂满负荷，部分污水溢流（加建污水厂）' };
  }
  // 环境提醒：污染 / 噪音偏高（每月各提醒一次，避免刷屏）
  if (s.env && s.day % 30 === 20 && s.env.poll >= 45) {
    s.lastEvent = { day: s.day, text: `🏭 城区平均污染偏高（${s.env.poll}）——把工业区、燃煤电厂、焚烧厂 / 污水厂挪到远离住宅的地方，左侧「污染」图层可查看范围` };
  } else if (s.env && s.day % 30 === 10 && s.env.noise >= 58) {
    s.lastEvent = { day: s.day, text: `🔊 城区平均噪音偏高（${s.env.noise}）——主干道 / 高速穿住宅区会吵，可修高架、改用公交或加公园缓冲，左侧「噪音」图层可查看` };
  }
}

function settleMonth(s, st) {
  const tx = s.taxes, b = ECO.baseTax;
  // 地价税收系数：平均地价高于 50 时最高 +10%，低于时最多 −7.5%
  const landMul = 1 + clamp(((s.env && s.env.land) || 50) - 50, -15, 20) / 200;
  const fSum = freightSummary(s);
  const fMul = freightTaxMul(s); // v4.0：缺货 / 堆货 / 老旧楼宇对税收的影响
  const diffTax = diffOf(s).taxMul || 1; // v5.0：自定义难度税率倍率
  const t6r = v6TaxMul(s, 'r'), t6c = v6TaxMul(s, 'c'), t6o = v6TaxMul(s, 'o'), t6i = v6TaxMul(s, 'i'); // v6.0 拉弗曲线 / 法令 / 街区
  const resTax = s.pop * ECO.taxPop * (tx.r / b) * landMul * fMul.oldMul * diffTax * t6r;
  // 岗位税按商业 / 办公 / 工业拆开：先统计各自实际提供的岗位数（已供电供水）
  let cCap = 0, oCap = 0, iCap = 0, iTaxCap = 0, exportVal = 0;
  for (const bl of s.buildings) {
    if (!bl.powered || !bl.watered) continue;
    const cap = computeCap(bl.type, bl.level, bl.dens === undefined ? 1 : bl.dens);
    if (bl.type === ZONE_C) cCap += cap;
    else if (bl.type === ZONE_O) oCap += cap;
    else if (bl.type === ZONE_I) {
      const sp = IND_SPECS[bl.spec || 0] || IND_SPECS[0];
      iCap += cap;
      iTaxCap += cap * sp.tax;
      // 产业分工（v2.4）：工业品出口——不同产业产出系数不同，随城市人口（外部市场）放大
      // v2.8 四季：农业（id 1）冬季产出减半、夏秋丰收；其它产业不受季节影响
      let prodF = sp.prod;
      if (sp.id === 1) prodF *= (s.season === 0 ? 0.5 : s.season === 2 ? 1.15 : s.season === 3 ? 1.1 : 1.0);
      exportVal += cap * 11 * prodF * rawFactorFor(s, bl) * (0.7 + Math.min(1.6, (s.pop || 0) / 2500));
    }
  }
  // 实际填满的岗位按各类岗位容量比例分摊到 s.jobsFilled
  const jf = s.jobsFilled || 0;
  const totCap = cCap + oCap + iCap;
  const share = (cap) => (totCap > 0 ? jf * (cap / totCap) : 0);
  // v5.0：地标联动旅游 → 商业税加成；受教育劳动力比例 → 办公 / 工业税收上限提升
  const tourComMul = tourismComMul(s);
  const eduMul = eduTaxMul(s);
  const comTax = share(cCap) * ECO.taxJob * (tx.c / b) * landMul * fMul.comMul * fMul.oldMul * tourComMul * diffTax * t6c;
  const officeTax = share(oCap) * ECO.taxJob * 1.1 * (tx.c / b) * landMul * fMul.oldMul * eduMul * diffTax * t6o; // 办公按商业税率，产值更高
  const indTax = share(iCap) * ECO.taxJob * (tx.i / b) * landMul * (iCap > 0 ? iTaxCap / iCap : 1) * fMul.indMul * fMul.oldMul * diffTax * t6i;
  // 地标旅游收入（v1.8）：随人口增长放大，庆典期间再 +8%
  let tour = 0;
  for (const p of (s.plants || [])) {
    const def = PLANT_SPECS[p.spec];
    if (def && def.kind === 'landmark') tour += (def.tourism || 0) * (0.6 + Math.min(2.4, s.pop / 3000));
  }
  // v2.3：渡轮旅游收入（每条活跃航线） + 拥堵费
  updateFerryRoutes(s);
  const mapT2 = getMapTrait(getActiveMapId());
  tour += ((s.ferryRoutes && s.ferryRoutes.length) || 0) * 260 * (0.6 + Math.min(2.4, s.pop / 3000)) * (1 + (mapT2.ferrySub || 0));
  if (mapT2.tourBonus) tour *= mapT2.tourBonus;
  // v2.4：地铁月票收入（每条线） + v2.8 换乘加成（每处共用车站 +¥320 × 客流系数）
  updateMetroRoutes(s);
  const transfers = countMetroTransfers(s.metroRoutes);
  s.metroTransfers = transfers;
  const metroBase = ((s.metroRoutes && s.metroRoutes.length) || 0) * 620 * (0.6 + Math.min(2, s.pop / 2500));
  const metroInc = metroBase + transfers * 320 * (0.6 + Math.min(2, s.pop / 2500));
  // v2.8 公交经营化：沿线客流票款
  const busEco = computeBusEconomy(s);
  s.busStats = busEco.lines;
  s.busCrowded = busEco.crowded;
  // v6.0：公交地铁经营 2.0 —— 票价滑杆影响票款（票价弹性）与客流
  const v6m = v6Monthly(s);
  const fareMul = v6m.fareMul || 1;
  const busInc = busEco.totalInc * fareMul;
  const metroIncF = metroInc * fareMul;
  const busOps = busEco.opsCost || 0;
  exportVal *= (s._eventIncomeMul || 1);
  tour *= (s._eventIncomeMul || 1);
  // v6.0：旅游局 / 夜间经济法令提升旅游收入
  { const m6 = v6Mods(s); tour *= m6.tour * m6.tourIncome; }
  const pol = s.policies || {};
  const congFee = pol.congFee ? Math.round((s.congestionBase || 0) * 6000) : 0;
  // v2.9：夜景灯光政策 → 地标 / 渡轮 / 地铁夜间客流与旅游收入 +15%
  if (pol.nightLight) tour *= 1.15;
  // v3.1：已打通外部城市 → 边贸 / 过境消费收入（随人口与岗位增长，有上限）
  const extIncRaw = (s.external && s.external.connected)
    ? extMonthlyIncome(s, Math.min(6000, 450 + (s.pop || 0) * 0.35 + (s.jobsFilled || 0) * 0.3))
    : 0;
  // v5.0：ETC 开通 → 边贸 +8%；货运铁路打通 → 边贸再 +（railBonus × 50%）
  const extInc = Math.round(extIncRaw * etcIncomeMul(s) * (s.external && s.external.connected ? 1 + (s.railBonus || 0) * 0.5 : 1));
  // v5.0：货运铁路月收入 + v5 月结汇总
  const v5m = v5Monthly(s);
  const railInc = v5m.railInc || 0;
  const income = resTax + comTax + officeTax + indTax + tour + metroIncF + exportVal + congFee + busInc + extInc + railInc;
  let roadUp = 0;
  // v3.1：城际高速由「省里」养护，不计入玩家每月道路维护费
  const extRoad = new Set();
  if (s.external && s.external.stubs) for (const st of s.external.stubs) for (const c of st.cells) extRoad.add(c[0] + c[1] * N);
  for (let i = 0; i < s.roads.length; i++) {
    const t = s.roads[i];
    if (t && ROAD_INFO[t] && !extRoad.has(i)) roadUp += ROAD_INFO[t].upkeep;
  }
  let plantUp = 0, plantUpBase = 0;
  for (const p of (s.plants || [])) {
    const def = PLANT_SPECS[p.spec];
    if (!def) continue;
    plantUpBase += def.upkeep;
    // v2.8 预算拨款：医疗 / 教育 / 消防 / 治安 / 公园的维护费按 50%~150% 拨付
    const adj = s.budgetAdj && s.budgetAdj[def.kind] !== undefined ? clamp(Number(s.budgetAdj[def.kind]) || 100, 50, 150) : 100;
    plantUp += def.upkeep * adj / 100;
  }
  const budgetDelta = plantUp - plantUpBase;
  const buildUp = s.buildings.length * ECO.buildingUpkeep;
  // v2.3：政策月度成本 + 贷款月息（1.5%）；v2.9 新增限行 / 垃圾分类 / 夜景灯光
  const policyUp = (pol.busSub ? 1200 : 0) + (pol.ecoZone ? 800 : 0) + (pol.quakeProof ? 700 : 0) + (pol.oddEven ? 600 : 0) + (pol.wasteSort ? 500 : 0) + (pol.nightLight ? 450 : 0) + (pol.renew ? 700 : 0);
  const interest = Math.round(((s.loan && s.loan.amount) || 0) * 0.015);
  // v6.0：法令维护 + 市政债券月息 + 灾害保险保费
  const expense = roadUp + buildUp + plantUp + policyUp + interest + busOps + (v6m.expense || 0);
  s.income = Math.round(income);
  s.expense = Math.round(expense);
  s.money += income - expense;
  s.budget = {
    day: s.day,
    incRes: Math.round(resTax), incCom: Math.round(comTax), incInd: Math.round(indTax), incTour: Math.round(tour),
    incOffice: Math.round(officeTax), incExport: Math.round(exportVal), incMetro: Math.round(metroIncF), incBus: Math.round(busInc), incExt: extInc,
    incRail: railInc, tourBoost: +(v5m.tourBoost || 0).toFixed(3), eduTax: +(v5m.eduTax || 1).toFixed(3),
    railOpen: !!(s.rail && s.rail.open), railRoutes: (s.rail && s.rail.routes) ? s.rail.routes.length : 0,
    waterLvl: +(s.waterLvl || 0).toFixed(2), drought: +(s.drought || 0).toFixed(2), sewOver: +(s.sewOver || 0).toFixed(2),
    rawRatio: (s.raw && s.raw.ratio) || 1, eduRatio: +(s.eduRatio || 0).toFixed(2),
    tourism: (s.tourism && s.tourism.visitors) || 0, modeShare: s.commute ? s.commute : null,
    metroTransfers: transfers, busRiders: busEco.totalRiders, budgetDelta: Math.round(budgetDelta),
    landmarks: st.landmarkCount || 0,
    incFee: congFee, expPolicy: policyUp, expLoan: interest, expBus: Math.round(busOps), loan: (s.loan && s.loan.amount) || 0,
    expRoad: Math.round(roadUp), expPlant: Math.round(plantUp), expBuild: Math.round(buildUp),
    income: s.income, expense: s.expense, net: s.income - s.expense, pop: Math.round(s.pop),
    landMul: +landMul.toFixed(3),
    land: (s.env && s.env.land) || 50, poll: (s.env && s.env.poll) || 0, noise: (s.env && s.env.noise) || 0,
    // v4.0：货运 / 老化 / 就业 / 通勤统计，供月报与城市档案展示
    cargoShort: fSum.shortN, cargoOver: fSum.overN, cargoStock: +fSum.stockAvg.toFixed(2), oldN: fSum.oldN,
    unemployment: +(s.unemployment || 0).toFixed(3), vacancies: Math.round(s.vacancies || 0),
    commuteMin: Math.round(s.commuteAvgMin || 0),
    // v6.0：法令维护 / 债券利息 / 保险保费 / 票价与客流乘数 / 信用评级
    expOrd: Math.round(v6m.ordUp || 0), expBond: Math.round(v6m.bondInt || 0), expIns: Math.round(v6m.prem || 0),
    fare: +(s.v6 && s.v6.fare) || 1, fareMul: +fareMul.toFixed(3), rideMul: +(v6m.rideMul || 1).toFixed(3),
    credit: (s.v6 && s.v6.credit) || 650, taxMulR: +t6r.toFixed(3), taxMulC: +t6c.toFixed(3), taxMulI: +t6i.toFixed(3),
  };
  // v6.0：月末城市评级报告卡（S/A/B/C/D + 上月对比）
  {
    const r6 = v6MonthlyReport(s, st, s.budget);
    s.budget.grade = r6.grade; s.budget.v6score = r6.score; s.grade = r6.grade;
  }
  if (!s.ledger) s.ledger = [];
  // v2.7：历史趋势同时记录资金 / 满意度 / 交通拥堵（月报折线图用）
  s.ledger.push({
    day: s.day, income: s.income, expense: s.expense, net: s.income - s.expense, pop: Math.round(s.pop),
    money: Math.round(s.money), happy: s.happiness, cong: +Math.min(1, (s.congestionBase || 0) * rushFactor(s)).toFixed(3),
  });
  // v2.9：城市档案需要 60 个月（5 年）曲线
  if (s.ledger.length > 60) s.ledger.shift();
}

export function getDate(s) {
  const year = 2026 + Math.floor(s.day / 360);
  const month = Math.floor((s.day % 360) / 30) + 1;
  const d = (s.day % 30) + 1;
  return { year, month, day: d };
}

export { ZONE_INFO, hasRoad, computeCap };