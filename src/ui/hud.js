import { getDate } from '../core/sim.js';
import { rushFactor } from '../core/traffic.js';

const $ = (id) => document.getElementById(id);

export function createHud({ onTax } = {}) {
  const moneyEl = $('money'), popEl = $('pop'), jobsEl = $('jobs'), happyEl = $('happy');
  const dateEl = $('date'), budgetEl = $('budget');
  const powerEl = $('power'), waterEl = $('water'), sewageEl = $('sewage'), trafficEl = $('traffic');
  const bars = { r: $('bar-r'), c: $('bar-c'), i: $('bar-i') };
  const vals = { r: $('val-r'), c: $('val-c'), i: $('val-i') };
  const taxVals = { r: $('tax-r'), c: $('tax-c'), i: $('tax-i') };
  const toastEl = $('toast');
  const pauseBtn = $('btn-pause');
  const toolBtns = Array.from(document.querySelectorAll('.tool'));
  const speedBtns = Array.from(document.querySelectorAll('.speed'));
  const subbarEl = $('subbar');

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
    const d = getDate(s);
    dateEl.textContent = `${d.year}年${d.month}月${d.day}日`;
    const net = (s.income || 0) - (s.expense || 0);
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

  return { update, toast, renderSubbar };
}