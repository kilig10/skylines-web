import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

// ---------------------------------------------------------------------------
// 公共设施模型库（20 种）：
// 电力 3 级 / 供水 2 级 / 污水 2 级 / 垃圾 2 级 / 消防 / 医疗 2 级 / 教育 2 级 + 地标 6 座（v1.8）
// 全部带顶点色，合并成单个几何体；正面朝 +Z；一格约 8m × 8m
// ---------------------------------------------------------------------------
function colored(geo, hex) {
  if (geo.index) geo = geo.toNonIndexed();
  const c = new THREE.Color(hex);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}
function box(w, h, d, x, y, z, hex) {
  const g = new THREE.BoxGeometry(w, h, d);
  g.translate(x, y, z);
  return colored(g, hex);
}
function cyl(rTop, rBot, h, seg, x, y, z, hex, open = false) {
  const g = new THREE.CylinderGeometry(rTop, rBot, h, seg, 1, open);
  g.translate(x, y, z);
  return colored(g, hex);
}
function sphere(r, x, y, z, hex, seg = 14, phiLen = Math.PI) {
  const g = new THREE.SphereGeometry(r, seg, Math.max(6, seg >> 1), 0, Math.PI * 2, 0, phiLen);
  g.translate(x, y, z);
  return colored(g, hex);
}
function torus(r, tube, x, y, z, hex, rx = Math.PI / 2) {
  const g = new THREE.TorusGeometry(r, tube, 8, 20);
  g.rotateX(rx);
  g.translate(x, y, z);
  return colored(g, hex);
}
const pad = (hex = 0x8d8f8f) => box(7.4, 0.25, 7.4, 0, 0.125, 0, hex);
const done = (parts) => mergeGeometries(parts, false);

// 双曲线冷却塔：上细下粗，中间微鼓，开顶，塔口深色
function coolingTower(x, z, rBot, rTop, h, bodyHex = 0xb9bec2) {
  const parts = [];
  const rMid = Math.max(rBot, rTop) * 1.02;
  parts.push(cyl(rMid * 0.93, rBot, h * 0.5, 20, x, h * 0.25 + 0.25, z, bodyHex, true));
  parts.push(cyl(rTop, rMid * 0.93, h * 0.5, 20, x, h * 0.75 + 0.25, z, bodyHex, true));
  parts.push(cyl(rBot * 1.04, rBot * 1.04, 0.45, 20, x, 0.45, z, 0x8f9499));
  parts.push(cyl(rTop + 0.06, rTop + 0.06, 0.35, 20, x, h + 0.28, z, 0xd7dbde));
  parts.push(cyl(rTop - 0.08, rTop - 0.08, 0.12, 20, x, h + 0.1, z, 0x30343a));
  // 人字支撑
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    parts.push(box(0.16, 1.3, 0.16, x + Math.cos(a) * rBot * 0.94, 0.85, z + Math.sin(a) * rBot * 0.94, 0x7c8288));
  }
  return parts;
}
function chimney(x, z, r, h, hex = 0x8d939a, rings = true) {
  const parts = [];
  parts.push(cyl(r * 0.62, r, h, 14, x, 0.25 + h / 2, z, hex));
  if (rings) {
    parts.push(cyl(r * 0.66, r * 0.66, h * 0.13, 14, x, 0.25 + h * 0.84, z, 0xd0523f));
    parts.push(cyl(r * 0.7, r * 0.7, h * 0.07, 14, x, 0.25 + h * 0.72, z, 0xe8e8e8));
  }
  parts.push(cyl(r * 0.5, r * 0.56, 0.14, 14, x, 0.25 + h, z, 0x23272c));
  return parts;
}
// 带玻璃带与门的小楼
function block(w, h, d, x, z, wall, roof, win, { door = true, bands = 1 } = {}) {
  const parts = [];
  parts.push(box(w, h, d, x, 0.25 + h / 2, z, wall));
  parts.push(box(w + 0.24, 0.26, d + 0.24, x, 0.25 + h + 0.13, z, roof));
  for (let b = 0; b < bands; b++) {
    const y = 0.25 + h * (bands === 1 ? 0.72 : 0.32 + (b / Math.max(1, bands - 1)) * 0.52);
    parts.push(box(w * 0.84, Math.min(0.5, h * 0.18), 0.08, x, y, z + d / 2 + 0.01, win));
    parts.push(box(0.08, Math.min(0.5, h * 0.18), d * 0.8, x + w / 2 + 0.01, y, z, win));
  }
  if (door) parts.push(box(Math.min(1.0, w * 0.3), Math.min(1.7, h * 0.55), 0.1, x - w * 0.12, 0.25 + Math.min(1.7, h * 0.55) / 2, z + d / 2 + 0.02, 0x39434d));
  return parts;
}

// -------- 电力 --------
function makeGasPlant() { // power1 燃气电厂（220MW）
  const parts = [pad()];
  parts.push(...block(4.0, 3.6, 3.4, 1.4, 0.9, 0x9aa4ae, 0x565e66, 0x3a6d94, { bands: 2 }));
  parts.push(...chimney(3.0, -2.3, 0.56, 8.6));
  parts.push(...chimney(2.05, -2.9, 0.42, 5.4, 0x9aa0a6));
  parts.push(...coolingTower(-1.6, -1.55, 1.85, 1.5, 4.0));
  parts.push(box(1.3, 1.5, 1.1, -3.0, 0.9, 2.6, 0x7d858d));
  parts.push(box(0.9, 0.22, 0.9, -3.0, 1.75, 2.6, 0x4f565d));
  parts.push(box(1.9, 0.32, 0.32, -0.5, 0.75, -1.4, 0x767d84));
  parts.push(box(0.32, 0.32, 1.6, 0.4, 0.75, -0.7, 0x767d84));
  // 燃气储罐
  parts.push(cyl(0.72, 0.72, 1.9, 14, -2.5, 1.2, 0.9, 0xe4e7e9));
  parts.push(sphere(0.72, -2.5, 2.15, 0.9, 0xe9ecee));
  parts.push(cyl(0.74, 0.74, 0.28, 14, -2.5, 1.2, 0.9, 0xd9822b));
  return done(parts);
}
function makeCoalPlant() { // power2 燃煤电厂（620MW）
  const parts = [pad(0x808385)];
  // 锅炉主厂房（高）
  parts.push(box(3.6, 6.6, 3.6, 1.8, 3.55, -0.2, 0x8f9aa4));
  parts.push(box(3.86, 0.3, 3.86, 1.8, 6.98, -0.2, 0x4f585f));
  for (let i = 0; i < 3; i++) parts.push(box(3.2, 0.42, 0.08, 1.8, 2.2 + i * 1.7, 1.62, 0xffd98a));
  parts.push(box(0.08, 4.6, 2.8, 3.62, 3.9, -0.2, 0x3a5f7d));
  // 双冷却塔
  parts.push(...coolingTower(-2.15, -2.1, 1.62, 1.25, 5.2, 0xc3c7ca));
  parts.push(...coolingTower(-2.2, 1.0, 1.05, 0.82, 3.4, 0xbfc3c6));
  // 高烟囱
  parts.push(...chimney(3.05, -2.75, 0.62, 10.4, 0x878d94));
  // 储煤棚 + 煤堆
  parts.push(box(2.6, 1.3, 2.2, 0.1, 0.9, 2.6, 0x6d747b));
  parts.push(box(2.8, 0.2, 2.4, 0.1, 1.66, 2.6, 0x434a51));
  parts.push(cyl(0.2, 1.0, 0.8, 10, 0.1, 2.15, 2.6, 0x1d1f22));
  // 输煤栈桥
  parts.push(box(1.6, 0.42, 0.5, 1.6, 2.4, 1.2, 0x59626a));
  return done(parts);
}
function makeNuclearPlant() { // power3 核电站（2600MW）
  const parts = [pad(0x7c7f83)];
  // 安全壳（圆顶）
  parts.push(cyl(1.95, 2.0, 5.0, 20, 1.55, 2.75, 0.55, 0xd7d9d8));
  parts.push(sphere(1.95, 1.55, 5.25, 0.55, 0xe0e2e1, 20, Math.PI / 2));
  parts.push(torus(1.99, 0.1, 1.55, 4.2, 0.55, 0x8c9297));
  parts.push(box(0.5, 2.2, 0.1, 1.05, 1.35, 2.6, 0x39434d));
  // 反应堆辅助厂房
  parts.push(...block(2.4, 2.8, 2.6, -1.85, 1.4, 0xaab3ba, 0x59616a, 0xbfe0f5, { bands: 1 }));
  // 两座大型冷却塔
  parts.push(...coolingTower(-2.35, -2.0, 1.52, 1.1, 5.6, 0xcdd1d4));
  parts.push(...coolingTower(0.35, -2.55, 1.55, 1.12, 5.9, 0xc7cbce));
  // 输电架构
  parts.push(box(0.14, 3.2, 0.14, 3.1, 1.85, 2.7, 0x8a9198));
  parts.push(box(0.14, 3.2, 0.14, 2.1, 1.85, 2.7, 0x8a9198));
  parts.push(box(1.3, 0.14, 0.14, 2.6, 3.35, 2.7, 0x8a9198));
  parts.push(box(1.3, 0.14, 0.14, 2.6, 2.75, 2.7, 0x8a9198));
  return done(parts);
}

// -------- 供水 --------
function makeWaterSmall() { // water1 小型水站（260）
  const parts = [pad()];
  parts.push(...block(3.4, 3.0, 3.2, -1.7, 1.3, 0xa8b8c4, 0x44566a, 0x2a7fc0, { bands: 1 }));
  parts.push(box(1.2, 0.5, 1.0, -2.2, 3.75, 1.1, 0x6a7683));
  for (const [tx, tz] of [[1.9, -1.9], [1.9, 1.7]]) {
    parts.push(cyl(1.15, 1.15, 2.7, 16, tx, 1.6, tz, 0xdfe7ec));
    parts.push(cyl(1.19, 1.19, 0.42, 16, tx, 2.35, tz, 0x2a86c8));
    parts.push(cyl(0.2, 1.15, 0.55, 16, tx, 3.22, tz, 0xb9c6cf));
    parts.push(cyl(0.28, 0.3, 0.35, 8, tx, 3.66, tz, 0x5f6a73));
    parts.push(cyl(1.22, 1.22, 0.4, 16, tx, 0.45, tz, 0x8a949b));
  }
  parts.push(box(1.2, 0.34, 0.34, 0.6, 1.1, -0.2, 0x8b98a3));
  parts.push(box(0.34, 0.34, 3.4, 0.6, 1.1, 0.0, 0x8b98a3));
  parts.push(box(1.4, 0.42, 0.42, -3.55, 0.55, 0.0, 0x5d7890));
  return done(parts);
}
function makeWaterLarge() { // water2 大型水厂（820）
  const parts = [pad(0x868a8d)];
  // 主泵房
  parts.push(...block(3.2, 4.2, 3.0, -2.0, -1.4, 0x9fb2c0, 0x3c5064, 0x2a86c8, { bands: 3 }));
  parts.push(box(1.0, 0.6, 0.9, -2.4, 4.75, -1.4, 0x6a7683));
  // 四座储水罐（2×2）
  for (const [tx, tz] of [[1.2, -2.1], [1.2, 0.2], [2.3, 2.55]]) {
    parts.push(cyl(1.05, 1.05, 3.4, 16, tx, 1.95, tz, 0xe2eaef));
    parts.push(cyl(1.09, 1.09, 0.5, 16, tx, 2.9, tz, 0x2a86c8));
    parts.push(cyl(0.18, 1.05, 0.5, 16, tx, 3.9, tz, 0xb9c6cf));
    parts.push(cyl(1.12, 1.12, 0.4, 16, tx, 0.45, tz, 0x8a949b));
  }
  // 高架水塔
  for (const [lx, lz] of [[-1.9, 2.3], [-0.9, 2.3], [-1.9, 3.2], [-0.9, 3.2]]) {
    parts.push(box(0.14, 3.0, 0.14, lx, 1.75, lz, 0x7a8791));
  }
  parts.push(cyl(0.95, 0.95, 1.35, 16, -1.4, 3.95, 2.75, 0xd7e3ea));
  parts.push(cyl(0.98, 0.98, 0.3, 16, -1.4, 4.2, 2.75, 0x2a86c8));
  parts.push(cyl(0.15, 0.98, 0.42, 16, -1.4, 4.84, 2.75, 0xaebcc6));
  // 管道
  parts.push(box(3.6, 0.34, 0.34, -0.2, 0.95, -1.1, 0x8b98a3));
  parts.push(box(0.34, 0.34, 4.2, 0.3, 0.95, 0.9, 0x8b98a3));
  parts.push(box(1.4, 0.42, 0.42, -3.55, 0.55, 0.0, 0x5d7890));
  return done(parts);
}

// -------- 污水 --------
function clarifier(x, z, r, h, waterHex = 0x5d6b4a) { // 圆形沉淀池
  const parts = [];
  parts.push(cyl(r, r, h, 20, x, 0.25 + h / 2, z, 0x9aa1a6, true));
  parts.push(cyl(r * 0.94, r * 0.94, 0.1, 20, x, 0.25 + h * 0.86, z, waterHex));
  parts.push(torus(r, 0.09, x, 0.25 + h, z, 0xb8bfc4));
  parts.push(cyl(0.12, 0.12, h + 0.5, 8, x, 0.25 + (h + 0.5) / 2, z, 0x7d848a));
  parts.push(box(r * 1.7, 0.1, 0.14, x, 0.3 + h + 0.32, z, 0xd0d5d9));
  return parts;
}
function makeSewageSmall() { // sewage1 小型污水厂（320）
  const parts = [pad(0x7f8285)];
  parts.push(...block(2.8, 2.6, 2.6, -1.9, -1.6, 0x9aa6ae, 0x4a5560, 0x4b7a5a, { bands: 1 }));
  parts.push(...clarifier(1.5, -1.3, 1.75, 1.1, 0x66704a));
  parts.push(box(2.8, 0.5, 2.2, 0.1, 0.5, 2.0, 0x888f94));
  parts.push(box(2.5, 0.2, 1.9, 0.1, 0.72, 2.0, 0x5d6b4a));
  // 曝气小格
  for (let i = 0; i < 3; i++) parts.push(box(0.72, 0.16, 1.7, -0.85 + i * 0.95, 0.83, 2.0, 0x7b7a52));
  parts.push(box(0.34, 0.34, 1.6, -0.6, 0.85, -0.2, 0x8b98a3));
  parts.push(box(1.2, 0.42, 0.42, -3.5, 0.55, 0.0, 0x5d6b5a));
  return done(parts);
}
function makeSewageLarge() { // sewage2 大型污水厂（980）
  const parts = [pad(0x787c80)];
  parts.push(...block(3.0, 3.8, 2.8, -2.05, -1.7, 0x93a1ab, 0x3f4c58, 0x4b7a5a, { bands: 2 }));
  parts.push(...clarifier(1.55, -2.05, 1.45, 1.1, 0x66704a));
  parts.push(...clarifier(2.35, 0.9, 1.1, 1.0, 0x6f7552));
  // 大型曝气池 2×2
  for (let ix = 0; ix < 2; ix++) for (let iz = 0; iz < 2; iz++) {
    const bx = -2.1 + ix * 1.72, bz = 1.0 + iz * 1.7;
    parts.push(box(1.62, 0.55, 1.6, bx, 0.52, bz, 0x8f969b));
    parts.push(box(1.42, 0.16, 1.4, bx, 0.76, bz, ix === iz ? 0x767d52 : 0x687550));
    parts.push(cyl(0.28, 0.28, 0.1, 10, bx, 0.86, bz, 0xd7dbde));
  }
  parts.push(box(0.36, 0.36, 3.2, -0.4, 0.95, 1.3, 0x8b98a3));
  parts.push(box(1.4, 0.46, 0.46, -3.5, 0.58, 0.0, 0x5d6b5a));
  // 加氯间小罐
  parts.push(cyl(0.5, 0.5, 1.5, 12, 3.2, 1.0, 3.0, 0xe3e7ea));
  parts.push(sphere(0.5, 3.2, 1.75, 3.0, 0xe8ebee));
  return done(parts);
}

// -------- 垃圾 --------
function makeGarbageTransfer() { // garbage1 垃圾中转站
  const parts = [pad(0x8a8d8f)];
  parts.push(box(4.4, 2.6, 3.4, -0.9, 1.55, -1.2, 0x9ca9a0));
  parts.push(box(4.7, 0.24, 3.7, -0.9, 2.98, -1.2, 0x4a6e5a));
  parts.push(box(2.2, 1.9, 0.1, -0.9, 1.25, 0.52, 0x39434d));
  parts.push(box(3.8, 0.36, 0.08, -0.9, 2.55, 0.52, 0x3c7a5c));
  // 压缩箱 / 垃圾桶（绿、蓝、灰）
  const cols = [0x2f8f5a, 0x2f7fc2, 0x5c666e, 0x2f8f5a, 0x8a8f37];
  for (let i = 0; i < 5; i++) {
    parts.push(box(0.95, 1.0, 1.25, 1.25 + (i % 2) * 1.15 - 0.55, 0.75, 1.05 + Math.floor(i / 2) * 1.55, cols[i]));
    parts.push(box(1.0, 0.13, 1.3, 1.25 + (i % 2) * 1.15 - 0.55, 1.3, 1.05 + Math.floor(i / 2) * 1.55, 0x2d3238));
  }
  // 小卡车
  parts.push(box(1.25, 1.0, 2.1, -2.6, 0.85, 2.2, 0x2f8f5a));
  parts.push(box(1.2, 0.72, 0.9, -2.6, 0.72, 3.55, 0xe7eaec));
  for (const [wx, wz] of [[-3.25, 1.6], [-1.95, 1.6], [-3.25, 3.0], [-1.95, 3.0]]) {
    parts.push(cyl(0.28, 0.28, 0.18, 10, wx, 0.42, wz, 0x1e2125));
  }
  return done(parts);
}
function makeGarbageIncinerator() { // garbage2 垃圾焚烧厂
  const parts = [pad(0x7d8084)];
  parts.push(...block(4.2, 4.6, 3.6, 0.6, -0.9, 0xa6a09a, 0x52575e, 0xf2c14e, { bands: 2 }));
  parts.push(box(1.8, 5.6, 1.8, -2.2, 3.05, -1.5, 0x8f989f));
  parts.push(box(2.06, 0.24, 2.06, -2.2, 5.95, -1.5, 0x4b5259));
  parts.push(...chimney(-2.2, -1.5, 0.5, 11.2, 0x9aa0a6));
  // 垃圾料坑
  parts.push(box(3.2, 1.5, 2.2, 0.4, 1.0, 2.3, 0x6b7176));
  parts.push(box(2.9, 0.3, 1.9, 0.4, 1.72, 2.3, 0x4b5044));
  parts.push(box(2.5, 0.16, 1.5, 0.4, 1.84, 2.3, 0x7d7a4a));
  // 送风管
  parts.push(box(2.4, 0.32, 0.32, -0.6, 2.0, 1.0, 0x8b98a3));
  return done(parts);
}

// -------- 消防 --------
function makeFireStation() { // fire1 消防局
  const parts = [pad(0x939598)];
  // 主楼：红砖墙 + 三个车库门
  parts.push(box(4.6, 3.4, 3.6, -0.7, 1.95, -1.2, 0xb84a3c));
  parts.push(box(4.86, 0.28, 3.86, -0.7, 3.78, -1.2, 0xe4e6e8));
  parts.push(box(4.4, 0.36, 0.1, -0.7, 3.35, 0.62, 0xe4e6e8));
  for (let i = 0; i < 3; i++) {
    parts.push(box(1.15, 2.2, 0.1, -2.0 + i * 1.32, 1.4, 0.62, 0x3a424b));
    parts.push(box(1.0, 0.14, 0.06, -2.0 + i * 1.32, 2.35, 0.68, 0xffd23f));
  }
  // 训练塔
  parts.push(box(1.3, 7.2, 1.3, 2.65, 3.85, -2.5, 0xc7ccd0));
  parts.push(box(1.5, 0.22, 1.5, 2.65, 7.55, -2.5, 0x8f3a30));
  parts.push(box(0.9, 0.8, 0.08, 2.65, 6.2, -1.83, 0x2c343c));
  parts.push(box(0.9, 0.8, 0.08, 2.65, 4.3, -1.83, 0x2c343c));
  // 停机坪空地 + 消防车
  parts.push(box(2.9, 0.08, 1.2, -1.5, 0.29, 2.2, 0x7d8286));
  parts.push(box(1.2, 0.9, 2.3, -1.9, 0.82, 2.25, 0xc8342a));
  parts.push(box(1.16, 0.6, 0.8, -1.9, 0.74, 3.25, 0xdfe4e8));
  parts.push(box(1.24, 0.18, 0.5, -1.9, 1.35, 2.5, 0xe7eaec));
  parts.push(box(0.6, 0.08, 0.2, -1.9, 1.52, 2.6, 0x2f7fe0));
  for (const [wx, wz] of [[-2.52, 1.55], [-1.28, 1.55], [-2.52, 3.0], [-1.28, 3.0]]) {
    parts.push(cyl(0.27, 0.27, 0.18, 10, wx, 0.42, wz, 0x1e2125));
  }
  return done(parts);
}

// -------- 医疗 --------
function redCross(cx, cy, cz, s, thick, hex = 0xe23b30) { // 朝 +Z 的红十字
  const parts = [];
  parts.push(box(s, thick, 0.1, cx, cy, cz, hex));
  parts.push(box(thick, s, 0.1, cx, cy, cz, hex));
  return parts;
}
function makeClinic() { // health1 社区诊所
  const parts = [pad(0x9a9d9f)];
  parts.push(...block(4.2, 3.2, 3.4, -0.4, -0.9, 0xe9edf0, 0x4f7fa6, 0x5f9ac7, { bands: 2 }));
  parts.push(box(3.6, 0.38, 0.1, -0.4, 2.85, 0.82, 0x2f7fbe));
  parts.push(...redCross(-0.4, 4.45, -0.9 + 1.72, 1.0, 0.34));
  parts.push(box(1.1, 0.1, 1.1, -0.4, 4.05, -0.9, 0x4f7fa6));
  // 入口坡道与雨棚
  parts.push(box(1.9, 0.14, 1.2, -1.1, 2.55, 1.85, 0x3a6d94));
  parts.push(box(0.18, 2.3, 0.18, -1.9, 1.4, 2.3, 0x8f989f));
  parts.push(box(0.18, 2.3, 0.18, -0.3, 1.4, 2.3, 0x8f989f));
  // 救护车
  parts.push(box(1.1, 1.15, 2.2, 2.2, 0.85, 2.0, 0xf0f2f4));
  parts.push(box(1.12, 0.26, 2.0, 2.2, 0.78, 2.0, 0xe23b30));
  parts.push(box(0.9, 0.34, 0.08, 2.2, 1.3, 2.18, 0x2f4b66));
  for (const [wx, wz] of [[1.6, 1.35], [2.8, 1.35], [1.6, 2.75], [2.8, 2.75]]) {
    parts.push(cyl(0.25, 0.25, 0.16, 10, wx, 0.4, wz, 0x1e2125));
  }
  return done(parts);
}
function makeHospital() { // health2 综合医院
  const parts = [pad(0x94979a)];
  // 主楼（高层）
  parts.push(box(3.4, 8.4, 3.6, -1.2, 4.45, -1.5, 0xeef1f3));
  parts.push(box(3.66, 0.28, 3.86, -1.2, 8.78, -1.5, 0x4f7fa6));
  for (let f = 0; f < 5; f++) {
    parts.push(box(3.0, 0.5, 0.08, -1.2, 1.9 + f * 1.4, 0.32, 0x6fa8d6));
    parts.push(box(0.08, 0.5, 3.1, 0.52, 1.9 + f * 1.4, -1.5, 0x6fa8d6));
  }
  parts.push(box(1.6, 1.9, 0.1, -1.7, 1.3, 0.34, 0x2f4b66));
  // 裙楼（门诊）
  parts.push(box(3.4, 2.6, 2.6, 1.7, 1.55, 1.4, 0xe4e9ec));
  parts.push(box(3.66, 0.24, 2.86, 1.7, 2.97, 1.4, 0x4f7fa6));
  parts.push(box(2.8, 0.5, 0.08, 1.7, 2.1, 2.72, 0x6fa8d6));
  parts.push(box(1.2, 1.5, 0.1, 1.4, 1.05, 2.74, 0x2f4b66));
  // 屋顶红十字 + 直升机坪
  parts.push(...redCross(-1.2, 9.5, -1.5, 1.7, 0.55));
  parts.push(box(1.5, 0.08, 1.5, -1.2, 8.95, -1.5, 0x7d868e));
  // 侧面连廊
  parts.push(box(1.2, 1.0, 0.9, 0.2, 2.4, 1.4, 0xc7d0d6));
  return done(parts);
}

// -------- 教育 --------
function makePrimarySchool() { // edu1 小学
  const parts = [pad(0x989b9d)];
  // 主教学楼（橙红屋顶）
  parts.push(box(4.4, 3.0, 2.8, -0.9, 1.75, -1.75, 0xf0d9b5));
  parts.push(box(4.7, 0.34, 3.1, -0.9, 3.42, -1.75, 0xc9603c));
  for (let f = 0; f < 2; f++) for (let i = 0; i < 4; i++) {
    parts.push(box(0.62, 0.62, 0.08, -2.45 + i * 1.05, 1.25 + f * 1.15, -0.34, 0x6fa8d6));
  }
  // 侧翼
  parts.push(box(1.8, 3.0, 1.9, 1.9, 1.75, -0.9, 0xf0d9b5));
  parts.push(box(2.06, 0.3, 2.16, 1.9, 3.4, -0.9, 0xc9603c));
  parts.push(box(0.9, 1.5, 0.1, 1.9, 1.0, 0.06, 0x4a6f45));
  // 操场 + 跑道
  parts.push(box(3.6, 0.08, 2.0, -1.3, 0.29, 2.1, 0xb4553c));
  parts.push(box(2.9, 0.1, 1.4, -1.3, 0.33, 2.1, 0x5f9a55));
  // 旗杆
  parts.push(cyl(0.06, 0.06, 3.4, 6, 1.8, 1.95, 2.3, 0xc7ccd0));
  parts.push(box(0.95, 0.6, 0.05, 2.3, 3.35, 2.3, 0xd8342a));
  // 滑梯
  parts.push(box(0.5, 0.9, 0.5, 0.6, 0.7, 2.6, 0x3a7fc2));
  parts.push(box(0.3, 1.7, 1.2, 1.0, 0.8, 2.75, 0xe7b93b));
  return done(parts);
}
function makeUniversity() { // edu2 大学
  const parts = [pad(0x94979a)];
  // 主楼（带柱廊与钟楼）
  parts.push(box(4.8, 4.2, 3.0, -0.4, 2.35, -1.7, 0xd9c9b0));
  parts.push(box(5.1, 0.36, 3.3, -0.4, 4.62, -1.7, 0x6d7a86));
  for (let i = 0; i < 5; i++) {
    parts.push(cyl(0.2, 0.22, 3.9, 10, -2.4 + i * 1.0, 2.2, -0.2, 0xe9e2d4));
  }
  parts.push(box(5.0, 0.34, 0.8, -0.4, 4.2, -0.2, 0xcfc0a8));
  parts.push(box(4.4, 0.45, 0.08, -0.4, 1.1, -0.16, 0x59616a));
  // 钟楼
  parts.push(box(1.5, 8.2, 1.5, -0.4, 4.35, -1.7, 0xe2d5be));
  parts.push(box(1.74, 0.3, 1.74, -0.4, 8.55, -1.7, 0x6d7a86));
  parts.push(cyl(0.05, 1.1, 1.5, 4, -0.4, 9.45, -1.7, 0x4f6f8a));
  parts.push(cyl(0.62, 0.62, 0.1, 16, -0.4, 7.6, -0.92, 0xf5f1e6));
  parts.push(box(0.08, 0.42, 0.06, -0.4, 7.72, -0.86, 0x2b2f36));
  parts.push(box(0.3, 0.07, 0.06, -0.32, 7.6, -0.86, 0x2b2f36));
  // 两翼
  parts.push(box(2.2, 3.2, 2.4, 3.2, 1.85, -1.2, 0xd1c0a6));
  parts.push(box(2.46, 0.3, 2.66, 3.2, 3.6, -1.2, 0x6d7a86));
  for (let f = 0; f < 2; f++) for (let i = 0; i < 2; i++) {
    parts.push(box(0.55, 0.66, 0.08, 2.75 + i * 0.9, 1.35 + f * 1.1, 0.02, 0x6fa8d6));
  }
  // 草坪 + 步道
  parts.push(box(4.0, 0.07, 1.6, -0.4, 0.28, 1.85, 0x5a9150));
  parts.push(box(1.2, 0.09, 2.4, -0.6, 0.29, 1.6, 0xb9b3a4));
  // 树
  for (const [tx, tz] of [[-2.4, 2.3], [1.6, 2.3], [3.1, 2.4]]) {
    parts.push(cyl(0.14, 0.18, 1.1, 8, tx, 0.85, tz, 0x6b4f33));
    parts.push(sphere(0.62, tx, 1.7, tz, 0x3f7a3c));
  }
  return done(parts);
}

// -------- 治安 --------
function makePoliceStation() { // police1 派出所
  const parts = [pad(0x8f9296)];
  parts.push(...block(3.6, 3.4, 3.4, 0.2, -0.6, 0xdfe4e8, 0x2f5f9e, 0x3b6ea8, { bands: 2 }));
  parts.push(box(3.9, 0.42, 3.7, 0.2, 3.75, -0.6, 0x2457a6));
  parts.push(box(1.3, 0.44, 0.14, 0.2, 3.05, 1.14, 0x1f4fa0));
  parts.push(cyl(0.34, 0.34, 0.14, 16, 0.2, 4.05, 1.1, 0x2b62c4));
  // 车库
  parts.push(...block(1.9, 2.0, 2.2, 2.75, 2.2, 0xc9ced3, 0x5c646c, 0x33404d, { door: false }));
  // 警车
  parts.push(box(1.05, 0.5, 1.9, -2.45, 0.72, 2.3, 0xf0f2f4));
  parts.push(box(1.09, 0.28, 0.8, -2.45, 0.7, 2.3, 0x2457a6));
  parts.push(box(0.46, 0.14, 0.22, -2.45, 1.14, 2.3, 0x2a63c8));
  // 旗杆
  parts.push(cyl(0.05, 0.05, 3.1, 6, -3.1, 1.8, -2.7, 0xb9c0c7));
  parts.push(box(0.85, 0.5, 0.05, -2.68, 2.95, -2.7, 0xc8322e));
  return done(parts);
}
function makePoliceHQ() { // police2 警察总局
  const parts = [pad(0x898d92)];
  parts.push(...block(4.6, 6.2, 4.0, 0, -0.2, 0xd8dee4, 0x2d5da3, 0x3a72b5, { bands: 4 }));
  parts.push(box(5.0, 0.5, 4.4, 0, 0.25 + 6.2 + 0.3, -0.2, 0x2457a6));
  parts.push(box(2.4, 1.0, 0.16, 0, 5.9, 1.85, 0x1f4fa0));
  parts.push(box(1.7, 0.62, 0.15, 0, 5.9, 1.95, 0xd9e2ee));
  parts.push(cyl(0.06, 0.08, 2.2, 6, 1.5, 7.6, -1.4, 0xaab3bc));
  parts.push(...block(1.7, 2.3, 2.8, -3.0, 1.5, 0xc6ccd2, 0x5c646c, 0x33404d, { door: false }));
  parts.push(...block(1.7, 2.3, 2.8, 3.0, 1.5, 0xc6ccd2, 0x5c646c, 0x33404d, { door: false }));
  for (const [px, col] of [[-2.5, 0x2a63c8], [0.3, 0x2a63c8], [2.7, 0xc8322e]]) {
    parts.push(box(0.98, 0.5, 1.85, px, 0.74, 3.05, 0xf0f2f4));
    parts.push(box(0.44, 0.14, 0.22, px, 1.13, 3.05, col));
  }
  return done(parts);
}

// -------- 公园 --------
function makeParkSmall() { // park1 社区公园
  const parts = [box(7.4, 0.22, 7.4, 0, 0.11, 0, 0x5f9455)];
  parts.push(box(1.1, 0.09, 7.0, 0, 0.27, 0, 0xcfc6b2));
  parts.push(box(7.0, 0.09, 1.1, 0, 0.27, 0, 0xcfc6b2));
  parts.push(cyl(1.0, 1.1, 0.5, 16, 0, 0.5, 0, 0xb9b3a6));
  parts.push(cyl(0.78, 0.78, 0.1, 16, 0, 0.72, 0, 0x4fa7d8));
  parts.push(cyl(0.12, 0.16, 0.9, 8, 0, 1.05, 0, 0xd7dde2));
  parts.push(sphere(0.3, 0, 1.6, 0, 0xcfeaf8, 10));
  for (const [tx, tz, col] of [[-2.5, -2.4, 0x3e7a3c], [2.4, -2.6, 0x4a8a42], [-2.6, 2.3, 0x387236], [2.6, 2.2, 0x4f9146], [-1.9, 0.7, 0x3f8040], [1.9, -0.9, 0x468a44]]) {
    parts.push(cyl(0.12, 0.16, 1.3, 7, tx, 0.85, tz, 0x6b4f33));
    parts.push(sphere(0.8, tx, 1.85, tz, col, 10));
    parts.push(sphere(0.52, tx + 0.42, 2.15, tz - 0.22, col, 8));
  }
  for (const [bx, bz] of [[-1.5, -1.3], [1.6, 1.2]]) {
    parts.push(box(1.2, 0.12, 0.42, bx, 0.55, bz, 0x8a5a34));
    parts.push(box(1.2, 0.42, 0.1, bx, 0.78, bz - 0.2, 0x8a5a34));
  }
  parts.push(cyl(0.05, 0.07, 2.8, 6, -3.0, 1.6, 3.0, 0x3d4248));
  parts.push(sphere(0.16, -3.0, 3.05, 3.0, 0xffe2a0, 8));
  return done(parts);
}
function makeParkLarge() { // park2 中央公园
  const parts = [box(7.4, 0.22, 7.4, 0, 0.11, 0, 0x5a9050)];
  parts.push(cyl(3.05, 3.05, 0.09, 28, 0, 0.26, 0, 0xd2c9b5));
  parts.push(cyl(2.45, 2.45, 0.1, 28, 0, 0.275, 0, 0x609655));
  parts.push(cyl(1.55, 1.55, 0.14, 24, -1.4, 0.32, 1.2, 0x4a9fd4));
  parts.push(box(3.3, 0.14, 0.5, -0.3, 0.44, 0.3, 0x9b6b3f));
  for (const [tx, tz, col, r] of [[-2.7, -2.5, 0x35703a, 1.2], [2.6, -2.4, 0x3f7f3e, 1.1], [2.7, 2.6, 0x4a8a44, 1.2], [-2.6, 2.5, 0x35703a, 0.95], [0.4, -1.8, 0x488a46, 0.9], [0.6, 2.4, 0x3f8040, 1.0]]) {
    parts.push(cyl(0.16 * r, 0.22 * r, 1.5 * r, 8, tx, 0.9, tz, 0x6b4f33));
    parts.push(sphere(0.95 * r, tx, 2.0 * r, tz, col, 12));
    parts.push(sphere(0.66 * r, tx + 0.5 * r, 2.5 * r, tz - 0.25 * r, col, 10));
    parts.push(sphere(0.6 * r, tx - 0.45 * r, 2.4 * r, tz + 0.3 * r, col, 10));
  }
  // 音乐亭
  parts.push(cyl(0.95, 0.95, 0.18, 12, 1.55, 0.45, -0.1, 0xcfc6b2));
  for (let i = 0; i < 6; i++) { const a = (i / 6) * Math.PI * 2; parts.push(cyl(0.07, 0.07, 2.2, 6, 1.55 + Math.cos(a) * 0.8, 1.6, -0.1 + Math.sin(a) * 0.8, 0xeae6dc)); }
  parts.push(cyl(1.15, 0.2, 0.8, 12, 1.55, 3.05, -0.1, 0x8a3b2f));
  // 喷泉
  parts.push(cyl(0.6, 0.68, 0.4, 14, 0, 0.5, 0, 0xbfb9ac));
  parts.push(cyl(0.46, 0.46, 0.08, 14, 0, 0.7, 0, 0x59b4e0));
  parts.push(sphere(0.24, 0, 1.05, 0, 0xd7effc, 10));
  return done(parts);
}

// -------- 公交 --------
function makeBusDepot() { // bus1 公交总站
  const parts = [pad(0x8c8f92)];
  parts.push(...block(2.2, 2.1, 2.4, -2.3, -1.9, 0xe8eaec, 0x3f8a4a, 0x3a72b5, { bands: 1 }));
  parts.push(box(5.2, 0.22, 3.2, 0.9, 3.25, -1.7, 0x3f8a4a));
  for (const [px, pz] of [[-1.3, -3.0], [3.1, -3.0], [-1.3, -0.4], [3.1, -0.4]]) parts.push(cyl(0.1, 0.1, 3.05, 8, px, 1.78, pz, 0xcfd4d8));
  for (const bz of [0.7, 2.5]) {
    parts.push(box(1.85, 1.45, 1.15, 0.7, 1.02, bz, 0x3f9a55));
    parts.push(box(1.89, 0.42, 1.19, 0.7, 1.3, bz, 0xdfeaf2));
    parts.push(box(1.89, 0.3, 1.19, 0.7, 0.6, bz, 0xf1c93c));
  }
  parts.push(cyl(0.06, 0.06, 2.4, 6, 3.0, 1.45, 2.7, 0x9aa2a9));
  parts.push(box(0.9, 0.5, 0.08, 3.0, 2.5, 2.7, 0x2f7fd6));
  return done(parts);
}
function makeBusHub() { // bus2 公交枢纽
  const parts = [pad(0x878a8d)];
  parts.push(...block(4.2, 4.4, 3.2, -0.5, -1.5, 0xe4e8ec, 0x2f7fd6, 0x3a72b5, { bands: 3 }));
  parts.push(box(4.6, 0.4, 3.6, -0.5, 4.85, -1.5, 0x2f7fd6));
  parts.push(box(5.8, 0.2, 2.3, 0.5, 3.05, 2.4, 0xd8dde2));
  for (const px of [-1.9, 0.5, 3.0]) parts.push(cyl(0.09, 0.09, 2.85, 8, px, 1.67, 2.4, 0xbfc6cc));
  for (const [bx, col] of [[-1.3, 0x3f9a55], [0.8, 0x2f7fd6], [2.9, 0x3f9a55]]) {
    parts.push(box(1.7, 1.5, 1.25, bx, 1.05, 3.05, col));
    parts.push(box(1.74, 0.42, 1.29, bx, 1.34, 3.05, 0xdfeaf2));
    parts.push(box(1.74, 0.3, 1.29, bx, 0.62, 3.05, 0xf1c93c));
  }
  return done(parts);
}


// ---------------------------------------------------------------------------
// 地标（v1.8）：6 座独一无二的城市名片，模型比普通设施大一圈，夜景更醒目
// ---------------------------------------------------------------------------
function rbox(w, h, d, x, y, z, hex, rx = 0, ry = 0, rz = 0) {
  const g = new THREE.BoxGeometry(w, h, d);
  if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
  g.translate(x, y, z);
  return colored(g, hex);
}
function rgeo(geo, hex, x, y, z, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) {
  if (sx !== 1 || sy !== 1 || sz !== 1) geo.scale(sx, sy, sz);
  if (rx) geo.rotateX(rx); if (ry) geo.rotateY(ry); if (rz) geo.rotateZ(rz);
  geo.translate(x, y, z);
  return colored(geo, hex);
}

function makeLandmarkFerris() { // lm_ferris 滨江摩天轮
  const parts = [pad(0x6c7a88)];
  const cy = 6.7, R = 5.1;
  // A 字形支架
  for (const sgn of [-1, 1]) {
    parts.push(rbox(0.3, 7.6, 0.3, sgn * 1.75, 3.9, 0.45, 0xe6ebf0, 0, 0, -sgn * 0.42));
    parts.push(rbox(0.3, 7.6, 0.3, sgn * 1.75, 3.9, -0.45, 0xe6ebf0, 0, 0, -sgn * 0.42));
  }
  parts.push(rbox(3.8, 0.24, 0.24, 0, 5.0, 0.45, 0xbfc7cf));
  parts.push(rbox(3.8, 0.24, 0.24, 0, 5.0, -0.45, 0xbfc7cf));
  // 轮毂（轴沿 Z）
  parts.push(rgeo(new THREE.CylinderGeometry(0.42, 0.42, 0.9, 14), 0x8f99a3, 0, cy, 0, Math.PI / 2));
  // 外圈双环 + 辐条
  parts.push(rgeo(new THREE.TorusGeometry(R, 0.2, 8, 44), 0xf1f4f7, 0, cy, 0.12));
  parts.push(rgeo(new THREE.TorusGeometry(R, 0.2, 8, 44), 0xf1f4f7, 0, cy, -0.12));
  parts.push(rgeo(new THREE.TorusGeometry(R * 0.55, 0.11, 6, 30), 0xd9dfe5, 0, cy, 0.12));
  parts.push(rgeo(new THREE.TorusGeometry(R * 0.55, 0.11, 6, 30), 0xd9dfe5, 0, cy, -0.12));
  const GOND = [0xd9453c, 0x2f7fd6, 0xf2c14e, 0x3f9a55, 0xa25bd6, 0x18a6b8];
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * Math.PI * 2;
    for (const zz of [0.12, -0.12]) parts.push(rbox(0.08, R, 0.08, Math.cos(a) * R * 0.5, cy + Math.sin(a) * R * 0.5, zz, 0xcdd4db, 0, 0, a + Math.PI / 2));
    if (i % 2 === 0) {
      const gx = Math.cos(a) * R, gy = cy + Math.sin(a) * R;
      parts.push(rgeo(new THREE.CylinderGeometry(0.03, 0.03, 0.45, 5), 0x7c858e, gx, gy - 0.3, 0));
      parts.push(rbox(0.72, 0.62, 0.62, gx, gy - 0.84, 0, GOND[(i / 2) % GOND.length]));
      parts.push(rbox(0.76, 0.14, 0.66, gx, gy - 1.02, 0, 0x2c333a));
      parts.push(rbox(0.74, 0.2, 0.1, gx, gy - 0.72, 0.31, 0xbfe4f5));
    }
  }
  // 入口小亭
  parts.push(rbox(1.6, 0.9, 1.0, 0, 0.7, 3.1, 0x2f6fd0));
  parts.push(rbox(1.9, 0.14, 1.3, 0, 1.2, 3.1, 0xf1f4f7));
  return done(parts);
}

function makeLandmarkTv() { // lm_tv 广播电视塔
  const parts = [pad(0x7d8791)];
  parts.push(cyl(3.0, 3.3, 1.1, 20, 0, 0.8, 0, 0xd6dbe0));
  parts.push(cyl(2.2, 2.5, 0.5, 20, 0, 1.6, 0, 0x8fa6b8));
  // 塔身：下粗上细
  parts.push(cyl(0.62, 1.25, 10.5, 14, 0, 7.05, 0, 0xeef1f4));
  for (const yy of [4.6, 7.6, 10.0]) parts.push(cyl(0.86 - (yy - 4.6) * 0.022, 0.9 - (yy - 4.6) * 0.022, 0.22, 14, 0, yy, 0, 0x6f7d8c));
  // 观光层（两层圆盘 + 玻璃带）
  parts.push(cyl(2.45, 1.9, 0.5, 22, 0, 12.0, 0, 0xc9d2da));
  parts.push(cyl(2.25, 2.45, 1.25, 22, 0, 12.85, 0, 0x2c4a66));
  parts.push(cyl(1.7, 2.25, 0.42, 22, 0, 13.68, 0, 0xd6dde4));
  for (let i = 0; i < 14; i++) {
    const a = (i / 14) * Math.PI * 2;
    parts.push(rbox(0.14, 1.3, 0.22, Math.cos(a) * 2.36, 12.85, Math.sin(a) * 2.36, 0xe9edf1, 0, -a));
  }
  parts.push(cyl(1.1, 1.4, 0.55, 18, 0, 14.15, 0, 0xbfc9d2));
  // 天线桅杆
  parts.push(cyl(0.3, 0.42, 4.6, 12, 0, 16.7, 0, 0xf2f4f6));
  parts.push(cyl(0.42, 0.42, 0.5, 12, 0, 16.0, 0, 0xd9453c));
  parts.push(cyl(0.42, 0.42, 0.5, 12, 0, 18.2, 0, 0xd9453c));
  parts.push(cyl(0.12, 0.2, 4.2, 10, 0, 21.1, 0, 0xe8ecef));
  parts.push(cyl(0.14, 0.14, 0.4, 10, 0, 20.2, 0, 0xd9453c));
  parts.push(sphere(0.24, 0, 23.35, 0, 0xff3b30, 10));
  // 底座入口雨棚
  parts.push(rbox(2.2, 0.16, 1.4, 0, 2.1, 2.7, 0x2f7fd6));
  return done(parts);
}

function makeLandmarkPort() { // lm_port 客运码头
  const parts = [];
  // 木栈桥甲板
  parts.push(box(7.4, 0.34, 5.2, 0, 0.17, -1.0, 0x9a7a58));
  parts.push(box(2.6, 0.34, 2.2, 1.1, 0.34, 2.6, 0x8a6c4e));
  for (const px of [0.2, 2.0]) for (const pz of [3.4, 2.0]) parts.push(cyl(0.14, 0.16, 1.4, 8, px, 0.75 + 0.34, pz, 0x5c4632));
  // 候船厅
  parts.push(...block(3.6, 2.5, 2.4, -1.4, -1.8, 0xf0eadc, 0x2f6db5, 0x2c4258, { bands: 2 }));
  parts.push(rbox(4.2, 0.16, 3.0, -1.4, 3.0, -1.8, 0x2f6db5));
  parts.push(rbox(0.24, 0.24, 0.24, 0.7, 2.92, 0.0, 0xe6ebf0));
  for (const cx of [-2.8, 0.0]) parts.push(rbox(0.14, 2.7, 0.14, cx, 1.6, -0.3, 0xd9dee3));
  // 灯塔（白色塔身 + 红色灯室）
  parts.push(cyl(0.34, 0.5, 5.2, 14, 2.5, 2.95, -2.0, 0xf4f6f8));
  parts.push(cyl(0.42, 0.42, 0.5, 14, 2.5, 3.7, -2.0, 0xd9453c));
  parts.push(cyl(0.62, 0.62, 0.16, 14, 2.5, 5.6, -2.0, 0x4a5560));
  parts.push(cyl(0.42, 0.42, 0.62, 14, 2.5, 5.95, -2.0, 0xffe08a));
  parts.push(cyl(0.05, 0.6, 0.55, 14, 2.5, 6.55, -2.0, 0xd9453c));
  // 缆桩与系船柱
  for (const [bx, bz] of [[-0.6, 1.4], [2.6, 1.4], [-3.2, 1.2], [-3.2, -0.4]]) parts.push(cyl(0.12, 0.14, 0.42, 8, bx, 0.55, bz, 0x3c4248));
  // 停靠的渡轮
  parts.push(rbox(1.5, 0.55, 3.8, 0.2, 0.28, 3.2, 0xf2f4f6));
  parts.push(rbox(1.52, 0.16, 3.82, 0.2, 0.12, 3.2, 0x2f6db5));
  parts.push(rbox(1.15, 0.62, 2.2, 0.2, 0.86, 3.0, 0xffffff));
  parts.push(rbox(1.17, 0.26, 2.22, 0.2, 0.92, 3.0, 0x2c4258));
  parts.push(rbox(0.8, 0.42, 1.0, 0.2, 1.38, 2.7, 0xd9453c));
  parts.push(cyl(0.06, 0.06, 0.6, 6, 0.2, 1.9, 3.0, 0x9aa2a9));
  return done(parts);
}

function makeLandmarkStadium() { // lm_stadium 奥体中心
  const parts = [pad(0x7f8b86)];
  const ZS = 0.78;
  // 看台外壳（椭圆）
  parts.push(rgeo(new THREE.CylinderGeometry(3.55, 3.25, 1.9, 30, 1, true), 0xc9d1d8, 0, 1.2, 0, 0, 0, 0, 1, 1, ZS));
  parts.push(rgeo(new THREE.CylinderGeometry(3.05, 3.55, 0.5, 30, 1, true), 0x4b6a8a, 0, 2.4, 0, 0, 0, 0, 1, 1, ZS));
  // 环形顶棚
  parts.push(rgeo(new THREE.TorusGeometry(3.5, 0.34, 8, 44), 0xeef2f5, 0, 3.55, 0, Math.PI / 2, 0, 0, 1, 1, ZS));
  parts.push(rgeo(new THREE.TorusGeometry(3.5, 0.12, 6, 44), 0x2f7fd6, 0, 3.86, 0, Math.PI / 2, 0, 0, 1, 1, ZS));
  // 看台内圈 + 草坪 + 跑道
  parts.push(rgeo(new THREE.CylinderGeometry(2.95, 2.45, 1.25, 30, 1, true), 0x8e9aa6, 0, 1.1, 0, 0, 0, 0, 1, 1, ZS));
  parts.push(rgeo(new THREE.CylinderGeometry(2.5, 2.5, 0.14, 30), 0xb5563d, 0, 0.42, 0, 0, 0, 0, 1, 1, ZS));
  parts.push(rgeo(new THREE.CylinderGeometry(2.05, 2.05, 0.16, 30), 0x3f9a52, 0, 0.46, 0, 0, 0, 0, 1, 1, ZS));
  parts.push(rbox(2.6, 0.05, 0.12, 0, 0.56, 0, 0xf2f4f6));
  parts.push(rgeo(new THREE.TorusGeometry(0.65, 0.035, 5, 20), 0xf2f4f6, 0, 0.56, 0, Math.PI / 2));
  // 四角灯塔
  for (const [lx, lz] of [[-3.3, -2.5], [3.3, -2.5], [-3.3, 2.5], [3.3, 2.5]]) {
    parts.push(cyl(0.09, 0.13, 6.6, 8, lx, 3.6, lz, 0x9aa4ad));
    parts.push(rbox(0.9, 0.42, 0.24, lx, 6.95, lz, 0xf5f7e8, 0, Math.atan2(lx, lz)));
    parts.push(rbox(0.94, 0.1, 0.28, lx, 7.2, lz, 0x5a6672, 0, Math.atan2(lx, lz)));
  }
  return done(parts);
}

function makeLandmarkStation() { // lm_station 中央火车站
  const parts = [pad(0x8a8f94)];
  // 主站房（红砖 + 拱窗带）
  parts.push(...block(5.0, 4.0, 3.0, -0.6, -1.2, 0xb8835e, 0x4d5862, 0x27313d, { bands: 2 }));
  // 玻璃拱顶
  parts.push(rgeo(new THREE.SphereGeometry(1.54, 22, 9, 0, Math.PI * 2, 0, Math.PI / 2), 0x8fc9ea, -0.6, 4.25, -1.2, 0, 0, 0, 2.35, 1.25, 1.0));
  for (const xx of [-2.6, -1.2, 0.2, 1.6]) parts.push(rgeo(new THREE.TorusGeometry(1.55, 0.06, 5, 16, Math.PI), 0xe7ecf0, xx, 4.25, -1.2, 0, Math.PI / 2, 0, 1, 1.0, 1.25));
  // 钟楼
  parts.push(rbox(1.6, 9.6, 1.6, 2.2, 5.05, -1.0, 0xc99a73));
  parts.push(rbox(1.8, 0.3, 1.8, 2.2, 9.95, -1.0, 0xe9e4d8));
  parts.push(rgeo(new THREE.ConeGeometry(1.25, 2.0, 4), 0x3d4a55, 2.2, 11.1, -1.0, 0, Math.PI / 4));
  parts.push(rgeo(new THREE.CylinderGeometry(0.6, 0.6, 0.14, 20), 0xf6f2e4, 2.2, 8.4, -0.19, Math.PI / 2));
  parts.push(rbox(0.07, 0.42, 0.06, 2.2, 8.55, -0.11, 0x1f2429));
  parts.push(rbox(0.3, 0.07, 0.06, 2.31, 8.4, -0.11, 0x1f2429));
  // 站台雨棚
  parts.push(rbox(5.6, 0.18, 2.0, 0.4, 3.05, 1.6, 0x5d6b77));
  parts.push(rbox(5.6, 0.07, 0.24, 0.4, 3.16, 1.6, 0x2f7fd6));
  for (const cx of [-1.9, -0.4, 1.1, 2.6]) parts.push(rbox(0.16, 2.75, 0.16, cx, 1.62, 2.3, 0xcfd5db));
  // 站前钟塔入口与旗杆
  parts.push(rbox(2.2, 0.16, 1.2, -0.6, 2.4, 1.1, 0x2f7fd6));
  for (const fx of [-3.2, -2.6]) { parts.push(cyl(0.05, 0.05, 3.2, 6, fx, 1.85, 3.0, 0xd9dee3)); parts.push(rbox(0.6, 0.4, 0.05, fx + 0.32, 3.15, 3.0, 0xd9453c)); }
  return done(parts);
}

function makeLandmarkAirport() { // lm_airport 国际机场
  const parts = [pad(0x4c5258)];
  // 跑道与滑行道
  parts.push(rbox(7.3, 0.06, 1.7, 0, 0.28, 2.6, 0x33383d));
  for (const dx of [-3.0, -1.8, -0.6, 0.6, 1.8, 3.0]) parts.push(rbox(0.7, 0.05, 0.2, dx, 0.33, 2.6, 0xf2c14e));
  parts.push(rbox(7.3, 0.06, 0.16, 0, 0.28, 1.2, 0x3d4247));
  // 航站楼（白色壳体 + 蓝色玻璃幕墙）
  parts.push(rbox(4.6, 1.7, 1.7, -1.1, 1.1, -1.5, 0xeef1f4));
  parts.push(rbox(4.66, 0.45, 1.76, -1.1, 1.28, -1.5, 0x2b5f8f));
  parts.push(rbox(1.2, 0.5, 1.8, 0.4, 2.05, -1.5, 0xeef1f4, 0, 0, 0.28));
  parts.push(rbox(1.2, 0.5, 1.8, -2.2, 2.05, -1.5, 0xeef1f4, 0, 0, -0.28));
  parts.push(rbox(0.7, 0.26, 0.5, 0.9, 0.42, -0.6, 0xcfd6dc));
  parts.push(rbox(0.9, 1.0, 0.6, 2.5, 0.78, -0.2, 0xc3cbd2));
  // 塔台
  parts.push(cyl(0.3, 0.42, 7.2, 12, 2.75, 3.85, -2.4, 0xf3f5f7));
  parts.push(cyl(0.42, 0.42, 0.5, 12, 2.75, 1.6, -2.4, 0x2f7fd6));
  parts.push(cyl(0.86, 0.52, 0.9, 14, 2.75, 7.9, -2.4, 0x2b5f8f));
  parts.push(cyl(0.95, 0.95, 0.16, 14, 2.75, 8.42, -2.4, 0xdfe5ea));
  parts.push(cyl(0.05, 0.05, 1.1, 6, 2.75, 9.05, -2.4, 0xd0d6db));
  parts.push(sphere(0.12, 2.75, 9.65, -2.4, 0xff3b30, 8));
  // 停机坪上的客机（机头朝 +X）
  const px = 0.4, py = 0.98, pz = 2.55;
  parts.push(rgeo(new THREE.CapsuleGeometry(0.2, 2.4, 5, 10), 0xf4f6f8, px, py, pz, 0, 0, Math.PI / 2));
  parts.push(rbox(0.5, 0.3, 0.16, px - 1.25, py + 0.5, pz, 0xd9453c, 0, 0, 0.35));
  parts.push(rbox(2.7, 0.06, 0.52, px, py - 0.05, pz, 0xe9edf0));
  parts.push(rbox(0.9, 0.05, 0.3, px - 1.15, py + 0.1, pz, 0xe9edf0));
  parts.push(rgeo(new THREE.CylinderGeometry(0.13, 0.13, 0.5, 8), 0x5d6670, px - 0.3, py - 0.22, pz + 0.42, Math.PI / 2));
  parts.push(rgeo(new THREE.CylinderGeometry(0.13, 0.13, 0.5, 8), 0x5d6670, px - 0.3, py - 0.22, pz - 0.42, Math.PI / 2));
  for (const [wx, wz] of [[-0.9, 0], [0.7, 0]]) parts.push(rgeo(new THREE.CylinderGeometry(0.08, 0.08, 0.2, 6), 0x202428, px + wx, py - 0.32, pz + wz, Math.PI / 2));
  return done(parts);
}

// v2.3：渡轮码头（岸边栈桥 + 候船亭 + 旗杆）
function makeFerryDock() {
  const parts = [];
  parts.push(rbox(6.8, 0.5, 6.8, 0, 0.5, 0, 0x9aa4ad));                 // 候船平台
  parts.push(rbox(7.0, 0.22, 7.0, 0, 0.86, 0, 0xb9c1c8));                // 平台面层
  parts.push(rbox(0.5, 0.9, 3.6, -3.2, 0.95, 0, 0x6f7a84));               // 登船栈桥
  parts.push(rbox(3.0, 2.1, 2.6, 1.2, 2.05, -1.2, 0xf2efe6));             // 候船亭主体
  parts.push(rbox(3.4, 0.3, 3.0, 1.2, 3.25, -1.2, 0x2f6fb0));             // 蓝色屋顶
  parts.push(rbox(2.6, 1.1, 0.12, 1.2, 2.0, 0.14, 0x6fb6e8));             // 玻璃窗
  parts.push(rbox(0.9, 1.5, 0.1, -0.9, 1.75, 0.05, 0x1f5c96));            // 门
  parts.push(rgeo(new THREE.CylinderGeometry(0.07, 0.09, 5.2, 6), 0xdfe4e8, -2.4, 3.4, -2.4)); // 旗杆
  parts.push(rbox(1.5, 0.6, 0.06, -1.6, 5.2, -2.4, 0xd9453c));            // 红旗
  parts.push(rbox(1.5, 0.35, 0.6, -1.0, 1.15, 2.2, 0x8b5a2b));            // 长椅
  parts.push(rbox(0.3, 0.2, 0.3, -2.4, 1.07, -2.4, 0x4b555e));            // 灯柱底座
  parts.push(rgeo(new THREE.CylinderGeometry(0.08, 0.1, 3.2, 6), 0x4b555e, 2.8, 2.6, 2.6)); // 码头灯柱
  parts.push(rgeo(new THREE.SphereGeometry(0.24, 10, 8), 0xfff1b8, 2.8, 4.3, 2.6)); // 灯头
  return done(parts);
}

// v2.4：地铁站（出入口亭 + 玻璃雨棚 + 地铁标志牌 + 通风井）
function makeMetroStation() {
  const parts = [];
  parts.push(rbox(6.8, 0.3, 6.8, 0, 0.15, 0, 0x9aa4ad));                  // 站前广场基座
  parts.push(rbox(3.6, 2.6, 3.2, -0.6, 1.6, -0.4, 0xe9eef2));              // 出入口亭主体
  parts.push(rbox(4.0, 0.28, 3.6, -0.6, 3.05, -0.4, 0x18a89c));            // 青绿色屋顶（地铁线路色）
  parts.push(rbox(2.8, 1.5, 0.1, -0.6, 1.7, 1.24, 0x8fd8f2));              // 正面玻璃
  parts.push(rbox(0.9, 1.8, 0.1, -0.6, 1.35, 1.28, 0x22303c));             // 入口门洞
  parts.push(rbox(0.9, 0.16, 0.9, -0.6, 3.3, 0.4, 0x2ec7bb));              // 站顶标志块
  parts.push(rgeo(new THREE.CylinderGeometry(0.5, 0.5, 0.12, 16), 0xffffff, -0.6, 3.55, 0.4, 0)); // 圆形「M」标牌
  parts.push(rgeo(new THREE.CylinderGeometry(0.34, 0.34, 0.14, 16), 0x0f8f85, -0.6, 3.56, 0.4, 0)); // 标牌内圈
  parts.push(rbox(2.6, 0.18, 2.6, 1.8, 2.4, 1.6, 0xbfc8cf));               // 玻璃雨棚
  for (const [px, pz] of [[0.7, 0.5], [2.9, 0.5], [0.7, 2.7], [2.9, 2.7]]) parts.push(rgeo(new THREE.CylinderGeometry(0.08, 0.08, 2.3, 6), 0x5d6670, px, 1.25, pz)); // 雨棚柱
  parts.push(rbox(1.4, 1.0, 1.4, -2.4, 0.85, 2.3, 0x8b949c));              // 通风井
  parts.push(rbox(1.6, 0.16, 1.6, -2.4, 1.42, 2.3, 0x4b555e));             // 通风井格栅
  parts.push(rbox(0.14, 0.16, 3.0, 2.6, 1.0, -1.8, 0x18a89c));             // 导向标识条
  return done(parts);
}

// v5.0：货运站——红砖仓库 + 月台 + 双股铁轨 + 龙门吊 + 集装箱堆场
function makeRailFreight() {
  const parts = [];
  parts.push(rbox(5.2, 3.4, 3.4, -0.6, 1.7, -1.6, 0x9c5240));          // 红砖仓库
  parts.push(rbox(5.5, 0.3, 3.7, -0.6, 3.5, -1.6, 0x5a4b45));           // 仓库屋顶
  parts.push(rbox(5.4, 0.2, 1.7, 0.0, 0.1, 1.9, 0xb7b2a6));             // 装卸月台
  parts.push(rbox(0.16, 1.3, 1.7, 2.6, 0.75, 1.9, 0x8c877c));           // 月台端墙
  for (const zz of [1.0, 2.7]) {
    parts.push(rbox(7.4, 0.1, 0.12, 0, 0.16, zz, 0x6a6f75));            // 钢轨
    for (let q = -3; q <= 3; q++) parts.push(rbox(0.26, 0.1, 1.9, q * 1.0, 0.1, zz + 0.82, 0x5a4636)); // 枕木
  }
  parts.push(rbox(0.34, 4.2, 0.34, -3.1, 2.1, 0.2, 0xe0a023));           // 龙门吊立柱
  parts.push(rbox(0.34, 4.2, 0.34, 3.1, 2.1, 0.2, 0xe0a023));
  parts.push(rbox(6.9, 0.4, 0.5, 0.0, 4.2, 0.2, 0xf0b429));             // 龙门吊横梁
  parts.push(rbox(0.9, 0.8, 0.8, -1.2, 3.6, 0.2, 0x4b555e));            // 吊具
  parts.push(rbox(1.7, 1.1, 0.8, 1.6, 0.75, 0.2, 0x2f6f9c));            // 集装箱（蓝）
  parts.push(rbox(1.5, 0.95, 0.8, 1.4, 0.65, -0.75, 0xb84a3a));         // 集装箱（红）
  parts.push(rbox(1.6, 1.05, 0.85, 2.4, 0.7, 0.15, 0x3c8a5a));          // 集装箱（绿）
  parts.push(rbox(2.6, 0.9, 1.0, -2.2, 1.2, 1.0, 0x2b3a4a));            // 调车机车
  parts.push(rbox(0.8, 0.7, 0.9, -2.2, 1.85, 1.0, 0xc7cdd3));           // 驾驶室
  return done(parts);
}

const BUILDERS = {
  rail1: [makeRailFreight, 6.2],
  metro1: [makeMetroStation, 3.8],
  power1: [makeGasPlant, 9.6], power2: [makeCoalPlant, 10.8], power3: [makeNuclearPlant, 8.6],
  water1: [makeWaterSmall, 4.2], water2: [makeWaterLarge, 5.4],
  sewage1: [makeSewageSmall, 3.2], sewage2: [makeSewageLarge, 4.4],
  garbage1: [makeGarbageTransfer, 3.4], garbage2: [makeGarbageIncinerator, 8.2],
  fire1: [makeFireStation, 7.8],
  police1: [makePoliceStation, 5.0], police2: [makePoliceHQ, 8.8],
  park1: [makeParkSmall, 4.6], park2: [makeParkLarge, 5.6],
  bus1: [makeBusDepot, 4.4], bus2: [makeBusHub, 5.8],
  health1: [makeClinic, 4.4], health2: [makeHospital, 9.2],
  edu1: [makePrimarySchool, 3.8], edu2: [makeUniversity, 10.2],
  ferry1: [makeFerryDock, 4.4],
  lm_ferris: [makeLandmarkFerris, 13.4], lm_tv: [makeLandmarkTv, 23.6], lm_port: [makeLandmarkPort, 6.9],
  lm_stadium: [makeLandmarkStadium, 8.4], lm_station: [makeLandmarkStation, 12.6], lm_airport: [makeLandmarkAirport, 9.9],
};

const cache = {};
export function getUtilityGeo(spec) {
  if (!cache[spec]) {
    const b = BUILDERS[spec];
    if (!b) return null;
    cache[spec] = { geo: b[0](), height: b[1] };
  }
  return cache[spec];
}

export function createUtilityKit() {
  const geo = {}, height = {};
  for (const sp of Object.keys(BUILDERS)) {
    const g = getUtilityGeo(sp);
    geo[sp] = g.geo; height[sp] = g.height;
  }
  // 旧字段兼容
  return { geo, height, powerGeo: geo.power1, waterGeo: geo.water1, powerH: height.power1, waterH: height.water1 };
}