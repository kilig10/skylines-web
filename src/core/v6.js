// v6.0 城市深化模块：街区政策 / 政策树法令 / 交通管理 / 公交地铁经营 2.0 / 财政深化 / 出口订单 /
// 灾害链与保险 / 市长顾问 / 城市评级 / 预算告警。所有状态挂在 s.v6 上，随存档保存。
import { N, ECO, clamp, inBounds, idx, tileOfCell, TILES, TILE, ROAD_INFO, isOneWayType, isPathType, ZONE_R, ZONE_C, ZONE_I, ZONE_O, IND_SPECS } from './config.js';

// ---------- 街区政策（CS2 风格街区规划：每个 10×10 大地块可单独设政策并命名） ----------
export const DISTRICT_POLICIES = [
  { id: 'noHeavy', icon: '🚫', name: '禁重工业', desc: '禁止污染重的综合/矿业/石油工厂入驻，本地块污染大幅下降' },
  { id: 'lowRise', icon: '🏘️', name: '限高', desc: '只允许低/中密度，建筑最高 2 级（保持天际线）' },
  { id: 'green', icon: '🌿', name: '绿化要求', desc: '本地块地价 +8、居民满意度最高 +2（维护费 ¥180/月）' },
  { id: 'biz', icon: '🏪', name: '鼓励商业', desc: '本地块商业/办公需求 +6，商业税收 +4%' },
];

// ---------- 政策树 / 法令 ----------
export const ORDINANCES = [
  { id: 'greenCity', icon: '🌳', name: '绿色城市', cost: 12000, upkeep: 700, exclude: 'taxHaven', desc: '公园覆盖效果 +18%、全市污染 −10%，满意度 +1', need: (s) => (s.pop || 0) >= 300 },
  { id: 'transitFirst', icon: '🚌', name: '公交优先', cost: 15000, upkeep: 650, exclude: '', desc: '公交专用道分流更强（额外 −10% 车流）、公交票款 +20%、客流 +12%', need: (s) => !!((s.policies && s.policies.busSub) || (s.busRoutes && s.busRoutes.length)) },
  { id: 'nightEconomy', icon: '🌃', name: '夜间经济', cost: 10000, upkeep: 500, exclude: 'welfareState', desc: '商业税 +5%、游客 +14%、夜景收入提升', need: (s) => !!(s.policies && s.policies.nightLight) || (s.pop || 0) >= 350 },
  { id: 'workSafety', icon: '🦺', name: '安全生产', cost: 9000, upkeep: 550, exclude: '', desc: '交通事故概率 −40%、火灾蔓延 −20%', need: (s) => (s.pop || 0) >= 200 },
  { id: 'eduPower', icon: '🎓', name: '教育强国', cost: 14000, upkeep: 800, exclude: 'taxHaven', desc: '教育覆盖带来的办公需求 +20%、教育满意度 +2', need: (s) => (s.pop || 0) >= 400 },
  { id: 'smartGrid', icon: '⚡', name: '智能电网', cost: 16000, upkeep: 650, exclude: '', desc: '发电容量 +10%、用电更稳（缺电概率下降）', need: (s) => (s.pop || 0) >= 500 },
  { id: 'tourismBureau', icon: '🧳', name: '旅游局', cost: 12000, upkeep: 500, exclude: 'taxHaven', desc: '游客数量 +20%、旅游收入 +12%', need: (s) => (s.pop || 0) >= 500 || (s.landmarkCount || 0) > 0 },
  { id: 'floodDefense', icon: '🛡️', name: '防洪工程', cost: 18000, upkeep: 600, exclude: 'taxHaven', desc: '暴雨内涝损毁概率 −55%、洪灾后重建补贴翻倍', need: (s) => (s.pop || 0) >= 400 },
  { id: 'taxHaven', icon: '💰', name: '税收洼地', cost: 10000, upkeep: 0, exclude: 'welfareState', group: 'tax', desc: '等效所有税率 −2 点（税收 −10%）、三产需求 +5；与绿色/公交/旅游/防洪/教育互斥', need: (s) => (s.pop || 0) >= 350 },
  { id: 'welfareState', icon: '🤝', name: '高福利城市', cost: 14000, upkeep: 1300, exclude: 'taxHaven', group: 'tax', desc: '满意度 +5、住宅需求 +6；与税收洼地/夜间经济互斥', need: (s) => (s.pop || 0) >= 500 },
];
export const ORDINANCE_BY_ID = Object.fromEntries(ORDINANCES.map((o) => [o.id, o]));

export function ensureV6(s) {
  if (s.v6 && typeof s.v6 === 'object') {
    const v = s.v6;
    if (!v.districts) v.districts = {};
    if (!v.ordinances) v.ordinances = {};
    if (!v.signal) v.signal = 'balanced';
    if (!Array.isArray(v.flipped)) v.flipped = [];
    if (typeof v.fare !== 'number') v.fare = 1;
    if (!Array.isArray(v.bonds)) v.bonds = [];
    if (typeof v.credit !== 'number') v.credit = 650;
    if (typeof v.insurance !== 'boolean') v.insurance = false;
    if (!Array.isArray(v.orders)) v.orders = [];
    if (typeof v.ordersDay !== 'number') v.ordersDay = -999;
    if (typeof v.orderSeq !== 'number') v.orderSeq = 1;
    if (!('aftershock' in v)) v.aftershock = null;
    if (!Array.isArray(v.advisor)) v.advisor = [];
    if (typeof v.advisorDay !== 'number') v.advisorDay = -999;
    if (!Array.isArray(v.history)) v.history = [];
    if (!v.rating) v.rating = { grade: '-', score: 0, day: 0 };
    if (!v.stats) v.stats = {};
    return v;
  }
  s.v6 = {
    districts: {}, ordinances: {}, signal: 'balanced', flipped: [], fare: 1, bonds: [], credit: 650,
    insurance: false, orders: [], ordersDay: -999, orderSeq: 1, aftershock: null,
    advisor: [], advisorDay: -999, history: [], rating: { grade: '-', score: 0, day: 0 },
    stats: { transitCover: 1, blindCells: 0, busLines: [], roadMix: {}, fareRev: 0, prem: 0, payout: 0, bondInt: 0, ordUp: 0, exportDone: 0, exportReward: 0, insuranceLoss: 0, bizCount: 0, greenCount: 0 },
  };
  s._v6FlipSet = null;
  return s.v6;
}

// ---------- 街区：坐标 → 区块号与政策 ----------
export function districtOf(s, x, z) {
  const v = ensureV6(s);
  const tid = tileOfCell(x, z);
  let d = v.districts[tid];
  if (!d) { d = { name: '', pol: {} }; v.districts[tid] = d; }
  if (!d.pol) d.pol = {};
  return { tid, d, pol: d.pol };
}
export function districtPolAt(s, x, z, key) {
  if (!s.v6 || !s.v6.districts) return false;
  const tid = tileOfCell(x, z);
  const d = s.v6.districts[tid];
  return !!(d && d.pol && d.pol[key]);
}
export function setDistrictPol(s, tid, key, val) {
  const v = ensureV6(s);
  let d = v.districts[tid];
  if (!d) { d = { name: '', pol: {} }; v.districts[tid] = d; }
  if (!d.pol) d.pol = {};
  if (val) d.pol[key] = true; else delete d.pol[key];
  refreshDistrictCounts(s);
  return d;
}
export function setDistrictName(s, tid, name) {
  const v = ensureV6(s);
  let d = v.districts[tid];
  if (!d) { d = { name: '', pol: {} }; v.districts[tid] = d; }
  d.name = String(name || '').slice(0, 12);
  return d;
}
export function refreshDistrictCounts(s) {
  const v = ensureV6(s);
  let biz = 0, green = 0, named = 0, used = 0;
  for (const k in v.districts) {
    const d = v.districts[k];
    const p = d.pol || {};
    if (p.biz) biz++;
    if (p.green) green++;
    if (d.name) named++;
    if (d.name || p.noHeavy || p.lowRise || p.green || p.biz) used++;
  }
  v.stats.bizCount = biz; v.stats.greenCount = green; v.stats.namedCount = named; v.stats.usedCount = used;
  // 街区维护费：绿化要求 ¥180/月/块
  v.stats.districtUp = green * 180;
}

// 生长限制：sim.js 的 growBuildings / levelUpBuildings 会调用
// type: 建筑类型；dens: 密度 0/1/2；level: 将要达到的等级；spec: 工业细分
export function v6CanGrow(s, x, z, type, dens, level, spec) {
  if (!s.v6 || !s.v6.districts) return true;
  const tid = tileOfCell(x, z);
  const d = s.v6.districts[tid];
  if (!d || !d.pol) return true;
  const p = d.pol;
  if (p.lowRise) {
    if ((dens | 0) >= 2) return false;
    if ((level | 0) >= 3) return false;
  }
  if (p.noHeavy && type === ZONE_I) {
    const sp = spec === undefined ? 0 : (spec | 0);
    // 综合(0) / 矿业(3) / 石油(4) 属于重污染工业
    if (sp === 0 || sp === 3 || sp === 4) return false;
  }
  return true;
}

// ---------- 法令效果汇总 ----------
export function v6Mods(s) {
  const v = s.v6;
  const o = (v && v.ordinances) || {};
  const m = {
    poll: 1, parkCov: 1, busInc: 1, busFlow: 1, tour: 1, tourIncome: 1, acc: 1, fire: 1,
    edu: 1, power: 1, flood: 1, hap: 0, taxAll: 1, demandR: 0, demandC: 0, demandI: 0, demandO: 0, nightCom: 1,
  };
  if (o.greenCity) { m.poll *= 0.9; m.parkCov *= 1.18; m.hap += 1; }
  if (o.transitFirst) { m.busInc *= 1.2; m.busFlow = 0.82; }
  if (o.nightEconomy) { m.nightCom = 1.05; m.tour *= 1.14; }
  if (o.workSafety) { m.acc *= 0.6; m.fire *= 0.8; }
  if (o.eduPower) { m.edu *= 1.2; m.hap += 2; }
  if (o.smartGrid) { m.power *= 1.1; }
  if (o.tourismBureau) { m.tour *= 1.2; m.tourIncome *= 1.12; }
  if (o.floodDefense) { m.flood *= 0.45; m.hap += 1; }
  if (o.taxHaven) { m.taxAll *= 0.9; m.demandC += 5; m.demandO += 5; m.demandI += 5; }
  if (o.welfareState) { m.hap += 5; m.demandR += 6; }
  // 街区政策全局效果
  if (v && v.stats) {
    m.demandC += Math.min(10, (v.stats.bizCount || 0) * 2);
    m.demandO += Math.min(8, (v.stats.bizCount || 0) * 1.5);
    m.hap += Math.min(2, (v.stats.greenCount || 0) * 0.5);
  }
  return m;
}
export function ordinanceUpkeep(s) {
  const v = s.v6; if (!v) return 0;
  let sum = 0;
  for (const o of ORDINANCES) if (v.ordinances[o.id]) sum += o.upkeep;
  return sum + (v.stats?.districtUp || 0);
}

export function toggleOrdinance(s, id) {
  const v = ensureV6(s);
  const o = ORDINANCE_BY_ID[id];
  if (!o) return { ok: false, msg: '未知法令' };
  if (v.ordinances[id]) {
    delete v.ordinances[id];
    return { ok: true, msg: `已废除法令「${o.name}」` };
  }
  if (o.need && !o.need(s)) return { ok: false, msg: `尚未达到解锁条件：${o.name}（需 ${ordinanceNeedText(o)}）` };
  if (o.exclude && v.ordinances[o.exclude]) {
    const ex = ORDINANCE_BY_ID[o.exclude];
    return { ok: false, msg: `与法令「${ex ? ex.name : o.exclude}」互斥，请先废除它` };
  }
  // 反向互斥：别的已开法令把我列为 exclude
  for (const k in v.ordinances) {
    const other = ORDINANCE_BY_ID[k];
    if (other && other.exclude === id) return { ok: false, msg: `与法令「${other.name}」互斥，请先废除它` };
  }
  if ((s.money || 0) < o.cost) return { ok: false, msg: `资金不足：颁布「${o.name}」需要 ¥${o.cost.toLocaleString('zh-CN')}` };
  s.money -= o.cost;
  v.ordinances[id] = true;
  return { ok: true, msg: `颁布法令「${o.name}」：${o.desc}` };
}
export function ordinanceNeedText(o) {
  switch (o.id) {
    case 'greenCity': return '人口 ≥ 300';
    case 'transitFirst': return '开通公交线或开启公交补贴';
    case 'nightEconomy': return '夜景灯光政策或人口 ≥ 350';
    case 'workSafety': return '人口 ≥ 200';
    case 'eduPower': return '人口 ≥ 400';
    case 'smartGrid': return '人口 ≥ 500';
    case 'tourismBureau': return '人口 ≥ 500 或建成地标';
    case 'floodDefense': return '人口 ≥ 400';
    case 'taxHaven': return '人口 ≥ 350';
    case 'welfareState': return '人口 ≥ 500';
    default: return '';
  }
}

// ---------- 财政：拉弗曲线 / 市政债券 / 信用评级 ----------
// 拉弗曲线：基准税 ±4 点内线性（1:1）；高于基准 +4 后有效税收开始递减；低于基准 −4 后收入明显下降
export function lafferMul(rate) {
  const b = ECO.baseTax;
  const x = rate - b;
  if (x > 4) return Math.max(0.55, 1 + 4 * 0.03 - (x - 4) * 0.035); // 高税区边际税基流失
  if (x < -4) return Math.max(0.5, 1 + (x + 4) * 0.02 - 4 * 0.02);   // 低税区直接少收
  return 1;
}
export function v6TaxBreakdown(s) {
  const v = s.v6; const tx = s.taxes, b = ECO.baseTax;
  const r = { r: lafferMul(tx.r), c: lafferMul(tx.c) * ((v && v.ordinances && v.ordinances.nightEconomy) ? 1.05 : 1), i: lafferMul(tx.i), o: lafferMul(tx.c) * ((v && v.ordinances && v.ordinances.nightEconomy) ? 1.05 : 1) };
  const all = (v && v.ordinances && v.ordinances.taxHaven) ? 0.9 : 1;
  const biz = 1 + Math.min(0.04, ((v && v.stats && v.stats.bizCount) || 0) * 0.01);
  r.r *= all; r.c *= all * biz; r.i *= all; r.o *= all * biz;
  return { r: r.r, c: r.c, i: r.i, o: r.o, effR: Math.round(tx.r * r.r * 10) / 10, effC: Math.round(tx.c * r.c * 10) / 10, effI: Math.round(tx.i * r.i * 10) / 10 };
}
export function v6TaxMul(s, kind) {
  const v = s.v6; if (!v) return 1;
  const tx = s.taxes;
  const rate = kind === 'r' ? tx.r : kind === 'i' ? tx.i : tx.c;
  let m = lafferMul(rate);
  const o = v.ordinances || {};
  if (kind === 'c' || kind === 'o') {
    if (o.nightEconomy) m *= 1.05;
    m *= 1 + Math.min(0.04, (v.stats?.bizCount || 0) * 0.01);
  }
  if (o.taxHaven) m *= 0.9;
  return m;
}
export function v6LafferCurve(s, kind) {
  // 返回 6%~20% 税率下的“有效税收指数”（基准税 9% 时 = 100），用于面板画图
  const base = ECO.baseTax;
  const pts = [];
  for (let r = 6; r <= 20; r++) {
    const taxBase = r / base; // 名义税率倍数
    pts.push({ rate: r, idx: Math.round(taxBase * lafferMul(r) * 100) });
  }
  return pts;
}

export function bondDebt(s) {
  const v = s.v6; if (!v) return 0;
  let d = 0;
  for (const b of v.bonds) if (b.left > 0) d += b.amount;
  return d;
}
export function bondLimit(s) {
  const c = (s.v6 && s.v6.credit) || 650;
  return c >= 800 ? 240000 : c >= 740 ? 180000 : c >= 660 ? 130000 : c >= 580 ? 85000 : c >= 500 ? 50000 : 25000;
}
export function creditLabel(c) { return c >= 800 ? 'AAA' : c >= 740 ? 'AA' : c >= 660 ? 'A' : c >= 580 ? 'BBB' : c >= 500 ? 'BB' : 'B'; }
export function creditScore(s) {
  const v = ensureV6(s);
  const cr = v.credit || 650;
  let c = 615;
  c += clamp((s.money || 0) / 2200, -170, 130);
  c += ((s.happiness || 50) - 50) * 1.6;
  const debt = bondDebt(s);
  c -= clamp(debt / Math.max(1, bondLimit(s)) * 90, 0, 90);
  const net = s.budget ? (s.budget.income - s.budget.expense) : 0;
  c += clamp(net / 2500, -55, 40);
  c += clamp((s.pop || 0) / 400, 0, 30);
  if (s.loan && s.loan.amount > 0) c -= clamp(s.loan.amount / 5000, 0, 35);
  // 信用缓慢回归（避免单日剧烈跳动）
  const next = clamp(cr * 0.7 + clamp(c, 300, 850) * 0.3, 300, 850);
  return Math.round(next);
}
export function buyBond(s, amount = 50000) {
  const v = ensureV6(s);
  const debt = bondDebt(s);
  const lim = bondLimit(s);
  if (debt + amount > lim) return { ok: false, msg: `债券额度不足：已借 ¥${debt.toLocaleString('zh-CN')} / 额度 ¥${lim.toLocaleString('zh-CN')}（信用 ${creditLabel(v.credit)}）` };
  const rate = Math.round((0.004 + clamp((720 - v.credit) / 100, -0.2, 0.8) * 0.013) * 10000) / 10000; // 月利率
  v.bonds.push({ amount, rate, term: 60, left: 60, day: s.day });
  s.money += amount;
  return { ok: true, msg: `发行市政债券 ¥${amount.toLocaleString('zh-CN')}，月息 ${(rate * 100).toFixed(2)}%，${60} 个月付息` };
}
export function repayBond(s) {
  const v = ensureV6(s);
  const b = v.bonds.find((x) => x.left > 0);
  if (!b) return { ok: false, msg: '当前没有存续债券' };
  const pay = Math.round(b.amount * 1.02);
  if ((s.money || 0) < pay) return { ok: false, msg: `资金不足：提前兑付需要 ¥${pay.toLocaleString('zh-CN')}` };
  s.money -= pay;
  const idxb = v.bonds.indexOf(b);
  v.bonds.splice(idxb, 1);
  return { ok: true, msg: `提前兑付一笔 ¥${b.amount.toLocaleString('zh-CN')} 债券（含 2% 手续费）` };
}

// ---------- 灾害保险 ----------
export function insurancePremium(s) {
  const nb = (s.buildings && s.buildings.length) || 0;
  return Math.round(260 + nb * 1.4 + (s.pop || 0) * 0.32);
}
export function setInsurance(s, on) {
  const v = ensureV6(s);
  v.insurance = !!on;
  if (on) v._lastEvLoss = s._evLoss || 0;
  return { ok: true, msg: on ? `已投保灾害保险：每月保费 ¥${insurancePremium(s).toLocaleString('zh-CN')}，受灾赔付损失 70%（单次上限 ¥40,000）` : '已退保灾害保险' };
}
export function scheduleAftershock(s, mag = 1) {
  const v = ensureV6(s);
  v.aftershock = { day: (s.day || 0) + 2 + Math.floor(Math.random() * 3), mag };
}

// ---------- 出口订单板 ----------
export const ORDER_TYPES = [
  { id: 'agri', icon: '🌾', name: '农产品出口', spec: 1, qty: 26, reward: 9500, days: 12 },
  { id: 'wood', icon: '🪵', name: '木材出口', spec: 2, qty: 24, reward: 9000, days: 12 },
  { id: 'ore', icon: '⛏️', name: '矿石出口', spec: 3, qty: 22, reward: 12000, days: 12 },
  { id: 'oil', icon: '🛢️', name: '石化产品出口', spec: 4, qty: 22, reward: 14500, days: 12 },
  { id: 'manu', icon: '📦', name: '制造业出口', spec: 0, qty: 30, reward: 11000, days: 12 },
];
export function factoryCountBySpec(s, spec) {
  let n = 0;
  for (const b of s.buildings || []) if (b.type === ZONE_I && b.powered && (b.spec || 0) === (spec | 0)) n++;
  return n;
}
export function issueExportOrders(s) {
  const v = ensureV6(s);
  v.ordersDay = s.day;
  // 清掉过期/已完成的旧单
  v.orders = v.orders.filter((o) => !o.done && o.left > 0);
  if (v.orders.length >= 3) return;
  const avail = ORDER_TYPES.filter((t) => factoryCountBySpec(s, t.spec) > 0 || t.id === 'manu');
  const pool = avail.length ? avail.slice() : [ORDER_TYPES[4]];
  const want = Math.min(2, 3 - v.orders.length);
  for (let k = 0; k < want && pool.length; k++) {
    const t = pool.splice(Math.floor(Math.random() * pool.length), 1)[0];
    const same = v.orders.filter((o) => o.type === t.id).length;
    if (same >= 1) continue;
    const qty = Math.round((t.qty || 24) * (0.85 + Math.random() * 0.4));
    const priceF = 0.9 + Math.random() * 0.3;
    v.orders.push({ id: v.orderSeq++, type: t.id, icon: t.icon, name: t.name, spec: t.spec, qty, progress: 0, reward: Math.round((t.reward || 10000) * priceF / 100) * 100, priceF: +priceF.toFixed(2), days: (t.days || 12), left: (t.days || 12), done: false });
  }
  v.stats = v.stats || {};
}
export function updateExportOrders(s, st) {
  const v = ensureV6(s);
  for (const o of v.orders) {
    if (o.done) continue;
    const nf = factoryCountBySpec(s, o.spec);
    // 每天按在产工厂数推进，受原料链影响（缺原料效率打折）
    const rawF = Math.min(1, 0.55 + 0.45 * (s.v6 && v.stats && (v.stats.rawF ?? 1)));
    o.progress = Math.min(o.qty, o.progress + nf * 0.55 * rawF);
    o.left -= 1;
    if (o.progress >= o.qty) {
      o.done = true; o.doneDay = s.day;
      s.money += o.reward;
      v.stats.exportDone = (v.stats.exportDone || 0) + 1;
      v.stats.exportReward = (v.stats.exportReward || 0) + o.reward;
      s.lastEvent = { day: s.day, text: `📦 出口订单完成：${o.name} ×${o.qty}，获得奖金 ¥${o.reward.toLocaleString('zh-CN')}（城外价格系数 ${o.priceF}）` };
    } else if (o.left <= 0) {
      o.done = true; o.failed = true; o.doneDay = s.day;
      s.lastEvent = { day: s.day, text: `📦 出口订单违约：${o.name} 未按期交付（${Math.round(o.progress)}/${o.qty}），信誉受损` };
      v.credit = Math.max(300, (v.credit || 650) - 12);
    }
  }
  // 完成后保留 2 天展示，然后移除
  v.orders = v.orders.filter((o) => !(o.done && s.day - (o.doneDay || s.day) > 2));
}

// ---------- 交通管理 ----------
export const SIGNAL_MODES = [
  { id: 'balanced', icon: '⚖️', name: '均衡相位', desc: '各方向绿灯时长均分——通用、稳定' },
  { id: 'mainPriority', icon: '🛣️', name: '主干道优先', desc: '四车道及以上主干道绿灯延长（干道车流 −7%，支路 +1.5%）' },
  { id: 'greenWave', icon: '🌊', name: '绿波协调', desc: '相邻路口信号联动，全路网车流 −5%（单行道效果更好）' },
];
export function cycleSignal(s) {
  const v = ensureV6(s);
  const i = SIGNAL_MODES.findIndex((m) => m.id === v.signal);
  v.signal = SIGNAL_MODES[(i + 1) % SIGNAL_MODES.length].id;
  s._roadList = null; // 触发交通重算
  return SIGNAL_MODES.find((m) => m.id === v.signal);
}
export function setSignal(s, id) {
  const v = ensureV6(s);
  if (SIGNAL_MODES.some((m) => m.id === id)) { v.signal = id; s._roadList = null; return true; }
  return false;
}
export function ensureFlipSet(s) {
  const v = ensureV6(s);
  if (!s._v6FlipSet) s._v6FlipSet = new Set(v.flipped || []);
  return s._v6FlipSet;
}
export function flipOneWayAt(s, x, z) {
  if (!inBounds(x, z)) return false;
  const i = idx(x, z);
  if (!isOneWayType(s.roads[i])) return false;
  const set = ensureFlipSet(s);
  const v = ensureV6(s);
  if (set.has(i)) set.delete(i); else set.add(i);
  v.flipped = Array.from(set);
  s._roadList = null;
  refreshRoadMix(s);
  return true;
}
export function flipOneWaysNear(s, cx, cz, radius = 30) {
  let n = 0;
  for (let z = Math.max(0, cz - radius); z <= Math.min(N - 1, cz + radius); z++) {
    for (let x = Math.max(0, cx - radius); x <= Math.min(N - 1, cx + radius); x++) {
      const i = idx(x, z);
      if (!isOneWayType(s.roads[i])) continue;
      if (Math.hypot(x - cx, z - cz) > radius) continue;
      const set = ensureFlipSet(s);
      const v = ensureV6(s);
      if (set.has(i)) set.delete(i); else set.add(i);
      v.flipped = Array.from(set);
      n++;
    }
  }
  if (n) s._roadList = null;
  refreshRoadMix(s);
  return n;
}
export function refreshRoadMix(s) {
  const v = ensureV6(s);
  const mix = { total: 0, street: 0, oneway: 0, elev: 0, tunnel: 0, bus: 0, round: 0, highway: 0, path: 0 };
  const R = s.roads;
  if (R && R.length === N * N) {
    for (let i = 0; i < R.length; i++) {
      const t = R[i]; if (!t) continue;
      const info = ROAD_INFO[t]; if (!info) continue;
      mix.total++;
      const k = info.kind;
      if (k in mix) mix[k]++;
    }
  }
  mix.roundShare = mix.total ? +(mix.round / mix.total * 100).toFixed(1) : 0;
  mix.elevShare = mix.total ? +((mix.elev + mix.tunnel) / mix.total * 100).toFixed(1) : 0;
  v.stats.roadMix = mix;
  return mix;
}

// ---------- 公交 / 地铁经营 2.0：票价 / 排行 / 盲区 / 拥挤热力 ----------
export const FARE_MIN = 0.5, FARE_MAX = 2.0;
export function setFare(s, fare) {
  const v = ensureV6(s);
  v.fare = clamp(Math.round((+fare || 1) * 20) / 20, FARE_MIN, FARE_MAX);
  return v.fare;
}
export function v6FareMul(s) {
  const v = s.v6; if (!v) return 1;
  const f = v.fare ?? 1;
  // 价格弹性：涨价线性增收到 1.5 倍后客流流失盖过涨价；降价薄利多销
  let m = 1 + 0.55 * (f - 1) - 0.3 * Math.max(0, f - 1) * Math.max(0, f - 1) - 0.08 * Math.max(0, 1 - f);
  if (v.ordinances && v.ordinances.transitFirst) m *= 1.2;
  return Math.max(0.3, m);
}
export function v6RidershipMul(s) {
  const v = s.v6; if (!v) return 1;
  const f = v.fare ?? 1;
  let m = clamp(1.22 - 0.3 * f, 0.42, 1.15);
  if (v.ordinances && v.ordinances.transitFirst) m *= 1.12;
  return m;
}
export function computeTransitStats(s) {
  const v = ensureV6(s);
  const stats = v.stats;
  // 1) 线路排行：复用 s.busStats（computeBusEconomy 产出）+ 地铁线路
  const lines = [];
  const bs = s.busStats || [];
  const routes = s.busRoutes || [];
  const fareMul = v6FareMul(s);
  for (let i = 0; i < bs.length; i++) {
    const l = bs[i] || {};
    const riders = Math.round((l.riders || 0) * v6RidershipMul(s));
    const inc = Math.round((l.inc || 0) * fareMul);
    const crowd = l.crowd || 0;
    lines.push({ kind: 'bus', idx: i, name: `公交 ${i + 1} 号线`, riders, inc, crowd, cost: 260 + (routes[i]?.stops?.length || 0) * 18, profit: inc - (260 + (routes[i]?.stops?.length || 0) * 18), stops: routes[i]?.stops || [] });
  }
  const mr = s.metroRoutes || [];
  for (let i = 0; i < mr.length; i++) {
    const r = mr[i];
    const len = Math.hypot((r.b?.x || 0) - (r.a?.x || 0), (r.b?.z || 0) - (r.a?.z || 0));
    const riders = Math.round((500 + len * 9) * v6RidershipMul(s));
    const inc = Math.round(riders * 1.1 * fareMul);
    const cost = Math.round(900 + len * 5);
    lines.push({ kind: 'metro', idx: i, name: `地铁 ${i + 1} 号线`, riders, inc, crowd: Math.min(1.1, riders / (600 + len * 15)), cost, profit: inc - cost, a: r.a, b: r.b });
  }
  for (const l of lines) l.profit = Math.round(l.profit);
  lines.sort((a, b) => b.riders - a.riders);
  stats.busLines = lines;

  // 2) 覆盖盲区：所有通电通水的住宅建筑中，不在任何站点 8 格内、也不在地铁线 ±5 格内、也不在渡轮码头 10 格内的比例
  const stops = [];
  for (const r of routes) for (const p of (r.stops || [])) stops.push(p);
  const metros = [];
  for (const r of mr) if (r && r.a && r.b) metros.push({ x0: Math.min(r.a.x, r.b.x) - 5, x1: Math.max(r.a.x, r.b.x) + 5, z0: Math.min(r.a.z, r.b.z) - 5, z1: Math.max(r.a.z, r.b.z) + 5, ax: r.a.x, az: r.a.z, dx: r.b.x - r.a.x, dz: r.b.z - r.a.z, l2: ((r.b.x - r.a.x) ** 2 + (r.b.z - r.a.z) ** 2) || 1 });
  const ferry = [];
  for (const p of (s.plants || [])) if (p.kind === 'ferry') ferry.push(p);
  let total = 0, covered = 0, blind = 0;
  for (const b of s.buildings || []) {
    if (b.type !== ZONE_R || !b.powered || !b.watered) continue;
    total++;
    let ok = false;
    for (let k = 0; k < stops.length; k++) { if (Math.abs(stops[k][0] - b.x) + Math.abs(stops[k][1] - b.z) <= 8) { ok = true; break; } }
    if (!ok) for (let k = 0; k < metros.length; k++) {
      const m = metros[k];
      if (b.x < m.x0 || b.x > m.x1 || b.z < m.z0 || b.z > m.z1) continue;
      const t = clamp(((b.x - m.ax) * m.dx + (b.z - m.az) * m.dz) / m.l2, 0, 1);
      if (Math.hypot(b.x - (m.ax + m.dx * t), b.z - (m.az + m.dz * t)) <= 5) { ok = true; break; }
    }
    if (!ok) for (let k = 0; k < ferry.length; k++) { if (Math.hypot(ferry[k].x - b.x, ferry[k].z - b.z) <= 10) { ok = true; break; } }
    if (ok) covered++; else blind++;
  }
  stats.transitCover = total ? covered / total : 1;
  stats.blindCells = blind;

  // 3) 拥挤热力（每条线的满载率，面板用色条渲染）
  stats.crowdMax = lines.reduce((a, l) => Math.max(a, l.crowd || 0), 0);
  return stats;
}

// ---------- 市长顾问（每 7 天给最值得做的 3 条建议） ----------
export function v6ComputeAdvisor(s) {
  const tips = [];
  const R = s.roads, tr = s.traffic;
  // 1) 最堵路口
  if (tr && R && (s.congestionBase || 0) > 0.28) {
    let bi = -1, bl = 0;
    for (let z = 0; z < N; z += 1) {
      const row = z * N;
      for (let x = 0; x < N; x++) {
        const i = row + x; const t = R[i]; if (!t) continue;
        const ld = tr[i]; if (ld > bl) { bl = ld; bi = i; }
      }
    }
    if (bi >= 0 && bl > 0.8) tips.push({ w: 100 + bl, icon: '🚦', text: `最拥堵路口在 (${bi % N}, ${(bi / N) | 0})，饱和度 ${bl.toFixed(2)} —— 拓宽为四车道 / 加公交线 / 切换「主干道优先」信号`, x: bi % N, z: (bi / N) | 0 });
  }
  // 2) 商店缺货
  let lowStock = null, lowN = 0;
  for (const b of s.buildings || []) {
    if (b.type !== ZONE_C || !b.powered) continue;
    if ((b.stock ?? 1) < 0.3) { lowN++; if (!lowStock) lowStock = b; }
  }
  if (lowN) tips.push({ w: 92, icon: '📦', text: `有 ${lowN} 家商店库存告急 —— 缺货会让商业收入下降，尽快多建工厂或修货运铁路`, x: lowStock.x, z: lowStock.z });
  // 3) 缺电 / 缺水
  let noPow = null, noPowN = 0, noWat = null, noWatN = 0;
  for (const b of s.buildings || []) {
    if (!b.powered) { noPowN++; if (!noPow) noPow = b; }
    if (!b.watered) { noWatN++; if (!noWat) noWat = b; }
  }
  if (noPowN >= 3) tips.push({ w: 98, icon: '⚡', text: `${noPowN} 栋建筑没有通电 —— 在附近新建发电厂（或颁布智能电网法令）`, x: noPow.x, z: noPow.z });
  if (noWatN >= 3) tips.push({ w: 96, icon: '💧', text: `${noWatN} 栋建筑没有通水 —— 新建水厂并用管道/道路覆盖`, x: noWat.x, z: noWat.z });
  // 4) 失业
  if ((s.unemployment || 0) > 0.07 && (s.pop || 0) > 60) tips.push({ w: 90, icon: '🧑‍💼', text: `失业率 ${(s.unemployment * 100).toFixed(1)}% —— 多划商业 / 工业 / 办公区创造岗位`, x: null, z: null });
  // 5) 公交盲区
  if (s.v6 && s.v6.stats && (s.pop || 0) > 120 && (s.v6.stats.transitCover ?? 1) < 0.55) {
    tips.push({ w: 80, icon: '🚌', text: `公交只覆盖了 ${Math.round((s.v6.stats.transitCover || 0) * 100)}% 的居民（${s.v6.stats.blindCells} 处盲区）—— 延长公交线路、调低票价或修地铁`, x: null, z: null });
  }
  // 6) 幸福度低
  if ((s.happiness || 0) < 48 && (s.pop || 0) > 80) tips.push({ w: 86, icon: '😟', text: `市民满意度只有 ${s.happiness} —— 检查税率、拥堵、污染或开启「高福利城市」法令`, x: null, z: null });
  // 7) 污染
  if (s.env && (s.env.poll || 0) > 38) tips.push({ w: 78, icon: '🌫️', text: `城市污染指数 ${Math.round(s.env.poll)} 偏高 —— 设置「禁重工业」街区、颁布「绿色城市」法令或多建公园`, x: null, z: null });
  // 8) 财政
  if ((s.money || 0) < 0) tips.push({ w: 99, icon: '💸', text: `金库为负（¥${Math.round(s.money).toLocaleString('zh-CN')}）—— 发行市政债券应急，或提高税率 / 削减预算`, x: null, z: null });
  // 9) 出口订单
  const act = (s.v6 && s.v6.orders) || [];
  const pend = act.find((o) => !o.done && o.progress < o.qty);
  if (pend) {
    const nf = factoryCountBySpec(s, pend.spec);
    if (nf > 0 && pend.left <= 4) tips.push({ w: 74, icon: pend.icon || '📦', text: `出口订单「${pend.name}」还剩 ${pend.left} 天（${Math.round(pend.progress)}/${pend.qty}）—— 多建对应工厂可加速交付拿 ¥${pend.reward.toLocaleString('zh-CN')} 奖金`, x: null, z: null });
  }
  // 10) 缺岗位/需求
  if ((s.pop || 0) > 40 && s.demand && s.demand.r < 22 && (s.vacancies || 0) > 20) tips.push({ w: 72, icon: '🏗️', text: `住宅需求低迷但仍有 ${Math.round(s.vacancies)} 个岗位空缺 —— 规划新的住宅区并在附近创造岗位`, x: null, z: null });
  tips.sort((a, b) => b.w - a.w);
  if (!tips.length) tips.push({ w: 1, icon: '🌟', text: '城市运转平稳：可以扩展新街区、规划地标或颁布新法令进一步提升评级', x: null, z: null });
  return tips.slice(0, 3).map((t) => ({ icon: t.icon, text: t.text, x: t.x ?? null, z: t.z ?? null }));
}

// ---------- 城市评级报告卡 ----------
export function v6GradeOf(score) {
  return score >= 88 ? 'S' : score >= 76 ? 'A' : score >= 62 ? 'B' : score >= 48 ? 'C' : 'D';
}
export function v6Rating(s, st, bud) {
  const v = ensureV6(s);
  const pop = s.pop || 0;
  const popScore = Math.min(30, Math.log10(1 + pop) * 12.5);
  const happy = clamp((s.happiness || 50) * 0.3, 0, 30);
  const unemp = clamp(1 - (s.unemployment || 0) * 2.4, -4, 8);
  const cong = -(s.congestionBase || 0) * 12;
  const env = s.env || {};
  const envScore = clamp((50 - (env.poll || 0)) * 0.1, -6, 5) + clamp((env.land || 50) * 0.06, 0, 4);
  const tot = (st && st.total) || 0;
  const cov = tot ? (st.coveredEdu + st.coveredHealth + st.coveredFire + st.coveredPolice + st.coveredPark + st.coveredBus) / (6 * tot) : 0;
  const covScore = cov * 14;
  let budgetScore = 0;
  if (bud) {
    const net = (bud.income || 0) - (bud.expense || 0);
    budgetScore = (s.money >= 0 ? 4 : -8) + clamp(net / 3000, -5, 6);
  }
  const tourism = Math.min(4, ((s.tourists || 0) / 400));
  const debt = -(bondDebt(s) / Math.max(1, bondLimit(s))) * 5;
  let score = popScore + happy + unemp + cong + envScore + covScore + budgetScore + tourism + debt;
  score = Math.round(clamp(score, 0, 100));
  const grade = v6GradeOf(score);
  return {
    grade, score, day: s.day, pop: Math.round(pop), happy: s.happiness || 0,
    parts: { pop: +popScore.toFixed(1), happy: +happy.toFixed(1), emp: +unemp.toFixed(1), cong: +cong.toFixed(1), env: +envScore.toFixed(1), cov: +covScore.toFixed(1), budget: +budgetScore.toFixed(1), tourism: +tourism.toFixed(1) },
    prev: v.rating && v.rating.day ? { grade: v.rating.grade, score: v.rating.score } : null,
  };
}
export function v6Monthly(s) {
  const v = ensureV6(s);
  let ordUp = 0;
  for (const o of ORDINANCES) if (v.ordinances[o.id]) ordUp += o.upkeep;
  ordUp += v.stats.districtUp || 0;
  let bondInt = 0;
  for (const b of v.bonds) {
    if (b.left > 0) { bondInt += b.amount * b.rate; b.left -= 1; }
  }
  v.bonds = v.bonds.filter((b) => b.left > 0);
  const prem = v.insurance ? insurancePremium(s) : 0;
  v.stats.ordUp = Math.round(ordUp); v.stats.bondInt = Math.round(bondInt); v.prem = prem;
  return { expense: ordUp + bondInt + prem, ordUp, bondInt, prem, fareMul: v6FareMul(s), rideMul: v6RidershipMul(s) };
}
export function v6MonthlyReport(s, st, info) {
  const v = ensureV6(s);
  const rating = v6Rating(s, st, s.budget);
  rating.prev = v.rating && v.rating.day ? { grade: v.rating.grade, score: v.rating.score } : null;
  v.rating = { grade: rating.grade, score: rating.score, day: s.day, parts: rating.parts, pop: rating.pop, happy: rating.happy };
  v.history.push({ day: s.day, grade: rating.grade, score: rating.score, pop: rating.pop, happy: rating.happy });
  if (v.history.length > 12) v.history.shift();
  return rating;
}

// ---------- 每日钩子 ----------
// 灾害损失增量 → 保险理赔（赔付 70%，单次上限 ¥40,000）
export function v6SettleLoss(s) {
  const v = ensureV6(s);
  const ev = s._evLoss || 0;
  if (ev > (v._lastEvLoss || 0)) {
    const dmg = ev - v._lastEvLoss;
    if (v.insurance && dmg > 0) {
      const pay = Math.min(40000, Math.round(dmg * 0.7));
      if (pay > 0) {
        s.money += pay;
        v.stats.payout = (v.stats.payout || 0) + pay;
        v.stats.insuranceLoss = (v.stats.insuranceLoss || 0) + dmg;
        s.lastEvent = { day: s.day, text: `🛡️ 灾害保险理赔到账：赔付 ¥${pay.toLocaleString('zh-CN')}（本次损失 ¥${Math.round(dmg).toLocaleString('zh-CN')} 的 70%）` };
      }
    }
    v._lastEvLoss = ev;
  }
  return v.stats.payout || 0;
}
export function v6OnDay(s, st) {
  const v = ensureV6(s);
  const o = v.ordinances;
  // 灾后重建补贴（洪灾/地震等 recovery 期间）
  if (s.recoveryUntil && s.day <= s.recoveryUntil) {
    const sub = (o.floodDefense ? 900 : 450);
    s.money += sub; v.stats.subsidyDay = sub;
  } else v.stats.subsidyDay = 0;
  // 余震
  if (v.aftershock) {
    if (s.day >= v.aftershock.day) {
      const lost = Math.round((1100 + (s.buildings ? s.buildings.length : 0) * 28) * (v.aftershock.mag || 1));
      s.money -= lost;
      s._evLoss = (s._evLoss || 0) + lost;
      s.lastEvent = { day: s.day, text: o.insurance ? `🌀 余震来袭：设施抢修花费 ¥${lost.toLocaleString('zh-CN')}（灾害保险可理赔）` : `🌀 余震来袭：设施抢修花费 ¥${lost.toLocaleString('zh-CN')}（可购买灾害保险对冲风险）` };
      v.aftershock = null;
    }
  }
  // 灾害保险理赔（在 tickEvents 清零 _evLoss 之前调用，见 v6SettleLoss）
  v6SettleLoss(s);
  // 原料链效率（缺原料时出口订单交付变慢）
  v.stats.rawF = clamp(s.raw && s.raw.ratio !== undefined ? s.raw.ratio : 1, 0, 1);
  // 出口订单
  if (s.day - v.ordersDay >= 12 || v.orders.filter((x) => !x.done).length === 0 && s.day - v.ordersDay >= 3) issueExportOrders(s);
  updateExportOrders(s, st);
  // 顾问（每 7 天）
  if (s.day - v.advisorDay >= 7) {
    computeTransitStats(s);
    v.advisor = v6ComputeAdvisor(s);
    v.advisorDay = s.day;
  }
  // 信用评分 & 道路结构统计
  v.credit = creditScore(s);
  refreshDistrictCounts(s);
  refreshRoadMix(s);
  computeTransitStats(s);
  // 预算赤字预警
  if ((s.money || 0) < 0 && s.day - (v._warnDay ?? -999) >= 10) {
    v._warnDay = s.day;
    s.lastEvent = { day: s.day, text: `💸 财政赤字：金库 ¥${Math.round(s.money).toLocaleString('zh-CN')} —— 可在「财政中心」发行市政债券或上调税率` };
  }
  return v;
}

// 城市评级报告卡长图数据（v6ui 渲染成画布）
export function v6ShareSummary(s) {
  const v = ensureV6(s);
  const r = v.rating || {};
  const parts = r.parts || {};
  return { grade: r.grade || '-', score: r.score || 0, pop: Math.round(s.pop || 0), happy: s.happiness || 0, day: s.day, city: (s.cityName || s.name || '我的城市'), parts, credit: creditLabel(v.credit || 650) };
}