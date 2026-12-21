import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

// ---------------------------------------------------------------------------
// 公共设施模型：电厂（厂房 + 双烟囱 + 冷却塔）与 水站（泵房 + 两个储水罐）
// 全部带顶点色，合并成单个几何体；正面朝 +Z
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

function makePowerPlant() {
  const parts = [];
  // 地基
  parts.push(box(7.4, 0.25, 7.4, 0, 0.125, 0, 0x8d8f8f));
  // 主厂房
  parts.push(box(4.0, 3.6, 3.4, 1.4, 2.05, 0.9, 0x9aa4ae));
  parts.push(box(4.25, 0.26, 3.65, 1.4, 3.98, 0.9, 0x565e66));
  // 蓝色玻璃带 + 入口
  parts.push(box(3.3, 0.55, 0.08, 1.4, 2.75, 2.62, 0x3a6d94));
  parts.push(box(3.3, 0.35, 0.08, 1.4, 3.25, 2.62, 0x2c4a66));
  parts.push(box(0.95, 1.7, 0.1, 0.35, 1.1, 2.62, 0x39434d));
  // 侧面小窗
  parts.push(box(0.08, 0.5, 2.2, 3.42, 2.75, 0.9, 0x3a6d94));
  // 大烟囱（红白警示环）
  parts.push(cyl(0.42, 0.62, 8.8, 12, 3.0, 4.65, -2.3, 0x8d939a));
  parts.push(cyl(0.45, 0.45, 1.1, 12, 3.0, 8.35, -2.3, 0xd0523f));
  parts.push(cyl(0.45, 0.45, 0.55, 12, 3.0, 7.2, -2.3, 0xe8e8e8));
  parts.push(cyl(0.34, 0.48, 5.6, 10, 2.05, 3.05, -2.9, 0x9aa0a6));
  parts.push(cyl(0.36, 0.36, 0.8, 10, 2.05, 5.6, -2.9, 0xd0523f));
  // 冷却塔（双曲线轮廓：上细下粗，开顶）
  parts.push(cyl(1.55, 1.95, 4.4, 16, -1.6, 2.45, -1.55, 0xb9bec2, true));
  parts.push(cyl(1.9, 1.9, 0.5, 16, -1.6, 0.5, -1.55, 0x8f9499));
  parts.push(cyl(1.85, 1.55, 0.35, 16, -1.6, 4.78, -1.55, 0xd7dbde));
  // 塔口内壁（深色，避免看穿）
  parts.push(cyl(1.5, 1.5, 0.1, 16, -1.6, 4.55, -1.55, 0x30343a));
  // 变电小间与管道
  parts.push(box(1.3, 1.5, 1.1, -3.0, 0.9, 2.6, 0x7d858d));
  parts.push(box(0.9, 0.22, 0.9, -3.0, 1.75, 2.6, 0x4f565d));
  parts.push(box(1.9, 0.32, 0.32, -0.5, 0.75, -1.4, 0x767d84));
  parts.push(box(0.32, 0.32, 1.6, 0.4, 0.75, -0.7, 0x767d84));
  return mergeGeometries(parts, false);
}

function makeWaterStation() {
  const parts = [];
  parts.push(box(7.4, 0.25, 7.4, 0, 0.125, 0, 0x8d8f8f));
  // 泵房
  parts.push(box(3.4, 3.0, 3.2, -1.7, 1.75, 1.3, 0xa8b8c4));
  parts.push(box(3.65, 0.26, 3.45, -1.7, 3.38, 1.3, 0x44566a));
  parts.push(box(3.45, 0.45, 0.08, -1.7, 2.75, 2.92, 0x2a7fc0));
  parts.push(box(0.95, 0.65, 0.08, -2.45, 1.9, 2.92, 0x2c4a66));
  parts.push(box(0.9, 1.7, 0.1, -1.1, 1.1, 2.92, 0x3a4a5a));
  // 屋顶设备
  parts.push(box(1.2, 0.5, 1.0, -2.2, 3.75, 1.1, 0x6a7683));
  // 两个立式储水罐（带蓝色腰线和圆顶）
  for (const [tx, tz] of [[1.9, -1.9], [1.9, 1.7]]) {
    parts.push(cyl(1.15, 1.15, 2.7, 16, tx, 1.6, tz, 0xdfe7ec));
    parts.push(cyl(1.19, 1.19, 0.42, 16, tx, 2.35, tz, 0x2a86c8));
    parts.push(cyl(0.2, 1.15, 0.55, 16, tx, 3.22, tz, 0xb9c6cf));
    parts.push(cyl(0.28, 0.3, 0.35, 8, tx, 3.66, tz, 0x5f6a73));
    parts.push(cyl(1.22, 1.22, 0.4, 16, tx, 0.45, tz, 0x8a949b));
  }
  // 连管与进水管
  parts.push(box(1.2, 0.34, 0.34, 0.6, 1.1, -0.2, 0x8b98a3));
  parts.push(box(0.34, 0.34, 3.4, 0.6, 1.1, 0.0, 0x8b98a3));
  parts.push(box(1.4, 0.42, 0.42, -3.55, 0.55, 0.0, 0x5d7890));
  return mergeGeometries(parts, false);
}

export function createUtilityKit() {
  return {
    powerGeo: makePowerPlant(),
    waterGeo: makeWaterStation(),
    powerH: 9.6,
    waterH: 4.2,
  };
}