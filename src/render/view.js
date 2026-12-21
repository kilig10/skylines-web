import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { N, CELL, WORLD, ZONE_INFO, inBounds, idx } from '../core/config.js';

const HALF = WORLD / 2;
const MAXB = 6000;     // 每类建筑实例上限
const MAXCARS = 320;

export function cellToWorld(x, z) {
  return [(x + 0.5) * CELL - HALF, (z + 0.5) * CELL - HALF];
}
export function worldToCell(wx, wz) {
  const x = Math.floor((wx + HALF) / CELL);
  const z = Math.floor((wz + HALF) / CELL);
  return inBounds(x, z) ? [x, z] : null;
}

function hashRnd(seed, k) {
  let t = (seed + k * 0x9e3779b9) | 0;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

function makeGridTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  g.fillStyle = '#77ae5e';
  g.fillRect(0, 0, 128, 128);
  g.fillStyle = '#6da155';
  g.fillRect(0, 0, 128, 4);
  g.fillRect(0, 0, 4, 128);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(N, N);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function makeWindowTexture() {
  const c = document.createElement('canvas');
  c.width = 128; c.height = 256;
  const g = c.getContext('2d');
  g.fillStyle = '#f0f0f0';
  g.fillRect(0, 0, 128, 256);
  const cols = 4, rows = 10;
  const cw = 128 / cols, rh = 256 / rows;
  for (let r = 0; r < rows; r++) {
    for (let col = 0; col < cols; col++) {
      const x = col * cw + cw * 0.2;
      const y = r * rh + rh * 0.2;
      g.fillStyle = '#5f6b7a';
      g.fillRect(x, y, cw * 0.6, rh * 0.58);
      g.fillStyle = '#8d99a8';
      g.fillRect(x, y, cw * 0.6, rh * 0.14);
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

export const PALETTE = {
  1: { body: [0xdcc9a8, 0xcbb595, 0xe3d5bd, 0xd2b998, 0xc8b7a2], roof: [0x9a5a3e, 0x8a4b35, 0x7c6a58, 0xa3623f] },
  2: { body: [0x9dc0de, 0x86add2, 0xb3cfe6, 0x7fa1c4, 0xa9bdd0], roof: [0x48688a, 0x3d5b78, 0x54718f] },
  3: { body: [0xb3a48e, 0x9e907c, 0xa9a79d, 0x8f8574, 0xbdb3a0], roof: [0x6b6b66, 0x5b5b56, 0x77736a] },
};

export function createView(container) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(container.clientWidth, container.clientHeight);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  container.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x9cc9ee);
  scene.fog = new THREE.Fog(0x9cc9ee, 700, 1700);

  const camera = new THREE.PerspectiveCamera(45, container.clientWidth / container.clientHeight, 1, 4000);
  camera.position.set(0, 430, 560);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.set(0, 0, 0);
  controls.enableDamping = true;
  controls.dampingFactor = 0.09;
  controls.minDistance = 35;
  controls.maxDistance = 1100;
  controls.minPolarAngle = 0.1;
  controls.maxPolarAngle = 1.38;
  controls.mouseButtons = { LEFT: null, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.ROTATE };
  controls.touches = { ONE: null, TWO: THREE.TOUCH.DOLLY_ROTATE };
  controls.update();

  // 光照
  const hemi = new THREE.HemisphereLight(0xd6e8ff, 0x55633f, 1.15);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight(0xfff0d8, 2.3);
  sun.position.set(240, 430, 170);
  sun.castShadow = true;
  sun.shadow.mapSize.set(4096, 4096);
  sun.shadow.camera.left = -430;
  sun.shadow.camera.right = 430;
  sun.shadow.camera.top = 430;
  sun.shadow.camera.bottom = -430;
  sun.shadow.camera.near = 20;
  sun.shadow.camera.far = 1300;
  sun.shadow.bias = -0.0003;
  sun.shadow.normalBias = 0.7;
  scene.add(sun);
  scene.add(sun.target);

  // 水体外景
  const water = new THREE.Mesh(
    new THREE.PlaneGeometry(6000, 6000),
    new THREE.MeshLambertMaterial({ color: 0x3f6f92 })
  );
  water.rotation.x = -Math.PI / 2;
  water.position.y = -0.8;
  scene.add(water);

  // 地面
  const groundTex = makeGridTexture();
  groundTex.anisotropy = renderer.capabilities.getMaxAnisotropy();
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(WORLD, WORLD),
    new THREE.MeshLambertMaterial({ map: groundTex })
  );
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  scene.add(ground);

  // ---------------- 道路 ----------------
  const roadMesh = new THREE.InstancedMesh(
    new THREE.BoxGeometry(CELL, 0.3, CELL),
    new THREE.MeshLambertMaterial({ color: 0x3a3f47 }),
    N * N
  );
  roadMesh.receiveShadow = true;
  roadMesh.frustumCulled = false;
  scene.add(roadMesh);

  const markMesh = new THREE.InstancedMesh(
    new THREE.BoxGeometry(1, 0.04, 1),
    new THREE.MeshBasicMaterial({ color: 0xe8e4d4 }),
    N * N
  );
  markMesh.frustumCulled = false;
  scene.add(markMesh);

  // ---------------- 规划色块 ----------------
  const zoneMeshes = {};
  for (const t of [1, 2, 3]) {
    const m = new THREE.InstancedMesh(
      new THREE.PlaneGeometry(CELL * 0.94, CELL * 0.94).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: ZONE_INFO[t].color, transparent: true, opacity: 0.42, depthWrite: false }),
      N * N
    );
    m.frustumCulled = false;
    m.renderOrder = 1;
    m.count = 0;
    scene.add(m);
    zoneMeshes[t] = m;
  }

  // ---------------- 建筑 ----------------
  const windowTex = makeWindowTexture();
  const bodyMat = new THREE.MeshLambertMaterial({ map: windowTex });
  const roofMat = new THREE.MeshLambertMaterial({ color: 0xffffff });
  const bodyGeo = new THREE.BoxGeometry(1, 1, 1); bodyGeo.translate(0, 0.5, 0);
  const roofGeo = new THREE.BoxGeometry(1, 1, 1); roofGeo.translate(0, 0.5, 0);
  const bMeshes = {};
  for (const t of [1, 2, 3]) {
    const body = new THREE.InstancedMesh(bodyGeo, bodyMat, MAXB);
    body.castShadow = true; body.receiveShadow = true; body.frustumCulled = false; body.count = 0;
    const roof = new THREE.InstancedMesh(roofGeo, roofMat, MAXB);
    roof.castShadow = true; roof.frustumCulled = false; roof.count = 0;
    scene.add(body, roof);
    bMeshes[t] = { body, roof };
  }

  // ---------------- 车辆 ----------------
  const carGeo = new THREE.BoxGeometry(1.7, 1.0, 3.3); carGeo.translate(0, 0.5, 0);
  const carMesh = new THREE.InstancedMesh(
    carGeo,
    new THREE.MeshLambertMaterial({ color: 0xffffff }),
    MAXCARS
  );
  carMesh.frustumCulled = false;
  carMesh.castShadow = true;
  carMesh.count = 0;
  scene.add(carMesh);
  const CAR_COLORS = [0xf2f2f2, 0xc7ccd2, 0x2c3037, 0xcf3d3d, 0x3168c8, 0xdfb32e, 0x3f8f5c, 0x8a5a3c];
  let cars = [];

  // ---------------- 悬停高亮 ----------------
  const hover = new THREE.Mesh(
    new THREE.PlaneGeometry(CELL * 1, CELL * 1).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.45, depthWrite: false })
  );
  hover.position.y = 0.42;
  hover.renderOrder = 2;
  hover.visible = false;
  scene.add(hover);

  const dummy = new THREE.Object3D();
  const tmpColor = new THREE.Color();
  const raycaster = new THREE.Raycaster();
  const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  const hitPoint = new THREE.Vector3();
  let roadCells = [];

  function syncRoads(s) {
    dummy.rotation.set(0, 0, 0);
    roadCells = [];
    let n = 0, m = 0;
    for (let z = 0; z < N; z++) {
      for (let x = 0; x < N; x++) {
        const i = idx(x, z);
        if (!s.roads[i]) continue;
        roadCells.push(i);
        const [wx, wz] = cellToWorld(x, z);
        dummy.position.set(wx, 0.15, wz);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        roadMesh.setMatrixAt(n++, dummy.matrix);

        const w = x > 0 && s.roads[i - 1];
        const e = x < N - 1 && s.roads[i + 1];
        const up = z > 0 && s.roads[i - N];
        const dn = z < N - 1 && s.roads[i + N];
        const horiz = (w || e) && !(up || dn);
        const vert = (up || dn) && !(w || e);
        if (horiz || vert) {
          dummy.position.set(wx, 0.32, wz);
          if (horiz) dummy.scale.set(CELL * 0.72, 1, 0.38);
          else dummy.scale.set(0.38, 1, CELL * 0.72);
          dummy.updateMatrix();
          markMesh.setMatrixAt(m++, dummy.matrix);
        }
      }
    }
    roadMesh.count = n;
    roadMesh.instanceMatrix.needsUpdate = true;
    markMesh.count = m;
    markMesh.instanceMatrix.needsUpdate = true;
  }

  function syncZones(s) {
    dummy.rotation.set(0, 0, 0);
    const counts = { 1: 0, 2: 0, 3: 0 };
    for (let z = 0; z < N; z++) {
      for (let x = 0; x < N; x++) {
        const t = s.zones[idx(x, z)];
        if (!t) continue;
        const [wx, wz] = cellToWorld(x, z);
        dummy.position.set(wx, 0.06 + t * 0.01, wz);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        const mesh = zoneMeshes[t];
        const k = counts[t]++;
        mesh.setMatrixAt(k, dummy.matrix);
      }
    }
    for (const t of [1, 2, 3]) {
      zoneMeshes[t].count = counts[t];
      zoneMeshes[t].instanceMatrix.needsUpdate = true;
    }
  }

  function syncBuildings(s) {
    dummy.rotation.set(0, 0, 0);
    const counts = { 1: 0, 2: 0, 3: 0 };
    const bs = s.buildings;
    for (let k = 0; k < bs.length; k++) {
      const b = bs[k];
      if (b.type < 1 || b.type > 3 || counts[b.type] >= MAXB) continue;
      const [cx, cz] = cellToWorld(b.x, b.z);
      const jx = (hashRnd(b.seed, 1) - 0.5) * 0.6;
      const jz = (hashRnd(b.seed, 2) - 0.5) * 0.6;
      let w, d, h;
      if (b.level === 1) {
        w = d = 5.0 + hashRnd(b.seed, 3) * 1.6;
        h = 4.5 + hashRnd(b.seed, 4) * 3.2;
      } else if (b.level === 2) {
        w = d = 5.6 + hashRnd(b.seed, 3) * 1.2;
        h = 10 + hashRnd(b.seed, 4) * 4.5;
      } else {
        w = d = 6.0 + hashRnd(b.seed, 3) * 1.0;
        h = 17 + hashRnd(b.seed, 4) * 9;
      }
      const pal = PALETTE[b.type];
      const bodyColor = pal.body[Math.floor(hashRnd(b.seed, 5) * pal.body.length)];
      const roofColor = pal.roof[Math.floor(hashRnd(b.seed, 6) * pal.roof.length)];
      const px = cx + jx, pz = cz + jz;

      const bm = bMeshes[b.type];
      const idxB = counts[b.type]++;

      dummy.position.set(px, 0.28, pz);
      dummy.scale.set(w, h, d);
      dummy.updateMatrix();
      bm.body.setMatrixAt(idxB, dummy.matrix);
      bm.body.setColorAt(idxB, tmpColor.setHex(bodyColor));

      dummy.position.set(px, 0.28 + h, pz);
      dummy.scale.set(w + 0.45, 0.5, d + 0.45);
      dummy.updateMatrix();
      bm.roof.setMatrixAt(idxB, dummy.matrix);
      bm.roof.setColorAt(idxB, tmpColor.setHex(roofColor));
    }
    for (const t of [1, 2, 3]) {
      const bm = bMeshes[t];
      bm.body.count = counts[t];
      bm.roof.count = counts[t];
      bm.body.instanceMatrix.needsUpdate = true;
      bm.roof.instanceMatrix.needsUpdate = true;
      if (bm.body.instanceColor) bm.body.instanceColor.needsUpdate = true;
      if (bm.roof.instanceColor) bm.roof.instanceColor.needsUpdate = true;
    }
  }

  function spawnCar(s) {
    if (!roadCells.length) return null;
    const ci = roadCells[(Math.random() * roadCells.length) | 0];
    const x = ci % N, z = (ci / N) | 0;
    const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]].filter(([dx, dz]) => inBounds(x + dx, z + dz) && s.roads[idx(x + dx, z + dz)] === 1);
    if (!dirs.length) return null;
    const [dx, dz] = dirs[(Math.random() * dirs.length) | 0];
    return {
      fx: x, fz: z, tx: x + dx, tz: z + dz, t: Math.random(),
      v: 0.5 + Math.random() * 0.45,
      color: CAR_COLORS[(Math.random() * CAR_COLORS.length) | 0],
    };
  }

  function syncCarPopulation(s) {
    const target = Math.min(MAXCARS, Math.floor(s.roadCount * 1.4));
    let guard = 0;
    while (cars.length < target && guard++ < 50) {
      const c = spawnCar(s);
      if (!c) break;
      cars.push(c);
    }
    if (cars.length > target) cars.length = target;
  }

  function pickNext(car, s) {
    const { tx, tz, fx, fz } = car;
    const pdx = tx - fx, pdz = tz - fz;
    const opts = [];
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = tx + dx, nz = tz + dz;
      if (!inBounds(nx, nz)) continue;
      if (nx === fx && nz === fz) continue;
      if (s.roads[idx(nx, nz)] !== 1) continue;
      let weight = 1;
      if (dx === pdx && dz === pdz) weight = 4;          // 直行优先
      else if (dx === -pdz && dz === pdx) weight = 1.5;  // 右转
      else if (dx === pdz && dz === -pdx) weight = 0.8;  // 左转
      opts.push({ nx, nz, weight });
    }
    if (opts.length) {
      let total = 0; for (const o of opts) total += o.weight;
      let r = Math.random() * total;
      for (const o of opts) { r -= o.weight; if (r <= 0) return [o.nx, o.nz]; }
      return [opts[0].nx, opts[0].nz];
    }
    // 死胡同掉头
    if (s.roads[idx(fx, fz)] === 1) return [fx, fz];
    return null;
  }

  function updateCars(dt, s) {
    const mult = s.paused ? 0 : Math.min(s.speed, 2.5);
    let write = 0;
    for (let k = 0; k < cars.length; k++) {
      const c = cars[k];
      if (s.roads[idx(c.tx, c.tz)] !== 1 || s.roads[idx(c.fx, c.fz)] !== 1) continue;
      c.t += (dt * mult * c.v * 1.15);
      let hop = 0;
      while (c.t >= 1 && hop++ < 4) {
        c.t -= 1;
        c.fx = c.tx; c.fz = c.tz;
        const nxt = pickNext(c, s);
        if (!nxt) { c.dead = true; break; }
        c.tx = nxt[0]; c.tz = nxt[1];
      }
      if (c.dead) continue;
      cars[write++] = c;
    }
    cars.length = write;
    syncCarPopulation(s);

    for (let k = 0; k < cars.length; k++) {
      const c = cars[k];
      const [ax, az] = cellToWorld(c.fx, c.fz);
      const [bx, bz] = cellToWorld(c.tx, c.tz);
      dummy.position.set(ax + (bx - ax) * c.t, 0.3, az + (bz - az) * c.t);
      dummy.rotation.set(0, Math.atan2(bx - ax, bz - az), 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      carMesh.setMatrixAt(k, dummy.matrix);
      carMesh.setColorAt(k, tmpColor.setHex(c.color));
    }
    carMesh.count = cars.length;
    carMesh.instanceMatrix.needsUpdate = true;
    if (carMesh.instanceColor) carMesh.instanceColor.needsUpdate = true;
    dummy.rotation.set(0, 0, 0);
  }

  function setHover(cell, colorHex) {
    if (!cell || colorHex === null || colorHex === undefined) { hover.visible = false; return; }
    const [wx, wz] = cellToWorld(cell[0], cell[1]);
    hover.position.x = wx; hover.position.z = wz;
    hover.material.color.setHex(colorHex);
    hover.visible = true;
  }

  function pickCell(clientX, clientY) {
    const rect = renderer.domElement.getBoundingClientRect();
    const nx = ((clientX - rect.left) / rect.width) * 2 - 1;
    const ny = -((clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera({ x: nx, y: ny }, camera);
    const hit = raycaster.ray.intersectPlane(groundPlane, hitPoint);
    if (!hit) return null;
    return worldToCell(hit.x, hit.z);
  }

  function resetCars() { cars = []; carMesh.count = 0; }

  function resize() {
    const w = container.clientWidth, h = container.clientHeight;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h);
  }
  window.addEventListener('resize', resize);

  return {
    renderer, scene, camera, controls, sun, ground,
    syncRoads, syncZones, syncBuildings, updateCars, resetCars,
    setHover, pickCell, resize,
    render() { renderer.render(scene, camera); },
  };
}