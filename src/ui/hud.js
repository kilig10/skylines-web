import { getDate } from '../core/sim.js';
import { rushFactor } from '../core/traffic.js';
import { MILESTONES } from '../core/config.js';

const $ = (id) => document.getElementById(id);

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

export function createHud({ onTax, onDataView, onQuality, onMute, onPhoto, onUndo, onReport } = {}) {
  const moneyEl = $('money'), popEl = $('pop'), jobsEl = $('jobs'), happyEl = $('happy');
  const dateEl = $('date'), budgetEl = $('budget'), tierEl = $('tier');
  const powerEl = $('power'), waterEl = $('water'), sewageEl = $('sewage'), trafficEl = $('traffic');
  const bars = { r: $('bar-r'), c: $('bar-c'), i: $('bar-i') };
  const vals = { r: $('val-r'), c: $('val-c'), i: $('val-i') };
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

  let toastTimer = null;
  let lastToast = '', lastToastAt = 0;

  function toast(msg, ms = 1600) {
    const now = performance.now();
    if (msg === lastToast && now - lastToastAt < 900) return;
    lastToast = msg; lastToastAt = now;
    toastEl.textContent = msg;
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('show'), ms);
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

  // 数据图层按钮
  for (const btn of document.querySelectorAll('.dvbtn')) {
    btn.addEventListener('click', () => {
      for (const b of document.querySelectorAll('.dvbtn')) b.classList.toggle('active', b === btn);
      if (onDataView) onDataView(btn.dataset.mode);
      btn.blur();
    });
  }
  function setDataViewActive(mode) {
    for (const b of document.querySelectorAll('.dvbtn')) b.classList.toggle('active', b.dataset.mode === mode);
  }

  if (qualitySel) qualitySel.addEventListener('change', () => { if (onQuality) onQuality(qualitySel.value); qualitySel.blur(); });
  if (muteBtn) muteBtn.addEventListener('click', () => {
    if (onMute) { const m = onMute(); muteBtn.textContent = m ? '🔇' : '🔊'; }
    muteBtn.blur();
  });
  const photoBtn = $('btn-photo');
  if (photoBtn) photoBtn.addEventListener('click', () => { if (onPhoto) onPhoto(); photoBtn.blur(); });
  const undoBtn = $('btn-undo');
  if (undoBtn) undoBtn.addEventListener('click', () => { if (onUndo) onUndo(); undoBtn.blur(); });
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
      h += `<div class="rep-grid" style="margin-top:8px">`;
      h += `<div class="rep-box"><h4>收入</h4>`;
      h += `<div class="rep-line pos"><span>住宅税</span><span>${fmtY(b.incRes)}</span></div>`;
      h += `<div class="rep-line pos"><span>商业税</span><span>${fmtY(b.incCom)}</span></div>`;
      h += `<div class="rep-line pos"><span>工业税</span><span>${fmtY(b.incInd)}</span></div>`;
      h += `<div class="rep-line pos rep-total"><span>合计</span><span>${fmtY(b.income)}</span></div></div>`;
      h += `<div class="rep-box"><h4>支出</h4>`;
      h += `<div class="rep-line neg"><span>道路维护</span><span>${fmtY(b.expRoad)}</span></div>`;
      h += `<div class="rep-line neg"><span>设施维护</span><span>${fmtY(b.expPlant)}</span></div>`;
      h += `<div class="rep-line neg"><span>建筑维护</span><span>${fmtY(b.expBuild)}</span></div>`;
      h += `<div class="rep-line neg rep-total"><span>合计</span><span>${fmtY(b.expense)}</span></div></div>`;
      h += `</div>`;
      h += `<div class="rep-line rep-total ${b.net >= 0 ? 'pos' : 'neg'}" style="margin-top:8px;font-size:14px"><span>本月净收支</span><span>${b.net >= 0 ? '+' : ''}${fmtY(b.net)}</span></div>`;
    }
    h += `<div class="rep-note">城市等级：<b>${tierOf(mp)}</b>（历史最高人口 ${fmt(mp)}）`;
    if (nm) h += ` · 下一里程碑「${nm.name}」需要 ${fmt(nm.pop)} 人，奖励 ${fmtY(nm.reward)}`;
    else h += ' · 已达到最高等级！';
    h += `</div>`;
    const led = (s.ledger || []).slice(-6);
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

  // 二级选项栏：items = [{ key, icon, label, sub, active }]，点选后回调 onPick(key)
  function renderSubbar(items, onPick) {
    subbarEl.innerHTML = '';
    if (!items || !items.length) { subbarEl.style.display = 'none'; return; }
    subbarEl.style.display = 'flex';
    for (const it of items) {
      const b = document.createElement('button');
      b.className = 'subopt' + (it.active ? ' active' : '');
      b.innerHTML = `<b>${it.icon}</b><span>${it.label}</span>` + (it.sub ? `<i>${it.sub}</i>` : '');
      b.addEventListener('click', () => { onPick(it.key); b.blur(); });
      subbarEl.appendChild(b);
    }
  }

  function update(s, tool) {
    moneyEl.textContent = (s.money < 0 ? '-¥' : '¥') + fmt(Math.abs(s.money));
    moneyEl.classList.toggle('negative', s.money < 0);
    popEl.textContent = fmt(s.pop);
    jobsEl.textContent = fmt(s.jobsFilled);
    happyEl.textContent = `${s.happiness}%`;
    if (tierEl) tierEl.textContent = tierOf(s.maxPop || s.pop || 0);
    const d = getDate(s);
    dateEl.textContent = `${d.year}年${d.month}月${d.day}日`;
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

    for (const k of ['r', 'c', 'i']) {
      const v = Math.round(s.demand[k]);
      bars[k].style.width = v + '%';
      vals[k].textContent = v;
      taxVals[k].textContent = s.taxes[k] + '%';
    }

    pauseBtn.textContent = s.paused ? '▶' : '⏸';
    pauseBtn.classList.toggle('active', s.paused);
    for (const b of speedBtns) b.classList.toggle('active', !s.paused && Number(b.dataset.speed) === s.speed);
    for (const b of toolBtns) b.classList.toggle('active', b.dataset.tool === tool);
  }

  return { update, toast, renderSubbar, renderReport, showReport, hideReport, isReportOpen, setDataViewActive };
}