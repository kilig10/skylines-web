// 极简 CDP 工具（Node 22+ 自带 WebSocket / fetch），用于本地 Edge / Chrome 无头冒烟测试
import { spawn, execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function findBrowser() {
  const cands = [
    process.env.BROWSER_PATH,
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  ].filter(Boolean);
  for (const p of cands) { try { if (fs.existsSync(p)) return p; } catch (_) {} }
  throw new Error('找不到浏览器：请设置环境变量 BROWSER_PATH 指向 Edge / Chrome 可执行文件');
}

export async function launchEdge({ port = 9333, profile = path.join(os.tmpdir(), 'skylines-smoke'), args = [], headless = true } = {}) {
  const browser = findBrowser();
  const dir = path.join(profile, `p-${Date.now()}-${Math.floor(Math.random() * 1e6)}`);
  const proc = spawn(browser, [
    `--remote-debugging-port=${port}`, `--user-data-dir=${dir}`,
    ...(headless ? ['--headless=new', '--window-size=1600,900', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'] : []),
    '--no-first-run', '--no-default-browser-check', '--hide-scrollbars',
    '--autoplay-policy=no-user-gesture-required', ...args, 'about:blank',
  ], { stdio: 'ignore' });
  let ver = null;
  for (let i = 0; i < 100; i++) {
    try { const r = await fetch(`http://127.0.0.1:${port}/json/version`); if (r.ok) { ver = await r.json(); break; } } catch (_) {}
    await sleep(250);
  }
  if (!ver) throw new Error('浏览器调试端口未就绪');
  proc.kill = () => { try { execSync(`taskkill /PID ${proc.pid} /T /F`, { stdio: 'ignore' }); } catch (_) { try { proc.kill('SIGKILL'); } catch (_) {} } };
  return { proc, ver };
}

export async function connect(port = 9333) {
  let list = [];
  for (let i = 0; i < 40; i++) {
    try { const r = await fetch(`http://127.0.0.1:${port}/json/list`); if (r.ok) { list = await r.json(); if (list.some((t) => t.type === 'page')) break; } } catch (_) {}
    await sleep(200);
  }
  const target = list.find((t) => t.type === 'page');
  if (!target) throw new Error('找不到页面 target');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('ws error')); });
  let id = 0; const pend = new Map(); const events = [];
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pend.has(m.id)) { const { res, rej } = pend.get(m.id); pend.delete(m.id); m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result); }
    else if (m.method) events.push(m);
  };
  const send = (method, params = {}) => new Promise((res, rej) => { const i = ++id; pend.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params })); });
  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error('EVAL: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
    return r.result.value;
  };
  await send('Runtime.enable'); await send('Page.enable'); await send('Log.enable');
  return {
    ws, send, evaluate, events,
    consoleErrors: () => events.filter((e) => (e.method === 'Runtime.consoleAPICalled' && (e.params.type === 'error' || e.params.type === 'warning')) ||
      e.method === 'Runtime.exceptionThrown' || (e.method === 'Log.entryAdded' && e.params.entry.level === 'error')).map((e) => {
      if (e.method === 'Runtime.consoleAPICalled') return `${e.params.type}: ` + e.params.args.map((a) => a.value ?? a.description ?? '').join(' ');
      if (e.method === 'Runtime.exceptionThrown') return 'EXC: ' + (e.params.exceptionDetails.exception?.description || e.params.exceptionDetails.text);
      return 'LOG: ' + e.params.entry.text;
    }),
    async setViewport(width, height, dsf = 1) { await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: dsf, mobile: false }); },
    async goto(url) { await send('Page.navigate', { url }); },
    async waitFor(expr, timeout = 60000, every = 400) {
      const t0 = Date.now();
      while (Date.now() - t0 < timeout) {
        try { if (await evaluate(expr)) return true; } catch (_) {}
        await sleep(every);
      }
      return false;
    },
  };
}