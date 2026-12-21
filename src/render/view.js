import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { N, CELL, WORLD, ZONE_INFO, inBounds, idx } from '../core/config.js';
import { makeGrassTexture, makeAsphaltTexture, makeConcreteTexture } from './textures.js';
import { createBuildingKit } from './buildings.js';

const HALF = WORLD / 2;
const MAXCARS = 320;
const MAXTREES = 1400;
const VARIANT_CAP = 3000; // 每个建筑变体的实例上限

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

// ---------------------------------------------------------------------------
// 天空渐变（着色器球体），同时作为环境反射来源
// ---------------------------------------------------------------------------
const SKY_VERT = `
varying vec3 vWorldPos;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}`;
const SKY_FRAG = `
uniform vec3 topColor;
uniform vec3 horizonColor;
uniform vec3 bottomColor;
varying vec3 vWorldPos;
void main() {
  float h = normalize(vWorldPos).y;
  vec3 col = mix(horizonColor, topColor, pow(clamp(h, 0.0, 1.0), 0.62));
  col = mix(col, bottomColor, smoothstep(0.02, -0.25, h));
  gl_FragColor = vec4(col, 1.0);
}`;

function makeSkyMaterial() {
  return new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      topColor: { value: new THREE.Color(0x3475c8) },
      horizonColor: { value: new THREE.Color(0xdcebf8) },
      bottomColor: { value: new THREE.Color(0x9fb7c9) },
    },
    vertexShader: SKY_VERT,
    fragmentShader: SKY_FRAG,
  });
}

export function createView(container) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(container.clientWidth, container.clientHeight);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  container.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  const HORIZON = 0xd6e6f5;
  scene.fog = new THREE.Fog(HORIZON, 750, 2300);

  // 天空穹顶
  const skyMat = makeSkyMaterial();
  const sky = new THREE.Mesh(new THREE.SphereGeometry(2800, 32, 16), skyMat);
  sky.frustumCulled = false;
  scene.add(sky);

  // 环境贴图：由天空 + 太阳亮斑烘焙，给玻璃幕墙、车漆、水面提供反射
  {
    const pmrem = new THREE.PMREMGenerator(renderer);
    const envScene = new THREE.Scene();
    envScene.add(new THREE.Mesh(new THREE.SphereGeometry(100, 32, 16), skyMat.clone()));
    const sunBall = new THREE.Mesh(
      new THREE.SphereGeometry(9, 16, 8),
      new THREE.MeshBasicMaterial({ color: 0xfff6df })
    );
    sunBall.position.set(240, 430, 170).normalize().multiplyScalar(86);
    envScene.add(sunBall);
    const envRT = pmrem.fromScene(envScene, 0.03);
    scene.environment = envRT.texture;
    pmrem.dispose();
  }

  const camera = new THREE.PerspectiveCamera(45, container.clientWidth / container.clientHeight, 1, 6000);
  camera.position.set(70, 300, 500);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.set(0, 12, 0);
  controls.enableDamping = true;
  controls.dampingFactor = 0.09;
  controls.minDistance = 25;
  controls.maxDistance = 1100;
  controls.minPolarAngle = 0.1;
  controls.maxPolarAngle = 1.42;
  controls.mouseButtons = { LEFT: null, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.ROTATE };
  controls.touches = { ONE: null, TWO: THREE.TOUCH.DOLLY_ROTATE };
  controls.update();

  // ---------------- 光照 ----------------
  const hemi = new THREE.HemisphereLight(0xcfe3ff, 0x4f5b3c, 0.55);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight(0xfff1dc, 3.0);
  sun.position.set(240, 430, 170);
  sun.castShadow = true;
  sun.shadow.mapSize.set(4096, 4096);
  sun.shadow.camera.left = -430;
  sun.shadow.camera.right = 430;
  sun.shadow.camera.top = 430;
  sun.shadow.camera.bottom = -430;
  sun.shadow.camera.near = 20;
  sun.shadow.camera.far = 1400;
  sun.shadow.bias = -0.00025;
  sun.shadow.normalBias = 0.6;
  sun.shadow.radius = 3;
  scene.add(sun);
  scene.add(sun.target);

  // ---------------- 水面 + 地面 ----------------
  const water = new THREE.Mesh(
    new THREE.PlaneGeometry(9000, 9000),
    new THREE.MeshStandardMaterial({ color: 0x33638c, roughness: 0.16, metalness: 0.0 })
  );
  water.rotation.x = -Math.PI / 2;
  water.position.y = -0.85;
  scene.add(water);

  const grassTex = makeGrassTexture();
  grassTex.repeat.set(N, N);
  grassTex.anisotropy = renderer.capabilities.getMaxAnisotropy();
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(WORLD, WORLD),
    new THREE.MeshStandardMaterial({ map: grassTex, roughness: 0.96, metalness: 0.0 })
  );
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  scene.add(ground);

  // ---------------- 道路 / 人行道 / 标线 ----------------
  const asphaltTex = makeAsphaltTexture();
  const roadMesh = new THREE.InstancedMesh(
    new THREE.BoxGeometry(CELL, 0.3, CELL),
    new THREE.MeshStandardMaterial({ map: asphaltTex, roughness: 0.92, metalness: 0.0 }),
    N * N
  );
  roadMesh.receiveShadow = true;
  roadMesh.frustumCulled = false;
  scene.add(roadMesh);

  const concreteTex = makeConcreteTexture();
  const SIDEWALK_CAP = N * N * 4;
  const walkMesh = new THREE.InstancedMesh(
    new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshStandardMaterial({ map: concreteTex, color: 0xd6d2c8, roughness: 0.9, metalness: 0.0 }),
    SIDEWALK_CAP
  );
  walkMesh.receiveShadow = true;
  walkMesh.castShadow = true;
  walkMesh.frustumCulled = false;
  scene.add(walkMesh);

  const markMesh = new THREE.InstancedMesh(
    new THREE.BoxGeometry(1, 0.04, 1),
    new THREE.MeshStandardMaterial({ color: 0xe9e4d2, roughness: 0.7 }),
    N * N
  );
  markMesh.frustumCulled = false;
  scene.add(markMesh);

  // ---------------- 规划色块 ----------------
  const zoneMeshes = {};
  for (const t of [1, 2, 3]) {
    const m = new THREE.InstancedMesh(
      new THREE.PlaneGeometry(CELL * 0.94, CELL * 0.94).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: ZONE_INFO[t].color, transparent: true, opacity: 0.34, depthWrite: false }),
      N * N
    );
    m.frustumCulled = false;
    m.renderOrder = 1;
    m.count = 0;
    scene.add(m);
    zoneMeshes[t] = m;
  }

  // ---------------- 建筑（27 个变体，每个变体 墙体 + 顶部细节 两个实例网格） ----------------
  const kit = createBuildingKit();
  const trimMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.82,
    metalness: 0.12,
    side: THREE.DoubleSide,
  });
  const entries = [];                 // 所有变体的实例网格
  const matrixGrid = { 1: [[], [], []], 2: [[], [], []], 3: [[], [], []] };
  for (const type of [1, 2, 3]) {
    for (let level = 1; level <= 3; level++) {
      for (const v of kit.variants[type][level - 1]) {
        const wallMat = new THREE.MeshStandardMaterial({
          map: v.wallTex,
          roughness: v.roughness,
          metalness: v.metalness,
        });
        const wall = new THREE.InstancedMesh(v.wallGeo, wallMat, VARIANT_CAP);
        const trim = new THREE.InstancedMesh(v.trimGeo, trimMat, VARIANT_CAP);
        wall.castShadow = true; wall.receiveShadow = true; wall.frustumCulled = false; wall.count = 0;
        trim.castShadow = true; trim.receiveShadow = true; trim.frustumCulled = false; trim.count = 0;
        scene.add(wall, trim);
        const entry = { wall, trim, n: 0 };
        entries.push(entry);
        matrixGrid[type][level - 1].push(entry);
      }
    }
  }

  // ---------------- 树木 ----------------
  const treeGeo = (() => {
    const paint = (geo, hex) => {
      if (geo.index) geo = geo.toNonIndexed();
      const c = new THREE.Color(hex);
      const n = geo.attributes.position.count;
      const arr = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
      geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
      return geo;
    };
    const trunk = paint(new THREE.CylinderGeometry(0.18, 0.28, 2.6, 6).translate(0, 1.3, 0), 0x6a4a30);
    const f1 = paint(new THREE.IcosahedronGeometry(1.75, 1).scale(1, 1.15, 1).translate(0, 3.9, 0), 0x4c8340);
    const f2 = paint(new THREE.IcosahedronGeometry(1.15, 1).translate(0.55, 4.9, 0.25), 0x578f45);
    const f3 = paint(new THREE.IcosahedronGeometry(1.0, 1).translate(-0.6, 4.6, -0.3), 0x437a3a);
    return mergeGeometries([trunk, f1, f2, f3], false);
  })();
  const treeMesh = new THREE.InstancedMesh(
    treeGeo,
    new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, metalness: 0.0 }),
    MAXTREES
  );
  treeMesh.castShadow = true;
  treeMesh.receiveShadow = true;
  treeMesh.frustumCulled = false;
  treeMesh.count = 0;
  scene.add(treeMesh);

  // ---------------- 车辆（车身实例 + 车窗/车轮实例） ----------------
  const carBodyGeo = new THREE.BoxGeometry(1.75, 0.58, 3.7);
  carBodyGeo.translate(0, 0.92, 0);
  const carTopGeo = (() => {
    const paint = (geo, hex) => {
      if (geo.index) geo = geo.toNonIndexed();
      const c = new THREE.Color(hex);
      const n = geo.attributes.position.count;
      const arr = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
      geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
      return geo;
    };
    const parts = [paint(new THREE.BoxGeometry(1.55, 0.52, 1.9).translate(0, 1.46, -0.2), 0x20262e)];
    for (const [wx, wz] of [[-0.82, 1.15], [0.82, 1.15], [-0.82, -1.15], [0.82, -1.15]]) {
      const wheel = new THREE.CylinderGeometry(0.32, 0.32, 0.24, 10);
      wheel.rotateZ(Math.PI / 2);
      wheel.translate(wx, 0.62, wz);
      parts.push(paint(wheel, 0x15181c));
    }
    return mergeGeometries(parts, false);
  })();
  const carMesh = new THREE.InstancedMesh(
    carBodyGeo,
    new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.35, metalness: 0.55 }),
    MAXCARS
  );
  const carTopMesh = new THREE.InstancedMesh(
    carTopGeo,
    new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.45, metalness: 0.25 }),
    MAXCARS
  );
  for (const m of [carMesh, carTopMesh]) {
    m.frustumCulled = false;
    m.castShadow = true;
    m.count = 0;
    scene.add(m);
  }
  const CAR_COLORS = [0xf2f2f2, 0xc7ccd2, 0x2c3037, 0xcf3d3d, 0x2f66c4, 0xdfb32e, 0x3f8f5c, 0x8a5a3c, 0x9c3b9a, 0x4f8f9c];
  let cars = [];

  // ---------------- 悬停高亮 ----------------
  const hover = new THREE.Mesh(
    new THREE.PlaneGeometry(CELL * 1, CELL * 1).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.45, depthWrite: false })
  );
  hover.position.y = 0.44;
  hover.renderOrder = 2;
  hover.visible = false;
  scene.add(hover);

  const dummy = new THREE.Object3D();
  const tmpColor = new THREE.Color();
  const raycaster = new THREE.Raycaster();
  const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  const hitPoint = new THREE.Vector3();
  let roadCells = [];

  // ---------------- 道路同步 ----------------
  function syncRoads(s) {
    dummy.rotation.set(0, 0, 0);
    roadCells = [];
    let n = 0, m = 0, wn = 0;
    const isRoad = (x, z) => x >= 0 && z >= 0 && x < N && z < N && s.roads[idx(x, z)] === 1;
    for (let z = 0; z < N; z++) {
      for (let x = 0; x < N; x++) {
        const i = idx(x, z);
        if (!s.roads[i]) continue;
        roadCells.push(i);
        const [wx, wz] = cellToWorld(x, z);
        // 沥青路面
        dummy.position.set(wx, 0.15, wz);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        roadMesh.setMatrixAt(n++, dummy.matrix);

        // 人行道：哪一侧没有路，就在那一侧放一条
        const sides = [
          [0, -1, !isRoad(x, z - 1)],
          [0, 1, !isRoad(x, z + 1)],
          [-1, 0, !isRoad(x - 1, z)],
          [1, 0, !isRoad(x + 1, z)],
        ];
        for (const [dx, dz, need] of sides) {
          if (!need) continue;
          const sw = 1.6, sh = 0.42;
          const ox = dx * (CELL / 2 - sw / 2), oz = dz * (CELL / 2 - sw / 2);
          dummy.position.set(wx + ox, sh / 2, wz + oz);
          dummy.scale.set(dx !== 0 ? sw : CELL, sh, dz !== 0 ? sw : CELL);
          dummy.updateMatrix();
          walkMesh.setMatrixAt(wn++, dummy.matrix);
        }

        // 车道中心虚线（仅直行格）
        const w = isRoad(x - 1, z), e = isRoad(x + 1, z);
        const up = isRoad(x, z - 1), dn = isRoad(x, z + 1);
        const horiz = (w || e) && !(up || dn);
        const vert = (up || dn) && !(w || e);
        if (horiz || vert) {
          dummy.position.set(wx, 0.315, wz);
          if (horiz) dummy.scale.set(CELL * 0.55, 1, 0.26);
          else dummy.scale.set(0.26, 1, CELL * 0.55);
          dummy.updateMatrix();
          markMesh.setMatrixAt(m++, dummy.matrix);
        }
      }
    }
    roadMesh.count = n;
    roadMesh.instanceMatrix.needsUpdate = true;
    walkMesh.count = wn;
    walkMesh.instanceMatrix.needsUpdate = true;
    markMesh.count = m;
    markMesh.instanceMatrix.needsUpdate = true;
  }

  // ---------------- 规划色块同步 ----------------
  function syncZones(s) {
    dummy.rotation.set(0, 0, 0);
    const counts = { 1: 0, 2: 0, 3: 0 };
    for (let z = 0; z < N; z++) {
      for (let x = 0; x < N; x++) {
        const t = s.zones[idx(x, z)];
        if (!t) continue;
        const [wx, wz] = cellToWorld(x, z);
        dummy.position.set(wx, 0.05 + t * 0.01, wz);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        const mesh = zoneMeshes[t];
        mesh.setMatrixAt(counts[t]++, dummy.matrix);
      }
    }
    for (const t of [1, 2, 3]) {
      zoneMeshes[t].count = counts[t];
      zoneMeshes[t].instanceMatrix.needsUpdate = true;
    }
  }

  // ---------------- 建筑同步 ----------------
  function syncBuildings(s) {
    dummy.rotation.set(0, 0, 0);
    for (const e of entries) e.n = 0;
    const bs = s.buildings;
    for (let k = 0; k < bs.length; k++) {
      const b = bs[k];
      const grid = matrixGrid[b.type] && matrixGrid[b.type][b.level - 1];
      if (!grid) continue;
      const vi = Math.floor(hashRnd(b.seed, 51) * 3) % 3;
      const entry = grid[vi];
      if (entry.n >= VARIANT_CAP) continue;
      const [cx, cz] = cellToWorld(b.x, b.z);
      const jx = (hashRnd(b.seed, 1) - 0.5) * 0.5;
      const jz = (hashRnd(b.seed, 2) - 0.5) * 0.5;
      const rot = Math.floor(hashRnd(b.seed, 8) * 4) * (Math.PI / 2);
      dummy.position.set(cx + jx, 0.0, cz + jz);
      dummy.rotation.set(0, rot, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      entry.wall.setMatrixAt(entry.n, dummy.matrix);
      entry.trim.setMatrixAt(entry.n, dummy.matrix);
      entry.n++;
    }
    for (const e of entries) {
      e.wall.count = e.n;
      e.trim.count = e.n;
      e.wall.instanceMatrix.needsUpdate = true;
      e.trim.instanceMatrix.needsUpdate = true;
    }
    dummy.rotation.set(0, 0, 0);
  }

  // ---------------- 树木同步（只长在空地上） ----------------
  function syncTrees(s) {
    dummy.rotation.set(0, 0, 0);
    let n = 0;
    for (let z = 0; z < N && n < MAXTREES; z++) {
      for (let x = 0; x < N && n < MAXTREES; x++) {
        const i = idx(x, z);
        if (s.roads[i] || s.zones[i] || s.bGrid[i] >= 0) continue;
        if (hashRnd(i, 777) > 0.05) continue;
        const [wx, wz] = cellToWorld(x, z);
        const ox = (hashRnd(i, 778) - 0.5) * 5.2, oz = (hashRnd(i, 779) - 0.5) * 5.2;
        const sc = 0.75 + hashRnd(i, 780) * 0.65;
        dummy.position.set(wx + ox, 0, wz + oz);
        dummy.rotation.set(0, hashRnd(i, 781) * Math.PI * 2, 0);
        dummy.scale.set(sc, sc * (0.85 + hashRnd(i, 782) * 0.4), sc);
        dummy.updateMatrix();
        treeMesh.setMatrixAt(n++, dummy.matrix);
      }
    }
    treeMesh.count = n;
    treeMesh.instanceMatrix.needsUpdate = true;
    dummy.rotation.set(0, 0, 0);
  }

  // ---------------- 车辆 ----------------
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
      if (dx === pdx && dz === pdz) weight = 4;
      else if (dx === -pdz && dz === pdx) weight = 1.5;
      else if (dx === pdz && dz === -pdx) weight = 0.8;
      opts.push({ nx, nz, weight });
    }
    if (opts.length) {
      let total = 0; for (const o of opts) total += o.weight;
      let r = Math.random() * total;
      for (const o of opts) { r -= o.weight; if (r <= 0) return [o.nx, o.nz]; }
      return [opts[0].nx, opts[0].nz];
    }
    if (s.roads[idx(fx, fz)] === 1) return [fx, fz];
    return null;
  }

  function updateCars(dt, s) {
    const mult = s.paused ? 0 : Math.min(s.speed, 2.5);
    let write = 0;
    for (let k = 0; k < cars.length; k++) {
      const c = cars[k];
      if (s.roads[idx(c.tx, c.tz)] !== 1 || s.roads[idx(c.fx, c.fz)] !== 1) continue;
      c.t += dt * mult * c.v * 1.15;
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
      carTopMesh.setMatrixAt(k, dummy.matrix);
      carMesh.setColorAt(k, tmpColor.setHex(c.color));
    }
    carMesh.count = cars.length;
    carTopMesh.count = cars.length;
    carMesh.instanceMatrix.needsUpdate = true;
    carTopMesh.instanceMatrix.needsUpdate = true;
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

  function resetCars() { cars = []; carMesh.count = 0; carTopMesh.count = 0; }

  function resize() {
    const w = container.clientWidth, h = container.clientHeight;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h);
  }
  window.addEventListener('resize', resize);

  return {
    renderer, scene, camera, controls, sun, ground,
    syncRoads, syncZones, syncBuildings, syncTrees, updateCars, resetCars,
    setHover, pickCell, resize,
    render() { renderer.render(scene, camera); },
  };
}