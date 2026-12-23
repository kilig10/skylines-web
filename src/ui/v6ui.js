// v6.0 面板 HTML：地图选择 / 街区规划 / 法令中心 / 交通管理 / 公交经营 / 财政中心 / 供应链 /
// 灾害保险 / 市长顾问 / 城市评级报告卡 / 存档回滚 / 界面设置
import { N, TILES, TILE, ROAD_INFO, ECO, PLANT_SPECS, clamp } from '../core/config.js';
import { MAP_LIST, getMapDef } from '../core/maps.js';
import { DISTRICT_POLICIES, ORDINANCES, ORDINANCE_BY_ID, ordinanceNeedText, SIGNAL_MODES, v6TaxBreakdown, v6LafferCurve, bondDebt, bondLimit, creditLabel, insurancePremium, factoryCountBySpec, ORDER_TYPES, computeTransitStats, v6RidershipMul, v6FareMul, v6ShareSummary, ensureV6, v6ComputeAdvisor, refreshDistrictCounts, refreshRoadMix, lafferMul, FARE_MIN, FARE_MAX } from '../core/v6.js';

const $ = (v) => (v === undefined || v === null ? '—' : Number(v).toLocaleString('zh-CN'));
const pct = (v) => `${Math.round((v || 0) * 100)}%`;
export const V6_PANEL_KEYS = ['maps', 'district', 'ordinance', 'traffic', 'transit', 'finance', 'supply', 'insurance', 'advisor', 'rating', 'snaps', 'settings', 'pulse', 'stats'];
export const V6_TITLES = {
  maps: '🗺 地图选择（CS2 风格地形预设）', district: '🏘 街区规划（10×10 地块政策）', ordinance: '📜 政策树与法令中心',
  traffic: '🚦 交通管理', transit: '🚌 公交地铁经营 2.0', finance: '💰 财政中心', supply: '📦 供应链与出口订单',
  insurance: '🛡 灾害链与保险', advisor: '🧠 市长顾问', rating: '🏅 城市评级报告卡', snaps: '⏪ 自动存档回滚（最近 5 份）',
  settings: '📱 界面与无障碍设置', pulse: '🌆 城市脉动（v6.5）', stats: '🧪 v6 系统状态',
};

// ---------- 地图选择 ----------
export function mapsHtml(curId) {
  const cards = MAP_LIST.map((m) => `
    <div class="v6-mapcard${m.id === curId ? ' on' : ''}" data-mapcard="${m.id}">
      <div class="v6-map-ic">${m.icon}</div>
      <div class="v6-map-name">${m.name}${m.id === curId ? ' <em>当前</em>' : ''}</div>
      <div class="v6-map-desc">${m.desc}</div>
      <div class="v6-map-tags">${(m.tags || []).map((t) => `<span>${t}</span>`).join('')}</div>
      <button data-act="v6-map" data-map="${m.id}" class="v6-btn ${m.id === curId ? '' : 'pri'}">${m.id === curId ? '重新开始此地图' : '用此地图开始新游戏'}</button>
    </div>`).join('');
  return `<div class="v6-note">共 ${MAP_LIST.length} 张可选地图：地形、河道（样条曲线 + 分汊 + 滩岸浅水带 + 宽度渐变）、湖泊与山丘各不相同。选择后会以当前难度开一局新城市；旧城市请先保存到存档槽。</div>
  <div class="v6-maps">${cards}</div>
  <div class="v6-note">河流更真实：河道由 Catmull-Rom 样条加密成曲线，带正弦摆动、上下游宽度渐变（宽段成湖、窄段成峡）、浅水滩岸双色水带，三角洲/群岛地图还有多条汊流与河心岛。</div>`;
}

// ---------- 街区规划 ----------
let curTile = 55;
export function districtHtml(s) {
  ensureV6(s);
  refreshDistrictCounts(s);
  const v = s.v6;
  const unlocked = s.unlocked || [];
  const cols = [];
  let cells = '';
  for (let tz = 0; tz < TILES; tz++) {
    for (let tx = 0; tx < TILES; tx++) {
      const tid = tz * TILES + tx;
      if (!unlocked[tid]) { cells += `<div class="v6-tile off" title="未解锁区块">·</div>`; continue; }
      const d = v.districts[tid] || { name: '', pol: {} };
      const p = d.pol || {};
      const marks = (p.noHeavy ? '🚫' : '') + (p.lowRise ? '🏘' : '') + (p.green ? '🌿' : '') + (p.biz ? '🏪' : '');
      cells += `<div class="v6-tile${tid === curTile ? ' sel' : ''}${marks ? ' has' : ''}" data-act="v6-dtile" data-tid="${tid}" title="${d.name || `区块 ${String.fromCharCode(65 + tx)}${tz + 1}`}"><b>${d.name ? d.name.slice(0, 4) : String.fromCharCode(65 + tx) + (tz + 1)}</b><i>${marks || '＋'}</i></div>`;
    }
  }
  const d = v.districts[curTile] || { name: '', pol: {} };
  const p = d.pol || {};
  const tx = curTile % TILES, tz = Math.floor(curTile / TILES);
  const polBtns = DISTRICT_POLICIES.map((dp) => `<button class="v6-pol${p[dp.id] ? ' on' : ''}" data-act="v6-dpol" data-key="${dp.id}" title="${dp.desc}">${dp.icon} ${dp.name}：${p[dp.id] ? '开' : '关'}</button>`).join('');
  const usedList = Object.keys(v.districts).filter((k) => { const x = v.districts[k]; return x && (x.name || Object.keys(x.pol || {}).length); }).map((k) => {
    const x = v.districts[k]; const kt = k % TILES, kz = Math.floor(k / TILES);
    return `<div class="v6-row"><span>${x.name || '未命名'}（${String.fromCharCode(65 + kt)}${kz + 1}）</span><span>${DISTRICT_POLICIES.filter((q) => x.pol && x.pol[q.id]).map((q) => q.icon + q.name).join(' ') || '—'}</span></div>`;
  }).join('') || '<div class="v6-empty">还没有设置任何街区政策。点上方已解锁区块 → 命名并勾选政策即可生效。</div>';
  return `<div class="v6-note">每个 10×10 大地块（50×50 格）都可以单独命名并设置政策，效果实时作用在该地块的建筑生长、税收与地价上。当前选中：<b>${String.fromCharCode(65 + tx)}${tz + 1}</b>（行 ${tz + 1} / 列 ${tx + 1}，格坐标约 ${tx * TILE}~${tx * TILE + TILE - 1}）</div>
  <div class="v6-grid10">${cells}</div>
  <div class="v6-card">
    <div class="v6-card-h">${String.fromCharCode(65 + tx)}${tz + 1} 街区设置</div>
    <div class="v6-inline"><input id="v6-dname" maxlength="12" placeholder="给街区起名（如：中央商务区）" value="${(d.name || '').replace(/"/g, '&quot;')}" /><button class="v6-btn pri" data-act="v6-dname-save">保存名称</button></div>
    <div class="v6-pols">${polBtns}</div>
  </div>
  <div class="v6-card"><div class="v6-card-h">已设置街区（${v.stats.usedCount || 0}）· 商业街区 ${v.stats.bizCount || 0} · 绿化街区 ${v.stats.greenCount || 0}（维护 ¥${(v.stats.greenCount || 0) * 180}/月）</div>${usedList}</div>
  <div class="v6-note small">效果：🚫 禁重工业 → 该区块不再出现综合/矿业/石油工厂（污染大降）；🏘 限高 → 只允许低/中密度且最高 2 级；🌿 绿化要求 → 全域满意度 +0.5/块（最多 +2）、维护 ¥180/月；🏪 鼓励商业 → 全城商业/办公需求 +2/+1.5 每块（有上限）、商业税 +1%/块（最多 +4%）。</div>`;
}
export function setCurTile(tid) { curTile = clamp(tid | 0, 0, TILES * TILES - 1); return curTile; }
export function getCurTile() { return curTile; }

// ---------- 法令中心 ----------
export function ordinanceHtml(s) {
  const v = ensureV6(s);
  let up = 0;
  for (const o of ORDINANCES) if (v.ordinances[o.id]) up += o.upkeep;
  const cards = ORDINANCES.map((o) => {
    const on = !!v.ordinances[o.id];
    const ok = on || (o.need ? o.need(s) : true);
    const conflict = !on && o.exclude && v.ordinances[o.exclude] ? ORDINANCE_BY_ID[o.exclude] : null;
    return `<div class="v6-ord${on ? ' on' : ''}${!ok ? ' locked' : ''}">
      <div class="v6-ord-top"><span class="v6-ord-ic">${o.icon}</span><b>${o.name}</b>${o.group === 'tax' ? '<em class="v6-tag">税收路线</em>' : ''}<span class="v6-ord-cost">颁布 ¥${$(o.cost)} · 维护 ¥${$(o.upkeep)}/月</span></div>
      <div class="v6-ord-desc">${o.desc}</div>
      <div class="v6-ord-foot">
        <span class="v6-req">${on ? '✅ 生效中（' + (o.need && !o.need(s) ? '条件已不满足但继续生效' : '实时收益已计入月结') + '）' : ok ? '🔓 可颁布' : '🔒 需：' + ordinanceNeedText(o)}${conflict ? ' · ⛔ 与「' + conflict.name + '」互斥' : ''}</span>
        <button class="v6-btn ${on ? '' : 'pri'}" data-act="v6-ord" data-id="${o.id}" ${(!ok || conflict) && !on ? 'disabled' : ''}>${on ? '废除' : '颁布'}</button>
      </div>
    </div>`;
  }).join('');
  const b = s.budget || {};
  return `<div class="v6-note">政策树：10 部法令分「税收路线」等互斥组合（税收洼地 ↔ 高福利城市 / 夜间经济；税收洼地还与绿色城市、公交优先、教育强国、旅游局、防洪工程互斥），达到人口或政策条件后解锁。当前法令维护合计：<b>¥${$(up)}/月</b>。</div>
  ${cards}
  <div class="v6-card"><div class="v6-card-h">本月法令实时收益账</div>
    <div class="v6-row"><span>法令维护（expOrd）</span><span>¥${$(b.expOrd || up)}</span></div>
    <div class="v6-row"><span>公交票款乘数（公交优先 ×1.2）</span><span>×${(b.fareMul || 1).toFixed(2)}</span></div>
    <div class="v6-row"><span>住宅 / 商业 / 工业有效税收系数</span><span>×${(b.taxMulR || 1).toFixed(2)} / ×${(b.taxMulC || 1).toFixed(2)} / ×${(b.taxMulI || 1).toFixed(2)}</span></div>
  </div>`;
}

// ---------- 交通管理 ----------
export function trafficHtml(s) {
  const v = ensureV6(s);
  refreshRoadMix(s);
  const mix = v.stats.roadMix || {};
  const sigBtns = SIGNAL_MODES.map((m) => `<button class="v6-pol${v.signal === m.id ? ' on' : ''}" data-act="v6-signal" data-id="${m.id}" title="${m.desc}">${m.icon} ${m.name}</button>`).join('');
  const cur = SIGNAL_MODES.find((m) => m.id === v.signal) || SIGNAL_MODES[0];
  return `<div class="v6-card"><div class="v6-card-h">红绿灯相位（当前：${cur.icon} ${cur.name}）</div>
    <div class="v6-pols">${sigBtns}</div>
    <div class="v6-note small">${cur.desc}</div></div>
  <div class="v6-card"><div class="v6-card-h">单行道一键翻转</div>
    <div class="v6-inline"><span>已翻转 ${ (v.flipped || []).length } 格单行道</span><button class="v6-btn pri" data-act="v6-flip">🔄 翻转镜头附近 30 格内全部单行道方向</button></div>
    <div class="v6-note small">翻转后车辆寻路与仿真流量立即按新方向重算（s._roadList 重建），道路渲染箭头同步镜像。</div></div>
  <div class="v6-card"><div class="v6-card-h">公交专用道限制私家车</div>
    <div class="v6-row"><span>公交专用道（四车道外侧公交道）</span><span>${mix.bus || 0} 格 · 私家车分流 ${v.ordinances && v.ordinances.transitFirst ? '−18%（公交优先法令）' : '−10%'}</span></div>
    <div class="v6-note small">在「公交专用道」道路格上，公交覆盖网内的私家车流量被转移到公交，路段饱和度下降。</div></div>
  <div class="v6-card"><div class="v6-card-h">路网结构与转向流量统计</div>
    <div class="v6-row"><span>道路总格数</span><span>${mix.total || 0}</span></div>
    <div class="v6-row"><span>环岛（无需红绿灯）</span><span>${mix.round || 0} 格 · 占比 ${mix.roundShare || 0}%</span></div>
    <div class="v6-row"><span>高架 + 隧道（立交/跨河）</span><span>${(mix.elev || 0) + (mix.tunnel || 0)} 格（高架 ${mix.elev || 0} / 隧道 ${mix.tunnel || 0}）· 占比 ${mix.elevShare || 0}%</span></div>
    <div class="v6-row"><span>单行道 / 高速公路 / 步行道</span><span>${mix.oneway || 0} / ${mix.highway || 0} / ${mix.path || 0}</span></div>
    <div class="v6-row"><span>当前平均拥堵 / 最堵饱和度</span><span>${pct(s.congestionBase || 0)} / ${(s.trafficMax || 0).toFixed(2)}</span></div>
  </div>`;
}

// ---------- 公交地铁经营 2.0 ----------
export function transitHtml(s) {
  const v = ensureV6(s);
  computeTransitStats(s);
  const st = v.stats;
  const lines = st.busLines || [];
  const top = lines.slice(0, 10).map((l, i) => {
    const cw = Math.min(1.2, l.crowd || 0);
    const col = cw >= 0.95 ? '#e0523f' : cw >= 0.7 ? '#f0a53a' : '#38b56b';
    return `<div class="v6-row v6-line"><span>${i + 1}. ${l.kind === 'metro' ? '🚇' : '🚌'} ${l.name}${l.stops && l.stops.length > 0 ? `（${l.stops.length} 站）` : ''}</span><span>${$(l.riders)} 人次 · 收入 ¥${$(l.inc)} · 成本 ¥${$(l.cost)} · <b style="color:${l.profit >= 0 ? '#38b56b' : '#e0523f'}">${l.profit >= 0 ? '＋' : '−'}¥${$(Math.abs(l.profit))}/月</b></span></div>
      <div class="v6-crowd"><i style="width:${Math.min(100, cw * 100)}%;background:${col}"></i><em>满载 ${Math.round(cw * 100)}%</em></div>`;
  }).join('') || '<div class="v6-empty">还没有公交或地铁线路——先修站点规划公交线。</div>';
  const blind = st.blindCells || 0;
  const cover = st.transitCover ?? 1;
  const v6 = s.v6;
  return `<div class="v6-card"><div class="v6-card-h">票价滑杆（当前 ×${(v6.fare ?? 1).toFixed(2)} 基准票价）</div>
    <div class="v6-inline"><input type="range" id="v6-fare" min="${FARE_MIN}" max="${FARE_MAX}" step="0.05" value="${v6.fare ?? 1}" /><b id="v6-fare-v">×${(v6.fare ?? 1).toFixed(2)}</b></div>
    <div class="v6-row"><span>票款收入乘数</span><span>×${v6FareMul(s).toFixed(2)}</span></div>
    <div class="v6-row"><span>客流量乘数（票价弹性）</span><span>×${v6RidershipMul(s).toFixed(2)}</span></div>
    <div class="v6-note small">票价 0.5× → 薄利多销（客流 ×1.07、票款约 ×0.96）；1.0× 基准；1.5× 以上客流明显流失；公交优先法令额外 +20% 票款、+12% 客流。</div></div>
  <div class="v6-card"><div class="v6-card-h">覆盖与盲区（全市 ${s.buildings ? s.buildings.filter((b) => b.type === 1).length : 0} 栋住宅）</div>
    <div class="v6-row"><span>公交 / 地铁 / 渡轮综合覆盖率</span><span><b style="color:${cover >= 0.8 ? '#38b56b' : cover >= 0.55 ? '#f0a53a' : '#e0523f'}">${pct(cover)}</b></span></div>
    <div class="v6-row"><span>覆盖盲区住宅（8 格内无站、5 格内无地铁、10 格内无码头）</span><span>${blind} 栋</span></div>
    <div class="v6-bar"><i style="width:${Math.round(cover * 100)}%;background:${cover >= 0.8 ? '#38b56b' : cover >= 0.55 ? '#f0a53a' : '#e0523f'}"></i></div>
    <div class="v6-note small">盲区多 → 把公交线延伸到住宅区、调低票价或修地铁；盲区住宅每天由「市长顾问」点名提醒。</div></div>
  <div class="v6-card"><div class="v6-card-h">线路客流 / 盈亏排行 & 拥挤度热力（满载 ≥95% 变红，满意度会扣分）</div>${top}</div>`;
}

// ---------- 财政中心 ----------
export function financeHtml(s) {
  const v = ensureV6(s);
  const tb = v6TaxBreakdown(s);
  const tx = s.taxes;
  const curve = v6LafferCurve(s);
  const W = 360, H = 120, n = curve.length;
  const maxI = Math.max(100, ...curve.map((p) => p.idx));
  const pts = curve.map((p, i) => `${(i / (n - 1) * W).toFixed(1)},${(H - 8 - (p.idx / maxI) * (H - 24)).toFixed(1)}`).join(' ');
  const curIdx = curve.find((p) => p.rate === tx.r) || curve[0];
  const cx = ((tx.r - 6) / 14 * W).toFixed(1), cy = (H - 8 - (curIdx.idx / maxI) * (H - 24)).toFixed(1);
  const debt = bondDebt(s), lim = bondLimit(s);
  const b = s.budget || {};
  const net = (b.income || 0) - (b.expense || 0);
  // 自动预算建议
  const advice = [];
  if (net < 0) advice.push(`月净收支为负（¥${$(net)}）：可下调维护拨款 10%（预算拨款），或对高税基税种上调 1~2 点`);
  if (t(b, 'expRoad') > (b.income || 0) * 0.3) advice.push('道路维护费占比过高：拆掉闲置道路或升级为公交/地铁分担');
  if ((b.expPlant || 0) > (b.income || 0) * 0.4) advice.push('市政设施维护费占比过高：检查是否有冗余电厂 / 水厂');
  if (tb.effC < 1.08 && tx.c < 14) advice.push(`商业有效税率 ${tb.effC}%：仍在拉弗曲线上升段，可尝试上调至 12% 左右`);
  if (tx.r > 13) advice.push(`住宅税率 ${tx.r}% 已超过拉弗峰值区，实际有效仅 ${(lafferMul(tx.r) * 100).toFixed(0)}%，降税可能反而增收并提振住宅需求`);
  if (v.bonds.length === 0 && (s.money || 0) > 60000) advice.push('信用良好且无债务：可发行市政债券为大型基建融资，再靠增长还本付息');
  if (!advice.length) advice.push('财政健康：收支平衡、税率处于合理区间');
  const bonds = v.bonds.filter((x) => x.left > 0).map((x) => `<div class="v6-row"><span>¥${$(x.amount)} · 月息 ${(x.rate * 100).toFixed(2)}% · 剩余 ${x.left} 期</span><span>月息 ¥${$(Math.round(x.amount * x.rate))}</span></div>`).join('') || '<div class="v6-empty">当前没有存续的市政债券。</div>';
  return `<div class="v6-card"><div class="v6-card-h">金库 ¥${$(Math.round(s.money || 0))} · 本月收入 ¥${$(b.income || 0)} · 支出 ¥${$(b.expense || 0)} · 净额 ${net >= 0 ? '＋' : '−'}¥${$(Math.abs(net))}</div>
    <div class="v6-row"><span>住宅税 ${tx.r}% → 有效系数 ×${tb.r.toFixed(2)}（等效 ${tb.effR}%）</span><span>住宅需求税率惩罚 ${((tx.r - ECO.baseTax) * 1.8).toFixed(1)}</span></div>
    <div class="v6-row"><span>商业税 ${tx.c}% → 有效系数 ×${tb.c.toFixed(2)}（等效 ${tb.effC}%）</span><span>商业/办公同税</span></div>
    <div class="v6-row"><span>工业税 ${tx.i}% → 有效系数 ×${tb.i.toFixed(2)}（等效 ${tb.effI}%）</span><span>基准税率 ${ECO.baseTax}%</span></div></div>
  <div class="v6-card"><div class="v6-card-h">拉弗曲线（横轴 6%~20% 税率 → 纵轴有效税收指数，基准 9% = 100）</div>
    <svg viewBox="0 0 ${W} ${H}" class="v6-chart"><polyline fill="none" stroke="#ffc531" stroke-width="2.5" points="${pts}" /><circle cx="${cx}" cy="${cy}" r="5" fill="#4cc9f0" /><line x1="${cx}" y1="0" x2="${cx}" y2="${H}" stroke="#4cc9f0" stroke-dasharray="3 3" stroke-width="1" /></svg>
    <div class="v6-note small">当前住宅税率 ${tx.r}% 对应指数 ${curIdx.idx}：超过基准 +4 点（13%）后税基流失盖过税率上涨，有效税收反而下滑。</div></div>
  <div class="v6-card"><div class="v6-card-h">市政债券与信用评级：<b>${creditLabel(v.credit)}</b>（${v.credit} 分）· 已借 ¥${$(debt)} / 额度 ¥${$(lim)}</div>
    <div class="v6-inline"><button class="v6-btn pri" data-act="v6-bond-buy">发行债券 ¥50,000（60 期付息）</button><button class="v6-btn" data-act="v6-bond-repay">提前兑付最早一笔（+2% 手续费）</button></div>
    ${bonds}
    <div class="v6-note small">信用分受金库余额、满意度、债务占额度比、月净收支、人口与贷款影响；评级越高额度越大、债券利率越低。</div></div>
  <div class="v6-card"><div class="v6-card-h">${(s.money || 0) < 0 ? '🚨 赤字预警' : '自动预算建议'}</div>${advice.map((a) => `<div class="v6-tip">💡 ${a}</div>`).join('')}
    <div class="v6-row"><span>本月分项：法令 ¥${$(b.expOrd || 0)} · 债券利息 ¥${$(b.expBond || 0)} · 保险 ¥${$(b.expIns || 0)} · 贷款利息 ¥${$(b.expLoan || 0)} · 政策 ¥${$(b.expPolicy || 0)}</span></div></div>`;
}
function t(b, k) { return Number(b && b[k]) || 0; }

// ---------- 供应链与出口订单 ----------
export function supplyHtml(s) {
  const v = ensureV6(s);
  const shops = (s.buildings || []).filter((b) => b.type === 2 && b.powered);
  const low = shops.filter((b) => (b.stock ?? 1) < 0.3);
  const lowRows = low.slice(0, 12).map((b) => `<div class="v6-row"><span>🏪 商店 (${b.x}, ${b.z}) 库存 ${Math.round((b.stock ?? 0) * 100)}%</span><span class="v6-bad">告急</span></div>`).join('') || '<div class="v6-empty">所有商店库存充足。</div>';
  const bySpec = ORDER_TYPES.map((o) => `<div class="v6-row"><span>${o.icon} ${o.name.replace('出口', '')}（${(IND_NAME[o.spec] || '')}）</span><span>${factoryCountBySpec(s, o.spec)} 家在产工厂</span></div>`).join('');
  const orders = (v.orders || []).map((o) => {
    const pr = Math.min(100, Math.round(o.progress / o.qty * 100));
    const failed = o.failed, done = o.done && !o.failed;
    return `<div class="v6-ord${done ? ' on' : ''}">
      <div class="v6-ord-top"><span class="v6-ord-ic">${o.icon}</span><b>${o.name} ×${o.qty}</b><span class="v6-ord-cost">奖金 ¥${$(o.reward)} · 城外价格系数 ${o.priceF}</span></div>
      <div class="v6-bar"><i style="width:${pr}%;background:${failed ? '#e0523f' : done ? '#38b56b' : '#4cc9f0'}"></i></div>
      <div class="v6-row"><span>进度 ${Math.round(o.progress)} / ${o.qty}（${pr}%）</span><span>${done ? '✅ 已交付，奖金已到账' : failed ? '❌ 违约（信用 −12）' : `剩余 ${o.left} 天`}</span></div>
    </div>`;
  }).join('') || '<div class="v6-empty">暂无出口订单——城市有工厂后每 12 天刷新订单板（最多 3 张）。</div>';
  const chains = [];
  for (const b of (s.buildings || [])) {
    if (b.type !== 3 || !b.powered) continue;
    const sp = IND_NAME[b.spec || 0] || '综合';
    chains.push(`(${b.x},${b.z}) ${sp} Lv${b.level}`);
  }
  return `<div class="v6-note">点地图上缺货的商店（红色高亮）即可看到最近的供货工厂与高亮供货路线（v5.0 已有）。</div>
  <div class="v6-card"><div class="v6-card-h">⚠️ 库存不足预警：${low.length} 家商店告急（共 ${shops.length} 家）</div>${lowRows}</div>
  <div class="v6-card"><div class="v6-card-h">🏭 原料来源 / 去向（城内在产工厂 ${(s.buildings || []).filter((b) => b.type === 3 && b.powered).length} 家）</div>
    <div class="v6-row"><span>原料链整体效率（缺原料打折，0~100%）</span><span>${Math.round((s.raw && s.raw.ratio !== undefined ? s.raw.ratio : 1) * 100)}%</span></div>
    ${bySpec}
    <div class="v6-note small">${chains.slice(0, 12).join(' · ')}${chains.length > 12 ? ' …' : ''}</div></div>
  <div class="v6-card"><div class="v6-card-h">📦 城外出口订单板（已完成 ${v.stats.exportDone || 0} 单 · 累计奖金 ¥${$(v.stats.exportReward || 0)}）</div>${orders}
    <div class="v6-note small">订单按对应产业的在产工厂数每天推进（受原料链效率影响）；按期交付自动发奖金，超时违约扣信用分。</div></div>`;
}
const IND_NAME = { 0: '制造/综合工业', 1: '农业', 2: '林业', 3: '矿业', 4: '石油' };

// ---------- 灾害链与保险 ----------
export function insuranceHtml(s) {
  const v = ensureV6(s);
  const prem = insurancePremium(s);
  return `<div class="v6-card"><div class="v6-card-h">灾害保险：${v.insurance ? '✅ 已投保' : '未投保'}（每月保费 ¥${$(prem)}）</div>
    <div class="v6-inline"><button class="v6-btn ${v.insurance ? '' : 'pri'}" data-act="v6-ins" data-on="${v.insurance ? '0' : '1'}">${v.insurance ? '退保' : '投保（月费 ¥' + $(prem) + '）'}</button></div>
    <div class="v6-row"><span>累计理赔到账</span><span>¥${$(v.stats.payout || 0)}</span></div>
    <div class="v6-row"><span>已投保期间受灾损失</span><span>¥${$(v.stats.insuranceLoss || 0)}</span></div>
    <div class="v6-note small">投保后：火灾 / 水灾 / 地震余震等造成的直接经济损失（s._evLoss）赔付 70%，单次上限 ¥40,000；保费按月从支出扣除（260 + 建筑数×1.4 + 人口×0.32）。</div></div>
  <div class="v6-card"><div class="v6-card-h">灾害链</div>
    <div class="v6-row"><span>⛰ 地震 → 余震</span><span>${v.aftershock ? `⏳ 预计第 ${v.aftershock.day} 天（${Math.max(0, v.aftershock.day - s.day)} 天后）强度 ×${v.aftershock.mag}` : '当前无余震预警（地震后会安排 2~4 天内的余震）'}</span></div>
    <div class="v6-row"><span>🌊 洪水 → 防洪加固</span><span>「防洪工程」法令：内涝损毁概率 ×0.45、维护 ¥600/月</span></div>
    <div class="v6-row"><span>🔥 火灾 → 重建补贴</span><span>灾后 ${s.recoveryUntil && s.day <= s.recoveryUntil ? `恢复期内每日补贴 ¥${$(v.stats.subsidyDay || 0)}（第 ${s.recoveryUntil} 天结束）` : '恢复期每日 ¥450（防洪工程 ¥900）'}</span></div>
    <div class="v6-row"><span>当前灾害恢复补贴（今日）</span><span>¥${$(v.stats.subsidyDay || 0)}</span></div></div>`;
}

// ---------- 市长顾问 ----------
export function advisorHtml(s) {
  const v = ensureV6(s);
  let tips = v.advisor || [];
  if (!tips.length) { tips = v6ComputeAdvisor(s); v.advisor = tips; v.advisorDay = s.day; }
  const next = 7 - ((s.day - (v.advisorDay || 0)) % 7);
  const rows = tips.map((tp, i) => `<div class="v6-tip v6-adv"><span class="v6-adv-ic">${tp.icon}</span><span class="v6-adv-tx">${tp.text}</span>${tp.x !== null && tp.x !== undefined ? `<button class="v6-btn pri" data-act="v6-adv-jump" data-x="${tp.x}" data-z="${tp.z}">📍 定位</button>` : ''}</div>`).join('');
  return `<div class="v6-note">市长顾问每 7 天评估一次全城（拥堵 / 库存 / 水电 / 就业 / 公交盲区 / 满意度 / 污染 / 财政 / 出口订单），给出最值得做的 3 件事。上次评估：第 ${v.advisorDay} 天 · 下次约 ${next} 天后。</div>
  ${rows}
  <div class="v6-inline" style="margin-top:8px"><button class="v6-btn pri" data-act="v6-adv-refresh">🔄 立即重新评估</button></div>`;
}

// ---------- 城市评级报告卡 ----------
export function ratingHtml(s) {
  const v = ensureV6(s);
  const r = v.rating && v.rating.day ? v.rating : null;
  const history = (v.history || []).slice(-8).reverse().map((h) => `<div class="v6-row"><span>第 ${h.day} 天 · ${h.grade} 级（${h.score} 分）</span><span>人口 ${$(h.pop)} · 满意度 ${h.happy}</span></div>`).join('') || '<div class="v6-empty">还没有月度评级——到月末（每 30 天）自动生成，也可点下方按钮立即生成。</div>';
  const parts = (r && r.parts) || {};
  const partRows = [['人口规模', parts.pop, 30], ['市民满意度', parts.happy, 30], ['就业', parts.emp, 8], ['交通拥堵', parts.cong, 0], ['环境（污染/地价）', parts.env, 9], ['服务覆盖', parts.cov, 14], ['财政收支', parts.budget, 10], ['旅游', parts.tourism, 4]].map(([n, val, mx]) => `<div class="v6-row"><span>${n}</span><span>${val === undefined ? '—' : (val >= 0 ? '+' : '') + val}${mx ? ' / ' + mx : ''}</span></div>`).join('');
  const prev = r && r.prev ? `（上月 ${r.prev.grade} 级 ${r.prev.score} → ${r.score - r.prev.score >= 0 ? '↑ +' : '↓ '}${r.score - r.prev.score}）` : '';
  return `<div class="v6-card v6-gradecard"><div class="v6-grade">${r ? r.grade : (s.grade || '-')}</div><div class="v6-grade-info"><b>${r ? r.score : '—'} 分</b><span>${prev || '月末自动评级（S≥88 / A≥76 / B≥62 / C≥48 / D）'}</span><span>信用评级 ${creditLabel(v.credit || 650)} · 人口 ${$(Math.round(s.pop || 0))} · 满意度 ${s.happiness || 0}</span></div></div>
  <div class="v6-inline"><button class="v6-btn pri" data-act="v6-rating-now">立即评级</button><button class="v6-btn" data-act="v6-rating-poster">🖼 导出成绩长图（PNG）</button></div>
  <div class="v6-card"><div class="v6-card-h">评分构成（最新一次）</div>${partRows}</div>
  <div class="v6-card"><div class="v6-card-h">历史评级</div>${history}</div>
  <div class="v6-note small">扩展：延时摄影（菜单 🎞 或 v4 界面）导出 WebM 视频已在 v4.0 内建；成绩长图导出会生成本月评级 + 六项分项 + 六边形雷达图。</div>`;
}

// 生成城市评级长图（PNG dataURL）
export function makeRatingPoster(s) {
  const sm = v6ShareSummary(s);
  const W = 720, H = 980;
  const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  const c = cv.getContext('2d');
  const g = c.createLinearGradient(0, 0, W, H); g.addColorStop(0, '#0b1a2b'); g.addColorStop(0.55, '#12395a'); g.addColorStop(1, '#1d6a78');
  c.fillStyle = g; c.fillRect(0, 0, W, H);
  // 装饰网格
  c.strokeStyle = 'rgba(255,255,255,0.05)'; c.lineWidth = 1;
  for (let i = 0; i < W; i += 36) { c.beginPath(); c.moveTo(i, 0); c.lineTo(i, H); c.stroke(); }
  for (let j = 0; j < H; j += 36) { c.beginPath(); c.moveTo(0, j); c.lineTo(W, j); c.stroke(); }
  c.fillStyle = '#ffd24a'; c.font = 'bold 34px "Microsoft YaHei",sans-serif'; c.fillText('天际线 Web · 城市评级报告卡', 40, 68);
  c.fillStyle = '#bfe3f5'; c.font = '20px "Microsoft YaHei",sans-serif'; c.fillText(`${sm.city || '我的城市'} · 第 ${sm.day} 天 · 信用评级 ${sm.credit}`, 40, 104);
  // 等级大字
  const gc = sm.grade === 'S' ? '#ffd24a' : sm.grade === 'A' ? '#6ee7b7' : sm.grade === 'B' ? '#60a5fa' : sm.grade === 'C' ? '#fbbf24' : '#f87171';
  c.fillStyle = 'rgba(255,255,255,0.08)'; c.beginPath(); c.roundRect(40, 136, 250, 250, 26); c.fill();
  c.fillStyle = gc; c.font = 'bold 190px "Microsoft YaHei",sans-serif'; c.textAlign = 'center'; c.fillText(sm.grade, 165, 316);
  c.textAlign = 'left';
  c.fillStyle = '#ffffff'; c.font = 'bold 58px "Microsoft YaHei",sans-serif'; c.fillText(`${sm.score} 分`, 320, 226);
  c.fillStyle = '#bfe3f5'; c.font = '24px "Microsoft YaHei",sans-serif';
  c.fillText(`人口 ${$(sm.pop)} 人 · 满意度 ${sm.happy}%`, 320, 280);
  c.fillText(`S≥88 · A≥76 · B≥62 · C≥48`, 320, 322);
  // 雷达图
  const items = [['人口', sm.parts.pop || 0, 36], ['幸福', sm.parts.happy || 0, 30], ['就业', sm.parts.emp || 0, 8], ['环境', sm.parts.env || 0, 9], ['服务', sm.parts.cov || 0, 14], ['财政', sm.parts.budget || 0, 10]];
  const cx = W / 2, cy = 660, R = 150;
  const ang = (i) => -Math.PI / 2 + i * Math.PI * 2 / items.length;
  c.strokeStyle = 'rgba(255,255,255,0.22)'; c.lineWidth = 1.5;
  for (let ring = 1; ring <= 4; ring++) {
    c.beginPath();
    for (let i = 0; i <= items.length; i++) { const k = i % items.length; const x = cx + Math.cos(ang(k)) * R * ring / 4, y = cy + Math.sin(ang(k)) * R * ring / 4; if (i === 0) c.moveTo(x, y); else c.lineTo(x, y); }
    c.stroke();
  }
  for (let i = 0; i < items.length; i++) { c.beginPath(); c.moveTo(cx, cy); c.lineTo(cx + Math.cos(ang(i)) * R, cy + Math.sin(ang(i)) * R); c.stroke(); }
  c.beginPath();
  for (let i = 0; i <= items.length; i++) {
    const k = i % items.length; const v = clamp(items[k][1] / items[k][2], 0, 1); const x = cx + Math.cos(ang(k)) * R * v, y = cy + Math.sin(ang(k)) * R * v;
    if (i === 0) c.moveTo(x, y); else c.lineTo(x, y);
  }
  c.closePath(); c.fillStyle = 'rgba(255,210,74,0.32)'; c.fill(); c.strokeStyle = '#ffd24a'; c.lineWidth = 3; c.stroke();
  c.font = '22px "Microsoft YaHei",sans-serif'; c.fillStyle = '#e8f4fb'; c.textAlign = 'center';
  for (let i = 0; i < items.length; i++) {
    const x = cx + Math.cos(ang(i)) * (R + 38), y = cy + Math.sin(ang(i)) * (R + 38) + 7;
    c.fillText(`${items[i][0]} +${Math.round(items[i][1])}`, x, y);
  }
  c.textAlign = 'left';
  c.fillStyle = '#9fe8c5'; c.font = 'bold 22px "Microsoft YaHei",sans-serif';
  c.fillText(`人口 ${$(sm.pop)} · 幸福 ${sm.happy}% · 信用 ${sm.credit} · 第 ${sm.day} 天`, 40, H - 46);
  c.fillStyle = 'rgba(255,255,255,0.55)'; c.font = '18px "Microsoft YaHei",sans-serif';
  c.fillText('skylines-web v6.0 · 城市评级报告卡', 40, H - 18);
  try { return cv.toDataURL('image/png'); } catch (_) { return ''; }
}

// ---------- 自动存档回滚 ----------
export function snapsHtml(snaps, curList) {
  const rows = (snaps || []).map((sn, i) => sn ? `<div class="v6-row"><span>快照 #${i + 1} · 第 ${sn.day} 天 · 人口 ${$(sn.pop)} · 金库 ¥${$(sn.money)}${curList && curList[i] ? ' · ' + curList[i] : ''}</span><button class="v6-btn pri" data-act="v6-snap" data-i="${i}">回滚到此快照</button></div>` : `<div class="v6-row"><span>快照 #${i + 1}</span><span class="v6-empty-inline">空</span></div>`).join('');
  return `<div class="v6-note">每次自动存档前都会把上一份完好存档轮转进快照位，共保留最近 <b>5 份</b>（覆盖约最近 75 秒~数分钟的游玩进度，取决于自动存档频率）。回滚后当前进度会丢失，建议先「💾 保存」到存档槽。</div>
  <div class="v6-card"><div class="v6-card-h">自动快照</div>${rows}</div>`;
}

// ---------- 界面与无障碍设置 ----------
export function settingsHtml(st) {
  const haptic = st.haptic ? '开' : '关';
  const scale = st.uiScale || 1;
  return `<div class="v6-card"><div class="v6-card-h">📱 移动端工具栏自定义排序</div>
    <div class="v6-note small">在手机 / 触屏界面底部工具坞：长按任意工具按钮约 0.4 秒进入排序模式（按钮抖动），拖动到目标位置松手即可交换顺序；顺序自动保存。也可以直接拖动调整。</div>
    <div class="v6-inline"><button class="v6-btn" data-act="v6-tb-reset">恢复默认工具栏顺序</button></div></div>
  <div class="v6-card"><div class="v6-card-h">🔍 UI 缩放档位（当前：${scale === 0.9 ? '小' : scale === 1.1 ? '大' : '中'}）</div>
    <div class="v6-inline"><button class="v6-pol${scale === 0.9 ? ' on' : ''}" data-act="v6-uiscale" data-v="0.9">小 90%</button><button class="v6-pol${scale === 1 ? ' on' : ''}" data-act="v6-uiscale" data-v="1">中 100%</button><button class="v6-pol${scale === 1.1 ? ' on' : ''}" data-act="v6-uiscale" data-v="1.1">大 110%</button></div></div>
  <div class="v6-card"><div class="v6-card-h">👁 镜头与触感</div>
    <div class="v6-row"><span>双击 / 双指快速点两下空地回正镜头</span><span>✅ 已启用（双击空地 → 镜头回到城市中心）</span></div>
    <div class="v6-row"><span>按钮触感反馈（navigator.vibrate）</span><span>${haptic} <button class="v6-btn" data-act="v6-haptic">${st.haptic ? '关闭' : '开启'}</button></span></div></div>`;
}

// ---------- v6.5 城市脉动：市民一日生活 / 环岛通行 / 应急避难 / 分享明信片 ----------
export function pulseHtml(s) {
  const v = ensureV6(s);
  const hour = ((((s.day + (s._dayAcc || 0)) / 120) + 0.375) % 1 + 1) % 1 * 24;
  const hh = Math.floor(hour), mm = Math.floor((hour - hh) * 60);
  let phase = '深夜休息', phaseDesc = '街道安静，只有少量夜班与应急车辆', act = 0.08, phaseColor = '#5b6f9a';
  if (hour >= 5.5 && hour < 7) { phase = '清晨苏醒'; phaseDesc = '环卫、通勤早班与晨练居民陆续出门'; act = 0.35; phaseColor = '#8fbf6a'; }
  else if (hour >= 7 && hour < 9) { phase = '早高峰'; phaseDesc = '居民赶往岗位与学校，主干道车流最密集'; act = 1; phaseColor = '#f2a33c'; }
  else if (hour >= 9 && hour < 12) { phase = '上午工作'; phaseDesc = '通勤回落，商业街与办公楼进入营业状态'; act = 0.72; phaseColor = '#45b6d8'; }
  else if (hour >= 12 && hour < 14) { phase = '午间休闲'; phaseDesc = '公园、餐馆与商业街迎来午间客流'; act = 0.6; phaseColor = '#61c9a8'; }
  else if (hour >= 14 && hour < 17) { phase = '下午工作'; phaseDesc = '工业与办公满负荷，货运卡车往返城际高速'; act = 0.7; phaseColor = '#45b6d8'; }
  else if (hour >= 17 && hour < 20) { phase = '晚高峰'; phaseDesc = '下班回家 + 购物休闲，环岛与商圈车流叠加'; act = 0.95; phaseColor = '#ef7b52'; }
  else if (hour >= 20 && hour < 23) { phase = '夜间休闲'; phaseDesc = '夜生活、公园与地标亮灯，车流逐渐减少'; act = 0.48; phaseColor = '#9a7bd1'; }
  const blocks = [
    ['夜间休息 22–06', 33.3, '#46587f'],
    ['清晨 05–07', 8.3, '#8fbf6a'],
    ['早高峰 07–09', 8.3, '#f2a33c'],
    ['日间工作/购物 09–17', 33.3, '#45b6d8'],
    ['晚高峰+休闲 17–22', 20.8, '#ef7b52'],
  ];
  const pop = s.pop || 0, jobs = s.jobsFilled || 0;
  const factories = (s.buildings || []).filter((b) => b.type === 3 && b.powered).length;
  const shops = (s.buildings || []).filter((b) => b.type === 2 && b.powered).length;
  const homes = (s.buildings || []).filter((b) => b.type === 1 && b.powered).length;
  const weatherNames = { clear: '晴朗', rain: '降雨', storm: '暴雨', snow: '降雪', blizzard: '暴风雪', fog: '大雾' };
  const wk = s.weather || (s.env && s.env.weather) || 'clear';
  const evt = s.lastEvent && s.lastEvent.text ? s.lastEvent.text : '';
  const timelineHtml = blocks.map((b) => '<i title="' + b[0] + '" style="flex:' + b[1] + ';background:' + b[2] + '"></i>').join('');
  return '<div class="v6-card"><div class="v6-card-h">🕐 市民一日生活节律（第 ' + (s.day || 0) + ' 天 · ' + String(hh).padStart(2, '0') + ':' + String(mm).padStart(2, '0') + ' · ' + phase + '）</div>'
    + '<div class="v65-timeline">' + timelineHtml + '<b class="v65-now" style="left:' + Math.max(0, Math.min(99, hour / 24 * 100)) + '%"></b></div>'
    + '<div class="v6-row"><span>当前活动强度</span><span style="color:' + phaseColor + '">' + Math.round(act * 100) + '%</span></div>'
    + '<div class="v6-bar"><i style="width:' + Math.round(act * 100) + '%;background:' + phaseColor + '"></i></div>'
    + '<div class="v6-note">' + phaseDesc + '。居民 ' + $(pop) + ' 人 · 在岗 ' + $(jobs) + ' 个 · 住宅 ' + homes + ' 栋 / 商店 ' + shops + ' 家 / 工厂 ' + factories + ' 家。</div></div>'
    + '<div class="v6-card"><div class="v6-card-h">🔄 环岛与交通秩序（v6.5 CS2 风格）</div>'
    + '<div class="v6-row"><span>环岛通行规则</span><span>环外让行环内 · 环内 80% 限速 · 顺时针导流</span></div>'
    + '<div class="v6-row"><span>进口隔离岛 / 让行齿线 / 中央景观树</span><span>✅ 已启用（按接入道路自动生成）</span></div>'
    + '<div class="v6-row"><span>信号灯路口</span><span>' + (v.stats.signal || v.signal || '自动配时') + '（v6 管理面板可调）</span></div>'
    + '<div class="v6-row"><span>公交 / 地铁客流</span><span>覆盖率 ' + pct(v.stats.transitCover ?? 1) + ' · 盲区 ' + (v.stats.blindCells || 0) + ' 格</span></div></div>'
    + '<div class="v6-card"><div class="v6-card-h">🌦 天气与应急避难</div>'
    + '<div class="v6-row"><span>当前天气</span><span>' + (weatherNames[wk] || wk) + ' · 季节 ' + ['冬', '春', '夏', '秋'][Math.floor((((((s.day || 0) % 120) + 120) % 120)) / 30) % 4] + '</span></div>'
    + '<div class="v6-row"><span>灾害预警广播</span><span>' + (evt || '当前无预警，市政广播待命中') + '</span></div>'
    + '<div class="v6-row"><span>应急避难指引</span><span>收到暴雨 / 暴雪 / 地震预警时自动向低洼与主干道居民广播；公园与地标作为就近避难集结点</span></div></div>'
    + '<div class="v6-card"><div class="v6-card-h">📮 明信片与城市分享</div>'
    + '<div class="v6-note small">把当前城市制作成带数据的明信片，或复制分享码给朋友导入同一座城市。</div>'
    + '<div class="v6-inline"><button class="v6-btn pri" data-act="v6-pulse-share">📤 复制城市分享码</button><button class="v6-btn" data-act="v6-pulse-photo">📷 进入拍照模式</button></div></div>';
}

// ---------- v6 系统状态（调试 / 自检用，也是完整信息面板） ----------
export function v6StatsHtml(s) {
  const v = ensureV6(s);
  const r = v.rating || {};
  return `<div class="v6-card"><div class="v6-card-h">v6.0 核心状态</div>
    <div class="v6-row"><span>法令生效（${Object.keys(v.ordinances || {}).length}）：${Object.keys(v.ordinances || {}).join('、') || '无'}</span><span>币值/信用：${creditLabel(v.credit || 650)}（${v.credit}）</span></div>
    <div class="v6-row"><span>街区设置：${v.stats.usedCount || 0} 块（商业 ${v.stats.bizCount || 0} / 绿化 ${v.stats.greenCount || 0}）</span><span>信号：${v.signal} · 翻转单行 ${(v.flipped || []).length} 格</span></div>
    <div class="v6-row"><span>票价 ×${(v.fare ?? 1).toFixed(2)}（票款 ×${v6FareMul(s).toFixed(2)} / 客流 ×${v6RidershipMul(s).toFixed(2)}）· 覆盖率 ${pct(v.stats.transitCover ?? 1)}</span><span>盲区 ${v.stats.blindCells || 0}</span></div>
    <div class="v6-row"><span>债券存续 ${v.bonds.filter((b) => b.left > 0).length} 笔 / 欠款 ¥${$(bondDebt(s))} · 额度 ¥${$(bondLimit(s))}</span><span>出口订单：完成 ${v.stats.exportDone || 0} 单 / 奖金 ¥${$(v.stats.exportReward || 0)}</span></div>
    <div class="v6-row"><span>灾害保险：${v.insurance ? '已投保' : '未投保'} · 累计赔付 ¥${$(v.stats.payout || 0)}</span><span>余震：${v.aftershock ? '第 ' + v.aftershock.day + ' 天' : '无'}</span></div>
    <div class="v6-row"><span>评级：${r.grade || '-'}（${r.score || 0} 分）· 历史 ${v.history.length} 条</span><span>顾问上次评估：第 ${v.advisorDay} 天</span></div>
    <div class="v6-row"><span>路网：${JSON.stringify(v.stats.roadMix || {})}</span></div></div>`;
}