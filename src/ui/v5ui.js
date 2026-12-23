// v5.0 UI 渲染与数据导出（纯 HTML 字符串 / CSV，由 main.js 注入 #v5-body 并通过事件委托响应）
import { PLANT_SPECS, IND_SPECS } from '../core/config.js';
import { etcOn, ETC_COST, recoveryInfo, dailyChallenge, todayKey, loadDailyRecord, makeShareCode, normalizeCustom, CUSTOM_DEFAULT } from '../core/expansion.js';

const fmt = (n) => Math.round(n || 0).toLocaleString('zh-CN');
const pct = (v) => `${Math.round((v || 0) * 100)}%`;

export function cityDataHtml(s) {
  const raw = s.raw || { prod: 0, need: 0, ratio: 1, stock: 0, shortage: false };
  const cm = s.commute || { minutes: s.commuteAvgMin || 0, car: 0, bus: 0, metro: 0, walk: 0, pathCells: 0, parks: 0 };
  const tr = s.tourism || { visitors: 0, landmarks: 0, parks: 0, shops: 0, boost: 0 };
  const soc = s.society || { kids: 0, working: 0, elderly: 0, eduRatio: 0, schoolCap: 0, eduCapRatio: 0 };
  const w = s.envWater || { lvl: 0, drought: 0, supplyF: 1, sewOver: 0 };
  const rail = s.rail || { stations: 0, routes: [], open: false, connected: false };
  const rec = recoveryInfo(s);
  const wx = s.wx || { icon: '☀️', label: '晴', temp: 0 };
  const rows = [];
  rows.push(`<div class="v5-sec"><h4>🌤 今日天气与城市状态</h4>
    <div class="v5-grid">
      <div><b>${wx.icon} ${wx.label}</b><small>${wx.temp}℃ · 车速系数 ×${(s.weatherSlow || 1).toFixed(2)}</small></div>
      <div><b>📍 恢复期</b><small>${rec.active ? `还剩 ${rec.daysLeft} 天（限速 / 减速修复）` : '无'}</small></div>
      <div><b>💧 水位 / 旱情</b><small>水位 ${(w.lvl || 0).toFixed(2)} · 抽水效率 ${pct(w.supplyF)} · 旱情 ${pct(w.drought)}</small></div>
      <div><b>♻️ 污水负荷</b><small>${w.sewOver > 0.05 ? `超载 ${pct(w.sewOver)}（河流变色 · 地价下降）` : '正常'}</small></div>
      <div><b>🚗 交通事故</b><small>${(s.accidents || []).length} 起占道</small></div>
      <div><b>🔥 在燃火灾</b><small>${(s.fires || []).length} 处</small></div>
    </div></div>`);
  rows.push(`<div class="v5-sec"><h4>🏭 原料产业链</h4>
    <div class="v5-bar"><i style="width:${Math.min(100, Math.round(raw.ratio * 100))}%;background:${raw.shortage ? '#e0603a' : '#3fb27f'}"></i></div>
    <p>原料日产量 <b>${fmt(raw.prod)}</b> / 本地工厂需求 <b>${fmt(raw.need)}</b> · 库存 <b>${fmt(raw.stock)}</b> · 工厂开工率 <b>${Math.round(raw.ratio * 100)}%</b>${raw.shortage ? ' <span class="v5-warn">⚠ 缺原料减产中：多划农业 / 林业 / 矿业 / 石油区</span>' : ''}</p>
    <small>农业 / 林业 / 矿业 / 石油产出原料 → 综合工厂（初始工业区）加工；原料不足时工厂减产（最低 50% 产出）。</small></div>`);
  rows.push(`<div class="v5-sec"><h4>🚌 通勤与出行分担</h4>
    <div class="v5-grid">
      <div><b>${cm.minutes} 分钟</b><small>平均单程通勤</small></div>
      <div><b>🚗 ${cm.car}%</b><small>小汽车（${cm.carMin} 分钟）</small></div>
      <div><b>🚌 ${cm.bus}%</b><small>公交（${cm.busMin} 分钟）</small></div>
      <div><b>🚇 ${cm.metro}%</b><small>地铁（${cm.metroMin} 分钟）</small></div>
      <div><b>🚶 ${cm.walk}%</b><small>步行 / 骑行（${cm.walkMin} 分钟）</small></div>
      <div><b>🛤 ${cm.pathCells || 0} 格</b><small>步行 / 骑行道 · 公园覆盖 ${cm.parks || 0}%</small></div>
    </div></div>`);
  rows.push(`<div class="v5-sec"><h4>🏛 地标联动旅游</h4>
    <p>游客 <b>${fmt(tr.visitors)}</b> 人 · 地标 ${tr.landmarks} 座 · 公园 ${tr.parks} 处 · 地标周边商业街 ${tr.shops} 家 → 商业税加成 <b>+${Math.round((tr.boost || 0) * 100)}%</b></p>
    <small>游客目的地 = 地标 + 公园 + 地标 10 格内商业街；开通「夜景灯光」政策再 +20% 游客。</small></div>`);
  rows.push(`<div class="v5-sec"><h4>👨‍👩‍👧 人口结构与教育</h4>
    <div class="v5-grid">
      <div><b>${fmt(soc.kids)}</b><small>少儿（18%）</small></div>
      <div><b>${fmt(soc.working)}</b><small>劳动年龄</small></div>
      <div><b>${fmt(soc.elderly)}</b><small>老年（20%）</small></div>
      <div><b>${pct(soc.eduRatio)}</b><small>受教育劳动力 · 办公 / 工业税 ×${(1 + (s.eduRatio || 0) * 0.12).toFixed(2)}</small></div>
      <div><b>${fmt(soc.schoolCap)}</b><small>学位数（已用 ${pct(soc.eduCapRatio)}）</small></div>
      <div><b>${(s.ach || []).length}</b><small>已解锁成就</small></div>
    </div></div>`);
  rows.push(`<div class="v5-sec"><h4>🚂 货运铁路与 ETC</h4>
    <p>货运站 <b>${rail.stations}</b> 座 · 班列线路 <b>${rail.routes ? rail.routes.length : 0}</b> 条 ${rail.open ? '<span class="v5-ok">已开通</span>' : '<small>（两座货运站相距 10~140 格自动开通）</small>'}</p>
    <p>城际收费站：<b>${(s.policies && s.policies.extToll) ? '已开启' : '未开启'}</b> · ETC 车道：<b>${etcOn(s) ? '已升级（边贸 +8%，排队 −72%）' : '未升级'}</b></p>
    ${(s.policies && s.policies.extToll) && !etcOn(s) ? `<button class="v5-btn" data-act="etc">🎫 升级 ETC 车道（¥${fmt(ETC_COST)}）</button>` : ''}
    <small>收费站开启后：边贸 +55%，但入口排队会加剧拥堵；ETC 可大幅缓解排队。</small></div>`);
  return rows.join('');
}

export function dailyHtml(s) {
  const ch = dailyChallenge(todayKey());
  const rec = loadDailyRecord(todayKey());
  const goal = ch.goal.pop;
  const prog = Math.min(100, Math.round(((s.pop || 0) / goal) * 100));
  return `<div class="v5-sec"><h4>📅 每日挑战 · ${ch.date}</h4>
    <p>${ch.desc}</p>
    <p>今日种子 <b>${ch.seed}</b> · 目标人口 <b>${goal}</b> · 开局资金 <b>¥${fmt(ch.money)}</b> · 当前人口 <b>${fmt(s.pop || 0)}</b>（${prog}%）</p>
    ${rec ? `<p class="v5-ok">🏅 今日已通关：${rec.pop} 人 / 第 ${rec.day} 天，分享码 <code>${rec.code || ''}</code></p>` : `<button class="v5-btn" data-act="daily-start">▶ 开始今日挑战（固定种子地图）</button>`}
    <button class="v5-btn v5-ghost" data-act="share-card">🖼 生成成绩卡 / 分享码</button>
    <div id="v5-share-out"></div></div>`;
}

export function shareCardHtml(s) {
  const code = makeShareCode({ date: todayKey(), pop: s.pop || 0, day: s.day || 0, happy: s.happiness || 0, stars: (s.challenge && s.challenge.stars) || 0 });
  return `<div class="v5-share"><canvas id="v5-share-cv" width="640" height="360"></canvas><p>分享码：<code>${code}</code></p><button class="v5-btn" data-act="share-dl">⬇ 下载成绩卡 PNG</button></div>`;
}

export function customHtml(s) {
  const c = normalizeCustom(s.custom || CUSTOM_DEFAULT);
  const ng = s.ngPlus ? '（已继承新游戏+ 加成）' : '';
  return `<div class="v5-sec"><h4>🎛 自定义难度（新游戏生效）</h4>
    <div class="v5-form">
      <label>初始资金 <input type="number" id="v5-c-money" min="10000" max="2000000" step="5000" value="${c.money}" /></label>
      <label>灾害频率 × <input type="number" id="v5-c-event" min="0.2" max="3" step="0.1" value="${c.eventMul}" /></label>
      <label>需求强度 × <input type="number" id="v5-c-demand" min="0.5" max="2" step="0.05" value="${c.demandMul}" /></label>
      <label>税率倍率 × <input type="number" id="v5-c-tax" min="0.6" max="1.6" step="0.05" value="${c.taxMul}" /></label>
      <label>地图种子 <input type="number" id="v5-c-seed" min="0" max="2000000000" step="1" value="${c.seed}" /></label>
    </div>
    <button class="v5-btn" data-act="custom-start">🔄 以自定义难度开始新游戏</button>
    <div class="v5-sec v5-inner"><h4>🌟 新游戏+ ${ng}</h4>
      <p>继承已解锁成就：当前 ${(s.ach || []).length} 项，通关挑战 ${s.challenge && s.challenge.done ? 1 : 0} 次 → 新游戏额外启动资金 <b>¥${fmt(30000 + Math.min(90000, (s.ach || []).length * 6000 + ((s.challenge && s.challenge.done) ? 20000 : 0)))}</b></p>
      <button class="v5-btn v5-ghost" data-act="ngplus">🌟 新游戏+（保留成就，带额外资金开新图）</button>
    </div></div>`;
}

export const KEY_ACTIONS = [
  ['road', '道路工具', 'KeyR'], ['bulldoze', '推土机', 'KeyB'], ['zone1', '住宅区', 'Digit1'], ['zone2', '商业区', 'Digit2'],
  ['zone3', '工业区', 'Digit3'], ['zone4', '办公区', 'Digit4'], ['landmark', '地标工具', 'KeyL'], ['busroute', '公交线路', 'KeyU'],
  ['terrain', '地形工具', 'KeyG'], ['expand', '扩地工具', 'KeyY'], ['photo', '照片模式', 'KeyP'], ['pause', '暂停 / 继续', 'Space'],
  ['undo', '撤销', 'Ctrl+KeyZ'], ['home', '回城', 'Home'], ['cam', '切换电影镜头', 'KeyC'],
];
export function keybindHtml(binds) {
  const rows = KEY_ACTIONS.map(([id, label, def]) => {
    const cur = (binds && binds[id]) || def;
    return `<label class="v5-keyrow"><span>${label}</span><input data-key-id="${id}" data-def="${def}" readonly value="${cur}" /><em>默认 ${def}</em></label>`;
  }).join('');
  return `<div class="v5-sec"><h4>⌨ 自定义快捷键（点击输入框后按下新按键；自动检查冲突）</h4>
    <div class="v5-keys">${rows}</div>
    <p id="v5-key-msg" class="v5-warn"></p>
    <button class="v5-btn v5-ghost" data-act="keys-reset">↺ 恢复默认键位</button></div>`;
}

// 月度数据导出 CSV（Excel 可直接打开，带 BOM）
export function toCsv(s) {
  const L = s.ledger || [];
  const head = ['day', 'month', 'income', 'expense', 'net', 'money', 'pop', 'happy', 'congestion'];
  const lines = [head.join(',')];
  for (const r of L) lines.push([r.day, Math.floor(r.day / 30) + 1, r.income, r.expense, r.net, r.money, r.pop, r.happy, r.cong].join(','));
  const b = s.budget || {};
  lines.push('');
  lines.push('budget_day,inc_res,inc_com,inc_office,inc_ind,inc_export,inc_tour,inc_metro,inc_bus,inc_ext,inc_rail,exp_road,exp_build,exp_plant,exp_policy,exp_loan,exp_bus');
  lines.push([s.day, b.incRes, b.incCom, b.incOffice, b.incInd, b.incExport, b.incTour, b.incMetro, b.incBus, b.incExt, b.incRail, b.expRoad, b.expBuild, b.expPlant, b.expPolicy, b.expLoan, b.expBus].join(','));
  lines.push('');
  lines.push('metric,value');
  const raw = s.raw || {}; const cm = s.commute || {}; const tr = s.tourism || {}; const soc = s.society || {};
  const metrics = [
    ['pop', Math.round(s.pop || 0)], ['happiness', s.happiness || 0], ['congestion', +(s.congestionBase || 0).toFixed(3)],
    ['pollution', (s.env && s.env.poll) || 0], ['noise', (s.env && s.env.noise) || 0], ['land_value', (s.env && s.env.land) || 0],
    ['unemployment', +(s.unemployment || 0).toFixed(3)], ['commute_min', cm.minutes || 0], ['mode_car_pct', cm.car || 0],
    ['mode_bus_pct', cm.bus || 0], ['mode_metro_pct', cm.metro || 0], ['mode_walk_pct', cm.walk || 0],
    ['raw_prod', raw.prod || 0], ['raw_need', raw.need || 0], ['raw_ratio', raw.ratio || 1], ['tourists', tr.visitors || 0],
    ['edu_ratio', +(soc.eduRatio || 0).toFixed(3)], ['water_level', +(s.waterLvl || 0).toFixed(2)], ['sewage_over', +(s.sewOver || 0).toFixed(2)],
    ['weather', (s.wx && s.wx.kind) || s.weather || ''], ['accidents', (s.accidents || []).length],
  ];
  for (const [k, v] of metrics) lines.push(`${k},${v}`);
  return '\ufeff' + lines.join('\r\n');
}

export function indSpecName(id) { return (IND_SPECS[id] || IND_SPECS[0]).name; }
export function plantName(spec) { return (PLANT_SPECS[spec] || {}).name || spec; }