// 成就系统（v2.4）：在新手 7 步引导之后接续长期目标，达成自动发奖励并弹出提示；存档记录在 s.ach
import { PLANT_SPECS } from './config.js';

const hasKind = (s, k) => (s.plants || []).some((p) => PLANT_SPECS[p.spec] && PLANT_SPECS[p.spec].kind === k);

export const ACHIEVEMENTS = [
  { id: 'a_road', icon: '🛣️', name: '第一铲', desc: '道路达到 30 格', reward: 1000, check: (s) => (s.roadCount || 0) >= 30 },
  { id: 'a_park', icon: '🌳', name: '绿意城市', desc: '建成第一座公园', reward: 2000, check: (s) => hasKind(s, 'park') },
  { id: 'a_bus', icon: '🚌', name: '公交先行', desc: '建成第一座公交场站', reward: 3000, check: (s) => hasKind(s, 'bus') },
  { id: 'a_office', icon: '🏢', name: '白领之城', desc: '规划办公区长出第一栋写字楼', reward: 3000, check: (s) => (s.buildings || []).some((b) => b.type === 4) },
  { id: 'a_metro', icon: '🚇', name: '地下动脉', desc: '开通第一条地铁线（两座地铁站相距 10~46 格）', reward: 5000, check: (s) => (s.metroRoutes || []).length >= 1 },
  { id: 'a_ferry', icon: '⛴️', name: '水上巴士', desc: '开通第一条渡轮航线', reward: 4000, check: (s) => (s.ferryRoutes || []).length >= 1 },
  { id: 'a_landmark', icon: '🗼', name: '城市名片', desc: '建成第一座地标', reward: 6000, check: (s) => hasKind(s, 'landmark') },
  { id: 'a_pop1k', icon: '🏘️', name: '千人之城', desc: '人口达到 1,000', reward: 5000, check: (s) => (s.maxPop || 0) >= 1000 },
  { id: 'a_pop5k', icon: '🌆', name: '五千人都会', desc: '人口达到 5,000', reward: 20000, check: (s) => (s.maxPop || 0) >= 5000 },
  { id: 'a_noloan', icon: '💰', name: '零负债经营', desc: '连续 3 个月结算时没有贷款且当月净收支为正', reward: 6000, check: (s) => { const l = s.ledger || []; return l.length >= 3 && !((s.loan && s.loan.amount) > 0) && l.slice(-3).every((r) => (r.net || 0) >= 0); } },
  { id: 'a_happy', icon: '😊', name: '幸福之城', desc: '人口 ≥ 300 且满意度达到 90%', reward: 6000, check: (s) => (s.pop || 0) >= 300 && (s.happiness || 0) >= 90 },
  { id: 'a_terrain', icon: '⛰️', name: '移山填湖', desc: '地形改造累计 20 次', reward: 3000, check: (s) => (s.terraCount || 0) >= 20 },
  { id: 'a_year', icon: '🔄', name: '四季轮转', desc: '城市度过完整的一年（360 天）', reward: 8000, check: (s) => (s.day || 0) >= 360 },
  // v4.0：对外联系 / 货运 / 访客
  { id: 'a_ext', icon: '🌉', name: '接上高速', desc: '把城市道路接到城际高速上，打通外部城市', reward: 4000, check: (s) => !!(s.external && s.external.connected) },
  { id: 'a_trade', icon: '🚛', name: '边贸繁荣', desc: '月度边贸收入达到 ¥3,000', reward: 6000, check: (s) => ((s.budget && s.budget.incExt) || 0) >= 3000 },
  { id: 'a_visitors', icon: '🧳', name: '城外来客', desc: '同一时刻有 20 辆城外通勤 / 游客车在你城里行驶', reward: 5000, check: (s) => (s.extVisitorsPeak || 0) >= 20 },
  { id: 'a_cargo', icon: '📦', name: '物畅其流', desc: '货运卡车累计送达 40 次货物', reward: 4000, check: (s) => (s.cargoDelivered || 0) >= 40 },
];

export function achState(s) {
  if (!s.ach) s.ach = [];
  return { done: s.ach, total: ACHIEVEMENTS.length };
}

// 每日结算后调用：解锁新成就并发放奖励。返回新解锁列表。
export function updateAchievements(s) {
  if (!s.ach) s.ach = [];
  const newly = [];
  for (const a of ACHIEVEMENTS) {
    if (s.ach.includes(a.id)) continue;
    let ok = false;
    try { ok = !!a.check(s); } catch (_) { ok = false; }
    if (!ok) continue;
    s.ach.push(a.id);
    s.money += a.reward;
    newly.push(a);
  }
  if (newly.length) {
    const last = newly[newly.length - 1];
    const tot = newly.reduce((x, a) => x + a.reward, 0);
    s.lastEvent = { day: s.day, text: `🏅 成就解锁：${last.icon} ${last.name}（奖励 ¥${tot.toLocaleString('zh-CN')}，共 ${s.ach.length}/${ACHIEVEMENTS.length} 个成就）` };
    s.lastEventKind = 'ach';
  }
  return newly;
}