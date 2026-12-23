// v2.8 市长挑战关卡：固定种子起步地图 + 限时目标 + 星级评价
import { N, inBounds, idx, tileOfCell } from './config.js';
import { buildRoad, unlockTile } from './city.js';

export const CHALLENGES = [
  {
    id: 'first400', icon: '🌱', name: '拓荒新城', seed: 20260101, days: 120, money: 30000, reward: 6000,
    goal: { pop: 400 },
    desc: '120 天内让城市人口达到 400 人。',
    hint: '修路 → 划住宅区 → 建电厂和水站（都要紧邻道路）',
  },
  {
    id: 'green', icon: '🌿', name: '绿色宜居城', seed: 20260202, days: 180, money: 45000, reward: 10000,
    goal: { pop: 600, happy: 75, cleanRes: true },
    desc: '180 天内人口 600、满意度 ≥ 75%，且不能有任何重污染住宅（污染 > 55 的住宅地块）。',
    hint: '工业区放在下风向并远离住宅；多建公园、医院和学校',
  },
  {
    id: 'bootstrap', icon: '💰', name: '白手起家', seed: 20260303, days: 150, money: 12000, reward: 9000,
    goal: { pop: 350 }, noLoan: true,
    desc: '150 天内人口达到 350 人；启动资金只有 ¥12,000，且禁止贷款。',
    hint: '路修短一点、先小步发展，别急着上大设施',
  },
  {
    id: 'commute', icon: '🚦', name: '从容通勤', seed: 20260404, days: 180, money: 50000, reward: 12000,
    goal: { pop: 700, maxCong: 0.5 },
    desc: '180 天内人口 700，且月末结算时高峰拥堵度 ≤ 50%。',
    hint: '修公交线路 / 地铁，或用高架分流主干道',
  },
];

export const CHALLENGE_KEY = 'skylines-challenges';

export function getChallenge(id) { return CHALLENGES.find((c) => c.id === id) || null; }

export function loadChallengeRecords() {
  try {
    const o = JSON.parse(localStorage.getItem(CHALLENGE_KEY) || '{}');
    return o && typeof o === 'object' ? o : {};
  } catch (_) { return {}; }
}

export function saveChallengeRecord(id, stars, day) {
  const r = loadChallengeRecords();
  const prev = r[id];
  if (!prev || stars > prev.stars || (stars === prev.stars && day < prev.day)) {
    r[id] = { stars, day, at: Date.now() };
    try { localStorage.setItem(CHALLENGE_KEY, JSON.stringify(r)); } catch (_) {}
  }
  return r;
}

// 星级：用时 ≤ 60% 期限 ⭐⭐⭐，≤ 85% ⭐⭐，否则 ⭐
export function starsFor(ch, elapsedDays) {
  const frac = elapsedDays / Math.max(1, ch.days);
  return frac <= 0.6 ? 3 : frac <= 0.85 ? 2 : 1;
}

// 固定种子起步地图：同一条挑战每次重开布局完全一致（东西十字 + 种子决定方向的支路环）
export function buildChallengeStart(s, ch) {
  let seed = ch.seed >>> 0;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  const cx = 250, cz = 250;
  s.money = 99999999;
  const put = (x, z) => {
    if (!inBounds(x, z)) return;
    const tid = tileOfCell(x, z);
    if (!s.unlocked[tid]) unlockTile(s, tid);
    if (!s.roads[idx(x, z)]) buildRoad(s, x, z, 1);
  };
  const ewLen = 8 + Math.floor(rnd() * 4);            // 东西主干 8~11 格
  const nsLen = 6 + Math.floor(rnd() * 3);            // 南北支路 6~8 格
  for (let x = cx - (ewLen >> 1); x <= cx + ((ewLen + 1) >> 1); x++) put(x, cz);
  for (let z = cz - (nsLen >> 1); z <= cz + ((nsLen + 1) >> 1); z++) put(cx, z);
  const dir = rnd() < 0.5 ? -1 : 1;
  const off = 3, bl = 5 + Math.floor(rnd() * 4);      // 平行支路离主干 3 格、长 5~8 格
  for (let x = cx; dir > 0 ? x <= cx + bl : x >= cx - bl; x += dir) put(x, cz + off);
  const bx = cx + dir * bl;
  for (let z = cz; z <= cz + off; z++) put(bx, z);
  return s;
}

// 挑战进度判定：返回 { all, items:[{label, ok, val}], daysLeft }
export function evalChallenge(s, ch) {
  const c = s.challenge;
  const day0 = c ? c.startDay : 0;
  const elapsed = Math.max(0, (s.day || 0) - day0);
  const daysLeft = Math.max(0, ch.days - elapsed);
  const g = ch.goal || {};
  const items = [];
  let all = true;
  {
    const ok = (s.pop || 0) >= (g.pop || 0);
    items.push({ key: 'pop', label: `人口 ${Math.round(s.pop || 0)}/${g.pop}`, ok });
    if (!ok) all = false;
  }
  if (g.happy !== undefined) {
    const ok = (s.happiness || 0) >= g.happy;
    items.push({ key: 'happy', label: `满意度 ${s.happiness || 0}%/${g.happy}%`, ok });
    if (!ok) all = false;
  }
  if (g.cleanRes) {
    let n = 0;
    for (const b of s.buildings) if (b.type === 1 && s.poll && s.poll[b.z * N + b.x] > 55) n++;
    const ok = n === 0;
    items.push({ key: 'clean', label: ok ? '住宅无重污染' : `重污染住宅 ${n} 栋`, ok });
    if (!ok) all = false;
  }
  if (g.maxCong !== undefined) {
    const cong = Math.min(1, (s.congestionBase || 0) * 1.15);
    const ok = cong <= g.maxCong;
    items.push({ key: 'cong', label: `拥堵 ${Math.round(cong * 100)}% ≤ ${Math.round(g.maxCong * 100)}%`, ok });
    if (!ok) all = false;
  }
  if (ch.noLoan) {
    const loan = (s.loan && s.loan.amount) || 0;
    const ok = loan <= 0;
    items.push({ key: 'loan', label: ok ? '无贷款' : `有贷款 ¥${Math.round(loan).toLocaleString('zh-CN')}`, ok });
    if (!ok) all = false;
  }
  return { all, items, daysLeft, elapsed };
}