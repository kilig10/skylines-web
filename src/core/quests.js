// 新手引导（v1.8）：一条可勾选的任务链，完成后自动发放奖励。检查在每日结算后调用。
import { PLANT_SPECS } from './config.js';

export const QUESTS = [
  { id: 'road', icon: '🛣️', title: '修第一条路', desc: '选底部「道路」，在地面拖一段路', reward: 800, tool: 'road', check: (s) => (s.roadCount || 0) >= 1 },
  { id: 'power', icon: '⚡', title: '建一座电厂', desc: '选「电力」建一座燃气电厂（紧挨道路）', reward: 1500, tool: 'power', check: (s) => (s.plants || []).some((p) => PLANT_SPECS[p.spec] && PLANT_SPECS[p.spec].kind === 'power') },
  { id: 'water', icon: '💧', title: '建一座水站', desc: '选「供水」建小型水站（要建在河边 3 格内）', reward: 1500, tool: 'water', check: (s) => (s.plants || []).some((p) => PLANT_SPECS[p.spec] && PLANT_SPECS[p.spec].kind === 'water') },
  { id: 'home', icon: '🏠', title: '规划住宅区', desc: '选「住宅」在通电通水的路边划区，等它长出第一栋楼', reward: 1200, tool: 'zone1', check: (s) => (s.buildings || []).some((b) => b.type === 1) },
  { id: 'jobs', icon: '🏬', title: '规划商业区', desc: '再划一片商业区，让居民有地方上班和消费', reward: 1500, tool: 'zone2', check: (s) => (s.buildings || []).some((b) => b.type === 2) },
  { id: 'month', icon: '📊', title: '等一次月度结算', desc: '让时间跑到月底，看看财政月报', reward: 2500, check: (s) => (s.ledger && s.ledger.length >= 1) },
  { id: 'village', icon: '🏆', title: '人口达到 150', desc: '把城市发展到「小村庄」级别', reward: 4000, check: (s) => (s.maxPop || 0) >= 150 },
  // v4.0：对外联系任务链
  { id: 'highway', icon: '🛣', title: '直通城外', desc: '用「道路」接到城西 / 城北城际高速的任何一格，打通外部城市（地图边缘有橙色箭头指引）', reward: 3500, check: (s) => !!(s.external && s.external.connected) },
  { id: 'cargo', icon: '🚚', title: '物畅其流', desc: '让货运卡车完成 5 次工厂 → 商店送货（工业区与商业区之间要有连通道路）', reward: 3000, check: (s) => (s.cargoDelivered || 0) >= 5 },
  { id: 'tourism', icon: '🚌', title: '远方来客', desc: '人口达到 650，外部城市进入「旅游」阶段（旅游大巴与外来游客进城）', reward: 5000, check: (s) => (s.maxPop || 0) >= 650 && !!(s.external && s.external.connected) },
  // v5.0：对外经贸进阶链（接高速 → 看边贸收入 → 开启收费站 → 升级 ETC）
  { id: 'extinc', icon: '💱', title: '边贸第一桶金', desc: '高速打通后，等一次月度结算看到「边贸收入」入账（月报里有边贸一行）', reward: 3000, check: (s) => !!(s.budget && (s.budget.incExt || 0) > 0) || ((s.extMonthShown || 0) > 0) },
  { id: 'toll', icon: '🎫', title: '设卡收费', desc: '在「☰ 菜单 → 政策」里开启「城际收费站」，边贸收入 +55%', reward: 4500, check: (s) => !!(s.external && s.external.connected && s.policies && s.policies.extToll) },
  { id: 'etc', icon: '🛣', title: '不停车收费', desc: '在「☰ 菜单 → 政策 → 升级 ETC 车道」（或菜单按钮 🎫 ETC 车道）升级 ETC，缓解收费站排队', reward: 5500, check: (s) => !!(s.v5flags && s.v5flags.etc) },
];

export function questState(s) {
  if (!s.quests) s.quests = [];
  const done = new Set(s.quests);
  const current = QUESTS.find((q) => !done.has(q.id)) || null;
  return { done: s.quests, current, allDone: !current, total: QUESTS.length, hidden: !!s.questHidden };
}

// 每日结算后调用：把满足条件的任务标为完成并发奖励。返回本次新完成的任务列表。
export function updateQuests(s) {
  if (!s.quests) s.quests = [];
  const newly = [];
  for (const q of QUESTS) {
    if (s.quests.includes(q.id)) continue;
    let ok = false;
    try { ok = !!q.check(s); } catch (_) { ok = false; }
    if (!ok) continue;
    s.quests.push(q.id);
    s.money += q.reward;
    newly.push(q);
  }
  if (newly.length) {
    const last = newly[newly.length - 1];
    const all = QUESTS.every((q) => s.quests.includes(q.id));
    const tot = newly.reduce((a, q) => a + q.reward, 0);
    s.lastEvent = { day: s.day, text: all ? `🎉 新手引导全部完成！奖励 ¥${tot}` : `🎯 任务完成：${last.title}（+¥${tot}）` };
    s.lastEventKind = 'quest';
  }
  return newly;
}