// v1.9 界面模式：PC / 手机（可在主菜单自由切换，记忆在浏览器本地；默认「自动」按设备判断）
// 手机界面（body.ui-mobile）：底部大按钮工具坞 + 右侧浮动按钮列 + 底部抽屉面板（图层 / 需求税率 / 工具选项 / 主菜单）
const KEY = 'skylines-uimode';
let pref = 'auto'; // 'auto' | 'pc' | 'mobile'
const listeners = new Set();

export function uiPref() { return pref; }

export function isCoarsePointer() {
  return typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
}

function detectAuto() {
  if (isCoarsePointer()) return 'mobile';
  if (window.innerWidth <= 760) return 'mobile';
  return 'pc';
}

export function resolveUiMode() {
  return (pref === 'pc' || pref === 'mobile') ? pref : detectAuto();
}

export function isMobileUI() { return resolveUiMode() === 'mobile'; }

export function applyUiMode() {
  const m = resolveUiMode();
  const body = document.body;
  if (!body) return m;
  body.classList.toggle('ui-mobile', m === 'mobile');
  body.classList.toggle('ui-pc', m === 'pc');
  body.dataset.ui = m;
  for (const fn of listeners) { try { fn(m); } catch (_) {} }
  return m;
}

export function loadUiPref() {
  try {
    const v = localStorage.getItem(KEY);
    if (v === 'pc' || v === 'mobile' || v === 'auto') pref = v;
  } catch (_) {}
  return pref;
}

export function setUiPref(v) {
  pref = (v === 'pc' || v === 'mobile') ? v : 'auto';
  try { localStorage.setItem(KEY, pref); } catch (_) {}
  return applyUiMode();
}

export function onUiModeChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}