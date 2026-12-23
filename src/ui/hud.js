import { getDate } from '../core/sim.js';
import { rushFactor, hourOf } from '../core/traffic.js';
import { MILESTONES, N, DIFFICULTY, diffOf, cvdHex } from '../core/config.js';
import { QUESTS, questState } from '../core/quests.js';
import { EVENTS, activeEvents } from '../core/events.js';
import { ACHIEVEMENTS, achState } from '../core/achievements.js';
import { SLOTS, listSlots } from '../core/save.js';
import { CHALLENGES, getChallenge, loadChallengeRecords, evalChallenge } from '../core/challenge.js';
import { isMobileUI } from './uimode.js';
import { extStage, EXT_STAGE_NAMES } from '../core/freight.js';

const $ = (id) => document.getElementById(id);
const SEASON_NAME = { 12: '冬', 1: '冬', 2: '冬', 3: '春', 4: '春', 5: '春', 6: '夏', 7: '夏', 8: '夏', 9: '秋', 10: '秋', 11: '秋' };
const p2 = (n) => String(n).padStart(2, '0');

function tierOf(pop) {
  let name = '拓荒营地';
  for (const m of MILESTONES) if (pop >= m.pop) name = m.name;
  return name;
}
function nextMilestone(pop) {
  for (const m of MILESTONES) if (pop < m.pop) return m;
  return null;
}
const fmtY = (n) => {
  const v = Math.round(n);
  const s = Math.abs(v).toLocaleString('zh-CN');
  return (v < 0 ? '-¥' : '¥') + s;
};

export function createHud({ onTax, onDataView, onQuality, onMute, onPhoto, onUndo, onReport, onSlotSave, onSlotLoad, onSlotDelete, onQuestHide, onFpsCap, onPolicy, onLoan, onRelief, onShare, onShareImport, onJam, onOneWay, onGrowFix, onInfoClose, onBudget, onChallengeStart, onChallengeExit, onIssue, onTheme, onMsgGoto, onRoutesAct, getBusEco, onCvd, onMotion, onInstall, onQuestGo } = {}) {
  const moneyEl = $('money'), popEl = $('pop'), jobsEl = $('jobs'), happyEl = $('happy');
  const dateEl = $('date'), budgetEl = $('budget'), tierEl = $('tier');
  const powerEl = $('power'), waterEl = $('water'), sewageEl = $('sewage'), trafficEl = $('traffic');
  const bars = { r: $('bar-r'), c: $('bar-c'), i: $('bar-i'), o: $('bar-o') };
  const vals = { r: $('val-r'), c: $('val-c'), i: $('val-i'), o: $('val-o') };
  const taxVals = { r: $('tax-r'), c: $('tax-c'), i: $('tax-i') };
  const toastEl = $('toast');
  const pauseBtn = $('btn-pause');
  const toolBtns = Array.from(document.querySelectorAll('.tool'));
  const speedBtns = Array.from(document.querySelectorAll('.speed'));
  const subbarEl = $('subbar');
  const reportEl = $('report');
  const reportBody = $('report-body');
  const muteBtn = $('btn-mute');
  const qualitySel = $('quality');
  const menuEl = $('menu'), menuBtn = $('btn-menu');
  const mMenuBtn = $('m-menu');

  // 主菜单弹层（存档 / 画质 / 界面模式 / 其他）：点菜单按钮或 ✕ 关闭，点外面空白处也会关闭
  function hideMenu() { if (menuEl) menuEl.classList.add('hidden'); }
  function isMenuOpen() { return !!menuEl && !menuEl.classList.contains('hidden'); }
  if (menuBtn && menuEl) {
    const toggleMenu = () => { menuEl.classList.toggle('hidden'); };
    menuBtn.addEventListener('click', (e) => { e.stopPropagation(); toggleMenu(); menuBtn.blur(); });
    $('btn-close-menu')?.addEventListener('click', (e) => { hideMenu(); e.currentTarget.blur(); });
    document.addEventListener('pointerdown', (e) => {
      if (!isMenuOpen()) return;
      if (menuEl.contains(e.target) || menuBtn.contains(e.target) || (mMenuBtn && mMenuBtn.contains(e.target))) return;
      hideMenu();
      // 点菜单外部只关菜单，不穿透到画布触发建造
      e.stopPropagation(); e.preventDefault();
    }, true);
  }

  let toastTimer = null;
  let lastToast = '', lastToastAt = 0;
  let lastState = null;

  // ---------------- 新手引导任务追踪条（v1.8） ----------------
  const questEl = $('quest'), questLine = $('quest-line'), questBody = $('quest-body');
  const qIco = $('q-ico'), qText = $('q-text'), qProg = $('q-prog'), qArrow = $('q-arrow');
  let questOpen = false;
  // v2.9：任务引导升级——当前任务对应的工具按钮高亮 + 任务条上一键切到该工具
  const QUEST_TOOL_NAME = { road: '道路', power: '电力', water: '供水', zone1: '住宅', zone2: '商业', zone3: '工业', zone4: '办公' };
  let qGoBtn = null;
  if (questEl) {
    qGoBtn = document.createElement('button');
    qGoBtn.id = 'q-go'; qGoBtn.className = 'q-go hidden';
    qGoBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const t = qGoBtn.dataset.tool;
      if (t && onQuestGo) onQuestGo(t);
    });
    questEl.appendChild(qGoBtn);
  }
  function renderQuests(s) {
    if (!questEl || !s) return;
    if (s.questHidden) { questEl.style.display = 'none'; for (const b of toolBtns) b.classList.remove('q-glow'); return; }
    questEl.style.display = '';
    // 紧跟左上城市概况面板下方（顶栏换行变高时也不重叠）
    const tb = $('topbar');
    if (tb) { const r = tb.getBoundingClientRect(); if (r.height > 0) questEl.style.top = Math.round(r.bottom + 6) + 'px'; }
    const qs = questState(s);
    const cur = qs.current;
    if (qs.allDone) {
      qIco.textContent = '✅';
      qText.textContent = '新手引导已全部完成，自由建设你的城市吧！';
      qProg.textContent = `${qs.total}/${qs.total}`;
      questEl.classList.add('done');
    } else {
      qIco.textContent = cur.icon;
      qText.textContent = cur.title + (cur.desc ? ' — ' + cur.desc : '');
      qProg.textContent = `${qs.done.length}/${qs.total}`;
      questEl.classList.remove('done');
    }
    // v2.9：高亮当前任务对应的工具栏按钮 + 显示一键切换按钮
    const wantTool = (!qs.allDone && cur && cur.tool) ? cur.tool : '';
    for (const b of toolBtns) b.classList.toggle('q-glow', !!wantTool && b.dataset.tool === wantTool);
    if (qGoBtn) {
      if (wantTool && onQuestGo) {
        qGoBtn.classList.remove('hidden');
        qGoBtn.dataset.tool = wantTool;
        qGoBtn.textContent = `▶ 去${QUEST_TOOL_NAME[wantTool] || '工具'}`;
        qGoBtn.title = `一键切换到「${QUEST_TOOL_NAME[wantTool] || wantTool}」工具`;
      } else qGoBtn.classList.add('hidden');
    }
    if (!questOpen) return;
    let h = '';
    for (const q of QUESTS) {
      const dn = qs.done.includes(q.id);
      const isCur = cur && q.id === cur.id;
      h += `<div class="q-item${dn ? ' done' : ''}${isCur ? ' cur' : ''}"><span class="q-mark">${dn ? '✅' : isCur ? '▶' : '○'}</span><span class="q-name">${q.icon} ${q.title}</span><span class="q-rw">+${fmtY(q.reward)}</span>${isCur && q.desc ? `<div class="q-desc">${q.desc}</div>` : ''}</div>`;
    }
    h += `<button class="q-hide" id="q-hide" title="不再显示新手任务面板">跳过引导，隐藏此面板</button>`;
    questBody.innerHTML = h;
    $('q-hide')?.addEventListener('click', (e) => { e.stopPropagation(); if (onQuestHide) onQuestHide(); });
  }
  if (questLine && questBody) {
    questLine.addEventListener('click', () => {
      questOpen = !questOpen;
      questBody.classList.toggle('hidden', !questOpen);
      if (qArrow) qArrow.textContent = questOpen ? '▴' : '▾';
      renderQuests(lastState);
    });
  }

  // ---------------- 建设提醒条（v2.6）：已规划却没长出建筑的格子卡在哪 ----------------
  const growHintEl = $('grow-hint');
  if (growHintEl) {
    growHintEl.addEventListener('click', (e) => {
      const b = e.target.closest('[data-fix]');
      if (!b) return;
      e.stopPropagation();
      if (onGrowFix) onGrowFix(b.dataset.fix);
      b.blur();
    });
  }
  function renderGrowHint(s) {
    const el = growHintEl;
    if (!el) return;
    const d = s.diag;
    const stuck = d ? d.noRoad + d.noPower + d.noWater + d.noBoth + d.polluted : 0;
    if (!d || !d.zoned || stuck <= 0) {
      if (el._shown) { el.classList.add('hidden'); el._shown = false; }
      return;
    }
    // 紧跟在任务条（显示时）或左上城市概况下方
    const qVisible = questEl && questEl.style.display !== 'none';
    const above = qVisible ? questEl : $('topbar');
    if (above) { const r = above.getBoundingClientRect(); if (r.height > 0) el.style.top = Math.round(r.bottom + 6) + 'px'; }
    const parts = [];
    if (d.noPower) parts.push(`⚡ 缺电 ${d.noPower} 格`);
    if (d.noWater) parts.push(`💧 缺水 ${d.noWater} 格`);
    if (d.noBoth) parts.push(`⚡💧 缺电也缺水 ${d.noBoth} 格`);
    if (d.noRoad) parts.push(`🛣 不临路 ${d.noRoad} 格`);
    if (d.polluted) parts.push(`🏭 污染太重 ${d.polluted} 格`);
    const mr = Math.round(s.demand.r || 0), mc = Math.round(s.demand.c || 0), mi = Math.round(s.demand.i || 0), mo = Math.round(s.demand.o || 0);
    const maxDem = Math.max(mr, mc, mi, mo);
    let html = `<span class="gh-ico">🏗</span><span class="gh-text">有 ${stuck} 格规划区还没长出建筑：${parts.join(' · ')}</span>`;
    if (d.noPower || d.noBoth) html += `<button class="gh-btn" data-fix="power">⚡ 去建电厂</button>`;
    if (d.noWater || d.noBoth) html += `<button class="gh-btn" data-fix="water">💧 去建水站</button>`;
    if (d.noRoad) html += `<button class="gh-btn" data-fix="road">🛣 去修路</button>`;
    if (d.polluted) html += `<button class="gh-btn" data-fix="poll">🏭 看污染</button>`;
    let extra = '';
    if (d.ok > 0 && maxDem < 12) {
      const top = maxDem === mr ? '住宅' : maxDem === mc ? '商业' : maxDem === mi ? '工业' : '办公';
      const topKey = maxDem === mr ? 'R' : maxDem === mc ? 'C' : maxDem === mi ? 'I' : 'O';
      const why = topKey === 'R' ? '住宅需求低：通常是缺岗位或空房多，先划商业 / 工业区创造就业' : `「${top}」需求最高（${topKey} ${maxDem}）：用对应分区工具多划一些，或适当降低税率`;
      extra = `水电已通的 ${d.ok} 格暂时没长楼：需求不足（R ${mr} / C ${mc} / I ${mi} / O ${mo}）→ ${why}`;
    } else if (d.ok > 0) extra = `另有 ${d.ok} 格水电已通，正在等新楼长出来（1 天 ≈ 1 分钟，可切到 3x~12x 加速，需求越高长得越快）`;
    if (d.noPower || d.noWater || d.noBoth) extra = (extra ? extra + ' · ' : '') + '新楼只长在紧邻「通电 + 通水」地面道路的规划格上（覆盖见「数据图层 → 电力 / 供水」）';
    if (extra) html += `<span class="gh-extra">${extra}</span>`;
    if (el._sig !== html) { el.innerHTML = html; el._sig = html; }
    if (!el._shown) { el.classList.remove('hidden'); el._shown = true; }
  }

  // ---------------- 突发事件徽章（v1.8） ----------------
  const eventChip = $('event-chip');
  function renderEvents(s) {
    if (!eventChip) return;
    const list = activeEvents(s);
    if (!list.length) { eventChip.classList.add('hidden'); return; }
    const first = list[0];
    const def = EVENTS[first.type] || { icon: '⚠️', name: '事件', desc: '', color: '#f2c14e' };
    const left = Math.max(1, Math.ceil(first.until - s.day));
    eventChip.classList.remove('hidden');
    eventChip.innerHTML = `${def.icon} <b>${def.name}</b> · 还剩 ${left} 天` + (list.length > 1 ? ` ＋${list.length - 1}` : '');
    eventChip.title = list.map((e) => { const d = EVENTS[e.type]; return d ? `${d.icon} ${d.name}（${d.desc}）` : e.type; }).join('\n');
    eventChip.style.borderColor = def.color || '';
    eventChip.style.color = def.color || '';
  }

  // ---------------- 多存档槽弹窗（v1.8） ----------------
  const slotsEl = $('slots'), slotsBody = $('slots-body');
  function fmtTime(ts) {
    const d = new Date(ts);
    const p2 = (n) => String(n).padStart(2, '0');
    return `${d.getMonth() + 1}/${d.getDate()} ${p2(d.getHours())}:${p2(d.getMinutes())}`;
  }
  function renderSlots() {
    if (!slotsBody) return;
    const list = listSlots();
    let h = '';
    for (let i = 0; i < list.length; i++) {
      const info = list[i], n = i + 1;
      if (info) {
        const gd = getDate({ day: info.day || 0 });
        h += `<div class="slot-row" data-n="${n}">
          ${info.thumb ? `<img class="slot-thumb" src="${info.thumb}" alt="缩略图">` : ''}
          <div class="slot-info"><b>槽位 ${n}</b><span class="slot-meta">${fmtTime(info.savedAt)} 保存 · ${gd.year}年${gd.month}月${gd.day}日</span>
          <span class="slot-meta">人口 ${fmt(info.pop || 0)} · 资金 ${fmtY(info.money || 0)}</span></div>
          <div class="slot-btns"><button class="slot-btn" data-act="save" title="用当前城市覆盖这个槽位">💾 保存</button><button class="slot-btn primary" data-act="load" title="读取这个槽位（当前进度仍可用撤销返回）">📂 读取</button><button class="slot-btn danger" data-act="del" title="删除这个槽位">🗑</button></div>
        </div>`;
      } else {
        h += `<div class="slot-row empty" data-n="${n}">
          <div class="slot-info"><b>槽位 ${n}</b><span class="slot-meta">空槽位</span></div>
          <div class="slot-btns"><button class="slot-btn" data-act="save" title="把当前城市保存到这个槽位">💾 保存到此</button></div>
        </div>`;
      }
    }
    slotsBody.innerHTML = h;
    for (const btn of slotsBody.querySelectorAll('.slot-btn')) {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const row = btn.closest('.slot-row');
        const n = Number(row && row.dataset.n);
        const act = btn.dataset.act;
        if (act === 'save' && onSlotSave) onSlotSave(n);
        else if (act === 'load' && onSlotLoad) onSlotLoad(n);
        else if (act === 'del' && onSlotDelete) { if (btn.dataset.armed === '1') onSlotDelete(n); else { btn.dataset.armed = '1'; btn.textContent = '确认?'; setTimeout(() => { if (btn.isConnected) { btn.dataset.armed = ''; btn.textContent = '🗑'; } }, 2500); } }
        btn.blur();
      });
    }
  }
  function showSlots() { if (!slotsEl) return; renderSlots(); slotsEl.classList.remove('hidden'); }
  function hideSlots() { if (slotsEl) slotsEl.classList.add('hidden'); }
  function isSlotsOpen() { return !!slotsEl && !slotsEl.classList.contains('hidden'); }
  $('btn-close-slots')?.addEventListener('click', (e) => { hideSlots(); e.currentTarget.blur(); });
  if (slotsEl) slotsEl.addEventListener('pointerdown', (e) => { if (e.target === slotsEl) hideSlots(); });

  // ---------------- 政策与贷款弹窗（v2.3） ----------------
  const policyEl = $('policy'), policyBody = $('policy-body');
  const POLICY_DEFS = [
    { key: 'busSub', name: '🚌 公交补贴', desc: '每月补贴 ¥1,200：公交出行更有吸引力，满意度 +3，商业需求 +4' },
    { key: 'indLimit', name: '🏭 重污染工业限制', desc: '工业需求 −16，工业排污 ×0.65（工厂变少、空气变好）' },
    { key: 'congFee', name: '🚗 拥堵费', desc: '按拥堵程度每月收拥堵费（最高约 ¥6,000），满意度 −4' },
    { key: 'ecoZone', name: '🌿 环保限行', desc: '每月支出 ¥800：道路尾气 ×0.55、道路噪音 ×0.8，满意度 +2' },
    { key: 'quakeProof', name: '🏗 抗震设防', desc: '每月支出 ¥700：地震对交通影响大幅减轻（+6% 而非 +20%）、震后满意度损失减半，洪涝损毁概率减半' },
    // v2.9：三项新政策
    { key: 'oddEven', name: '🚦 尾号限行', desc: '每月支出 ¥600：早晚高峰车流 −18%（拥堵明显缓解），满意度 −1' },
    { key: 'wasteSort', name: '♻️ 垃圾分类', desc: '每月支出 ¥500：垃圾产生量 −28%（垃圾场更耐用、不易满载），满意度 +2' },
    { key: 'nightLight', name: '🌃 夜景灯光', desc: '每月支出 ¥450：地标 / 渡轮 / 地铁夜间旅游收入 +15%，满意度 +2' },
    // v4.0：对外高速与旧城
    { key: 'extToll', name: '🛣 高速收费站', desc: '免费：每月支出 ¥0 → 对进城车辆收费：边贸收入 +55%，但外来车流 −32%' },
    { key: 'renew', name: '🏚 旧城翻新', desc: '每月支出 ¥700：老旧楼宇（房龄 10 年以上）逐年翻新，恢复税收，满意度 +2' },
  ];
  const BUDGET_DEFS = [
    { key: 'health', name: '🏥 医疗', unit: '医院 / 医疗中心' },
    { key: 'edu', name: '🏫 教育', unit: '小学 / 大学' },
    { key: 'fire', name: '🚒 消防', unit: '消防局' },
    { key: 'police', name: '🚓 治安', unit: '派出所 / 警察总局' },
    { key: 'park', name: '🌳 公园', unit: '公园 / 植物园 / 地价加成' },
  ];
  function renderPolicy(s) {
    if (!policyBody) return;
    const loan = (s.loan && s.loan.amount) || 0;
    const pol = s.policies || {};
    const adj = (s && s.budgetAdj) || {};
    const fmt1 = (n) => Math.round(n).toLocaleString('zh-CN');
    let h = `<div class="rep-note">银行贷款：月息 1.5%（每月结算自动扣息），总额度 ¥200,000</div>`;
    h += `<div class="policy-loan"><div><b>当前贷款：¥${fmt1(loan)}</b><span class="slot-meta">${loan > 0 ? `每月利息约 ¥${fmt1(loan * 0.015)}` : '无贷款'}</span></div>
      <div class="slot-btns"><button class="slot-btn primary" data-act="borrow" ${loan + 50000 > 200000 ? 'disabled' : ''}>借 ¥50,000</button><button class="slot-btn" data-act="repay" ${loan <= 0 ? 'disabled' : ''}>还清 ¥${fmt1(loan)}</button></div></div>`;
    h += `<div class="menu-sec">政策法令（随时开关，立即生效）</div>`;
    for (const p of POLICY_DEFS) {
      const on = !!pol[p.key];
      h += `<div class="policy-row"><div class="policy-txt"><b>${p.name}${on ? ' <em class="pol-on">已生效</em>' : ''}</b><span class="slot-meta">${p.desc}</span></div>
        <button class="slot-btn ${on ? 'danger' : 'primary'}" data-act="pol:${p.key}">${on ? '关闭' : '开启'}</button></div>`;
    }
    // v2.4：突发事件期间可领取一次应急拨款
    const evs = activeEvents(s);
    if (evs.length) {
      const def = EVENTS[evs[0].type] || { name: evs[0].type };
      const used = s.reliefFor === evs[0].start;
      h += `<div class="menu-sec">🚨 应急救灾（${def.name}进行中）</div>`;
      h += `<div class="policy-loan"><div><b>应急拨款</b><span class="slot-meta">${used ? '本次事件已领取' : '每次突发事件可领取一次：¥12,000 + 人口 × ¥4（最高 ¥30,000）'}</span></div>
        <div class="slot-btns"><button class="slot-btn primary" data-act="relief" ${used ? 'disabled' : ''}>${used ? '已领取' : '🚨 申请拨款'}</button></div></div>`;
    }
    // v2.8：预算拨款滑杆（医疗 / 教育 / 消防 / 治安 / 公园 维护费 50%~150%，同时按比例缩放覆盖半径 ×0.8~×1.2）
    h += `<div class="menu-sec">💵 预算拨款（v2.8：影响对应设施维护费与覆盖半径）</div>`;
    h += `<div class="rep-note">100% = 标准拨款；调到 150% 覆盖半径 ×1.2、维护费 ×1.5；调到 50% 覆盖半径 ×0.8、维护费 ×0.5。调整立即生效，月报里「设施维护」会跟着变化。</div>`;
    for (const bd of BUDGET_DEFS) {
      const v = adj[bd.key] === undefined ? 100 : Math.max(50, Math.min(150, Number(adj[bd.key]) || 100));
      h += `<div class="budget-row" title="${bd.unit}：维护费与覆盖半径随拨款比例变化"><span class="bd-name">${bd.name}</span><input class="bd-range" type="range" min="50" max="150" step="5" value="${v}" data-bk="${bd.key}" /><em class="bd-val" id="bd-${bd.key}-v">${v}%</em></div>`;
    }
    policyBody.innerHTML = h;
    for (const sl of policyBody.querySelectorAll('.bd-range')) {
      const bk = sl.dataset.bk;
      sl.addEventListener('input', () => {
        const v = Math.max(50, Math.min(150, Number(sl.value) || 100));
        const lb = $('bd-' + bk + '-v');
        if (lb) lb.textContent = v + '%';
        if (onBudget) onBudget(bk, v);
      });
      sl.addEventListener('change', () => { try { sl.blur(); } catch (_) {} });
    }
  }
  if (policyBody) policyBody.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-act]');
    if (!b) return;
    const act = b.dataset.act;
    if (act === 'borrow' && onLoan) onLoan('borrow');
    else if (act === 'repay' && onLoan) onLoan('repay');
    else if (act === 'relief' && onRelief) onRelief();
    else if (act.startsWith('pol:') && onPolicy) onPolicy(act.slice(4));
    b.blur();
  });
  function showPolicy() { if (!policyEl) return; renderPolicy(lastState); policyEl.classList.remove('hidden'); }
  function hidePolicy() { if (policyEl) policyEl.classList.add('hidden'); }
  function isPolicyOpen() { return !!policyEl && !policyEl.classList.contains('hidden'); }
  $('btn-close-policy')?.addEventListener('click', (e) => { hidePolicy(); e.currentTarget.blur(); });
  if (policyEl) policyEl.addEventListener('pointerdown', (e) => { if (e.target === policyEl) hidePolicy(); });

  // ---------------- 成就弹窗（v2.4） ----------------
  const achEl = $('ach'), achBody = $('ach-body');
  function renderAch(s) {
    if (!achBody) return;
    const st = achState(s || {});
    let h = `<div class="rep-note">已解锁 <b>${st.done.length}/${st.total}</b> 个成就 · 达成后自动发放奖金，长期目标接续在新手引导之后</div><div class="ach-list">`;
    for (const a of ACHIEVEMENTS) {
      const done = st.done.includes(a.id);
      h += `<div class="ach-row${done ? ' done' : ''}"><span class="ach-ico">${a.icon}</span><div class="ach-txt"><b>${a.name}${done ? ' <em class="pol-on">已达成</em>' : ''}</b><span class="slot-meta">${a.desc}</span></div><span class="ach-rw">+${fmtY(a.reward)}</span></div>`;
    }
    h += `</div>`;
    achBody.innerHTML = h;
  }
  function showAch() { if (!achEl) return; renderAch(lastState); achEl.classList.remove('hidden'); }
  function hideAch() { if (achEl) achEl.classList.add('hidden'); }
  function isAchOpen() { return !!achEl && !achEl.classList.contains('hidden'); }
  $('btn-close-ach')?.addEventListener('click', (e) => { hideAch(); e.currentTarget.blur(); });
  if (achEl) achEl.addEventListener('pointerdown', (e) => { if (e.target === achEl) hideAch(); });
  $('btn-ach')?.addEventListener('click', (e) => { hideMenu(); showAch(); e.currentTarget.blur(); });

  // ---------------- v2.9：公交 / 地铁线路管理面板 ----------------
  const routesEl = $('routes'), routesBody = $('routes-body');
  function renderRoutes(s) {
    if (!routesBody || !s) return;
    let eco = null;
    try { eco = getBusEco ? getBusEco() : null; } catch (_) {}
    const routes = s.busRoutes || [];
    let h = `<div class="rep-note">公交线路可「加开班次」（每档运力 +35%、运营费 +¥220/月，最多 3 档）或整条删除；地铁线路由两座相距 10~46 格的地铁站自动配对成线并产生票款。</div>`;
    h += `<div class="menu-sec">🚌 公交线路（${routes.length} 条）</div>`;
    if (!routes.length) h += `<div class="rep-note">还没有公交线路：底部工具栏 → 🚌 公交线路 → 在公交覆盖的道路上点 ≥2 个站点 → 点「完成线路」。</div>`;
    routes.forEach((r, i) => {
      const ln = eco ? eco.lines[i] : null;
      const crowd = ln ? Math.round(ln.crowd * 100) : 0;
      const meta = ln
        ? `客流 ${ln.riders}/${ln.cap}（满载 ${crowd}%${ln.crowded ? ' ⚠️拥挤' : ''}）· 票款 ¥${ln.inc}/月 · 加开 ${ln.extra || 0}/3 档`
        : '等待月底客流统计';
      h += `<div class="route-row"><div class="route-txt"><b>线路 ${i + 1} · ${r.stops.length} 站</b><span class="slot-meta">${meta}</span></div>` +
        `<div class="slot-btns"><button class="slot-btn primary" data-ra="add" data-ri="${i}" ${ln && (ln.extra || 0) >= 3 ? 'disabled' : ''}>➕ 加车</button>` +
        `<button class="slot-btn danger" data-ra="del" data-ri="${i}">🗑 删除</button></div></div>`;
    });
    if (eco && routes.length) h += `<div class="rep-note">公交合计：月客流 ${eco.totalRiders} 人次 · 票款 ¥${Math.round(eco.totalInc)}/月 · 加车运营费 ¥${Math.round(eco.opsCost || 0)}/月${eco.crowded ? ` · ${eco.crowded} 条线路拥挤` : ''}</div>`;
    h += `<div class="menu-sec">🚇 地铁线路（${(s.metroRoutes || []).length} 条）</div>`;
    if (!(s.metroRoutes || []).length) h += `<div class="rep-note">还没有地铁线：建两座相距 10~46 格的地铁站即自动成线；换乘站还能带来额外票款加成。</div>`;
    (s.metroRoutes || []).forEach((r, i) => {
      h += `<div class="route-row"><div class="route-txt"><b>地铁线 ${i + 1}</b><span class="slot-meta">（${r.a.x},${r.a.z}）↔（${r.b.x},${r.b.z}）· 长度 ${Math.round(r.len || 0)} 格</span></div></div>`;
    });
    if (s.metroTransfers) h += `<div class="rep-note">换乘站：${s.metroTransfers} 处（每处 +¥320 换乘加成）</div>`;
    routesBody.innerHTML = h;
  }
  if (routesBody) routesBody.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-ra]');
    if (!b) return;
    if (onRoutesAct) onRoutesAct(b.dataset.ra, Number(b.dataset.ri));
    renderRoutes(lastState);
    b.blur();
  });
  function showRoutes() { if (!routesEl) return; renderRoutes(lastState); routesEl.classList.remove('hidden'); }
  function hideRoutes() { if (routesEl) routesEl.classList.add('hidden'); }
  function isRoutesOpen() { return !!routesEl && !routesEl.classList.contains('hidden'); }
  $('btn-close-routes')?.addEventListener('click', (e) => { hideRoutes(); e.currentTarget.blur(); });
  if (routesEl) routesEl.addEventListener('pointerdown', (e) => { if (e.target === routesEl) hideRoutes(); });
  $('btn-routes')?.addEventListener('click', (e) => { hideMenu(); showRoutes(); e.currentTarget.blur(); });

  // ---------------- v2.9：城市档案（统计 + 60 个月曲线） ----------------
  const archiveEl = $('archive'), archiveBody = $('archive-body');
  function renderArchive(s) {
    if (!archiveBody || !s) return;
    const led = (s.ledger || []).slice(-60);
    const diff = diffOf(s);
    const gd = getDate(s);
    const rows = [
      ['🏙 当前人口', fmt(s.pop || 0)],
      ['📈 历史最高人口', fmt(s.maxPop || s.pop || 0)],
      ['💰 当前资金', fmtY(s.money || 0)],
      ['😊 市民满意度', `${s.happiness || 0}%`],
      ['🏗 建筑总数', fmt((s.buildings || []).length)],
      ['🏭 设施总数', fmt((s.plants || []).length)],
      ['🛣 道路里程', `${fmt(s.roadCount || 0)} 格`],
      ['🚌 公交 / 地铁线路', `${(s.busRoutes || []).length} / ${(s.metroRoutes || []).length} 条`],
      ['🎯 当前难度', `${diff.icon} ${diff.name}`],
      ['🗓 建城时间', `${s.day} 天（${gd.year} 年 ${gd.month} 月）`],
      ['🧱 地形改造', `${s.terraCount || 0} 次`],
      ['🏆 城市等级', tierOf(s.maxPop || s.pop || 0)],
    ];
    let h = `<div class="rep-note">城市档案：最近 <b>${led.length}</b> 个月（最多 60 个月）的历史记录，每月结算时自动追加一条。</div>`;
    h += `<div class="arch-grid">` + rows.map(([k, v]) => `<div class="arch-cell"><span>${k}</span><b>${v}</b></div>`).join('') + `</div>`;
    if (led.length >= 2) {
      const W = 440, H = 128, pl = 8, pr = 8, pt = 12, pb = 10;
      const X = (i) => pl + (W - pl - pr) * (i / (led.length - 1));
      const line = (key, color, def) => {
        const vals = led.map((r) => (r[key] === undefined ? def : r[key]));
        const mn = Math.min(...vals), mx = Math.max(...vals);
        const Y = (v) => pt + (H - pt - pb) * (1 - (mx === mn ? 0.5 : (v - mn) / (mx - mn)));
        const pts = vals.map((v, i) => `${X(i).toFixed(1)},${Y(v).toFixed(1)}`).join(' ');
        return { pts, mn, mx, color, last: vals[vals.length - 1] };
      };
      const L = [line('pop', '#7ee08a', 0), line('money', '#f2c14e', 0), line('happy', '#f472b6', 50)];
      let svg = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-label="60个月人口资金满意度曲线">`;
      for (const l of L) svg += `<polyline points="${l.pts}" fill="none" stroke="${l.color}" stroke-width="2" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>`;
      svg += `</svg>`;
      const d0 = getDate({ day: led[0].day }), d1 = getDate({ day: led[led.length - 1].day });
      h += `<div class="rep-chart"><h4>${led.length} 个月走势 <span class="lg" style="color:#7ee08a">● 人口</span><span class="lg" style="color:#f2c14e">● 资金</span><span class="lg" style="color:#f472b6">● 满意度</span></h4>${svg}` +
        `<div class="rep-axis"><span>${d0.year}-${String(d0.month).padStart(2, '0')}</span><span>人口 ${fmt(L[0].mn)}→${fmt(L[0].mx)} · 满意度 ${Math.round(L[2].mn)}%→${Math.round(L[2].mx)}%</span><span>${d1.year}-${String(d1.month).padStart(2, '0')}</span></div></div>`;
      h += `<div class="rep-note">最新：人口 ${fmt(L[0].last)} · 资金 ${fmtY(L[1].last)} · 满意度 ${Math.round(L[2].last)}%</div>`;
    } else {
      h += `<div class="rep-note">还没有足够的月度记录：城市运行满 2 个月后，这里会出现人口 / 资金 / 满意度曲线。</div>`;
    }
    archiveBody.innerHTML = h;
  }
  function showArchive() { if (!archiveEl) return; renderArchive(lastState); archiveEl.classList.remove('hidden'); }
  function hideArchive() { if (archiveEl) archiveEl.classList.add('hidden'); }
  function isArchiveOpen() { return !!archiveEl && !archiveEl.classList.contains('hidden'); }
  $('btn-close-archive')?.addEventListener('click', (e) => { hideArchive(); e.currentTarget.blur(); });
  if (archiveEl) archiveEl.addEventListener('pointerdown', (e) => { if (e.target === archiveEl) hideArchive(); });
  $('btn-archive')?.addEventListener('click', (e) => { hideMenu(); showArchive(); e.currentTarget.blur(); });
  $('btn-jam')?.addEventListener('click', (e) => { hideMenu(); if (onJam) onJam(); e.currentTarget.blur(); });
  $('btn-oneway')?.addEventListener('click', (e) => { if (onOneWay) onOneWay(); e.currentTarget.blur(); });
  $('btn-share')?.addEventListener('click', (e) => { hideMenu(); if (onShare) onShare(); e.currentTarget.blur(); });
  $('btn-share-in')?.addEventListener('click', (e) => { hideMenu(); if (onShareImport) onShareImport(); e.currentTarget.blur(); });
  // ---------------- v2.8：市长挑战关卡弹窗 + 左上进度条 ----------------
  const chEl = $('challenge'), chBody = $('challenge-body');
  const chBar = $('challenge-bar');
  function starStr(n) { return '⭐'.repeat(Math.max(0, n)) + '☆'.repeat(Math.max(0, 3 - n)); }
  function renderChallenges(s) {
    if (!chBody) return;
    const rec = loadChallengeRecords();
    const cur = s && s.challenge;
    let h = `<div class="rep-note">4 张固定种子的挑战地图，限时达成目标即可通关，用时越短星级越高（≤60% 期限 ⭐⭐⭐ / ≤85% ⭐⭐）。开始挑战会替换当前城市（可用 Ctrl+Z 撤销回去）。</div>`;
    for (const ch of CHALLENGES) {
      const r = rec[ch.id];
      const active = cur && cur.id === ch.id && !cur.done && !cur.failed;
      h += `<div class="ch-row${r ? ' done' : ''}${active ? ' active' : ''}">` +
        `<div class="ch-head"><span class="ch-ico">${ch.icon}</span><b>${ch.name}</b>` +
        `<span class="ch-stars" title="最佳成绩">${r ? starStr(r.stars) : '——'}</span>` +
        `${active ? '<em class="pol-on">进行中</em>' : r ? `<em class="pol-on">已通关（用时 ${r.day} 天）</em>` : ''}</div>` +
        `<div class="ch-desc">${ch.desc}</div>` +
        `<div class="ch-meta">⏱ ${ch.days} 天 · 启动资金 ${fmtY(ch.money)} · 通关奖励 ${fmtY(ch.reward)}${ch.noLoan ? ' · 禁止贷款' : ''}</div>` +
        `<div class="ch-hint">💡 ${ch.hint}</div>` +
        `<div class="ch-btns"><button class="slot-btn primary" data-ch="${ch.id}">${active ? '🔄 重新开始' : '▶ 开始挑战'}</button>` +
        `${active && onChallengeExit ? '<button class="slot-btn danger" data-chx="1">退出挑战</button>' : ''}</div>` +
        `</div>`;
    }
    chBody.innerHTML = h;
  }
  if (chBody) {
    chBody.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.ch && onChallengeStart) { hideChallenge(); onChallengeStart(b.dataset.ch); }
      else if (b.dataset.chx && onChallengeExit) { hideChallenge(); onChallengeExit(); }
      b.blur();
    });
  }
  function showChallenge() { if (!chEl) return; renderChallenges(lastState); chEl.classList.remove('hidden'); }
  function hideChallenge() { if (chEl) chEl.classList.add('hidden'); }
  function isChallengeOpen() { return !!chEl && !chEl.classList.contains('hidden'); }
  $('btn-close-challenge')?.addEventListener('click', (e) => { hideChallenge(); e.currentTarget.blur(); });
  if (chEl) chEl.addEventListener('pointerdown', (e) => { if (e.target === chEl) hideChallenge(); });
  $('btn-challenge')?.addEventListener('click', (e) => { hideMenu(); showChallenge(); e.currentTarget.blur(); });
  let lastChSig = '';
  function renderChallengeBar(s) {
    if (!chBar) return;
    const c = s && s.challenge;
    if (!c) { if (chBar._shown) { chBar.classList.add('hidden'); chBar._shown = false; lastChSig = ''; } return; }
    const ch = getChallenge(c.id);
    if (!ch) return;
    const ev = evalChallenge(s, ch);
    // v2.8.1：定位放在签名判断之前——新手引导条出现/消失后下一帧自动重新贴到它下方，避免遮挡标题行
    const tb = $('topbar');
    let top = tb ? tb.getBoundingClientRect().bottom + 6 : 120;
    const q = $('quest');
    const qr = q ? q.getBoundingClientRect() : null;
    if (qr && qr.height > 0) top = Math.max(top, qr.bottom + 6);
    const gh = document.getElementById('grow-hint');
    const gr = gh && gh.offsetParent !== null ? gh.getBoundingClientRect() : null;
    if (gr && gr.height > 0 && gr.top < 260) top = Math.max(top, gr.bottom + 6);
    const topPx = Math.round(top) + 'px';
    if (chBar.style.top !== topPx) chBar.style.top = topPx;
    const sig = `${c.id}:${c.done}:${c.failed}:${ev.daysLeft}:${ev.items.map((i) => i.label + i.ok).join(',')}`;
    if (sig === lastChSig && chBar._shown) return;
    lastChSig = sig;
    chBar._shown = true;
    chBar.classList.remove('hidden');
    if (c.done) {
      chBar.innerHTML = `<div class="cb-head"><span>🎯 ${ch.icon} ${ch.name}</span><em class="pol-on">已完成 ${starStr(c.stars || 1)}</em></div><div class="cb-note">挑战完成！奖励 ${fmtY(ch.reward)} 已入账（点左上能选择其他挑战）</div>`;
      return;
    }
    if (c.failed) {
      chBar.innerHTML = `<div class="cb-head"><span>🎯 ${ch.icon} ${ch.name}</span><em class="cb-fail">超时未完成</em></div><div class="cb-note">打开菜单 → 🎯 市长挑战可重新开始</div>`;
      return;
    }
    chBar.innerHTML = `<div class="cb-head"><span>🎯 ${ch.icon} ${ch.name}</span><em class="cb-left">剩余 ${ev.daysLeft} 天</em><button class="cb-x" title="退出当前挑战">✕</button></div>` +
      `<div class="cb-goals">${ev.items.map((i) => `<span class="cb-goal${i.ok ? ' ok' : ''}">${i.ok ? '✓' : '○'} ${i.label}</span>`).join('')}</div>`;
    const xb = chBar.querySelector('.cb-x');
    if (xb) xb.addEventListener('click', (e) => { e.stopPropagation(); if (onChallengeExit) onChallengeExit(); });
  }

  // ---------------- v2.8：快捷键帮助弹窗 ----------------
  const keysEl = $('keys'), keysBody = $('keys-body');
  const KEYS_ROWS = [
    ['🖱 / 视角', '左键拖动旋转 · 右键拖动旋转 · 中键拖动平移 · 滚轮缩放 · WASD / 方向键移动镜头'],
    ['R', '道路工具'], ['1 / 2 / 3 / 4', '住宅 / 商业 / 工业 / 办公区'], ['L', '地标'],
    ['U', '公交线路'], ['G', '地形改造'], ['Y', '扩地'], ['B / X', '推土机'],
    ['Shift + 拖动', '框选批量规划 / 拆除'], ['Ctrl + Z', '撤销上一步（顶部撤销按钮可长按连续撤销）'],
    ['空格', '暂停 / 继续'], ['T', '时间快进 4 小时（看昼夜效果）'], ['M', '静音 / 恢复全部音效'],
    ['Home', '镜头回到城市中心'], ['P', '进入 / 退出照片模式'], ['Enter', '照片模式下导出高清 PNG'],
    ['?', '打开本快捷键帮助'], ['Tab', '隐藏 / 显示全部界面（纯净截图）'], ['Esc', '关闭弹窗 / 取消当前工具'],
    ['触屏', '视角工具下单指拖动平移、双指捏合缩放旋转；长按工具按钮看用法提示'],
  ];
  function showKeys() {
    if (!keysEl) return;
    if (keysBody && !keysBody.innerHTML) {
      keysBody.innerHTML = `<div class="keys-grid">` + KEYS_ROWS.map(([k, v]) => `<span class="key-cap">${k}</span><span class="key-desc">${v}</span>`).join('') + `</div><div class="rep-note">提示：主菜单 → ☰ 里可以切换 PC / 手机界面、画质、帧率上限、音量分轨和建筑风格。</div>`;
    }
    keysEl.classList.remove('hidden');
  }
  function hideKeys() { if (keysEl) keysEl.classList.add('hidden'); }
  function isKeysOpen() { return !!keysEl && !keysEl.classList.contains('hidden'); }
  $('btn-close-keys')?.addEventListener('click', (e) => { hideKeys(); e.currentTarget.blur(); });
  if (keysEl) keysEl.addEventListener('pointerdown', (e) => { if (e.target === keysEl) hideKeys(); });
  $('btn-keys')?.addEventListener('click', (e) => { hideMenu(); showKeys(); e.currentTarget.blur(); });

  const fpsSel = $('fpscap');
  if (fpsSel) fpsSel.addEventListener('change', () => { if (onFpsCap) onFpsCap(Number(fpsSel.value) || 0); fpsSel.blur(); });

  // v2.8 消息中心：toast 文本存档（最多 80 条），分类 + 未读数
  const msgLog = [];
  let msgUnread = 0, msgFilter = 'all';
  function msgKindOf(text) {
    const t = String(text || '');
    if (/⚠️|❌|失败|不足|超时|偏低|损失|没有|不能|无法/.test(t)) return 'warn';
    if (/🏆|🎉|成就|里程碑|完成|达成|✅|已解锁/.test(t)) return 'ok';
    if (/🔥|🌊|🏭|🚓|🗑️|🚽|🔊|🌬️|突发事件|暴雨|热浪|寒潮|地震|暴雪|失窃|着火了|疫情|流感/.test(t)) return 'event';
    return 'info';
  }
  function toast(msg, ms = 1600, pos = null, silentLog = false) {
    const now = performance.now();
    const text = String(msg);
    if (!silentLog && !(text === lastToast && now - lastToastAt < 900)) {
      const d = lastState ? getDate(lastState) : null;
      msgLog.push({ text, kind: msgKindOf(text), day: lastState ? lastState.day : 0, time: Date.now(), stamp: d ? `${d.month}月${d.day}日` : '', pos: pos || null });
      if (msgLog.length > 80) msgLog.shift();
      msgUnread++;
    }
    if (text === lastToast && now - lastToastAt < 900) return;
    lastToast = text; lastToastAt = now;
    toastEl.textContent = text;
    // v2.9：手机端错误 / 警告提示轻微震动（支持的设备才生效）
    if (isMobileUI()) { try { if (navigator.vibrate && /⚠️|❌|不足|不能|无法|失败|没有/.test(text)) navigator.vibrate(28); } catch (_) {} }
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('show'), ms);
  }
  // 消息中心弹窗
  const msgEl = $('msgbox'), msgBody = $('msg-body');
  const MSG_KIND_NAME = { all: '全部', event: '事件', warn: '警告', ok: '成就', info: '提示' };
  function renderMsg() {
    if (!msgBody) return;
    const list = msgLog.filter((m) => msgFilter === 'all' || m.kind === msgFilter).slice().reverse();
    let h = `<div class="msg-chips">`;
    for (const k of ['all', 'event', 'warn', 'ok', 'info']) {
      const n = k === 'all' ? msgLog.length : msgLog.filter((m) => m.kind === k).length;
      h += `<button class="msg-chip${msgFilter === k ? ' active' : ''}" data-mf="${k}">${MSG_KIND_NAME[k]} ${n}</button>`;
    }
    h += `</div>`;
    if (!list.length) h += `<div class="rep-note">暂时没有消息。游戏里的提示、事件、成就和警告都会记录到这里，可随时回看。</div>`;
    else {
      h += `<div class="msg-list">`;
      list.forEach((m) => {
        const ico = m.kind === 'warn' ? '⚠️' : m.kind === 'ok' ? '🏆' : m.kind === 'event' ? '📣' : '💬';
        h += `<div class="msg-row k-${m.kind}${m.pos ? ' can-jump' : ''}" data-mi="${msgLog.indexOf(m)}"><span class="msg-ico">${ico}</span><span class="msg-txt">${m.text}</span><span class="msg-stamp">${m.stamp || ''}</span>${m.pos ? '<span class="msg-go">定位</span>' : ''}</div>`;
      });
      h += `</div>`;
    }
    msgBody.innerHTML = h;
  }
  function showMsg() {
    if (!msgEl) return;
    msgUnread = 0;
    renderMsg();
    msgEl.classList.remove('hidden');
  }
  function hideMsg() { if (msgEl) msgEl.classList.add('hidden'); }
  function isMsgOpen() { return !!msgEl && !msgEl.classList.contains('hidden'); }
  if (msgBody) {
    msgBody.addEventListener('click', (e) => {
      const ch = e.target.closest('[data-mf]');
      if (ch) { msgFilter = ch.dataset.mf; renderMsg(); ch.blur(); return; }
      const row = e.target.closest('[data-mi]');
      if (!row) return;
      const m = msgLog[Number(row.dataset.mi)];
      if (!m) return;
      if (m.pos && onMsgGoto) { onMsgGoto(m.pos); }
      row.blur && row.blur();
    });
  }
  $('btn-close-msg')?.addEventListener('click', (e) => { hideMsg(); e.currentTarget.blur(); });
  if (msgEl) msgEl.addEventListener('pointerdown', (e) => { if (e.target === msgEl) hideMsg(); });
  $('btn-msg')?.addEventListener('click', (e) => { hideMenu(); showMsg(); e.currentTarget.blur(); });
  function updateMsgBadge() {
    const b = $('btn-msg');
    if (!b) return;
    b.textContent = msgUnread > 0 ? `🔔 消息中心 (${msgUnread > 99 ? '99+' : msgUnread})` : '🔔 消息中心';
  }

  const fmt = (n) => Math.round(n).toLocaleString('zh-CN');

  // 税率 − / + 按钮
  for (const btn of document.querySelectorAll('.taxbtn')) {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (onTax) onTax(btn.dataset.tax, Number(btn.dataset.d));
      btn.blur();
    });
  }
  // v2.9：税率数字输入框（0–20 直接输入）
  for (const inp of document.querySelectorAll('.tax-in')) {
    inp.addEventListener('pointerdown', (e) => e.stopPropagation());
    inp.addEventListener('click', (e) => e.stopPropagation());
    inp.addEventListener('change', () => {
      let v = Number(inp.value);
      if (!Number.isFinite(v)) v = 9;
      v = Math.max(0, Math.min(20, Math.round(v)));
      const cur = lastState && lastState.taxes ? Number(lastState.taxes[inp.dataset.tax]) || 0 : v;
      if (onTax && v !== cur) onTax(inp.dataset.tax, v - cur);
      inp.value = v;
      inp.blur();
    });
    inp.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') inp.blur(); });
  }

  // 数据图层按钮（窄屏 / 手机界面：列表默认收起，从「🗺 图层」入口打开，选中后自动收起）
  const dvToggle = $('dv-toggle');
  const dataviewEl = $('dataview');
  const demandEl = $('demand');
  const mLayersBtn = $('m-layers'), mLayersLabel = $('m-layers-label');
  const mStatsBtn = $('m-stats'), mOptsBtn = $('m-opts'), mOptsLabel = $('m-opts-label');
  const DV_LABEL = {
    none: '🗺 图层', power: '⚡ 电力', water: '💧 供水', sewage: '♻️ 污水', traffic: '🚗 交通', external: '🛣 对外交通',
    land: '🌱 地价', poll: '🏭 污染', noise: '🔇 噪音', fire: '🚒 消防', health: '🏥 医疗',
    edu: '🏫 教育', police: '🚓 治安', park: '🌳 公园', bus: '🚌 公交', garbage: '🗑️ 垃圾',
    grow: '🏗 可生长',
  };
  let curDvMode = 'none';
  // 图层图例（v1.6）：选中数据图层时在顶部显示颜色说明
  const dvLegend = $('dv-legend');
  const DV_LEGEND = {
    power: [['#ffcc38', '电网管线'], ['#40c868', '已通电建筑'], ['#ee3434', '未通电建筑 / 未接通路段'], ['#ffcc38', '电＝电厂']],
    water: [['#40aaff', '供水管线'], ['#40c868', '已供水建筑'], ['#ee3434', '未供水建筑 / 未接通路段'], ['#40aaff', '水＝水厂']],
    sewage: [['#d69648', '污水管线'], ['#40c868', '已接污水厂'], ['#ee3434', '未接污水厂 / 未接通路段'], ['#d69648', '污＝污水厂']],
    traffic: [['#28d23c', '畅通'], ['#ffc828', '缓行'], ['#e63c28', '拥堵']],
    external: [['#ffb020', '未打通高速'], ['#3cdc50', '已打通高速'], ['#4aa3ff', '城内道路'], ['#ee3434', '商店缺货'], ['#ff8a2a', '工厂堆货']],
    land: [['#e1463e', '地价低'], ['#ffd23c', '中等'], ['#3cdc50', '地价高']],
    poll: [['#32af37', '清洁'], ['#ff8a37', '轻度污染'], ['#b42828', '重污染']],
    noise: [['#375fe1', '安静'], ['#b064c8', '一般'], ['#e84b3c', '嘈杂']],
    fire: [['#3cd26a', '已覆盖'], ['#eb5a5a', '未覆盖']],
    health: [['#3cd26a', '已覆盖'], ['#eb5a5a', '未覆盖']],
    edu: [['#3cd26a', '已覆盖'], ['#eb5a5a', '未覆盖']],
    police: [['#3cd26a', '已覆盖'], ['#eb5a5a', '未覆盖']],
    park: [['#3cd26a', '已覆盖'], ['#eb5a5a', '未覆盖']],
    bus: [['#3cd26a', '已覆盖'], ['#eb5a5a', '未覆盖'], ['#2e86ff', '公交线路走线（各线不同色）'], ['#ffffff', '线路站点（白圈）']],
    garbage: [['#3cd26a', '已覆盖'], ['#eb5a5a', '未覆盖']],
    // v2.7 可生长图层：已规划未建楼的格子按「卡在哪一步」染色
    grow: [['#3cd76e', '水电已通，可长楼'], ['#ffa528', '缺电（建电厂 / 拉电）'], ['#3ca0ff', '缺水（建水站）'], ['#b969ff', '缺电 + 缺水'], ['#969eaa', '不临路（旁边修地面路）'], ['#e13c3c', '重污染不长住宅']],
  };
  // ---------- v1.9 手机界面：底部抽屉（图层 / 需求税率 / 工具选项）的统一开关 ----------
  let subbarHasItems = false;
  let subbarOpen = false;
  function anyModalSheetOpen() {
    return (!!dataviewEl && dataviewEl.classList.contains('open')) || (!!demandEl && demandEl.classList.contains('open'));
  }
  function syncSheetState() {
    document.body.classList.toggle('sheet-open', anyModalSheetOpen());
    document.body.classList.toggle('sub-open', subbarOpen);
  }
  let cvdOn = false; // v2.9：色弱配色（图例色点与图层走同一映射）
  function refreshLegend(mode) {
    if (!dvLegend) return;
    const items = DV_LEGEND[mode];
    if (!items) { dvLegend.style.display = 'none'; return; }
    dvLegend.innerHTML = (DV_LABEL[mode] || '') + items.map(([c, t]) => `<span class="lg"><i style="background:${cvdOn ? cvdHex(c) : c}"></i>${t}</span>`).join('');
    dvLegend.style.display = 'flex';
  }
  function setCvdHud(on) { cvdOn = !!on; refreshLegend(curDvMode); }
  function refreshDvToggle() {
    const open = !!dataviewEl && dataviewEl.classList.contains('open');
    if (dvToggle) {
      dvToggle.textContent = open ? '✕ 收起' : (DV_LABEL[curDvMode] || '🗺 图层');
      dvToggle.classList.toggle('on', open || curDvMode !== 'none');
    }
    if (mLayersBtn) {
      const on = curDvMode !== 'none';
      mLayersBtn.classList.toggle('on', on);
      if (mLayersLabel) mLayersLabel.textContent = on ? (DV_LABEL[curDvMode] || '图层').replace(/^\S+\s*/, '') : '图层';
    }
    refreshLegend(curDvMode);
  }
  function setDvOpen(open) {
    if (!dataviewEl) return;
    dataviewEl.classList.toggle('open', !!open);
    if (!!open && demandEl) { demandEl.classList.remove('open'); if (mStatsBtn) mStatsBtn.classList.remove('on'); }
    refreshDvToggle();
    syncSheetState();
  }
  function setDemandOpen(open) {
    if (!demandEl) return;
    demandEl.classList.toggle('open', !!open);
    if (!!open && dataviewEl) { dataviewEl.classList.remove('open'); refreshDvToggle(); }
    if (mStatsBtn) mStatsBtn.classList.toggle('on', !!open);
    syncSheetState();
  }
  function setSubbarOpen(open) {
    subbarOpen = !!open && subbarHasItems;
    if (subbarEl) subbarEl.classList.toggle('open', subbarOpen);
    if (mOptsBtn) mOptsBtn.classList.toggle('on', subbarOpen);
    syncSheetState();
  }
  function closeSheets() {
    if (dataviewEl) dataviewEl.classList.remove('open');
    if (demandEl) demandEl.classList.remove('open');
    if (mStatsBtn) mStatsBtn.classList.remove('on');
    subbarOpen = false;
    if (subbarEl) subbarEl.classList.remove('open');
    if (mOptsBtn) mOptsBtn.classList.remove('on');
    refreshDvToggle();
    syncSheetState();
  }
  function isSheetOpen() { return anyModalSheetOpen() || subbarOpen; }

  // v2.9：手机端底部抽屉「下滑关闭」——按住抽屉标题栏向下拖动超过 48px 即收起
  for (const sheet of [dataviewEl, demandEl, subbarEl]) {
    if (!sheet) continue;
    let sy = null, sdy = 0;
    sheet.addEventListener('pointerdown', (e) => {
      if (!e.target.closest('.m-sheet-head, .sub-head')) return;
      if (e.target.closest('button')) return;
      sy = e.clientY; sdy = 0;
      try { sheet.setPointerCapture(e.pointerId); } catch (_) {}
    });
    sheet.addEventListener('pointermove', (e) => {
      if (sy === null) return;
      sdy = e.clientY - sy;
      if (sdy > 0) sheet.style.transform = `translateY(${Math.min(80, sdy)}px)`;
    });
    const endSwipe = () => {
      if (sy === null) return;
      sheet.style.transform = '';
      const close = sdy > 48;
      sy = null; sdy = 0;
      if (close) closeSheets();
    };
    sheet.addEventListener('pointerup', endSwipe);
    sheet.addEventListener('pointercancel', endSwipe);
  }

  if (dvToggle && dataviewEl) {
    dvToggle.addEventListener('click', (e) => { e.stopPropagation(); setDvOpen(!dataviewEl.classList.contains('open')); dvToggle.blur(); });
  }
  for (const btn of document.querySelectorAll('.dvbtn')) {
    btn.addEventListener('click', () => {
      for (const b of document.querySelectorAll('.dvbtn')) b.classList.toggle('active', b === btn);
      curDvMode = btn.dataset.mode;
      if (onDataView) onDataView(btn.dataset.mode);
      if (window.innerWidth <= 1100 || isMobileUI()) setDvOpen(false); else refreshDvToggle();
      btn.blur();
    });
  }
  function setDataViewActive(mode) {
    for (const b of document.querySelectorAll('.dvbtn')) b.classList.toggle('active', b.dataset.mode === mode);
    curDvMode = mode || 'none';
    refreshDvToggle();
  }
  // 手机界面：右侧浮动按钮 + 抽屉遮罩 + 抽屉里的 ✕
  if (mMenuBtn && menuEl) {
    mMenuBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (dataviewEl) dataviewEl.classList.remove('open');
      if (demandEl) demandEl.classList.remove('open');
      refreshDvToggle(); syncSheetState();
      menuEl.classList.toggle('hidden');
    });
  }
  if (mLayersBtn) mLayersBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    closeSheets();
    setDvOpen(true);
  });
  if (mStatsBtn) mStatsBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    closeSheets();
    setDemandOpen(true);
  });
  if (mOptsBtn) mOptsBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (!subbarHasItems) { toast('当前工具没有可选项：选道路 / 分区 / 设施后再点「⚙ 选项」', 1800); return; }
    if (dataviewEl) dataviewEl.classList.remove('open');
    if (demandEl) demandEl.classList.remove('open');
    if (mStatsBtn) mStatsBtn.classList.remove('on');
    refreshDvToggle();
    setSubbarOpen(!subbarOpen);
  });
  $('m-backdrop')?.addEventListener('click', (e) => { e.stopPropagation(); closeSheets(); });
  for (const b of document.querySelectorAll('.m-sheet-x[data-close]')) {
    b.addEventListener('click', (e) => { e.stopPropagation(); closeSheets(); b.blur(); });
  }

  if (qualitySel) qualitySel.addEventListener('change', () => { if (onQuality) onQuality(qualitySel.value); qualitySel.blur(); });
  if (muteBtn) muteBtn.addEventListener('click', () => {
    if (onMute) { const m = onMute(); muteBtn.textContent = m ? '🔇 音效关' : '🔊 音效开'; }
    muteBtn.blur();
  });
  const photoBtn = $('btn-photo');
  if (photoBtn) photoBtn.addEventListener('click', () => { if (onPhoto) onPhoto(); photoBtn.blur(); });
  // v2.4：撤销按钮支持长按连续撤销，统一在 main.js 绑定（此处不再单独绑定 click）
  const reportBtn = $('btn-report');
  if (reportBtn) reportBtn.addEventListener('click', () => { if (onReport) onReport(); reportBtn.blur(); });
  const closeReport = $('btn-close-report');
  if (closeReport) closeReport.addEventListener('click', () => { reportEl.classList.add('hidden'); closeReport.blur(); });

  function renderReport(s) {
    const b = s.budget;
    const pop = s.pop || 0, mp = s.maxPop || 0;
    const nm = nextMilestone(mp);
    let h = '';
    if (!b) {
      h += `<div class="rep-note">还没有完整月份的数据。城市会在每个月的第一天结算财政，届时这里会显示分类收支。</div>`;
    } else {
      const d = getDate({ day: b.day });
      h += `<div class="rep-note">统计月份：${d.year} 年 ${d.month} 月 · 人口 ${fmt(b.pop)}</div>`;
      h += `<div class="rep-note">平均地价 <b>${b.land !== undefined ? b.land : 50}</b>（税收系数 ×${b.landMul !== undefined ? b.landMul : '1.000'}）· 平均污染 <b>${b.poll !== undefined ? b.poll : 0}</b> · 平均噪音 <b>${b.noise !== undefined ? b.noise : 0}</b></div>`;
      h += `<div class="rep-grid" style="margin-top:8px">`;
      h += `<div class="rep-box"><h4>收入</h4>`;
      h += `<div class="rep-line pos"><span>住宅税</span><span>${fmtY(b.incRes)}</span></div>`;
      h += `<div class="rep-line pos"><span>商业税</span><span>${fmtY(b.incCom)}</span></div>`;
      h += `<div class="rep-line pos"><span>工业税</span><span>${fmtY(b.incInd)}</span></div>`;
      if (b.incOffice) h += `<div class="rep-line pos"><span>办公税</span><span>${fmtY(b.incOffice)}</span></div>`;
      if (b.incExport) h += `<div class="rep-line pos"><span>产业出口（农业 / 林业 / 矿业 / 石油）</span><span>${fmtY(b.incExport)}</span></div>`;
      if (b.incTour) h += `<div class="rep-line pos"><span>地标 / 渡轮旅游${b.landmarks ? `（${b.landmarks} 座地标）` : ''}</span><span>${fmtY(b.incTour)}</span></div>`;
      if (b.incMetro) h += `<div class="rep-line pos"><span>地铁票款${b.metroTransfers ? `（含 ${b.metroTransfers} 处换乘加成）` : ''}</span><span>${fmtY(b.incMetro)}</span></div>`;
      if (b.incBus) h += `<div class="rep-line pos"><span>公交票款${b.busRiders ? `（客流 ${fmt(b.busRiders)} 人次）` : ''}</span><span>${fmtY(b.incBus)}</span></div>`;
      if (b.incFee) h += `<div class="rep-line pos"><span>拥堵费</span><span>${fmtY(b.incFee)}</span></div>`;
      if (b.incExt) h += `<div class="rep-line pos"><span>边贸 / 过境消费${s.external && s.external.connected ? '' : ''}</span><span>${fmtY(b.incExt)}</span></div>`;
      h += `<div class="rep-line pos rep-total"><span>合计</span><span>${fmtY(b.income)}</span></div></div>`;
      h += `<div class="rep-box"><h4>支出</h4>`;
      h += `<div class="rep-line neg"><span>道路维护</span><span>${fmtY(b.expRoad)}</span></div>`;
      h += `<div class="rep-line neg"><span>设施维护${b.budgetDelta ? `（含预算调整 ${b.budgetDelta > 0 ? '+' : ''}${fmtY(b.budgetDelta)}）` : ''}</span><span>${fmtY(b.expPlant)}</span></div>`;
      h += `<div class="rep-line neg"><span>建筑维护</span><span>${fmtY(b.expBuild)}</span></div>`;
      if (b.expPolicy) h += `<div class="rep-line neg"><span>政策补贴</span><span>${fmtY(b.expPolicy)}</span></div>`;
      if (b.expBus) h += `<div class="rep-line neg"><span>公交加开班次运营费</span><span>${fmtY(b.expBus)}</span></div>`;
      if (b.expLoan) h += `<div class="rep-line neg"><span>贷款利息</span><span>${fmtY(b.expLoan)}</span></div>`;
      h += `<div class="rep-line neg rep-total"><span>合计</span><span>${fmtY(b.expense)}</span></div></div>`;
      h += `</div>`;
      h += `<div class="rep-line rep-total ${b.net >= 0 ? 'pos' : 'neg'}" style="margin-top:8px;font-size:14px"><span>本月净收支</span><span>${b.net >= 0 ? '+' : ''}${fmtY(b.net)}</span></div>`;
    }
    h += `<div class="rep-note">城市等级：<b>${tierOf(mp)}</b>（历史最高人口 ${fmt(mp)}）`;
    // v4.0：城市运转指标（就业 / 通勤 / 货运 / 老旧楼宇）
    {
      const u = b && b.unemployment !== undefined ? Math.round(b.unemployment * 100) : Math.round((s.unemployment || 0) * 100);
      const vac = b && b.vacancies !== undefined ? b.vacancies : Math.round(s.vacancies || 0);
      const cm = b && b.commuteMin !== undefined && b.commuteMin > 0 ? b.commuteMin : Math.round(s.commuteAvgMin || 0);
      const shortN = (b && b.cargoShort) || 0, overN = (b && b.cargoOver) || 0, oldN = (b && b.oldN) || 0;
      h += `<div class="rep-note" style="margin-top:4px">👥 失业率 <b>${u}%</b> · 岗位空缺 <b>${fmt(vac)}</b> · 平均通勤 <b>${cm} 分钟</b>${shortN ? ` · <span style="color:#ff9a8f">缺货商店 ${shortN} 家（修通工业区—商业区的路，让货车送货）</span>` : ''}${overN ? ` · <span style="color:#ffc36b">堆货工厂 ${overN} 家（多划商业区 / 打通外部货运）</span>` : ''}${oldN ? ` · 老旧楼宇 ${oldN} 栋（可开启「旧城翻新」）` : ''}</div>`;
      if (s.external && s.external.connected) {
        const stg = extStage(s);
        const stgName = EXT_STAGE_NAMES[stg] || '';
        h += `<div class="rep-note">🛣 外部城市已打通${stgName ? `（阶段：${stgName}${s.policies && s.policies.extToll ? '，收费站生效' : ''}）` : ''}${s.external.rewarded ? ' · 已领首次打通奖励 ¥5,000' : ''}</div>`;
      }
    }
    if (nm) h += ` · 下一里程碑「${nm.name}」需要 ${fmt(nm.pop)} 人，奖励 ${fmtY(nm.reward)}`;
    else h += ' · 已达到最高等级！';
    h += `</div>`;
    const led = (s.ledger || []).slice(-6);
    if ((s.ledger || []).length >= 2) {
      const arr = s.ledger;
      const w = 420, hh = 96, padL = 8, padR = 8, padT = 10, padB = 8;
      const pops = arr.map((r) => r.pop || 0), nets = arr.map((r) => r.net || 0);
      const pMin = Math.min(...pops), pMax = Math.max(...pops);
      const nMin = Math.min(0, ...nets), nMax = Math.max(0, ...nets);
      const X = (i) => padL + (w - padL - padR) * (arr.length <= 1 ? 0.5 : i / (arr.length - 1));
      const Yp = (v) => padT + (hh - padT - padB) * (1 - (pMax === pMin ? 0.5 : (v - pMin) / (pMax - pMin)));
      const Yn = (v) => padT + (hh - padT - padB) * (1 - (nMax === nMin ? 0.5 : (v - nMin) / (nMax - nMin)));
      const nPts = nets.map((v, i) => `${X(i).toFixed(1)},${Yn(v).toFixed(1)}`).join(' ');
      const pPts = pops.map((v, i) => `${X(i).toFixed(1)},${Yp(v).toFixed(1)}`).join(' ');
      const zeroY = Yn(0).toFixed(1);
      const l0 = getDate({ day: arr[0].day }), l1 = getDate({ day: arr[arr.length - 1].day });
      const dotN = nets.map((v, i) => `<circle cx="${X(i).toFixed(1)}" cy="${Yn(v).toFixed(1)}" r="3" fill="${v >= 0 ? '#f2b632' : '#ff8a7a'}"/>`).join('');
      const dotP = pops.map((v, i) => `<circle cx="${X(i).toFixed(1)}" cy="${Yp(v).toFixed(1)}" r="3" fill="#7ee08a"/>`).join('');
      h += `<div class="rep-chart"><h4>最近 ${arr.length} 个月趋势 <span class="lg pop">● 人口</span><span class="lg net">● 净收支</span></h4>`;
      h += `<svg viewBox="0 0 ${w} ${hh}" preserveAspectRatio="none" aria-label="人口与净收支趋势">`;
      h += `<line x1="${padL}" y1="${zeroY}" x2="${w - padR}" y2="${zeroY}" stroke="rgba(255,255,255,.2)" stroke-dasharray="3 3" stroke-width="1" vector-effect="non-scaling-stroke"/>`;
      h += `<polyline points="${nPts}" fill="none" stroke="#f2b632" stroke-width="2" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>`;
      h += `<polyline points="${pPts}" fill="none" stroke="#7ee08a" stroke-width="2" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>`;
      h += dotN + dotP + `</svg>`;
      h += `<div class="rep-axis"><span>${l0.year}-${String(l0.month).padStart(2, '0')}</span><span>人口 ${fmt(pMin)}–${fmt(pMax)} · 净收支 ${fmtY(nMin)}–${fmtY(nMax)}</span><span>${l1.year}-${String(l1.month).padStart(2, '0')}</span></div></div>`;
      // v2.7：第二张趋势图——资金 / 满意度 / 交通拥堵（各自按自身范围归一化，看走势）
      if (arr.length >= 2 && arr.some((r) => r.money !== undefined)) {
        const h2 = 84, pT = 10, pB = 8;
        const ser = (key, color, def) => arr.map((r) => (r[key] === undefined ? def : r[key]));
        const line = (vals0, color) => {
          const mn = Math.min(...vals0), mx = Math.max(...vals0);
          const Y = (v) => pT + (h2 - pT - pB) * (1 - (mx === mn ? 0.5 : (v - mn) / (mx - mn)));
          const pts = vals0.map((v, i) => `${X(i).toFixed(1)},${Y(v).toFixed(1)}`).join(' ');
          const dots = vals0.map((v, i) => `<circle cx="${X(i).toFixed(1)}" cy="${Y(v).toFixed(1)}" r="${i === vals0.length - 1 ? 3.2 : 2}" fill="${color}"/>`).join('');
          return { pts, dots, mn, mx };
        };
        const moneys = ser('money', '#f2c14e', 0), happys = ser('happy', '#f472b6', 50), congs = ser('cong', '#60a5fa', 0);
        const lm = line(moneys, '#f2c14e'), lh = line(happys, '#f472b6'), lc = line(congs, '#60a5fa');
        h += `<div class="rep-chart"><h4>历史走势 <span class="lg" style="color:#f2c14e">● 资金</span><span class="lg" style="color:#f472b6">● 满意度</span><span class="lg" style="color:#60a5fa">● 拥堵</span></h4>`;
        h += `<svg viewBox="0 0 ${w} ${h2}" preserveAspectRatio="none" aria-label="资金满意度拥堵趋势">`;
        h += `<polyline points="${lm.pts}" fill="none" stroke="#f2c14e" stroke-width="2" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>`;
        h += `<polyline points="${lh.pts}" fill="none" stroke="#f472b6" stroke-width="2" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>`;
        h += `<polyline points="${lc.pts}" fill="none" stroke="#60a5fa" stroke-width="2" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>`;
        h += lm.dots + lh.dots + lc.dots + `</svg>`;
        h += `<div class="rep-axis"><span>资金 ${fmtY(lm.mn)} → ${fmtY(lm.mx)}</span><span>满意度 ${Math.round(lh.mn)}% → ${Math.round(lh.mx)}%</span><span>拥堵 ${Math.round(lc.mn * 100)}% → ${Math.round(lc.mx * 100)}%</span></div></div>`;
      }
    }
    if (led.length) {
      h += `<table class="rep-table"><tr><th>月份</th><th>人口</th><th>收入</th><th>支出</th><th>净收支</th></tr>`;
      for (let i = led.length - 1; i >= 0; i--) {
        const r = led[i];
        const rd = getDate({ day: r.day });
        h += `<tr><td>${rd.year}-${String(rd.month).padStart(2, '0')}</td><td>${fmt(r.pop)}</td><td>${fmtY(r.income)}</td><td>${fmtY(r.expense)}</td><td style="color:${r.net >= 0 ? '#7ee08a' : '#ff8a7a'}">${r.net >= 0 ? '+' : ''}${fmtY(r.net)}</td></tr>`;
      }
      h += `</table>`;
    }
    reportBody.innerHTML = h;
  }
  function showReport() { reportEl.classList.remove('hidden'); }
  function hideReport() { reportEl.classList.add('hidden'); }
  function isReportOpen() { return !reportEl.classList.contains('hidden'); }

  // ---------- v2.7：建筑 / 设施详情卡 ----------
  const binfoEl = $('binfo');
  let lastInfoSig = '';
  function showBuildingInfo(info) {
    if (!binfoEl || !info) return;
    const sig = JSON.stringify(info);
    if (sig === lastInfoSig && !binfoEl.classList.contains('hidden')) return;
    lastInfoSig = sig;
    const tags = (info.tags || []).map((t) => `<span class="bi-tag${t.ok ? '' : ' bad'}">${t.ok ? '✓' : '✗'} ${t.label}</span>`).join('');
    const rows = (info.rows || []).map(([k, v]) => `<span>${k}</span><em>${v}</em>`).join('');
    binfoEl.innerHTML = `<div class="bi-head"><span class="bi-ico">${info.icon || '🏠'}</span><span class="bi-tt"><span class="bi-name">${info.title || ''}</span><span class="bi-sub">${info.sub || ''}</span></span><button class="bi-x" title="关闭">✕</button></div>` +
      (tags ? `<div class="bi-tags">${tags}</div>` : '') +
      `<div class="bi-grid">${rows}</div>` +
      (info.desc ? `<div class="bi-desc">${info.desc}</div>` : '');
    binfoEl.classList.remove('hidden');
    document.body.classList.add('binfo-open');
    const xb = binfoEl.querySelector('.bi-x');
    if (xb) xb.addEventListener('click', (e) => { e.stopPropagation(); if (onInfoClose) onInfoClose(); hideBuildingInfo(); });
  }
  function hideBuildingInfo() { if (binfoEl) binfoEl.classList.add('hidden'); lastInfoSig = ''; document.body.classList.remove('binfo-open'); }

  // ---------- v2.8：城市问题清单（缺电 / 缺水 / 未接污水 / 未接垃圾 / 重污染住宅） ----------
  const issueEl = $('issues');
  let lastIssueSig = '';
  const ISSUE_DEFS = [
    { key: 'power', label: '缺电', icon: '⚡', bad: (b) => !b.powered },
    { key: 'water', label: '缺水', icon: '💧', bad: (b) => !b.watered },
    { key: 'sewage', label: '未接污水', icon: '🚽', bad: (b) => !b.sewered },
    { key: 'garbage', label: '未接垃圾清运', icon: '🗑️', bad: (b) => !b.garbage },
    { key: 'poll', label: '重污染住宅', icon: '🏭', bad: (b, s) => b.type === 1 && s.poll && s.poll[b.z * N + b.x] > 55 },
  ];
  let lastIssueFirst = {};
  function renderIssues(s) {
    if (!issueEl) return;
    if (!s.buildings || !s.buildings.length) {
      if (lastIssueSig !== 'empty') { lastIssueSig = 'empty'; issueEl.innerHTML = ''; issueEl.style.display = 'none'; }
      return;
    }
    const counts = [];
    lastIssueFirst = {};
    for (const d of ISSUE_DEFS) {
      let n = 0, first = null;
      for (const b of s.buildings) {
        if (!d.bad(b, s)) continue;
        n++;
        if (!first) first = [b.x, b.z];
      }
      counts.push({ key: d.key, label: d.label, icon: d.icon, n });
      if (first) lastIssueFirst[d.key] = first;
    }
    const sig = counts.map((c) => c.key + c.n).join('|');
    if (sig === lastIssueSig) return;
    lastIssueSig = sig;
    const bad = counts.filter((c) => c.n > 0);
    issueEl.style.display = '';
    if (!bad.length) {
      issueEl.innerHTML = `<div class="issue-ok">✅ 水电 / 污水 / 垃圾 / 居住环境全部正常</div>`;
      return;
    }
    issueEl.innerHTML = `<div class="issue-title">🩺 城市问题（点击定位）</div><div class="issue-grid">` +
      bad.map((c) => `<button class="issue-row" data-issue="${c.key}" title="点击跳到第一处问题建筑并查看详情"><span>${c.icon} ${c.label}</span><b>${c.n}</b></button>`).join('') + `</div>`;
  }
  if (issueEl) issueEl.addEventListener('click', (e) => {
    const b = e.target.closest('[data-issue]');
    if (!b) return;
    const k = b.dataset.issue;
    const f = lastIssueFirst[k];
    if (f && onIssue) onIssue(k, f[0], f[1]);
    b.blur();
  });

  // ---------- v2.7：需求面板「为什么」+ 里程碑目标行（签名不变不重写 DOM） ----------
  let lastWhySig = '', lastGoalSig = '';
  function renderDemandWhy(s) {
    const el = $('demand-why');
    if (!el) return;
    const dw = s.demandWhy || {};
    const names = { r: '住宅', c: '商业', i: '工业', o: '办公' };
    const keys = ['r', 'c', 'i', 'o'].filter((k) => dw[k]);
    const sig = keys.map((k) => k + dw[k]).join('|');
    if (sig === lastWhySig) return;
    lastWhySig = sig;
    if (!keys.length) { el.style.display = 'none'; el.innerHTML = ''; return; }
    el.style.display = '';
    el.innerHTML = keys.map((k) => `<div class="dw-row"><b class="${k}">${names[k]}</b>${dw[k]}</div>`).join('');
  }
  function renderGoal(s) {
    const el = $('goal-line');
    if (!el) return;
    const cur = s.maxPop || s.pop || 0;
    const nm = nextMilestone(cur);
    let sig, html;
    if (nm) {
      const pct = Math.max(0, Math.min(100, Math.round((cur / nm.pop) * 100)));
      const extOn = !!(s.external && s.external.connected);
      sig = `${nm.name}:${pct}:${nm.pop}:${extOn ? 1 : 0}`;
      html = `🎯 下一目标「<b>${nm.name}</b>」：人口 ${fmt(cur)} / ${fmt(nm.pop)}（${pct}%）· 奖励 ${fmtY(nm.reward)}<span class="gl-bar"><i style="width:${pct}%"></i></span>`
        + (extOn ? '' : ` <span class="goal-ext" style="color:#ffbe5c">🛣 支线：用道路接上城际高速，打通外部城市（奖励 ¥5,000）</span>`);
    } else {
      sig = 'max';
      html = '🏆 已达成全部里程碑，继续建设你的大都市吧！';
    }
    if (sig === lastGoalSig) return;
    lastGoalSig = sig;
    el.innerHTML = html;
  }

  // 二级选项栏：items = [{ key, icon, label, sub, active }]，点选后回调 onPick(key)
  // v1.9：手机界面下同一个 #subbar 以底部抽屉形式出现（带标题与 ✕），并同步右侧 ⚙ 按钮上的当前选项名
  function setOptLabel(txt) {
    if (!mOptsLabel) return;
    const t = txt ? String(txt).replace(/\s*[✅🔒]\s*$/, '') : '';
    mOptsLabel.textContent = t || '选项';
    if (mOptsBtn) mOptsBtn.title = t ? `当前选项：${t}（点击更换）` : '当前工具的选项（道路类型 / 密度 / 设施种类）';
  }
  function renderSubbar(items, onPick, title) {
    subbarEl.innerHTML = '';
    subbarHasItems = !!(items && items.length);
    if (!subbarHasItems) {
      subbarEl.style.display = 'none';
      subbarOpen = false;
      subbarEl.classList.remove('open');
      if (mOptsBtn) mOptsBtn.classList.remove('on');
      setOptLabel(null);
      syncSheetState();
      return;
    }
    subbarEl.style.display = 'flex';
    const head = document.createElement('div');
    head.className = 'sub-head';
    head.innerHTML = `<span>${title || '选项'}</span><button class="m-sheet-x" title="收起">✕</button>`;
    subbarEl.appendChild(head);
    head.querySelector('.m-sheet-x').addEventListener('click', (e) => { e.stopPropagation(); setSubbarOpen(false); });
    for (const it of items) {
      const b = document.createElement('button');
      b.className = 'subopt' + (it.active ? ' active' : '');
      b.title = it.title || '';
      b.innerHTML = `<b>${it.icon}</b><span>${it.label}</span>` + (it.sub ? `<i>${it.sub}</i>` : '');
      b.addEventListener('click', () => { onPick(it.key); b.blur(); });
      subbarEl.appendChild(b);
    }
    const act = items.find((it) => it.active);
    setOptLabel(act ? act.label : null);
    syncSheetState();
  }

  function update(s, tool) {
    moneyEl.textContent = (s.money < 0 ? '-¥' : '¥') + fmt(Math.abs(s.money));
    moneyEl.classList.toggle('negative', s.money < 0);
    popEl.textContent = fmt(s.pop);
    jobsEl.textContent = fmt(s.jobsFilled);
    happyEl.textContent = `${s.happiness}%`;
    if (tierEl) tierEl.textContent = tierOf(s.maxPop || s.pop || 0);
    const d = getDate(s);
    const sn = SEASON_NAME[d.month] || '';
    // v2.1：日期 + 季节 + 当前时段（☀ 白天 / 🌙 夜晚，按昼夜循环的小时数显示，整点刷新不闪烁）
    const hr = hourOf(s);
    const hh = Math.floor(hr) % 24;
    const phase = hr >= 6 && hr < 18.5 ? '☀' : '🌙';
    dateEl.textContent = `${d.year}年${d.month}月${d.day}日 · ${sn} · ${phase}${p2(hh)}时`;
    dateEl.title = `游戏时间：1 天 ≈ 60 秒（1x 速度下白天 30 秒、夜晚 30 秒；可切换 2x~12x 加速）· 当前时段约 ${p2(hh)}:${p2(Math.floor((hr % 1) * 6) * 10)}`;
    const net = s.budget ? s.budget.net : ((s.income || 0) - (s.expense || 0));
    budgetEl.textContent = (net >= 0 ? '+' : '-') + '¥' + fmt(Math.abs(net));
    budgetEl.classList.toggle('pos', net >= 0);
    budgetEl.classList.toggle('neg', net < 0);

    // 电力 / 供水 / 污水：显示 "已用/总容量"，缺供或超负荷时变橙色
    const st = s.stats;
    if (st) {
      powerEl.textContent = `${fmt(st.powerUsed)}/${fmt(st.powerCap)}`;
      powerEl.classList.toggle('warn', st.powered < st.total || st.powerDemand > st.powerCap);
      waterEl.textContent = `${fmt(st.waterUsed)}/${fmt(st.waterCap)}`;
      waterEl.classList.toggle('warn', st.watered < st.total || st.waterDemand > st.waterCap);
      sewageEl.textContent = `${fmt(st.sewageUsed)}/${fmt(st.sewageCap)}`;
      sewageEl.classList.toggle('warn', st.sewered < st.total || st.sewageDemand > st.sewageCap);
      // 交通：平峰拥堵度 × 当前时段高峰系数
      const cong = Math.min(1, (s.congestionBase || 0) * rushFactor(s));
      const label = cong < 0.22 ? '畅通' : cong < 0.45 ? '缓行' : cong < 0.7 ? '拥堵' : '严重拥堵';
      trafficEl.textContent = `${label} ${Math.round(cong * 100)}%`;
      trafficEl.classList.toggle('warn', cong >= 0.45);
    }
    // 风向（v2.3）
    const windEl = $('wind');
    if (windEl && s.wind) {
      const WN = ['东', '东南', '南', '西南', '西', '西北', '北', '东北'];
      const wd = ((s.wind.deg || 0) % 360 + 360) % 360;
      const wi = Math.round(wd / 45) % 8;
      windEl.textContent = `${WN[wi]}风`;
      windEl.parentElement.title = `风吹向${WN[wi]}：污染羽流会往下风向拉长，工业区 / 电厂尽量放在上风向、住宅放下风向`;
    }

    for (const k of ['r', 'c', 'i', 'o']) {
      const v = Math.round(s.demand[k] || 0);
      if (bars[k]) bars[k].style.width = v + '%';
      if (vals[k]) vals[k].textContent = v;
      if (taxVals[k]) {
        const el = taxVals[k];
        if (el.tagName === 'INPUT') { if (document.activeElement !== el) el.value = s.taxes[k]; }
        else el.textContent = s.taxes[k] + '%';
      }
    }
    const taxO = $('tax-o');
    if (taxO) taxO.textContent = s.taxes.c + '%';

    lastState = s;
    renderEvents(s);
    renderQuests(s);
    renderGrowHint(s);
    renderDemandWhy(s);
    renderGoal(s);
    renderIssues(s);
    renderChallengeBar(s);
    updateMsgBadge();

    pauseBtn.textContent = s.paused ? '▶' : '⏸';
    pauseBtn.classList.toggle('active', s.paused);
    for (const b of speedBtns) { const on = Number(b.dataset.speed) === s.speed; b.classList.toggle('active', !s.paused && on); b.classList.toggle('sel', on); }
    for (const b of toolBtns) b.classList.toggle('active', b.dataset.tool === tool);
  }

  // v5.0：通用「城市数据 / 每日挑战 / 自定义难度 / 键位」弹窗（内容由 main.js 写入 #v5-body）
  const v5El = document.getElementById('v5');
  function showV5(title, html) {
    if (!v5El) return;
    const t = document.getElementById('v5-title'); if (t && title) t.textContent = title;
    const b = document.getElementById('v5-body'); if (b) b.innerHTML = html || '';
    v5El.classList.remove('hidden');
  }
  function hideV5() { if (v5El) v5El.classList.add('hidden'); }
  function isV5Open() { return !!(v5El && !v5El.classList.contains('hidden')); }
  const v5Close = document.getElementById('btn-close-v5');
  if (v5Close && !v5Close._bound) { v5Close._bound = true; v5Close.addEventListener('click', hideV5); }

  return { update, toast, renderSubbar, renderReport, showReport, hideReport, isReportOpen, showV5, hideV5, isV5Open, setDataViewActive, hideMenu, isMenuOpen, renderSlots, showSlots, hideSlots, isSlotsOpen, renderPolicy, showPolicy, hidePolicy, isPolicyOpen, renderAch, showAch, hideAch, isAchOpen, renderQuests, setSubbarOpen, setDvOpen, setDemandOpen, closeSheets, isSheetOpen, isSubbarOpen: () => subbarOpen, showBuildingInfo, hideBuildingInfo, showChallenge, hideChallenge, isChallengeOpen, renderChallenges, showMsg, hideMsg, isMsgOpen, showKeys, hideKeys, isKeysOpen, showRoutes, hideRoutes, isRoutesOpen, renderRoutes, showArchive, hideArchive, isArchiveOpen, renderArchive, setCvd: setCvdHud, msgLog: () => msgLog, msgUnread: () => msgUnread };
}