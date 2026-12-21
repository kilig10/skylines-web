import { getDate } from '../core/sim.js';

const $ = (id) => document.getElementById(id);

export function createHud() {
  const moneyEl = $('money'), popEl = $('pop'), jobsEl = $('jobs'), happyEl = $('happy');
  const dateEl = $('date'), budgetEl = $('budget');
  const powerEl = $('power'), waterEl = $('water');
  const bars = { r: $('bar-r'), c: $('bar-c'), i: $('bar-i') };
  const vals = { r: $('val-r'), c: $('val-c'), i: $('val-i') };
  const toastEl = $('toast');
  const pauseBtn = $('btn-pause');
  const toolBtns = Array.from(document.querySelectorAll('.tool'));
  const speedBtns = Array.from(document.querySelectorAll('.speed'));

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

    // 电力 / 供水：显示 "已用/总容量"，缺电、缺水或超负荷时变橙色
    const st = s.stats;
    if (st) {
      powerEl.textContent = `${fmt(st.powerUsed)}/${fmt(st.powerCap)}`;
      powerEl.classList.toggle('warn', st.powered < st.total || st.powerDemand > st.powerCap);
      waterEl.textContent = `${fmt(st.waterUsed)}/${fmt(st.waterCap)}`;
      waterEl.classList.toggle('warn', st.watered < st.total || st.waterDemand > st.waterCap);
    }

    for (const k of ['r', 'c', 'i']) {
      const v = Math.round(s.demand[k]);
      bars[k].style.width = v + '%';
      vals[k].textContent = v;
    }

    pauseBtn.textContent = s.paused ? '▶' : '⏸';
    pauseBtn.classList.toggle('active', s.paused);
    for (const b of speedBtns) b.classList.toggle('active', !s.paused && Number(b.dataset.speed) === s.speed);
    for (const b of toolBtns) b.classList.toggle('active', b.dataset.tool === tool);
  }

  return { update, toast };
}