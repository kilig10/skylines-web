// ============ v4.0：城市运转深化 —— 货运物流链 / 建筑老化与翻新 / 对外阶段 / 每日雨雪强度 ============
// · 货运链：工业建筑每天「产出」货物（outStock 0..1）；商业建筑每天「消耗」库存（stock 0..1）。
//   城里出现卡车（货运司机）从工厂往商店送货（view.js 的货运车流），到站调用 deliverCargo 补库存。
//   没有工业时商业由城外批发自动补货（不惩罚开局）；有工业但路网不通 / 太远 → 商店缺货（销售下降）、工厂堆货（产值下降）。
// · 建筑老化：每栋楼记录 age（天）；超过 OLD_AGE 天算「老旧」，按比例拉低全城税收；开启「旧城翻新」政策后逐年翻新并提升满意度。
// · 对外城市阶段：打通后按人口解锁 通勤(1) → 货运(2，外来货车给商店补货 + 边贸加成) → 旅游(3，旅游大巴 / 更高边贸)。
// · 每日天气强度：15 天一轮的降水期内，每天的雨势 / 雪势 0.35~1 起伏（渲染层据此调整雨丝密度、雾距与雷暴）。
import { ZONE_C, ZONE_I, N } from './config.js';

export const OLD_AGE = 3600;      // 10 年（360 天/年）后算老旧
export const EXT_STAGE_POP = { 2: 220, 3: 650 };

// 每日雨雪强度（确定性伪随机，范围 0.35~1）
export function weatherPowerFor(day) {
  const x = Math.sin((day + 1) * 12.9898 + 4.1414) * 43758.5453;
  const f = x - Math.floor(x);
  return +(0.35 + 0.65 * f).toFixed(3);
}

// 外部城市发展阶段：0 未打通 / 1 通勤 / 2 货运 / 3 旅游
export function extStage(s) {
  if (!s.external || !s.external.connected) return 0;
  const pop = s.maxPop || s.pop || 0;
  if (pop >= EXT_STAGE_POP[3]) return 3;
  if (pop >= EXT_STAGE_POP[2]) return 2;
  return 1;
}
export const EXT_STAGE_NAMES = ['未打通', '通勤', '通勤 + 货运', '通勤 + 货运 + 旅游'];

// 商店库存增加 / 工厂出货（卡车到达时由渲染层调用）
export function deliverCargo(s, fromB, toB) {
  if (toB && (toB.type === ZONE_C || toB.stock !== undefined)) {
    toB.stock = Math.min(1, (toB.stock === undefined ? 0.5 : toB.stock) + 0.32);
  }
  if (fromB && (fromB.type === ZONE_I || fromB.outStock !== undefined)) {
    fromB.outStock = Math.max(0.04, (fromB.outStock === undefined ? 0.4 : fromB.outStock) - 0.32);
  }
}

// 每日：库存消耗 / 产出 / 老化，以及「旧城翻新」政策生效
export function onDayFreight(s) {
  const bs = s.buildings || [];
  let nC = 0, nI = 0;
  const renew = !!(s.policies && s.policies.renew);
  const decay = s.season === 0 ? 0.11 : 0.095;
  for (let k = 0; k < bs.length; k++) {
    const b = bs[k];
    if (b.age === undefined) b.age = 0;
    b.age += 1;
    if (renew && b.age > OLD_AGE * 0.55) {
      // 翻新：老旧楼每年长回年轻，外观 / 税收恢复
      b.age = Math.max(0, b.age - 1.6);
    }
    if (b.type === ZONE_C) {
      nC++;
      if (b.stock === undefined) b.stock = 0.72;
      b.stock = Math.max(0, b.stock - decay);
    } else if (b.type === ZONE_I) {
      nI++;
      if (b.outStock === undefined) b.outStock = 0.3;
      b.outStock = Math.min(1, b.outStock + (s.season === 0 ? 0.075 : 0.092));
    }
  }
  // 还没有工业的新手期：商店默认由城外批发补货，不惩罚
  if (nI === 0) {
    for (let k = 0; k < bs.length; k++) { const b = bs[k]; if (b.type === ZONE_C && (b.stock || 0) < 0.62) b.stock = 0.62; }
  }
  s._freight = null; // 月度缓存失效
}

// 货运统计（按需计算并缓存在 s._freight；建筑变化后由 onDayFreight 清空）
export function freightSummary(s) {
  if (s._freight) return s._freight;
  const bs = s.buildings || [];
  let nC = 0, nI = 0, shortN = 0, overN = 0, stockSum = 0, outSum = 0, oldN = 0, total = 0;
  for (let k = 0; k < bs.length; k++) {
    const b = bs[k];
    if (b.powered === false || b.watered === false) { total++; continue; }
    total++;
    if ((b.age || 0) > OLD_AGE) oldN++;
    if (b.type === ZONE_C) {
      nC++;
      const st = b.stock === undefined ? 0.7 : b.stock;
      stockSum += st;
      if (st < 0.22) shortN++;
    } else if (b.type === ZONE_I) {
      nI++;
      const os = b.outStock === undefined ? 0.3 : b.outStock;
      outSum += os;
      if (os >= 0.9) overN++;
    }
  }
  const res = {
    nC, nI,
    stockAvg: nC ? stockSum / nC : 1,
    outAvg: nI ? outSum / nI : 0,
    shortN, overN,
    shortRatio: nC ? shortN / nC : 0,
    overRatio: nI ? overN / nI : 0,
    oldN, oldRatio: total ? oldN / total : 0,
  };
  s._freight = res;
  return res;
}

// 月度：货运 / 老化对税收的影响倍率
export function freightTaxMul(s) {
  const f = freightSummary(s);
  const pol = s.policies || {};
  // 商店缺货最多 −32% 商业税；工厂堆货最多 −22% 工业税；老旧楼宇最多 −6% 全城税
  // 「旧城翻新」政策：翻新后额外 +4% 税收
  const comMul = 1 - Math.min(0.32, f.shortRatio * 0.45);
  const indMul = 1 - Math.min(0.22, f.overRatio * 0.32);
  const oldMul = 1 - Math.min(0.06, f.oldRatio * 0.09) + (pol.renew ? 0.04 : 0);
  return { comMul, indMul, oldMul };
}

// 边贸收入（结算用）：基础随人口 / 岗位，收费站政策 +55%（但城里车流减少）；货运阶段 +20%；旅游阶段 +45%
export function extMonthlyIncome(s, base) {
  const pol = s.policies || {};
  const stg = extStage(s);
  let v = base;
  if (stg >= 2) v *= 1.2;
  if (stg >= 3) v *= 1.25;
  if (pol.extToll) v *= 1.55;
  return Math.round(v);
}

// 外部游客 / 通勤车流目标倍率（收费站让车变少；旅游阶段更多游客）
export function extVisitorMul(s) {
  const pol = s.policies || {};
  const stg = extStage(s);
  let v = pol.extToll ? 0.68 : 1;
  if (stg >= 3) v *= 1.25;
  return v;
}

export { ZONE_C, ZONE_I, N };