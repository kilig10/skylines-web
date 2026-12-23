// 天际线 Web 冒烟测试（v3.0）：先 npm run build，再 npm run test:smoke
// 启动一个本地静态服务器托管 dist/，用无头 Edge / Chrome 加载并逐项验证核心功能，最后打印 JSON 与报错列表。
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchEdge, connect, sleep } from './cdp.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
if (!fs.existsSync(path.join(DIST, 'index.html'))) {
  console.error('找不到 dist/index.html，请先运行 npm run build');
  process.exit(1);
}
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const server = http.createServer((req, res) => {
  try {
    const u = decodeURIComponent((req.url || '/').split('?')[0]);
    let fp = path.join(DIST, u === '/' ? 'index.html' : u);
    if (!fp.startsWith(DIST)) { res.writeHead(403); res.end(); return; }
    if (!fs.existsSync(fp) || fs.statSync(fp).isDirectory()) fp = path.join(DIST, 'index.html');
    res.writeHead(200, { 'Content-Type': MIME[path.extname(fp)] || 'application/octet-stream' });
    fs.createReadStream(fp).pipe(res);
  } catch (_) { res.writeHead(500); res.end(); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const PORT_HTTP = server.address().port;
const URL = `http://127.0.0.1:${PORT_HTTP}/`;
const PORT = 9300 + Math.floor(Math.random() * 60);
const { proc } = await launchEdge({ port: PORT, args: ['--use-angle=d3d11', '--enable-gpu'] });
const c = await connect(PORT);
const out = {};
const fails = [];
const ok = (name, cond) => { out[name] = cond; if (!cond) fails.push(name); };

try {
  await c.setViewport(1600, 900, 1);
  await c.goto(URL + '?v=' + Date.now());
  await sleep(800);
  await c.evaluate(`(() => { try { localStorage.clear(); } catch (_) {} })()`);
  await c.goto(URL + '?v=' + Date.now());
  const ready = await c.waitFor('!!(window.__skylines && window.__skylines.ready)', 120000, 400);
  if (!ready) throw new Error('页面未就绪（window.__skylines.ready 超时）');
  await sleep(1000);

  // 1) 启动 / 版本 / 主题
  ok('boot.version', (await c.evaluate(`window.__skylines.appVersion()`)) === '6.4.0');
  ok('boot.themes', (await c.evaluate(`window.__skylines.themes().includes('neon')`)) === true);
  ok('theme.neon', (await c.evaluate(`(() => { const k = window.__skylines; k.theme('neon'); const t = k.view.theme; k.theme('modern'); return t; })()`)) === 'neon');

  // 2) 难度：开局资金与需求系数
  out.difficulty = await c.evaluate(`(() => { const k = window.__skylines; const n = k.newGame('normal').money; const e = k.newGame('easy').money; const h = k.newGame('hard').money; k.newGame('normal'); return { n, e, h, diff: k.state.difficulty }; })()`);
  ok('difficulty.money', out.difficulty.e > out.difficulty.n && out.difficulty.h < out.difficulty.n);

  // 3) 新政策：开启后月度政策支出增加
  out.policies = await c.evaluate(`(() => { const k = window.__skylines, s = k.state; s.paused = true; const basePol = s.policies.oddEven; s.policies.oddEven = true; s.policies.wasteSort = true; s.policies.nightLight = true; k.advanceDays(2); const rem = s.day % 30; k.advanceDays(rem === 0 ? 30 : 30 - rem); return { basePol, expPolicy: s.budget && s.budget.expPolicy, policies: k.policies() }; })()`);
  ok('policies.cost', out.policies.expPolicy >= 1550);

  // 4) 存档安全：快照轮转 + 坏档自动回退
  out.snaps = await c.evaluate(`(() => { const k = window.__skylines, s = k.state; s.day = 7; k.saveNow(); s.day = 14; k.saveNow(); s.day = 21; k.saveNow(); s.day = 28; k.saveNow(); const sn = k.snaps(); const before = k.state.day; try { localStorage.setItem('skylines-web-autosave-v1', '{broken json'); } catch (_) {} const loaded = k.loadNow(); return { sn: sn.filter(Boolean).length, loaded, before, after: k.state.day, snaps: sn }; })()`);
  ok('save.snaps', out.snaps.sn >= 2);
  ok('save.fallback', out.snaps.loaded && out.snaps.after < out.snaps.before);

  // 5) 线路管理面板：加车 / 删除
  out.routes = await c.evaluate(`(() => { const k = window.__skylines, s = k.state; s.money = 9000000; s.busRoutes = [{ stops: [[257, 257], [262, 258], [267, 258]], color: '#2e86ff' }]; s.busExtra = {}; const shown = k.showRoutes(); const rows = document.querySelectorAll('#routes-body .route-row').length; const before = k.busEco().lines[0] ? k.busEco().lines[0].extra : 0; k.routesAct('add', 0); const after = k.busEco().lines[0].extra; k.routesAct('del', 0); const left = (s.busRoutes || []).length; k.hud.hideRoutes(); return { shown, rows, before, after, left }; })()`);
  ok('routes.panel', out.routes.shown && out.routes.rows >= 1);
  ok('routes.add', out.routes.after === out.routes.before + 1);
  ok('routes.del', out.routes.left === 0);

  // 6) 城市档案：统计格 + SVG 曲线
  out.archive = await c.evaluate(`(() => { const k = window.__skylines, s = k.state; s.ledger = []; for (let m = 0; m < 8; m++) s.ledger.push({ day: m * 30, income: 1000 + m * 100, expense: 800, net: 200 + m * 100, pop: 100 + m * 50, money: 20000 + m * 2000, happy: 70 + m, cong: 0.2 }); const shown = k.showArchive(); const cells = document.querySelectorAll('#archive-body .arch-cell').length; const lines = document.querySelectorAll('#archive-body svg polyline').length; k.hud.hideArchive(); return { shown, cells, lines }; })()`);
  ok('archive.data', out.archive.shown && out.archive.cells >= 8 && out.archive.lines >= 3);

  // 7) 无障碍：色弱配色改变图层读数颜色；减少动画开关生效；税率数字输入
  out.a11y = await c.evaluate(`(() => { const k = window.__skylines, s = k.state; s.money = 9000000; k.buildRoad(257, 257, 1); k.buildRoad(258, 257, 1); k.buildRoad(259, 257, 1); k.setDataView('traffic'); k.cvd(false); const c0 = k.dvReadout(257, 257).color; k.cvd(true); const c1 = k.dvReadout(257, 257).color; k.cvd(false); k.setDataView('none'); const rm = k.reducedMotion('on'); k.reducedMotion('auto'); const inp = document.getElementById('tax-r'); inp.value = '13'; inp.dispatchEvent(new Event('change')); const taxR = s.taxes.r; inp.value = '9'; inp.dispatchEvent(new Event('change')); return { c0, c1, changed: c0 !== c1, rm, taxR, taxBack: s.taxes.r }; })()`);
  ok('a11y.cvd', out.a11y.changed);
  ok('a11y.motion', out.a11y.rm.active === true);
  ok('a11y.taxInput', out.a11y.taxR === 13 && out.a11y.taxBack === 9);

  // 8) 任务引导升级：一键切换按钮 + 工具按钮高亮
  out.quest = await c.evaluate(`(() => { const k = window.__skylines, s = k.state; s.questHidden = false; s.quests = []; k.hud.update(s, 'none'); const go = document.getElementById('q-go'); const vis = !!go && !go.classList.contains('hidden'); const label = go ? go.textContent : ''; const glow = document.querySelectorAll('.tool.q-glow').length; if (go) go.click(); const toolNow = document.querySelector('.tool.active') ? document.querySelector('.tool.active').dataset.tool : ''; k.setTool('none'); return { vis, label, glow, toolNow }; })()`);
  ok('quest.go', out.quest.vis && out.quest.glow >= 1 && out.quest.toolNow === 'road');

  // 9) 音频：环境音（含挑战倒计时 / 季节分层 / 雷雨滴水）无异常
  out.audio = await c.evaluate(`(() => { const k = window.__skylines; window.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'mouse', bubbles: true })); try { k.audio.setAmbience({ dayF: 0.6, nightF: 0.4, rainF: 0.8, traffic: 0.5, season: 3, challengeLeft: 2 }); } catch (e) { return { err: String(e) }; } return { ready: k.audio.ready, amb: k.amb() }; })()`);
  ok('audio.ok', !out.audio.err);
  await sleep(600);

  // 9.5) v3.0 人车真实出行：只修路不建楼 → 本地无人生车（v3.1：城外高速的过境车不算本地出行）
  out.roading = await c.evaluate(`(async () => { const k = window.__skylines; k.newGame('normal'); const s = k.state; s.money = 9000000; for (let x = 255; x <= 269; x++) k.buildRoad(x, 257, 1); k.setDataView('none'); k.advanceDays(2); await new Promise((r) => setTimeout(r, 1200)); const a = k.view.agentStats(); return { roads: s.roadCount, buildings: s.buildings.length, cars: a.cars - a.extCars, peds: a.peds, home: a.tripHome }; })()`);
  ok('agent.roadsOnlyNoAgents', out.roading.roads > 0 && out.roading.buildings === 0 && out.roading.cars === 0 && out.roading.peds === 0 && out.roading.home === 0);

  // 9.8) v3.1 对外城际高速：新游戏自动铺两条进城高速（未接通）；在城区边缘接一条路 → 立即「已打通」+ 奖励 + 月报边贸收入字段
  out.external = await c.evaluate(`(() => { const k = window.__skylines; k.newGame('normal'); const s = k.state; const a = k.externalInfo(); const st = a.stubs[0]; const m0 = s.money; const err = k.buildRoad(st.end[0] + 1, st.end[1], 1); const b = k.externalInfo(); return { stubs: a.stubs.length, connected0: a.connected, end: st.end, err, m0, m1: s.money, connected1: b.connected, rewarded: b.rewarded, reward: b.reward, ev: s.lastEvent && /打通外部城市/.test(s.lastEvent.text || '') }; })()`);
  ok('external.highwayStubs', out.external.stubs === 2 && out.external.connected0 === false);
  ok('external.connectReward', out.external.err === null && out.external.connected1 === true && out.external.rewarded === true && out.external.reward === 5000 && out.external.m1 - out.external.m0 >= 4900 && out.external.ev === true); // 扣掉接路花费后仍净增约 ¥5,000

  // 10) 小演示城 + 结算（确认模拟、建造、月底结算不报错）
  out.demo = await c.evaluate(`(() => { const k = window.__skylines; k.newGame('normal'); const s = k.state; s.money = 9000000; for (let x = 255; x <= 269; x++) k.buildRoad(x, 257, 1); k.buildRoad(269, 258, 1); for (let x = 258; x <= 263; x++) k.zoneAt(x, 256, 1, 0); for (let x = 262; x <= 267; x++) k.zoneAt(x, 258, 2, 0); k.placePlant(256, 256, 'power1'); k.placePlant(269, 256, 'water1'); k.advanceDays(40); return { buildings: s.buildings.length, pop: Math.round(s.pop), ledger: s.ledger.length, money: Math.round(s.money), day: s.day }; })()`);
  ok('demo.buildings', out.demo.buildings > 0);

  // 10.5) v3.0：有居民 / 岗位后，早高峰应按时段出现通勤人车（且 mode=toWork）
  out.agents = await c.evaluate(`(async () => { const k = window.__skylines, s = k.state; s.day = 115; s._dayAcc = 0; s.paused = false; await new Promise((r) => setTimeout(r, 3200)); return k.view.agentStats(); })()`);
  ok('agent.buildingDriven', out.agents.tripHome > 0 && out.agents.tripWork > 0 && out.agents.cars - out.agents.extCars > 0 && out.agents.peds > 0 && out.agents.mode === 'toWork');
  ok('external.throughTraffic', out.agents.extCars > 0); // 城际高速上始终有过境车流（即便还没接路）

  out.errs = c.consoleErrors();
  ok('console.clean', out.errs.length === 0);

  console.log(JSON.stringify(out, null, 1));
  console.log(fails.length ? `\n❌ FAILED: ${fails.join(', ')}` : '\n✅ ALL PASS');
} catch (e) {
  console.log('FAIL', (e && e.stack) || e);
  console.log(JSON.stringify(out, null, 1));
  fails.push('exception');
} finally {
  try { c.ws.close(); } catch (_) {}
  try { proc.kill(); } catch (_) {}
  try { server.close(); } catch (_) {}
}
process.exit(fails.length ? 1 : 0);