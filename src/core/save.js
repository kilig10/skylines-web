import { N, isBankCell, PLANT_SPECS, ECO, clamp, isElevType, isGroundType, ROAD_INFO, isTunnelType } from './config.js';
import { rebuildBGrid, recountRoads, computeStats } from './city.js';
import { updateTraffic } from './traffic.js';

const KEY = 'skylines-web-autosave-v1';

export function serialize(s) {
  return {
    v: 1,
    roads: Array.from(s.roads),
    zones: Array.from(s.zones),
    buildings: s.buildings.map((b) => ({ ...b })),
    plants: (s.plants || []).map((p) => ({ x: p.x, z: p.z, spec: p.spec })),
    taxes: { ...s.taxes },
    money: s.money,
    day: s.day,
    pop: s.pop,
    jobsFilled: s.jobsFilled,
    demand: { ...s.demand },
    happiness: s.happiness,
    speed: s.speed,
    paused: s.paused,
    maxPop: s.maxPop || 0,
    milestones: s.milestones || [],
    ledger: s.ledger || [],
    budget: s.budget || null,
  };
}

function normPlant(p) {
  if (!p || !Number.isInteger(p.x) || !Number.isInteger(p.z)) return null;
  // 旧版存档：{kind:'power'|'water'} → 换成对应的 1 级设施 spec
  let spec = p.spec;
  if (!spec) spec = p.kind === 'power' ? 'power1' : p.kind === 'water' ? 'water1' : null;
  if (!spec || !PLANT_SPECS[spec]) return null;
  return { x: p.x, z: p.z, spec };
}

export function applyData(s, data) {
  if (!data || data.v !== 1) throw new Error('存档格式不兼容');
  if (!Array.isArray(data.roads) || data.roads.length !== N * N) throw new Error('道路数据损坏');
  const roads = Uint8Array.from(data.roads, (v) => (v >= 0 && v <= 12 && ROAD_INFO[v] ? v : 0));
  s.roads.set(roads);
  s.zones.set(Uint8Array.from(data.zones || [], (v) => (v >= 0 && v <= 9 ? v : 0)));
  s.buildings = (data.buildings || [])
    .filter((b) => b && Number.isInteger(b.x) && Number.isInteger(b.z))
    .map((b) => ({ dens: 1, ...b }));
  s.plants = (data.plants || []).map(normPlant).filter(Boolean);
  const t = data.taxes || {};
  s.taxes = {
    r: clamp(Number.isFinite(t.r) ? t.r : ECO.baseTax, 0, ECO.maxTax),
    c: clamp(Number.isFinite(t.c) ? t.c : ECO.baseTax, 0, ECO.maxTax),
    i: clamp(Number.isFinite(t.i) ? t.i : ECO.baseTax, 0, ECO.maxTax),
  };
  // 河岸 / 河面上不能有普通道路、规划、建筑、设施（旧存档可能落在新增的河道上）：清掉
  for (let z = 0; z < N; z++) {
    for (let x = 0; x < N; x++) {
      if (!isBankCell(x, z)) continue;
      const i = z * N + x;
      if (s.roads[i] && !isElevType(s.roads[i]) && !isTunnelType(s.roads[i])) s.roads[i] = 0; // 高架桥与隧道允许跨河
      s.zones[i] = 0;
    }
  }
  s.buildings = s.buildings.filter((b) => !isBankCell(b.x, b.z) && !isGroundType(s.roads[b.z * N + b.x]));
  s.plants = s.plants.filter((p) => !isBankCell(p.x, p.z) && !s.roads[p.z * N + p.x]);
  s.money = Number(data.money) || 0;
  s.day = Number(data.day) || 0;
  s.pop = Number(data.pop) || 0;
  s.jobsFilled = Number(data.jobsFilled) || 0;
  s.demand = { r: 60, c: 45, i: 40, ...(data.demand || {}) };
  s.happiness = Number(data.happiness) || 75;
  s.speed = data.speed || 1;
  s.paused = !!data.paused;
  s.maxPop = Number(data.maxPop) || Math.round(s.pop || 0);
  s.milestones = Array.isArray(data.milestones) ? data.milestones.slice() : [];
  s.ledger = Array.isArray(data.ledger) ? data.ledger.slice(-12) : [];
  s.budget = data.budget || null;
  s.lastEvent = null;
  recountRoads(s);
  rebuildBGrid(s);
  s.stats = computeStats(s);
  updateTraffic(s);
  s.dirtyRoads = true;
  s.dirtyZones = true;
  s.dirtyBuildings = true;
  s._dayAcc = 0;
}

export function saveLocal(s) {
  try {
    localStorage.setItem(KEY, JSON.stringify(serialize(s)));
    return true;
  } catch (e) {
    return false;
  }
}

export function loadLocal(s) {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return false;
    applyData(s, JSON.parse(raw));
    return true;
  } catch (e) {
    return false;
  }
}

export function hasLocal() {
  try { return !!localStorage.getItem(KEY); } catch (e) { return false; }
}

export function exportFile(s) {
  const blob = new Blob([JSON.stringify(serialize(s))], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const d = new Date();
  const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}_${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}`;
  a.href = url;
  a.download = `skylines-${stamp}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}