// 随机事件与挑战（v1.8）：热浪 / 暴雨内涝 / 流感 / 暴雪 / 节日庆典
// 每个事件持续若干天，通过 s.powerMul / s.trafficMul 影响模拟（city.js / traffic.js 读取），
// 满意度与财政收入影响在 sim.js 里结算。
import { CELL, WORLD, waterDepth, diffOf } from './config.js';

export const EVENTS = {
  heatwave: { name: '热浪', icon: '🌡️', days: 4, color: '#ff8a3d', desc: '空调负荷飙升：用电需求 +25%，居民满意度 −4', seasons: [2] },
  rainstorm: { name: '暴雨内涝', icon: '🌧️', days: 3, color: '#4aa3ff', desc: '强降雨持续：低洼临河建筑有被淹风险，满意度 −3', seasons: [2] },
  flu: { name: '流感', icon: '🤒', days: 5, color: '#b06ad6', desc: '医疗覆盖率不足 55% 时居民会离开城市，满意度 −5', seasons: [1, 3] },
  blizzard: { name: '暴雪寒潮', icon: '❄️', days: 3, color: '#7fd3ff', desc: '道路结冰难行：车流拥堵 +30%，取暖用电 +15%，满意度 −3', seasons: [3] },
  festival: { name: '城市庆典', icon: '🎉', days: 2, color: '#f2c14e', desc: '全城欢庆：满意度 +8，当月财政收入 +8%，车流 +15%', seasons: [2] },
  quake: { name: '轻微地震', icon: '🌋', days: 2, color: '#e0603a', desc: '局部道路受损减速、满意度 −4，消防与医疗压力上升（开启「抗震设防」政策可大幅减轻）', seasons: [0, 1, 2, 3] },
  // v2.4：流域洪水——与地形改造联动，低洼临水建筑更危险；水位上涨可从画面看到
  flood: { name: '流域洪水', icon: '🌊', days: 3, color: '#2e86ff', desc: '水位上涨淹没低洼：临河低洼建筑有被淹风险、车流减速、满意度 −4', seasons: [1, 2] },
};

export const EVENT_KEYS = Object.keys(EVENTS);

export function seasonOfDay(day) {
  return Math.floor((((day % 120) + 120) % 120) / 30) % 4;
}

export function hasEvent(s, type) {
  return !!(s.activeEvents && s.activeEvents.some((e) => e.type === type));
}

export function activeEvents(s) {
  return s.activeEvents || [];
}

// 每天开头调用（sim.onDay）：过期 → 尝试触发 → 计算全局倍率并写回 s
export function tickEvents(s) {
  if (!s.activeEvents) s.activeEvents = [];
  if (s.eventCooldown === undefined) s.eventCooldown = 0;
  const before = s.activeEvents.length;
  s.activeEvents = s.activeEvents.filter((e) => e.until > s.day);
  if (s.activeEvents.length < before) {
    // 有事件结束（不覆盖其他提示）
    if (!s.lastEvent || s.lastEvent.day !== s.day) s.lastEvent = { day: s.day, text: '📭 突发事件已结束，城市恢复常态' };
  }
  if (s.eventCooldown > 0) s.eventCooldown--;
  // 触发条件：开局 25 天后、人口 ≥ 80、没有进行中的事件、冷却结束
  // v2.9：难度影响事件触发概率与冷却（轻松更少更疏，硬核更多更密）
  const evMul = diffOf(s).event || 1;
  if (!s.activeEvents.length && s.eventCooldown <= 0 && s.day >= 25 && (s.maxPop || 0) >= 80 && Math.random() < 0.016 * evMul) {
    const season = seasonOfDay(s.day);
    const pool = EVENT_KEYS.filter((k) => EVENTS[k].seasons.includes(season) && k !== s.lastEventType);
    if (pool.length) {
      const type = pool[Math.floor(Math.random() * pool.length)];
      const def = EVENTS[type];
      s.activeEvents.push({ type, start: s.day, until: s.day + def.days });
      s.eventCooldown = Math.round((16 + Math.floor(Math.random() * 10)) * (evMul > 1 ? 0.72 : evMul < 1 ? 1.35 : 1));
      s.lastEventType = type;
      s.lastEvent = { day: s.day, text: `${def.icon} 突发事件：${def.name}（持续 ${def.days} 天）${def.desc}`, event: true };
      s.lastEventKind = 'event';
    }
  }
  let powerMul = 1, trafficMul = 1, hap = 0, incomeMul = 1;
  const qp = !!(s.policies && s.policies.quakeProof); // v2.4 抗震设防政策
  for (const e of s.activeEvents) {
    switch (e.type) {
      case 'heatwave': powerMul *= 1.25; hap -= 4; break;
      case 'rainstorm': hap -= 3; incomeMul *= 0.96; break;
      case 'flu': hap -= 5; break;
      case 'blizzard': powerMul *= 1.15; trafficMul *= 1.3; hap -= 3; break;
      case 'festival': hap += 8; trafficMul *= 1.15; incomeMul *= 1.08; break;
      case 'quake': trafficMul *= qp ? 1.06 : 1.2; hap -= qp ? 2 : 4; break;
      case 'flood': trafficMul *= 1.1; hap -= 4; incomeMul *= 0.96; break;
    }
  }
  s.powerMul = powerMul;
  s.trafficMul = trafficMul;
  s.eventHap = hap;
  s._eventIncomeMul = incomeMul;
  // v2.4：洪水水位（供渲染层抬升水面 / 显示）
  s.floodLvl = hasEvent(s, 'flood') ? 1 : hasEvent(s, 'rainstorm') ? 0.5 : 0;
  // 没有进行中的事件时重置应急拨款记录
  if (!s.activeEvents.length) s.reliefFor = -1;
  return { hap, powerMul, trafficMul, incomeMul };
}

// v2.4：应急拨款——每次突发事件期间可领取一次，金额随人口增长
export function claimRelief(s) {
  const ev = (s.activeEvents || [])[0];
  if (!ev) return '当前没有灾害 / 突发事件，无需应急拨款';
  if (s.reliefFor === ev.start) return '本次事件的应急拨款已经领取过了';
  s.reliefFor = ev.start;
  const amt = 12000 + Math.min(18000, Math.round((s.pop || 0) * 4));
  s.money += amt;
  const def = EVENTS[ev.type] || { name: ev.type };
  s.lastEvent = { day: s.day, text: `🚨 应急拨款 ¥${amt.toLocaleString('zh-CN')} 已到账（${def.name}应急救灾）` };
  return { ok: true, amt };
}

// 暴雨内涝：临河 1 格内的建筑可能被淹（返回被淹建筑 key 列表，由调用方处理）
export function floodCheck(s) {
  const flood = hasEvent(s, 'flood');
  if (!hasEvent(s, 'rainstorm') && !flood) return 0;
  const qp = !!(s.policies && s.policies.quakeProof);
  const chance = (flood ? 0.12 : 0.14) * (qp ? 0.5 : 1) * diffOf(s).event;
  let lost = 0;
  const nearRiver = (x, z) => {
    const wx = (x + 0.5) * CELL - WORLD / 2, wz = (z + 0.5) * CELL - WORLD / 2;
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]]) {
      if (waterDepth(wx + dx * CELL, wz + dz * CELL) > 0.35) return true; // 临河或临湖的低洼建筑
    }
    return false;
  };
  for (const b of s.buildings) {
    if (!nearRiver(b.x, b.z)) continue;
    if (Math.random() < chance) { b._flooded = true; lost++; }
  }
  return lost;
}