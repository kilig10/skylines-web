import { N, isBankCell } from './config.js';
import { rebuildBGrid, recountRoads, computeStats } from './city.js';

const KEY = 'skylines-web-autosave-v1';

export function serialize(s) {
  return {
    v: 1,
    roads: Array.from(s.roads),
    zones: Array.from(s.zones),
    buildings: s.buildings.map((b) => ({ ...b })),
    plants: (s.plants || []).map((p) => ({ ...p })),
    money: s.money,
    day: s.day,
    pop: s.pop,
    jobsFilled: s.jobsFilled,
    demand: { ...s.demand },
    happiness: s.happiness,
    speed: s.speed,
    paused: s.paused,
  };
}

export function applyData(s, data) {
  if (!data || data.v !== 1) throw new Error('存档格式不兼容');
  if (!Array.isArray(data.roads) || data.roads.length !== N * N) throw new Error('道路数据损坏');
  s.roads.set(data.roads);
  s.zones.set(data.zones);
  s.buildings = (data.buildings || []).map((b) => ({ ...b }));
  s.plants = (data.plants || [])
    .filter((p) => p && Number.isInteger(p.x) && Number.isInteger(p.z) && (p.kind === 'power' || p.kind === 'water'))
    .map((p) => ({ x: p.x, z: p.z, kind: p.kind }));
  // 旧存档里可能有格子落在新增的河道上：清掉那里的路/规划/建筑/设施
  for (let z = 0; z < N; z++) {
    for (let x = 0; x < N; x++) {
      if (!isBankCell(x, z)) continue;
      const i = z * N + x;
      s.roads[i] = 0;
      s.zones[i] = 0;
    }
  }
  s.buildings = s.buildings.filter((b) => Number.isInteger(b.x) && Number.isInteger(b.z) && !isBankCell(b.x, b.z));
  s.plants = s.plants.filter((p) => !isBankCell(p.x, p.z));
  s.money = Number(data.money) || 0;
  s.day = Number(data.day) || 0;
  s.pop = Number(data.pop) || 0;
  s.jobsFilled = Number(data.jobsFilled) || 0;
  s.demand = { r: 60, c: 45, i: 40, ...(data.demand || {}) };
  s.happiness = Number(data.happiness) || 75;
  s.speed = data.speed || 1;
  s.paused = !!data.paused;
  recountRoads(s);
  rebuildBGrid(s);
  s.stats = computeStats(s);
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