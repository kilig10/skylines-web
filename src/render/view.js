import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { SMAAPass } from 'three/addons/postprocessing/SMAAPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { N, CELL, WORLD, ZONE_INFO, ZONE_R, ZONE_C, ZONE_I, ZONE_O, inBounds, idx, clamp, RIVER, riverCenter, riverDepth, waterDepth, hillHeight, terrainY, isWaterCell, terrainMap, ROAD_INFO, ELEVATED_Y, TUNNEL_Y, DENS_INFO, PLANT_SPECS, plantKind, codeType, codeDens, isOneWayType, isElevType, isGroundType, isPathType, isTunnelType, isRoundType, terraRaw, TERRA_STEP, TILES, TILE, cvdRGB, cvdHex, getActiveMapId } from '../core/config.js';
import { mapEngine, mapLakeDepth, riverRibbonPath, getMapPalette } from '../core/maps.js';
import { rushFactor, jamOfLoad, hourOf } from '../core/traffic.js';
import { computeCap } from '../core/city.js';
import { makeGrassTexture, makeGrassNormalTexture, makeAsphaltTexture, makeConcreteTexture, makeWaterNormalTexture, makeIconTexture, makeArrowTexture, makeRoofTileTexture, makeNoiseTexture } from './textures.js';
import { createBuildingKit, BUILDING_VARIANTS } from './buildings.js';
import { createUtilityKit } from './utilities.js';
import { extStage, extVisitorMul, deliverCargo, freightSummary } from '../core/freight.js';

const HALF = WORLD / 2;
const MAXCARS = 620;
const MAXTREES = 6500; // v2.2：500 格大地图（12 倍面积），树木上限 2800 → 6500
const VARIANT_CAP = 3000;
// v2.2：地图扩到 500×500=25 万格，实例容量不能再直接按 N*N 分配（每 1 万实例约 0.64MB 矩阵显存，25 万 × 多个网格会爆内存）；
// 这里改为按「城市实际规模」封顶，syncRoads / syncZones 超出上限后停止渲染后续格子（性能与显存可控）。
const CELL_CAP = Math.min(N * N, 36000);
const WALK_CAP = CELL_CAP * 4;
const ROUND_CAP = Math.min(N * N, 2400);
const ZONE_CAP = Math.min(N * N, 36000);
const MAX_LAMPS = 1600;
const MAX_ZEBRA = 40000;
const MAX_MARKS = Math.min(N * N * 4, 150000);
const MAX_PADS = 6000;
const MAX_PLANTS = 64;
const MAX_ICONS = 3000;
const MAX_RAILS = Math.min(N * N * 4, 150000);
const MAX_PUD = 260;
const MAX_STREET_TREE = 1400;
const MAX_PARKED = 420;
const MAX_BLINK = 800;
const MAX_GLOW = 1400;
const MAXBUS = 40;
const MAX_ARROWS = Math.min(N * N * 2, 80000);
const MAX_TUN_PORTAL = 400;
const DIRS4 = [[1, 0], [-1, 0], [0, 1], [0, -1]];

export function cellToWorld(x, z) {
  return [(x + 0.5) * CELL - HALF, (z + 0.5) * CELL - HALF];
}
export function worldToCell(wx, wz) {
  const x = Math.floor((wx + HALF) / CELL);
  const z = Math.floor((wz + HALF) / CELL);
  return inBounds(x, z) ? [x, z] : null;
}
// 该格中心是否水面（查静态地貌缓存，25 万格全图循环时不用再逐格做椭圆判定）
export function terrainWaterCell(x, z) {
  return terrainMap().depth[z * N + x] > 0.02;
}

function hashRnd(seed, k) {
  let t = (seed + k * 0x9e3779b9) | 0;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

function paintGeo(geo, hex) {
  if (geo.index) geo = geo.toNonIndexed();
  const c = new THREE.Color(hex);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

function smoothstep(a, b, x) {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
}

// ---------------------------------------------------------------------------
// 天空：渐变 + 太阳光晕 + 夜晚星空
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
uniform vec3 sunDir;
uniform vec3 sunGlow;
uniform float nightMix;
uniform float cloudAmount;
uniform vec3 cloudLit;
uniform vec3 cloudShade;
uniform float time;
varying vec3 vWorldPos;
float hash(vec3 p) { return fract(sin(dot(p, vec3(12.9898, 78.233, 37.719))) * 43758.5453); }
float hash21(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float vnoise(vec2 p) {
  vec2 i = floor(p); vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x), mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x), u.y);
}
float fbm(vec2 p) {
  float a = 0.5, s = 0.0;
  for (int i = 0; i < 5; i++) { s += a * vnoise(p); p = p * 2.03 + vec2(17.1, 9.2); a *= 0.5; }
  return s;
}
void main() {
  vec3 dir = normalize(vWorldPos);
  float h = dir.y;
  vec3 col = mix(horizonColor, topColor, pow(clamp(h, 0.0, 1.0), 0.58));
  col = mix(col, bottomColor, smoothstep(0.02, -0.25, h));
  float sd = max(dot(dir, sunDir), 0.0);
  col += sunGlow * (pow(sd, 1500.0) * 7.0 + pow(sd, 48.0) * 0.42 + pow(sd, 6.0) * 0.09);
  // 云层：视线投影到高空平面上的分形噪声，靠太阳一侧的云更亮
  if (h > 0.012 && cloudAmount > 0.01) {
    vec2 cp = dir.xz / (h + 0.14) * 1.15 + vec2(time * 0.004, time * 0.0016);
    float n = fbm(cp);
    float n2 = fbm(cp * 2.6 + vec2(4.0, 1.5));
    vec2 flatDir = normalize(dir.xz + vec2(1e-5));
    vec2 flatSun = normalize(sunDir.xz + vec2(1e-5));
    // v1.8 立体云：朝太阳方向再做一次差分采样当作云体的「受光面/背光面」，受光面亮、云底厚处压暗，并带银色亮边
    float nS = fbm(cp + flatSun * 0.16);
    float d = n * 0.74 + n2 * 0.26;
    float dS = nS * 0.74 + n2 * 0.26;
    float cov = smoothstep(1.0 - cloudAmount * 0.78, 1.04 - cloudAmount * 0.34, d);
    float sunSide = pow(max(dot(flatDir, flatSun), 0.0), 3.0);
    float grad = clamp((d - dS) * 7.5, -1.0, 1.0);
    float thick = smoothstep(0.25, 0.95, d);
    float lit = clamp(0.5 + grad * 0.72 + (0.5 - thick) * 0.3 + n2 * 0.55 + sunSide * 0.32 - 0.12, 0.0, 1.0);
    vec3 ccol = mix(cloudShade, cloudLit, lit);
    ccol += cloudLit * pow(max(grad, 0.0), 2.0) * 0.15 * (1.0 - thick * 0.5);
    float fade = smoothstep(0.012, 0.16, h);
    col = mix(col, ccol, cov * fade * clamp(cloudAmount * 1.5, 0.0, 1.0) * (0.86 - 0.10 * thick));
    // 高空卷云：稀薄丝缕层，给天空增加纵深
    if (h > 0.06) {
      vec2 cp2 = cp * 0.42 + vec2(time * 0.0022, -time * 0.0008) + vec2(3.7, 8.1);
      float ci = fbm(vec2(cp2.x * 2.4, cp2.y * 0.7));
      float cim = smoothstep(0.52, 0.82, ci) * smoothstep(0.06, 0.3, h) * (1.0 - 0.72 * cov);
      col = mix(col, mix(cloudLit, col, 0.35), cim * 0.28 * clamp(cloudAmount * 1.3, 0.0, 1.0));
    }
  }
  if (nightMix > 0.01 && h > 0.02) {
    vec3 ip = floor(dir * 230.0);
    float n = hash(ip);
    float tw = smoothstep(0.9969, 1.0, n);
    col += vec3(0.85, 0.9, 1.0) * tw * nightMix * 1.5 * smoothstep(0.02, 0.22, h);
  }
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
      sunDir: { value: new THREE.Vector3(0.45, 0.75, 0.35).normalize() },
      sunGlow: { value: new THREE.Color(0xfff0d0) },
      nightMix: { value: 0 },
      cloudAmount: { value: 0.55 },
      cloudLit: { value: new THREE.Color(0xffffff) },
      cloudShade: { value: new THREE.Color(0xb6c4d6) },
      time: { value: 0 },
    },
    vertexShader: SKY_VERT,
    fragmentShader: SKY_FRAG,
  });
}

// ---------------------------------------------------------------------------
// 屏幕空间环境光遮蔽（SSAO）：用深度纹理重建视空间坐标，在半球内采样
// 直接乘到颜色上，让建筑根部、路缘、车底有接触阴影
// ---------------------------------------------------------------------------
const AO_SHADER = {
  uniforms: {
    tDiffuse: { value: null },
    tDepth: { value: null },
    uProjInv: { value: new THREE.Matrix4() },
    uProjScale: { value: new THREE.Vector2(1, 1) },
    uRadius: { value: 2.1 },
    uIntensity: { value: 2.25 },
    uMaxDist: { value: 900 },
  },
  vertexShader: `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`,
  fragmentShader: `
uniform sampler2D tDiffuse;
uniform sampler2D tDepth;
uniform mat4 uProjInv;
uniform vec2 uProjScale;
uniform float uRadius;
uniform float uIntensity;
uniform float uMaxDist;
varying vec2 vUv;
vec3 viewPos(vec2 uv, float d) {
  vec4 p = uProjInv * vec4(uv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0);
  return p.xyz / p.w;
}
float ign(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
void main() {
  vec4 col = texture2D(tDiffuse, vUv);
  float d = texture2D(tDepth, vUv).x;
  if (d >= 0.99999) { gl_FragColor = col; return; }
  vec3 P = viewPos(vUv, d);
  float lin = -P.z;
  float fade = 1.0 - smoothstep(uMaxDist * 0.55, uMaxDist, lin);
  if (fade <= 0.002) { gl_FragColor = col; return; }
  vec3 N = normalize(cross(dFdx(P), dFdy(P)));
  float ang = ign(gl_FragCoord.xy) * 6.2831853;
  float radius = uRadius * (1.0 + lin * 0.0015);
  float occ = 0.0;
  for (int i = 0; i < 14; i++) {
    float t = (float(i) + 0.5) / 14.0;
    float a = ang + float(i) * 2.39996323;
    float rr = sqrt(t) * radius;
    vec2 off = vec2(cos(a), sin(a)) * rr;
    vec2 uv2 = vUv + vec2(off.x * uProjScale.x, off.y * uProjScale.y) / (2.0 * lin);
    if (uv2.x < 0.0 || uv2.x > 1.0 || uv2.y < 0.0 || uv2.y > 1.0) continue;
    float d2 = texture2D(tDepth, uv2).x;
    if (d2 >= 0.99999) continue;
    vec3 Q = viewPos(uv2, d2);
    vec3 v = Q - P;
    float dist = length(v);
    if (dist < 0.03) continue;
    float nd = dot(v / dist, N);
    occ += max(0.0, nd - 0.1) * (1.0 - smoothstep(0.0, radius, dist));
  }
  float ao = clamp(occ / 14.0 * uIntensity, 0.0, 0.8) * fade;
  gl_FragColor = vec4(col.rgb * (1.0 - ao), col.a);
}`,
};

// 清晰度增强（v2.0，CAS 风格的自适应锐化）：放在所有后处理之后、直接输出到屏幕
// 用 9 点高斯模糊做 unsharp mask，结果限制在 3×3 邻域极值的一个小余量内，避免白边光晕；
// 平坦区域差值接近 0 自然不放大噪点，只在边缘处增强对比，显著改善「发糊」观感
const SHARP_SHADER = {
  uniforms: {
    tDiffuse: { value: null },
    uTexel: { value: new THREE.Vector2(1 / 1280, 1 / 720) },
    uSharp: { value: 0.45 },
  },
  vertexShader: `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`,
  fragmentShader: `
uniform sampler2D tDiffuse;
uniform vec2 uTexel;
uniform float uSharp;
varying vec2 vUv;
void main() {
  vec2 d = uTexel;
  vec3 c  = texture2D(tDiffuse, vUv).rgb;
  vec3 n  = texture2D(tDiffuse, vUv + vec2(0.0, d.y)).rgb;
  vec3 s  = texture2D(tDiffuse, vUv - vec2(0.0, d.y)).rgb;
  vec3 e  = texture2D(tDiffuse, vUv + vec2(d.x, 0.0)).rgb;
  vec3 w  = texture2D(tDiffuse, vUv - vec2(d.x, 0.0)).rgb;
  vec3 ne = texture2D(tDiffuse, vUv + d).rgb;
  vec3 nw = texture2D(tDiffuse, vUv + vec2(-d.x, d.y)).rgb;
  vec3 se = texture2D(tDiffuse, vUv + vec2(d.x, -d.y)).rgb;
  vec3 sw = texture2D(tDiffuse, vUv - d).rgb;
  vec3 blur = (c * 4.0 + (n + s + e + w) * 2.0 + (ne + nw + se + sw)) / 16.0;
  vec3 mn = min(min(min(n, s), min(e, w)), min(min(ne, nw), min(se, sw)));
  mn = min(mn, c);
  vec3 mx = max(max(max(n, s), max(e, w)), max(max(ne, nw), max(se, sw)));
  mx = max(mx, c);
  vec3 range = mx - mn;
  vec3 outc = clamp(c + (c - blur) * (uSharp * 1.8), mn - range * 0.2, mx + range * 0.2);
  gl_FragColor = vec4(outc, 1.0);
}`,
};

// 调色 + 暗角（在 sRGB 输出之后做）
const GRADE_SHADER = {
  uniforms: {
    tDiffuse: { value: null },
    uVignette: { value: 0.3 },
    uSat: { value: 1.06 },
    uContrast: { value: 0.14 },
    uWarm: { value: new THREE.Color(1.10, 0.97, 0.84) },
    uWarmAmt: { value: 0 },
  },
  vertexShader: `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`,
  fragmentShader: `
uniform sampler2D tDiffuse;
uniform float uVignette;
uniform float uSat;
uniform float uContrast;
uniform vec3 uWarm;
uniform float uWarmAmt;
varying vec2 vUv;
void main() {
  vec3 c = texture2D(tDiffuse, vUv).rgb;
  c = mix(c, c * c * (3.0 - 2.0 * c), uContrast);
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = mix(vec3(l), c, uSat);
  // v1.8 黄昏暖色调：日落前后整体偏金橙，同时稍微抬一点暗部暖光
  c *= mix(vec3(1.0), uWarm, uWarmAmt);
  c += vec3(0.035, 0.014, 0.0) * uWarmAmt * (1.0 - smoothstep(0.0, 0.55, l));
  vec2 q = vUv - 0.5;
  float v = 1.0 - dot(q, q) * uVignette - q.y * q.y * uVignette * 0.6;
  c *= clamp(v, 0.0, 1.0);
  gl_FragColor = vec4(c, 1.0);
}`,
};

// ---------------------------------------------------------------------------
// 屏幕空间反射（SSR）：在 AO 之后执行。材质的反射权重被写进了颜色缓冲的 alpha 通道
// （见 injectSsrMask：河水 / 雨天湿路面 / 人行道），这里对 alpha > 0 的像素用深度重建
// 视空间位置与法线，沿反射方向在屏幕空间里步进，命中场景颜色后按菲涅尔权重混合回去
// ---------------------------------------------------------------------------
function injectSsrMask(mat, value = 0) {
  const u = { value };
  mat.userData.ssrMask = u;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uSsrMask = u;
    shader.fragmentShader = 'uniform float uSsrMask;\n' + shader.fragmentShader.replace(
      '#include <opaque_fragment>',
      '#include <opaque_fragment>\n\tgl_FragColor.a = uSsrMask;'
    );
  };
  mat.customProgramCacheKey = () => 'ssr-mask';
  return u;
}

const SSR_SHADER = {
  uniforms: {
    tDiffuse: { value: null },
    tDepth: { value: null },
    uProj: { value: new THREE.Matrix4() },
    uProjInv: { value: new THREE.Matrix4() },
    uStrength: { value: 1.0 },
    uFrame: { value: 0 },
  },
  vertexShader: `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`,
  fragmentShader: `
uniform sampler2D tDiffuse;
uniform sampler2D tDepth;
uniform mat4 uProj;
uniform mat4 uProjInv;
uniform float uStrength;
uniform float uFrame;
varying vec2 vUv;
vec3 viewPos(vec2 uv, float d) {
  vec4 p = uProjInv * vec4(uv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0);
  return p.xyz / p.w;
}
float ign(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
void main() {
  vec4 base = texture2D(tDiffuse, vUv);
  float mask = base.a;
  float d = texture2D(tDepth, vUv).x;
  if (d >= 0.99999 || mask < 0.02) { gl_FragColor = vec4(base.rgb, 1.0); return; }
  vec3 P = viewPos(vUv, d);
  float dist = -P.z;
  if (dist > 4200.0) { gl_FragColor = vec4(base.rgb, 1.0); return; }
  vec3 N = normalize(cross(dFdx(P), dFdy(P)));
  vec3 V = normalize(P);
  if (dot(N, V) > 0.0) N = -N;
  float ndv = clamp(dot(N, -V), 0.0, 1.0);
  float fres = 0.05 + 0.95 * pow(1.0 - ndv, 4.0);
  vec3 R = reflect(V, N);
  float jitter = ign(gl_FragCoord.xy + vec2(uFrame * 7.0, uFrame * 3.0));
  vec3 pos = P + N * 0.35;
  float stepL = max(0.35, dist * 0.012) * (0.8 + 0.4 * jitter);
  float hit = 0.0;
  vec2 hitUv = vec2(0.0);
  for (int i = 0; i < 26; i++) {
    pos += R * stepL;
    if (pos.z > -0.6) break;
    vec4 clip = uProj * vec4(pos, 1.0);
    vec2 uv = clip.xy / clip.w * 0.5 + 0.5;
    if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) break;
    float ds = texture2D(tDepth, uv).x;
    if (ds >= 0.99999) { stepL *= 1.16; continue; }
    vec3 Q = viewPos(uv, ds);
    float diff = Q.z - pos.z;
    if (diff > 0.15 && diff < stepL * 2.4 + 1.6) { hit = 1.0; hitUv = uv; break; }
    stepL *= 1.16;
  }
  vec3 outc = base.rgb;
  if (hit > 0.5) {
    vec2 e = smoothstep(vec2(0.02), vec2(0.09), hitUv) * (vec2(1.0) - smoothstep(vec2(0.91), vec2(0.98), hitUv));
    float edge = e.x * e.y;
    vec3 hitCol = texture2D(tDiffuse, hitUv).rgb;
    float fadeDist = 1.0 - smoothstep(2600.0, 4200.0, dist);
    float w = clamp(mask * uStrength * (fres * 1.55 + 0.1), 0.0, 0.9) * edge * fadeDist;
    outc = mix(base.rgb, hitCol, w);
  }
  gl_FragColor = vec4(outc, 1.0);
}`,
};

export function createView(container) {
  const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
  const DPR = Math.min(window.devicePixelRatio || 1, 2);
  renderer.setPixelRatio(DPR);
  renderer.setSize(container.clientWidth, container.clientHeight);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.04;
  container.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog(0xd6e6f5, 820, 2500);

  // 天空穹顶
  const skyMat = makeSkyMaterial();
  const sky = new THREE.Mesh(new THREE.SphereGeometry(9000, 32, 16), skyMat); // v2.2：天空穹顶半径放大并每帧跟随相机
  sky.frustumCulled = false;
  scene.add(sky);

  // 环境贴图（白天天空 + 太阳亮斑），给玻璃、车漆、水面做反射
  {
    const pmrem = new THREE.PMREMGenerator(renderer);
    const envScene = new THREE.Scene();
    const envMat = makeSkyMaterial();
    envMat.uniforms.sunGlow.value = new THREE.Color(0xfff6df).multiplyScalar(2.2);
    envScene.add(new THREE.Mesh(new THREE.SphereGeometry(100, 32, 16), envMat));
    const envGround = new THREE.Mesh(
      new THREE.CircleGeometry(96, 24).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0x5a6e4a })
    );
    envGround.position.y = -4;
    envScene.add(envGround);
    const envRT = pmrem.fromScene(envScene, 0.03);
    scene.environment = envRT.texture;
    pmrem.dispose();
  }

  const camera = new THREE.PerspectiveCamera(42, container.clientWidth / container.clientHeight, 1, 22000); // v2.2：地图 4000 单位宽，远裁剪面 6000 → 22000
  camera.position.set(70, 300, 500);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.set(0, 12, 0);
  controls.enableDamping = true;
  controls.dampingFactor = 0.09;
  controls.minDistance = 22;
  controls.maxDistance = 5600; // v2.2：4000 单位宽的大地图，允许拉远到能看到整张地图与远山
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
  // 高精度跟随阴影：阴影相机比地图小一圈、始终罩住镜头目标，4096 贴图下每像素约 15cm，远处也能看清楼影
  sun.shadow.mapSize.set(4096, 4096);
  sun.shadow.camera.left = -310;
  sun.shadow.camera.right = 310;
  sun.shadow.camera.top = 310;
  sun.shadow.camera.bottom = -310;
  sun.shadow.camera.near = 20;
  sun.shadow.camera.far = 1400;
  sun.shadow.bias = -0.0002;
  sun.shadow.normalBias = 0.45;
  sun.shadow.radius = 2.5;
  scene.add(sun);
  scene.add(sun.target);
  const moon = new THREE.DirectionalLight(0x8fa9dd, 0.0);
  moon.position.set(-220, 320, -140);
  scene.add(moon);

  // ---------------- 水面 + 地面 ----------------
  const waterMat = new THREE.MeshStandardMaterial({ color: 0x33638c, roughness: 0.15, metalness: 0.05 });
  const water = new THREE.Mesh(new THREE.PlaneGeometry(30000, 30000), waterMat);
  water.rotation.x = -Math.PI / 2;
  water.position.y = -0.85;
  scene.add(water);

  const grassTex = makeGrassTexture();
  grassTex.repeat.set(N, N);
  grassTex.anisotropy = renderer.capabilities.getMaxAnisotropy();
  // 地面按自然地貌起伏（v2.1）：河床 / 湖盆下挖 RIVER.depth，丘陵按 hillHeight 隆起；
  // 顶点色区分草地（含明暗斑块）/ 河湖岸沙土 / 水下淤泥 / 丘陵（低坡深绿 → 高处岩石灰褐）
  const groundGeo = new THREE.PlaneGeometry(WORLD, WORLD, N, N); // v2.2：每个网格一格，500×500 顶点精确贴合湖盆 / 山脊
  groundGeo.rotateX(-Math.PI / 2);
  const groundPos = groundGeo.attributes.position;
  const groundColArr = new Float32Array(groundPos.count * 3);
  // v2.3：单个地面顶点的高度与颜色（同时考虑基础地貌 + 玩家地形改造叠层；顶点取四周四格增量的平均 → 坡面圆滑）
  // v6.1：按地图预设取生物群系配色（草地/沙/岩/水/淤泥），地面顶点色直接写目标色，贴图只负责细节明暗
  function paletteColors(id) {
    const p = getMapPalette(id);
    const mk = (h) => new THREE.Color(h);
    return { grass: mk(p.grass), sand: mk(p.sand), rock: mk(p.rock), water: mk(p.water), mud: mk(p.mud) };
  }
  let palNow = paletteColors(getActiveMapId());
  function paintGroundVertex(i, wx, wz) {
    const cx = Math.floor((wx + HALF) / CELL), cz = Math.floor((wz + HALF) / CELL);
    let acc = 0, cnt = 0;
    for (let k = 0; k < 4; k++) {
      const ax = cx - (k & 1), az = cz - (k >> 1);
      if (ax >= 0 && az >= 0 && ax < N && az < N) { acc += terraRaw()[az * N + ax] - 128; cnt++; }
    }
    const dlt = cnt ? (acc / cnt) * TERRA_STEP : 0;
    const bd = waterDepth(wx, wz);
    const by = bd > 0 ? -RIVER.depth * bd : hillHeight(wx, wz);
    let y = by + dlt;
    // v6.2：地图边界自然入海——最外 3 格逐渐下沉到水面以下，方形草板边缘变成缓坡海岸/浅滩
    {
      const eD = Math.min(cx, cz, N - cx, N - cz);
      if (eD < 3) {
        const ef = 1 - Math.max(0, eD) / 3;
        const edgeY = -RIVER.depth * 1.1 - 0.1;
        if (y > edgeY) y += (edgeY - y) * ef * ef;
      }
    }
    groundPos.setY(i, y);
    const d = y < 0 ? clamp(-y / RIVER.depth, 0, 1) : 0;
    const hill = y > 0 ? y : 0;
    let r, g, b;
    if (d > 0) {
      // 沙滩（浅水透出暖沙）→ 浅水 → 水下淤泥（随水深压暗）
      const t = clamp(d / 0.30, 0, 1);
      const u = clamp((d - 0.26) / 0.55, 0, 1);
      const sr = palNow.sand.r * 1.08, sg2 = palNow.sand.g * 1.06, sb = palNow.sand.b * 0.98;
      r = sr + (palNow.mud.r - sr) * u * 0.82;
      g = sg2 + (palNow.mud.g - sg2) * u * 0.82;
      b = sb + (palNow.mud.b - sb) * u * 0.82;
      const dim = 1 - 0.18 * t;
      r *= dim; g *= dim; b *= dim;
    } else {
      // 草地明暗斑块：两层正弦噪声（世界坐标锚定），模拟日照斑驳 / 土壤干湿
      const n1 = Math.sin(wx * 0.019 + Math.sin(wz * 0.014) * 1.7) * Math.sin(wz * 0.021 + Math.sin(wx * 0.012) * 1.4);
      const n2 = Math.sin((wx + wz) * 0.053 + 1.2) * Math.sin((wx - wz) * 0.047);
      const bright = 0.90 + 0.16 * n1 + 0.06 * n2;
      const wet = clamp(-n1, 0, 1);
      r = palNow.grass.r * bright * (1 - 0.10 * wet);
      g = palNow.grass.g * bright * (1 - 0.04 * wet);
      b = palNow.grass.b * bright * (1 - 0.10 * wet);
      // v6.1 修复：只在紧邻水面（1~2 格）的低地铺亮沙滩，避免整片平原都被误染成沙色
      if (hill < 0.9) {
        const TM = terrainMap();
        let near = 0;
        for (let dz = -1; dz <= 1; dz++) {
          for (let dx = -1; dx <= 1; dx++) {
            if (!dx && !dz) continue;
            const ax = cx + dx, az = cz + dz;
            if (ax < 0 || az < 0 || ax >= N || az >= N) continue;
            if (TM.depth[az * N + ax] > 0.02) {
              const dd = Math.sqrt(dx * dx + dz * dz);
              const f = 1 - clamp((dd - 0.35) / 1.15, 0, 1);
              if (f > near) near = f;
            }
          }
        }
        const sT = near * (1 - clamp(hill / 0.9, 0, 1)) * 0.92;
        if (sT > 0.01) { r += (palNow.sand.r * 1.10 - r) * sT; g += (palNow.sand.g * 1.08 - g) * sT; b += (palNow.sand.b * 0.96 - b) * sT; }
      }
      if (hill > 0.05) {
        const ridge = 0.5 + 0.5 * Math.sin(wx * 0.19 + wz * 0.12) * Math.sin(wz * 0.17 - wx * 0.07 + 0.7);
        const grassT = clamp(hill / 5.0, 0, 1);
        r *= 1 - 0.10 * grassT; g *= 1 - 0.05 * grassT; b *= 1 - 0.08 * grassT;
        const rockT = clamp((hill - 4.2) / 7.2, 0, 1) * (0.85 + 0.15 * ridge);
        const rk = 0.82 + 0.34 * ridge;
        r += (palNow.rock.r * rk - r) * rockT;
        g += (palNow.rock.g * rk - g) * rockT;
        b += (palNow.rock.b * rk - b) * rockT;
      }
    }
    groundColArr[i * 3] = r; groundColArr[i * 3 + 1] = g; groundColArr[i * 3 + 2] = b;
  }
  for (let iz = 0; iz <= N; iz++) {
    for (let ix = 0; ix <= N; ix++) {
      const i = iz * (N + 1) + ix;
      paintGroundVertex(i, -HALF + ix * CELL, -HALF + iz * CELL);
    }
  }
  groundGeo.setAttribute('color', new THREE.BufferAttribute(groundColArr, 3));
  groundGeo.computeVertexNormals();
  const grassNrm = makeGrassNormalTexture();
  grassNrm.repeat.set(N, N);
  const groundMat = new THREE.MeshStandardMaterial({ map: grassTex, normalMap: grassNrm, normalScale: new THREE.Vector2(0.5, 0.5), vertexColors: true, roughness: 0.95, metalness: 0.0 });
  const groundSsr = injectSsrMask(groundMat, 0);
  // v6.1：积雪改为地面材质着色器内混合（世界坐标锚定），彻底去掉与地面共面的透明雪盖层——
  // 不再出现随镜头滑动/闪烁，也不再因雪盖遮罩把湖岸河岸留成一圈绿色的“春天”。
  const snowAmtU = { value: 0 };
  const groundOBC = groundMat.onBeforeCompile;
  groundMat.onBeforeCompile = (shader) => {
    groundOBC(shader);
    shader.uniforms.uSnowAmt = snowAmtU;
    shader.vertexShader = 'varying vec3 vSnowWPos;\nvarying vec3 vSnowNrm;\n' + shader.vertexShader.replace(
      '#include <begin_vertex>',
      '#include <begin_vertex>\n\tvSnowWPos = (modelMatrix * vec4(position, 1.0)).xyz;\n\tvSnowNrm = normalize(mat3(modelMatrix) * normal);'
    );
    shader.fragmentShader = 'uniform float uSnowAmt;\nvarying vec3 vSnowWPos;\nvarying vec3 vSnowNrm;\n' + shader.fragmentShader.replace(
      '#include <color_fragment>',
      `#include <color_fragment>
      {
        float snA = uSnowAmt;
        if (snA > 0.001) {
          // 世界锚定的积雪斑块（叠加两层低频扰动；陡坡/迎风处雪更薄，平地更厚）
          float sn1 = sin(vSnowWPos.x * 0.017 + 1.3) * sin(vSnowWPos.z * 0.021 + 0.4);
          float sn2 = sin(vSnowWPos.x * 0.061 + vSnowWPos.z * 0.047) * 0.5 + sin(vSnowWPos.z * 0.089 - vSnowWPos.x * 0.053) * 0.5;
          float flatN = smoothstep(0.45, 0.92, vSnowNrm.y);
          float sn = clamp(snA * (0.74 + 0.22 * sn1 + 0.10 * sn2) * mix(0.42, 1.0, flatN), 0.0, 0.96);
          vec3 snowCol = vec3(0.90, 0.935, 0.98);
          diffuseColor.rgb = mix(diffuseColor.rgb, snowCol, sn);
        }
      }`
    );
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <roughnessmap_fragment>',
      `#include <roughnessmap_fragment>
      roughnessFactor = mix(roughnessFactor, 0.82, clamp(uSnowAmt, 0.0, 1.0));`
    );
  };
  groundMat.customProgramCacheKey = () => 'ssr-mask-snow';
  const ground = new THREE.Mesh(groundGeo, groundMat);
  ground.receiveShadow = true;
  scene.add(ground);
  // v5.0：地面材质分区（岩土贴花）——按坡度与高度生成，颜色跟随地图配色；不再有四季常驻的白色假雪斑
  const ROCK_N = 900;
  const rockMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.96, metalness: 0.0, transparent: true, opacity: 0.55, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1 });
  const rockMesh = new THREE.InstancedMesh(new THREE.CircleGeometry(1, 9).rotateX(-Math.PI / 2), rockMat, ROCK_N);
  rockMesh.frustumCulled = false; rockMesh.count = 0; rockMesh.visible = false; rockMesh.renderOrder = 1;
  scene.add(rockMesh);
  let rockBuilt = -1;
  function rebuildRockDetails() {
    const TM = terrainMap();
    if (rockBuilt === TM.ver) return;
    rockBuilt = TM.ver;
    let n = 0;
    const step = 7;
    const rk = palNow.rock;
    for (let z = 4; z < N && n < ROCK_N; z += step) {
      for (let x = 4; x < N && n < ROCK_N; x += step) {
        const h = TM.hill[z * N + x];
        if (h < 2.2) continue;
        const jx = (hashRnd(z * N + x, 601) - 0.5) * 5, jz = (hashRnd(z * N + x, 602) - 0.5) * 5;
        const [wx, wz] = cellToWorld(x, z);
        dummy.position.set(wx + jx, terrainY(wx + jx, wz + jz) + 0.12, wz + jz);
        dummy.rotation.set(0, hashRnd(z * N + x, 603) * 6.28, 0);
        const sc = 0.9 + hashRnd(z * N + x, 604) * 1.6;
        dummy.scale.set(sc, 1, sc * (0.6 + hashRnd(z * N + x, 605) * 0.8));
        dummy.updateMatrix();
        rockMesh.setMatrixAt(n, dummy.matrix);
        const tone = 0.78 + hashRnd(z * N + x, 606) * 0.42;
        tmpColor.setRGB(rk.r * tone, rk.g * tone, rk.b * tone);
        rockMesh.setColorAt(n, tmpColor);
        n++;
      }
    }
    rockMesh.count = n;
    rockMesh.instanceMatrix.needsUpdate = true;
    if (rockMesh.instanceColor) rockMesh.instanceColor.needsUpdate = true;
    dummy.rotation.set(0, 0, 0); dummy.scale.set(1, 1, 1);
  }
  // v6.1：旧的透明雪盖层与积雪遮罩已移除（雪由 groundMat 着色器世界锚定混合，见上）
  // v2.3：地形改造后局部刷新地面网格（x0..x1 / z0..z1 为格坐标；不传则全图重刷）
  function refreshTerrain(x0, z0, x1, z1) {
    const ax0 = Math.max(0, (x0 === undefined ? 0 : x0)), az0 = Math.max(0, (z0 === undefined ? 0 : z0));
    const ax1 = Math.min(N, (x1 === undefined ? N : x1)), az1 = Math.min(N, (z1 === undefined ? N : z1));
    for (let iz = az0; iz <= az1; iz++) {
      for (let ix = ax0; ix <= ax1; ix++) {
        paintGroundVertex(iz * (N + 1) + ix, -HALF + ix * CELL, -HALF + iz * CELL);
      }
    }
    groundPos.needsUpdate = true;
    groundGeo.attributes.color.needsUpdate = true;
    groundGeo.computeVertexNormals();
    groundGeo.attributes.normal.needsUpdate = true;
    groundGeo.computeBoundingSphere();
  }
  // ---------------- 河道水面 ----------------
  const waterNormal = makeWaterNormalTexture();
  waterNormal.repeat.set(3, 1);
  // v6.2：水面着色器——按水深渐变（浅滩青绿→深海蓝）、岸边动态浪花泡沫、风浪碎高光
  let lakeNrm = null;
  const waterShU = {
    uTime: { value: 0 },
    uDepthMap: { value: null },
    uShallow: { value: new THREE.Color(0x7fd8d2) },
    uFoam: { value: new THREE.Color(0xffffff) },
    uWind: { value: 0 },
    uIce: { value: 0 },
    uRain: { value: 0 },
  };
  function buildWaterDepthTex() {
    const S = 192;
    const data = new Uint8Array(S * S);
    for (let iz = 0; iz < S; iz++) {
      for (let ix = 0; ix < S; ix++) {
        const wx = -HALF + ((ix + 0.5) / S) * WORLD;
        const wz = -HALF + ((iz + 0.5) / S) * WORLD;
        const d = clamp(waterDepth(wx, wz), 0, 1);
        data[iz * S + ix] = Math.round(d * 255);
      }
    }
    const tex = new THREE.DataTexture(data, S, S, THREE.RedFormat, THREE.UnsignedByteType);
    tex.minFilter = THREE.LinearFilter; tex.magFilter = THREE.LinearFilter;
    tex.wrapS = THREE.ClampToEdgeWrapping; tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.needsUpdate = true;
    if (waterShU.uDepthMap.value && waterShU.uDepthMap.value.dispose) waterShU.uDepthMap.value.dispose();
    waterShU.uDepthMap.value = tex;
  }
  {
    const lakeN = waterNormal.clone();
    lakeN.needsUpdate = true;
    lakeN.repeat.set(30000 / 105, 30000 / 105);
    lakeNrm = lakeN;
    waterMat.normalMap = lakeN;
    waterMat.normalScale.set(0.16, 0.16);
    waterMat.envMapIntensity = 0.9;
    waterMat.roughness = 0.12;
    waterMat.metalness = 0.08;
    waterMat.onBeforeCompile = (shader) => {
      shader.uniforms.uTime = waterShU.uTime;
      shader.uniforms.uDepthMap = waterShU.uDepthMap;
      shader.uniforms.uShallow = waterShU.uShallow;
      shader.uniforms.uFoam = waterShU.uFoam;
      shader.uniforms.uWind = waterShU.uWind;
      shader.uniforms.uIce = waterShU.uIce;
      shader.uniforms.uRain = waterShU.uRain;
      shader.vertexShader = 'varying vec3 vWPosW;\n' + shader.vertexShader.replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\n\tvWPosW = (modelMatrix * vec4(position, 1.0)).xyz;'
      );
      shader.fragmentShader = 'uniform float uTime;\nuniform sampler2D uDepthMap;\nuniform vec3 uShallow;\nuniform vec3 uFoam;\nuniform float uWind;\nuniform float uIce;\nuniform float uRain;\nvarying vec3 vWPosW;\n' + shader.fragmentShader.replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        {
          vec2 wuv = (vWPosW.xz + 2000.0) / 4000.0;
          float dep = 1.0;
          if (wuv.x > 0.0 && wuv.x < 1.0 && wuv.y > 0.0 && wuv.y < 1.0) dep = texture2D(uDepthMap, wuv).r;
          float sho = 1.0 - smoothstep(0.04, 0.95, dep);
          diffuseColor.rgb = mix(diffuseColor.rgb, uShallow, sho * 0.88);
          // 岸边泡沫：世界坐标锚定的双层浪带，随 uTime 缓慢推进
          float t = uTime;
          float w1 = sin(vWPosW.x * 0.16 + t * 0.9 + sin(vWPosW.z * 0.11 + t * 0.4) * 2.0) * 0.5 + 0.5;
          float w2 = sin(vWPosW.z * 0.23 - t * 0.7 + sin(vWPosW.x * 0.09) * 1.8) * 0.5 + 0.5;
          float edge = 1.0 - smoothstep(0.02, 0.34 + 0.14 * w1, dep);
          float foam = smoothstep(0.30, 0.80, edge * (0.55 + 0.45 * w2));
          float fring = 1.0 - smoothstep(0.0, 0.055, abs(dep - 0.24 - 0.06 * sin(t * 1.3 + vWPosW.x * 0.08 + vWPosW.z * 0.06)));
          foam = clamp(foam + 0.6 * fring, 0.0, 1.0);
          // 风浪碎高光
          float spark = pow(max(0.0, sin(vWPosW.x * 0.41 + t * 1.7) * sin(vWPosW.z * 0.37 - t * 1.3)), 18.0);
          diffuseColor.rgb += vec3(0.02, 0.032, 0.038) * spark * (0.6 + uWind);
          // v6.3：雨点在水面打出的涟漪亮环
          if (uRain > 0.02) {
            float rr = sin(length(fract(vWPosW.xz * 0.045) - 0.5) * 46.0 - t * 7.0);
            diffuseColor.rgb += vec3(0.10, 0.12, 0.135) * smoothstep(0.84, 0.985, rr) * uRain * 0.5;
          }
          diffuseColor.rgb = mix(diffuseColor.rgb, uFoam, foam * 0.86);
          // v6.3：冬季湖面结冰——冰盖 + 冰裂纹，只在浅水/湖面显现
          if (uIce > 0.02) {
            float cr = abs(sin(vWPosW.x * 0.19 + sin(vWPosW.z * 0.13) * 2.0) * sin(vWPosW.z * 0.17 - vWPosW.x * 0.05 + 0.8));
            float crack = smoothstep(0.06, 0.0, cr);
            vec3 iceCol = mix(vec3(0.78, 0.88, 0.94), vec3(0.90, 0.95, 0.98), 0.5 + 0.5 * sin(vWPosW.x * 0.05 + vWPosW.z * 0.04));
            iceCol *= 1.0 - 0.22 * crack;
            diffuseColor.rgb = mix(diffuseColor.rgb, iceCol, clamp(uIce * (0.86 - 0.5 * sho), 0.0, 0.94));
          }
        }`
      );
    };
    waterMat.customProgramCacheKey = () => 'water-depth-foam-v62';
    waterMat.needsUpdate = true;
  }
  const riverMat = new THREE.MeshStandardMaterial({
    color: 0x23628f,
    roughness: 0.05,
    metalness: 0.24,
    normalMap: waterNormal,
    normalScale: new THREE.Vector2(0.48, 0.48),
    transparent: false,
    opacity: 1,
    envMapIntensity: 1.1,
  });
  // 河面是 SSR 的主要反射面（不透明渲染 + alpha 写反射权重）
  const riverSsr = injectSsrMask(riverMat, 0.95);
  // v6.0：河道水面按当前地图预设生成——样条河湾 + 宽度渐变 + 汊流 + 浅水岸边带（可随地图切换重建）
  const riverGroup = new THREE.Group(); scene.add(riverGroup);
  const riverShallowMat = new THREE.MeshStandardMaterial({ color: 0x4a93bd, transparent: true, opacity: 0.5, roughness: 0.1, metalness: 0.1, depthWrite: false });
  let riverBuiltMap = '';
  function buildRiverRibbon(pts, wPad, yLift, mat) {
    const pos = [], uv = [], index = [];
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i]; const hw = p.hw + wPad;
      const y = (p.y !== undefined ? p.y : RIVER.waterY) + yLift;
      pos.push(p.x - p.nx * hw, y, p.z - p.nz * hw, p.x + p.nx * hw, y, p.z + p.nz * hw);
      uv.push(0, p.z * 0.06, 1, p.z * 0.06);
      if (i > 0) { const a = (i - 1) * 2, b = a + 1, c = i * 2, d = c + 1; index.push(a, c, b, b, c, d); }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geo.setIndex(index); geo.computeVertexNormals();
    const m = new THREE.Mesh(geo, mat); m.receiveShadow = true; m.renderOrder = 2;
    riverGroup.add(m);
  }
  function buildRiverMesh() {
    while (riverGroup.children.length) { const c = riverGroup.children.pop(); try { c.geometry.dispose(); } catch (_) {} }
    const mid = getActiveMapId(); riverBuiltMap = mid;
    const paths = [];
    if (mid === 'valley') {
      const pts = [];
      for (let z = -HALF - 70; z <= HALF + 70; z += 3) {
        let y = RIVER.waterY; const over = Math.abs(z) - HALF; if (over > 0) y -= Math.min(1, over / 60) * 0.34;
        pts.push({ x: riverCenter(z), z, nx: 1, nz: 0, hw: RIVER.bank - 2.5, y });
      }
      paths.push(pts);
    } else {
      const eng = mapEngine(mid);
      for (const ch of eng.channels) {
        const rib = riverRibbonPath(ch);
        const pts = rib.map((p) => ({ x: p.x, z: p.z, nx: p.nx, nz: p.nz, hw: p.hw, y: RIVER.waterY }));
        if (eng.islands && eng.islands.length) {
          // v6.1：群岛地图只在岛屿范围内画河带，入海后的河段不再叠加在海面上（避免海上出现浅色虚线）
          let grp = [];
          const flush = () => { if (grp.length > 3) paths.push(grp); grp = []; };
          for (const p of pts) {
            if (mapLakeDepth(eng, p.x, p.z) > 0.45) { flush(); continue; }
            grp.push(p);
          }
          flush();
        } else paths.push(pts);
      }
    }
    for (const pts of paths) { buildRiverRibbon(pts, 0, 0, riverMat); buildRiverRibbon(pts, 2.6, -0.17, riverShallowMat); }
  }
  buildRiverMesh();
  buildWaterDepthTex();

  // ---------------- 道路 / 人行道 / 标线 / 斑马线 / 箭头 / 高架桥 ----------------
  const asphaltTex = makeAsphaltTexture();
  const asphaltMat = new THREE.MeshStandardMaterial({ map: asphaltTex, roughness: 0.92, metalness: 0.0 });
  const asphaltSsr = injectSsrMask(asphaltMat, 0);
  const roadMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(CELL, 0.3, CELL), asphaltMat, CELL_CAP);
  roadMesh.receiveShadow = true;
  roadMesh.frustumCulled = false;
  scene.add(roadMesh);
  // v5.0：步行 / 骑行道（浅色透水砖 + 两侧绿化带）与路面补丁 / 裂缝贴花
  const pathMat = new THREE.MeshStandardMaterial({ color: 0xcdbf9f, roughness: 0.95, metalness: 0.0 });
  const pathMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), pathMat, CELL_CAP);
  pathMesh.receiveShadow = true; pathMesh.frustumCulled = false; pathMesh.count = 0;
  scene.add(pathMesh);
  const patchMat = new THREE.MeshStandardMaterial({ color: 0x2c2e31, roughness: 0.85, metalness: 0.0, transparent: true, opacity: 0.55, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1 });
  const patchMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 0.02, 1), patchMat, 9000);
  patchMesh.receiveShadow = true; patchMesh.frustumCulled = false; patchMesh.count = 0; patchMesh.renderOrder = 2;
  scene.add(patchMesh);

  const concreteTex = makeConcreteTexture();
  pathMat.map = concreteTex; pathMat.needsUpdate = true;
  const walkMat = new THREE.MeshStandardMaterial({ map: concreteTex, color: 0xd8d4ca, roughness: 0.9, metalness: 0.0 });
  const walkSsr = injectSsrMask(walkMat, 0);
  const walkMesh = new THREE.InstancedMesh(
    new THREE.BoxGeometry(1, 1, 1),
    walkMat,
    WALK_CAP
  );
  walkMesh.receiveShadow = true;
  walkMesh.castShadow = true;
  walkMesh.frustumCulled = false;
  scene.add(walkMesh);

  const paintMat = new THREE.MeshStandardMaterial({ color: 0xe9e4d2, roughness: 0.7, metalness: 0.0 });
  const yellowPaintMat = new THREE.MeshStandardMaterial({ color: 0xe3b632, roughness: 0.7, metalness: 0.0 });
  const markMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 0.04, 1), paintMat, MAX_MARKS);
  markMesh.frustumCulled = false;
  scene.add(markMesh);
  const yellowMarkMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 0.04, 1), yellowPaintMat, MAX_MARKS);
  yellowMarkMesh.frustumCulled = false;
  scene.add(yellowMarkMesh);
  const zebraMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 0.04, 1), paintMat, MAX_ZEBRA);
  zebraMesh.frustumCulled = false;
  scene.add(zebraMesh);

  // 单行道箭头
  const arrowGeo = new THREE.PlaneGeometry(2.3, 3.1).rotateX(-Math.PI / 2);
  const arrowMat = new THREE.MeshStandardMaterial({ map: makeArrowTexture(), transparent: true, alphaTest: 0.25, roughness: 0.7, depthWrite: false, side: THREE.DoubleSide });
  const arrowMesh = new THREE.InstancedMesh(arrowGeo, arrowMat, MAX_ARROWS);
  // v2.4 交通管理：高亮单行道箭头
  function setOneWayHighlight(on) {
    arrowMat.color.setHex(on ? 0x35f0ff : 0xffffff);
    arrowMat.emissive = new THREE.Color(on ? 0x0b6a78 : 0x000000);
    arrowMat.needsUpdate = true;
    arrowMesh.renderOrder = on ? 5 : 0;
  }
  arrowMesh.frustumCulled = false;
  arrowMesh.count = 0;
  scene.add(arrowMesh);

  // 高架桥：桥面 / 护栏 / 桥墩（桥墩从桥面下一直伸进地里/水里）
  const deckMat = new THREE.MeshStandardMaterial({ map: asphaltTex, color: 0xcfd2d6, roughness: 0.9, metalness: 0.0 });
  const deckSsr = injectSsrMask(deckMat, 0);
  const deckMesh = new THREE.InstancedMesh(
    new THREE.BoxGeometry(1, 0.55, 1),
    deckMat,
    CELL_CAP
  );
  deckMesh.castShadow = true; deckMesh.receiveShadow = true; deckMesh.frustumCulled = false; deckMesh.count = 0;
  scene.add(deckMesh);
  const railMesh = new THREE.InstancedMesh(
    new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshStandardMaterial({ map: concreteTex, color: 0xd4d1c8, roughness: 0.88, metalness: 0.0 }),
    MAX_RAILS
  );
  railMesh.castShadow = true; railMesh.receiveShadow = true; railMesh.frustumCulled = false; railMesh.count = 0;
  scene.add(railMesh);
  const pierMesh = new THREE.InstancedMesh(
    new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshStandardMaterial({ map: concreteTex, color: 0xbab7ae, roughness: 0.9, metalness: 0.0 }),
    CELL_CAP * 2
  );
  pierMesh.castShadow = true; pierMesh.receiveShadow = true; pierMesh.frustumCulled = false; pierMesh.count = 0;
  scene.add(pierMesh);

  // ---------------- 环岛（v1.6）：环形沥青路面 + 路缘石 + 中央绿岛 + 灌木 ----------------
  const roundRingMesh = new THREE.InstancedMesh(
    new THREE.RingGeometry(2.32, 4.02, 30).rotateX(-Math.PI / 2),
    new THREE.MeshStandardMaterial({ map: asphaltTex, color: 0xc4c8ce, roughness: 0.9, metalness: 0.0 }),
    ROUND_CAP
  );
  roundRingMesh.receiveShadow = true; roundRingMesh.frustumCulled = false; roundRingMesh.count = 0; scene.add(roundRingMesh);
  const roundCurbMesh = new THREE.InstancedMesh(
    new THREE.CylinderGeometry(2.32, 2.44, 0.5, 28),
    new THREE.MeshStandardMaterial({ map: concreteTex, color: 0xd9d6cc, roughness: 0.9, metalness: 0.0 }),
    ROUND_CAP
  );
  roundCurbMesh.castShadow = true; roundCurbMesh.receiveShadow = true; roundCurbMesh.frustumCulled = false; roundCurbMesh.count = 0; scene.add(roundCurbMesh);
  const roundGrassMesh = new THREE.InstancedMesh(
    new THREE.CylinderGeometry(2.12, 2.12, 0.14, 28),
    new THREE.MeshStandardMaterial({ color: 0x4f7a43, roughness: 0.95, metalness: 0.0 }),
    ROUND_CAP
  );
  roundGrassMesh.receiveShadow = true; roundGrassMesh.frustumCulled = false; roundGrassMesh.count = 0; scene.add(roundGrassMesh);
  const roundBushMesh = new THREE.InstancedMesh(
    new THREE.IcosahedronGeometry(1.0, 1).scale(1, 0.85, 1),
    new THREE.MeshStandardMaterial({ color: 0x3c6b39, roughness: 0.9, metalness: 0.0, flatShading: true }),
    ROUND_CAP
  );
  roundBushMesh.castShadow = true; roundBushMesh.frustumCulled = false; roundBushMesh.count = 0; scene.add(roundBushMesh);
  // v6.5：CS2 风格环岛——花带、中央景观树、进口隔离岛、环形边缘白线
  const roundFlowerMesh = new THREE.InstancedMesh(
    new THREE.TorusGeometry(1.66, 0.17, 6, 26).rotateX(Math.PI / 2),
    new THREE.MeshStandardMaterial({ color: 0xd06b86, roughness: 0.86, metalness: 0.0 }),
    ROUND_CAP
  );
  roundFlowerMesh.receiveShadow = true; roundFlowerMesh.frustumCulled = false; roundFlowerMesh.count = 0; scene.add(roundFlowerMesh);
  const roundTreeMesh = new THREE.InstancedMesh(
    mergeGeometries([
      paintGeo(new THREE.CylinderGeometry(0.12, 0.17, 1.55, 6).translate(0, 0.78, 0), 0x6b4a30),
      paintGeo(new THREE.IcosahedronGeometry(0.86, 1).scale(1, 0.9, 1).translate(0, 2.05, 0), 0x3c7c3f),
      paintGeo(new THREE.IcosahedronGeometry(0.6, 1).scale(1, 0.86, 1).translate(0.32, 2.62, 0.18), 0x4d9046),
    ]),
    new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, metalness: 0.0, flatShading: true }),
    ROUND_CAP
  );
  roundTreeMesh.castShadow = true; roundTreeMesh.frustumCulled = false; roundTreeMesh.count = 0; scene.add(roundTreeMesh);
  const roundSplitMesh = new THREE.InstancedMesh(
    new THREE.BoxGeometry(0.66, 0.24, 1.75),
    new THREE.MeshStandardMaterial({ map: concreteTex, color: 0xd8d4c8, roughness: 0.88, metalness: 0.0 }),
    ROUND_CAP * 4
  );
  roundSplitMesh.castShadow = true; roundSplitMesh.receiveShadow = true; roundSplitMesh.frustumCulled = false; roundSplitMesh.count = 0; scene.add(roundSplitMesh);
  const roundBandMesh = new THREE.InstancedMesh(
    mergeGeometries([
      new THREE.RingGeometry(3.72, 3.94, 34).rotateX(-Math.PI / 2),
      new THREE.RingGeometry(2.38, 2.52, 34).rotateX(-Math.PI / 2),
    ]),
    paintMat,
    ROUND_CAP
  );
  roundBandMesh.frustumCulled = false; roundBandMesh.count = 0; scene.add(roundBandMesh);

  // ---------------- 隧道洞门（v1.6）：混凝土洞门 + 棚洞侧墙/顶板 + 洞内暗部 ----------------
  const tunPortalGeo = mergeGeometries([
    paintGeo(new THREE.BoxGeometry(1.5, 4.0, 0.7).translate(-4.15, 2.0, -0.15), 0xb9b6ad),
    paintGeo(new THREE.BoxGeometry(1.5, 4.0, 0.7).translate(4.15, 2.0, -0.15), 0xb9b6ad),
    paintGeo(new THREE.BoxGeometry(9.8, 1.35, 0.8).translate(0, 4.0, -0.15), 0xc6c2b8),
    paintGeo(new THREE.BoxGeometry(10.9, 0.3, 1.1).translate(0, 4.82, -0.15), 0xa9a69e),
    paintGeo(new THREE.BoxGeometry(0.95, 3.7, 6.4).translate(-3.95, 1.85, -3.3), 0xb3b0a7),
    paintGeo(new THREE.BoxGeometry(0.95, 3.7, 6.4).translate(3.95, 1.85, -3.3), 0xb3b0a7),
    paintGeo(new THREE.BoxGeometry(8.9, 0.72, 6.6).translate(0, 3.96, -3.3), 0x8d8b84),
    paintGeo(new THREE.BoxGeometry(7.1, 0.24, 6.4).translate(0, 3.5, -3.3), 0x4c4f54),
    paintGeo(new THREE.BoxGeometry(7.0, 3.25, 0.25).translate(0, 1.62, -6.3), 0x0b0d10),
  ], false);
  const tunPortalMesh = new THREE.InstancedMesh(
    tunPortalGeo,
    new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.86, metalness: 0.04 }),
    MAX_TUN_PORTAL
  );
  tunPortalMesh.castShadow = true; tunPortalMesh.receiveShadow = true; tunPortalMesh.frustumCulled = false; tunPortalMesh.count = 0;
  scene.add(tunPortalMesh);

  // ---------------- 路灯 ----------------
  const lampPoleGeo = mergeGeometries([
    paintGeo(new THREE.CylinderGeometry(0.075, 0.11, 5.4, 6).translate(0, 2.7, 0), 0x4a4f56),
    paintGeo(new THREE.BoxGeometry(1.9, 0.08, 0.08).translate(0.95, 5.32, 0), 0x4a4f56),
  ], false);
  const lampPole = new THREE.InstancedMesh(
    lampPoleGeo,
    new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.55 }),
    MAX_LAMPS
  );
  lampPole.castShadow = true;
  lampPole.frustumCulled = false;
  lampPole.count = 0;
  scene.add(lampPole);
  const lampHeadMat = new THREE.MeshStandardMaterial({ color: 0x35302a, emissive: 0xffdca0, emissiveIntensity: 0.0, roughness: 0.4 });
  const lampHead = new THREE.InstancedMesh(new THREE.BoxGeometry(0.62, 0.14, 0.3).translate(1.78, 5.24, 0), lampHeadMat, MAX_LAMPS);
  lampHead.frustumCulled = false;
  lampHead.count = 0;
  scene.add(lampHead);
  // 路灯光源池：只给离镜头最近的若干盏灯挂真实点光源，在夜里 / 雨天把路面照出光斑
  const LAMP_LIGHT_N = 14;
  const lampLights = [];
  for (let i = 0; i < LAMP_LIGHT_N; i++) {
    const l = new THREE.PointLight(0xffc78a, 0, 30, 2.0);
    l.position.set(0, -80, 0);
    scene.add(l);
    lampLights.push(l);
  }
  let lampPosArr = []; // 每盏路灯灯头的世界坐标 [x,y,z,...]
  let lampPool = new Int16Array(LAMP_LIGHT_N).fill(-1);
  let lampPoolAcc = 1;

  // ---------------- 红绿灯（三岔及以上地面路口的信号灯） ----------------
  const MAX_SIG = 220;
  const sigPoleGeo = mergeGeometries([
    paintGeo(new THREE.CylinderGeometry(0.075, 0.1, 3.7, 6).translate(0, 1.85, 0), 0x3d4248),
    paintGeo(new THREE.BoxGeometry(1.7, 0.08, 0.08).translate(0.85, 3.6, 0), 0x3d4248),
    paintGeo(new THREE.BoxGeometry(0.4, 1.0, 0.3).translate(1.62, 3.2, 0), 0x1e2125),
  ], false);
  const sigPole = new THREE.InstancedMesh(sigPoleGeo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6, metalness: 0.4 }), MAX_SIG);
  sigPole.castShadow = true; sigPole.frustumCulled = false; sigPole.count = 0; scene.add(sigPole);
  const mkSigLamp = (dy) => new THREE.InstancedMesh(
    new THREE.SphereGeometry(0.115, 8, 6).translate(1.62, 3.2 + dy, 0.17),
    new THREE.MeshBasicMaterial({ color: 0xffffff }),
    MAX_SIG
  );
  const sigR = mkSigLamp(0.3), sigY = mkSigLamp(0.0), sigG = mkSigLamp(-0.3);
  for (const m of [sigR, sigY, sigG]) { m.frustumCulled = false; m.count = 0; scene.add(m); }
  const sigGrid = new Int16Array(N * N).fill(-1); // 格子 → 信号灯编号（-1 无）
  let sigList = []; // { phase, ew:[i], ns:[i], ewG }
  let sigClock = 0;
  let sigAdaptAcc = 2;
  // 自适应配时：按路口东西 / 南北相邻路段的车流量调整两方向绿灯时长占比
  function adaptSignals(s) {
    const tr = s && s.traffic;
    if (!tr || !sigList.length) return;
    for (let k = 0; k < sigList.length; k++) {
      const sg = sigList[k];
      let ewF = 0, nsF = 0;
      for (let j = 0; j < sg.ew.length; j++) ewF += tr[sg.ew[j]] || 0;
      for (let j = 0; j < sg.ns.length; j++) nsF += tr[sg.ns[j]] || 0;
      const share = (ewF + nsF) > 1e-4 ? ewF / (ewF + nsF) : 0.5;
      sg.ewG = 0.24 + 0.36 * Math.max(0.15, Math.min(0.9, share)); // 0.29 ~ 0.56，均值为 0.42
    }
  }
  // 相位：0 EW绿 / 1 EW黄 / 2 NS绿 / 3 NS黄
  function sigPhaseState(sig, t) {
    const p = ((t * 0.115 + sig.phase) % 1 + 1) % 1;
    const eg = sig.ewG || 0.42;
    if (p < eg) return 0;
    if (p < eg + 0.08) return 1;
    if (p < 0.92) return 2;
    return 3;
  }
  function updateSignals() {
    const n = sigList.length;
    if (!n) return;
    for (let k = 0; k < n; k++) {
      const st = sigPhaseState(sigList[k], sigClock);
      const onR = st === 2 ? 1 : 0, onY = (st === 1 || st === 3) ? 1 : 0, onG = st === 0 ? 1 : 0;
      sigR.setColorAt(k, tmpColor.setRGB(onR ? 1.0 : 0.12, onR ? 0.12 : 0.05, onR ? 0.06 : 0.05));
      sigY.setColorAt(k, tmpColor.setRGB(onY ? 1.0 : 0.1, onY ? 0.72 : 0.08, onY ? 0.1 : 0.04));
      sigG.setColorAt(k, tmpColor.setRGB(onG ? 0.12 : 0.04, onG ? 1.0 : 0.09, onG ? 0.32 : 0.05));
    }
    for (const m of [sigR, sigY, sigG]) if (m.instanceColor) m.instanceColor.needsUpdate = true;
  }

  // ---------------- 公交站牌（有公交覆盖的干道旁） ----------------
  const MAX_BUSSTOP = 96;
  const busStopGeo = mergeGeometries([
    paintGeo(new THREE.CylinderGeometry(0.045, 0.055, 2.6, 6).translate(0, 1.3, 0), 0x59606a),
    paintGeo(new THREE.BoxGeometry(0.64, 0.8, 0.09).translate(0, 2.56, 0), 0x1d5fd0),
    paintGeo(new THREE.BoxGeometry(0.46, 0.13, 0.105).translate(0, 2.74, 0), 0xe9eef5),
    paintGeo(new THREE.BoxGeometry(0.32, 0.075, 0.105).translate(0, 2.5, 0), 0xe9eef5),
    paintGeo(new THREE.BoxGeometry(0.46, 0.1, 0.105).translate(0, 2.28, 0), 0xe9eef5),
  ], false);
  const busStopMesh = new THREE.InstancedMesh(busStopGeo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.25 }), MAX_BUSSTOP);
  busStopMesh.castShadow = true; busStopMesh.frustumCulled = false; busStopMesh.count = 0; scene.add(busStopMesh);

  // ---------------- 井盖（v1.8）：按格子哈希稀疏铺在路面上，近景路面更有生活痕迹 ----------------
  const MAX_MANHOLE = 1600;
  const manholeGeo = (() => {
    const parts = [
      paintGeo(new THREE.CylinderGeometry(0.46, 0.46, 0.035, 14).translate(0, 0.017, 0), 0x22252a),
      paintGeo(new THREE.TorusGeometry(0.44, 0.035, 5, 14).rotateX(Math.PI / 2).translate(0, 0.035, 0), 0x3c4148),
      paintGeo(new THREE.BoxGeometry(0.56, 0.04, 0.07).translate(0, 0.036, 0), 0x15171a),
      paintGeo(new THREE.BoxGeometry(0.07, 0.04, 0.56).translate(0, 0.036, 0), 0x15171a),
    ];
    return mergeGeometries(parts, false);
  })();
  const manholeMesh = new THREE.InstancedMesh(manholeGeo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.5, metalness: 0.62, envMapIntensity: 0.9 }), MAX_MANHOLE);
  manholeMesh.frustumCulled = false; manholeMesh.receiveShadow = true; manholeMesh.count = 0; scene.add(manholeMesh);

  // ---------------- 车灯照明池：离镜头最近的几辆车的车头聚光灯 ----------------
  const CAR_LIGHT_N = 6; // 3 辆车 × 左右灯
  const carLights = [];
  for (let i = 0; i < CAR_LIGHT_N; i++) {
    const sp = new THREE.SpotLight(0xfff0cf, 0, 38, 0.42, 0.78, 1.8);
    sp.position.set(0, -80, 0);
    sp.target.position.set(0, -80, 0);
    scene.add(sp);
    scene.add(sp.target);
    carLights.push(sp);
  }

  // ---------------- 规划色块（颜色按类型，亮度按密度） ----------------
  const zoneMeshes = {};
  const zoneBase = {};
  for (const t of [1, 2, 3, 4]) {
    zoneBase[t] = new THREE.Color(ZONE_INFO[t].color);
    const m = new THREE.InstancedMesh(
      new THREE.PlaneGeometry(CELL * 0.94, CELL * 0.94).rotateX(-Math.PI / 2),
      new THREE.MeshLambertMaterial({ color: 0xffffff, transparent: true, opacity: 0.38, depthWrite: false }),
      ZONE_CAP
    );
    m.frustumCulled = false;
    m.renderOrder = 1;
    m.count = 0;
    scene.add(m);
    zoneMeshes[t] = m;
  }

  // ---------------- 建筑 ----------------
  const kit = createBuildingKit();
  const trimNoise = makeNoiseTexture('#ffffff', 0.09, 11);
  trimNoise.repeat.set(2, 2);
  const trimMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    map: trimNoise,
    roughness: 0.8,
    metalness: 0.1,
    side: THREE.DoubleSide,
  });
  const roofTileTex = makeRoofTileTexture();
  const roofMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    map: roofTileTex,
    roughness: 0.86,
    metalness: 0.04,
    side: THREE.DoubleSide,
  });
  const wallMats = [];
  const entries = [];
  const matrixGrid = { 1: [[], [], []], 2: [[], [], []], 3: [[], [], []] };
  for (const type of [1, 2, 3]) {
    for (let level = 1; level <= 3; level++) {
      for (const v of kit.variants[type][level - 1]) {
        // 每个变体含 1 个或多个体块（裙楼 + 塔楼）：每个体块一套 wall/trim（/roof）实例网格
        const parts = [];
        for (const t of v.tiers) {
          const wallMat = new THREE.MeshStandardMaterial({
            map: t.map,
            normalMap: t.normalMap,
            normalScale: new THREE.Vector2(t.type === 1 ? 0.85 : 1.0, t.type === 1 ? 0.85 : 1.0),
            roughnessMap: t.mrMap,
            metalnessMap: t.mrMap,
            roughness: t.roughness,
            metalness: t.metalness,
            envMapIntensity: 1.0,
            emissiveMap: t.emissiveMap,
            emissive: 0xffffff,
            emissiveIntensity: 0,
          });
          // v1.8 夜间窗灯随机亮灭：按「建筑实例位置」取随机相位，整栋楼会成片熄灯 / 亮起，并带轻微分区闪烁
          wallMat.onBeforeCompile = (shader) => {
            shader.uniforms.uLightT = { value: 0 };
            shader.vertexShader = shader.vertexShader
              .replace('#include <common>', '#include <common>\nvarying vec2 vWxInst;')
              .replace('#include <begin_vertex>', '#include <begin_vertex>\n#ifdef USE_INSTANCING\n  vWxInst = instanceMatrix[3].xz;\n#endif');
            shader.fragmentShader = shader.fragmentShader
              .replace('#include <common>', '#include <common>\nvarying vec2 vWxInst;\nuniform float uLightT;\nfloat wxHash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }')
              .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
  if (totalEmissiveRadiance.r + totalEmissiveRadiance.g + totalEmissiveRadiance.b > 0.001) {
    float bph = wxHash(floor(vWxInst * 0.5) + 1.7);
    float bslot = floor(uLightT * 0.05 + bph * 9.0);
    float bch = wxHash(vec2(bph * 91.7, bslot));
    float blit = 0.38 + 0.62 * smoothstep(0.28, 0.5, bch);
    float fslot = floor(uLightT * 0.4 + bph * 13.0);
    float ff = wxHash(vec2(dot(vWxInst, vec2(1.3, 2.1)), fslot));
    float fl = 0.86 + 0.14 * step(0.22, ff);
    totalEmissiveRadiance *= blit * fl;
  }`);
            wallMat.userData.uLightT = shader.uniforms.uLightT;
          };
          wallMat.customProgramCacheKey = () => 'wall-v18-window';
          wallMats.push(wallMat);
          const wall = new THREE.InstancedMesh(t.wallGeo, wallMat, VARIANT_CAP);
          const trim = new THREE.InstancedMesh(t.trimGeo, trimMat, VARIANT_CAP);
          wall.castShadow = true; wall.receiveShadow = true; wall.frustumCulled = false; wall.count = 0;
          trim.castShadow = true; trim.receiveShadow = true; trim.frustumCulled = false; trim.count = 0;
          scene.add(wall, trim);
          let roof = null;
          if (t.roofGeo) {
            roof = new THREE.InstancedMesh(t.roofGeo, roofMat, VARIANT_CAP);
            roof.castShadow = true; roof.receiveShadow = true; roof.frustumCulled = false; roof.count = 0;
            scene.add(roof);
          }
          const entry = { wall, trim, roof, n: 0 };
          entries.push(entry);
          parts.push(entry);
        }
        matrixGrid[type][level - 1].push({ parts, w: v.w, d: v.d, h: v.h || 10, sign: v.sign || null });
      }
    }
  }
  // v2.4：办公区（类型 4）复用商业楼体模型，靠青绿色霓虹与规划色块区分
  matrixGrid[4] = matrixGrid[2];
  // 屋顶霓虹广告牌面板（商业楼，夜间发光；颜色逐栋随机）
  const MAX_NEON = 600;
  const neonMat = new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false, transparent: true, opacity: 0 });
  const neonMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), neonMat, MAX_NEON);
  neonMesh.frustumCulled = false; neonMesh.count = 0; neonMesh.visible = false; scene.add(neonMesh);
  const NEON_COLORS = [0xff3d6e, 0x35d6ff, 0xffc233, 0xa66bff, 0xff7a2f, 0x52ff8a, 0xff5ad2];
  // 建筑脚下水泥地坪
  const padMesh = new THREE.InstancedMesh(
    new THREE.BoxGeometry(1, 0.06, 1),
    new THREE.MeshStandardMaterial({ map: concreteTex, color: 0xc4c0b5, roughness: 0.92 }),
    MAX_PADS
  );
  padMesh.receiveShadow = true;
  padMesh.frustumCulled = false;
  padMesh.count = 0;
  scene.add(padMesh);
  // v5.0：建筑屋顶设施（水塔 / 空调外机 / 天线）——让每个街区不再千篇一律
  const MAX_ROOFPROP = 3200;
  const roofPropMesh = new THREE.InstancedMesh(
    new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshStandardMaterial({ color: 0x9aa0a6, roughness: 0.78, metalness: 0.3 }),
    MAX_ROOFPROP
  );
  roofPropMesh.castShadow = true; roofPropMesh.receiveShadow = true; roofPropMesh.frustumCulled = false; roofPropMesh.count = 0;
  scene.add(roofPropMesh);

  // ---------------- 公共设施（14 种） ----------------
  const utilKit = createUtilityKit();
  const utilMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.72, metalness: 0.22, side: THREE.DoubleSide });
  const utilMeshes = {};
  for (const spec of Object.keys(PLANT_SPECS)) {
    if (!utilKit.geo[spec]) continue;
    const m = new THREE.InstancedMesh(utilKit.geo[spec], utilMat, MAX_PLANTS);
    m.frustumCulled = false;
    m.castShadow = true;
    m.receiveShadow = true;
    m.count = 0;
    scene.add(m);
    utilMeshes[spec] = m;
  }
  // 缺电 / 缺水 / 缺污水 / 缺垃圾 提示图标（始终面向镜头的公告牌）
  const iconKinds = ['power', 'water', 'sewage', 'garbage'];
  const iconMeshes = {};
  for (const k of iconKinds) {
    const m = new THREE.InstancedMesh(
      new THREE.PlaneGeometry(3.6, 3.6),
      new THREE.MeshBasicMaterial({ map: makeIconTexture(k), transparent: true, depthWrite: false, toneMapped: false, side: THREE.DoubleSide, fog: false }),
      MAX_ICONS
    );
    m.frustumCulled = false;
    m.renderOrder = 4;
    m.count = 0;
    scene.add(m);
    iconMeshes[k] = m;
  }
  const bTops = []; // 每栋建筑的顶部高度（给图标定位）

  // ---------------- 树木（多团簇阔叶 / 多层针叶 + 秋色变化） ----------------
  // v2.3 帧率优化：树冠由 6 个 detail=1 球（528 三角/棵）减到 6 个 detail=0 球（约 160 三角/棵），
// 再加上远景低模 LOD（镜头拉远到 1500 外换 ~44 三角的替身），城内 GPU 负载直接降到原来的 1/10 左右
  const treeGeo = (() => {
    const parts = [
      paintGeo(new THREE.CylinderGeometry(0.15, 0.3, 2.8, 5).translate(0, 1.4, 0), 0x5e4632),
      paintGeo(new THREE.CylinderGeometry(0.07, 0.1, 1.3, 4).rotateZ(0.55).translate(0.38, 2.9, 0.1), 0x5e4632),
      paintGeo(new THREE.IcosahedronGeometry(1.6, 0).scale(1.1, 1.0, 1.05).translate(0, 4.0, 0), 0x3f6b39),
      paintGeo(new THREE.IcosahedronGeometry(1.2, 0).scale(1.05, 0.95, 1.05).translate(0.85, 4.55, 0.3), 0x4a7a40),
      paintGeo(new THREE.IcosahedronGeometry(1.15, 0).translate(-0.8, 4.35, -0.35), 0x37602f),
      paintGeo(new THREE.IcosahedronGeometry(1.0, 0).translate(0.15, 5.2, -0.5), 0x4e8043),
      paintGeo(new THREE.IcosahedronGeometry(0.95, 0).translate(-0.25, 3.55, 0.85), 0x447039),
      paintGeo(new THREE.IcosahedronGeometry(0.9, 0).translate(0.3, 4.2, -0.9), 0x3a6533),
    ];
    return mergeGeometries(parts, false);
  })();
  const pineGeo = (() => {
    const parts = [
      paintGeo(new THREE.CylinderGeometry(0.13, 0.24, 2.2, 5).translate(0, 1.1, 0), 0x553d2c),
      paintGeo(new THREE.ConeGeometry(1.6, 2.3, 7, 1).translate(0, 2.9, 0), 0x2a5636),
      paintGeo(new THREE.ConeGeometry(1.3, 2.1, 7, 1).translate(0, 4.15, 0), 0x31623c),
      paintGeo(new THREE.ConeGeometry(1.0, 1.9, 7, 1).translate(0, 5.35, 0), 0x386d43),
      paintGeo(new THREE.ConeGeometry(0.66, 1.7, 7, 1).translate(0, 6.5, 0), 0x3f7849),
    ];
    return mergeGeometries(parts, false);
  })();
  const treeLowGeo = (() => {
    const parts = [
      paintGeo(new THREE.BoxGeometry(0.5, 2.6, 0.5).translate(0, 1.3, 0), 0x5e4632),
      paintGeo(new THREE.IcosahedronGeometry(2.1, 0).scale(1.05, 1.1, 1.05).translate(0, 4.4, 0), 0x3f6b39),
    ];
    return mergeGeometries(parts, false);
  })();
  const pineLowGeo = (() => {
    const parts = [
      paintGeo(new THREE.BoxGeometry(0.4, 2.0, 0.4).translate(0, 1.0, 0), 0x553d2c),
      paintGeo(new THREE.ConeGeometry(1.8, 5.6, 5, 1).translate(0, 4.7, 0), 0x2f5d3a),
    ];
    return mergeGeometries(parts, false);
  })();
  const treeMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92, metalness: 0.0 });
  // v2.8：树随风轻摆——顶点着色器按实例位置给树冠加一点位移动画（uTime 由 updateEnv 每帧更新，风天摆幅更大）
  const treeSwayT = { value: 0 };
  treeMat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = treeSwayT;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uTime;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
#ifdef USE_INSTANCING
  float swPh = uTime * 1.35 + instanceMatrix[3].x * 0.37 + instanceMatrix[3].z * 0.29;
  float swY = max(0.0, position.y - 1.2);
  transformed.x += sin(swPh) * swY * 0.045;
  transformed.z += cos(swPh * 0.83 + 1.1) * swY * 0.032;
#endif`);
  };
  treeMat.customProgramCacheKey = () => 'tree-sway-v28';
  // v6.4：地图专属植被——椰子树（海岸/群岛）、仙人掌/灌木（峡谷）、芦苇丛（近水）
  const palmGeo = (() => {
    const parts = [paintGeo(new THREE.CylinderGeometry(0.16, 0.28, 5.4, 6, 3).rotateZ(0.12).translate(0, 2.7, 0), 0x8a6a48)];
    for (let i = 0; i < 7; i++) {
      const a = (i / 7) * Math.PI * 2;
      const fr = paintGeo(new THREE.ConeGeometry(0.34, 3.0, 4, 1).rotateX(Math.PI * 0.52).scale(1, 1, 0.24).translate(0, 1.35, 0), 0x4a8a45);
      fr.rotateY(a); fr.translate(Math.sin(a) * 0.25, 5.25 - (i % 2) * 0.15, Math.cos(a) * 0.25);
      parts.push(fr);
    }
    return mergeGeometries(parts, false);
  })();
  const cactusGeo = (() => {
    const parts = [
      paintGeo(new THREE.CylinderGeometry(0.26, 0.34, 2.4, 7).translate(0, 1.2, 0), 0x4f7a3f),
      paintGeo(new THREE.CylinderGeometry(0.16, 0.2, 1.1, 6).translate(0.55, 1.55, 0), 0x4a733b),
      paintGeo(new THREE.CylinderGeometry(0.16, 0.2, 0.9, 6).translate(-0.48, 1.1, 0.1), 0x4a733b),
    ];
    return mergeGeometries(parts, false);
  })();
  const reedGeo = (() => {
    const parts = [];
    for (let i = 0; i < 6; i++) {
      const a = i * 1.05;
      const h = 1.2 + (i % 3) * 0.35;
      parts.push(paintGeo(new THREE.ConeGeometry(0.08, h, 4).rotateZ((i - 2.5) * 0.08).translate(Math.sin(a) * 0.35, h / 2, Math.cos(a) * 0.35), i % 2 ? 0x7d9a4a : 0x6a8a3c));
      parts.push(paintGeo(new THREE.CylinderGeometry(0.035, 0.035, 0.32, 4).translate(Math.sin(a) * 0.35, h + 0.1, Math.cos(a) * 0.35), 0x9a7a4a));
    }
    return mergeGeometries(parts, false);
  })();
  const palmMesh = new THREE.InstancedMesh(palmGeo, treeMat, MAXTREES);
  const cactusMesh = new THREE.InstancedMesh(cactusGeo, treeMat, MAXTREES);
  const reedMesh = new THREE.InstancedMesh(reedGeo, treeMat, MAXTREES);
  const treeMesh = new THREE.InstancedMesh(treeGeo, treeMat, MAXTREES);
  const pineMesh = new THREE.InstancedMesh(pineGeo, treeMat, MAXTREES);
  let treeLowOn = false;
  function setTreeLod(low) {
    if (low === treeLowOn) return;
    treeLowOn = low;
    treeMesh.geometry = low ? treeLowGeo : treeGeo;
    pineMesh.geometry = low ? pineLowGeo : pineGeo;
  }
  for (const m of [treeMesh, pineMesh, palmMesh, cactusMesh, reedMesh]) {
    m.castShadow = true; m.receiveShadow = true; m.frustumCulled = false; m.count = 0;
    scene.add(m);
  }
  const TREE_TINTS = [0xffffff, 0xf3f6ec, 0xe6efd8, 0xd6e2c0, 0xeadfc0, 0xc9dcae, 0xf0d2a0, 0xb9cf9c];

  // ---------------- 季节配色（春 / 夏 / 秋 / 冬）：树冠、行道树按季节换色 ----------------
  let curSeasonKey = 'summer';
  let snowAccum = 0;       // v2.7：冬季积雪累积度 0~1（越下越白）
  let litFCur = 0.8;       // v2.7：夜间亮灯系数（随入住率 / 就业率变化，空楼偏暗）
  const treeSeeds = [], pineSeeds = [];
  const WHITE_COL = new THREE.Color(0xffffff);
  const SPRING_PINK = 0.3;
  // 返回乘法系数（顶点色是真实绿色，用 >1 的系数把绿树调成金黄/橙红/雪白）
  function seasonMul(kind, season, h) {
    if (kind === 'pine') {
      if (season === 'winter') return [1.55, 1.8, 1.95];   // 挂雪的深绿
      if (season === 'autumn') return [1.04, 1.0, 0.86];
      if (season === 'spring') return [1.04, 1.14, 1.0];
      return [0.95, 1.02, 0.92];
    }
    if (season === 'spring') return h < SPRING_PINK ? [3.7, 0.8, 3.35] : [1.16, 1.28, 0.95]; // 嫩绿 + 少量粉色花树（绿底×系数 → 粉白花冠）
    if (season === 'autumn') return h < 0.3 ? [2.6, 0.68, 0.32] : h < 0.62 ? [2.7, 1.05, 0.28] : [2.5, 1.55, 0.42]; // 红 / 橙 / 金
    if (season === 'winter') return [3.0, 3.3, 3.5];     // 枝头积雪
    return [0.9, 1.02, 0.86];                            // 盛夏浓绿
  }
  function applySeasonTints() {
    for (let k = 0; k < treeMesh.count; k++) {
      const h = treeSeeds[k] !== undefined ? treeSeeds[k] : 0.5;
      const m = seasonMul('leaf', curSeasonKey, h);
      tmpColor.setHex(TREE_TINTS[Math.floor(h * TREE_TINTS.length) % TREE_TINTS.length]);
      tmpColor.r *= m[0]; tmpColor.g *= m[1]; tmpColor.b *= m[2];
      treeMesh.setColorAt(k, tmpColor);
    }
    if (treeMesh.instanceColor) treeMesh.instanceColor.needsUpdate = true;
    for (let k = 0; k < pineMesh.count; k++) {
      const h = pineSeeds[k] !== undefined ? pineSeeds[k] : 0.5;
      const m = seasonMul('pine', curSeasonKey, h);
      tmpColor.setHex(TREE_TINTS[Math.floor(h * TREE_TINTS.length) % TREE_TINTS.length]).lerp(WHITE_COL, 0.35);
      tmpColor.r *= m[0]; tmpColor.g *= m[1]; tmpColor.b *= m[2];
      pineMesh.setColorAt(k, tmpColor);
    }
    if (pineMesh.instanceColor) pineMesh.instanceColor.needsUpdate = true;
  }
  function applyStreetSeasonTints() {
    for (let k = 0; k < streetTree.count; k++) {
      const b = 0.82 + hashRnd(k, 113) * 0.3;
      const hh = hashRnd(k, 777);
      const m = seasonMul('leaf', curSeasonKey, hh);
      tmpColor.setRGB(b * m[0], b * m[1], b * m[2]);
      streetTree.setColorAt(k, tmpColor);
    }
    if (streetTree.instanceColor) streetTree.instanceColor.needsUpdate = true;
  }

  // ---------------- 车辆（多部件低模：车漆 / 玻璃轮胎保险杠 / 前灯 / 尾灯） ----------------
  const carBodyGeo = (() => {
    const g = (w, h, d, x, y, z) => new THREE.BoxGeometry(w, h, d).translate(x, y, z);
    const parts = [
      g(1.8, 0.5, 4.35, 0, 0.72, 0),          // 车身主体
      g(1.68, 0.15, 1.3, 0, 1.0, 1.42),       // 引擎盖
      g(1.68, 0.17, 0.95, 0, 1.01, -1.65),    // 后备箱
      g(1.5, 0.08, 1.62, 0, 1.5, -0.18),      // 车顶
      // 车柱（勾出座舱轮廓）
      g(0.1, 0.46, 0.14, 0.74, 1.24, 0.86), g(0.1, 0.46, 0.14, -0.74, 1.24, 0.86),
      g(0.1, 0.46, 0.14, 0.74, 1.24, -1.14), g(0.1, 0.46, 0.14, -0.74, 1.24, -1.14),
      g(0.09, 0.46, 0.12, 0.78, 1.24, -0.18), g(0.09, 0.46, 0.12, -0.78, 1.24, -0.18),
      // 后视镜
      g(0.2, 0.1, 0.16, 0.97, 1.14, 0.86), g(0.2, 0.1, 0.16, -0.97, 1.14, 0.86),
      // 轮拱上沿的腰线饰条
      g(0.04, 0.06, 4.0, 0.91, 0.9, 0), g(0.04, 0.06, 4.0, -0.91, 0.9, 0),
    ];
    return mergeGeometries(parts, false);
  })();
  const carDarkGeo = (() => {
    const parts = [paintGeo(new THREE.BoxGeometry(1.56, 0.5, 2.0).translate(0, 1.245, -0.15), 0x16212c)];
    for (const [wx, wz] of [[-0.82, 1.34], [0.82, 1.34], [-0.82, -1.34], [0.82, -1.34]]) {
      const wheel = new THREE.CylinderGeometry(0.36, 0.36, 0.26, 14);
      wheel.rotateZ(Math.PI / 2); wheel.translate(wx, 0.37, wz);
      parts.push(paintGeo(wheel, 0x111316));
      const hub = new THREE.CylinderGeometry(0.2, 0.2, 0.27, 10);
      hub.rotateZ(Math.PI / 2); hub.translate(wx, 0.37, wz);
      parts.push(paintGeo(hub, 0x9aa1a8));
    }
    parts.push(paintGeo(new THREE.BoxGeometry(1.86, 0.24, 0.22).translate(0, 0.58, 2.2), 0x1a1d21));
    parts.push(paintGeo(new THREE.BoxGeometry(1.86, 0.24, 0.22).translate(0, 0.58, -2.2), 0x1a1d21));
    parts.push(paintGeo(new THREE.BoxGeometry(0.95, 0.2, 0.08).translate(0, 0.82, 2.17), 0x121518));
    parts.push(paintGeo(new THREE.BoxGeometry(1.2, 0.14, 0.06).translate(0, 0.78, -2.19), 0x14171a));
    return mergeGeometries(parts, false);
  })();
  const carHeadGeo = mergeGeometries([
    new THREE.BoxGeometry(0.36, 0.13, 0.1).translate(0.58, 0.9, 2.16),
    new THREE.BoxGeometry(0.36, 0.13, 0.1).translate(-0.58, 0.9, 2.16),
  ], false);
  const carTailGeo = mergeGeometries([
    new THREE.BoxGeometry(0.34, 0.12, 0.1).translate(0.6, 0.92, -2.17),
    new THREE.BoxGeometry(0.34, 0.12, 0.1).translate(-0.6, 0.92, -2.17),
  ], false);
  const carMesh = new THREE.InstancedMesh(
    carBodyGeo,
    new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.26, metalness: 0.55, envMapIntensity: 1.2 }),
    MAXCARS
  );
  const carDarkMesh = new THREE.InstancedMesh(
    carDarkGeo,
    new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.3, metalness: 0.45, envMapIntensity: 1.3 }),
    MAXCARS
  );
  const carHeadMat = new THREE.MeshStandardMaterial({ color: 0xdedcd4, emissive: 0xfff0c8, emissiveIntensity: 0, roughness: 0.2, metalness: 0.2 });
  const carTailMat = new THREE.MeshStandardMaterial({ color: 0x8a1d16, emissive: 0xff2a14, emissiveIntensity: 0, roughness: 0.25, metalness: 0.2 });
  const carHeadMesh = new THREE.InstancedMesh(carHeadGeo, carHeadMat, MAXCARS);
  const carTailMesh = new THREE.InstancedMesh(carTailGeo, carTailMat, MAXCARS);
  for (const m of [carMesh, carDarkMesh, carHeadMesh, carTailMesh]) {
    m.frustumCulled = false;
    if (m !== carHeadMesh && m !== carTailMesh) m.castShadow = true;
    m.count = 0;
    scene.add(m);
  }
  const CAR_COLORS = [0xf2f2f2, 0xc7ccd2, 0x2c3037, 0xb63838, 0x2f66c4, 0xdfb32e, 0x3a8054, 0x7a563e, 0x8c3a8a, 0x4a8794, 0x1f2429, 0xd9d2c0, 0xa8adb5, 0x5a1f1f, 0x26476b];
  let cars = [];
  let lampFCur = 0;
  let rushCur = 1;
  let wetCur = 0;
  let roadCellsOrder = [], roadBase = [];
  let deckCellsOrder = [], deckBase = [];
  let trafficSig = '';

  // ---------------- 行人（写实小人：胶囊体型 + 分节四肢 + 发型 + 包 / 雨伞） ----------------
  const MAXPEDS = 700;
  const PED_OFF = 3.2;      // 走在人行道正中（距道路中线 3.2m）
  const PED_BLEND = 3.2;    // 转弯时横向过渡距离（m），避免在路口瞬移
  const pedMats = [];
  const pedMat = (side) => {
    const m = new THREE.MeshLambertMaterial({ vertexColors: true, side: side || THREE.FrontSide });
    pedMats.push(m);
    return m;
  };
  const B = (w, h, d) => new THREE.BoxGeometry(w, h, d);
  // 躯干（肩宽腰窄、前后略扁的胶囊，衬衫色）
  const pedTorsoGeo = paintGeo(new THREE.CapsuleGeometry(0.155, 0.34, 6, 12).scale(1.3, 1.0, 0.76).translate(0, 1.15, 0), 0xffffff);
  // 头 + 脖子（肤色）
  const pedHeadGeo = mergeGeometries([
    paintGeo(new THREE.SphereGeometry(0.105, 12, 10).scale(0.9, 1.12, 1.0).translate(0, 1.585, 0), 0xffffff),
    paintGeo(new THREE.CylinderGeometry(0.048, 0.056, 0.12, 8).translate(0, 1.475, 0), 0xffffff),
  ], false);
  // 短发（球冠，发色随实例）
  const pedHairSGeo = paintGeo(
    new THREE.SphereGeometry(0.114, 12, 7, 0, Math.PI * 2, 0, Math.PI * 0.52).rotateX(-0.3).translate(0, 1.6, -0.006), 0xffffff);
  // 长发（短发 + 后披 + 两侧）
  const pedHairLGeo = mergeGeometries([
    paintGeo(new THREE.SphereGeometry(0.116, 12, 7, 0, Math.PI * 2, 0, Math.PI * 0.56).rotateX(-0.22).translate(0, 1.6, -0.006), 0xffffff),
    paintGeo(B(0.21, 0.26, 0.08).translate(0, 1.46, -0.078), 0xffffff),
    paintGeo(B(0.045, 0.2, 0.1).translate(0.1, 1.52, -0.01), 0xffffff),
    paintGeo(B(0.045, 0.2, 0.1).translate(-0.1, 1.52, -0.01), 0xffffff),
  ], false);
  // 上臂（袖子色）
  const pedArmUGeo = paintGeo(new THREE.CapsuleGeometry(0.047, 0.17, 4, 8).translate(0, -0.125, 0), 0xffffff);
  // 前臂 + 手（肤色）
  const pedArmFGeo = mergeGeometries([
    paintGeo(new THREE.CapsuleGeometry(0.04, 0.15, 4, 8).translate(0, -0.115, 0), 0xffffff),
    paintGeo(new THREE.SphereGeometry(0.047, 8, 6).translate(0, -0.232, 0), 0xffffff),
  ], false);
  // 腿（裤子色）+ 鞋（顶点色被裤子色相乘后近似深色皮鞋）
  const pedLegGeo = mergeGeometries([
    paintGeo(new THREE.CapsuleGeometry(0.07, 0.58, 5, 10).translate(0, -0.37, 0), 0xffffff),
    paintGeo(B(0.115, 0.085, 0.265).translate(0, -0.79, 0.055), 0x3a322c),
    paintGeo(B(0.122, 0.026, 0.275).translate(0, -0.845, 0.055), 0x1f1b18),
  ], false);
  // 手提包（包身实例色 + 提手深色）
  const pedBagGeo = mergeGeometries([
    paintGeo(B(0.24, 0.27, 0.09).translate(0, -0.44, 0), 0xffffff),
    paintGeo(new THREE.TorusGeometry(0.065, 0.012, 6, 10).translate(0, -0.3, 0), 0x2a221c),
  ], false);
  // 双肩包（包体实例色 + 深色肩带）
  const pedPackGeo = mergeGeometries([
    paintGeo(B(0.3, 0.38, 0.15).translate(0, 1.17, -0.2), 0xffffff),
    paintGeo(B(0.05, 0.3, 0.03).translate(0.11, 1.3, 0.122), 0x2a2a30),
    paintGeo(B(0.05, 0.3, 0.03).translate(-0.11, 1.3, 0.122), 0x2a2a30),
  ], false);
  // 雨伞（伞面实例色 + 深色伞杆和手柄）
  const pedUmbGeo = mergeGeometries([
    paintGeo(new THREE.SphereGeometry(0.66, 14, 6, 0, Math.PI * 2, 0, Math.PI * 0.42).scale(1, 0.62, 1).translate(0, 0.68, 0), 0xffffff),
    paintGeo(new THREE.CylinderGeometry(0.014, 0.014, 0.74, 6).translate(0, 0.37, 0), 0x2c2c30),
    paintGeo(B(0.032, 0.1, 0.032).translate(0, 0.0, 0), 0x4a3020),
  ], false);
  const pedTorso = new THREE.InstancedMesh(pedTorsoGeo, pedMat(), MAXPEDS);
  const pedHead = new THREE.InstancedMesh(pedHeadGeo, pedMat(), MAXPEDS);
  const pedHairS = new THREE.InstancedMesh(pedHairSGeo, pedMat(), MAXPEDS);
  const pedHairL = new THREE.InstancedMesh(pedHairLGeo, pedMat(), MAXPEDS);
  const pedArmUL = new THREE.InstancedMesh(pedArmUGeo, pedMat(), MAXPEDS);
  const pedArmUR = new THREE.InstancedMesh(pedArmUGeo, pedMat(), MAXPEDS);
  const pedArmFL = new THREE.InstancedMesh(pedArmFGeo, pedMat(), MAXPEDS);
  const pedArmFR = new THREE.InstancedMesh(pedArmFGeo, pedMat(), MAXPEDS);
  const pedLegL = new THREE.InstancedMesh(pedLegGeo, pedMat(), MAXPEDS);
  const pedLegR = new THREE.InstancedMesh(pedLegGeo, pedMat(), MAXPEDS);
  const pedBag = new THREE.InstancedMesh(pedBagGeo, pedMat(), MAXPEDS);
  const pedPack = new THREE.InstancedMesh(pedPackGeo, pedMat(), MAXPEDS);
  // v6.3：裙装（A 字下摆，约 1/3 行人）+ 帽子（棒球帽/鸭舌帽，约 1/5 行人）
  const pedSkirtGeo = paintGeo(new THREE.CylinderGeometry(0.14, 0.25, 0.42, 12, 1, true).translate(0, 0.74, 0), 0xffffff);
  const pedHatGeo = mergeGeometries([
    paintGeo(new THREE.SphereGeometry(0.115, 12, 6, 0, Math.PI * 2, 0, Math.PI * 0.5).scale(1.02, 0.82, 1.08).translate(0, 1.615, 0), 0xffffff),
    paintGeo(B(0.19, 0.022, 0.13).translate(0, 1.63, 0.115), 0xffffff),
  ], false);
  const pedSkirt = new THREE.InstancedMesh(pedSkirtGeo, pedMat(THREE.DoubleSide), MAXPEDS);
  const pedHat = new THREE.InstancedMesh(pedHatGeo, pedMat(), MAXPEDS);
  const pedUmb = new THREE.InstancedMesh(pedUmbGeo, pedMat(THREE.DoubleSide), MAXPEDS);
  const pedMeshes = [pedTorso, pedHead, pedHairS, pedHairL, pedArmUL, pedArmUR, pedArmFL, pedArmFR, pedLegL, pedLegR, pedBag, pedPack, pedUmb, pedSkirt, pedHat];
  for (const m of pedMeshes) {
    m.frustumCulled = false;
    m.castShadow = true;
    m.count = 0;
    scene.add(m);
  }
  const PED_SKIN = [0xf3cdaa, 0xe8b890, 0xd39a6c, 0xb07a52, 0x8a5a3c, 0xf7dcc2, 0xe3b08a];
  const PED_SHIRT = [0xf4f4f2, 0xd8443a, 0x2f6fd0, 0x1f2a44, 0x3f8f5c, 0x6c8a3d, 0xf0c040, 0xe98aa8, 0x8d949e, 0x22262b, 0xe07a2e, 0x2a9da8, 0x6f4fa8, 0x9b3b3b, 0x4a6fa5, 0xdfd8c8, 0xb8c6d8, 0x39424e];
  const PED_PANTS = [0x2b3445, 0x1c1f24, 0x4a5058, 0x7a6a4f, 0x3b3f2f, 0x545c6b, 0x24303f, 0x6b5a48, 0x8c8f96];
  const PED_HAIR = [0x1b1614, 0x2a1d15, 0x3b2a1c, 0x14110f, 0x6b4a2a, 0x8f6a44, 0x9a9a96, 0x4a3524];
  const PED_BAG = [0x2a2d33, 0x5a3b28, 0x8a2f2f, 0x2f4a6b, 0x3d3a36, 0xb08a4a, 0x6b6f78];
  const PED_UMB = [0x1f232b, 0x263a5a, 0x7a2430, 0x2d5a45, 0xd8b23a, 0x3a3f48, 0x8a3d6a, 0x2a7a8a, 0xd8d8d4];
  const pedParent = new THREE.Object3D();
  const pedChild = new THREE.Object3D();
  const pedZero = new THREE.Matrix4().makeScale(0, 0, 0);
  const mTmp = new THREE.Matrix4(), mTmp2 = new THREE.Matrix4();
  const mTorsoM = new THREE.Matrix4(), mArmLM = new THREE.Matrix4(), mArmRM = new THREE.Matrix4();
  const mForeLM = new THREE.Matrix4(), mForeRM = new THREE.Matrix4();
  const mHeadM = new THREE.Matrix4(), mHeadYawM = new THREE.Matrix4();
  let peds = [];
  let rainFCur = 0;
  let lastRainF = 0, lastSnowF = 0, lastWPow = 1, windKLast = 1; // v4.0：天气自检缓存
  // v5.0：天气种类 / 雾 / 大风 / 黄金时刻
  let weatherKindCur = 'clear', fogCur = 0, windyCur = 0;
  const GOLD_SUN = new THREE.Color(0xffb45e);
  const _projV = new THREE.Vector3();
  function rightOf(dx, dz) { return [-dz, dx]; }

  // ---------------- 悬停高亮 ----------------
  const hover = new THREE.Mesh(
    new THREE.PlaneGeometry(CELL, CELL).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.45, depthWrite: false })
  );
  hover.position.y = 0.44;
  hover.renderOrder = 2;
  hover.visible = false;
  scene.add(hover);

  // ---------------- v4.0 天气粒子：世界坐标锚定（不再跟着镜头平移） ----------------
  // 每个雨滴 / 雪花 / 落叶都记录真实世界坐标 (x, y, z)，只在「镜头周围的采样体积」边界外时才回卷到另一侧，
  // 因此转动 / 平移镜头时粒子留在原地，雨丝从远处飘来、落到地面，而不是黏在镜头上一起滑走。
  const wrapBox = (v, c, len) => { let d = (v - c) % len; if (d < -len / 2) d += len; else if (d > len / 2) d -= len; return c + d; };
  // 雨：斜向短线，密度与线长随雨势变化
  const RAIN_N = 3600;
  const RAIN_W = 300, RAIN_H = 96, RAIN_D = 300;
  const rainDrops = new Float32Array(RAIN_N * 4); // x,y,z 世界坐标 + speed
  const rainPos = new Float32Array(RAIN_N * 6);
  for (let i = 0; i < RAIN_N; i++) {
    rainDrops[i * 4] = (Math.random() - 0.5) * RAIN_W;
    rainDrops[i * 4 + 1] = Math.random() * RAIN_H;
    rainDrops[i * 4 + 2] = (Math.random() - 0.5) * RAIN_D;
    rainDrops[i * 4 + 3] = 23 + ((i * 17) % 13);
  }
  const rainGeo = new THREE.BufferGeometry();
  rainGeo.setAttribute('position', new THREE.BufferAttribute(rainPos, 3));
  const rainMat = new THREE.LineBasicMaterial({ color: 0xb8c9dc, transparent: true, opacity: 0, depthWrite: false });
  const rainLines = new THREE.LineSegments(rainGeo, rainMat);
  rainLines.frustumCulled = false;
  rainLines.visible = false;
  rainLines.renderOrder = 6;
  scene.add(rainLines);
  // 闪电：暴雨 / 雷暴时随机劈下，照亮云层与地面
  const lightningLight = new THREE.DirectionalLight(0xd8e8ff, 0);
  lightningLight.position.set(0, 300, 0);
  scene.add(lightningLight);
  scene.add(lightningLight.target);
  let ltNext = 3.5, ltFlash = 0, ltCount = 0, ltTick = 0;

  // 雪：两层雪花（细雪 + 近处大朵），世界坐标锚定 + 风力漂移
  // v4.0：圆形柔边雪花贴图（之前无贴图的 Points 会显示成白色小方块）
  function makeSnowSprite() {
    const cv = document.createElement('canvas'); cv.width = cv.height = 32;
    const g = cv.getContext('2d');
    const gr = g.createRadialGradient(16, 16, 0, 16, 16, 16);
    gr.addColorStop(0, 'rgba(255,255,255,1)');
    gr.addColorStop(0.5, 'rgba(255,255,255,0.92)');
    gr.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = gr; g.beginPath(); g.arc(16, 16, 16, 0, Math.PI * 2); g.fill();
    const t = new THREE.CanvasTexture(cv);
    return t;
  }
  const snowSprite = makeSnowSprite();
  // 雨的覆盖范围与世界坐标锚定（v4.0：扩大体积减少「雨盒」硬边）
  const SNOW_N = 2200, SNOW_W = 220, SNOW_H = 78, SNOW_D = 220;
  const snowDrops = new Float32Array(SNOW_N * 4); // x,y,z + speed
  for (let i = 0; i < SNOW_N; i++) {
    snowDrops[i * 4] = (Math.random() - 0.5) * SNOW_W;
    snowDrops[i * 4 + 1] = Math.random() * SNOW_H;
    snowDrops[i * 4 + 2] = (Math.random() - 0.5) * SNOW_D;
    snowDrops[i * 4 + 3] = 3.2 + ((i * 11) % 9) * 0.42;
  }
  const snowGeo = new THREE.BufferGeometry();
  const snowPos = new Float32Array(SNOW_N * 3);
  snowGeo.setAttribute('position', new THREE.BufferAttribute(snowPos, 3));
  const snowPtcMat = new THREE.PointsMaterial({ color: 0xf7fbff, size: 1.35, map: snowSprite, transparent: true, opacity: 0, depthWrite: false, sizeAttenuation: true });
  const snowPoints = new THREE.Points(snowGeo, snowPtcMat);
  snowPoints.frustumCulled = false;
  snowPoints.visible = false;
  snowPoints.renderOrder = 6;
  scene.add(snowPoints);
  // 近处大雪花（离镜头更近、更大更慢，制造层次）
  const SNOW_BIG_N = 420;
  const snowBig = new Float32Array(SNOW_BIG_N * 4);
  for (let i = 0; i < SNOW_BIG_N; i++) {
    snowBig[i * 4] = (Math.random() - 0.5) * 120;
    snowBig[i * 4 + 1] = Math.random() * 46;
    snowBig[i * 4 + 2] = (Math.random() - 0.5) * 120;
    snowBig[i * 4 + 3] = 2.2 + ((i * 7) % 5) * 0.36;
  }
  const snowBigGeo = new THREE.BufferGeometry();
  const snowBigPos = new Float32Array(SNOW_BIG_N * 3);
  snowBigGeo.setAttribute('position', new THREE.BufferAttribute(snowBigPos, 3));
  const snowBigMat = new THREE.PointsMaterial({ color: 0xffffff, size: 2.7, map: snowSprite, transparent: true, opacity: 0, depthWrite: false, sizeAttenuation: true });
  const snowBigPoints = new THREE.Points(snowBigGeo, snowBigMat);
  snowBigPoints.frustumCulled = false;
  snowBigPoints.visible = false;
  snowBigPoints.renderOrder = 6;
  scene.add(snowBigPoints);

  // ---------------- v6.0：星空 / 月亮圆盘 / 服务覆盖圈 / 施工脚手架与塔吊 ----------------
  const starsGeo = new THREE.BufferGeometry();
  {
    const SN = 720, sp = new Float32Array(SN * 3);
    for (let i = 0; i < SN; i++) {
      const th = Math.random() * Math.PI * 2, ph = Math.random() * 0.6 * Math.PI;
      const r = 900;
      sp[i * 3] = Math.cos(th) * Math.cos(ph) * r;
      sp[i * 3 + 1] = Math.sin(ph) * r * 0.9 + 50;
      sp[i * 3 + 2] = Math.sin(th) * Math.cos(ph) * r;
    }
    starsGeo.setAttribute('position', new THREE.BufferAttribute(sp, 3));
  }
  const starsMat = new THREE.PointsMaterial({ color: 0xdfe9ff, size: 2.6, sizeAttenuation: true, transparent: true, opacity: 0, depthWrite: false, fog: false });
  const starsPts = new THREE.Points(starsGeo, starsMat);
  starsPts.frustumCulled = false; starsPts.visible = false; starsPts.renderOrder = -5;
  scene.add(starsPts);
  const moonDisc = new THREE.Mesh(new THREE.SphereGeometry(17, 18, 14), new THREE.MeshBasicMaterial({ color: 0xf6f1dc, transparent: true, opacity: 0, fog: false, depthWrite: false }));
  moonDisc.visible = false; scene.add(moonDisc);
  // 服务覆盖圈（教育 / 医疗 / 消防 / 治安 / 公园 / 公交）：半透明圆盘 + 亮边环
  const coverGroup = new THREE.Group(); coverGroup.visible = false; scene.add(coverGroup);
  const coverRingGeo = new THREE.RingGeometry(0.955, 1.0, 72).rotateX(-Math.PI / 2);
  const coverFillGeo = new THREE.CircleGeometry(1, 72).rotateX(-Math.PI / 2);
  const COVER_COLORS = { edu: 0xffc83a, health: 0xff5d6c, fire: 0xff7a2f, police: 0x3f7bff, park: 0x37d06b, bus: 0x2fd6c8 };
  let coverSig = '';
  let coverCount = 0;
  let lodHiddenCount = 0;
  // 施工脚手架（橙）与塔吊（黄）：新建 ≤3 天的楼自动出现，随楼层生长消失
  const scafMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshLambertMaterial({ color: 0xf0a02a, emissive: 0x3a2200 }), 176);
  scafMesh.count = 0; scafMesh.frustumCulled = false; scene.add(scafMesh);
  const craneMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshLambertMaterial({ color: 0xffc531, emissive: 0x3a2a00 }), 72);
  craneMesh.count = 0; craneMesh.frustumCulled = false; scene.add(craneMesh);
  let scafSites = 0;
  const _cd = new THREE.Object3D();
  function updateConstruction(s) {
    let si = 0, ci = 0;
    scafSites = 0;
    const bs = s && s.buildings;
    if (bs && bs.length) {
      const day = s.day || 0;
      for (let k = 0; k < bs.length && si < 150; k++) {
        const b = bs[k];
        const age = day - (b.born || 0);
        if (age > 3 || age < 0) continue;
        if (!b.powered && !b.watered) continue;
        const wx = (b.x + 0.5) * CELL - WORLD / 2, wz = (b.z + 0.5) * CELL - WORLD / 2;
        const h = 5 + (b.level || 1) * 4.5 + ((b.dens || 0) * 2.2) + ((b.type === 3 || b.type === 4) ? 1.5 : 0);
        const w = 2.6;
        _cd.rotation.set(0, 0, 0);
        const posts = [[-w, -w], [w, -w], [-w, w], [w, w]];
        for (const [ox, oz] of posts) { _cd.position.set(wx + ox, h * 0.5, wz + oz); _cd.scale.set(0.26, h, 0.26); _cd.updateMatrix(); scafMesh.setMatrixAt(si++, _cd.matrix); }
        for (const yy of [h, h * 0.52]) {
          if (si + 4 > 152) break;
          _cd.scale.set(w * 2 + 0.3, 0.22, 0.22); _cd.position.set(wx, yy, wz - w); _cd.updateMatrix(); scafMesh.setMatrixAt(si++, _cd.matrix);
          _cd.position.set(wx, yy, wz + w); _cd.updateMatrix(); scafMesh.setMatrixAt(si++, _cd.matrix);
          _cd.scale.set(0.22, 0.22, w * 2 + 0.3);
          _cd.position.set(wx - w, yy, wz); _cd.updateMatrix(); scafMesh.setMatrixAt(si++, _cd.matrix);
          _cd.position.set(wx + w, yy, wz); _cd.updateMatrix(); scafMesh.setMatrixAt(si++, _cd.matrix);
        }
        if ((k % 2) === 0 && ci + 3 <= 72) {
          const ch = h + 7, cx = wx + w + 2.4, cz = wz + 2.0;
          _cd.scale.set(0.5, ch, 0.5); _cd.position.set(cx, ch * 0.5, cz); _cd.updateMatrix(); craneMesh.setMatrixAt(ci++, _cd.matrix);
          _cd.scale.set(8.6, 0.34, 0.34); _cd.position.set(cx + 2.6, ch + 0.3, cz); _cd.updateMatrix(); craneMesh.setMatrixAt(ci++, _cd.matrix);
          _cd.scale.set(3.2, 0.42, 0.52); _cd.position.set(cx - 2.4, ch + 0.3, cz); _cd.updateMatrix(); craneMesh.setMatrixAt(ci++, _cd.matrix);
        }
        scafSites++;
      }
    }
    scafMesh.count = si; craneMesh.count = ci;
    scafMesh.instanceMatrix.needsUpdate = true; craneMesh.instanceMatrix.needsUpdate = true;
    scafMesh.visible = si > 0; craneMesh.visible = ci > 0;
    return scafSites;
  }
  // 拆除扬尘（v6.0）：在世界坐标处喷一团灰尘
  function puffDustAt(wx, wz, h) {
    if (typeof spawnDust === 'function') spawnDust(wx, wz, h || 4, 14);
  }
  // 覆盖圈开关：kinds 为 null/'' 关闭；'all' 全开；或数组 ['edu','health',...]
  function setCoverage(s, kinds) {
    const all = ['edu', 'health', 'fire', 'police', 'park', 'bus'];
    const ks = !kinds ? [] : (kinds === 'all' ? all : (Array.isArray(kinds) ? kinds.filter((k) => all.includes(k)) : all));
    if (!ks.length || !s) {
      coverGroup.visible = false; coverSig = ''; coverCount = 0;
      while (coverGroup.children.length) { const c = coverGroup.children.pop(); if (c.material) c.material.dispose(); }
      return 0;
    }
    const sig = ks.join(',') + '|' + (s.plants || []).map((p) => p.spec + ',' + p.x + ',' + p.z).join(';');
    if (sig !== coverSig) {
      coverSig = sig;
      while (coverGroup.children.length) { const c = coverGroup.children.pop(); if (c.material) c.material.dispose(); }
      let n = 0;
      for (const p of (s.plants || [])) {
        const def = PLANT_SPECS[p.spec]; if (!def || !ks.includes(def.kind)) continue;
        const r = Math.max(6, def.radius || 16);
        const col = COVER_COLORS[def.kind] || 0xffffff;
        const wx = (p.x + 0.5) * CELL - WORLD / 2, wz = (p.z + 0.5) * CELL - WORLD / 2;
        const y = 2.2 + n * 0.02;
        const fill = new THREE.Mesh(coverFillGeo, new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.1, depthWrite: false, side: THREE.DoubleSide }));
        fill.position.set(wx, y, wz); fill.scale.set(r, 1, r); fill.renderOrder = 2;
        const ring = new THREE.Mesh(coverRingGeo, new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.62, depthWrite: false, side: THREE.DoubleSide }));
        ring.position.set(wx, y + 0.02, wz); ring.scale.set(r, 1, r); ring.renderOrder = 3;
        coverGroup.add(fill, ring);
        n++;
      }
      coverCount = n;
      coverGroup.visible = n > 0;
      return n;
    }
    coverGroup.visible = coverCount > 0;
    return coverCount;
  }

  // ---------------- 秋：落叶粒子（世界坐标锚定，随风飘落） ----------------
  const LEAF_N = 260, LEAF_W = 150, LEAF_H = 28, LEAF_D = 150;
  const leafPos = new Float32Array(LEAF_N * 3);
  for (let i = 0; i < LEAF_N; i++) {
    leafPos[i * 3] = (Math.random() - 0.5) * LEAF_W;
    leafPos[i * 3 + 1] = Math.random() * LEAF_H;
    leafPos[i * 3 + 2] = (Math.random() - 0.5) * LEAF_D;
  }
  const leafGeo = new THREE.BufferGeometry();
  leafGeo.setAttribute('position', new THREE.BufferAttribute(leafPos, 3));
  const leafMat = new THREE.PointsMaterial({ color: 0xc9742a, size: 0.62, transparent: true, opacity: 0, depthWrite: false, sizeAttenuation: true });
  const leafPoints = new THREE.Points(leafGeo, leafMat);
  leafPoints.frustumCulled = false;
  leafPoints.visible = false;
  leafPoints.renderOrder = 6;
  scene.add(leafPoints);

  // ---------------- 雨天水洼 / 彩虹 ----------------
  const puddleMat = new THREE.MeshStandardMaterial({ color: 0x18222c, roughness: 0.04, metalness: 0.35, transparent: true, opacity: 0, envMapIntensity: 1.05, depthWrite: false });
  injectSsrMask(puddleMat, 0.96);
  const puddleMesh = new THREE.InstancedMesh(new THREE.CircleGeometry(1, 18).rotateX(-Math.PI / 2), puddleMat, MAX_PUD);
  puddleMesh.frustumCulled = false; puddleMesh.count = 0; puddleMesh.renderOrder = 3;
  scene.add(puddleMesh);

  // v2.7：雨滴落到地面的涟漪——一圈圈扩散变淡的细环（InstancedMesh，只在下雨时出现）
  const RIP_N = 56;
  const ripMat = new THREE.MeshBasicMaterial({ color: 0xcfe6ff, transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide, fog: false });
  const ripMesh = new THREE.InstancedMesh(new THREE.RingGeometry(0.74, 1.0, 22).rotateX(-Math.PI / 2), ripMat, RIP_N);
  ripMesh.frustumCulled = false; ripMesh.count = 0; ripMesh.renderOrder = 4; ripMesh.visible = false;
  scene.add(ripMesh);
  const ripDummy = new THREE.Object3D();
  const ripData = [];        // {x, z, phase, dur, r0, r1}
  for (let i = 0; i < RIP_N; i++) ripData.push({ x: 0, z: 0, phase: 1, dur: 0.8 + Math.random() * 0.7, r0: 0.35 + Math.random() * 0.5, r1: 2.2 + Math.random() * 2.4 });
  let ripAcc = 0;

  const rainbow = (() => {
    // 半圆彩虹：7 条同心弧带
    const cols = [0xff3b30, 0xff9500, 0xffe600, 0x4cd964, 0x34aadc, 0x5856d6, 0xaf52de];
    const R0 = 125, W = 3.0;
    const pos = [], col = [];
    for (let b = 0; b < 7; b++) {
      const r0 = R0 + b * W, r1 = r0 + W * 0.96;
      const c = new THREE.Color(cols[b]);
      for (let i = 0; i < 64; i++) {
        const a0 = (i / 64) * Math.PI, a1 = ((i + 1) / 64) * Math.PI;
        const p = (r, a) => [Math.cos(a) * r, Math.sin(a) * r, 0];
        const q = [p(r0, a0), p(r1, a0), p(r1, a1), p(r0, a1)];
        for (const k of [0, 1, 2, 0, 2, 3]) { pos.push(q[k][0], q[k][1], 0); col.push(c.r, c.g, c.b); }
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide, fog: false, toneMapped: false, blending: THREE.AdditiveBlending }));
    m.frustumCulled = false; m.visible = false; m.renderOrder = 1;
    scene.add(m);
    return m;
  })();
  let rainbowF = 0;

  // ---------------- v5.0：烟囱 / 冷却塔烟雾（受风向吹偏，污染越重越浓） ----------------
  const SMOKE_N = 360;
  const smokeSprite = (() => {
    const cv = document.createElement('canvas'); cv.width = cv.height = 64;
    const c = cv.getContext('2d');
    const g = c.createRadialGradient(32, 32, 2, 32, 32, 30);
    g.addColorStop(0, 'rgba(255,255,255,0.95)'); g.addColorStop(0.45, 'rgba(240,240,240,0.5)'); g.addColorStop(1, 'rgba(230,230,230,0)');
    c.fillStyle = g; c.fillRect(0, 0, 64, 64);
    const t = new THREE.CanvasTexture(cv); return t;
  })();
  const smokeGeo = new THREE.BufferGeometry();
  const smokePos = new Float32Array(SMOKE_N * 3);
  const smokeLife = new Float32Array(SMOKE_N);
  const smokeAge = new Float32Array(SMOKE_N);
  const smokeSrc = new Float32Array(SMOKE_N); // 每颗粒子的烟源 x,y,z + 种子
  for (let i = 0; i < SMOKE_N; i++) { smokeLife[i] = 1; smokeAge[i] = Math.random(); smokePos[i * 3 + 1] = -500; }
  smokeGeo.setAttribute('position', new THREE.BufferAttribute(smokePos, 3));
  const smokeMat = new THREE.PointsMaterial({ color: 0xd8d8d8, size: 7.5, map: smokeSprite, transparent: true, opacity: 0.0, depthWrite: false, sizeAttenuation: true });
  const smokePoints = new THREE.Points(smokeGeo, smokeMat);
  smokePoints.frustumCulled = false; smokePoints.visible = false; scene.add(smokePoints);
  let smokeSrcList = [];
  let smokeFrame = 0;

  // ---------------- v5.0：雨夜车灯在湿路面上的拉长倒影 ----------------
  const REFL_N = 140;
  const reflMat = new THREE.MeshBasicMaterial({ color: 0xffe2b0, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending, fog: false });
  const reflMesh = new THREE.InstancedMesh(new THREE.PlaneGeometry(1.3, 8.5).rotateX(-Math.PI / 2), reflMat, REFL_N);
  reflMesh.frustumCulled = false; reflMesh.count = 0; reflMesh.renderOrder = 3; reflMesh.visible = false;
  scene.add(reflMesh);

  // ---------------- v5.0：季节植被细节——秋天落叶堆 / 冬天枝头积雪 ----------------
  const LEAF_PILE_N = 900;
  const leafPileMat = new THREE.MeshStandardMaterial({ color: 0xb5651d, roughness: 0.95, transparent: true, opacity: 0, depthWrite: false });
  const leafPileMesh = new THREE.InstancedMesh(new THREE.CircleGeometry(1.25, 10).rotateX(-Math.PI / 2), leafPileMat, LEAF_PILE_N);
  leafPileMesh.frustumCulled = false; leafPileMesh.count = 0; leafPileMesh.visible = false; leafPileMesh.renderOrder = 2;
  scene.add(leafPileMesh);
  const SNOWCAP_N = 1400;
  const snowCapMat = new THREE.MeshStandardMaterial({ color: 0xf3f8ff, roughness: 0.85, transparent: true, opacity: 0, depthWrite: false });
  const snowCapMesh = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(0.62, 0), snowCapMat, SNOWCAP_N);
  snowCapMesh.frustumCulled = false; snowCapMesh.count = 0; snowCapMesh.visible = false;
  scene.add(snowCapMesh);
  let detailT = 99;
  // v5.0：缺货商店 → 最近工厂的供货路线高亮线（点开缺货商店时显示 10 秒）
  const supplyLineGeo = new THREE.BufferGeometry();
  supplyLineGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(3 * 64), 3));
  const supplyLine = new THREE.Line(supplyLineGeo, new THREE.LineBasicMaterial({ color: 0xffd24a, transparent: true, opacity: 0, depthWrite: false, fog: false }));
  supplyLine.frustumCulled = false; supplyLine.visible = false; scene.add(supplyLine);
  let supplyHideAt = 0;
  function showSupplyRoute(x1, z1, x2, z2) {
    const [ax, az] = cellToWorld(x1, z1), [bx, bz] = cellToWorld(x2, z2);
    const pos = supplyLineGeo.attributes.position;
    let n = 0;
    const segs = 24;
    for (let i = 0; i <= segs && n < 64; i++) {
      const k = i / segs;
      // 折线走「先横后纵」的 Manhattan 路径，和货车沿街行驶的路线一致
      const px = k < 0.5 ? ax + (bx - ax) * (k * 2) : bx;
      const pz = k < 0.5 ? az : az + (bz - az) * ((k - 0.5) * 2);
      pos.setXYZ(n++, px, 0.9 + Math.sin(k * Math.PI) * 2.2, pz);
    }
    pos.needsUpdate = true; supplyLineGeo.setDrawRange(0, n);
    supplyLine.visible = true; supplyLine.material.opacity = 0.95;
    supplyHideAt = performance.now() + 10000;
  }
  // v5.0：地标联动旅游——游客点（地标 / 公园 / 地标周边商业街），数量随游客规模变化
  const TOURIST_N = 120;
  const tourGeo = new THREE.BufferGeometry();
  const tourPos = new Float32Array(TOURIST_N * 3);
  for (let i = 0; i < TOURIST_N; i++) tourPos[i * 3 + 1] = -500;
  tourGeo.setAttribute('position', new THREE.BufferAttribute(tourPos, 3));
  const tourMat = new THREE.PointsMaterial({ color: 0xffe066, size: 2.3, transparent: true, opacity: 0.9, depthWrite: false, sizeAttenuation: true });
  const tourPoints = new THREE.Points(tourGeo, tourMat);
  tourPoints.frustumCulled = false; tourPoints.visible = false; scene.add(tourPoints);
  let tourSpread = null;

  // ---------------- 街景元素：行道树 / 路边停车 ----------------
  const streetTreeGeo = (() => {
    const parts = [
      paintGeo(new THREE.CylinderGeometry(0.09, 0.14, 2.4, 6).translate(0, 1.2, 0), 0x5a4334),
      paintGeo(new THREE.CylinderGeometry(0.06, 0.08, 0.9, 5).rotateZ(0.5).translate(0.25, 2.5, 0), 0x5a4334),
      paintGeo(new THREE.IcosahedronGeometry(1.05, 1).scale(1.0, 1.08, 1.0).translate(0, 3.3, 0), 0x3f7a3c),
      paintGeo(new THREE.IcosahedronGeometry(0.8, 1).translate(0.62, 3.75, 0.2), 0x4a8a44),
      paintGeo(new THREE.IcosahedronGeometry(0.78, 1).translate(-0.55, 3.6, -0.25), 0x376f35),
      paintGeo(new THREE.IcosahedronGeometry(0.66, 1).translate(0.1, 4.15, -0.3), 0x4f9049),
    ];
    return mergeGeometries(parts, false);
  })();
  const streetTree = new THREE.InstancedMesh(streetTreeGeo, treeMat, MAX_STREET_TREE);
  streetTree.castShadow = true; streetTree.receiveShadow = true; streetTree.frustumCulled = false; streetTree.count = 0;
  scene.add(streetTree);

  const parkedGeo = (() => {
    const body = paintGeo(new THREE.BoxGeometry(1.72, 0.56, 4.0).translate(0, 0.62, 0), 0xffffff);
    const cabin = paintGeo(new THREE.BoxGeometry(1.5, 0.48, 1.95).translate(0, 1.12, -0.1), 0x1a2530);
    const roof = paintGeo(new THREE.BoxGeometry(1.46, 0.08, 1.6).translate(0, 1.4, -0.1), 0xffffff);
    const wheels = [];
    for (const [wx, wz] of [[-0.82, 1.28], [0.82, 1.28], [-0.82, -1.28], [0.82, -1.28]]) {
      const w = new THREE.CylinderGeometry(0.33, 0.33, 0.24, 10); w.rotateZ(Math.PI / 2); w.translate(wx, 0.33, wz);
      wheels.push(paintGeo(w, 0x14171a));
    }
    return mergeGeometries([body, cabin, roof, ...wheels], false);
  })();
  const parkedMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.35, metalness: 0.45 });
  const parkedMesh = new THREE.InstancedMesh(parkedGeo, parkedMat, MAX_PARKED);
  parkedMesh.castShadow = true; parkedMesh.frustumCulled = false; parkedMesh.count = 0;
  scene.add(parkedMesh);

  // ---------------- 夜景细节：楼顶航空障碍灯 + 底层商铺暖光 ----------------
  const blinkMat = new THREE.MeshBasicMaterial({ color: 0xff2a1a, toneMapped: false, transparent: true, opacity: 0.85 });
  const blinkMesh = new THREE.InstancedMesh(new THREE.SphereGeometry(0.24, 8, 6), blinkMat, MAX_BLINK);
  blinkMesh.frustumCulled = false; blinkMesh.count = 0;
  scene.add(blinkMesh);
  const glowMat = new THREE.MeshBasicMaterial({ color: 0xffc98a, transparent: true, opacity: 0, toneMapped: false, depthWrite: false, side: THREE.DoubleSide });
  const glowMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), glowMat, MAX_GLOW);
  glowMesh.frustumCulled = false; glowMesh.count = 0; glowMesh.renderOrder = 2;
  scene.add(glowMesh);

  // ---------------- 公交车（低地板城市巴士：车身 + 前后挡风玻璃 + 侧窗带 + 车顶空调） ----------------
  const busBodyGeo = new THREE.BoxGeometry(2.1, 2.15, 6.4).translate(0, 1.42, 0);
  const busDarkGeo = (() => {
    const parts = [
      paintGeo(new THREE.BoxGeometry(2.14, 0.72, 5.35).translate(0, 1.92, -0.1), 0x16232f),
      paintGeo(new THREE.BoxGeometry(1.86, 0.95, 0.08).translate(0, 1.82, 3.22), 0x16232f),
      paintGeo(new THREE.BoxGeometry(1.86, 0.72, 0.08).translate(0, 1.98, -3.22), 0x16232f),
      paintGeo(new THREE.BoxGeometry(2.12, 0.28, 6.42).translate(0, 0.52, 0), 0x22262b),
      paintGeo(new THREE.BoxGeometry(1.4, 0.22, 2.0).translate(0, 2.6, -0.5), 0xcfd4d9),
      // 前后保险杠
      paintGeo(new THREE.BoxGeometry(2.14, 0.22, 0.16).translate(0, 0.5, 3.22), 0x1b1e22),
      paintGeo(new THREE.BoxGeometry(2.14, 0.22, 0.16).translate(0, 0.5, -3.22), 0x1b1e22),
    ];
    for (const [wx, wz] of [[-1.0, 2.05], [1.0, 2.05], [-1.0, -2.05], [1.0, -2.05]]) {
      const w = new THREE.CylinderGeometry(0.44, 0.44, 0.28, 12); w.rotateZ(Math.PI / 2); w.translate(wx, 0.44, wz);
      parts.push(paintGeo(w, 0x111316));
    }
    return mergeGeometries(parts, false);
  })();
  const busMesh = new THREE.InstancedMesh(busBodyGeo, new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.32, metalness: 0.35, envMapIntensity: 1.1 }), MAXBUS);
  const busDarkMesh = new THREE.InstancedMesh(busDarkGeo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.3, metalness: 0.4 }), MAXBUS);
  for (const m of [busMesh, busDarkMesh]) { m.castShadow = true; m.frustumCulled = false; m.count = 0; scene.add(m); }
  const BUS_COLORS = [0x2c7d4e, 0x2a5f9e, 0xb8892a, 0x2c7d4e, 0x2a5f9e, 0x8a3b3b];

  // ---------------- 服务车辆（v1.8）：消防车 / 救护车 / 垃圾车 / 警车，从设施出发沿路去目标建筑再返回 ----------------
  const MAXSERVE = 40;
  const serveBodyGeo = (() => {
    const parts = [
      paintGeo(new THREE.BoxGeometry(2.0, 1.9, 4.4).translate(0, 1.42, -0.7), 0xffffff),   // 厢体（乘实例色）
      paintGeo(new THREE.BoxGeometry(1.88, 1.25, 1.7).translate(0, 1.08, 2.3), 0xffffff),  // 驾驶室（乘实例色）
      paintGeo(new THREE.BoxGeometry(1.7, 0.12, 6.1).translate(0, 0.42, 0), 0x24282d),     // 底盘
    ];
    return mergeGeometries(parts, false);
  })();
  const serveDarkGeo = (() => {
    const parts = [
      paintGeo(new THREE.BoxGeometry(1.92, 0.62, 0.1).translate(0, 1.55, 3.16), 0x17222d),   // 前挡风
      paintGeo(new THREE.BoxGeometry(1.98, 0.55, 1.5).translate(0, 1.78, 1.7), 0x17222d),    // 侧窗带
      paintGeo(new THREE.BoxGeometry(2.04, 0.18, 4.42).translate(0, 1.05, -0.7), 0xd0d5db),  // 腰线（反光条）
      paintGeo(new THREE.BoxGeometry(2.04, 0.32, 4.42).translate(0, 0.62, -0.7), 0x2b2f35),
      paintGeo(new THREE.BoxGeometry(2.04, 0.22, 0.16).translate(0, 0.52, 3.15), 0x1b1e22),
    ];
    for (const [wx, wz] of [[-0.94, 2.15], [0.94, 2.15], [-0.94, -1.5], [0.94, -1.5]]) {
      const w = new THREE.CylinderGeometry(0.4, 0.4, 0.28, 12); w.rotateZ(Math.PI / 2); w.translate(wx, 0.4, wz);
      parts.push(paintGeo(w, 0x111316));
    }
    return mergeGeometries(parts, false);
  })();
  const serveBodyMesh = new THREE.InstancedMesh(serveBodyGeo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.34, metalness: 0.38, envMapIntensity: 1.1 }), MAXSERVE);
  const serveDarkMesh = new THREE.InstancedMesh(serveDarkGeo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.3, metalness: 0.45 }), MAXSERVE);
  for (const m of [serveBodyMesh, serveDarkMesh]) { m.castShadow = true; m.frustumCulled = false; m.count = 0; scene.add(m); }
  const serveBeaconMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1.1, 0.17, 0.3).translate(0, 2.42, 2.3), new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false }), MAXSERVE);
  serveBeaconMesh.frustumCulled = false; serveBeaconMesh.count = 0; scene.add(serveBeaconMesh);
  const SERVE_DEF = {
    1: { color: 0xc8281e, beacon: 0xff2a14, plantKind: 'fire' },     // 消防车
    2: { color: 0xf3f3f0, beacon: 0xff3030, plantKind: 'health' },   // 救护车
    3: { color: 0x2e7d46, beacon: 0xffb01f, plantKind: 'garbage' },  // 垃圾车
    4: { color: 0x1d3a66, beacon: 0x2f7bff, plantKind: 'police' },   // 警车
  };
  const SERVE_CAP = { 1: 8, 2: 6, 3: 6, 4: 4 };
  const MAX_SERVE_ACTIVE = 26;
  let serves = [];
  let serveTimer = 1.5;
  const serveStats = { active: 0, dispatched: 0 };

  // ---------------- 公交线路（v1.8）：玩家自画线路的走线、站点圆环与线路公交 ----------------
  let lastState = null;
  let busDraft = [];
  let routeDraw = [];
  let draftDraw = { segs: [], stops: [] };
  let rBuses = [];
  let routeSig = '';
  const MAX_ROUTE_PTS = 6000;
  const routeLineGeo = new THREE.BufferGeometry();
  const routeLinePos = new Float32Array(MAX_ROUTE_PTS * 6);
  const routeLineCol = new Float32Array(MAX_ROUTE_PTS * 6);
  routeLineGeo.setAttribute('position', new THREE.BufferAttribute(routeLinePos, 3));
  routeLineGeo.setAttribute('color', new THREE.BufferAttribute(routeLineCol, 3));
  routeLineGeo.setDrawRange(0, 0);
  const routeLineMesh = new THREE.LineSegments(routeLineGeo, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.95, toneMapped: false }));
  routeLineMesh.frustumCulled = false; routeLineMesh.renderOrder = 4; scene.add(routeLineMesh);
  const MAX_ROUTE_STOP_MESH = 180;
  const routeStopMesh = new THREE.InstancedMesh(new THREE.TorusGeometry(2.5, 0.34, 6, 26).rotateX(Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false, transparent: true, opacity: 0.92 }), MAX_ROUTE_STOP_MESH);
  routeStopMesh.frustumCulled = false; routeStopMesh.count = 0; routeStopMesh.renderOrder = 4; scene.add(routeStopMesh);
  const draftMesh = new THREE.InstancedMesh(new THREE.CylinderGeometry(3.0, 3.0, 0.1, 20), new THREE.MeshBasicMaterial({ color: 0xffb01f, toneMapped: false, transparent: true, opacity: 0.85 }), 16);
  draftMesh.frustumCulled = false; draftMesh.count = 0; draftMesh.renderOrder = 5; scene.add(draftMesh);

  // ---------------- 数据视图叠加层（离屏 canvas 4× 分辨率 → 覆盖在地面上的热力色块 / 管网图） ----------------
  const DV_S = 3; // v2.2：每格 3px（500 格 → 1500×1500 画布），方便画管网走线、节点与建筑边框
  // 热力图层改为在 500×500 的 ImageData 上逐像素填色再一次放大绘制（25 万格 × 每 0.4 秒，逐格 fillRect 会卡）
  const dvCellCv = document.createElement('canvas'); dvCellCv.width = N; dvCellCv.height = N;
  const dvCellCtx = dvCellCv.getContext('2d');
  const dvCellImg = dvCellCtx.createImageData(N, N);
  const dvPx = dvCellImg.data;
  const dvCanvas = document.createElement('canvas'); dvCanvas.width = N * DV_S; dvCanvas.height = N * DV_S;
  const dvCtx = dvCanvas.getContext('2d');
  const dvTex = new THREE.CanvasTexture(dvCanvas);
  dvTex.minFilter = THREE.LinearFilter; dvTex.magFilter = THREE.LinearFilter; dvTex.generateMipmaps = false;
  const dvMat = new THREE.MeshBasicMaterial({ map: dvTex, transparent: true, opacity: 0.62, depthWrite: false, toneMapped: false, fog: false });
  const dvMesh = new THREE.Mesh(new THREE.PlaneGeometry(WORLD, WORLD).rotateX(-Math.PI / 2), dvMat);
  dvMesh.position.y = 0.72; dvMesh.visible = false; dvMesh.renderOrder = 3; dvMesh.frustumCulled = false;
  scene.add(dvMesh);
  // v2.8：云影——一大片缓慢随风飘移的半透明噪声云，白天在平坦地面投下柔和的明暗块（建筑 / 山体会自然遮挡它）
  const cloudTex = (() => {
    const cv = document.createElement('canvas'); cv.width = cv.height = 256;
    const cx2 = cv.getContext('2d');
    let sd = 987654321;
    const rr = () => { sd = (sd * 1664525 + 1013904223) >>> 0; return sd / 4294967296; };
    for (let i = 0; i < 26; i++) {
      const x = rr() * 256, y = rr() * 256, r = 26 + rr() * 46;
      for (const [ox, oy] of [[0, 0], [256, 0], [-256, 0], [0, 256], [0, -256]]) {
        const g = cx2.createRadialGradient(x + ox, y + oy, 0, x + ox, y + oy, r);
        g.addColorStop(0, 'rgba(255,255,255,0.55)'); g.addColorStop(1, 'rgba(255,255,255,0)');
        cx2.fillStyle = g; cx2.beginPath(); cx2.arc(x + ox, y + oy, r, 0, Math.PI * 2); cx2.fill();
      }
    }
    const t = new THREE.CanvasTexture(cv);
    t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(2.2, 2.2);
    return t;
  })();
  const cloudMat = new THREE.MeshBasicMaterial({ map: cloudTex, color: 0x0a1220, transparent: true, opacity: 0, depthWrite: false, fog: false });
  const cloudMesh = new THREE.Mesh(new THREE.PlaneGeometry(WORLD * 1.5, WORLD * 1.5).rotateX(-Math.PI / 2), cloudMat);
  cloudMesh.position.y = 1.05; cloudMesh.renderOrder = 2; cloudMesh.frustumCulled = false; cloudMesh.visible = false;
  scene.add(cloudMesh);
  // v2.8：建筑外观主题——只调材质色调与反光强弱（几何体沿用现有变体，共 3 套配色）
  const THEME_TINTS = {
    modern: { wall: 0xffffff, roof: 0xffffff, trim: 0xffffff, pad: 0xc4c0b5, env: 1.08 },
    europe: { wall: 0xffe2bd, roof: 0xffa678, trim: 0xf2e2c6, pad: 0xcbb99e, env: 0.82 },
    industrial: { wall: 0xe3cdbd, roof: 0x9c8f84, trim: 0xc7beb0, pad: 0x9d968a, env: 0.66 },
    // v2.9：第四套「未来霓虹」——冷蓝玻璃 + 紫蓝屋顶点缀，窗灯/霓虹在夜里更亮（lamp 系数）
    neon: { wall: 0xbcd2ff, roof: 0x7c8be0, trim: 0xb7c6ff, pad: 0x7781b0, env: 1.32, lamp: 1.85 },
  };
  let themeName = 'modern';
  function setTheme(name) {
    themeName = THEME_TINTS[name] ? name : 'modern';
    const T = THEME_TINTS[themeName];
    for (const m of wallMats) m.color.setHex(T.wall);
    roofMat.color.setHex(T.roof);
    trimMat.color.setHex(T.trim);
    if (padMesh.material && padMesh.material.color) padMesh.material.color.setHex(T.pad);
    return themeName;
  }
  let dataViewMode = 'none';
  let dvAcc = 0;
  let cvdMode = false; // v2.9：色弱友好配色开关
  let reducedMotion = false; // v2.9：减少动画
  function setCvd(on) { cvdMode = !!on; dvAcc = 0; }
  function setReducedMotion(on) {
    reducedMotion = !!on;
    if (reducedMotion) {
      try { bAnim.length = 0; } catch (_) {}
      try { updateBuildingAnims && updateBuildingAnims(); } catch (_) {}
    }
  }
  // 管网 / 设施图层打开时，把建筑变成"半透明幽灵"，露出地面上的彩色管线与建筑供电/供水状态色块（CS2 风格示意图）
  let ghostMode = false;
  function setGhostBuildings(on) {
    if (ghostMode === on) return;
    ghostMode = on;
    for (const m of wallMats) { m.transparent = on; m.opacity = on ? 0.2 : 1; m.depthWrite = !on; m.needsUpdate = true; }
    for (const m of [trimMat, roofMat]) { m.transparent = on; m.opacity = on ? 0.2 : 1; m.depthWrite = !on; m.needsUpdate = true; }
  }
  function setDataView(mode) {
    dataViewMode = mode || 'none';
    dvMesh.visible = dataViewMode !== 'none';
    dvAcc = 1;
    setGhostBuildings(dataViewMode === 'power' || dataViewMode === 'water' || dataViewMode === 'sewage');
    if (cloudMesh) cloudMesh.visible = false;
  }
  // v2.8：数据图层悬停读数——返回当前图层在某格的精确数值 / 状态
  function dvReadoutRaw(x, z, s) {
    if (dataViewMode === 'none' || !s || !inBounds(x, z)) return null;
    const i = z * N + x;
    const m = dataViewMode;
    const pct = (v) => Math.round(v) + '%';
    const nearNet = () => {
      const arr = s._net && s._net[m];
      if (!arr) return false;
      if (arr[i]) return true;
      if (x > 0 && arr[i - 1]) return true;
      if (x < N - 1 && arr[i + 1]) return true;
      if (z > 0 && arr[i - N]) return true;
      if (z < N - 1 && arr[i + N]) return true;
      return false;
    };
    const bi = s.bGrid ? s.bGrid[i] : -1;
    const b = bi >= 0 ? s.buildings[bi] : null;
    if (m === 'traffic') {
      const road = s.roads[i] || 0;
      const load = (s.traffic && s.traffic[i]) || 0;
      if (!road) return { label: '🚗 交通', color: '#8a94a3', val: '这里没有道路' };
      const jam = jamOfLoad(load, rushFactor(s));
      const col = jam < 0.22 ? '#28d23c' : jam < 0.45 ? '#ffc828' : '#e63c28';
      const nm = ROAD_INFO[road] ? ROAD_INFO[road].name : '道路';
      return { label: '🚗 交通 · ' + nm, color: col, val: `流量 ${pct(load * 100)} · 高峰拥堵 ${pct(jam * 100)}` };
    }
    if (m === 'external') {
      const road = s.roads[i] || 0;
      // 直接按格子是否属于某条高速路径判断（dvReadout 频率低，逐条查找足够快）
      let inExt = false, extInfo = null;
      if (s.external && s.external.stubs) {
        for (const st of s.external.stubs) {
          for (let q = 0; q < st.cells.length; q++) { const cc = st.cells[q]; if (cc[0] === x && cc[1] === z) { inExt = true; extInfo = st; break; } }
          if (inExt) break;
        }
      }
      if (inExt && road) return { label: '🛣 城际高速 · ' + extInfo.name, color: extInfo.connected ? '#3cdc50' : '#ffb020', val: `${extInfo.connected ? '已打通：城外来车可进城' : '尚未打通：用道路接到任意一格'} · 长度 ${extInfo.cells.length} 格` };
      if (b) {
        if (b.type === 2) { const st = b.stock === undefined ? 0.7 : b.stock; return { label: '📦 商业库存', color: st < 0.22 ? '#ee3434' : st < 0.5 ? '#ffc828' : '#3cdc50', val: `库存 ${Math.round(st * 100)}%（货运卡车送货补充）` }; }
        if (b.type === 3) { const os = b.outStock === undefined ? 0.3 : b.outStock; return { label: '📦 工业出货', color: os >= 0.9 ? '#ff8a2a' : '#3cdc50', val: `出货 ${Math.round(os * 100)}%（堆满说明商店不够 / 路不通）` }; }
      }
      if (road) return { label: '🛣 城内道路', color: s.external && s.external.connected ? '#4aa3ff' : '#8a94a3', val: s.external && s.external.connected ? '已与城际高速连通' : '尚未接通城际高速（看地图边缘橙色高速）' };
      return { label: '🛣 对外交通', color: '#8a94a3', val: '点道路 / 建筑查看对外联系与货运状态' };
    }
    if (m === 'poll') { const v = (s.poll && s.poll[i]) || 0; return { label: '🏭 污染', color: v < 20 ? '#32af37' : v < 55 ? '#ff8a37' : '#b42828', val: `${v} / 100（${v < 20 ? '清洁' : v < 55 ? '轻度污染' : '重污染'}）` }; }
    if (m === 'noise') { const v = (s.noise && s.noise[i]) || 0; return { label: '🔇 噪音', color: v < 35 ? '#375fe1' : v < 60 ? '#b064c8' : '#e84b3c', val: `${v} / 100（${v < 35 ? '安静' : v < 60 ? '一般' : '嘈杂'}）` }; }
    if (m === 'land') { const v = (s.land && s.land[i]) || 0; return { label: '🌱 地价', color: v < 40 ? '#e1463e' : v < 65 ? '#ffd23c' : '#3cdc50', val: `${v} / 100（${v < 40 ? '偏低' : v < 65 ? '中等' : '偏高'}）` }; }
    const COV_LABEL = { fire: '🚒 消防覆盖', health: '🏥 医疗覆盖', edu: '🏫 教育覆盖', police: '🚓 治安覆盖', park: '🌳 公园覆盖', bus: '🚌 公交覆盖', garbage: '🗑️ 垃圾清运' };
    if (COV_LABEL[m]) {
      const ok = nearNet();
      return { label: COV_LABEL[m], color: ok ? '#3cd26a' : '#eb5a5a', val: ok ? '在覆盖范围内' : '未覆盖（建对应设施 / 调高预算拨款）' };
    }
    if (m === 'power' || m === 'water' || m === 'sewage') {
      const NAME = { power: '⚡ 电力', water: '💧 供水', sewage: '♻️ 污水管网' };
      const ok = nearNet();
      let extra = '';
      if (b) extra = ` · 建筑：${{ power: b.powered, water: b.watered, sewage: b.sewered }[m] ? '已接入' : '未接入'}`;
      return { label: NAME[m], color: ok ? '#40c868' : '#ee3434', val: (ok ? '已接入管网' : '未接入管网') + extra };
    }
    if (m === 'grow') {
      const code = s.zones[i];
      if (b) return { label: '🏗 可生长', color: '#5ecbff', val: '已建成建筑（点建筑可看详情）' };
      if (!code) return { label: '🏗 可生长', color: '#8a94a3', val: '未规划' };
      let roadN = false, hp = false, hw = false;
      for (const [dx, dz] of DIRS4) {
        const nx = x + dx, nz = z + dz;
        if (!inBounds(nx, nz)) continue;
        const t = s.roads[nz * N + nx];
        if (!isGroundType(t)) continue;
        roadN = true;
        const ni = nz * N + nx;
        if (s._net && s._net.power[ni]) hp = true;
        if (s._net && s._net.water[ni]) hw = true;
      }
      if (!roadN) return { label: '🏗 可生长', color: '#969eaa', val: '不临路：旁边修一条地面道路' };
      if (!hp && !hw) return { label: '🏗 可生长', color: '#b969ff', val: '缺电 + 缺水' };
      if (!hp) return { label: '🏗 可生长', color: '#ffa528', val: '缺电：建电厂并连到这条路' };
      if (!hw) return { label: '🏗 可生长', color: '#3ca0ff', val: '缺水：建水站并连到这条路' };
      if (codeType(code) === 1 && s.poll && s.poll[i] > 55) return { label: '🏗 可生长', color: '#e13c3c', val: '重污染地块不长住宅' };
      return { label: '🏗 可生长', color: '#3cd76e', val: '水电已通，等待长楼' };
    }
    return null;
  }
  // v2.9：色弱模式下读数色点走同一套映射，和图层颜色保持一致
  function dvReadout(x, z, s) {
    const o = dvReadoutRaw(x, z, s);
    if (o && cvdMode && o.color) return { ...o, color: cvdHex(o.color) };
    return o;
  }
  function updateDataView(s, dt) {
    if (dataViewMode === 'none') return;
    dvAcc += dt || 0;
    if (dvAcc < 0.4) return;
    dvAcc = 0;
    const c = dvCtx, S = DV_S, W = N * S;
    const mode = dataViewMode;
    const net = s._net;
    c.clearRect(0, 0, W, W);

    // ---------- 地下管网视图（v1.6）：电网（金黄）/ 供水（天蓝）/ 污水（棕黄） ----------
    if (mode === 'power' || mode === 'water' || mode === 'sewage') {
      const LINE = mode === 'power' ? [255, 204, 56] : mode === 'water' ? [64, 170, 255] : [214, 150, 72];
      const prop = mode === 'power' ? 'powered' : mode === 'water' ? 'watered' : 'sewered';
      const nl = net && net[mode];
      const lab = mode === 'power' ? '电' : mode === 'water' ? '水' : '污';
      c.lineCap = 'round';
      c.lineJoin = 'round';
      for (let z = 0; z < N; z++) {
        for (let x = 0; x < N; x++) {
          const i = z * N + x;
          const px = x * S, pz = z * S;
          if (s.roads[i]) {
            const cx = px + S / 2, cz = pz + S / 2;
            const ok = nl && nl[i];
            if (ok) {
              // 已接入管网：沿相邻同网路段画亮色管线，格心画白色节点
              c.strokeStyle = `rgba(${LINE[0]},${LINE[1]},${LINE[2]},0.95)`;
              c.lineWidth = S * 0.56;
              c.beginPath();
              for (const [dx, dz] of DIRS4) {
                const nx = x + dx, nz = z + dz;
                if (!inBounds(nx, nz)) continue;
                const ni = nz * N + nx;
                if (s.roads[ni] && nl[ni]) { c.moveTo(cx, cz); c.lineTo(cx + dx * S, cz + dz * S); }
              }
              c.stroke();
              c.fillStyle = 'rgba(255,255,255,0.95)';
              c.fillRect(cx - 1.5, cz - 1.5, 3, 3);
            } else {
              // 管网外的道路段：暗红块 + 红叉 = 这一段没接通
              c.fillStyle = 'rgba(150,32,32,0.5)';
              c.fillRect(px + 1, pz + 1, S - 2, S - 2);
              c.strokeStyle = 'rgba(255,96,96,0.95)';
              c.lineWidth = 1.4;
              c.beginPath();
              c.moveTo(px + 2.5, pz + 2.5); c.lineTo(px + S - 2.5, pz + S - 2.5);
              c.moveTo(px + S - 2.5, pz + 2.5); c.lineTo(px + 2.5, pz + S - 2.5);
              c.stroke();
            }
            continue;
          }
          const bi = s.bGrid[i];
          if (bi >= 0) {
            const bd = s.buildings[bi];
            const ok = bd && bd[prop];
            c.fillStyle = ok ? (cvdMode ? 'rgba(74,160,255,0.9)' : 'rgba(64,200,104,0.86)') : (cvdMode ? 'rgba(255,70,200,0.92)' : 'rgba(238,52,52,0.92)');
            c.fillRect(px + 1, pz + 1, S - 2, S - 2);
            c.strokeStyle = ok ? 'rgba(225,255,235,0.95)' : 'rgba(255,222,120,0.98)';
            c.lineWidth = 1;
            c.strokeRect(px + 1.5, pz + 1.5, S - 3, S - 3);
          } else if (s.zones[i]) {
            c.fillStyle = 'rgba(130,150,185,0.22)';
            c.fillRect(px, pz, S, S);
          }
        }
      }
      // 管网源头（电厂 / 水厂 / 污水厂）高亮方框 + 单字标记
      c.font = `bold ${S * 3.2}px system-ui, sans-serif`;
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      for (const p of (s.plants || [])) {
        if (plantKind(p.spec) !== mode) continue;
        const cx = (p.x + 0.5) * S, cz = (p.z + 0.5) * S;
        c.fillStyle = `rgba(${LINE[0]},${LINE[1]},${LINE[2]},0.95)`;
        c.fillRect(cx - S * 1.5, cz - S * 1.5, S * 3, S * 3);
        c.strokeStyle = 'rgba(255,255,255,0.95)';
        c.lineWidth = 1.6;
        c.strokeRect(cx - S * 1.5, cz - S * 1.5, S * 3, S * 3);
        c.fillStyle = 'rgba(18,22,28,0.95)';
        c.fillText(lab, cx, cz + 0.5);
      }
      dvTex.needsUpdate = true;
      return;
    }

    // ---------- 其余热力图层（v2.2）：逐格写入 500×500 ImageData，再整体放大 3 倍贴到覆盖层画布（25 万格不再逐格 fillRect） ----------
    const covKey = { fire: 'covFire', health: 'covHealth', edu: 'covEdu', police: 'covPolice', park: 'covPark', bus: 'covBus', garbage: 'garbage' };
    const PX = dvPx;
    PX.fill(0);
    for (let z = 0; z < N; z++) {
      const row = z * N;
      for (let x = 0; x < N; x++) {
        const i = row + x;
        let r = 0, g = 0, b = 0, a = 0;
        if (mode === 'traffic') {
          if (s.roads[i]) {
            const j = jamOfLoad((s.traffic && s.traffic[i]) || 0, rushCur);
            r = 40 + 215 * j; g = 210 - 150 * j; b = 60 - 40 * j; a = 235;
          }
        } else if (mode === 'external') {
          // v4.0 对外交通图层：城际高速（未接通橙 / 已接通绿）、城内道路（连通蓝 / 未连通灰）、商业库存 / 工业堆货
          const road = s.roads[i];
          if (road) {
            let extSt = null;
            if (road === 8 && s.external && s.external.stubs) {
              for (const st of s.external.stubs) {
                if (st._cellSet) { if (st._cellSet.has(i)) { extSt = st; break; } }
                else {
                  st._cellSet = new Set();
                  for (const cc of st.cells) st._cellSet.add(cc[1] * N + cc[0]);
                  if (st._cellSet.has(i)) { extSt = st; break; }
                }
              }
            }
            if (extSt) { if (extSt.connected) { r = 52; g = 214; b = 96; } else { r = 255; g = 172; b = 32; } a = 245; }
            else if (s.external && s.external.connected) { r = 66; g = 152; b = 240; a = 215; }
            else { r = 128; g = 138; b = 152; a = 200; }
          } else if (s.bGrid[i] >= 0) {
            const bd = s.buildings[s.bGrid[i]];
            if (bd) {
              if (bd.type === 2) { const st = bd.stock === undefined ? 0.7 : bd.stock; if (st < 0.22) { r = 238; g = 52; b = 52; a = 235; } else if (st < 0.5) { r = 255; g = 200; b = 40; a = 200; } else { r = 60; g = 200; b = 100; a = 170; } }
              else if (bd.type === 3) { const os = bd.outStock === undefined ? 0.3 : bd.outStock; if (os >= 0.9) { r = 255; g = 138; b = 42; a = 235; } else { r = 180; g = 170; b = 90; a = 150; } }
            }
          } else if (s.zones[i]) { r = 120; g = 130; b = 150; a = 60; }
        } else if (mode === 'land') {
          if (s.land) {
            // 地价：红（低）→ 黄 → 绿（高）
            const v = s.land[i] / 100;
            r = 225 - 165 * v; g = 70 + 150 * v; b = 62 - 10 * v; a = 205;
          } else {
            let v = 0.15;
            if (net) { if (net.park && net.park[i]) v += 0.3; if (net.bus && net.bus[i]) v += 0.25; if (net.edu && net.edu[i]) v += 0.1; }
            const code = s.zones[i];
            if (code) { const t = codeType(code); v += t === 2 ? 0.2 : t === 1 ? 0.1 : -0.15; }
            r = 60 + 190 * Math.max(0, Math.min(1, v)); g = 60 + 170 * Math.max(0, Math.min(1, v)); b = 40 + 80 * Math.max(0, Math.min(1, v)); a = 210;
          }
        } else if (mode === 'grow') {
          // v2.7 可生长图层：已规划未建楼的格子按"卡在哪一步"染色（绿=可长、橙=缺电、蓝=缺水、紫=缺电也缺水、灰=不临路、红=重污染不长住宅）
          const code = s.zones[i];
          if (code && s.bGrid[i] < 0) {
            let roadN = false, hp = false, hw = false;
            const chk = (nx, nz) => {
              if (nx < 0 || nz < 0 || nx >= N || nz >= N) return 0;
              const ni = nz * N + nx;
              const rt = s.roads[ni];
              if (!rt) return 0;
              const ground = isGroundType(rt) || (isElevType(rt) && s.under && s.under[ni] > 0);
              if (!ground) return 0;
              roadN = true;
              if (net.power && net.power[ni]) hp = true;
              if (net.water && net.water[ni]) hw = true;
              return 1;
            };
            chk(x - 1, z); chk(x + 1, z); chk(x, z - 1); chk(x, z + 1);
            if (!roadN) { r = 150; g = 158; b = 170; a = 205; }
            else if (hp && hw) {
              if (codeType(code) === 1 && s.poll && s.poll[i] > 55) { r = 225; g = 60; b = 60; a = 235; }
              else { r = 60; g = 215; b = 110; a = 235; }
            } else if (!hp && !hw) { r = 185; g = 105; b = 255; a = 235; }
            else if (!hp) { r = 255; g = 165; b = 40; a = 235; }
            else { r = 60; g = 160; b = 255; a = 235; }
          }
        } else if (mode === 'poll' && s.poll) {
          // 污染：绿（清洁）→ 橙 → 红褐（重污染）
          const pv = s.poll[i];
          const v = Math.min(1, pv / 70);
          r = 50 + 195 * v; g = 175 - 110 * v; b = 55 - 15 * v; a = pv > 2 ? 40 + 190 * v : 0;
        } else if (mode === 'noise' && s.noise) {
          // 噪音：蓝（安静）→ 紫 → 橙（吵）
          const nz = s.noise[i];
          const v = Math.min(1, nz / 70);
          r = 55 + 195 * v; g = 95 + 55 * v; b = 225 - 130 * v; a = nz > 2 ? 40 + 190 * v : 0;
        } else {
          if (s.roads[i]) {
            const ok = net && net[mode] && net[mode][i];
            r = ok ? 60 : 235; g = ok ? 215 : 90; b = ok ? 120 : 60; a = 225;
          } else if (s.bGrid[i] >= 0) {
            const bd = s.buildings[s.bGrid[i]];
            const ok = bd && bd[covKey[mode]];
            r = ok ? 60 : 235; g = ok ? 215 : 90; b = ok ? 120 : 60; a = 170;
          } else if (s.zones[i]) { r = 120; g = 130; b = 150; a = 80; }
        }
        if (a > 0) {
          const p = i * 4;
          if (cvdMode) { const cm = cvdRGB(r | 0, g | 0, b | 0); PX[p] = cm[0]; PX[p + 1] = cm[1]; PX[p + 2] = cm[2]; PX[p + 3] = a; }
          else { PX[p] = r | 0; PX[p + 1] = g | 0; PX[p + 2] = b | 0; PX[p + 3] = a; }
        }
      }
    }
    dvCellCtx.putImageData(dvCellImg, 0, 0);
    c.imageSmoothingEnabled = false;
    c.drawImage(dvCellCv, 0, 0, W, W);
    c.imageSmoothingEnabled = true;    // v1.8：公交图层叠加线路走线（线路色）与站点（白圈 + 线路色圆心），草稿线路用浅蓝色
    if (mode === 'bus') {
      c.lineCap = 'round';
      for (const rd of routeDraw) {
        if (!rd.segs.length) continue;
        const rr = (rd.hex >> 16) & 255, gg = (rd.hex >> 8) & 255, bb = rd.hex & 255;
        c.strokeStyle = `rgba(${rr},${gg},${bb},0.98)`;
        c.lineWidth = S * 0.95;
        c.beginPath();
        for (const [ca, cb] of rd.segs) {
          c.moveTo((ca % N + 0.5) * S, (((ca / N) | 0) + 0.5) * S);
          c.lineTo((cb % N + 0.5) * S, (((cb / N) | 0) + 0.5) * S);
        }
        c.stroke();
        for (const [x, z] of rd.stops) {
          c.fillStyle = '#ffffff'; c.beginPath(); c.arc((x + 0.5) * S, (z + 0.5) * S, S * 0.8, 0, Math.PI * 2); c.fill();
          c.fillStyle = `rgb(${rr},${gg},${bb})`; c.beginPath(); c.arc((x + 0.5) * S, (z + 0.5) * S, S * 0.5, 0, Math.PI * 2); c.fill();
        }
      }
      c.strokeStyle = 'rgba(160,220,255,0.95)'; c.lineWidth = S * 0.5;
      c.beginPath();
      for (const [ca, cb] of draftDraw.segs) {
        c.moveTo((ca % N + 0.5) * S, (((ca / N) | 0) + 0.5) * S);
        c.lineTo((cb % N + 0.5) * S, (((cb / N) | 0) + 0.5) * S);
      }
      c.stroke();
    }
    dvTex.needsUpdate = true;
  }

  // ---------------- 后期处理：SSAO → 泛光 → 色调映射输出 → 调色暗角 → SMAA ----------------
  const RT_W = Math.max(1, Math.floor(container.clientWidth * DPR));
  const RT_H = Math.max(1, Math.floor(container.clientHeight * DPR));
  const makeDepthTex = () => {
    const d = new THREE.DepthTexture(RT_W, RT_H);
    d.type = THREE.UnsignedIntType;
    d.minFilter = THREE.NearestFilter;
    d.magFilter = THREE.NearestFilter;
    return d;
  };
  const composer = new EffectComposer(renderer, new THREE.WebGLRenderTarget(RT_W, RT_H, { type: THREE.HalfFloatType }));
  composer.renderTarget1.depthTexture = makeDepthTex();
  composer.renderTarget2.depthTexture = makeDepthTex();
  composer.setPixelRatio(DPR);
  composer.setSize(container.clientWidth, container.clientHeight);
  composer.addPass(new RenderPass(scene, camera));
  // SSAO：读取当前 readBuffer 的深度纹理；两个缓冲各有独立深度贴图，避免采样反馈环
  const aoPass = new ShaderPass(AO_SHADER);
  aoPass.material.depthTest = false;
  aoPass.material.depthWrite = false;
  const aoOrigRender = aoPass.render.bind(aoPass);
  aoPass.render = function (r, writeBuffer, readBuffer, deltaTime, maskActive) {
    const u = this.uniforms;
    u.tDepth.value = readBuffer.depthTexture;
    u.uProjInv.value.copy(camera.projectionMatrixInverse);
    u.uProjScale.value.set(camera.projectionMatrix.elements[0], camera.projectionMatrix.elements[5]);
    aoOrigRender(r, writeBuffer, readBuffer, deltaTime, maskActive);
  };
  composer.addPass(aoPass);
  // 屏幕空间反射（河水 / 雨天湿路面），跟在 AO 后面：
  // 此时 readBuffer = AO 结果（颜色 + alpha 反射遮罩），场景真实深度还留在 writeBuffer 的深度贴图上。
  // 直接画进 writeBuffer 会「边采样它的深度贴图边写它」，触发 WebGL 反馈环，
  // 所以先画进独立的 ssrRT（无深度附件），再用一个拷贝 quad 把结果写回 writeBuffer。
  // v1.7：SSR 在半分辨率目标上计算（反射本身是软焦效果），再线性放大拷回，省约 3/4 的像素开销
  const SSR_SCALE = 0.5;
  const ssrRT = new THREE.WebGLRenderTarget(Math.max(1, Math.floor(RT_W * SSR_SCALE)), Math.max(1, Math.floor(RT_H * SSR_SCALE)), { type: THREE.HalfFloatType, depthBuffer: false });
  const ssrMat = new THREE.ShaderMaterial({
    uniforms: SSR_SHADER.uniforms,
    vertexShader: SSR_SHADER.vertexShader,
    fragmentShader: SSR_SHADER.fragmentShader,
    depthTest: false,
    depthWrite: false,
  });
  const ssrQuad = new FullScreenQuad(ssrMat);
  const ssrCopyMat = new THREE.ShaderMaterial({
    uniforms: { tDiffuse: { value: null } },
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: 'uniform sampler2D tDiffuse; varying vec2 vUv; void main(){ gl_FragColor = vec4(texture2D(tDiffuse, vUv).rgb, 1.0); }',
    depthTest: false,
    depthWrite: false,
  });
  const ssrCopyQuad = new FullScreenQuad(ssrCopyMat);
  const ssrPass = {
    enabled: true, needsSwap: true, clear: false, renderToScreen: false,
    uniforms: SSR_SHADER.uniforms,
    setSize(w, h) { ssrRT.setSize(Math.max(1, Math.floor(w * SSR_SCALE)), Math.max(1, Math.floor(h * SSR_SCALE))); },
    render(r, writeBuffer, readBuffer) {
      const u = SSR_SHADER.uniforms;
      u.tDiffuse.value = readBuffer.texture;
      u.tDepth.value = writeBuffer.depthTexture || readBuffer.depthTexture;
      u.uProjInv.value.copy(camera.projectionMatrixInverse);
      u.uProj.value.copy(camera.projectionMatrix);
      u.uFrame.value = (u.uFrame.value + 1) % 256;
      const prevRT = r.getRenderTarget();
      const prevAuto = r.autoClear;
      r.autoClear = false;
      r.setRenderTarget(ssrRT);
      r.clear(true, false, false);
      ssrQuad.render(r);
      ssrCopyMat.uniforms.tDiffuse.value = ssrRT.texture;
      r.setRenderTarget(writeBuffer);
      ssrCopyQuad.render(r);
      r.autoClear = prevAuto;
      r.setRenderTarget(prevRT);
    },
  };
  composer.addPass(ssrPass);
  const W0 = container.clientWidth, H0 = container.clientHeight;
  const bloom = new UnrealBloomPass(new THREE.Vector2(W0, H0), 0.3, 0.55, 0.85);
  composer.addPass(bloom);
  composer.addPass(new OutputPass());
  const gradePass = new ShaderPass(GRADE_SHADER);
  gradePass.material.depthTest = false;
  gradePass.material.depthWrite = false;
  composer.addPass(gradePass);
  const smaa = new SMAAPass(W0, H0);
  composer.addPass(smaa);
  // v2.0：最后一道清晰度增强（自适应锐化），偏移量按实际渲染像素尺寸在 setSize 里更新
  const sharpPass = new ShaderPass(SHARP_SHADER);
  sharpPass.material.depthTest = false;
  sharpPass.material.depthWrite = false;
  sharpPass.uniforms.uTexel.value.set(1 / Math.max(1, W0 * DPR), 1 / Math.max(1, H0 * DPR));
  sharpPass.setSize = (w, h) => { sharpPass.uniforms.uTexel.value.set(1 / Math.max(1, w), 1 / Math.max(1, h)); };
  composer.addPass(sharpPass);

  const dummy = new THREE.Object3D();
  const tmpColor = new THREE.Color();
  const tmpRight = new THREE.Vector3();
  const raycaster = new THREE.Raycaster();
  const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  const hitPoint = new THREE.Vector3();
  let carCells = []; // 所有道路格（含高架）
  let pedCells = []; // 仅地面道路格（有路缘和人行道）

  // ---------------- 道路同步 ----------------
  function syncRoads(s) {
    const R = s.roads;
    const UND = s.under || {};
    const isGround = (x, z) => inBounds(x, z) && (isGroundType(R[idx(x, z)]) || (isElevType(R[idx(x, z)]) && UND[idx(x, z)] > 0));
    const isElev = (x, z) => inBounds(x, z) && isElevType(R[idx(x, z)]);
    const isGroundRoad = (x, z) => isGround(x, z); // 匝道衔接目标：普通地面道路（不含环岛/隧道/高架）
    const isAny = (x, z) => inBounds(x, z) && R[idx(x, z)] > 0;
    dummy.rotation.set(0, 0, 0);
    carCells = [];
    pedCells = [];
    let nRoad = 0, wn = 0, mn = 0, yn = 0, zn = 0, an = 0, ln = 0;
    let dn = 0, rn = 0, pn = 0, sn = 0;
    let pdn = 0, stn = 0, pkn = 0;
    let rdn = 0, rcn = 0, rgn = 0, rbn = 0, rfn = 0, rtn = 0, rsn = 0, rbn2 = 0, tpn = 0, mhn = 0, pthN = 0, patchN = 0;
    roadCellsOrder.length = 0; roadBase.length = 0;
    deckCellsOrder.length = 0; deckBase.length = 0;
    sigList.length = 0; sigGrid.fill(-1);
    lampPosArr.length = 0;

    const elevCells = [], tunCells = [], roundCells = [];
    for (let z = 0; z < N; z++) {
      for (let x = 0; x < N; x++) {
        const i = idx(x, z);
        const t0 = R[i];
        if (!t0) continue;
        const elevHere = isElevType(t0);
        if (elevHere) elevCells.push([x, z]);
        let t = t0;
        // v2.3 高架立交：高架桥压着地面道路时，桥下照常渲染地面路（under 层）；高架桥本身在下面单独画桥面
        if (elevHere) { if (!(UND[i] > 0)) continue; t = UND[i]; }
        // v5.0：步行 / 骑行道——浅色步道砖 + 两侧窄绿化带，不通行汽车
        if (isPathType(t)) {
          if (pthN < CELL_CAP) {
            const [wx, wz] = cellToWorld(x, z);
            dummy.position.set(wx, 0.07, wz);
            dummy.rotation.set(0, 0, 0);
            dummy.scale.set(3.4, 0.14, 3.4);
            dummy.updateMatrix();
            pathMesh.setMatrixAt(pthN, dummy.matrix);
            pathMesh.setColorAt(pthN, tmpColor.setHex(hashRnd(i, 91) < 0.5 ? 0xcdbf9f : 0xd6c9ab));
            pthN++;
          }
          pedCells.push(i);
          continue;
        }
        if (isTunnelType(t)) { tunCells.push([x, z]); continue; }
        if (isRoundType(t)) { roundCells.push([x, z]); continue; }
        // v2.2：实例容量封顶——地面道路超出上限后不再写入实例（高架 / 隧道 / 环岛走各自的封顶）
        if (nRoad >= CELL_CAP || wn + 6 > WALK_CAP || mn + 30 > MAX_MARKS || yn + 8 > MAX_MARKS || an + 5 > MAX_ARROWS) continue;
        carCells.push(i);
        pedCells.push(i);
        const [wx, wz] = cellToWorld(x, z);

        // 路面（逐格轻微色差，破除贴图重复感）
        dummy.position.set(wx, 0.15, wz);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        roadMesh.setMatrixAt(nRoad, dummy.matrix);
        const rb = 0.88 + hashRnd(i, 31) * 0.2;
        roadBase.push(rb);
        roadCellsOrder.push(i);
        roadMesh.setColorAt(nRoad, tmpColor.setScalar(rb));
        nRoad++;
        // 井盖：约 1/7 的路面格子放一个（位置随格子哈希轻微偏移，避开正中心的标线）
        if (hashRnd(i, 71) < 0.145 && mhn < MAX_MANHOLE) {
          const ox = (hashRnd(i, 72) - 0.5) * 2.2, oz = (hashRnd(i, 73) - 0.5) * 2.2;
          dummy.position.set(wx + ox, 0.3, wz + oz);
          dummy.scale.set(1, 1, 1);
          dummy.updateMatrix();
          manholeMesh.setMatrixAt(mhn++, dummy.matrix);
        }
        // v5.0：路面补丁 / 裂缝——约 1/8 的路面格铺一块深色修补沥青或细长裂缝，破掉「复制粘贴」的平整感
        if (patchN < 9000) {
          const hp = hashRnd(i, 88);
          if (hp < 0.085) {
            const ox = (hashRnd(i, 89) - 0.5) * 3.6, oz = (hashRnd(i, 90) - 0.5) * 3.6;
            const crack = hp < 0.03;
            dummy.position.set(wx + ox, 0.318, wz + oz);
            dummy.rotation.set(0, crack ? hashRnd(i, 92) * 3.14 : 0, 0);
            if (crack) dummy.scale.set(0.16 + hashRnd(i, 93) * 0.12, 1, 1.6 + hashRnd(i, 94) * 2.6);
            else dummy.scale.set(1.1 + hashRnd(i, 95) * 1.9, 1, 0.9 + hashRnd(i, 96) * 1.6);
            dummy.updateMatrix();
            patchMesh.setMatrixAt(patchN++, dummy.matrix);
            dummy.rotation.set(0, 0, 0);
          }
        }

        const w = isGround(x - 1, z), e = isGround(x + 1, z);
        const up = isGround(x, z - 1), dn2 = isGround(x, z + 1);

        // 人行道
        const sides = [[0, -1, !up], [0, 1, !dn2], [-1, 0, !w], [1, 0, !e]];
        for (const [dx, dz, need] of sides) {
          if (!need) continue;
          const sw = 1.6, sh = 0.42;
          dummy.position.set(wx + dx * (CELL / 2 - sw / 2), sh / 2, wz + dz * (CELL / 2 - sw / 2));
          dummy.scale.set(dx !== 0 ? sw : CELL, sh, dz !== 0 ? sw : CELL);
          dummy.updateMatrix();
          walkMesh.setMatrixAt(wn++, dummy.matrix);
        }

        // 标线：按 10 种 CS2 风格道路分别铺装
        const horiz = (w || e) && !(up || dn2);
        const vert = (up || dn2) && !(w || e);
        const straight = horiz || vert;
        if (straight) {
          const alongX = horiz;
          const y0 = 0.318;
          const solid = (mesh, isY, lat, thick = 0.13) => {
            if (!isY && mn >= MAX_MARKS) return; if (isY && yn >= MAX_MARKS) return;
            if (alongX) { dummy.position.set(wx, y0, wz + lat); dummy.scale.set(CELL * 0.96, 1, thick); }
            else { dummy.position.set(wx + lat, y0, wz); dummy.scale.set(thick, 1, CELL * 0.96); }
            dummy.updateMatrix();
            if (isY) yellowMarkMesh.setMatrixAt(yn++, dummy.matrix); else markMesh.setMatrixAt(mn++, dummy.matrix);
          };
          const dash = (lat, thick = 0.11) => {
            if (mn >= MAX_MARKS) return;
            for (const o of [-2.0, 2.0]) {
              if (alongX) { dummy.position.set(wx + o, y0, wz + lat); dummy.scale.set(1.7, 1, thick); }
              else { dummy.position.set(wx + lat, y0, wz + o); dummy.scale.set(thick, 1, 1.7); }
              dummy.updateMatrix();
              markMesh.setMatrixAt(mn++, dummy.matrix);
            }
          };
          const doubleYellow = () => { solid(yellowMarkMesh, true, -0.17); solid(yellowMarkMesh, true, 0.17); };
          if (t === 1) {
            // 双车道：黄色中心虚线 + 白色边线
            for (const o of [-2.0, 2.0]) {
              if (alongX) { dummy.position.set(wx + o, y0, wz); dummy.scale.set(1.8, 1, 0.16); }
              else { dummy.position.set(wx, y0, wz + o); dummy.scale.set(0.16, 1, 1.8); }
              dummy.updateMatrix();
              yellowMarkMesh.setMatrixAt(yn++, dummy.matrix);
            }
            solid(markMesh, false, -3.3, 0.1); solid(markMesh, false, 3.3, 0.1);
          } else if (t === 2) {
            // 单行双车道：两侧白色边线
            solid(markMesh, false, -3.3, 0.12); solid(markMesh, false, 3.3, 0.12);
          } else if (t === 3) {
            // 四车道双向：双黄实线 + 两条白色虚线
            doubleYellow();
            dash(-2.05); dash(2.05);
          } else if (t === 5) {
            // 四车道单行：白色边线 + 三条白虚线
            solid(markMesh, false, -3.35, 0.12); solid(markMesh, false, 3.35, 0.12);
            dash(-1.75); dash(0); dash(1.75);
          } else if (t === 6) {
            // 六车道双向：双黄实线 + 四条白色虚线
            doubleYellow();
            for (const lat of [-2.65, -1.35, 1.35, 2.65]) dash(lat);
          } else if (t === 7) {
            // 六车道单行：白色边线 + 四条白虚线
            solid(markMesh, false, -3.4, 0.12); solid(markMesh, false, 3.4, 0.12);
            for (const lat of [-2.05, -0.7, 0.7, 2.05]) dash(lat, 0.1);
          } else if (t === 8) {
            // 高速公路：白色实线边缘 + 两条白虚线
            solid(markMesh, false, -3.45, 0.16); solid(markMesh, false, 3.45, 0.16);
            dash(-1.2, 0.12); dash(1.2, 0.12);
          } else if (t === 9) {
            // 公交专用道：双黄实线 + 白虚线 + 黄色公交道分隔粗线
            doubleYellow();
            dash(-2.1); dash(2.1);
            solid(yellowMarkMesh, true, -3.35, 0.2); solid(yellowMarkMesh, true, 3.35, 0.2);
          }
        }
        // 单行道箭头（多车道单行道每条车道一个）
        if (isOneWayType(t) && t !== 8) {
          const d = oneWayDir(s, x, z);
          const lanes = ROAD_INFO[t] ? ROAD_INFO[t].lanes : 2;
          const rots = Math.atan2(-d[0], -d[1]);
          const rl = [-d[1], d[0]]; // 行车方向右侧
          const offs = lanes >= 6 ? [-2.05, 0, 2.05] : lanes >= 4 ? [-1.75, 1.75] : [0];
          for (const lat of offs) {
            if (an >= MAX_ARROWS) break;
            dummy.position.set(wx + rl[0] * lat, 0.325, wz + rl[1] * lat);
            dummy.rotation.set(0, rots, 0);
            dummy.scale.set(1, 1, 1);
            dummy.updateMatrix();
            arrowMesh.setMatrixAt(an++, dummy.matrix);
            dummy.rotation.set(0, 0, 0);
          }
        }

        // 路口斑马线
        const isJunction = (w || e) && (up || dn2);
        if (isJunction) {
          const arms = [[1, 0, e], [-1, 0, w], [0, 1, dn2], [0, -1, up]];
          const off = CELL / 2 - 1.5;
          for (const [dx, dz, has] of arms) {
            if (!has) continue;
            for (let k = 0; k < 6 && zn < MAX_ZEBRA; k++) {
              const lat = -2.0 + k * 0.8;
              if (dx !== 0) {
                dummy.position.set(wx + dx * off, 0.325, wz + lat);
                dummy.scale.set(1.7, 1, 0.42);
              } else {
                dummy.position.set(wx + lat, 0.325, wz + dz * off);
                dummy.scale.set(0.42, 1, 1.7);
              }
              dummy.updateMatrix();
              zebraMesh.setMatrixAt(zn++, dummy.matrix);
            }
          }
          // v5.0：停止线——每个进入路口的进口道在斑马线外侧画一条白色粗实线
          if (mn + 6 < MAX_MARKS) {
            for (const [dx, dz, has] of arms) {
              if (!has) continue;
              const so = CELL / 2 - 0.42;
              if (dx !== 0) { dummy.position.set(wx + dx * so, 0.327, wz + dx * 1.75); dummy.scale.set(0.34, 1, 3.3); }
              else { dummy.position.set(wx + dz * 1.75, 0.327, wz + dz * so); dummy.scale.set(3.3, 1, 0.34); }
              dummy.updateMatrix();
              markMesh.setMatrixAt(mn++, dummy.matrix);
            }
          }
        }

        // 路灯：每隔几格放一盏，立在路边人行道上，灯臂朝向路中
        if ((x * 7 + z * 13) % 5 === 0 && ln < MAX_LAMPS) {
          const side = sides.find((sd) => sd[2]);
          if (side) {
            const [dx, dz] = side;
            const px = wx + dx * (CELL / 2 - 0.85), pz = wz + dz * (CELL / 2 - 0.85);
            const vx = -dx, vz = -dz;
            dummy.position.set(px, 0.42, pz);
            dummy.rotation.set(0, Math.atan2(-vz, vx), 0);
            dummy.scale.set(1, 1, 1);
            dummy.updateMatrix();
            lampPole.setMatrixAt(ln, dummy.matrix);
            lampHead.setMatrixAt(ln, dummy.matrix);
            // 记下灯头的世界坐标（供点光源池使用）
            const ryL = dummy.rotation.y;
            lampPosArr.push(px + Math.cos(ryL) * 1.78, 5.55, pz - Math.sin(ryL) * 1.78);
            ln++;
            dummy.rotation.set(0, 0, 0);
          }
        }

        // 街景：行道树 / 路边停车 / 雨天水洼（按格子哈希稳定生成）
        if (straight && hashRnd(i, 89) < 0.52 && stn < MAX_STREET_TREE) {
          const tSide = sides.find((sd) => sd[2]);
          if (tSide) {
            const [dx, dz] = tSide;
            const off = hashRnd(i, 97) < 0.5 ? -1.95 : 1.95;
            const px = dx !== 0 ? wx + dx * (CELL / 2 - 0.8) : wx + off;
            const pz = dz !== 0 ? wz + dz * (CELL / 2 - 0.8) : wz + off;
            dummy.position.set(px, 0.42, pz);
            dummy.rotation.set(0, hashRnd(i, 101) * 6.28, 0);
            const sc = 0.82 + hashRnd(i, 109) * 0.35;
            dummy.scale.set(sc, sc, sc);
            dummy.updateMatrix();
            streetTree.setMatrixAt(stn, dummy.matrix);
            streetTree.setColorAt(stn, tmpColor.setScalar(0.82 + hashRnd(i, 113) * 0.3));
            dummy.rotation.set(0, 0, 0);
            dummy.scale.set(1, 1, 1);
            stn++;
          }
        }
        if (straight && ROAD_INFO[t] && ROAD_INFO[t].lanes >= 2 && hashRnd(i, 73) < 0.2 && pkn < MAX_PARKED) {
          const pkSide = sides.find((sd) => sd[2]);
          const along = (hashRnd(i, 131) - 0.5) * 3;
          if (pkSide) {
            const [dx, dz] = pkSide;
            const px = dx !== 0 ? wx + dx * 2.9 : wx + along;
            const pz = dz !== 0 ? wz + dz * 2.9 : wz + along;
            dummy.position.set(px, 0.3, pz);
            dummy.rotation.set(0, horiz ? (hashRnd(i, 137) < 0.5 ? 0 : Math.PI) : Math.PI / 2, 0);
            dummy.scale.set(0.94, 0.94, 0.94);
            dummy.updateMatrix();
            parkedMesh.setMatrixAt(pkn, dummy.matrix);
            parkedMesh.setColorAt(pkn, tmpColor.setHex(CAR_COLORS[(hashRnd(i, 139) * CAR_COLORS.length) | 0]));
            dummy.rotation.set(0, 0, 0);
            dummy.scale.set(1, 1, 1);
            pkn++;
          }
        }
        if (hashRnd(i, 61) < 0.3 && pdn < MAX_PUD) {
          const px = wx + (hashRnd(i, 67) - 0.5) * 2.6;
          const pz = wz + (hashRnd(i, 71) - 0.5) * 2.6;
          const s1 = 0.9 + hashRnd(i, 79) * 1.5;
          dummy.position.set(px, 0.35, pz);
          dummy.rotation.set(0, hashRnd(i, 83) * 6.28, 0);
          dummy.scale.set(s1, 1, s1 * (0.55 + hashRnd(i, 87) * 0.4));
          dummy.updateMatrix();
          puddleMesh.setMatrixAt(pdn++, dummy.matrix);
          dummy.rotation.set(0, 0, 0);
          dummy.scale.set(1, 1, 1);
        }

        // 红绿灯：三岔及以上的地面路口立一根信号灯（灯头朝路口中心）
        const armCount = (w ? 1 : 0) + (e ? 1 : 0) + (up ? 1 : 0) + (dn2 ? 1 : 0);
        if (armCount >= 3 && sn < MAX_SIG) {
          dummy.position.set(wx + 3.15, 0.42, wz + 3.15);
          dummy.rotation.set(0, Math.PI * 0.75, 0);
          dummy.scale.set(1, 1, 1);
          dummy.updateMatrix();
          sigPole.setMatrixAt(sn, dummy.matrix);
          sigR.setMatrixAt(sn, dummy.matrix);
          sigY.setMatrixAt(sn, dummy.matrix);
          sigG.setMatrixAt(sn, dummy.matrix);
          dummy.rotation.set(0, 0, 0);
          sigGrid[i] = sn;
          sigList.push({
            phase: ((x * 7 + z * 13) % 11) / 11 * 0.5,
            ew: [idx(x - 1, z), idx(x + 1, z)],
            ns: [idx(x, z - 1), idx(x, z + 1)],
            ewG: 0.42,
          });
          sn++;
        }
      }
    }

    // ---- 环岛 ----
    for (const [x, z] of roundCells) {
      if (rdn >= ROUND_CAP) break; // v2.2：实例容量封顶
      const [wx, wz] = cellToWorld(x, z);
      dummy.rotation.set(0, 0, 0);
      dummy.position.set(wx, 0.31, wz); dummy.scale.set(1, 1, 1); dummy.updateMatrix();
      roundRingMesh.setMatrixAt(rdn++, dummy.matrix);
      dummy.position.set(wx, 0.55, wz); dummy.updateMatrix();
      roundCurbMesh.setMatrixAt(rcn++, dummy.matrix);
      dummy.position.set(wx, 0.84, wz); dummy.updateMatrix();
      roundGrassMesh.setMatrixAt(rgn++, dummy.matrix);
      const sc = 0.56 + hashRnd(x * 53 + z, 23) * 0.3;
      dummy.position.set(wx, 1.30, wz); dummy.scale.set(sc * 1.15, sc * 0.82, sc * 1.15); dummy.updateMatrix();
      roundBushMesh.setMatrixAt(rbn++, dummy.matrix);
      dummy.scale.set(1, 1, 1);
      // 花带
      dummy.position.set(wx, 0.98, wz); dummy.updateMatrix();
      roundFlowerMesh.setMatrixAt(rfn++, dummy.matrix);
      // 中央景观树
      const ts = 0.8 + hashRnd(x * 31 + z, 7) * 0.22;
      dummy.position.set(wx, 0.9, wz); dummy.scale.set(ts, ts, ts);
      dummy.rotation.set(0, hashRnd(x * 17 + z, 41) * Math.PI * 2, 0); dummy.updateMatrix();
      roundTreeMesh.setMatrixAt(rtn++, dummy.matrix);
      dummy.scale.set(1, 1, 1); dummy.rotation.set(0, 0, 0);
      // 环形边缘白线（内外两圈）
      dummy.position.set(wx, 0.328, wz); dummy.updateMatrix();
      roundBandMesh.setMatrixAt(rbn2++, dummy.matrix);
      // 环道中心虚线圆（8 段切线方向短白线）
      for (let k = 0; k < 8; k++) {
        if (mn >= MAX_MARKS) break;
        const ang = (k / 8) * Math.PI * 2 + 0.2;
        dummy.position.set(wx + Math.cos(ang) * 3.17, 0.335, wz + Math.sin(ang) * 3.17);
        dummy.rotation.set(0, -(ang + Math.PI / 2), 0);
        dummy.scale.set(0.9, 1, 0.1);
        dummy.updateMatrix();
        markMesh.setMatrixAt(mn++, dummy.matrix);
      }
      // 顺时针导流箭头（4 组 V 形白箭头）
      for (let k = 0; k < 4 && mn + 2 <= MAX_MARKS; k++) {
        const ang = (k / 4) * Math.PI * 2;
        const tx0 = -Math.sin(ang), tz0 = Math.cos(ang); // 顺时针切线（屏幕坐标）
        const px0 = Math.cos(ang), pz0 = Math.sin(ang);
        const tipX = wx + px0 * 3.17, tipZ = wz + pz0 * 3.17;
        for (const side of [-1, 1]) {
          const bx = tipX - tx0 * 0.26 + px0 * side * 0.16;
          const bz = tipZ - tz0 * 0.26 + pz0 * side * 0.16;
          const dxB = tx0 - px0 * side * 0.62, dzB = tz0 - pz0 * side * 0.62;
          dummy.position.set(bx, 0.336, bz);
          dummy.rotation.set(0, -Math.atan2(dzB, dxB), 0);
          dummy.scale.set(0.44, 1, 0.11); dummy.updateMatrix();
          markMesh.setMatrixAt(mn++, dummy.matrix);
        }
      }
      dummy.rotation.set(0, 0, 0);
      // 进口隔离岛 + 让行线（仅接入道路的方向）
      for (const [dx, dz] of DIRS4) {
        const nx = x + dx, nz = z + dz;
        if (!inBounds(nx, nz) || !R[idx(nx, nz)]) continue;
        if (rsn < ROUND_CAP * 4) {
          dummy.position.set(wx + dx * 5.05, 0.40, wz + dz * 5.05);
          dummy.rotation.set(0, dx !== 0 ? Math.PI / 2 : 0, 0);
          dummy.scale.set(1, 1, 1); dummy.updateMatrix();
          roundSplitMesh.setMatrixAt(rsn++, dummy.matrix);
          dummy.rotation.set(0, 0, 0);
        }
        // 入口双道让行齿线（位于驶入车道的右半幅）
        const rx = dz, rz = -dx; // 驶入方向 (-dx,-dz) 的右侧
        for (const off of [0.72, 1.5]) {
          if (mn >= MAX_MARKS) break;
          dummy.position.set(wx + dx * 4.62 + rx * off, 0.335, wz + dz * 4.62 + rz * off);
          const perpX = dz, perpZ = -dx;
          dummy.rotation.set(0, -Math.atan2(perpZ, perpX), 0);
          dummy.scale.set(0.62, 1, 0.15); dummy.updateMatrix();
          markMesh.setMatrixAt(mn++, dummy.matrix);
        }
        dummy.rotation.set(0, 0, 0);
      }
    }

    // ---- 隧道洞门：每个朝向「相邻道路」的边界放一个洞门（开口朝外，棚洞向隧道内侧延伸遮住地下段） ----
    for (const [x, z] of tunCells) {
      if (tpn >= MAX_TUN_PORTAL) break; // v2.2：实例容量封顶
      const [wx, wz] = cellToWorld(x, z);
      let anyPortal = false, hasRoadNb = false;
      for (const [dx, dz] of DIRS4) {
        const nx = x + dx, nz = z + dz;
        const nt = inBounds(nx, nz) ? R[idx(nx, nz)] : 0;
        if (nt) hasRoadNb = true;
        if (nt && !isTunnelType(nt)) {
          if (tpn >= MAX_TUN_PORTAL) break;
          dummy.position.set(wx + dx * (CELL / 2), 0, wz + dz * (CELL / 2));
          dummy.rotation.set(0, Math.atan2(dx, dz), 0);
          dummy.scale.set(1, 1, 1);
          dummy.updateMatrix();
          tunPortalMesh.setMatrixAt(tpn++, dummy.matrix);
          anyPortal = true;
        }
      }
      // 只有完全孤立的隧道格（四周没有任何道路）才兜底放一个洞门；隧道中段不再生成多余洞门
      if (!anyPortal && !hasRoadNb && tpn < MAX_TUN_PORTAL) {
        for (const [dx, dz] of DIRS4) {
          const nx = x + dx, nz = z + dz;
          if (inBounds(nx, nz) && !R[idx(nx, nz)]) {
            dummy.position.set(wx + dx * (CELL / 2), 0, wz + dz * (CELL / 2));
            dummy.rotation.set(0, Math.atan2(dx, dz), 0);
            dummy.scale.set(1, 1, 1);
            dummy.updateMatrix();
            tunPortalMesh.setMatrixAt(tpn++, dummy.matrix);
            break;
          }
        }
      }
    }
    dummy.rotation.set(0, 0, 0);

    // ---- 高架桥（v1.6：桥面末端若紧邻地面道路，则该半格自动生成下坡匝道） ----
    const rampQ = new THREE.Quaternion();
    const yAxisQ = new THREE.Vector3(0, 1, 0);
    const xAxisQ = new THREE.Vector3(1, 0, 0);
    const pitchQ = new THREE.Quaternion();
    for (const [x, z] of elevCells) {
      if (dn >= CELL_CAP || pn + 2 > CELL_CAP * 2) break; // v2.2：实例容量封顶
      const [wx, wz] = cellToWorld(x, z);
      const w = isElev(x - 1, z), e = isElev(x + 1, z), up = isElev(x, z - 1), dn2 = isElev(x, z + 1);
      const straightEW = (w || e) && !(up || dn2);
      const straightNS = (up || dn2) && !(w || e);
      const tE = R[idx(x, z)];
      const hw = tE === 10 ? 4.6 : 3.5;
      const hx = straightEW ? CELL / 2 + 0.35 : straightNS ? hw : CELL / 2 + 0.45;
      const hz = straightNS ? CELL / 2 + 0.35 : straightEW ? hw : CELL / 2 + 0.45;

      const rW = !w && isGroundRoad(x - 1, z), rE = !e && isGroundRoad(x + 1, z);
      const rU = !up && isGroundRoad(x, z - 1), rD = !dn2 && isGroundRoad(x, z + 1);
      const ramps = [];
      if (rW) ramps.push([-1, 0]); if (rE) ramps.push([1, 0]); if (rU) ramps.push([0, -1]); if (rD) ramps.push([0, 1]);

      const pushDeck = (px, py, pz, sx, sz, quat) => {
        dummy.position.set(px, py, pz);
        if (quat) dummy.quaternion.copy(quat); else dummy.rotation.set(0, 0, 0);
        dummy.scale.set(sx, 1, sz);
        dummy.updateMatrix();
        deckMesh.setMatrixAt(dn, dummy.matrix);
        const db = 0.86 + hashRnd(x * 131 + z, 47) * 0.2;
        deckBase.push(db);
        deckCellsOrder.push(idx(x, z));
        deckMesh.setColorAt(dn, tmpColor.setScalar(db));
        dn++;
      };

      if (!ramps.length) {
        pushDeck(wx, ELEVATED_Y - 0.275, wz, hx * 2, hz * 2, null);
      } else {
        // 平桥面：有高架邻居且有单匝道时，保留远离匝道一侧的半格平段
        if (ramps.length === 1 && (w || e || up || dn2)) {
          const [dx, dz] = ramps[0];
          const run = CELL / 2 - 0.15;
          if (dx !== 0) pushDeck(wx - dx * (run / 2 + 0.12), ELEVATED_Y - 0.275, wz, run + 0.24, hz * 2, null);
          else pushDeck(wx, ELEVATED_Y - 0.275, wz - dz * (run / 2 + 0.12), hx * 2, run + 0.24, null);
        }
        // 坡道板：格子中心（桥面高）→ 格子边界（地面高 0.3）
        const run = CELL / 2, drop = ELEVATED_Y - 0.3;
        const len = Math.hypot(run, drop);
        const pitch = Math.atan2(drop, run);
        for (const [dx, dz] of ramps) {
          const yaw = Math.atan2(dx, dz);
          const rw = (dx !== 0 ? hz : hx) * 2;
          pitchQ.setFromAxisAngle(xAxisQ, pitch);
          rampQ.setFromAxisAngle(yAxisQ, yaw).multiply(pitchQ);
          pushDeck(wx + dx * (run / 2), (ELEVATED_Y + 0.3) / 2 - 0.2, wz + dz * (run / 2), rw, len, rampQ);
        }
      }
      dummy.quaternion.identity();
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, 1, 1);

      // 护栏：没有高架邻居、也不是匝道口的一侧封起来；有匝道的一侧只沿平桥面半格布置，不悬空伸到坡道上方
      const railX0 = rW ? wx + 0.05 : wx - hx, railX1 = rE ? wx - 0.05 : wx + hx;
      const railZ0 = rU ? wz + 0.05 : wz - hz, railZ1 = rD ? wz - 0.05 : wz + hz;
      if (railX1 - railX0 > 0.3) {
        const rlen = railX1 - railX0, rcx = (railX0 + railX1) * 0.5;
        if (!up && !rU && rn < MAX_RAILS) { dummy.position.set(rcx, ELEVATED_Y + 0.45, wz - hz + 0.13); dummy.scale.set(rlen, 0.9, 0.26); dummy.updateMatrix(); railMesh.setMatrixAt(rn++, dummy.matrix); }
        if (!dn2 && !rD && rn < MAX_RAILS) { dummy.position.set(rcx, ELEVATED_Y + 0.45, wz + hz - 0.13); dummy.scale.set(rlen, 0.9, 0.26); dummy.updateMatrix(); railMesh.setMatrixAt(rn++, dummy.matrix); }
      }
      if (railZ1 - railZ0 > 0.3) {
        const rlen = railZ1 - railZ0, rcz = (railZ0 + railZ1) * 0.5;
        if (!w && !rW && rn < MAX_RAILS) { dummy.position.set(wx - hx + 0.13, ELEVATED_Y + 0.45, rcz); dummy.scale.set(0.26, 0.9, rlen); dummy.updateMatrix(); railMesh.setMatrixAt(rn++, dummy.matrix); }
        if (!e && !rE && rn < MAX_RAILS) { dummy.position.set(wx + hx - 0.13, ELEVATED_Y + 0.45, rcz); dummy.scale.set(0.26, 0.9, rlen); dummy.updateMatrix(); railMesh.setMatrixAt(rn++, dummy.matrix); }
      }

      // 桥墩：立柱从地底/水底一直伸到桥面下的盖梁
      const colTop = ELEVATED_Y - 0.55 - 0.5; // 盖梁底面
      const colH = colTop + 2.6;              // 向下埋 2.6m（跨河时伸进水里）
      dummy.position.set(wx, colTop - colH / 2, wz);
      dummy.scale.set(1.35, colH, 1.35);
      dummy.updateMatrix();
      pierMesh.setMatrixAt(pn++, dummy.matrix);
      dummy.position.set(wx, colTop + 0.25, wz);
      if (straightNS) dummy.scale.set(hw * 1.85, 0.5, 1.5);
      else dummy.scale.set(1.5, 0.5, hw * 1.85);
      dummy.updateMatrix();
      pierMesh.setMatrixAt(pn++, dummy.matrix);

      // 桥面标线：双黄中线 + 白色车道线（宽 4.6m 的四车道高架画两条虚线）；坡道段不画
      if ((straightEW || straightNS) && !ramps.length) {
        const y0 = ELEVATED_Y + 0.015;
        for (const off of [-0.17, 0.17]) {
          if (straightEW) { dummy.position.set(wx, y0, wz + off); dummy.scale.set(CELL * 0.96, 1, 0.13); }
          else { dummy.position.set(wx + off, y0, wz); dummy.scale.set(0.13, 1, CELL * 0.96); }
          dummy.updateMatrix();
          yellowMarkMesh.setMatrixAt(yn++, dummy.matrix);
        }
        if (tE === 10) {
          for (const lat of [-2.05, 2.05]) {
            for (const o of [-2.0, 2.0]) {
              if (straightEW) { dummy.position.set(wx + o, y0, wz + lat); dummy.scale.set(1.7, 1, 0.11); }
              else { dummy.position.set(wx + lat, y0, wz + o); dummy.scale.set(0.11, 1, 1.7); }
              dummy.updateMatrix();
              markMesh.setMatrixAt(mn++, dummy.matrix);
            }
          }
        } else {
          for (const lat of [-3.05, 3.05]) {
            if (straightEW) { dummy.position.set(wx, y0, wz + lat); dummy.scale.set(CELL * 0.96, 1, 0.1); }
            else { dummy.position.set(wx + lat, y0, wz); dummy.scale.set(0.1, 1, CELL * 0.96); }
            dummy.updateMatrix();
            markMesh.setMatrixAt(mn++, dummy.matrix);
          }
        }
      }
    }

    roadMesh.count = nRoad; roadMesh.instanceMatrix.needsUpdate = true;
    if (roadMesh.instanceColor) roadMesh.instanceColor.needsUpdate = true;
    walkMesh.count = wn; walkMesh.instanceMatrix.needsUpdate = true;
    markMesh.count = mn; markMesh.instanceMatrix.needsUpdate = true;
    yellowMarkMesh.count = yn; yellowMarkMesh.instanceMatrix.needsUpdate = true;
    zebraMesh.count = zn; zebraMesh.instanceMatrix.needsUpdate = true;
    arrowMesh.count = an; arrowMesh.instanceMatrix.needsUpdate = true;
    deckMesh.count = dn; deckMesh.instanceMatrix.needsUpdate = true;
    if (deckMesh.instanceColor) deckMesh.instanceColor.needsUpdate = true;
    railMesh.count = rn; railMesh.instanceMatrix.needsUpdate = true;
    pierMesh.count = pn; pierMesh.instanceMatrix.needsUpdate = true;
    lampPole.count = ln; lampPole.instanceMatrix.needsUpdate = true;
    lampHead.count = ln; lampHead.instanceMatrix.needsUpdate = true;
    sigPole.count = sn; sigPole.instanceMatrix.needsUpdate = true;
    for (const m of [sigR, sigY, sigG]) { m.count = sn; m.instanceMatrix.needsUpdate = true; }
    puddleMesh.count = pdn; puddleMesh.instanceMatrix.needsUpdate = true;
    streetTree.count = stn; streetTree.instanceMatrix.needsUpdate = true;
    if (streetTree.instanceColor) streetTree.instanceColor.needsUpdate = true;
    applyStreetSeasonTints(); // 行道树也按当前季节换色
    parkedMesh.count = pkn; parkedMesh.instanceMatrix.needsUpdate = true;
    if (parkedMesh.instanceColor) parkedMesh.instanceColor.needsUpdate = true;
    roundRingMesh.count = rdn; roundRingMesh.instanceMatrix.needsUpdate = true;
    roundCurbMesh.count = rcn; roundCurbMesh.instanceMatrix.needsUpdate = true;
    roundGrassMesh.count = rgn; roundGrassMesh.instanceMatrix.needsUpdate = true;
    roundBushMesh.count = rbn; roundBushMesh.instanceMatrix.needsUpdate = true;
    roundFlowerMesh.count = rfn; roundFlowerMesh.instanceMatrix.needsUpdate = true;
    roundTreeMesh.count = rtn; roundTreeMesh.instanceMatrix.needsUpdate = true;
    roundSplitMesh.count = rsn; roundSplitMesh.instanceMatrix.needsUpdate = true;
    roundBandMesh.count = rbn2; roundBandMesh.instanceMatrix.needsUpdate = true;
    tunPortalMesh.count = tpn; tunPortalMesh.instanceMatrix.needsUpdate = true;
    manholeMesh.count = mhn; manholeMesh.instanceMatrix.needsUpdate = true;
    pathMesh.count = pthN; pathMesh.instanceMatrix.needsUpdate = true;
    if (pathMesh.instanceColor) pathMesh.instanceColor.needsUpdate = true;
    patchMesh.count = patchN; patchMesh.instanceMatrix.needsUpdate = true;
    updateSignals();
    trafficSig = ''; // 强制下一帧重刷路面色
  }

  // ---------------- 交通拥堵着色（路面由灰 → 橙 → 红） ----------------
  function updateTrafficColors(s) {
    const tr = s.traffic;
    if (!tr || !roadCellsOrder.length) return;
    const sig = `${s.trafficVersion || 0}|${Math.round(rushCur * 30)}|${s.roadCount}|${roadCellsOrder.length}`;
    if (sig === trafficSig) return;
    trafficSig = sig;
    for (let k = 0; k < roadCellsOrder.length; k++) {
      const j = jamOfLoad(tr[roadCellsOrder[k]] || 0, rushCur);
      const b = roadBase[k];
      tmpColor.setRGB(b * (1 + 0.55 * j), b * (1 - 0.32 * j), b * (1 - 0.50 * j));
      roadMesh.setColorAt(k, tmpColor);
    }
    if (roadMesh.instanceColor) roadMesh.instanceColor.needsUpdate = true;
    if (deckCellsOrder.length) {
      for (let k = 0; k < deckCellsOrder.length; k++) {
        const j = jamOfLoad(tr[deckCellsOrder[k]] || 0, rushCur);
        const b = deckBase[k];
        tmpColor.setRGB(b * (1 + 0.55 * j), b * (1 - 0.32 * j), b * (1 - 0.50 * j));
        deckMesh.setColorAt(k, tmpColor);
      }
      if (deckMesh.instanceColor) deckMesh.instanceColor.needsUpdate = true;
    }
  }

  // ---------------- 规划色块 ----------------
  function syncZones(s) {
    dummy.rotation.set(0, 0, 0);
    const counts = { 1: 0, 2: 0, 3: 0, 4: 0 };
    for (let z = 0; z < N; z++) {
      for (let x = 0; x < N; x++) {
        const code = s.zones[idx(x, z)];
        if (!code || s.bGrid[idx(x, z)] >= 0) continue; // 已长出建筑的格子不再显示规划色块
        const t = codeType(code);
        const dens = codeDens(code);
        const [wx, wz] = cellToWorld(x, z);
        dummy.position.set(wx, 0.05 + t * 0.01, wz);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        if (counts[t] >= ZONE_CAP) continue; // v2.2：规划色块实例封顶
        const k = counts[t]++;
        zoneMeshes[t].setMatrixAt(k, dummy.matrix);
        zoneMeshes[t].setColorAt(k, tmpColor.copy(zoneBase[t]).multiplyScalar(0.8 + dens * 0.2));
      }
    }
    for (const t of [1, 2, 3, 4]) {
      zoneMeshes[t].count = counts[t];
      zoneMeshes[t].instanceMatrix.needsUpdate = true;
      if (zoneMeshes[t].instanceColor) zoneMeshes[t].instanceColor.needsUpdate = true;
    }
  }

  // ---------------- v2.7：长楼 / 升级弹跳 / 拆楼扬尘 ----------------
  const bPrev = new Map();      // "x,z" -> 上次同步时的等级（用来识别新增 / 升级 / 被拆）
  const bAnim = [];             // 正在播放生长动画的建筑
  const animDummy = new THREE.Object3D();
  function writeAnimTargets(a, sy) {
    animDummy.position.set(a.px, 0, a.pz);
    animDummy.rotation.set(0, a.rot, 0);
    animDummy.scale.set(a.scale, a.scale * sy, a.scale);
    animDummy.updateMatrix();
    for (const t of a.targets) {
      t.e.wall.setMatrixAt(t.i, animDummy.matrix);
      t.e.trim.setMatrixAt(t.i, animDummy.matrix);
      if (t.e.roof) t.e.roof.setMatrixAt(t.i, animDummy.matrix);
    }
  }
  function updateBuildingAnims() {
    if (!bAnim.length) return;
    const now = performance.now();
    for (let k = bAnim.length - 1; k >= 0; k--) {
      const a = bAnim[k];
      const u = (now - a.t0) / a.dur;
      let sy;
      if (u >= 1) sy = 1;
      else {
        // easeOutBack：从 from 快速长高、略微冲过头再回落，有「长出来」的弹性
        const c1 = 1.70158, c3 = c1 + 1, x = u - 1;
        const e = 1 + c3 * x * x * x + c1 * x * x;
        sy = Math.max(0.02, a.from + (1 - a.from) * e);
      }
      writeAnimTargets(a, sy);
      for (const t of a.targets) {
        t.e.wall.instanceMatrix.needsUpdate = true;
        t.e.trim.instanceMatrix.needsUpdate = true;
        if (t.e.roof) t.e.roof.instanceMatrix.needsUpdate = true;
      }
      if (u >= 1) bAnim.splice(k, 1);
    }
  }
  const DUST_N = 180;
  let dustPts = null, dustPos = null, dustVel = null, dustLife = null, dustNext = 0;
  function ensureDust() {
    if (dustPts) return;
    const g = new THREE.BufferGeometry();
    const arr = new Float32Array(DUST_N * 3);
    for (let i = 0; i < DUST_N; i++) arr[i * 3 + 1] = -999;
    g.setAttribute('position', new THREE.BufferAttribute(arr, 3));
    const m = new THREE.PointsMaterial({ color: 0xd8cdbc, size: 2.3, sizeAttenuation: true, transparent: true, opacity: 0.72, depthWrite: false });
    dustPts = new THREE.Points(g, m);
    dustPts.frustumCulled = false;
    dustPts.renderOrder = 4;
    scene.add(dustPts);
    dustPos = arr; dustVel = new Float32Array(DUST_N * 3); dustLife = new Float32Array(DUST_N);
  }
  function spawnDust(cx, cz, h, n) {
    ensureDust();
    for (let k = 0; k < n; k++) {
      const i = dustNext; dustNext = (dustNext + 1) % DUST_N;
      const a = Math.random() * Math.PI * 2, r = Math.random() * 2.6;
      dustPos[i * 3] = cx + Math.cos(a) * r; dustPos[i * 3 + 1] = 0.5 + Math.random() * Math.min(3, 0.4 + (h || 8) * 0.3); dustPos[i * 3 + 2] = cz + Math.sin(a) * r;
      dustVel[i * 3] = Math.cos(a) * (1.4 + Math.random() * 3.6); dustVel[i * 3 + 1] = 1.6 + Math.random() * Math.min(6, 1.2 + (h || 8) * 0.35); dustVel[i * 3 + 2] = Math.sin(a) * (1.4 + Math.random() * 3.6);
      dustLife[i] = 0.65 + Math.random() * 0.55;
    }
    dustPts.geometry.attributes.position.needsUpdate = true;
  }
  function updateDust(dt) {
    if (!dustPts) return;
    let any = false;
    for (let i = 0; i < DUST_N; i++) {
      if (dustLife[i] <= 0) continue;
      any = true;
      dustLife[i] -= dt;
      if (dustLife[i] <= 0) { dustPos[i * 3 + 1] = -999; continue; }
      dustPos[i * 3] += dustVel[i * 3] * dt;
      dustPos[i * 3 + 1] += dustVel[i * 3 + 1] * dt;
      dustPos[i * 3 + 2] += dustVel[i * 3 + 2] * dt;
      dustVel[i * 3 + 1] -= 5.2 * dt;
      dustVel[i * 3] *= 0.985; dustVel[i * 3 + 1] *= 0.985; dustVel[i * 3 + 2] *= 0.985;
    }
    if (any) dustPts.geometry.attributes.position.needsUpdate = true;
  }

  // ---------------- 建筑 ----------------
  function syncBuildings(s) {
    dummy.rotation.set(0, 0, 0);
    for (const e of entries) e.n = 0;
    bTops.length = 0;
    let padN = 0, blinkN = 0, glowN = 0, neonN = 0, roofPropN = 0;
    const bs = s.buildings;
    // v5.0：街区立面风格配色（暖砖 / 冷灰 / 奶油 / 青灰），按建筑位置分片取色，相邻建筑错落有致
    const FACADE_TINTS = [0xffffff, 0xf6e7d6, 0xe7e3df, 0xf2e4c9, 0xe4ecec, 0xf3dcd0];
    // v2.7：对比上一次同步结果，识别新增 / 升级 / 被拆的建筑
    const prevMap = bPrev;
    const nextMap = new Map();
    const animNew = [];
    const isLoadLike = prevMap.size === 0 || bs.length > 4000;
    for (let k = 0; k < bs.length; k++) {
      const b = bs[k];
      bTops[k] = 10;
      const bkey = b.x + ',' + b.z;
      const pvLevel = prevMap.get(bkey);
      nextMap.set(bkey, b.level);
      const anim = (isLoadLike || pvLevel === b.level) ? null : (pvLevel === undefined ? { from: 0.04, dur: 640 } : { from: 0.74, dur: 540 });
      const grid = matrixGrid[b.type] && matrixGrid[b.type][b.level - 1];
      if (!grid) continue;
      const vi = Math.floor(hashRnd(b.seed, 51) * BUILDING_VARIANTS) % BUILDING_VARIANTS;
      const entry = grid[vi % grid.length];
      // 立面配色：按街区（4×4 格一片）固定色调 + 每栋轻微明度差，同一街区风格统一又不失变化
      const block = (Math.floor(b.x / 4) * 131 + Math.floor(b.z / 4) * 17 + b.type * 7) % FACADE_TINTS.length;
      const ft = tmpColor.setHex(FACADE_TINTS[block]).multiplyScalar(0.9 + hashRnd(b.seed, 133) * 0.18);
      const dens = b.dens || 1;
      const scale = (DENS_INFO[dens] || DENS_INFO[1]).scale;
      const [cx, cz] = cellToWorld(b.x, b.z);
      const jx = (hashRnd(b.seed, 1) - 0.5) * 0.5;
      const jz = (hashRnd(b.seed, 2) - 0.5) * 0.5;
      const rot = Math.floor(hashRnd(b.seed, 8) * 4) * (Math.PI / 2);
      dummy.position.set(cx + jx, 0.0, cz + jz);
      dummy.rotation.set(0, rot, 0);
      dummy.scale.setScalar(scale);
      dummy.updateMatrix();
      const targets = anim ? [] : null;
      for (const p of entry.parts) {
        if (p.n >= VARIANT_CAP) continue;
        const ii = p.n;
        p.wall.setMatrixAt(ii, dummy.matrix);
        p.wall.setColorAt(ii, ft);
        p.trim.setMatrixAt(ii, dummy.matrix);
        if (p.roof) p.roof.setMatrixAt(ii, dummy.matrix);
        p.n++;
        if (targets) targets.push({ e: p, i: ii });
      }
      if (anim) animNew.push({ bi: k, targets, px: cx + jx, pz: cz + jz, rot, scale, from: anim.from, dur: anim.dur, t0: performance.now() });
      bTops[k] = entry.h * scale + 2.2;
      // 夜景：高层楼顶红色航空障碍灯 + 商业楼底层暖光橱窗 + 屋顶霓虹广告牌
      if (b.type !== 3 && (b.level >= 3 || (dens === 3 && b.level >= 2)) && blinkN < MAX_BLINK) {
        dummy.position.set(cx + jx, entry.h * scale + 2.7, cz + jz);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        blinkMesh.setMatrixAt(blinkN++, dummy.matrix);
      }
      if (b.type === 2 && !entry.sign && glowN + 2 <= MAX_GLOW) {
        const gw = entry.w * 0.74 * scale, gh = 1.15, gd = 0.12;
        for (const sgn of [1, -1]) {
          dummy.position.set(cx + jx, 1.78, cz + jz);
          dummy.rotation.set(0, rot, 0);
          dummy.scale.set(gw, gh, gd);
          dummy.updateMatrix();
          dummy.translateZ(sgn * ((entry.d * scale) / 2 + 0.07));
          dummy.updateMatrix();
          glowMesh.setMatrixAt(glowN++, dummy.matrix);
        }
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(1, 1, 1);
      }
      if (entry.sign && neonN < MAX_NEON) {
        dummy.position.set(cx + jx, 0, cz + jz);
        dummy.rotation.set(0, rot, 0);
        dummy.scale.set(entry.sign.w * scale, entry.sign.h * scale, 0.09);
        dummy.updateMatrix();
        dummy.translateY(entry.sign.y * scale);
        dummy.translateZ(entry.sign.z * scale);
        dummy.updateMatrix();
        neonMesh.setMatrixAt(neonN, dummy.matrix);
        neonMesh.setColorAt(neonN, tmpColor.setHex(b.type === 4 ? 0x2fb6a8 : NEON_COLORS[(hashRnd(b.seed, 77) * NEON_COLORS.length) | 0]));
        neonN++;
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(1, 1, 1);
      }
      if (padN < MAX_PADS) {
        dummy.position.set(cx + jx, 0.03, cz + jz);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set((entry.w + 1.1) * scale, 1, (entry.d + 1.1) * scale);
        dummy.updateMatrix();
        padMesh.setMatrixAt(padN++, dummy.matrix);
      }
      // v5.0：屋顶设施差异化——水塔 / 空调外机 / 天线，每栋按种子随机，远看也不再是复制粘贴
      if (roofPropN < MAX_ROOFPROP && entry.h >= 3) {
        const topY = entry.h * scale;
        const rk = Math.floor(hashRnd(b.seed, 131) * 3);
        dummy.rotation.set(0, rot, 0);
        const ox = (hashRnd(b.seed, 132) - 0.5) * entry.w * 0.42 * scale;
        const oz = (hashRnd(b.seed, 134) - 0.5) * entry.d * 0.42 * scale;
        if (rk === 0) {
          // 屋顶水塔
          dummy.position.set(cx + jx + ox, topY + 0.85 * scale, cz + jz + oz);
          dummy.scale.set(1.15 * scale, 1.7 * scale, 1.15 * scale);
          dummy.updateMatrix();
          roofPropMesh.setMatrixAt(roofPropN, dummy.matrix);
          roofPropMesh.setColorAt(roofPropN, tmpColor.setHex(0xa8785a));
          roofPropN++;
        } else if (rk === 1) {
          // 空调外机 2 台
          for (let q = 0; q < 2 && roofPropN < MAX_ROOFPROP; q++) {
            dummy.position.set(cx + jx + ox + (q ? 1.1 : -0.6) * scale, topY + 0.35 * scale, cz + jz + oz + (q ? -0.4 : 0.3) * scale);
            dummy.scale.set(0.9 * scale, 0.7 * scale, 0.7 * scale);
            dummy.updateMatrix();
            roofPropMesh.setMatrixAt(roofPropN, dummy.matrix);
            roofPropMesh.setColorAt(roofPropN, tmpColor.setHex(0xb9bec2));
            roofPropN++;
          }
        } else {
          // 通信天线
          dummy.position.set(cx + jx + ox, topY + 1.6 * scale, cz + jz + oz);
          dummy.scale.set(0.14 * scale, 3.2 * scale, 0.14 * scale);
          dummy.updateMatrix();
          roofPropMesh.setMatrixAt(roofPropN, dummy.matrix);
          roofPropMesh.setColorAt(roofPropN, tmpColor.setHex(0x6d7378));
          roofPropN++;
        }
        dummy.rotation.set(0, 0, 0);
      }
    }
    // 厂站 / 设施脚下的大块水泥地
    dummy.rotation.set(0, 0, 0);
    for (const p of (s.plants || [])) {
      if (padN >= MAX_PADS) break;
      const [cx, cz] = cellToWorld(p.x, p.z);
      dummy.position.set(cx, 0.04, cz);
      dummy.scale.set(8.8, 1, 8.8);
      dummy.updateMatrix();
      padMesh.setMatrixAt(padN++, dummy.matrix);
    }
    for (const e of entries) {
      e.wall.count = e.n;
      e.trim.count = e.n;
      e.wall.instanceMatrix.needsUpdate = true;
      if (e.wall.instanceColor) e.wall.instanceColor.needsUpdate = true;
      e.trim.instanceMatrix.needsUpdate = true;
      if (e.roof) { e.roof.count = e.n; e.roof.instanceMatrix.needsUpdate = true; }
    }
    padMesh.count = padN;
    padMesh.instanceMatrix.needsUpdate = true;
    roofPropMesh.count = roofPropN; roofPropMesh.instanceMatrix.needsUpdate = true;
    if (roofPropMesh.instanceColor) roofPropMesh.instanceColor.needsUpdate = true;
    blinkMesh.count = blinkN; blinkMesh.instanceMatrix.needsUpdate = true;
    glowMesh.count = glowN; glowMesh.instanceMatrix.needsUpdate = true;
    neonMesh.count = neonN; neonMesh.instanceMatrix.needsUpdate = true;
    if (neonMesh.instanceColor) neonMesh.instanceColor.needsUpdate = true;
    dummy.rotation.set(0, 0, 0);
    dummy.scale.set(1, 1, 1);
    // v2.7：被拆 / 被烧毁的建筑 → 原地扬尘；新增 / 升级的建筑 → 排队播放生长弹跳
    // v2.9：减少动画（prefers-reduced-motion 或手动开启）：跳过扬尘 / 长楼弹跳，新建筑直接落位
    if (prevMap.size && !isLoadLike && !reducedMotion) {
      let removed = 0;
      for (const key of prevMap.keys()) if (!nextMap.has(key)) {
        removed++;
        if (removed <= 48) {
          const ci = key.indexOf(',');
          const [wx, wz] = cellToWorld(Number(key.slice(0, ci)), Number(key.slice(ci + 1)));
          spawnDust(wx, wz, 9, 22);
        }
      }
    }
    bPrev.clear();
    for (const [key, lv] of nextMap) bPrev.set(key, lv);
    bAnim.length = 0;
    if (!reducedMotion) for (const a of animNew) if (a.targets && a.targets.length) bAnim.push(a);
    updateBuildingAnims();
  }

  // ---------------- 公共设施摆放 ----------------
  const PLANT_DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  function syncUtilities(s) {
    for (const sp of Object.keys(utilMeshes)) utilMeshes[sp].count = 0;
    const counts = {};
    for (const p of (s.plants || [])) {
      const mesh = utilMeshes[p.spec];
      const spec = PLANT_SPECS[p.spec];
      if (!mesh || !spec) continue;
      const [cx, cz] = cellToWorld(p.x, p.z);
      // 朝向：取水/排污类设施正面朝最近的河面 / 湖面（v2.1），其余正面朝旁边的道路
      let fx = 0, fz = 1;
      if (spec.needRiver) {
        let best = 1e9;
        for (let dz = -4; dz <= 4; dz++) {
          for (let dx = -4; dx <= 4; dx++) {
            if (!dx && !dz) continue;
            if (!isWaterCell(p.x + dx, p.z + dz)) continue;
            const d2 = dx * dx + dz * dz;
            if (d2 < best) { best = d2; fx = dx; fz = dz; }
          }
        }
        if (best === 1e9) { fx = riverCenter(cz) > cx ? 1 : -1; fz = 0; }
      } else {
        for (const [dx, dz] of PLANT_DIRS) {
          const nx = p.x + dx, nz = p.z + dz;
          if (inBounds(nx, nz) && isGroundType(s.roads[idx(nx, nz)])) { fx = dx; fz = dz; break; }
        }
      }
      dummy.position.set(cx, 0, cz);
      dummy.rotation.set(0, Math.atan2(fx, fz), 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      const c = counts[p.spec] || 0;
      if (c < MAX_PLANTS) { mesh.setMatrixAt(c, dummy.matrix); counts[p.spec] = c + 1; }
    }
    for (const sp of Object.keys(utilMeshes)) {
      const m = utilMeshes[sp];
      m.count = counts[sp] || 0;
      m.instanceMatrix.needsUpdate = true;
    }
    // 公交站牌：公交总站/枢纽覆盖到的地面道路旁，每隔约 6 格立一块蓝色站牌
    let bsN = 0;
    const busNet = s._net && s._net.bus;
    if (busNet) {
      for (let z = 0; z < N && bsN < MAX_BUSSTOP; z++) {
        for (let x = 0; x < N && bsN < MAX_BUSSTOP; x++) {
          const i = idx(x, z);
          if (!busNet[i] || !isGroundType(s.roads[i])) continue;
          if (hashRnd(i, 4242) > 0.16) continue;
          const [wx, wz] = cellToWorld(x, z);
          const side = ((x + z) & 1) === 0 ? 1 : -1;
          dummy.position.set(wx + side * 4.35, 0, wz + 0.5);
          dummy.rotation.set(0, side > 0 ? -Math.PI / 2 : Math.PI / 2, 0);
          dummy.scale.set(1, 1, 1);
          dummy.updateMatrix();
          busStopMesh.setMatrixAt(bsN++, dummy.matrix);
        }
      }
    }
    busStopMesh.count = bsN;
    busStopMesh.instanceMatrix.needsUpdate = true;
    dummy.rotation.set(0, 0, 0);
  }

  // ---------------- 缺电/缺水/缺污水/缺垃圾 提示图标 ----------------
  function updateIcons(s, t) {
    const counts = { power: 0, water: 0, sewage: 0, garbage: 0 };
    tmpRight.setFromMatrixColumn(camera.matrixWorld, 0);
    tmpRight.y = 0;
    if (tmpRight.lengthSq() < 1e-6) tmpRight.set(1, 0, 0);
    tmpRight.normalize();
    const rx = tmpRight.x, rz = tmpRight.z;
    const bs = s.buildings;
    for (let k = 0; k < bs.length; k++) {
      const b = bs[k];
      const miss = [];
      if (b.powered === false) miss.push('power');
      if (b.watered === false) miss.push('water');
      if (b.sewered === false) miss.push('sewage');
      if (b.garbage === false) miss.push('garbage');
      if (!miss.length) continue;
      const [wx, wz] = cellToWorld(b.x, b.z);
      const top = (bTops[k] || 10) + Math.sin(t * 3 + k) * 0.35;
      const sc = miss.length > 2 ? 0.8 : 1;
      for (let j = 0; j < miss.length; j++) {
        const kind = miss[j];
        const m = iconMeshes[kind];
        const c = counts[kind];
        if (c >= MAX_ICONS) continue;
        const off = (j - (miss.length - 1) / 2) * 2.0;
        dummy.position.set(wx + rx * off, top, wz + rz * off);
        dummy.quaternion.copy(camera.quaternion);
        dummy.scale.setScalar(sc);
        dummy.updateMatrix();
        m.setMatrixAt(c, dummy.matrix);
        counts[kind] = c + 1;
      }
    }
    for (const kind of iconKinds) {
      const m = iconMeshes[kind];
      m.count = counts[kind];
      m.instanceMatrix.needsUpdate = true;
    }
  }

  // ---------------- 树木 ----------------
  function syncTrees(s) {
    dummy.rotation.set(0, 0, 0);
    treeSeeds.length = 0; pineSeeds.length = 0;
    let nT = 0, nP = 0, nPalm = 0, nCac = 0, nReed = 0;
    // v2.2：500×500 大地图，树木改为「全图均匀抽样」放置：步长 100003 为素数且与 250000 互素，
    // (k * STRIDE) % N² 恰好遍历全部格子一次 —— 树木均匀散布在整张 4000 单位的地图上，而不是挤在最北边几行。
    const TOT = N * N, STRIDE = 100003;
    const TM = terrainMap();
    // v6.2：植被按地图生态分布——成簇生长、近水更密（杨柳/芦苇带），各图针叶比例与总密度不同
    const mapN = getActiveMapId();
    const densK = mapN === 'archipelago' ? 0.74 : mapN === 'canyon' ? 0.56 : mapN === 'basin' ? 1.28 : mapN === 'delta' ? 1.12 : mapN === 'coast' ? 0.92 : 1.0;
    const pineP = mapN === 'canyon' ? 0.14 : mapN === 'archipelago' ? 0.18 : mapN === 'basin' ? 0.66 : mapN === 'delta' ? 0.24 : 0.38;
    for (let k = 0; k < TOT && nT + nP + nPalm + nCac + nReed < MAXTREES; k++) {
      const i = (k * STRIDE) % TOT;
      if (s.roads[i] || s.zones[i] || s.bGrid[i] >= 0) continue;
      if (TM.depth[i] > 0.0) continue; // 河岸、湖岸和水中不长树
      const x = i % N, z = (i / N) | 0;
      const [wx, wz] = cellToWorld(x, z);
      // v2.1：丘陵上树木更密（形成山林），平地保持稀疏散树
      const onHill = TM.hill[i] > 0.8;
      const rPick = hashRnd(i, 777);
      const cl = Math.sin(wx * 0.013 + 1.7) * Math.sin(wz * 0.011 + 0.6) + 0.5 * Math.sin((wx + wz) * 0.031);
      const cluster = 0.5 + 0.5 * clamp(cl * 0.62, -1, 1);
      const nearWater = waterDepth(wx + 11, wz) > 0.03 || waterDepth(wx - 11, wz) > 0.03 || waterDepth(wx, wz + 11) > 0.03 || waterDepth(wx, wz - 11) > 0.03;
      let rate = (onHill ? 0.25 : 0.055) * densK * (0.45 + 0.95 * cluster);
      if (nearWater && !onHill) rate = Math.max(rate, 0.16 * densK);
      if (rPick > rate) continue;
      const ox = (hashRnd(i, 778) - 0.5) * 5.4, oz = (hashRnd(i, 779) - 0.5) * 5.4;
      const hSeed = hashRnd(i, 784);
      let sc = 0.72 + hashRnd(i, 780) * 0.7;
      if (mapN === 'canyon') sc *= 0.62; // 峡谷：低矮灌木为主
      const coastal = mapN === 'coast' || mapN === 'archipelago';
      const kindR = hashRnd(i, 785);
      let kind = 'leaf';
      if (coastal && hashRnd(i, 786) < (nearWater ? 0.62 : 0.22)) { kind = 'palm'; sc *= 1.12; }
      else if (mapN === 'canyon' && kindR < 0.46) { kind = 'cactus'; sc *= 0.95; }
      else if (nearWater && !onHill && mapN !== 'archipelago' && kindR < 0.42) { kind = 'reed'; sc *= 0.9; }
      else if (!nearWater && hashRnd(i, 783) < pineP) kind = 'pine';
      dummy.position.set(wx + ox, terrainY(wx + ox, wz + oz), wz + oz);
      dummy.rotation.set(0, hashRnd(i, 781) * Math.PI * 2, 0);
      dummy.scale.set(sc, sc * (0.85 + hashRnd(i, 782) * 0.4), sc);
      dummy.updateMatrix();
      const tint = TREE_TINTS[Math.floor(hSeed * TREE_TINTS.length) % TREE_TINTS.length];
      if (kind === 'palm') {
        palmMesh.setMatrixAt(nPalm++, dummy.matrix);
      } else if (kind === 'cactus') {
        cactusMesh.setMatrixAt(nCac++, dummy.matrix);
      } else if (kind === 'reed') {
        reedMesh.setMatrixAt(nReed++, dummy.matrix);
      } else if (kind === 'pine') {
        pineMesh.setMatrixAt(nP, dummy.matrix);
        const pm = seasonMul('pine', curSeasonKey, hSeed);
        tmpColor.setHex(tint).lerp(WHITE_COL, 0.35);
        tmpColor.r *= pm[0]; tmpColor.g *= pm[1]; tmpColor.b *= pm[2];
        pineMesh.setColorAt(nP, tmpColor);
        pineSeeds[nP] = hSeed;
        nP++;
      } else {
        treeMesh.setMatrixAt(nT, dummy.matrix);
        const lm = seasonMul('leaf', curSeasonKey, hSeed);
        tmpColor.setHex(tint);
        tmpColor.r *= lm[0]; tmpColor.g *= lm[1]; tmpColor.b *= lm[2];
        treeMesh.setColorAt(nT, tmpColor);
        treeSeeds[nT] = hSeed;
        nT++;
      }
    }
    treeSeeds.length = nT; pineSeeds.length = nP;
    treeMesh.count = nT; treeMesh.instanceMatrix.needsUpdate = true;
    if (treeMesh.instanceColor) treeMesh.instanceColor.needsUpdate = true;
    pineMesh.count = nP; pineMesh.instanceMatrix.needsUpdate = true;
    if (pineMesh.instanceColor) pineMesh.instanceColor.needsUpdate = true;
    palmMesh.count = nPalm; palmMesh.instanceMatrix.needsUpdate = true;
    cactusMesh.count = nCac; cactusMesh.instanceMatrix.needsUpdate = true;
    reedMesh.count = nReed; reedMesh.instanceMatrix.needsUpdate = true;
    dummy.rotation.set(0, 0, 0);
  }

  // ---------------- 车辆 ----------------
  const isGroundT = (t) => isGroundType(t);
  function oneWayDir(s, x, z) {
    // 单行道方向：横向优先向东，否则向南（保证整条直路箭头一致）
    const has = (dx, dz) => inBounds(x + dx, z + dz) && s.roads[idx(x + dx, z + dz)] > 0;
    if (has(1, 0) || has(-1, 0)) return [1, 0];
    if (has(0, 1) || has(0, -1)) return [0, 1];
    return [1, 0];
  }
  function canEnter(s, nx, nz, dx, dz) {
    if (!inBounds(nx, nz)) return false;
    const t = s.roads[idx(nx, nz)];
    if (t === 0 || isPathType(t)) return false;
    if (isOneWayType(t)) { const d = oneWayDir(s, nx, nz); if (d[0] !== dx || d[1] !== dz) return false; }
    return true;
  }
  function carY(s, x, z) {
    const i = idx(x, z);
    // v2.3：立交跨线格（高架下有地面路）默认按地面高度行驶
    return isElevType(s.roads[i]) && !(s.under && s.under[i]) ? ELEVATED_Y : 0.3;
  }

  // 车辆沿边（fx→tx）在参数 t 处的高度：高架自动匝道（半格下坡）、隧道洞门（洞内下沉）平滑过渡
  function edgeY(s, fx, fz, tx, tz, t) {
    const ai = idx(fx, fz), bi = idx(tx, tz);
    const a = s.roads[ai], b = s.roads[bi];
    const un = s.under || {};
    const aRaw = isElevType(a), bRaw = isElevType(b);
    // 立交跨线格：如果对面是纯高架则按高架走，否则按地面走（地面车流从桥下直穿）
    const aE = aRaw && (!un[ai] || bRaw), bE = bRaw && (!un[bi] || aRaw);
    const aT = isTunnelType(a), bT = isTunnelType(b);
    if (aE && bE) return ELEVATED_Y;
    if (aE && !bE) { const k = Math.min(1, t * 2); return ELEVATED_Y + (0.3 - ELEVATED_Y) * k; }
    if (!aE && bE) { const k = Math.max(0, t * 2 - 1); return 0.3 + (ELEVATED_Y - 0.3) * k; }
    if (aT && bT) return TUNNEL_Y;
    if (!aT && bT) { const k = Math.max(0, Math.min(1, (t - 0.5) / 0.25)); return 0.3 + (TUNNEL_Y - 0.3) * k; }
    if (aT && !bT) { const k = Math.max(0, Math.min(1, (t - 0.4) / 0.2)); return TUNNEL_Y + (0.3 - TUNNEL_Y) * k; }
    return 0.3;
  }

  // ---------------- A* 寻路（v1.6）：车辆按「目的地 + 路段车速 + 实时拥堵」走最短路径 ----------------
  const N2P = N * N;
  const pG = new Float32Array(N2P);
  const pFrom = new Int32Array(N2P);
  const pStamp = new Int32Array(N2P);
  const pDone = new Int32Array(N2P);
  let pCur = 0;
  const HEAP_CAP = Math.min(N2P * 6, 600000); // v2.2：25 万格地图上限封顶，避免 A* 堆预分配 ~24MB
  const heapI = new Int32Array(HEAP_CAP);
  const heapF = new Float32Array(HEAP_CAP);
  let heapN = 0;
  let pathBudget = 0; // 每帧允许的寻路次数（避免同帧大量重算卡顿）
  let astarCalls = 0, astarNull = 0, rerouteReq = 0, rerouteOk = 0, spawnCalls = 0, spawnNull = 0;
  function heapPush(ni, f) {
    let k = heapN++;
    if (k >= HEAP_CAP) { heapN--; return; }
    heapI[k] = ni; heapF[k] = f;
    while (k > 0) {
      const p = (k - 1) >> 1;
      if (heapF[p] <= heapF[k]) break;
      const ti = heapI[p], tf = heapF[p]; heapI[p] = heapI[k]; heapF[p] = heapF[k]; heapI[k] = ti; heapF[k] = tf;
      k = p;
    }
  }
  function heapPop() {
    const top = heapI[0];
    heapN--;
    if (heapN > 0) {
      heapI[0] = heapI[heapN]; heapF[0] = heapF[heapN];
      let k = 0;
      for (;;) {
        const l = k * 2 + 1, r = l + 1;
        let m = k;
        if (l < heapN && heapF[l] < heapF[m]) m = l;
        if (r < heapN && heapF[r] < heapF[m]) m = r;
        if (m === k) break;
        const ti = heapI[m], tf = heapF[m]; heapI[m] = heapI[k]; heapF[m] = heapF[k]; heapI[k] = ti; heapF[k] = tf;
        k = m;
      }
    }
    return top;
  }
  function aStar(s, start, goal) {
    astarCalls++;
    if (start === goal) return [start];
    const R = s.roads, tr = s.traffic;
    pCur++;
    heapN = 0;
    const gx = goal % N, gz = (goal / N) | 0;
    const hfn = (i) => Math.abs((i % N) - gx) + Math.abs(((i / N) | 0) - gz);
    pG[start] = 0; pFrom[start] = -1; pStamp[start] = pCur;
    heapPush(start, hfn(start));
    let iter = 0;
    while (heapN > 0 && iter++ < 30000) {
      const u = heapPop();
      if (pDone[u] === pCur) continue;
      pDone[u] = pCur;
      if (u === goal) {
        const out = [];
        for (let c = u; c !== -1; c = pFrom[c]) out.push(c);
        out.reverse();
        return out;
      }
      const ux = u % N, uz = (u / N) | 0;
      const gu = pG[u];
      const ut = R[u];
      const forced = isOneWayType(ut) ? oneWayDir(s, ux, uz) : null;
      for (const [dx, dz] of DIRS4) {
        const nx = ux + dx, nz = uz + dz;
        if (!inBounds(nx, nz)) continue;
        if (forced && (dx !== forced[0] || dz !== forced[1])) continue;
        const ni = nz * N + nx;
        if (pDone[ni] === pCur) continue;
        const nt = R[ni];
        if (!nt) continue;
        if (!canEnter(s, nx, nz, dx, dz)) continue;
        const nd = ROAD_INFO[nt];
        const speed = nd ? nd.speed : 1;
        const load = tr ? Math.min(1.9, tr[ni] || 0) : 0;
        // 代价：越慢 / 越堵的路代价越高 → 拥堵时车辆会绕行其他道路
        const cost = (1 / speed) * (1 + 0.95 * load);
        const ng = gu + cost;
        if (pStamp[ni] !== pCur || ng < pG[ni]) {
          pG[ni] = ng; pFrom[ni] = u; pStamp[ni] = pCur;
          heapPush(ni, ng + hfn(ni) * 0.6); // 加权 A*（0.6 启发式）：快且基本最优
        }
      }
    }
    astarNull++;
    return null;
  }
  // ============ v3.0：人车「真实出行」——只从真实有人住 / 有岗位的建筑出发 ============
  // 住宅（按入住率加权）→ 岗位建筑（早高峰）/ 商业·办公·公园（平峰购物休闲）/ 回家（晚高峰）；
  // 没有通电通水的空楼不产生出行；没有任何建筑时路修得再多也不会凭空出现人和车。
  let tripCells = [];   // 所有临地面道路的建筑旁道路格（兼容旧引用）
  let tripHome = { cells: [], acc: new Float64Array(0), total: 0 };
  let tripWork = { cells: [], acc: new Float64Array(0), total: 0 };
  let tripShop = { cells: [], acc: new Float64Array(0), total: 0 };   // 商业 / 办公（白天购物办事 + 公园）
  let tripLeisure = { cells: [], acc: new Float64Array(0), total: 0 }; // 晚间休闲：商业 + 公园 + 地标
  let tripSig = '';
  let tripCheckT = -1000;
  function mkPool(items) {
    const cells = [];
    const acc = new Float64Array(items.length);
    let total = 0;
    for (let i = 0; i < items.length; i++) {
      if (items[i].w <= 0) continue;
      total += items[i].w;
      cells.push(items[i].cell);
      acc[cells.length - 1] = total;
    }
    return { cells, acc, total };
  }
  function pickPool(pool) {
    if (!pool || pool.total <= 0 || !pool.cells.length) return -1;
    const r = Math.random() * pool.total;
    let lo = 0, hi = pool.cells.length - 1;
    while (lo < hi) { const m = (lo + hi) >> 1; if (pool.acc[m] < r) lo = m + 1; else hi = m; }
    return pool.cells[lo];
  }
  function tripRoadOf(s, b) {
    const R = s.roads;
    for (const [dx, dz] of DIRS4) {
      const nx = b.x + dx, nz = b.z + dz;
      if (inBounds(nx, nz) && isGroundType(R[idx(nx, nz)])) return idx(nx, nz);
    }
    return -1;
  }
  function rebuildTripCells(s, force) {
    const nowT = performance.now();
    if (!force && nowT - tripCheckT < 420) return;
    tripCheckT = nowT;
    const bs = s.buildings || [];
    let sig = bs.length + ':' + s.roadCount + ':' + ((s.plants && s.plants.length) || 0);
    for (let i = 0; i < bs.length; i++) { const b = bs[i]; sig += ',' + b.level + (b.powered && b.watered ? 1 : 0); }
    if (!force && sig === tripSig) return;
    tripSig = sig;
    const st = s.stats || {};
    const occR = st.resCap > 0 ? clamp((s.pop || 0) / st.resCap, 0.06, 1) : 0.55;
    const occJ = st.jobCap > 0 ? clamp((s.jobsFilled || 0) / st.jobCap, 0.06, 1) : 0.55;
    const homes = [], works = [], shops = [], leis = [];
    tripCells = [];
    for (let i = 0; i < bs.length; i++) {
      const b = bs[i];
      if (!b) continue;
      const cell = tripRoadOf(s, b);
      if (cell < 0) continue;
      tripCells.push(cell);
      const cap = computeCap(b.type, b.level, b.dens === undefined ? 1 : b.dens);
      if (cap <= 0) continue;
      const ok = !!(b.powered && b.watered);
      if (b.type === ZONE_R) {
        if (ok) homes.push({ cell, w: cap * occR });
      } else {
        if (ok) {
          works.push({ cell, w: cap * occJ });
          if (b.type === ZONE_C || b.type === ZONE_O) shops.push({ cell, w: cap * (0.35 + 0.65 * occJ) });
        }
        if (b.type === ZONE_C || b.type === ZONE_O) leis.push({ cell, w: cap * (ok ? occJ : 0.35) });
      }
    }
    // 公园 / 地标：傍晚与周末的散步休闲去处
    for (const p of (s.plants || [])) {
      const sp = PLANT_SPECS[p.spec];
      if (!sp || (sp.kind !== 'park' && sp.kind !== 'landmark')) continue;
      let c = -1;
      for (const [dx, dz] of DIRS4) {
        const nx = p.x + dx, nz = p.z + dz;
        if (inBounds(nx, nz) && isGroundType(s.roads[idx(nx, nz)])) { c = idx(nx, nz); break; }
      }
      if (c < 0) continue;
      const w = sp.kind === 'landmark' ? (sp.tourism || 60) * 2.4 : 150;
      leis.push({ cell: c, w });
      shops.push({ cell: c, w: w * 0.55 });
    }
    tripHome = mkPool(homes);
    tripWork = mkPool(works);
    tripShop = mkPool(shops);
    tripLeisure = mkPool(leis);
  }
  function pickGoal(s) {
    rebuildTripCells(s);
    if (!tripCells.length) return -1;
    return tripCells[(Math.random() * tripCells.length) | 0];
  }
  // 当前时段出行模式（早高峰上班 / 晚高峰回家 / 白天购物办事 / 晚间休闲 / 深夜极少）
  function travelMode(s) {
    rebuildTripCells(s);
    const h = hourOf(s);
    const hasHome = tripHome.total > 0, hasWork = tripWork.total > 0;
    if (h >= 6.2 && h < 9.8 && hasHome) return { dir: 'toWork', act: 1.0, carShare: 1.0, h };
    if (h >= 16.6 && h < 19.8 && hasHome) return { dir: 'toHome', act: 0.95, carShare: 1.0, h };
    if (h >= 19.8 && h < 22.5) return { dir: 'leisure', act: 0.58, carShare: 0.5, h };
    if (h >= 9.8 && h < 16.6) return { dir: 'day', act: 0.78, carShare: 0.78, h };
    return { dir: 'night', act: 0.09, carShare: 0.14, h };
  }
  // 按当前时段挑一对「起点 → 终点」道路格；没有真实出行源就返回 null
  function pickTripPair(s, mode, bus) {
    let op, dp;
    if (mode.dir === 'toWork') {
      op = bus ? (tripHome.total ? tripHome : tripWork) : (tripHome.total ? tripHome : tripWork);
      dp = tripWork.total ? tripWork : (tripShop.total ? tripShop : tripHome);
    } else if (mode.dir === 'toHome') {
      op = tripWork.total ? tripWork : tripHome;
      dp = tripHome.total ? tripHome : tripWork;
    } else if (mode.dir === 'leisure') {
      op = tripHome.total ? tripHome : tripWork;
      dp = tripLeisure.total ? tripLeisure : (tripShop.total ? tripShop : tripHome);
    } else if (mode.dir === 'day') {
      op = (tripWork.total && Math.random() < 0.45) ? tripWork : (tripHome.total ? tripHome : tripWork);
      dp = tripShop.total ? tripShop : (tripLeisure.total ? tripLeisure : tripWork);
    } else {
      op = (tripWork.total && Math.random() < 0.5) ? tripWork : tripHome;
      dp = tripShop.total ? tripShop : tripHome;
    }
    if (!op.total || !dp.total) return null;
    let oi = pickPool(op), gi = pickPool(dp);
    if (oi < 0 || gi < 0) return null;
    for (let a = 0; a < 4 && gi === oi; a++) gi = pickPool(dp);
    if (gi === oi) return null;
    return { oi, gi };
  }
  function safeSpawnBusy(x, z, dx, dz, lo, hi) {
    for (let att = 0; att < 8; att++) {
      const t = lo + Math.random() * (hi - lo);
      let ok = true;
      for (let k = 0; k < cars.length; k++) {
        const o = cars[k];
        if (o.fx === x && o.fz === z && o.tx === x + dx && o.tz === z + dz && Math.abs(o.t - t) < 0.85) { ok = false; break; }
      }
      if (ok) return t;
    }
    return -1;
  }

  // 新车出生位置：避开同一车道已有车辆（避免一刷出来就叠在别的车上）
  function safeSpawnT(x, z, dx, dz) {
    for (let att = 0; att < 8; att++) {
      const t = Math.random();
      let ok = true;
      for (let k = 0; k < cars.length; k++) {
        const o = cars[k];
        if (o.fx === x && o.fz === z && o.tx === x + dx && o.tz === z + dz && Math.abs(o.t - t) < 0.85) { ok = false; break; }
      }
      if (ok) return t;
    }
    return -1;
  }

  let spawnCounter = 0;
  // v3.0：车辆从「出发地建筑旁的道路格」驶出（刚出来时车头靠近楼门口，带出生缩放动画），
  // 沿 A* 路径到达目的地建筑旁后进入楼内 / 路边停车消失；目的地由时段决定（上班 / 下班回家 / 购物 / 休闲）。
  function spawnCar(s, bus) {
    spawnCounter++;
    const mode = travelMode(s);
    const pair = pickTripPair(s, mode, bus);
    if (!pair) return null;
    const { oi, gi } = pair;
    const x = oi % N, z = (oi / N) | 0;
    const path = aStar(s, oi, gi);
    spawnCalls++; if (!(path && path.length >= 2)) spawnNull++;
    if (!(path && path.length >= 2)) return null;
    const n1 = path[1];
    const dx = (n1 % N) - x, dz = ((n1 / N) | 0) - z;
    const t0 = safeSpawnBusy(x, z, dx, dz, 0.02, 0.22);
    if (t0 < 0) return null;
    if (bus) {
      if (s) { const est = Math.max(1, path.length * 0.2); s.commuteAvgMin = s.commuteAvgMin ? +(s.commuteAvgMin * 0.92 + est * 0.08).toFixed(1) : +est.toFixed(1); }
      return {
        fx: x, fz: z, tx: x + dx, tz: z + dz, t: t0,
        v: 0.42 + Math.random() * 0.1,
        color: BUS_COLORS[(Math.random() * BUS_COLORS.length) | 0],
        sx: 1, sl: 1, sh: 1, bus: true,
        path, pi: 1, goal: gi, origin: oi, born: 0, trip: mode.dir,
      };
    }
    if (s) { const est = Math.max(1, path.length * 0.21 * (1 + Math.min(1, (s.congestionBase || 0) * 1.6))); s.commuteAvgMin = s.commuteAvgMin ? +(s.commuteAvgMin * 0.92 + est * 0.08).toFixed(1) : +est.toFixed(1); }
    return {
      fx: x, fz: z, tx: x + dx, tz: z + dz, t: t0,
      v: 0.5 + Math.random() * 0.45,
      color: CAR_COLORS[(Math.random() * CAR_COLORS.length) | 0],
      sx: 0.93 + Math.random() * 0.14,
      sl: 0.86 + Math.random() * 0.32,
      sh: 0.92 + Math.random() * 0.2,
      path, pi: 1, goal: gi, origin: oi, born: 0, trip: mode.dir,
    };
  }

  // ============ v1.8：服务车辆出勤 ============
  function serveRoadCell(s, p) {
    for (const [dx, dz] of DIRS4) {
      const nx = p.x + dx, nz = p.z + dz;
      if (inBounds(nx, nz) && isGroundType(s.roads[idx(nx, nz)])) return idx(nx, nz);
    }
    return -1;
  }
  function spawnService(s, kind) {
    const def = SERVE_DEF[kind];
    const plants = (s.plants || []).filter((p) => { const sp = PLANT_SPECS[p.spec]; return sp && sp.kind === def.plantKind; });
    if (!plants.length || !(s.buildings || []).length) return false;
    let home = -1;
    for (let att = 0; att < 6 && home < 0; att++) home = serveRoadCell(s, plants[(Math.random() * plants.length) | 0]);
    if (home < 0) return false;
    const prop = kind === 1 ? 'covFire' : kind === 2 ? 'covHealth' : kind === 3 ? 'garbage' : 'covPolice';
    const bs = s.buildings;
    let goal = -1;
    for (let att = 0; att < 14 && goal < 0; att++) {
      const b = bs[(Math.random() * bs.length) | 0];
      if (!b || !b[prop]) continue;
      for (const [dx, dz] of DIRS4) {
        const nx = b.x + dx, nz = b.z + dz;
        if (inBounds(nx, nz) && isGroundType(s.roads[idx(nx, nz)])) { if (idx(nx, nz) !== home) goal = idx(nx, nz); break; }
      }
    }
    if (goal < 0) return false;
    const path = aStar(s, home, goal);
    if (!path || path.length < 2) return false;
    const n1 = path[1];
    const fx = home % N, fz = (home / N) | 0, tx = n1 % N, tz = (n1 / N) | 0;
    if (!canEnter(s, tx, tz, tx - fx, tz - fz)) return false;
    serves.push({ kind, home, goal, path, pi: 1, fx, fz, tx, tz, t: 0.15 + Math.random() * 0.5, phase: 'out', wait: 0, v: 0.5 + Math.random() * 0.1, gone: false });
    serveStats.dispatched++;
    return true;
  }
  function updateServices(dt, s) {
    const mult = s.paused ? 0 : Math.min(s.speed, 2.5);
    serveTimer -= Math.max(dt || 0.016, 0.016);
    if (serveTimer <= 0 && s.plants && s.buildings && s.buildings.length) {
      serveTimer = 1.0 + Math.random() * 0.9;
      if (serves.length < MAX_SERVE_ACTIVE) {
        const kinds = [1, 2, 3, 4].filter((k) => (s.plants || []).some((p) => PLANT_SPECS[p.spec] && PLANT_SPECS[p.spec].kind === SERVE_DEF[k].plantKind));
        if (kinds.length) {
          const kind = kinds[(Math.random() * kinds.length) | 0];
          let cnt = 0; for (const sv of serves) if (sv.kind === kind && !sv.gone) cnt++;
          if (cnt < SERVE_CAP[kind]) spawnService(s, kind);
        }
      }
    }
    const tr = s.traffic;
    const beaconT = performance.now() / 1000;
    let k = 0;
    for (let i = 0; i < serves.length; i++) {
      const sv = serves[i];
      if (sv.gone) continue;
      const fi = idx(sv.fx, sv.fz), ti = idx(sv.tx, sv.tz);
      if (!inBounds(sv.tx, sv.tz) || !inBounds(sv.fx, sv.fz) || s.roads[fi] === 0 || s.roads[ti] === 0) continue;
      if (sv.phase === 'work') {
        sv.wait -= dt * mult;
        if (sv.wait <= 0) {
          const p = aStar(s, ti, sv.home);
          if (p && p.length >= 2) {
            const n1 = p[1]; const nx = n1 % N, nz = (n1 / N) | 0;
            if (canEnter(s, nx, nz, nx - sv.tx, nz - sv.tz)) { sv.fx = sv.tx; sv.fz = sv.tz; sv.tx = nx; sv.tz = nz; sv.t = 0; sv.path = p; sv.pi = 1; sv.phase = 'back'; }
            else sv.gone = true;
          } else sv.gone = true;
        }
      } else if (mult > 0) {
        const ri = ROAD_INFO[s.roads[fi]];
        const jam = tr ? jamOfLoad(tr[fi] || 0, rushCur) : 0;
        sv.t += dt * mult * sv.v * 1.15 * (ri ? ri.speed : 1) * (1 - 0.45 * jam);
        let hop = 0;
        while (sv.t >= 1 && hop++ < 3) {
          if (sv.path && sv.path[sv.pi] === ti && sv.pi + 1 < sv.path.length) {
            const ni = sv.path[sv.pi + 1]; const nx = ni % N, nz = (ni / N) | 0;
            if (!canEnter(s, nx, nz, nx - sv.tx, nz - sv.tz)) { sv.gone = true; break; }
            sv.pi++; sv.t -= 1; sv.fx = sv.tx; sv.fz = sv.tz; sv.tx = nx; sv.tz = nz;
          } else {
            sv.t = 0.999; // 停在当前格（到站 / 回到设施）
            if (sv.phase === 'out') { sv.phase = 'work'; sv.wait = 2.4 + Math.random() * 2.2; }
            else if (ti === sv.home) sv.gone = true;
            else {
              const p = aStar(s, ti, sv.home);
              if (p && p.length >= 2) {
                const n1 = p[1]; const nx = n1 % N, nz = (n1 / N) | 0;
                if (canEnter(s, nx, nz, nx - sv.tx, nz - sv.tz)) { sv.fx = sv.tx; sv.fz = sv.tz; sv.tx = nx; sv.tz = nz; sv.t = 0; sv.path = p; sv.pi = 1; sv.phase = 'back'; }
                else sv.gone = true;
              } else sv.gone = true;
            }
            break;
          }
        }
      }
      if (sv.gone) continue;
      const def = SERVE_DEF[sv.kind];
      const [ax, az] = cellToWorld(sv.fx, sv.fz);
      const [bx, bz] = cellToWorld(sv.tx, sv.tz);
      const hdx = bx - ax, hdz = bz - az, hl = Math.hypot(hdx, hdz) || 1;
      const lo = 1.08;
      dummy.position.set(ax + hdx * sv.t + (-hdz / hl) * lo, edgeY(s, sv.fx, sv.fz, sv.tx, sv.tz, sv.t) + 0.02, az + hdz * sv.t + (hdx / hl) * lo);
      dummy.rotation.set(0, Math.atan2(hdx, hdz), 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      if (k < MAXSERVE) {
        serveBodyMesh.setMatrixAt(k, dummy.matrix);
        serveDarkMesh.setMatrixAt(k, dummy.matrix);
        serveBeaconMesh.setMatrixAt(k, dummy.matrix);
        serveBodyMesh.setColorAt(k, tmpColor.setHex(def.color));
        const bl = sv.phase === 'work' ? 0.55 + 0.45 * Math.sin(beaconT * 13 + i) : 0.6 + 0.4 * Math.sin(beaconT * 8 + i);
        serveBeaconMesh.setColorAt(k, tmpColor.setHex(def.beacon).multiplyScalar(0.3 + 0.7 * Math.max(0, bl)));
        k++;
      }
    }
    if (serves.some((sv) => sv.gone)) serves = serves.filter((sv) => !sv.gone);
    serveStats.active = serves.length;
    serveBodyMesh.count = k; serveDarkMesh.count = k; serveBeaconMesh.count = k;
    serveBodyMesh.instanceMatrix.needsUpdate = true; serveDarkMesh.instanceMatrix.needsUpdate = true; serveBeaconMesh.instanceMatrix.needsUpdate = true;
    if (serveBodyMesh.instanceColor) serveBodyMesh.instanceColor.needsUpdate = true;
    if (serveBeaconMesh.instanceColor) serveBeaconMesh.instanceColor.needsUpdate = true;
    dummy.rotation.set(0, 0, 0);
  }

  // ============ v1.8：公交线路走线 / 站点 / 线路公交 ============
  function routeCellsBetween(s, a, b) {
    if (!inBounds(a[0], a[1]) || !inBounds(b[0], b[1])) return null;
    const ca = idx(a[0], a[1]), cb = idx(b[0], b[1]);
    if (!isGroundType(s.roads[ca]) || !isGroundType(s.roads[cb])) return null;
    const p = aStar(s, ca, cb);
    return p && p.length >= 2 ? p : null;
  }
  function rebuildBusRoutes(s) {
    if (!s) return;
    routeDraw = [];
    const routes = s.busRoutes || [];
    for (const r of routes) {
      const hex = r.color || 0x2e86ff;
      const col = new THREE.Color(hex);
      const segs = [];
      for (let i = 0; i < r.stops.length; i++) {
        const p = routeCellsBetween(s, r.stops[i], r.stops[(i + 1) % r.stops.length]);
        if (!p) continue;
        for (let q = 0; q + 1 < p.length; q++) segs.push([p[q], p[q + 1]]);
      }
      routeDraw.push({ r: col.r, g: col.g, b: col.b, hex, stops: r.stops, segs });
    }
    let dsegs = [];
    for (let i = 0; i + 1 < busDraft.length; i++) {
      const p = routeCellsBetween(s, busDraft[i], busDraft[i + 1]);
      if (p) for (let q = 0; q + 1 < p.length; q++) dsegs.push([p[q], p[q + 1]]);
    }
    draftDraw = { segs: dsegs, stops: busDraft };
    let n = 0;
    const put = (cells, r, g, b) => {
      for (const [ca, cb] of cells) {
        if (n >= MAX_ROUTE_PTS) break;
        const ax = ca % N, az = (ca / N) | 0, bx = cb % N, bz = (cb / N) | 0;
        const ya = isElevType(s.roads[ca]) ? ELEVATED_Y + 0.08 : 0.43, yb = isElevType(s.roads[cb]) ? ELEVATED_Y + 0.08 : 0.43;
        const o = n * 6;
        routeLinePos[o] = (ax + 0.5) * CELL - HALF; routeLinePos[o + 1] = ya; routeLinePos[o + 2] = (az + 0.5) * CELL - HALF;
        routeLinePos[o + 3] = (bx + 0.5) * CELL - HALF; routeLinePos[o + 4] = yb; routeLinePos[o + 5] = (bz + 0.5) * CELL - HALF;
        routeLineCol[o] = r; routeLineCol[o + 1] = g; routeLineCol[o + 2] = b; routeLineCol[o + 3] = r; routeLineCol[o + 4] = g; routeLineCol[o + 5] = b;
        n++;
      }
    };
    for (const rd of routeDraw) put(rd.segs, rd.r, rd.g, rd.b);
    put(draftDraw.segs, 0.55, 0.82, 1.0);
    routeLineGeo.attributes.position.needsUpdate = true; routeLineGeo.attributes.color.needsUpdate = true;
    routeLineGeo.setDrawRange(0, n * 2);
    let k = 0;
    dummy.rotation.set(0, 0, 0); dummy.scale.set(1, 1, 1);
    for (const rd of routeDraw) {
      for (const [x, z] of rd.stops) {
        if (k >= MAX_ROUTE_STOP_MESH) break;
        const [wx, wz] = cellToWorld(x, z);
        dummy.position.set(wx, 0.41, wz); dummy.updateMatrix();
        routeStopMesh.setMatrixAt(k, dummy.matrix);
        routeStopMesh.setColorAt(k, tmpColor.setRGB(rd.r, rd.g, rd.b));
        k++;
      }
    }
    routeStopMesh.count = k; routeStopMesh.instanceMatrix.needsUpdate = true;
    if (routeStopMesh.instanceColor) routeStopMesh.instanceColor.needsUpdate = true;
    let dk = 0;
    for (const [x, z] of busDraft) {
      if (dk >= 16) break;
      const [wx, wz] = cellToWorld(x, z);
      dummy.position.set(wx, 0.42, wz); dummy.updateMatrix();
      draftMesh.setMatrixAt(dk++, dummy.matrix);
    }
    draftMesh.count = dk; draftMesh.instanceMatrix.needsUpdate = true;
    dummy.rotation.set(0, 0, 0);
  }
  function syncBusRoutes(s) { if (s) lastState = s; routeSig = ''; rBuses = []; rebuildBusRoutes(lastState || s); }
  function setBusDraft(stops) { busDraft = stops || []; if (lastState) rebuildBusRoutes(lastState); }

  function spawnRBus(r, ri, seg) {
    const s = lastState;
    const stops = r.stops, n = stops.length;
    const a = idx(stops[seg][0], stops[seg][1]), b = idx(stops[(seg + 1) % n][0], stops[(seg + 1) % n][1]);
    if (!isGroundType(s.roads[a]) || !isGroundType(s.roads[b])) return null;
    const p = aStar(s, a, b);
    if (!p || p.length < 2) return null;
    const n1 = p[1];
    const fx = a % N, fz = (a / N) | 0, tx = n1 % N, tz = (n1 / N) | 0;
    if (!canEnter(s, tx, tz, tx - fx, tz - fz)) return null;
    return { ri, seg, path: p, pi: 1, fx, fz, tx, tz, t: 0.1 + Math.random() * 0.6, dwell: 0, v: 0.44 + Math.random() * 0.06, color: r.color, dead: false };
  }
  function syncRouteBuses(s) {
    const routes = s.busRoutes || [];
    const sig = routes.map((r) => r.stops.map((p) => p[0] + ',' + p[1]).join(';')).join('|');
    if (sig !== routeSig) { routeSig = sig; rBuses = []; }
    rBuses = rBuses.filter((b) => b.ri < routes.length && !b.dead);
    for (let ri = 0; ri < routes.length; ri++) {
      const r = routes[ri];
      if (r.stops.length < 2) continue;
      let cnt = 0; for (const b of rBuses) if (b.ri === ri) cnt++;
      for (let k = cnt; k < 2 && rBuses.length < 30; k++) {
        const b = spawnRBus(r, ri, k === 0 ? 0 : Math.min(1, r.stops.length - 1));
        if (b) { b.t = k === 0 ? 0.12 : 0.62; rBuses.push(b); }
      }
    }
  }
  function updateRouteBuses(dt, s) {
    const mult = s.paused ? 0 : Math.min(s.speed, 2.5);
    const routes = s.busRoutes || [];
    for (const c of rBuses) {
      if (c.dead) continue;
      const r = routes[c.ri];
      if (!r) { c.dead = true; continue; }
      if (c.dwell > 0) { c.dwell -= dt * Math.max(mult, 0.0001); if (c.dwell > 0) continue; }
      if (mult <= 0) continue;
      const fi = idx(c.fx, c.fz);
      if (s.roads[fi] === 0 || s.roads[idx(c.tx, c.tz)] === 0) { c.dead = true; continue; }
      const ri = ROAD_INFO[s.roads[fi]];
      const jam = s.traffic ? jamOfLoad(s.traffic[fi] || 0, rushCur) : 0;
      c.t += dt * mult * c.v * 1.15 * (ri ? ri.speed : 1) * (1 - 0.5 * jam);
      let hop = 0;
      while (c.t >= 1 && hop++ < 3) {
        const ti = idx(c.tx, c.tz);
        if (c.path && c.path[c.pi] === ti && c.pi + 1 < c.path.length) {
          const ni = c.path[c.pi + 1]; const nx = ni % N, nz = (ni / N) | 0;
          if (!canEnter(s, nx, nz, nx - c.tx, nz - c.tz)) { c.dead = true; break; }
          c.pi++; c.t -= 1; c.fx = c.tx; c.fz = c.tz; c.tx = nx; c.tz = nz;
        } else {
          // 到站：停靠 1.6 秒后驶向下一站（当前段是 stops[seg]→stops[seg+1]，所以新段从 stops[seg+1]→stops[seg+2] 开始）
          c.t = 0.999; c.dwell = 1.6;
          const n = r.stops.length; const nseg = (c.seg + 1) % n;
          const dest = idx(r.stops[(nseg + 1) % n][0], r.stops[(nseg + 1) % n][1]);
          const p = aStar(s, ti, dest);
          if (!p || p.length < 2) { c.dead = true; break; }
          const n1 = p[1]; const nx = n1 % N, nz = (n1 / N) | 0;
          if (!canEnter(s, nx, nz, nx - c.tx, nz - c.tz)) { c.dead = true; break; }
          c.fx = c.tx; c.fz = c.tz; c.tx = nx; c.tz = nz; c.t = 0; c.path = p; c.pi = 1; c.seg = nseg;
          break;
        }
      }
    }
    for (let i = rBuses.length - 1; i >= 0; i--) if (rBuses[i].dead) rBuses.splice(i, 1);
  }

  function syncCarPopulation(s) {
    // v3.0：车辆数 = 真实出行量（居民 + 岗位）× 时段出行强度 × 时段车辆分担 × 天气 × 公交/地铁分流
    const mode = travelMode(s);
    const baseTrips = (s.pop || 0) * 0.07 + (s.jobsFilled || 0) * 0.08;
    const weatherF = 1 + 0.24 * rainFCur; // 雨天更少走路、更多人开车
    const busRiders = (s.busStats || []).reduce((a, l) => a + (l.riders || 0), 0);
    const busShare = Math.min(0.2, busRiders / Math.max(60, (s.pop || 0) * 18));
    const metroShare = Math.min(0.24, ((s.metroRoutes || []).length) * 0.05);
    const transitF = 1 - Math.min(0.36, busShare + metroShare);
    const byDemand = Math.floor(baseTrips * (0.16 + 1.0 * rushCur) * mode.carShare * weatherF * transitF);
    const byRoad = Math.floor(s.roadCount * 1.15);
    const canTrip = tripHome.total > 0 || tripWork.total > 0; // 必须有真实有人住 / 有岗位的建筑才能产生出行
    let extN = 0, nLocal = 0;
    for (let k = 0; k < cars.length; k++) { const c = cars[k]; if (c.ext) extN++; else if (!c.bus) nLocal++; }
    // v3.1：给城际高速来车预留一部分车位，本地车不会把车位占满
    const target = !canTrip ? 0 : Math.max(0, Math.min(MAXCARS - extN, byDemand, byRoad));
    // 公交车：建了公交总站/枢纽才会出现，数量随设施增加；先算车位数再刷小汽车
    let busTarget = 0;
    for (const p of (s.plants || [])) {
      const sp = PLANT_SPECS[p.spec];
      if (sp && sp.kind === 'bus') busTarget += sp.radius >= 25 ? 8 : 4;
    }
    // 线路公交占用的车位先预留出来（每条线路 2 辆）
    const rbusN = Math.min(30, 2 * ((s.busRoutes || []).length));
    busTarget = Math.min(Math.max(0, MAXBUS - rbusN), busTarget, target);
    const carTarget = Math.max(0, target - busTarget);
    let nBus = 0;
    for (let k = 0; k < cars.length; k++) if (cars[k].bus) nBus++;
    // 新出行缓慢出现：每帧最多补 2 辆（配合出生缩放动画，不会「一下刷满一条街」）
    let spawned = 0, guard = 0;
    while (nLocal < carTarget && cars.length < MAXCARS && guard++ < 14 && spawned < 2) {
      const c = spawnCar(s);
      if (!c) continue;
      cars.push(c); spawned++; nLocal++;
    }
    let guard2 = 0, misses = 0, spawnedB = 0;
    while (nBus < busTarget && cars.length < MAXCARS && guard2++ < 8 && spawnedB < 1 && misses < 6) {
      const c = spawnCar(s, true);
      if (!c) { misses++; continue; }
      cars.push(c); nBus++; spawnedB++;
    }
    // 超员裁剪：优先裁小汽车（每帧最多裁 2 辆），不足再裁公交；外部来车不受本地裁剪影响
    let over = nLocal + nBus - (carTarget + busTarget);
    if (over > 0) {
      let cut = 0;
      for (let k = cars.length - 1; k >= 0 && over > 0 && cut < 2; k--) {
        if (!cars[k].bus && !cars[k].ext) { cars.splice(k, 1); over--; cut++; }
      }
      for (let k = cars.length - 1; k >= 0 && over > 0 && cut < 2; k--) {
        if (cars[k].bus) { cars.splice(k, 1); over--; nBus--; cut++; }
      }
    }
    if (nBus > busTarget) {
      let del = nBus - busTarget;
      for (let k = cars.length - 1; k >= 0 && del > 0; k--) {
        if (cars[k].bus) { cars.splice(k, 1); del--; }
      }
    }
  }

  // ============ v3.1：对外城际高速车流 ============
  // 未打通：车辆从地图边界沿高速一路驶到末端后离场（纯过境车流）；
  // 已打通：除过境车外，还会按人口 / 岗位 / 时段从高速拐进城市，驶向商业 / 办公 / 公园 / 岗位，到目的地后离场。
  let extSpawnT = 0.7;
  let cargoT = 1.0;
  const TRUCK_COLORS = [0xe8e2d2, 0xd9d2c0, 0x3f79c4, 0xc94a3a, 0xe9b23c, 0x5a9e6f];
  function extStats() {
    let extCars = 0, extVisitors = 0, extThrough = 0, extFreight = 0, extTourists = 0;
    for (let k = 0; k < cars.length; k++) {
      const c = cars[k];
      if (!c.ext) continue;
      extCars++;
      if (c.extMode === 2) { extVisitors++; if (c.extKind === 'tourist') extTourists++; }
      else if (c.extMode === 3) extFreight++;
      else extThrough++;
    }
    let cargoLocal = 0;
    for (let k = 0; k < cars.length; k++) if (cars[k].cargo && !cars[k].ext) cargoLocal++;
    return { extCars, extVisitors, extThrough, extFreight, extTourists, cargoLocal };
  }
  function adjRoadOf(s, b) {
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = b.x + dx, nz = b.z + dz;
      if (!inBounds(nx, nz)) continue;
      const ni = idx(nx, nz);
      if (isGroundType(s.roads[ni])) return ni;
    }
    return -1;
  }
  function spawnExternalCar(s, stub, kind) {
    const cells = stub.cells;
    if (!cells || cells.length < 3) return null;
    const entry = cells[0];
    const ex = entry[0], ez = entry[1];
    const oi = idx(ex, ez);
    let goal = -1, path = null;
    const isFreight = kind === 'freight';
    const isTourist = kind === 'tourist';
    if (kind && kind !== 'through') {
      // 外部通勤 / 游客 / 外来货车：用 A* 从高速入口驶进城里的目的地
      const h = hourOf(s);
      let pool = null;
      if (isFreight) {
        // 外来货车：给缺货的商业楼补货（只要 stage≥2 且已打通）
        for (let att = 0; att < 10 && !path; att++) {
          const bs = s.buildings;
          if (!bs || !bs.length) break;
          const b = bs[(Math.random() * bs.length) | 0];
          if (!b || b.type !== 2 || (b.stock === undefined ? 0.7 : b.stock) > 0.72) continue;
          const gi = adjRoadOf(s, b);
          if (gi < 0 || gi === oi) continue;
          const p = aStar(s, oi, gi);
          if (p && p.length >= 3) { path = p; goal = gi; }
        }
        if (!path) return null;
      } else {
        if (isTourist) pool = tripLeisure.total > 0 ? tripLeisure : (tripShop.total > 0 ? tripShop : null);
        else if (h >= 6.2 && h < 9.8 && tripWork.total > 0) pool = tripWork;
        else if (tripShop.total > 0 && Math.random() < 0.62) pool = tripShop;
        else if (tripLeisure.total > 0) pool = tripLeisure;
        else if (tripWork.total > 0) pool = tripWork;
        else if (tripHome.total > 0) pool = tripHome;
        if (!pool) return null;
        for (let att = 0; att < 3 && !path; att++) {
          const gi = pickPool(pool);
          if (gi < 0 || gi === oi) continue;
          const p = aStar(s, oi, gi);
          if (p && p.length >= 3) { path = p; goal = gi; }
        }
        if (!path) return null;
      }
    } else {
      path = new Array(cells.length);
      for (let k = 0; k < cells.length; k++) path[k] = idx(cells[k][0], cells[k][1]);
    }
    const n1 = path[1];
    const dx = (n1 % N) - ex, dz = ((n1 / N) | 0) - ez;
    const t0 = safeSpawnBusy(ex, ez, dx, dz, 0.02, 0.3);
    if (t0 < 0) return null;
    const extMode = goal >= 0 ? (isFreight ? 3 : 2) : 1;
    return {
      fx: ex, fz: ez, tx: ex + dx, tz: ez + dz, t: t0,
      v: isFreight ? 0.36 + Math.random() * 0.12 : 0.55 + Math.random() * 0.42,
      color: isFreight ? TRUCK_COLORS[(Math.random() * TRUCK_COLORS.length) | 0] : CAR_COLORS[(Math.random() * CAR_COLORS.length) | 0],
      sx: isFreight ? 1.12 : 0.94 + Math.random() * 0.14,
      sl: isFreight ? 1.36 : (isTourist ? 1.3 : 0.9 + Math.random() * 0.34),
      sh: isFreight ? 1.26 : (isTourist ? 1.16 : 0.95 + Math.random() * 0.18),
      path, pi: 1, goal, origin: oi, born: 0.35, trip: 'ext',
      ext: true, extMode, extKind: isFreight ? 'freight' : isTourist ? 'tourist' : 'commuter', extStub: stub.id,
      cargo: isFreight || undefined, cargoExt: isFreight || undefined,
    };
  }
  // v4.0：城内货运卡车——工厂出货 → 商店补货（工厂 outStock 够 + 商店库存偏低 + 路网连通才发车）
  function syncCargoTrucks(s, dt) {
    cargoT -= Math.max(dt || 0.016, 0.016);
    if (cargoT > 0) return;
    cargoT = 1.3 + Math.random() * 1.1;
    if (s.paused) return;
    const bs = s.buildings;
    if (!bs || bs.length < 2) return;
    let active = 0;
    for (let k = 0; k < cars.length; k++) if (cars[k].cargo && !cars[k].ext) active++;
    const f = freightSummary(s);
    if (!f.nC || !f.nI) return;
    const cap = Math.min(10, 2 + Math.floor(bs.length / 70));
    if (active >= cap) return;
    const step = Math.max(1, Math.floor(bs.length / 60)); // 抽样，避免每 1.3 秒遍历全城
    const inds = [], coms = [];
    const start = (Math.random() * step) | 0;
    for (let i = start; i < bs.length; i += step) {
      const b = bs[i];
      if (!b.powered || !b.watered) continue;
      if (b.type === 3 && (b.outStock === undefined ? 0.4 : b.outStock) > 0.2) inds.push(b);
      else if (b.type === 2 && (b.stock === undefined ? 0.7 : b.stock) < 0.74) coms.push(b);
    }
    if (!inds.length || !coms.length) return;
    // 优先给库存最低的商店补货
    coms.sort((a, b) => (a.stock || 0) - (b.stock || 0));
    const toB = coms[(Math.random() * Math.min(coms.length, 6)) | 0];
    const fromB = inds[(Math.random() * inds.length) | 0];
    const a = adjRoadOf(s, fromB), g2 = adjRoadOf(s, toB);
    if (a < 0 || g2 < 0 || a === g2) return;
    const p = aStar(s, a, g2);
    if (!p || p.length < 3) return;
    const fx = a % N, fz = (a / N) | 0, tx = p[1] % N, tz = (p[1] / N) | 0;
    const t0 = safeSpawnBusy(fx, fz, tx - fx, tz - fz, 0.02, 0.35);
    if (t0 < 0) return;
    cars.push({
      fx, fz, tx, tz, t: t0, v: 0.34 + Math.random() * 0.14,
      color: TRUCK_COLORS[(Math.random() * TRUCK_COLORS.length) | 0],
      sx: 1.12, sl: 1.36, sh: 1.26, path: p, pi: 1, goal: g2, origin: a, born: 0, trip: 'cargo',
      cargo: true, cargoFX: fromB.x, cargoFZ: fromB.z,
    });
  }
  function syncExternalTraffic(s, dt) {
    const ext = s.external;
    if (!ext || !ext.stubs || !ext.stubs.length) return;
    extSpawnT -= Math.max(dt || 0.016, 0.016);
    if (extSpawnT > 0) return;
    const mode = travelMode(s); // 顺带刷新出行池
    const rush = rushCur;
    const h = hourOf(s);
    const nightF = (h >= 22.5 || h < 5.5) ? 0.2 : 1;
    // 过境车流：不管接没接通，高速上一直有车在跑（深夜变少）
    const throughCap = Math.round((5 + 7 * rush) * nightF + 1);
    // 外部通勤 / 游客：只有已打通 + 城市里有人住 / 有岗位 / 有去处才会来；v4.0 按阶段 + 收费站政策缩放
    const stage = extStage(s);
    const tollMul = extVisitorMul(s);
    const hasDest = tripShop.total > 0 || tripWork.total > 0 || tripLeisure.total > 0;
    const visitCap = (ext.connected && hasDest)
      ? Math.round(Math.min(48, Math.floor(((s.pop || 0) * 0.045 + (s.jobsFilled || 0) * 0.06) * (0.1 + 0.9 * mode.act) * (1 + 0.2 * rainFCur))) * tollMul)
      : 0;
    let through = 0, visitors = 0, freight = 0;
    for (let k = 0; k < cars.length; k++) { const c = cars[k]; if (!c.ext) continue; if (c.extMode === 2) visitors++; else if (c.extMode === 3) freight++; else through++; }
    const connStubs = ext.stubs.filter((st) => st.connected);
    // 阶段 2+：外来货运卡车给商店补货
    if (stage >= 2 && connStubs.length) {
      const frCap = Math.round(Math.min(12, 1 + (s.pop || 0) / 150) * (s.policies && s.policies.extToll ? 0.7 : 1));
      if (freight < frCap && cars.length < MAXCARS) {
        const stub = connStubs[(Math.random() * connStubs.length) | 0];
        const made = spawnExternalCar(s, stub, 'freight');
        if (made) { cars.push(made); extSpawnT = 0.9 + Math.random() * 1.0; return; }
      }
    }
    // 优先补外部通勤 / 游客（只从已打通的高速进城）
    if (visitors < visitCap && connStubs.length) {
      const stub = connStubs[(Math.random() * connStubs.length) | 0];
      const kind = (stage >= 3 && tripLeisure.total > 0 && Math.random() < 0.32) ? 'tourist' : 'commuter';
      const made = spawnExternalCar(s, stub, kind);
      if (made) { cars.push(made); extSpawnT = 0.7 + Math.random() * 1.1; return; }
    }
    if (through < throughCap && cars.length < MAXCARS) {
      const stub = ext.stubs[(Math.random() * ext.stubs.length) | 0];
      // 已打通时，有一部分过境车会直接拐进城（视作外部游客）
      const turnIn = ext.connected && hasDest && visitors < visitCap && Math.random() < 0.55;
      const made = spawnExternalCar(s, stub, turnIn ? (stage >= 3 && Math.random() < 0.3 ? 'tourist' : 'commuter') : 'through');
      if (made) { cars.push(made); extSpawnT = 0.8 + Math.random() * 1.4; return; }
    }
    extSpawnT = 0.8 + Math.random() * 0.9;
  }

  function pickNext(car, s) {
    const { tx, tz, fx, fz } = car;
    if (!inBounds(tx, tz)) return null;
    const ti = idx(tx, tz);
    const curT = s.roads[ti];
    if (curT === 0) return null;
    // v3.0：到达目的地格 → 小汽车驶入建筑 / 路边停车消失；公交继续接下一单乘客
    if (car.goal >= 0 && ti === car.goal) {
      if (!car.bus) return null;
      const pm = pickTripPair(s, travelMode(s), true);
      car.goal = pm ? pm.gi : pickGoal(s);
      car.path = null;
    }
    // ---- 1) 沿 A* 路径继续走 ----
    if (car.path) {
      let pi = car.pi;
      // 车辆在路口前被前车挡住时，目标格不会切换（仍朝 ti 行驶），而路径指针已前移一格；
      // 这里把指针对齐回 ti 所在位置，避免每帧误判「路径失效」而反复重算 A*（曾导致寻路预算被堵车车辆耗尽）
      if (car.path[pi] !== ti) {
        if (pi > 0 && car.path[pi - 1] === ti) pi--;
        else if (pi + 1 < car.path.length && car.path[pi + 1] === ti) pi++;
      }
      if (car.path[pi] === ti && pi + 1 < car.path.length) {
        const ni = car.path[pi + 1];
        const nx = ni % N, nz = (ni / N) | 0;
        if (!(nx === fx && nz === fz) && canEnter(s, nx, nz, nx - tx, nz - tz)) {
          car.pi = pi + 1;
          return [nx, nz];
        }
      }
      car.path = null; // 到达目的地 / 路径失效（道路被拆、单行改向）
    }
    // ---- 1.5) v3.1：外部来车（从城际高速驶入）——不接本地出行单：沿既定目的地重算路径，或到高速末端 / 路被拆就离场 ----
    if (car.ext) {
      if (car.goal >= 0 && s.roads[car.goal] > 0 && pathBudget > 0) {
        pathBudget--; rerouteReq++;
        const p = aStar(s, ti, car.goal);
        if (p && p.length >= 2) {
          const ni = p[1], nx = ni % N, nz = (ni / N) | 0;
          if (canEnter(s, nx, nz, nx - tx, nz - tz)) { car.path = p; car.pi = 1; rerouteOk++; return [nx, nz]; }
        }
      }
      return null;
    }
    // ---- 2) 需要新路径：在每帧寻路预算内，从当前目标格按目的地重新寻路 ----
    if (pathBudget > 0) {
      pathBudget--;
      rerouteReq++;
      let p = null;
      if (car.goal >= 0 && s.roads[car.goal] > 0) p = aStar(s, ti, car.goal);
      if (!p || p.length < 2) {
        // 到达目的地或目标失效：换一个新目的地再寻路（最多试 3 个）
        for (let att = 0; att < 3 && (!p || p.length < 2); att++) {
          const pp = pickTripPair(s, travelMode(s), !!car.bus);
          const g = pp ? pp.gi : pickGoal(s);
          if (g < 0 || g === ti) continue;
          car.goal = g;
          p = aStar(s, ti, g);
        }
      }
      if (p && p.length >= 2) {
        const ni = p[1];
        const nx = ni % N, nz = (ni / N) | 0;
        if (canEnter(s, nx, nz, nx - tx, nz - tz)) {
          car.path = p; car.pi = 1;
          rerouteOk++;
          return [nx, nz];
        }
      }
    } else if (car.goal < 0) {
      car.goal = pickGoal(s);
    }
    // ---- 3) 兜底：本帧寻路预算用完 / 暂未找到路径时，按单步转向规则继续走 ----
    const pdx = tx - fx, pdz = tz - fz;
    const forced = isOneWayType(curT) ? oneWayDir(s, tx, tz) : null;
    const opts = [];
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = tx + dx, nz = tz + dz;
      if (!inBounds(nx, nz)) continue;
      if (nx === fx && nz === fz) continue;
      if (!canEnter(s, nx, nz, dx, dz)) continue;
      if (forced && (dx !== forced[0] || dz !== forced[1])) continue;
      let weight = 1;
      if (dx === pdx && dz === pdz) weight = 4;
      else if (dx === -pdz && dz === pdx) weight = 1.5;
      else if (dx === pdz && dz === -pdx) weight = 0.8;
      if (s.traffic) weight *= 1 + Math.min(0.8, (s.traffic[idx(nx, nz)] || 0) * 0.35);
      opts.push({ nx, nz, weight });
    }
    if (opts.length) {
      let total = 0; for (const o of opts) total += o.weight;
      let r = Math.random() * total;
      for (const o of opts) { r -= o.weight; if (r <= 0) return [o.nx, o.nz]; }
      return [opts[0].nx, opts[0].nz];
    }
    if (s.roads[idx(fx, fz)] > 0) return [fx, fz];
    return null;
  }

  // 车辆碰撞体积：同一车道（有向边 fx→tx）上从前往后排队，后车与前车至少保持「两车半长之和 + 0.4m 余量」的距离；
  // 车头前方格子入口若已被别的车道的车占住，也要停在它后面，避免在路口穿模 / 重叠
  const carGroups = new Map();
  function resolveCarCollisions() {
    carGroups.clear();
    const N2c = N * N;
    for (let k = 0; k < cars.length; k++) {
      const c = cars[k];
      const key = idx(c.fx, c.fz) * N2c + idx(c.tx, c.tz);
      let g = carGroups.get(key);
      if (!g) { g = []; carGroups.set(key, g); }
      g.push(c);
    }
    // 半车身长（单位：格，1 格 = 8m）：小汽车约 5.2m → 0.33 格，公交车约 7.0m → 0.44 格
    const halfLen = (c) => (c.bus ? 0.44 : 0.33);
    const GAP = 0.05; // 额外 0.4m 安全余量
    let blocked = 0;
    for (const g of carGroups.values()) {
      if (g.length < 2) continue;
      g.sort((a, b) => b.t - a.t);
      for (let j = 1; j < g.length; j++) {
        const f = g[j], a = g[j - 1];
        const maxT = a.t - halfLen(f) - halfLen(a) - GAP;
        if (f.t > maxT) { f.t = Math.max(0, maxT); blocked++; }
      }
    }
    return blocked;
  }

  function updateCars(dt, s) {
    lastState = s;
    const mult = s.paused ? 0 : Math.min(s.speed, 2.5);
    rushCur = rushFactor(s);
    pathBudget = 22; // 每帧最多重算 22 次路径（约 0.1~0.3ms/次）
    const tr = s.traffic;
    const rush = rushCur;
    let write = 0;
    let slowN = 0;
    // 每条有向车道 (fx,fz)→(tx,tz) 上最靠前的车位（t 最小），用于判断「下一格入口是否还有空位」
    const edgeFirst = new Map();
    // v6.5：环岛占用表（正从环岛格驶出的车辆中最小 t，t 越小表示越靠近出口、仍占着环道）
    const roundBusy = new Map();
    for (let k = 0; k < cars.length; k++) {
      const c = cars[k];
      const fi0 = idx(c.fx, c.fz), ti0 = idx(c.tx, c.tz);
      const key = fi0 * (N * N) + ti0;
      const cur = edgeFirst.get(key);
      if (cur === undefined || c.t < cur) edgeFirst.set(key, c.t);
      if (isRoundType(s.roads[fi0])) {
        const rb = roundBusy.get(fi0);
        if (rb === undefined || c.t < rb) roundBusy.set(fi0, c.t);
      }
    }
    for (let k = 0; k < cars.length; k++) {
      const c = cars[k];
      if (c.born !== undefined && c.born < 1) c.born = Math.min(1, c.born + dt * 2.0); // v3.0：出生缩放动画进度
      if (!inBounds(c.tx, c.tz) || !inBounds(c.fx, c.fz) || s.roads[idx(c.tx, c.tz)] === 0 || s.roads[idx(c.fx, c.fz)] === 0) continue;
      const fi = idx(c.fx, c.fz);
      const ri = ROAD_INFO[s.roads[fi]];
      // 拥堵减速：所在路段流量越大开得越慢
      const jam = tr ? jamOfLoad(tr[fi] || 0, rush) : 0;
      let adv = dt * mult * c.v * 1.15 * (ri ? ri.speed : 1) * (1 - 0.62 * jam);
      const baseAdv = adv;
      // 红绿灯：下一格是信号灯路口且本方向是红灯 → 在路口前停住等绿灯
      const ti = idx(c.tx, c.tz);
      // v6.5：CS2 式环岛通行——环外车辆让行环内车辆，禁止抢行堵死环岛；环内限速平稳通过
      const curRound = isRoundType(s.roads[fi]);
      const nxtRound = isRoundType(s.roads[ti]);
      if (nxtRound && !curRound) {
        const busy = roundBusy.get(ti);
        if (busy !== undefined && busy < 0.78) {
          const stopT = 0.86;
          adv = c.t < stopT ? Math.min(adv, stopT - c.t) : 0;
        }
      } else if (curRound && nxtRound) {
        adv *= 0.8;
      }
      const sg = sigGrid[ti];
      if (sg >= 0) {
        const st = sigPhaseState(sigList[sg], sigClock);
        const ew = c.tx !== c.fx;
        const go = ew ? (st === 0 || st === 1) : (st === 2 || st === 3);
        if (!go) {
          const stopT = 0.84;
          adv = c.t < stopT ? Math.min(adv, stopT - c.t) : 0;
        }
      }
      // 刹车灯：因拥堵或红灯明显减速 / 停住的车辆计入统计
      if (mult > 0 && baseAdv > 1e-5 && adv <= baseAdv * 0.4) slowN++;
      c.t += adv;
      let hop = 0;
      while (c.t >= 1 && hop++ < 4) {
        const nxt = pickNext(c, s);
        if (!nxt) {
          // v4.0：货运卡车到站——工厂 → 商店 / 外来货车 → 商店
          if (c.cargo && c.goal >= 0 && idx(c.tx, c.tz) === c.goal) {
            const bi = s.bGrid ? s.bGrid[c.goal] : -1;
            const tb = bi >= 0 ? s.buildings[bi] : null;
            let fb = null;
            if (!c.cargoExt && c.cargoFX !== undefined && inBounds(c.cargoFX, c.cargoFZ)) {
              const fi2 = s.bGrid ? s.bGrid[idx(c.cargoFX, c.cargoFZ)] : -1;
              if (fi2 >= 0) fb = s.buildings[fi2];
            }
            if (tb) {
              deliverCargo(s, fb, tb);
              s.cargoDelivered = (s.cargoDelivered || 0) + 1;
              s._freight = null;
            }
          }
          c.dead = true; break;
        }
        // 进入下一格前先看目标车道的入口：前车还在入口附近（保持安全车距）就先停在格边排队
        const nxtKey = idx(c.tx, c.tz) * (N * N) + idx(nxt[0], nxt[1]);
        const first = edgeFirst.get(nxtKey);
        const needGap = (c.bus ? 0.44 : 0.33) + 0.44 + 0.05;
        if (first !== undefined && first < needGap) {
          c.t = 0.998;
          break;
        }
        c.t -= 1;
        c.fx = c.tx; c.fz = c.tz;
        c.tx = nxt[0]; c.tz = nxt[1];
        edgeFirst.set(nxtKey, Math.min(first === undefined ? 1 : first, c.t));
      }
      if (c.dead) continue;
      cars[write++] = c;
    }
    cars.length = write;
    syncCarPopulation(s);
    syncCargoTrucks(s, dt); // v4.0：城内货运卡车（工厂 → 商店）
    syncExternalTraffic(s, dt); // v3.1/v4.0：城际高速来车（过境 + 通勤 / 货运 / 旅游）
    {
      const es = extStats();
      if (es.extVisitors > (s.extVisitorsPeak || 0)) s.extVisitorsPeak = es.extVisitors;
    }
    // 碰撞约束：把追尾 / 重叠的车压回安全车距（被挡住的计入刹车灯统计）
    slowN += Math.min(80, resolveCarCollisions());
    // v1.8：服务车辆（消防 / 救护 / 垃圾 / 警车）与线路公交
    updateServices(dt, s);
    syncRouteBuses(s);
    updateRouteBuses(dt, s);

    const ctr = controls.target;
    const headOn = Math.max(lampFCur, wetCur * 0.85);
    const near = [];
    let nCar = 0, nBus = 0;
    for (let k = 0; k < cars.length; k++) {
      const c = cars[k];
      const [ax, az] = cellToWorld(c.fx, c.fz);
      const [bx, bz] = cellToWorld(c.tx, c.tz);
      const hdx = bx - ax, hdz = bz - az;
      const hl = Math.hypot(hdx, hdz) || 1;
      const fi = idx(c.fx, c.fz), tic = idx(c.tx, c.tz);
      const rt = ROAD_INFO[s.roads[fi]];
      // 靠右行驶：按车道数把车横向偏移到右侧车道上；环岛/进出环岛的边上偏移到环道上（绕开中央绿岛）
      let lo = c.bus ? 1.0 : (rt && rt.lanes >= 4 && !isOneWayType(s.roads[fi]) ? 1.05 : (rt && rt.lanes >= 6 ? 1.6 : 0.82));
      if (isRoundType(s.roads[fi]) || isRoundType(s.roads[tic])) lo = 2.72;
      const pxw = ax + hdx * c.t + (-hdz / hl) * lo, pzw = az + hdz * c.t + (hdx / hl) * lo, pyw = edgeY(s, c.fx, c.fz, c.tx, c.tz, c.t);
      dummy.position.set(pxw, pyw, pzw);
      dummy.rotation.set(0, Math.atan2(hdx, hdz), 0);
      // v3.0：刚「出门」的车从小放大到满尺寸（0.5 秒），视觉上像从楼门口 / 路边开出来
      const bf = c.born === undefined || c.born >= 1 ? 1 : c.born * c.born * (3 - 2 * c.born);
      const bornS = 0.3 + 0.7 * bf;
      if (c.bus) {
        if (nBus < MAXBUS) {
          dummy.scale.set(bornS, bornS, bornS);
          dummy.updateMatrix();
          busMesh.setMatrixAt(nBus, dummy.matrix);
          busDarkMesh.setMatrixAt(nBus, dummy.matrix);
          busMesh.setColorAt(nBus, tmpColor.setHex(c.color));
          nBus++;
        }
        continue;
      }
      dummy.scale.set(c.sx * bornS, c.sh * bornS, c.sl * bornS);
      dummy.updateMatrix();
      carMesh.setMatrixAt(nCar, dummy.matrix);
      carDarkMesh.setMatrixAt(nCar, dummy.matrix);
      carHeadMesh.setMatrixAt(nCar, dummy.matrix);
      carTailMesh.setMatrixAt(nCar, dummy.matrix);
      carMesh.setColorAt(nCar, tmpColor.setHex(c.color));
      if (headOn > 0.04) {
        const d2 = (pxw - ctr.x) * (pxw - ctr.x) + (pzw - ctr.z) * (pzw - ctr.z);
        if (near.length < 3 || d2 < near[near.length - 1].d2) {
          near.push({ d2, pxw, pzw, pyw, dxw: bx - ax, dzw: bz - az });
          near.sort((a, b) => a.d2 - b.d2);
          if (near.length > 3) near.pop();
        }
      }
      nCar++;
    }
    // 线路公交（v1.8）：复用公交车网格，车身涂成线路颜色
    for (let k = 0; k < rBuses.length && nBus < MAXBUS; k++) {
      const c = rBuses[k];
      if (c.dead || !inBounds(c.tx, c.tz) || !inBounds(c.fx, c.fz)) continue;
      const [ax, az] = cellToWorld(c.fx, c.fz);
      const [bx, bz] = cellToWorld(c.tx, c.tz);
      const hdx = bx - ax, hdz = bz - az, hl = Math.hypot(hdx, hdz) || 1;
      dummy.position.set(ax + hdx * c.t + (-hdz / hl) * 1.0, edgeY(s, c.fx, c.fz, c.tx, c.tz, c.t), az + hdz * c.t + (hdx / hl) * 1.0);
      dummy.rotation.set(0, Math.atan2(hdx, hdz), 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      busMesh.setMatrixAt(nBus, dummy.matrix);
      busDarkMesh.setMatrixAt(nBus, dummy.matrix);
      busMesh.setColorAt(nBus, tmpColor.setHex(c.color));
      nBus++;
    }
    // 车灯照明：最近 3 辆车各给左右两盏聚光灯，照亮前方路面（夜间 / 雨天点亮）
    for (let i = 0; i < CAR_LIGHT_N; i++) {
      const sp = carLights[i];
      const c = near[i >> 1];
      if (!c || headOn <= 0.04) { sp.intensity = 0; continue; }
      const side = (i & 1) ? 1 : -1;
      const len = Math.hypot(c.dxw, c.dzw) || 1;
      const fx = c.dxw / len, fz = c.dzw / len;
      const rx = -fz, rz = fx;
      sp.position.set(c.pxw + fx * 2.2 + rx * side * 0.58, c.pyw + 0.95, c.pzw + fz * 2.2 + rz * side * 0.58);
      sp.target.position.set(c.pxw + fx * 15 + rx * side * 0.45, c.pyw - 0.65, c.pzw + fz * 15 + rz * side * 0.45);
      sp.target.updateMatrixWorld();
      sp.intensity = headOn * 55;
    }
    const nc = nCar;
    carMesh.count = nc;
    carDarkMesh.count = nc;
    carHeadMesh.count = nc;
    carTailMesh.count = nc;
    carMesh.instanceMatrix.needsUpdate = true;
    carDarkMesh.instanceMatrix.needsUpdate = true;
    carHeadMesh.instanceMatrix.needsUpdate = true;
    carTailMesh.instanceMatrix.needsUpdate = true;
    if (carMesh.instanceColor) carMesh.instanceColor.needsUpdate = true;
    busMesh.count = nBus; busDarkMesh.count = nBus;
    busMesh.instanceMatrix.needsUpdate = true; busDarkMesh.instanceMatrix.needsUpdate = true;
    if (busMesh.instanceColor) busMesh.instanceColor.needsUpdate = true;
    carHeadMat.emissiveIntensity = headOn * 3.4;
    // 刹车灯：被堵 / 等红灯的车越多，尾灯越亮（白天也能看见一片红点）
    const brakeK = mult > 0 && cars.length ? Math.min(1, (slowN / cars.length) * 2.2) : 0;
    carTailMat.emissiveIntensity = Math.max(lampFCur, wetCur * 0.6) * (2.2 + 1.9 * brakeK) + brakeK * 1.5;
    dummy.rotation.set(0, 0, 0);
    dummy.scale.set(1, 1, 1);
  }

  // ---------------- 行人更新 ----------------
  // v3.0：行人也有真实起终点——从住宅门口出发，步行去商业 / 办公 / 公园，到了进楼消失；太远的目的地改走 / 放弃
  function spawnPed(s) {
    rebuildTripCells(s);
    const fromHome = !tripHome.total ? false : (!tripWork.total || Math.random() < 0.72);
    const op = fromHome ? tripHome : tripWork;
    const dp = tripShop.total ? tripShop : (tripLeisure.total ? tripLeisure : (fromHome ? tripWork : tripHome));
    if (!op.total || !dp.total) return null;
    const oi = pickPool(op);
    if (oi < 0) return null;
    const ox = oi % N, oz = (oi / N) | 0;
    let gi = -1, dist = 0;
    for (let att = 0; att < 5; att++) {
      const g = pickPool(dp);
      if (g < 0 || g === oi) continue;
      const d = Math.abs((g % N) - ox) + Math.abs(((g / N) | 0) - oz);
      if (d >= 3 && d <= 46) { gi = g; dist = d; break; } // 步行 3~46 格（≈24~370m）最合适
      if (gi < 0 && d >= 2) { gi = g; dist = d; }
    }
    if (gi < 0 || gi === oi || dist > 60) return null;
    const x = ox, z = oz;
    const gx = gi % N, gz = (gi / N) | 0;
    const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]].filter(([dx, dz]) => inBounds(x + dx, z + dz) && isGroundT(s.roads[idx(x + dx, z + dz)]));
    if (!dirs.length) return null;
    // 82% 先朝目的地走，18% 随便挑个方向（偶遇绕路，显得不那么机械）
    dirs.sort((a, b) => (Math.abs(x + a[0] - gx) + Math.abs(z + a[1] - gz)) - (Math.abs(x + b[0] - gx) + Math.abs(z + b[1] - gz)));
    const pick = Math.random() < 0.82 ? 0 : (Math.random() * dirs.length) | 0;
    const [dx, dz] = dirs[pick];
    const [rx, rz] = rightOf(dx, dz);
    const bt = Math.random();
    const side0 = Math.random() < 0.5 ? 1 : -1;
    return {
      fx: x, fz: z, tx: x + dx, tz: z + dz, t: 0.04 + Math.random() * 0.16,
      rx, rz, goal: gi, steps: 0, maxSteps: Math.max(22, Math.round(dist * 2.8) + 18), born: 0,
      v: 0.2 + Math.random() * 0.13,
      phase: Math.random() * Math.PI * 2,
      sc: 0.9 + Math.random() * 0.2,
      str: 0.9 + Math.random() * 0.25,
      shirt: PED_SHIRT[(Math.random() * PED_SHIRT.length) | 0],
      pants: PED_PANTS[(Math.random() * PED_PANTS.length) | 0],
      skin: PED_SKIN[(Math.random() * PED_SKIN.length) | 0],
      hair: Math.random() < 0.42 ? 1 : 0,
      hairCol: PED_HAIR[(Math.random() * PED_HAIR.length) | 0],
      bagType: bt < 0.26 ? 1 : bt < 0.5 ? 2 : 0,
      bagCol: PED_BAG[(Math.random() * PED_BAG.length) | 0],
      umb: Math.random() < 0.76,
      umbCol: PED_UMB[(Math.random() * PED_UMB.length) | 0],
      // v6.3 行为：每位行人随机走道路左侧或右侧人行道；在路口有一定概率“过街”换边并等待车辆
      side: side0,
      sideCur: side0,
      wait: 0,
      seed: Math.random() * 6.28,
      skirt: Math.random() < 0.32,
      skirtCol: Math.random() < 0.5 ? PED_PANTS[(Math.random() * PED_PANTS.length) | 0] : PED_SHIRT[(Math.random() * PED_SHIRT.length) | 0],
      hat: Math.random() < 0.2,
      hatCol: [0x2a2f38, 0x8a2a2a, 0x2d5a45, 0xd8c060, 0x35507a, 0x6b6f78][(Math.random() * 6) | 0],
    };
  }
  function initPedSide(p) { p.sideCur = p.side; }

  function syncPedPopulation(s, dt = 0.016) {
    const mode = travelMode(s);
    const h = hourOf(s);
    // 步行活动强度：早通勤、午休、晚高峰 / 晚饭后散步最高，深夜几乎没有行人
    const g = (c, w) => Math.exp(-((h - c) * (h - c)) / (2 * w * w));
    let act = 0.16 + 0.5 * g(8.2, 1.2) + 0.44 * g(12.4, 0.9) + 0.55 * g(18.2, 1.5);
    act *= 1 - 0.55 * rainFCur;                       // 下雨少走路
    if (curSeasonKey === 'winter') act *= 0.8;       // 冬天冷，出门的人少
    act *= 0.7 + 0.3 * mode.carShare;                // 深夜 / 晚间的差别
    const people = (s.pop || 0) + (s.jobsFilled || 0) * 0.45;
    const canWalk = tripHome.total > 0 || tripWork.total > 0; // 没有真实居民 / 岗位就没有行人
    const target = !canWalk ? 0 : Math.min(MAXPEDS, pedCap, Math.floor(people * 0.19 * act));
    // 每帧最多生成 2 个、回收 2 个（避免瞬间刷满一条街或一下消失）
    let guard = 0, born = 0;
    while (peds.length < target && guard++ < 12 && born < 2) {
      const p = spawnPed(s);
      if (!p) break;
      peds.push(p); born++;
    }
    if (peds.length > target) {
      let rm = 0;
      for (let k = peds.length - 1; k >= 0 && rm < 2; k--) {
        if (!peds[k].dead) { peds[k].dead = true; rm++; }
      }
      // 注意：dead 标记会在下一帧 updatePeds 开头统一回收
    }
  }

  function pedPickNext(p, s) {
    const pdx = p.tx - p.fx, pdz = p.tz - p.fz;
    const gx = p.goal >= 0 ? p.goal % N : -1, gz = p.goal >= 0 ? (p.goal / N) | 0 : -1;
    const opts = [];
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = p.tx + dx, nz = p.tz + dz;
      if (!inBounds(nx, nz)) continue;
      if (nx === p.fx && nz === p.fz) continue;
      if (!isGroundT(s.roads[idx(nx, nz)])) continue;
      let w = dx === pdx && dz === pdz ? 2.2 : 1;
      if (gx >= 0) {
        // 朝目的地走：离目标更近的方向权重更高，绕远的更低（但保留一定随机性，不会排成一条直线）
        const dNow = Math.abs(p.tx - gx) + Math.abs(p.tz - gz);
        const dNew = Math.abs(nx - gx) + Math.abs(nz - gz);
        if (dNew < dNow) w *= 5.5; else if (dNew > dNow) w *= 0.26;
      }
      opts.push([nx, nz, w]);
    }
    if (!opts.length) return isGroundT(s.roads[idx(p.fx, p.fz)]) ? [p.fx, p.fz] : null;
    let total = 0; for (const o of opts) total += o[2];
    let r = Math.random() * total;
    for (const o of opts) { r -= o[2]; if (r <= 0) return [o[0], o[1]]; }
    return [opts[0][0], opts[0][1]];
  }

  function pedSideY(s, x, z, rx, rz) {
    const nx = x + rx, nz = z + rz;
    return inBounds(nx, nz) && isGroundT(s.roads[idx(nx, nz)]) ? 0.31 : 0.42;
  }

  function updatePeds(dt, s) {
    const mult = s.paused ? 0 : Math.min(s.speed, 2.5);
    let write = 0;
    for (let k = 0; k < peds.length; k++) {
      const p = peds[k];
      if (!isGroundT(s.roads[idx(p.tx, p.tz)]) || !isGroundT(s.roads[idx(p.fx, p.fz)])) continue;
      const adv = dt * mult * p.v;
      const waiting = (p.wait || 0) > 0 && !p.pausedWaitChk;
      if (waiting) {
        // v6.3：在路口等车 / 驻足张望——原地不动，只轻微呼吸摆动
        p.wait = Math.max(0, p.wait - dt * mult);
        p.phase += dt * mult * 2.2;
        if (p.born !== undefined && p.born < 1) p.born = Math.min(1, p.born + dt * 2.4);
        // 等待期间仍然补完出生缩放与步行相位，但不推进格子进度
      } else {
        p.t += adv;
        p.phase += adv * 34;
      }
      if (p.born !== undefined && p.born < 1) p.born = Math.min(1, p.born + dt * 2.4); // v3.0：出生缩放
      let hop = 0;
      while (!waiting && p.t >= 1 && hop++ < 4) {
        p.t -= 1;
        p.steps = (p.steps || 0) + 1;
        // v3.0：走到目的地建筑门口 → 进楼消失；走太久 / 走丢也回收
        if (p.goal >= 0 && idx(p.tx, p.tz) === p.goal) { p.dead = true; break; }
        if (p.steps > (p.maxSteps || 999)) { p.dead = true; break; }
        const pdx = p.tx - p.fx, pdz = p.tz - p.fz;
        const r = rightOf(pdx, pdz);
        p.rx = r[0]; p.rz = r[1];
        p.fx = p.tx; p.fz = p.tz;
        const nxt = pedPickNext(p, s);
        if (!nxt) { p.dead = true; break; }
        p.tx = nxt[0]; p.tz = nxt[1];
        // v6.3：转弯时 38% 概率在路口过街换到另一侧人行道；过街前驻足 0.4~1.4 秒等车
        const ndx = p.tx - p.fx, ndz = p.tz - p.fz;
        if (ndx !== pdx || ndz !== pdz) {
          if (Math.random() < 0.38) {
            p.side = -p.side;
            p.wait = 0.4 + Math.random() * 1.0;
          }
        }
      }
      if (p.dead) continue;
      peds[write++] = p;
    }
    peds.length = write;
    syncPedPopulation(s, dt);

    for (let k = 0; k < peds.length; k++) {
      const p = peds[k];
      const dx = p.tx - p.fx, dz = p.tz - p.fz;
      const [rxT, rzT] = rightOf(dx, dz);
      // v6.3：左右人行道位置平滑过渡（过街时从一侧平移到另一侧）
      if (p.sideCur === undefined) p.sideCur = p.side || 1;
      p.sideCur += ((p.side || 1) - p.sideCur) * Math.min(1, dt * mult * 2.6);
      const offC = PED_OFF * p.sideCur;
      let bl = 1 - Math.min(1, (p.t * CELL) / PED_BLEND);
      bl = bl * bl * (3 - 2 * bl);
      const [ax, az] = cellToWorld(p.fx, p.fz);
      const [bx, bz] = cellToWorld(p.tx, p.tz);
      const sx = ax + rxT * offC + (p.rx - rxT) * offC * bl;
      const sz = az + rzT * offC + (p.rz - rzT) * offC * bl;
      const ex = bx + rxT * offC;
      const ez = bz + rzT * offC;
      const px = sx + (ex - sx) * p.t;
      const pz = sz + (ez - sz) * p.t;
      const yA = pedSideY(s, p.fx, p.fz, rxT, rzT);
      const yB = pedSideY(s, p.tx, p.tz, rxT, rzT);
      const py = yA + (yB - yA) * p.t;

      const idle = (p.wait || 0) > 0;
      const sw = idle ? 0 : Math.sin(p.phase) * 0.56 * p.str;
      const bob = idle ? Math.sin(p.phase) * 0.012 : Math.abs(Math.sin(p.phase)) * 0.032;
      pedParent.position.set(px, py + bob, pz);
      pedParent.rotation.set(0, Math.atan2(dx, dz), 0);
      // v3.0：刚从楼门口出来时从小到大（0.35 秒），不再凭空出现
      const pb = p.born === undefined || p.born >= 1 ? 1 : p.born * p.born * (3 - 2 * p.born);
      pedParent.scale.setScalar(p.sc * (0.25 + 0.75 * pb));
      pedParent.updateMatrix();
      const P = pedParent.matrix;
      // 通用：以 P 为父，在局部 (lx,ly,lz) 处带 (rx,rz) 旋转，把结果写进 out 矩阵
      const at = (out, lx, ly, lz, rx, rz) => {
        pedChild.position.set(lx, ly, lz);
        pedChild.rotation.set(rx || 0, 0, rz || 0);
        pedChild.updateMatrix();
        return out.multiplyMatrices(P, pedChild.matrix);
      };
      const rainy = rainFCur > 0.15 && p.umb;
      const holdStrap = p.bagType === 2 && !rainy;

      // 躯干（随步伐轻微摇摆与前倾）
      at(mTorsoM, 0, 0, 0, 0.045, Math.sin(p.phase) * 0.03);
      pedTorso.setMatrixAt(k, mTorsoM);

      // 头（行走时轻微点头；驻足等车时左右张望看车流）
      const headYaw = idle ? Math.sin(p.phase * 0.8 + (p.seed || 0)) * 0.42 : 0;
      at(mTmp, 0, -bob * 0.6, 0, -0.03, 0);
      pedChild.position.set(0, 0, 0); pedChild.rotation.set(0, 0, 0); pedChild.rotation.y = 0;
      if (headYaw) { mHeadYawM.makeRotationY(headYaw); mHeadM.multiplyMatrices(mTmp, mHeadYawM); pedHead.setMatrixAt(k, mHeadM); if (p.hair === 1) { pedHairL.setMatrixAt(k, mHeadM); pedHairS.setMatrixAt(k, pedZero); } else { pedHairS.setMatrixAt(k, mHeadM); pedHairL.setMatrixAt(k, pedZero); } if (p.hat) pedHat.setMatrixAt(k, mHeadM); else pedHat.setMatrixAt(k, pedZero); }
      else { pedHead.setMatrixAt(k, mTmp); if (p.hair === 1) { pedHairL.setMatrixAt(k, mTmp); pedHairS.setMatrixAt(k, pedZero); } else { pedHairS.setMatrixAt(k, mTmp); pedHairL.setMatrixAt(k, pedZero); } if (p.hat) pedHat.setMatrixAt(k, mTmp); else pedHat.setMatrixAt(k, pedZero); }
      // 裙装下摆（跟着躯干轻微摆动）
      if (p.skirt) { at(mTmp, 0, 0, 0, 0, Math.sin(p.phase) * 0.05); pedSkirt.setMatrixAt(k, mTmp); } else pedSkirt.setMatrixAt(k, pedZero);

      // 腿（髋部摆动，膝盖处鞋随腿胶囊一起摆）
      at(mTmp, 0.095, 0.86, 0, sw, 0); pedLegL.setMatrixAt(k, mTmp);
      at(mTmp, -0.095, 0.86, 0, -sw, 0); pedLegR.setMatrixAt(k, mTmp);

      // 手臂：持伞者右臂抬起握杆，背双肩包者双手扶带，其余自然摆动
      const aUxL = holdStrap ? -0.42 : -sw * 0.72;
      const aFxL = holdStrap ? -1.12 : -0.24 - Math.max(0, sw * 0.72) * 0.5;
      const aUxR = rainy ? -0.62 : holdStrap ? -0.42 : sw * 0.72;
      const aFxR = rainy ? -1.26 : holdStrap ? -1.12 : -0.24 - Math.max(0, -sw * 0.72) * 0.5;
      // 左上臂
      pedChild.position.set(0.222, 1.395, 0); pedChild.rotation.set(aUxL, 0, 0.06); pedChild.updateMatrix();
      mArmLM.multiplyMatrices(P, pedChild.matrix); pedArmUL.setMatrixAt(k, mArmLM);
      // 左前臂
      pedChild.position.set(0, -0.255, 0); pedChild.rotation.set(aFxL, 0, 0); pedChild.updateMatrix();
      mForeLM.multiplyMatrices(mArmLM, pedChild.matrix); pedArmFL.setMatrixAt(k, mForeLM);
      // 右上臂
      pedChild.position.set(-0.222, 1.395, 0); pedChild.rotation.set(aUxR, 0, -0.06); pedChild.updateMatrix();
      mArmRM.multiplyMatrices(P, pedChild.matrix); pedArmUR.setMatrixAt(k, mArmRM);
      // 右前臂
      pedChild.position.set(0, -0.255, 0); pedChild.rotation.set(aFxR, 0, 0); pedChild.updateMatrix();
      mForeRM.multiplyMatrices(mArmRM, pedChild.matrix); pedArmFR.setMatrixAt(k, mForeRM);

      // 手提包（挂在左手）
      if (p.bagType === 1) {
        pedChild.position.set(0, -0.06, 0); pedChild.rotation.set(-aFxL * 0.75, 0, 0); pedChild.updateMatrix();
        mTmp.multiplyMatrices(mForeLM, pedChild.matrix); pedBag.setMatrixAt(k, mTmp);
      } else pedBag.setMatrixAt(k, pedZero);
      // 双肩包（挂在躯干背后）
      if (p.bagType === 2) {
        pedChild.position.set(0, 0, 0); pedChild.rotation.set(0, 0, 0); pedChild.updateMatrix();
        mTmp.multiplyMatrices(mTorsoM, pedChild.matrix); pedPack.setMatrixAt(k, mTmp);
      } else pedPack.setMatrixAt(k, pedZero);
      // 雨伞（右下方的伞杆 + 头顶伞面；雨停则收起不可见）
      if (rainy) {
        pedChild.position.set(0.05, 0.99 + bob * 0.5, 0.1); pedChild.rotation.set(0.07 + Math.sin(p.phase) * 0.015, 0, -0.07); pedChild.updateMatrix();
        mTmp.multiplyMatrices(P, pedChild.matrix); pedUmb.setMatrixAt(k, mTmp);
      } else pedUmb.setMatrixAt(k, pedZero);

      pedTorso.setColorAt(k, tmpColor.setHex(p.shirt));
      pedArmUL.setColorAt(k, tmpColor.setHex(p.shirt).multiplyScalar(0.93));
      pedArmUR.setColorAt(k, tmpColor.setHex(p.shirt).multiplyScalar(0.93));
      pedArmFL.setColorAt(k, tmpColor.setHex(p.skin));
      pedArmFR.setColorAt(k, tmpColor.setHex(p.skin));
      pedLegL.setColorAt(k, tmpColor.setHex(p.pants));
      pedLegR.setColorAt(k, tmpColor.setHex(p.pants));
      pedHead.setColorAt(k, tmpColor.setHex(p.skin));
      pedHairS.setColorAt(k, tmpColor.setHex(p.hairCol));
      pedHairL.setColorAt(k, tmpColor.setHex(p.hairCol));
      pedBag.setColorAt(k, tmpColor.setHex(p.bagCol));
      pedPack.setColorAt(k, tmpColor.setHex(p.bagCol));
      pedUmb.setColorAt(k, tmpColor.setHex(p.umbCol));
      pedSkirt.setColorAt(k, tmpColor.setHex(p.skirtCol || p.pants || 0x333a48));
      pedHat.setColorAt(k, tmpColor.setHex(p.hatCol || 0x2a2f38));
    }
    for (const m of pedMeshes) {
      m.count = peds.length;
      m.instanceMatrix.needsUpdate = true;
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
    }
  }

  // ---------------- 昼夜环境更新 ----------------
  const PAL = {
    day: {
      top: new THREE.Color(0x2f6fc4), hor: new THREE.Color(0xd6e7f6), bot: new THREE.Color(0x9fb7c9),
      sun: new THREE.Color(0xfff1dc), hemiSky: new THREE.Color(0xcfe3ff), hemiGround: new THREE.Color(0x4f5b3c),
      water: new THREE.Color(0x2a5f8a), river: new THREE.Color(0x22608d),
      cloudLit: new THREE.Color(0xffffff), cloudShade: new THREE.Color(0xb3c1d4),
    },
    dusk: {
      top: new THREE.Color(0x3d4f8f), hor: new THREE.Color(0xff9055), bot: new THREE.Color(0x6b5960),
      sun: new THREE.Color(0xffa257), hemiSky: new THREE.Color(0xf2b58f), hemiGround: new THREE.Color(0x4a3f3a),
      water: new THREE.Color(0x3a4a68), river: new THREE.Color(0x46527c),
      cloudLit: new THREE.Color(0xffc496), cloudShade: new THREE.Color(0x6a587e),
    },
    night: {
      top: new THREE.Color(0x050a18), hor: new THREE.Color(0x152340), bot: new THREE.Color(0x0a101c),
      sun: new THREE.Color(0x000000), hemiSky: new THREE.Color(0x2c3f66), hemiGround: new THREE.Color(0x0c0f14),
      water: new THREE.Color(0x0a1626), river: new THREE.Color(0x0a1a2e),
      cloudLit: new THREE.Color(0x1c2538), cloudShade: new THREE.Color(0x0c1220),
    },
  };
  const RAIN = {
    top: new THREE.Color(0x4c5661), hor: new THREE.Color(0x808a94), bot: new THREE.Color(0x5e666e),
    cloudLit: new THREE.Color(0x9aa3ac), cloudShade: new THREE.Color(0x4b525a),
    hemi: new THREE.Color(0x9fb0c6), hemiGround: new THREE.Color(0x3a4038),
  };
  const cA = new THREE.Color(), cB = new THREE.Color();
  const sunDirV = new THREE.Vector3();

  function mixPal(key, day, dusk, out) {
    out.copy(PAL.night[key]).lerp(PAL.day[key], day).lerp(PAL.dusk[key], dusk);
    return out;
  }

  const WINTER_SKY = new THREE.Color(0x9fb7cf);
  const WINTER_SUN = new THREE.Color(0xdbe7f4);

  // ---------------- 渡轮（v2.3）：按 state.ferryRoutes 在码头之间往返的小船 ----------------
  const FERRY_CAP = 40;
  const ferryGeo = (() => {
    const parts = [
      paintGeo(new THREE.BoxGeometry(2.6, 0.7, 5.4).translate(0, 0.35, 0), 0xf4f6f8),
      paintGeo(new THREE.BoxGeometry(2.0, 0.9, 2.8).translate(0, 1.1, -0.3), 0x2f6fb0),
      paintGeo(new THREE.BoxGeometry(2.2, 0.18, 3.1).translate(0, 1.62, -0.3), 0xdfe6ee),
      paintGeo(new THREE.CylinderGeometry(0.22, 0.26, 1.1, 6).translate(0, 2.2, -0.9), 0xe7eaee),
    ];
    return mergeGeometries(parts, false);
  })();
  const ferryMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.5, metalness: 0.05 });
  const ferryMesh = new THREE.InstancedMesh(ferryGeo, ferryMat, FERRY_CAP);
  ferryMesh.count = 0; ferryMesh.frustumCulled = false; ferryMesh.castShadow = true;
  scene.add(ferryMesh);
  // v6.5：船只航迹——船尾渐宽的白色水花尾流
  const WAKE_PER = 4;
  const wakeMat = new THREE.MeshBasicMaterial({ color: 0xf2fbff, transparent: true, opacity: 0.34, depthWrite: false });
  const wakeMesh = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), wakeMat, FERRY_CAP * WAKE_PER);
  wakeMesh.count = 0; wakeMesh.frustumCulled = false; wakeMesh.renderOrder = 3;
  scene.add(wakeMesh);
  let ferryData = [];
  function syncFerries(s) {
    ferryData = [];
    const rs = (s && s.ferryRoutes) || [];
    for (let r = 0; r < rs.length && ferryData.length < FERRY_CAP; r++) {
      const A = rs[r][0], B = rs[r][1];
      if (!A || !B) continue;
      const ax = (A.x + 0.5) * CELL - HALF, az = (A.z + 0.5) * CELL - HALF;
      const bx = (B.x + 0.5) * CELL - HALF, bz = (B.z + 0.5) * CELL - HALF;
      const len = Math.hypot(bx - ax, bz - az) || 1;
      const nBoat = Math.min(2, FERRY_CAP - ferryData.length);
      for (let k = 0; k < nBoat; k++) ferryData.push({ ax, az, bx, bz, len, phase: (k * 0.5 + r * 0.21) % 1, speed: 6.2, dir: k ? -1 : 1 });
    }
    ferryMesh.count = ferryData.length;
  }
  function updateFerries(dt) {
    if (!ferryData.length) { if (wakeMesh.count) { wakeMesh.count = 0; wakeMesh.instanceMatrix.needsUpdate = true; } return; }
    const tt = performance.now() / 1000;
    const d = Math.min(dt || 0.016, 0.1);
    for (let i = 0; i < ferryData.length; i++) {
      const f = ferryData[i];
      f.phase += (f.speed * d) / f.len * f.dir;
      if (f.phase > 1) { f.phase = 1; f.dir = -1; } else if (f.phase < 0) { f.phase = 0; f.dir = 1; }
      const x = f.ax + (f.bx - f.ax) * f.phase, z = f.az + (f.bz - f.az) * f.phase;
      const yaw = Math.atan2(f.bx - f.ax, f.bz - f.az) + (f.dir < 0 ? Math.PI : 0);
      dummy.position.set(x, -0.62 + Math.sin(tt * 1.7 + i) * 0.06, z);
      dummy.rotation.set(Math.sin(tt * 1.3 + i * 2) * 0.03, yaw, Math.cos(tt * 1.1 + i) * 0.03);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      ferryMesh.setMatrixAt(i, dummy.matrix);
      // 尾流：沿船尾方向布置 4 段由窄到宽、由亮到淡的泡沫带
      const hx = (f.bx - f.ax) / f.len * f.dir, hz = (f.bz - f.az) / f.len * f.dir;
      for (let w = 0; w < WAKE_PER; w++) {
        const back = 3.4 + w * 2.25;
        const wd = 1.25 + w * 0.62;
        dummy.position.set(x - hx * back + Math.sin(tt * 2.1 + i + w) * 0.08, -0.46, z - hz * back);
        dummy.rotation.set(0, yaw, 0);
        dummy.scale.set(wd, 1, 3.0 + w * 0.5);
        dummy.updateMatrix();
        wakeMesh.setMatrixAt(i * WAKE_PER + w, dummy.matrix);
      }
    }
    dummy.rotation.set(0, 0, 0);
    dummy.scale.set(1, 1, 1);
    ferryMesh.instanceMatrix.needsUpdate = true;
    wakeMesh.count = ferryData.length * WAKE_PER;
    wakeMesh.instanceMatrix.needsUpdate = true;
  }

  // ---------------- 地铁（v2.4）：地面青色线路光带 + 站台圈 + 行驶列车的车厢 ----------------
  const METRO_SEG_CAP = 1600, METRO_TRAIN_CAP = 16, METRO_ST_CAP = 40;
  const metroLineMesh = new THREE.InstancedMesh(
    new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshBasicMaterial({ color: 0x22d3c5, transparent: true, opacity: 0.55, depthWrite: false }),
    METRO_SEG_CAP
  );
  metroLineMesh.count = 0; metroLineMesh.frustumCulled = false; metroLineMesh.renderOrder = 2; scene.add(metroLineMesh);
  const metroStMesh = new THREE.InstancedMesh(
    new THREE.CylinderGeometry(3.3, 3.3, 0.22, 18),
    new THREE.MeshBasicMaterial({ color: 0x2ec7bb, transparent: true, opacity: 0.42, depthWrite: false }),
    METRO_ST_CAP
  );
  metroStMesh.count = 0; metroStMesh.frustumCulled = false; metroStMesh.renderOrder = 2; scene.add(metroStMesh);
  const metroTrainMesh = new THREE.InstancedMesh(
    new THREE.BoxGeometry(1.9, 1.5, 6.4),
    new THREE.MeshStandardMaterial({ color: 0x2ec7bb, emissive: 0x18a89c, emissiveIntensity: 0.8, roughness: 0.4, metalness: 0.3 }),
    METRO_TRAIN_CAP
  );
  metroTrainMesh.count = 0; metroTrainMesh.frustumCulled = false; metroTrainMesh.castShadow = true; scene.add(metroTrainMesh);
  let metroData = [];
  function syncMetro(s) {
    metroData = [];
    let sn = 0, stn = 0;
    const rs = (s && s.metroRoutes) || [];
    for (let r = 0; r < rs.length; r++) {
      const A = rs[r].a, B = rs[r].b;
      if (!A || !B) continue;
      const ax = (A.x + 0.5) * CELL - HALF, az = (A.z + 0.5) * CELL - HALF;
      const bx = (B.x + 0.5) * CELL - HALF, bz = (B.z + 0.5) * CELL - HALF;
      const dx = bx - ax, dz = bz - az, len = Math.hypot(dx, dz) || 1;
      const nSeg = Math.min(64, Math.ceil(len / CELL));
      const yaw = Math.atan2(dx, dz);
      for (let k = 0; k < nSeg && sn < METRO_SEG_CAP; k++) {
        const t = (k + 0.5) / nSeg;
        dummy.position.set(ax + dx * t, 0.16, az + dz * t);
        dummy.rotation.set(0, yaw, 0);
        dummy.scale.set(1.5, 0.06, len / nSeg);
        dummy.updateMatrix();
        metroLineMesh.setMatrixAt(sn++, dummy.matrix);
      }
      for (const P of [A, B]) {
        if (stn >= METRO_ST_CAP) break;
        const [px, pz] = cellToWorld(P.x, P.z);
        dummy.position.set(px, 0.14, pz);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        metroStMesh.setMatrixAt(stn++, dummy.matrix);
      }
      const nT = Math.min(2, METRO_TRAIN_CAP - metroData.length);
      for (let k = 0; k < nT; k++) metroData.push({ ax, az, bx, bz, len, phase: (k * 0.5 + r * 0.17) % 1, speed: 14, dir: k ? -1 : 1 });
    }
    metroLineMesh.count = sn; metroLineMesh.instanceMatrix.needsUpdate = true;
    metroStMesh.count = stn; metroStMesh.instanceMatrix.needsUpdate = true;
    metroTrainMesh.count = metroData.length;
    dummy.rotation.set(0, 0, 0); dummy.scale.set(1, 1, 1);
  }
  function updateMetro(dt) {
    if (!metroData.length) return;
    const d = Math.min(dt || 0.016, 0.1);
    for (let i = 0; i < metroData.length; i++) {
      const m = metroData[i];
      m.phase += (m.speed * d) / m.len * m.dir;
      if (m.phase > 1) { m.phase = 1; m.dir = -1; } else if (m.phase < 0) { m.phase = 0; m.dir = 1; }
      const x = m.ax + (m.bx - m.ax) * m.phase, z = m.az + (m.bz - m.az) * m.phase;
      const yaw = Math.atan2(m.bx - m.ax, m.bz - m.az) + (m.dir < 0 ? Math.PI : 0);
      dummy.position.set(x, 1.05, z);
      dummy.rotation.set(0, yaw, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      metroTrainMesh.setMatrixAt(i, dummy.matrix);
    }
    metroTrainMesh.instanceMatrix.needsUpdate = true;
    dummy.rotation.set(0, 0, 0);
  }

  // ---------------- 区域解锁（v2.3）：已解锁边界立黄色界桩；扩地工具模式高亮可解锁地块 ----------------
  const FENCE_CAP = 1100, EXPAND_CAP = 110;
  const fenceMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(0.45, 4.4, 0.45).translate(0, 2.2, 0), new THREE.MeshStandardMaterial({ color: 0xffd24d, emissive: 0xffa800, emissiveIntensity: 0.75, roughness: 0.45 }), FENCE_CAP);
  fenceMesh.count = 0; fenceMesh.frustumCulled = false; scene.add(fenceMesh);
  const expandMat = new THREE.MeshBasicMaterial({ color: 0xffe066, transparent: true, opacity: 0.22, depthWrite: false });
  const expandGeo = new THREE.PlaneGeometry(TILE * CELL - 2, TILE * CELL - 2).rotateX(-Math.PI / 2);
  const expandMesh = new THREE.InstancedMesh(expandGeo, expandMat, EXPAND_CAP);
  expandMesh.count = 0; expandMesh.frustumCulled = false; expandMesh.renderOrder = 4; scene.add(expandMesh);
  function tileAdjUnlocked(s, tx, tz) {
    for (const [dx, dz] of DIRS4) {
      const nx = tx + dx, nz = tz + dz;
      if (nx < 0 || nz < 0 || nx >= TILES || nz >= TILES) continue;
      if (s.unlocked[nz * TILES + nx]) return true;
    }
    return false;
  }
  function syncUnlock(s, showTiles) {
    let fn = 0, en = 0;
    if (!s || !s.unlocked) { fenceMesh.count = 0; expandMesh.count = 0; return; }
    const TM = terrainMap();
    const postY = (x, z) => {
      const i = clamp(z, 0, N - 1) * N + clamp(x, 0, N - 1);
      return TM.hill[i] > 0 ? TM.hill[i] : -TM.depth[i] * RIVER.depth;
    };
    for (let tz = 0; tz < TILES; tz++) {
      for (let tx = 0; tx < TILES; tx++) {
        const tid = tz * TILES + tx;
        if (!s.unlocked[tid]) {
          if (showTiles && en < EXPAND_CAP && tileAdjUnlocked(s, tx, tz)) {
            dummy.position.set((tx + 0.5) * TILE * CELL - HALF, 0.6, (tz + 0.5) * TILE * CELL - HALF);
            dummy.rotation.set(0, 0, 0); dummy.scale.set(1, 1, 1); dummy.updateMatrix();
            expandMesh.setMatrixAt(en++, dummy.matrix);
          }
          continue;
        }
        // 四条边：邻格属于未解锁区块或出界 → 每 3 格立一根界桩
        for (let k = 0; k < TILE; k += 3) {
          const cx = tx * TILE + k, cz = tz * TILE + k;
          const edge = (ox, oz, wx, wz) => {
            if (fn >= FENCE_CAP) return;
            const nx = Math.floor(ox / TILE), nz = Math.floor(oz / TILE);
            if (ox >= 0 && oz >= 0 && ox < N && oz < N && s.unlocked[nz * TILES + nx]) return;
            dummy.position.set(wx, postY(Math.floor(ox), Math.floor(oz)), wz);
            dummy.rotation.set(0, 0, 0); dummy.scale.set(1, 1, 1); dummy.updateMatrix();
            fenceMesh.setMatrixAt(fn++, dummy.matrix);
          };
          edge(cx, tz * TILE - 1, (cx + 0.5) * CELL - HALF, tz * TILE * CELL - HALF); // 北边
          edge(cx, (tz + 1) * TILE, (cx + 0.5) * CELL - HALF, (tz + 1) * TILE * CELL - HALF); // 南边
          edge(tx * TILE - 1, cz, tx * TILE * CELL - HALF, (cz + 0.5) * CELL - HALF); // 西边
          edge((tx + 1) * TILE, cz, (tx + 1) * TILE * CELL - HALF, (cz + 0.5) * CELL - HALF); // 东边
        }
      }
    }
    fenceMesh.count = fn; fenceMesh.instanceMatrix.needsUpdate = true;
    expandMesh.count = en; expandMesh.instanceMatrix.needsUpdate = true;
  }

  // ---------------- 保存缩略图（v2.3）：把当前画面缩成 192×108 JPEG dataURL ----------------
  function thumbnail() {
    try {
      composer.render();
      const cv = document.createElement('canvas');
      cv.width = 192; cv.height = 108;
      cv.getContext('2d').drawImage(renderer.domElement, 0, 0, 192, 108);
      return cv.toDataURL('image/jpeg', 0.62);
    } catch (_) { return ''; }
  }

  // ============ v4.0：对外高速装饰（收费站龙门架 / 高速路灯）、城外远景天际线、烟花庆祝 ============
  const extDecorGroup = new THREE.Group();
  scene.add(extDecorGroup);
  const extLampMat = new THREE.MeshStandardMaterial({ color: 0x6e6650, emissive: 0xffd98a, emissiveIntensity: 0, roughness: 0.6 });
  let extDecorSig = '';
  function rebuildExtDecor(s) {
    const ext = s.external;
    const sig = getActiveMapId() + '|' + (ext && ext.stubs ? ext.stubs.map((st) => st.id + ':' + st.cells.length + ':' + (st.connected ? 1 : 0)).join('|') : '');
    if (sig === extDecorSig) return;
    extDecorSig = sig;
    while (extDecorGroup.children.length) { extDecorGroup.remove(extDecorGroup.children[0]); }
    if (!ext || !ext.stubs) return;
    const metal = new THREE.MeshStandardMaterial({ color: 0x3a4048, roughness: 0.6, metalness: 0.5 });
    const signMat = new THREE.MeshStandardMaterial({ color: 0x1f7a42, roughness: 0.7, emissive: 0x0c3a1c, emissiveIntensity: 0.5 });
    for (const st of ext.stubs) {
      // 入口 + 末端各一座龙门架（收费站）：两根立柱 + 横梁 + 绿色路牌
      for (const ci of [0, st.cells.length - 1]) {
        const [cx, cz] = cellToWorld(st.cells[ci][0], st.cells[ci][1]);
        const g = new THREE.Group();
        g.position.set(cx, 0, cz);
        g.rotation.y = st.id === 0 ? 0 : Math.PI / 2; // 西侧高速沿 x 方向 → 龙门架横跨 z；北侧反过来
        const beam = new THREE.Mesh(new THREE.BoxGeometry(18, 1.1, 1.6), metal); beam.position.y = 7.2; g.add(beam);
        const sign = new THREE.Mesh(new THREE.BoxGeometry(9.5, 2.3, 0.4), signMat); sign.position.set(0, 8.9, 0.25); g.add(sign);
        for (const sgn of [-1, 1]) { const p = new THREE.Mesh(new THREE.BoxGeometry(0.9, 7.4, 0.9), metal); p.position.set(sgn * 8.4, 3.7, 0); g.add(p); }
        extDecorGroup.add(g);
      }
      // 沿高速每隔 10 格一盏路灯（夜里发光）
      for (let q = 5; q < st.cells.length; q += 10) {
        const c = st.cells[q], prev = st.cells[q - 1];
        const [wx, wz] = cellToWorld(c[0], c[1]);
        const horizontal = c[0] !== prev[0];
        const ox = horizontal ? 0 : 3.5, oz = horizontal ? 3.5 : 0;
        const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.17, 8.4, 6), metal);
        pole.position.set(wx + ox, 4.2, wz + oz); extDecorGroup.add(pole);
        const head = new THREE.Mesh(new THREE.SphereGeometry(0.46, 8, 6), extLampMat);
        head.position.set(wx + ox, 8.5, wz + oz); extDecorGroup.add(head);
      }
    }
    // v6.1：移除原先漂浮在地图边界外水面上的远景楼群剪影（各图边界外都是海面，方块像浮在水上的石块）
    // 城外方向感改由高速入口的龙门架 + 路灯表达
  }
  // 烟花：打通外部城市 / 里程碑庆祝
  const FW_N = 200;
  const fwPos = new Float32Array(FW_N * 3), fwVel = new Float32Array(FW_N * 3);
  const fwGeo = new THREE.BufferGeometry();
  fwGeo.setAttribute('position', new THREE.BufferAttribute(fwPos, 3));
  const fwMat = new THREE.PointsMaterial({ size: 1.8, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending, color: 0xffd36b, toneMapped: false, sizeAttenuation: true });
  const fwPoints = new THREE.Points(fwGeo, fwMat);
  fwPoints.frustumCulled = false; fwPoints.visible = false; fwPoints.renderOrder = 7;
  scene.add(fwPoints);
  let fwLife = 0;
  const FW_COLS = [0xffd36b, 0xff7b6b, 0x7be0ff, 0xb68cff, 0x8dff9a, 0xff9ad5];
  function celebrateWorld(wx, wz, oy) {
    const y0 = oy === undefined ? 22 : oy;
    for (let i = 0; i < FW_N; i++) {
      fwPos[i * 3] = wx; fwPos[i * 3 + 1] = y0; fwPos[i * 3 + 2] = wz;
      const th = Math.random() * Math.PI * 2, ph = Math.acos(2 * Math.random() - 1), sp = 7 + Math.random() * 14;
      fwVel[i * 3] = Math.sin(ph) * Math.cos(th) * sp;
      fwVel[i * 3 + 1] = Math.cos(ph) * sp * 0.95 + 5;
      fwVel[i * 3 + 2] = Math.sin(ph) * Math.sin(th) * sp;
    }
    fwMat.color.setHex(FW_COLS[(Math.random() * FW_COLS.length) | 0]);
    fwLife = 1; fwPoints.visible = true; fwMat.opacity = 1;
    fwGeo.attributes.position.needsUpdate = true;
  }
  function updateFireworks(dt) {
    if (fwLife <= 0) return;
    fwLife -= dt * 0.5;
    if (fwLife <= 0) { fwLife = 0; fwPoints.visible = false; return; }
    for (let i = 0; i < FW_N; i++) {
      fwVel[i * 3 + 1] -= 12 * dt;
      fwPos[i * 3] += fwVel[i * 3] * dt; fwPos[i * 3 + 1] += fwVel[i * 3 + 1] * dt; fwPos[i * 3 + 2] += fwVel[i * 3 + 2] * dt;
    }
    fwGeo.attributes.position.needsUpdate = true;
    fwMat.opacity = Math.min(1, fwLife * 1.9);
    fwMat.size = 1.1 + (1 - fwLife) * 1.7;
  }

  let wxPartAcc = 0;
  function updateEnv(s, dt) {
    // v6.0：雨雪粒子改 30Hz 累积步长驱动（与帧率解耦，高刷屏不重复算、暴雨暴雪 CPU 减半）
    const _wxDt0 = Math.min(dt || 0.016, 0.05);
    wxPartAcc += _wxDt0;
    let wxDt = 0;
    if (wxPartAcc >= 0.031) { wxDt = Math.min(0.1, wxPartAcc); wxPartAcc = 0; }
    const dte = Math.min(dt || 0.016, 0.1);
    rebuildExtDecor(s);
    updateFireworks(dte);
    // v2.7：建筑生长弹跳 + 拆楼扬尘粒子
    updateBuildingAnims();
    updateDust(dte);
    // v2.2：近裁剪面随镜头距离自适应——拉远时抬高 near，深度缓冲精度提升几十倍，
    // 否则 4000 单位宽的大地图在远景俯瞰时，地面与水面（y=-0.85）会在深度上打架出现一条条横向条纹
    {
      const camD = camera.position.distanceTo(controls.target);
      const wantNear = clamp(camD * 0.035, 1, 220);
      if (Math.abs(wantNear - camera.near) > wantNear * 0.08) { camera.near = wantNear; camera.updateProjectionMatrix(); }
      // v2.3：树木远景 LOD——镜头拉远到 1500 外换低模替身（v2.4：低画质预设下 900 就切换，更省性能）
      setTreeLod(camD > (lowFx ? 900 : 1500));
    }
    // v2.4 洪水：事件期间水面平滑抬升，沿岸低洼格被淹
    {
      const targetY = -0.85 + (s.floodLvl || 0) * 0.62;
      if (Math.abs(water.position.y - targetY) > 0.004) water.position.y += (targetY - water.position.y) * Math.min(1, dte * 0.9);
    }
    const CYCLE_DAYS = 120;
    const frac = ((((s.day + (s._dayAcc || 0)) / CYCLE_DAYS) + 0.375) % 1 + 1) % 1;
    const hour = frac * 24;
    const a = ((hour - 6) / 12) * Math.PI;
    const elev = Math.sin(a);
    const day = smoothstep(-0.08, 0.24, elev);
    const dusk = Math.max(0, 1 - Math.abs(elev - 0.05) / 0.28);
    const lampF = 1 - smoothstep(0.02, 0.22, elev);

    // ---- 四季：按 360 天一年的月份划分 春(3-5) 夏(6-8) 秋(9-11) 冬(12-2)，带平滑过渡 ----
    const dayF = ((s.day + (s._dayAcc || 0)) % 360 + 360) % 360;
    const m0 = dayF / 30; // 0 = 1 月 1 日 … 11 = 12 月
    const monthNow = Math.floor(m0) + 1;
    const seasonKey = (monthNow === 12 || monthNow <= 2) ? 'winter' : monthNow <= 5 ? 'spring' : monthNow <= 8 ? 'summer' : 'autumn';
    let winterF = 0; // 冬季强度（积雪 / 下雪 / 冷色天空）
    if (m0 >= 11 || m0 < 1.5) winterF = 1;                       // 12 月 ~ 2 月半：满冬
    else if (m0 >= 10.5) winterF = (m0 - 10.5) / 0.5;            // 11 月下半月渐入
    else if (m0 < 2.0) winterF = 1 - (m0 - 1.5) / 0.5;           // 2 月下半月渐出
    const autumnF = clamp(1 - Math.abs(m0 - 9.5) / 1.5, 0, 1) * (1 - winterF); // 秋色（10 月最浓）
    const springF = clamp(1 - Math.abs(m0 - 3.5) / 1.5, 0, 1) * (1 - winterF); // 春色（4 月最浓）
    if (seasonKey !== curSeasonKey) {
      curSeasonKey = seasonKey;
      try { applySeasonTints(); applyStreetSeasonTints(); } catch (_) {}
    }

    // 降水：v5.0 改为读取模拟层的 s.wx（晴 / 雨 / 暴雨雷暴 / 小雪 / 暴雪 / 大雾 / 大风）
    const dd = (((s.day + (s._dayAcc || 0)) % 15) + 15) % 15;
    const wPow = Math.max(0.3, Math.min(1, s.weatherPower === undefined ? 1 : s.weatherPower));
    const wxNow = s.wx || null;
    let rainF, snowF, fogF = 0, windyF = 0, wKind = 'clear';
    if (wxNow) {
      wKind = wxNow.kind || 'clear';
      fogF = wxNow.fog || 0;
      windyF = Math.max(0, Math.min(1, ((wxNow.windMul || 1) - 1) / 1.2));
      rainF = clamp(wxNow.rain || 0, 0, 1) * (0.78 + 0.22 * wPow);
      snowF = clamp(Math.max(winterF * 0.12, wxNow.snow || 0), 0, 1.15);
    } else {
      const precip = smoothstep(10.0, 10.8, dd) * (1 - smoothstep(13.6, 14.4, dd));
      rainF = precip * (1 - winterF) * (0.55 + 0.45 * wPow);
      snowF = winterF * (0.42 + 0.58 * Math.min(1, precip * (0.55 + 0.5 * wPow)));
    }
    weatherKindCur = wKind; fogCur = fogF; windyCur = windyF;
    const wWx = (s.wind && s.wind.x) || 0.6, wWz = (s.wind && s.wind.z) || 0.3;
    const wLen = Math.hypot(wWx, wWz) || 1, wUx = wWx / wLen, wUz = wWz / wLen;
    const windK = Math.min(2.0, wLen * 1.7);
    windKLast = windK;
    // v2.7：积雪累积——入冬后越积越厚（慢慢变白），开春随 winterF 消退
    snowAccum += ((winterF > 0.15 ? Math.min(1, 0.45 + 0.55 * winterF + 0.12 * snowF) : 0) - snowAccum) * Math.min(1, dte * (0.2 + 0.5 * snowF));
    // v2.7：夜间亮灯系数随入住率（住宅入住 × 岗位就业）变化：新城区 / 空楼偏暗，住满后灯火通明
    {
      const st0 = s.stats || {};
      const occR = st0.resCap > 0 ? Math.min(1, (s.pop || 0) / st0.resCap) : 0;
      const occJ = st0.jobCap > 0 ? Math.min(1, (s.jobsFilled || 0) / st0.jobCap) : 0;
      const litT = (st0.total > 0) ? (0.45 + 0.55 * Math.min(1, occR * 0.65 + occJ * 0.35 + 0.08)) : 0.45;
      litFCur += (litT - litFCur) * Math.min(1, dte * 0.9);
    }
    rainFCur = rainF;
    wetCur = rainF;
    lastRainF = rainF; lastSnowF = snowF; lastWPow = wPow;
    rushCur = rushFactor(s);
    sigClock += Math.min(dt || 0.016, 0.05);
    sigAdaptAcc += Math.min(dt || 0.016, 0.05);
    if (sigAdaptAcc >= 2.5) { sigAdaptAcc = 0; adaptSignals(s); }

    sunDirV.set(Math.cos(a) * 0.88, Math.sin(a), 0.42).normalize();
    // v6.0 季节日照：冬季太阳低垂（正午高度 ×0.72、偏南）、夏季高悬（×1.06）
    {
      const seasY = s.season === 0 ? 0.72 : s.season === 2 ? 1.06 : 0.94;
      const seasZ = s.season === 0 ? 0.58 : s.season === 2 ? 0.3 : 0.42;
      sunDirV.set(Math.cos(a) * 0.88, Math.sin(a) * seasY, seasZ).normalize();
    }
    // 高精度跟随阴影：阴影相机（±310m）始终罩住镜头注视点，按 4m 栅格对齐防抖
    sun.target.position.set(Math.round(controls.target.x / 4) * 4, 0, Math.round(controls.target.z / 4) * 4);
    sun.target.updateMatrixWorld();
    if (elev > -0.02) sun.position.copy(sunDirV).multiplyScalar(560).add(sun.target.position);
    sun.intensity = Math.pow(Math.max(elev, 0), 0.55) * 3.4 * (1 - 0.74 * rainF) * (1 - 0.2 * winterF);
    sun.color.copy(PAL.day.sun).lerp(PAL.dusk.sun, clamp(1 - elev / 0.32, 0, 1));
    if (winterF > 0.001) sun.color.lerp(WINTER_SUN, 0.35 * winterF);
    // v5.0 黄金时刻：日出 / 日落前后（太阳高度 0.12~0.30）暖金色斜射，玻璃与地面被染金、影子拉长
    const goldF = Math.max(0, 1 - Math.abs(elev - 0.2) / 0.17) * (1 - 0.75 * rainF) * (1 - fogF);
    if (goldF > 0.001) {
      sun.color.lerp(GOLD_SUN, goldF * 0.62);
      sun.intensity *= 1 + 0.22 * goldF;
    }
    moon.intensity = (1 - day) * 0.5 * (1 - 0.4 * rainF);
    // v6.0 夜空：月亮圆盘随夜景升起 + 星空（受云雨遮挡）
    {
      const nf = (1 - smoothstep(-0.02, 0.2, elev)) * (1 - 0.9 * rainF) * (1 - 0.55 * fogF);
      const tx = controls.target.x, tz = controls.target.z;
      const mdx = -sunDirV.x, mdy = Math.max(0.2, -sunDirV.y + 0.3), mdz = -sunDirV.z;
      moonDisc.position.set(tx + mdx * 780, 60 + mdy * 520, tz + mdz * 780);
      moonDisc.visible = nf > 0.03;
      moonDisc.material.opacity = Math.min(0.95, nf * 1.05);
      moon.position.set(tx + mdx * 380, 120 + mdy * 280, tz + mdz * 380);
      moon.intensity = nf * 0.62;
      starsMat.opacity = nf * 0.95;
      starsPts.visible = nf > 0.05;
      if (starsPts.visible) {
        starsPts.position.set(tx, 0, tz);
        starsPts.rotation.y = (s.day + (s._dayAcc || 0)) * 0.02;
      }
    }
    // 大雾 / 暴雪 / 大风对光照与能见度的影响
    if (fogF > 0.001) sun.intensity *= 1 - 0.42 * fogF;
    if (wKind === 'windy') sun.intensity *= 1.05;

    hemi.intensity = (0.2 + 0.4 * day + 0.12 * dusk) * (1 + 0.12 * rainF);
    hemi.color.copy(mixPal('hemiSky', day, dusk, cA));
    hemi.groundColor.copy(mixPal('hemiGround', day, dusk, cB));
    if (rainF > 0.001) {
      hemi.color.lerp(RAIN.hemi, rainF * 0.7);
      hemi.groundColor.lerp(RAIN.hemiGround, rainF * 0.5);
    }
    if (goldF > 0.001) { hemi.color.lerp(GOLD_SUN, goldF * 0.22); hemi.groundColor.lerp(GOLD_SUN, goldF * 0.12); }

    const u = skyMat.uniforms;
    u.topColor.value.copy(mixPal('top', day, dusk * 0.8, cA));
    u.horizonColor.value.copy(mixPal('hor', day, dusk * 0.9, cB));
    u.bottomColor.value.copy(mixPal('bot', day, dusk, cA));
    u.sunDir.value.copy(sunDirV);
    const glow = Math.max(0, Math.min(1, elev * 5 + 0.8));
    cA.copy(PAL.day.sun).lerp(PAL.dusk.sun, clamp(1 - elev / 0.3, 0, 1)).multiplyScalar(glow * 1.8);
    u.sunGlow.value.copy(cA);
    u.nightMix.value = 1 - day;
    // 云：白天中等覆盖、黄昏偏多且染橙、夜里若隐若现；雨天乌云压满
    u.cloudAmount.value = 0.14 + 0.42 * day + 0.26 * dusk;
    u.cloudAmount.value += (0.96 - u.cloudAmount.value) * rainF;
    u.cloudLit.value.copy(mixPal('cloudLit', day, dusk, cA));
    u.cloudShade.value.copy(mixPal('cloudShade', day, dusk, cB));
    if (winterF > 0.001) {
      // 冬天：天空偏冷灰蓝，云层压得更厚一点
      u.topColor.value.lerp(WINTER_SKY, winterF * 0.28);
      u.horizonColor.value.lerp(WINTER_SKY, winterF * 0.32);
      u.bottomColor.value.lerp(WINTER_SKY, winterF * 0.2);
      u.cloudAmount.value = Math.min(1, u.cloudAmount.value + 0.14 * winterF);
    }
    if (rainF > 0.001) {
      const rf = rainF * (0.35 + 0.6 * day);
      u.topColor.value.lerp(RAIN.top, rf);
      u.horizonColor.value.lerp(RAIN.hor, rf);
      u.bottomColor.value.lerp(RAIN.bot, rainF * 0.7);
      u.cloudLit.value.lerp(RAIN.cloudLit, rf * 0.85);
      u.cloudShade.value.lerp(RAIN.cloudShade, rf * 0.9);
      u.sunGlow.value.multiplyScalar(1 - 0.8 * rainF);
    }
    u.time.value += dt || 0.016;
    lampFCur = lampF;

    scene.fog.color.copy(u.horizonColor.value);
    // 雾距随镜头拉远同步推远：整体俯瞰（v2.1 大地图）时不会把湖泊山丘洗成一片白雾
    const fogCamD = camera.position.distanceTo(controls.target);
    const fogZoom = Math.max(0, fogCamD - 520);
    scene.fog.near = 820 + fogZoom * 0.78 - 520 * rainF - 360 * snowF;
    scene.fog.far = 2500 + fogZoom * 2.4 - 1350 * rainF - 820 * snowF;
    // v5.0：大雾天——能见度骤降、天色灰白、远景隐没（车灯会自动亮起）
    if (fogF > 0.001) {
      const fc = cB.setHex(0xc9d3da);
      scene.fog.color.lerp(fc, fogF * 0.85);
      scene.fog.near = Math.max(45, scene.fog.near - 640 * fogF);
      scene.fog.far = Math.max(300, scene.fog.far - 1850 * fogF);
      u.horizonColor.value.lerp(fc, fogF * 0.7);
      u.bottomColor.value.lerp(fc, fogF * 0.55);
      u.topColor.value.lerp(cB.setHex(0x9fb0bd), fogF * 0.4);
    }
    // v4.0：暴风雨 / 大雪的白茫茫压迫感——雪天把地平线压成冷灰白，雨雾让远景更快隐没
    sky.position.copy(camera.position); // v2.2：天空穹顶跟随相机，拉远后地平线仍然正确
    if (snowF > 0.02) {
      const sf = Math.min(1, snowF * 1.25);
      u.horizonColor.value.lerp(WINTER_SKY, sf * 0.42);
      u.bottomColor.value.lerp(WINTER_SKY, sf * 0.34);
      u.topColor.value.lerp(WINTER_SKY, sf * 0.24);
    }
    // v4.0：雷暴闪电——暴雨时随机一闪（照亮云层 + 地面 + 曝光），主循环据此触发雷声；v5.0：雷暴天必有闪电
    if (dt && (wKind === 'storm' || rainF > 0.52)) {
      ltNext -= dt;
      if (ltNext <= 0) { ltFlash = 1; ltCount++; ltNext = 4.5 + Math.random() * 7.5; }
    }
    ltFlash *= Math.exp(-(dt || 0.016) * 7.5);
    if (ltFlash > 0.012) {
      const lc = new THREE.Color(0xeaf2ff);
      u.cloudLit.value.lerp(lc, ltFlash * 0.9);
      u.horizonColor.value.lerp(lc, ltFlash * 0.4);
      u.topColor.value.lerp(lc, ltFlash * 0.28);
      sun.intensity += ltFlash * 2.4;
      lightningLight.intensity = ltFlash * 5.5;
      lightningLight.position.set(controls.target.x + (ltCount % 2 ? 140 : -100), 320, controls.target.z - 90);
      lightningLight.target.position.set(controls.target.x, 0, controls.target.z);
      renderer.toneMappingExposure += ltFlash * 0.3;
    } else if (lightningLight.intensity > 0) lightningLight.intensity = 0;
    renderer.toneMappingExposure = 1.04 - 0.12 * rainF - 0.05 * snowF;

    // 雨天：湿润路面（粗糙度降低、颜色压暗、带一点镜面反射）+ 雨丝粒子
    const wet = rainF;
    ground.material.roughness = 0.95 - 0.46 * wet;
    // 季节地表底色：春偏嫩绿 / 夏原色 / 秋偏金黄 / 冬偏冷灰（积雪由地面着色器按世界坐标混合，不随镜头移动）
    const sgR = 1 + 0.02 * springF + 0.16 * autumnF - 0.03 * winterF;
    const sgG = 1 + 0.07 * springF - 0.26 * autumnF - 0.05 * winterF;
    const sgB = 1 - 0.06 * springF - 0.78 * autumnF - 0.06 * winterF;
    ground.material.color.setRGB(sgR * (1 - 0.36 * wet), sgG * (1 - 0.34 * wet), sgB * (1 - 0.28 * wet));
    // v6.1：冬季积雪量交给地面材质 uniform（世界锚定）；同时让岩石贴花也随冬季泛白一点
    snowAmtU.value = clamp((0.80 + 0.15 * snowAccum) * winterF, 0, 0.96);
    if (winterF > 0.01) {
      const sa = snowAccum * winterF;
      ground.material.color.r += (0.80 - ground.material.color.r) * sa * 0.20;
      ground.material.color.g += (0.84 - ground.material.color.g) * sa * 0.20;
      ground.material.color.b += (0.90 - ground.material.color.b) * sa * 0.20;
    }
    rockMat.color.setRGB(1 - 0.12 * winterF, 1 - 0.09 * winterF, 1 - 0.03 * winterF);
    asphaltMat.roughness = 0.92 - 0.6 * wet;
    asphaltMat.metalness = 0.24 * wet;
    asphaltMat.color.setRGB(1 - 0.32 * wet, 1 - 0.29 * wet, 1 - 0.22 * wet);
    walkMat.roughness = 0.9 - 0.5 * wet;
    walkMat.color.setRGB(0.847 * (1 - 0.3 * wet), 0.831 * (1 - 0.29 * wet), 0.792 * (1 - 0.25 * wet));
    deckMat.roughness = 0.9 - 0.6 * wet;
    deckMat.metalness = 0.24 * wet;
    deckMat.color.setRGB(0.812 * (1 - 0.32 * wet), 0.823 * (1 - 0.29 * wet), 0.839 * (1 - 0.22 * wet));
    // SSR 反射权重：河面常开；湿路面 / 人行道 / 桥面 / 草地按湿度开
    asphaltSsr.value = 0.78 * wet;
    walkSsr.value = 0.6 * wet;
    deckSsr.value = 0.88 * wet;
    groundSsr.value = 0.38 * wet;
    rainMat.opacity = 0.46 * Math.min(1, rainF * 1.5) * (0.62 + 0.38 * wPow);
    rainLines.visible = rainF > 0.02;
    if (rainLines.visible && wxDt > 0) {
      const dtR = wxDt;
      const cxR = controls.target.x, czR = controls.target.z;
      const activeN = Math.max(160, Math.floor(RAIN_N * Math.min(1, (0.3 + 0.7 * wPow) * Math.min(1, rainF * 1.35))));
      rainGeo.setDrawRange(0, activeN * 2);
      for (let i = 0; i < activeN; i++) {
        const k4 = i * 4;
        const sp = rainDrops[k4 + 3] * (0.82 + 0.32 * wPow) * (0.85 + ((i * 53) % 17) / 55);
        let y = rainDrops[k4 + 1] - sp * dtR;
        if (y < 0) y += RAIN_H;
        let x = rainDrops[k4] + wUx * windK * sp * 0.34 * dtR;
        let z = rainDrops[k4 + 2] + wUz * windK * sp * 0.34 * dtR;
        x = wrapBox(x, cxR, RAIN_W);
        z = wrapBox(z, czR, RAIN_D);
        rainDrops[k4] = x; rainDrops[k4 + 1] = y; rainDrops[k4 + 2] = z;
        const j = i * 6;
        // 雨丝：从雨滴位置沿速度反方向拖出尾迹（速度越快、雨越大，线越长）
        const lf = (0.042 + ((i * 29) % 7) * 0.005) * (0.7 + 0.55 * wPow);
        const wxR = wUx * windK * sp * 0.34, wzR = wUz * windK * sp * 0.34;
        rainPos[j] = x; rainPos[j + 1] = y; rainPos[j + 2] = z;
        rainPos[j + 3] = x - wxR * lf; rainPos[j + 4] = y + sp * lf; rainPos[j + 5] = z - wzR * lf;
      }
      rainGeo.attributes.position.needsUpdate = true;
    }

    // 雪：冬季雪花（世界坐标锚定：两层粒子——远处细雪 + 近处大朵，带风力漂移与涡旋）
    snowPtcMat.opacity = Math.min(0.95, 0.9 * snowF * (0.55 + 0.45 * day));
    snowBigMat.opacity = Math.min(0.9, 0.78 * snowF * (0.55 + 0.45 * day));
    snowPoints.visible = snowPtcMat.opacity > 0.03;
    snowBigPoints.visible = snowBigMat.opacity > 0.03;
    if ((snowPoints.visible || snowBigPoints.visible) && wxDt > 0) {
      const dtS = wxDt;
      const tt = performance.now() / 1000;
      const cxS = controls.target.x, czS = controls.target.z;
      const activeS = Math.max(160, Math.floor(SNOW_N * Math.min(1, 0.35 + 0.65 * snowF)));
      snowGeo.setDrawRange(0, activeS);
      snowGeo.attributes.position.needsUpdate = true;
      for (let i = 0; i < activeS; i++) {
        const k4 = i * 4;
        const f = 0.7 + ((i * 13) % 7) / 10;
        let y = snowDrops[k4 + 1] - snowDrops[k4 + 3] * f * dtS;
        if (y < 0) y += SNOW_H;
        let x = snowDrops[k4] + (wUx * windK * 3.6 + Math.sin(tt * 1.15 + i * 0.7) * 0.9) * dtS;
        let z = snowDrops[k4 + 2] + (wUz * windK * 3.6 + Math.cos(tt * 0.9 + i * 0.5) * 0.9) * dtS;
        x = wrapBox(x, cxS, SNOW_W); z = wrapBox(z, czS, SNOW_D);
        snowDrops[k4] = x; snowDrops[k4 + 1] = y; snowDrops[k4 + 2] = z;
        snowPos[i * 3] = x; snowPos[i * 3 + 1] = y; snowPos[i * 3 + 2] = z;
      }
      const activeB = Math.max(40, Math.floor(SNOW_BIG_N * Math.min(1, 0.4 + 0.6 * snowF)));
      snowBigGeo.setDrawRange(0, activeB);
      snowBigGeo.attributes.position.needsUpdate = true;
      for (let i = 0; i < activeB; i++) {
        const k4 = i * 4;
        const f = 0.75 + ((i * 13) % 7) / 10;
        let y = snowBig[k4 + 1] - snowBig[k4 + 3] * f * dtS;
        if (y < 0) y += 48;
        let x = snowBig[k4] + (wUx * windK * 3.0 + Math.sin(tt * 0.85 + i * 1.3) * 1.35) * dtS;
        let z = snowBig[k4 + 2] + (wUz * windK * 3.0 + Math.cos(tt * 0.7 + i * 0.9) * 1.35) * dtS;
        x = wrapBox(x, cxS, 130); z = wrapBox(z, czS, 130);
        snowBig[k4] = x; snowBig[k4 + 1] = y; snowBig[k4 + 2] = z;
        snowBigPos[i * 3] = x; snowBigPos[i * 3 + 1] = y; snowBigPos[i * 3 + 2] = z;
      }
    }

    // 秋：落叶粒子（世界坐标锚定，随风飘落）
    const leafF = clamp(autumnF * 1.2, 0, 1) * (0.55 + 0.45 * day);
    leafMat.opacity = leafF * 0.9;
    leafPoints.visible = leafF > 0.05;
    if (leafPoints.visible) {
      const dtL = Math.min(dt || 0.016, 0.08);
      const ttL = performance.now() / 1000;
      const cxL = controls.target.x, czL = controls.target.z;
      for (let i = 0; i < LEAF_N; i++) {
        let y = leafPos[i * 3 + 1] - (3.4 + (i % 5) * 0.35) * dtL;
        if (y < 0) y += LEAF_H;
        let x = leafPos[i * 3] + (wWx * 5.5 + Math.sin(ttL * 1.4 + i) * 0.8) * dtL;
        let z = leafPos[i * 3 + 2] + (wWz * 5.5 + Math.cos(ttL * 1.1 + i * 0.7) * 0.8) * dtL;
        x = wrapBox(x, cxL, LEAF_W); z = wrapBox(z, czL, LEAF_D);
        leafPos[i * 3] = x; leafPos[i * 3 + 1] = y; leafPos[i * 3 + 2] = z;
      }
      leafGeo.attributes.position.needsUpdate = true;
    }

    // v2.8：树随风轻轻摆动（uTime 推进相位）+ 云影缓慢随风飘移
    const swT = performance.now() / 1000;
    treeSwayT.value = swT * (0.72 + 0.42 * (s.windMul || 1)); // v5.0：大风天树摆更快、雾天更轻
    {
      const wxs = (s.wind && s.wind.x) || 0.6, wzs = (s.wind && s.wind.z) || 0.3;
      cloudMat.opacity = (0.085 + 0.05 * rainF) * day * (1 - 0.35 * winterF);
      cloudMesh.visible = dataViewMode === 'none' && cloudMat.opacity > 0.004;
      if (dt) {
        cloudTex.offset.x = (cloudTex.offset.x + wxs * dt * 0.0028) % 1;
        cloudTex.offset.y = (cloudTex.offset.y + wzs * dt * 0.0028) % 1;
        // v5.0：大风天云层移动加速（云速随风力倍率）
        if ((s.windMul || 1) > 1.05) { const extra = ((s.windMul || 1) - 1) * dt * 0.0022; cloudTex.offset.x = (cloudTex.offset.x + extra) % 1; cloudTex.offset.y = (cloudTex.offset.y - extra * 0.6) % 1; }
      }
    }

    // 夜景：亮灯窗户 + 路灯 + 泛光（v1.8：窗灯随机亮灭 + 玻璃反射随昼夜 / 天气 / 季节变化）
    const glassEnv = (0.55 + 0.55 * day) * (1 + 0.6 * rainF) * (1 + 0.12 * (1 - day)) * (1 - 0.1 * winterF) + goldF * 0.35;
    const lightT = performance.now() / 1000;
    const thT = THEME_TINTS[themeName] || THEME_TINTS.modern;
    for (const m of wallMats) {
      // v2.7：窗灯亮度乘上「入住率系数」litFCur（空城 / 空楼暗淡，住满后灯火通明）；v2.9：主题可放大灯光（未来霓虹）
      m.emissiveIntensity = lampF * 1.15 * (1 - 0.15 * rainF) * litFCur * (thT.lamp || 1);
      m.envMapIntensity = glassEnv * thT.env;
      if (m.userData.uLightT) m.userData.uLightT.value = lightT;
    }
    // 黄昏 / 黎明暖色调：给整幅画面叠一层金橙色，夜里退回中性偏冷
    gradePass.uniforms.uWarmAmt.value = Math.max(dusk * (1 - 0.55 * rainF) * (0.6 + 0.4 * (1 - winterF)), goldF * 0.55 * (1 - 0.6 * rainF));
    gradePass.uniforms.uSat.value = 1.06 + 0.1 * dusk + 0.12 * goldF;
    lampHeadMat.emissiveIntensity = (lampF * 4.5 + 0.04) * (1 - 0.15 * rainF);
    extLampMat.emissiveIntensity = lampF * 3.4; // v4.0：高速路灯夜里点亮
    bloom.strength = 0.18 + lampF * 0.3 + rainF * 0.06;
    scene.environmentIntensity = (0.22 + 0.78 * day) * (1 - 0.25 * rainF);
    waterMat.color.copy(mixPal('water', day, dusk, cA)).lerp(tmpColor.copy(palNow.water).multiplyScalar(0.48 + 0.64 * day), 0.62).multiplyScalar(1 - 0.3 * rainF);
    waterMat.envMapIntensity = 0.35 + 0.65 * day;
    waterShU.uTime.value += (dt || 0);
    waterShU.uShallow.value.copy(palNow.water).lerp(tmpColor.setHex(0xa8fff0), 0.85).multiplyScalar(0.32 + 0.72 * day);
    waterShU.uFoam.value.setRGB(0.72 + 0.28 * day, 0.78 + 0.22 * day, 0.80 + 0.20 * day);
    waterShU.uWind.value = clamp(windyCur + rainF * 0.8 + winterF * 0.2, 0, 1.6);
    waterShU.uIce.value = clamp(winterF * 1.15 - 0.18, 0, 0.92);
    waterShU.uRain.value = clamp(rainF, 0, 1);
    if (lakeNrm && dt) {
      lakeNrm.offset.x += dt * 0.010;
      lakeNrm.offset.y += dt * 0.007;
    }
    riverMat.color.copy(mixPal('river', day, dusk, cA)).lerp(tmpColor.copy(palNow.water).multiplyScalar(0.40 + 0.56 * day), 0.68).multiplyScalar(1 - 0.28 * rainF);
    riverShallowMat.color.copy(palNow.water).lerp(tmpColor.setHex(0xbfe6e2), 0.42).multiplyScalar(0.55 + 0.55 * day);
    // v5.0：污水超载时河流变浑变暗绿（读 s.sewOver），恢复后自然淡回
    if ((s.sewOver || 0) > 0.02) { const sf = Math.min(1, (s.sewOver || 0) * 1.2); riverMat.color.lerp(tmpColor.setHex(0x4a5a34), 0.5 * sf); }
    riverMat.envMapIntensity = 0.4 + 0.7 * day;
    if (dt) {
      // v2.3：波纹流向随风向轻微偏移
      waterNormal.offset.y -= dt * 0.16;
      if (s.wind) waterNormal.offset.x += (s.wind.x || 0) * dt * 0.035;
    }
    updateFerries(dt);

    // 拥堵路面变色 + 红绿灯相位
    updateTrafficColors(s);
    updateSignals();

    // 雨天水洼（随雨势出现）/ 彩虹（雨势渐小且有阳光时）
    puddleMat.opacity = Math.min(0.62, smoothstep(0.1, 0.75, rainF) * 0.62);
    puddleMesh.visible = puddleMat.opacity > 0.01;
    // v2.7：雨滴涟漪——镜头周围地面上一圈圈扩散、变细的细环
    {
      const ripF = smoothstep(0.22, 0.7, rainF) * (0.35 + 0.65 * day);
      ripMat.opacity = 0.42 * ripF;
      ripMesh.visible = ripF > 0.02;
      if (ripMesh.visible) {
        const cx0 = controls.target.x, cz0 = controls.target.z;
        ripAcc += dte;
        for (let i = 0; i < RIP_N; i++) {
          const r = ripData[i];
          r.phase += dte / r.dur;
          if (r.phase >= 1) {
            // 每轮结束（或初始化）在镜头注视点周围重新找一个落点
            const a = Math.random() * Math.PI * 2, rad = 6 + Math.random() * 52;
            r.x = cx0 + Math.cos(a) * rad; r.z = cz0 + Math.sin(a) * rad;
            r.phase = Math.min(r.phase - 1, 0.001);
            r.dur = 0.8 + Math.random() * 0.7; r.r0 = 0.35 + Math.random() * 0.5; r.r1 = 2.2 + Math.random() * 2.4;
          }
          const k = Math.min(1, r.phase);
          const rad = r.r0 + (r.r1 - r.r0) * k;
          ripDummy.position.set(r.x, 0.12, r.z);
          ripDummy.rotation.set(0, 0, 0);
          // 越扩越大但环越细：宽度随 k 收缩，视觉上像淡出
          ripDummy.scale.set(rad, 1, rad);
          ripDummy.updateMatrix();
          ripMesh.setMatrixAt(i, ripDummy.matrix);
        }
        ripMesh.instanceMatrix.needsUpdate = true;
      }
    }
    const rTarget = smoothstep(0.08, 0.35, rainF) * (1 - smoothstep(0.55, 0.9, rainF)) * smoothstep(0.05, 0.28, elev) * 0.8;
    rainbowF += (rTarget - rainbowF) * Math.min(1, (dt || 0.016) * 1.6);
    rainbow.visible = rainbowF > 0.015;
    if (rainbow.visible) {
      rainbow.material.opacity = rainbowF;
      rainbow.position.set(controls.target.x, -38, controls.target.z);
      rainbow.rotation.y = Math.atan2(camera.position.x - controls.target.x, camera.position.z - controls.target.z);
    }
    // 夜景细节：楼顶航空障碍灯闪烁 + 底层商铺暖光
    const blinkT = performance.now() / 1000;
    blinkMat.opacity = (0.2 + 0.8 * lampF) * (Math.sin(blinkT * 2.6) > 0.3 ? 1 : 0.18);
    glowMat.opacity = lampF * 0.5 + rainF * 0.04 + dusk * 0.12;
    glowMesh.visible = glowMat.opacity > 0.02 && !ghostMode;
    // 屋顶霓虹广告牌：入夜点亮，轻微呼吸闪烁
    neonMat.opacity = Math.min(1, (lampF * 0.96 + dusk * 0.32) * (0.9 + 0.1 * Math.sin(blinkT * 5.0)));
    neonMesh.visible = neonMat.opacity > 0.03 && !ghostMode;
    if (supplyLine.visible) {
      if (performance.now() > supplyHideAt) supplyLine.visible = false;
      else supplyLine.material.opacity = 0.6 + 0.35 * Math.sin(performance.now() / 180);
    }
    // ============ v5.0：地面材质分区 / 烟雾 / 雨夜倒影 / 季节植被细节 ============
    rebuildRockDetails();
    if (rockMesh.visible !== (dataViewMode === 'none')) rockMesh.visible = dataViewMode === 'none';
    // 1) 工厂烟囱 / 发电厂冷却塔烟雾：浓淡与当日污染 / 降雨联动，受 s.wind 吹偏
    {
      const frameTick = (frameNo || 0) % 90 === 0;
      if (frameTick) {
        smokeSrcList.length = 0;
        const pushSrc = (x, z, h, str) => {
          if (smokeSrcList.length >= 60) return;
          const [sx, sz] = cellToWorld(x, z);
          smokeSrcList.push({ wx: sx, wz: sz, h, str });
        };
        for (const p of (s.plants || [])) {
          if (p.spec === 'power1') pushSrc(p.x, p.z, 5.4, 0.8);
          else if (p.spec === 'power2') pushSrc(p.x, p.z, 7.6, 1.0);
          else if (p.spec === 'power3') pushSrc(p.x, p.z, 8.6, 0.45);
          else if (p.spec === 'garbage2') pushSrc(p.x, p.z, 5.0, 0.9);
        }
        let bn = 0;
        for (const b of (s.buildings || [])) {
          if (bn >= 36) break;
          if (b.type === 3 && b.level >= 2 && hashRnd(b.seed, 211) < 0.5) { pushSrc(b.x, b.z, 4.2 + b.level * 1.1, 0.7); bn++; }
        }
      }
      const srcN = smokeSrcList.length;
      const wantSmoke = srcN > 0 && dataViewMode === 'none';
      smokePoints.visible = wantSmoke && smokeMat.opacity > 0.01;
      if (wantSmoke) {
        const activeS = Math.min(SMOKE_N, srcN * 6);
        for (let i = 0; i < activeS; i++) {
          smokeAge[i] -= dte;
          if (smokeAge[i] <= 0) {
            const src = smokeSrcList[i % srcN];
            smokePos[i * 3] = src.wx + (hashRnd(i, 301) - 0.5) * 1.4;
            smokePos[i * 3 + 1] = src.h + (hashRnd(i, 302)) * 0.8;
            smokePos[i * 3 + 2] = src.wz + (hashRnd(i, 303) - 0.5) * 1.4;
            smokeLife[i] = 3.0 + hashRnd(i, 304) * 2.4;
            smokeAge[i] = smokeLife[i];
            smokeSrc[i] = src.str;
          } else {
            const sp = 2.4 + (1 - smokeAge[i] / (smokeLife[i] || 1)) * 2.2;
            smokePos[i * 3] += (wUx * 2.6 * windK + 0.35) * dte;
            smokePos[i * 3 + 1] += sp * dte;
            smokePos[i * 3 + 2] += wUz * 2.6 * windK * dte;
          }
        }
        smokeGeo.setDrawRange(0, activeS);
        smokeGeo.attributes.position.needsUpdate = true;
        const polAvg = (s.env && s.env.poll) || 0;
        smokeMat.opacity = clamp((0.3 + polAvg * 0.006) * (1 - 0.35 * rainF) * (0.65 + 0.35 * day), 0.06, 0.62);
      }
    }
    // 2) 雨夜车灯在湿路面上的拉长倒影（取车流实例位置与朝向）
    {
      const showRefl = rainF > 0.1 && dataViewMode === 'none' && carMesh.count > 0;
      reflMesh.visible = showRefl;
      if (showRefl) {
        let rn2 = 0;
        const maxR = Math.min(REFL_N, carMesh.count);
        for (let i = 0; i < maxR; i++) {
          carMesh.getMatrixAt(i, mTmp);
          const e = mTmp.elements;
          const px = e[12], py = e[13], pz = e[14];
          const fl = Math.hypot(e[8], e[10]) || 1;
          const fx2 = e[8] / fl, fz2 = e[10] / fl;
          dummy.position.set(px + fx2 * 4.6, 0.335, pz + fz2 * 4.6);
          dummy.rotation.set(0, Math.atan2(fx2, fz2), 0);
          dummy.scale.set(1, 1, 1);
          dummy.updateMatrix();
          reflMesh.setMatrixAt(rn2++, dummy.matrix);
        }
        reflMesh.count = rn2;
        reflMesh.instanceMatrix.needsUpdate = true;
        reflMat.opacity = clamp(0.3 * rainF + 0.28 * lampF * rainF + 0.1 * rainF * (1 - day), 0, 0.5);
        dummy.rotation.set(0, 0, 0);
      }
    }
    // 3) 季节植被细节：秋天树下行道落叶堆 / 冬天枝头挂雪（每 2 秒按当前树木实例重建一次）
    {
      detailT += dte;
      if (detailT > 2) {
        detailT = 0;
        let lpn = 0, scn = 0;
        const placePile = (mesh, maxN, yOff, pile) => {
          const n = Math.min(mesh.count, maxN);
          for (let i = 0; i < n; i++) {
            if (pile && lpn >= LEAF_PILE_N) break;
            if (!pile && scn >= SNOWCAP_N) break;
            mesh.getMatrixAt(i, mTmp);
            const e = mTmp.elements;
            if (pile) {
              dummy.position.set(e[12] + (hashRnd(i, 511) - 0.5) * 1.6, e[13] + yOff, e[14] + (hashRnd(i, 512) - 0.5) * 1.6);
              dummy.rotation.set(0, hashRnd(i, 513) * 6.28, 0);
              dummy.scale.set(0.7 + hashRnd(i, 514) * 0.9, 1, 0.7 + hashRnd(i, 515) * 0.9);
              dummy.updateMatrix();
              leafPileMesh.setMatrixAt(lpn++, dummy.matrix);
            } else {
              const sc = Math.hypot(e[0], e[1], e[2]) || 1;
              dummy.position.set(e[12], e[13] + yOff * sc, e[14]);
              dummy.rotation.set(0, 0, 0);
              dummy.scale.set(sc * 1.15, sc * 0.62, sc * 1.15);
              dummy.updateMatrix();
              snowCapMesh.setMatrixAt(scn++, dummy.matrix);
            }
          }
        };
        if (autumnF > 0.05) { placePile(streetTree, LEAF_PILE_N, 0.42, true); placePile(treeMesh, 500, 0.42, true); }
        if (winterF > 0.1) { placePile(treeMesh, 600, 4.4, false); placePile(pineMesh, 600, 4.0, false); placePile(streetTree, 500, 4.35, false); }
        leafPileMesh.count = lpn; leafPileMesh.instanceMatrix.needsUpdate = true;
        snowCapMesh.count = scn; snowCapMesh.instanceMatrix.needsUpdate = true;
        dummy.rotation.set(0, 0, 0); dummy.scale.set(1, 1, 1);
      }
      leafPileMat.opacity = Math.min(0.9, autumnF * 1.1) * (1 - 0.5 * snowF);
      leafPileMesh.visible = leafPileMesh.count > 0 && leafPileMat.opacity > 0.03 && dataViewMode === 'none';
      snowCapMat.opacity = Math.min(0.92, winterF * snowAccum * 1.2);
      snowCapMesh.visible = snowCapMesh.count > 0 && snowCapMat.opacity > 0.05 && dataViewMode === 'none';
    }
    // v5.0：游客点渲染（目的地 = 地标 + 公园 + 地标周边商业街）
    {
      const spots = s.tourism && s.tourism.spots ? s.tourism.spots : null;
      const vis = s.tourism ? Math.min(1, (s.tourism.visitors || 0) / 260) : 0;
      if (spots && spots.length && vis > 0.02) {
        const total = Math.min(TOURIST_N, Math.round(TOURIST_N * vis));
        const tt = (s.day || 0) * 0.35;
        for (let i = 0; i < total; i++) {
          const sp = spots[i % spots.length];
          const ang = i * 2.39996 + tt;
          const rr = 1.2 + ((i * 37) % 9) * 0.55;
          const wx = (sp.x + 0.5) * CELL - WORLD / 2 + Math.cos(ang) * rr;
          const wz = (sp.z + 0.5) * CELL - WORLD / 2 + Math.sin(ang) * rr;
          tourPos[i * 3] = wx; tourPos[i * 3 + 1] = 4.6 + Math.sin(ang * 1.7) * 0.5; tourPos[i * 3 + 2] = wz;
        }
        for (let i = total; i < TOURIST_N; i++) tourPos[i * 3 + 1] = -500;
        tourGeo.attributes.position.needsUpdate = true;
        tourMat.opacity = 0.45 + 0.4 * (1 - 0.5 * rainF);
        tourPoints.visible = dataViewMode === 'none';
      } else tourPoints.visible = false;
    }
    // v6.0：正在施工的楼（建成年限 ≤3 天）显示脚手架 / 塔吊
    try { updateConstruction(s); } catch (_) {}
    // v6.0：远景 LOD —— 镜头拉远后隐藏屋顶细小设施 / 落叶堆 / 枝头雪盖，降低 draw call 与顶点压力
    {
      const distC = camera.position.distanceTo(controls.target);
      const hideFine = distC > (lowFx ? 620 : 1050);
      const hideMid = distC > (lowFx ? 780 : 1300);
      if (roofPropMesh) roofPropMesh.visible = !hideFine;
      if (leafPileMesh) leafPileMesh.visible = !hideMid && leafPileMesh.visible;
      lodHiddenCount = hideFine ? ((roofPropMesh ? roofPropMesh.count : 0) + (hideMid ? (leafPileMesh ? leafPileMesh.count : 0) + (snowCapMesh ? snowCapMesh.count : 0) : 0)) : 0;
    }
    updateDataView(s, dt);

    // 路灯点光源池：每 0.25s 按离镜头目标的距离挑最近的若干盏，其余不亮真实光源
    lampPoolAcc += dt || 0.016;
    if (lampPoolAcc >= 0.25) {
      lampPoolAcc = 0;
      const nL = (lampPosArr.length / 3) | 0;
      const tx = controls.target.x, tz = controls.target.z;
      const best = [];
      for (let i = 0; i < nL; i++) {
        const dx = lampPosArr[i * 3] - tx, dz = lampPosArr[i * 3 + 2] - tz;
        const d2 = dx * dx + dz * dz;
        if (best.length < LAMP_LIGHT_N || d2 < best[best.length - 1].d2) {
          best.push({ i, d2 });
          best.sort((a, b) => a.d2 - b.d2);
          if (best.length > LAMP_LIGHT_N) best.pop();
        }
      }
      for (let i = 0; i < LAMP_LIGHT_N; i++) {
        const b = best[i];
        lampPool[i] = b ? b.i : -1;
        const l = lampLights[i];
        if (b) l.position.set(lampPosArr[b.i * 3], lampPosArr[b.i * 3 + 1] - 0.25, lampPosArr[b.i * 3 + 2]);
        else l.position.set(0, -80, 0);
      }
    }
    const lampI = lampF * (1 + 0.25 * rainF) * 30;
    for (let i = 0; i < LAMP_LIGHT_N; i++) lampLights[i].intensity = lampPool[i] >= 0 ? lampI : 0;

    updateIcons(s, performance.now() / 1000);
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

  // v2.7：三维点选——沿视线从地面向上按高度采样（y = 0, 2.2, 4.4 … 26），
// 第一个让 test(x,z) 成立的高度对应的格子就是屏幕上点中的那栋楼（高层楼体不会因为射线落到楼后地面而点空）
  function pickCellStack(clientX, clientY, test, maxY) {
    const rect = renderer.domElement.getBoundingClientRect();
    const nx = ((clientX - rect.left) / rect.width) * 2 - 1;
    const ny = -((clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera({ x: nx, y: ny }, camera);
    const ray = raycaster.ray;
    if (ray.direction.y >= -0.0001) return null;
    const limY = maxY === undefined ? 26 : maxY;
    let last = null;
    for (let y = 0; y <= limY; y += 2.2) {
      const t = (y - ray.origin.y) / ray.direction.y;
      if (t <= 0) continue;
      const cell = worldToCell(ray.origin.x + ray.direction.x * t, ray.origin.z + ray.direction.z * t);
      last = cell;
      if (test && test(cell[0], cell[1])) return cell;
    }
    return last;
  }

  function resetCars() {
    cars = [];
    carMesh.count = 0; carDarkMesh.count = 0; carHeadMesh.count = 0; carTailMesh.count = 0;
    busMesh.count = 0; busDarkMesh.count = 0;
    peds = []; for (const m of pedMeshes) m.count = 0;
    serves = []; rBuses = []; routeSig = '';
    serveBodyMesh.count = 0; serveDarkMesh.count = 0; serveBeaconMesh.count = 0;
    extSpawnT = 0.7; // v3.1：对外高速车流重新计时
    cargoT = 1.0;    // v4.0：城内货运卡车重新计时
    // v3.0：读档 / 新游戏后强制重建出行起终点池
    tripSig = ''; tripCheckT = -1000;
    tripCells = [];
    tripHome = { cells: [], acc: new Float64Array(0), total: 0 };
    tripWork = { cells: [], acc: new Float64Array(0), total: 0 };
    tripShop = { cells: [], acc: new Float64Array(0), total: 0 };
    tripLeisure = { cells: [], acc: new Float64Array(0), total: 0 };
  }

  function resize() {
    const w = container.clientWidth, h = container.clientHeight;
    if (w === 0 || h === 0) return;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    // v2.5：窗口尺寸变化后按当前档位的像素预算重新计算像素比（最大化窗口 / 拖到 4K 屏时不会突然变成几千万像素）
    const p = PERF_PRESETS[effPreset];
    if (p && w * h > 0) {
      const want = Math.max(0.4, effPixelRatio(p) * resScale);
      if (Math.abs(want - curPR) > 0.01) {
        curPR = want;
        renderer.setPixelRatio(curPR);
        composer.setPixelRatio(curPR);
      }
    }
    renderer.setSize(w, h);
    composer.setSize(w, h);
    bloom.setSize(w, h);
  }
  window.addEventListener('resize', resize);

  // ---------------- 画质 / 性能预设（v2.0：按设备 DPR 计算渲染倍率 + 自适应锐化 + 全场景各向异性过滤） ----------------
  // pr=实际像素比（以设备 DPR 为基准计算：中档永远是原生分辨率，告别固定倍率在 125%/150% 缩放的屏上发糊）
  // shadow=阴影贴图边长；shadowEvery=阴影贴图每 N 帧更新一次；sharp=最终锐化强度
  // （实测在合成缓冲上开 4× MSAA 会让每道后处理都多做一次 MSAA 解析：RTX 3060 笔记本「高」档从 ~140 FPS 掉到 ~45 FPS，
  //   性价比远不如「超采样像素比 + SMAA + 最终锐化」；所以清晰度预算全部给分辨率与锐化，不启用 MSAA）
  const DPR_BASE = Math.min(window.devicePixelRatio || 1, 2);
  // 高 DPR 触屏设备（DPR 2~3）在低 / 中档按 1.25 封顶，避免 2× 原生分辨率（~3~5M 像素）把移动 GPU 拖垮；
  // 桌面屏（DPR 1~1.5）中档就是原生分辨率
  const TOUCH_FIRST = (() => { try { return typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches; } catch (_) { return false; } })();
  const dprSoft = Math.min(DPR_BASE, TOUCH_FIRST ? 1.25 : 1.5);
  // v2.5：每个档位新增「渲染像素预算 px（单位：百万像素）」和「行人上限 peds」。
  // 之前只按 DPR 算像素比：在 2K / 4K 高分屏（或 150% / 200% 系统缩放）下，高画质会落到 1000 万～2000 万像素，
  // 实测 RTX 3060 笔记本在 4000×2500 只有 42 帧、4800×2700 只有 35 帧、6000×3375 只有 24 帧 ——
  // 这就是「显卡不差但一进游戏就卡」的根因：瓶颈全在按像素数线性增长的后处理（SSAO / SSR / Bloom / SMAA / 锐化）上。
  // 现在实际像素比 = min(档位像素比, sqrt(像素预算 / 窗口面积))：1080p 窗口画质不变；高分屏把总像素封顶在预算内，帧率不再随屏幕分辨率崩塌。
  // direct=极简档：关闭阴影 + 全部后处理（只保留 RenderPass → 色调映射输出），给软件渲染 / 核显 / 省电模式兜底。
  const PERF_PRESETS = {
    minimal: { label: '极简', pr: 0.7,  px: 0.55, shadow: 0,    ssao: false, ssr: false, bloom: false, smaa: false, sharp: 0,    grade: false, shadowEvery: 99, peds: 80 },
    low:     { label: '低',   pr: Math.max(0.85, dprSoft * 0.8), px: 1.3,  shadow: 1024, ssao: false, ssr: false, bloom: false, smaa: false, sharp: 0.55, grade: true,  shadowEvery: 3,  peds: 180 },
    medium:  { label: '中',   pr: dprSoft,                 px: 2.4,  shadow: 2048, ssao: true,  ssr: false, bloom: true,  smaa: true,  sharp: 0.5,  grade: true,  shadowEvery: 2,  peds: 400 },
    high:    { label: '高',   pr: Math.min(2.0, Math.max(1.25, DPR_BASE * 1.25)), px: 4.0,  shadow: 2048, ssao: true,  ssr: true,  bloom: true,  smaa: true,  sharp: 0.44, grade: true,  shadowEvery: 2,  peds: 700 },
    ultra:   { label: '极致', pr: Math.min(2.5, Math.max(2.0, DPR_BASE * 1.6)),  px: 6.0,  shadow: 4096, ssao: true,  ssr: true,  bloom: true,  smaa: true,  sharp: 0.36, grade: true,  shadowEvery: 1,  peds: 700 },
  };
  const AUTO_LADDER = ['high', 'medium', 'low', 'minimal']; // 自动模式的降档阶梯（从检测到的档位开始向下）
  let curPR = Math.min(DPR, 2);
  let perfLevel = 'auto';   // 'auto' 或手动档位名
  let effPreset = 'high';   // 当前实际生效的预设
  let shadowEvery = 2;
  let shadowForce = true;
  let frameNo = 0;
  let pedCap = 700;         // v2.5：当前档位的行人上限
  let resScale = 1;         // v2.5：自动模式到最低档后仍卡顿时，额外的分辨率缩放（0.5~1）
  // 各向异性过滤上限（v2.0）：把场景里所有贴图拉到显卡支持的上限，斜视路面 / 楼面时不再糊成一片
  const ANISO_MAX = (() => { try { return Math.min(16, renderer.capabilities.getMaxAnisotropy() || 1); } catch (_) { return 1; } })();
  const ANISO_SLOTS = ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap', 'alphaMap', 'bumpMap', 'specularMap'];
  function boostAniso() {
    scene.traverse((o) => {
      const m = o.material;
      if (!m) return;
      const list = Array.isArray(m) ? m : [m];
      for (const mat of list) {
        for (const k of ANISO_SLOTS) {
          const t = mat[k];
          if (t && t.anisotropy !== ANISO_MAX) { t.anisotropy = ANISO_MAX; t.needsUpdate = true; }
        }
      }
    });
  }
  // 根据 WebGL 报告的显卡型号粗略判断「起始」档位（自动模式只从这里开始，之后完全按实测帧率升降）：
  // 独显（NVIDIA / AMD RX / Apple / Intel Arc）→ high；核显（Intel UHD/Iris、AMD Radeon Graphics）→ low（v2.5：核显从中档起步实测仍常低于 30 帧，改为低档起步，流畅会自动升回）；
  // 软件渲染（SwiftShader / Basic Render，常见于关闭了「图形加速」的浏览器或远程桌面）→ minimal 极简档起步；未知显卡按核心数保守起步。
  function detectHwLevel() {
    let gpu = '';
    try {
      const gl = renderer.getContext();
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      gpu = String((ext && gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) || gl.getParameter(gl.RENDERER) || '');
    } catch (_) {}
    const g = gpu.toLowerCase();
    const cores = navigator.hardwareConcurrency || 4;
    hwGpuName = gpu;
    if (/swiftshader|llvmpipe|softpipe|software|basic render|microsoft basic/.test(g)) return 'minimal';
    if (/geforce|nvidia|rtx|gtx|quadro|radeon\s*(rx|pro)|apple m\d|apple gpu|intel arc/.test(g)) return cores >= 6 ? 'high' : 'medium';
    if (/intel|uhd|iris|radeon.*graphics|vega|adreno|mali|powervr/.test(g)) return 'low';
    return cores >= 8 ? 'medium' : 'low';
  }
  let hwGpuName = '';
  let hwLevel = 'high';
  let autoIdx = 0; // 自动模式下当前处于 AUTO_LADDER 的第几档（0 = 硬件对应最高档）
  let lowFx = false; // v2.4：低画质预设标记（更激进的行人 / 树木 LOD；v2.5 起极简档也算 lowFx）
  // 当前窗口面积下，某档位最终生效的像素比：档位像素比与「像素预算」取小（下限 0.45，避免极小窗口过糊）
  function effPixelRatio(p) {
    const w = Math.max(1, container.clientWidth), h = Math.max(1, container.clientHeight);
    const cap = Math.sqrt((p.px * 1e6) / (w * h));
    return Math.max(0.45, Math.min(p.pr, cap));
  }
  function applySizes() {
    renderer.setPixelRatio(curPR);
    renderer.setSize(container.clientWidth, container.clientHeight);
    composer.setPixelRatio(curPR);
    composer.setSize(container.clientWidth, container.clientHeight);
  }
  // 阴影开 / 关切换会改变着色器变体，需要让材质重新编译一次
  function recompileMaterials() {
    scene.traverse((o) => {
      const m = o.material;
      if (!m) return;
      const list = Array.isArray(m) ? m : [m];
      for (const mat of list) mat.needsUpdate = true;
    });
  }
  function applyPreset(key) {
    lowFx = key === 'low' || key === 'minimal';
    const p = PERF_PRESETS[key] || PERF_PRESETS.medium;
    effPreset = key;
    resScale = 1;
    curPR = effPixelRatio(p);
    applySizes();
    // 阴影：shadow=0 表示该档位完全关闭阴影（极简档）；关闭时释放阴影贴图
    const shOn = p.shadow > 0;
    if (renderer.shadowMap.enabled !== shOn || sun.castShadow !== shOn) {
      renderer.shadowMap.enabled = shOn;
      sun.castShadow = shOn;
      shadowForce = true;
      recompileMaterials();
    }
    const wantSM = shOn ? p.shadow : 1024;
    if (sun.shadow.mapSize.width !== wantSM) {
      sun.shadow.mapSize.set(wantSM, wantSM);
      if (sun.shadow.map) { sun.shadow.map.dispose(); sun.shadow.map = null; }
      shadowForce = true;
    }
    pedCap = p.peds || 700;
    aoPass.enabled = p.ssao;
    ssrPass.enabled = p.ssr;
    bloom.enabled = p.bloom;
    smaa.enabled = p.smaa;
    gradePass.enabled = p.grade !== false;
    sharpPass.enabled = p.sharp > 0.001;
    sharpPass.uniforms.uSharp.value = p.sharp;
    shadowEvery = p.shadowEvery || 1;
    boostAniso();
    resize();
  }
  function applyPerf(level) {
    if (PERF_PRESETS[level]) {
      perfLevel = level;
      applyPreset(level);
    } else {
      perfLevel = 'auto';
      hwLevel = detectHwLevel();
      autoIdx = Math.max(0, AUTO_LADDER.indexOf(hwLevel));
      applyPreset(AUTO_LADDER[autoIdx]);
    }
    return perfLevel;
  }
  // 自动模式下的升降档：dir = +1 降一档，-1 升一档；返回新的生效预设名（没变则返回 null）
  function autoStep(dir) {
    if (perfLevel !== 'auto') return null;
    const ni = clamp(autoIdx + dir, 0, AUTO_LADDER.length - 1);
    if (ni === autoIdx) return null;
    autoIdx = ni;
    applyPreset(AUTO_LADDER[autoIdx]);
    return effPreset;
  }
  // v2.5：自动模式已到最低档（极简）仍撑不住时，继续按 ×0.85 步进降低渲染分辨率（升档方向 ×1/0.85 回升），返回新的像素比（没变返回 null）
  function autoRes(dir) {
    if (perfLevel !== 'auto') return null;
    const p = PERF_PRESETS[effPreset] || PERF_PRESETS.medium;
    const base = effPixelRatio(p);
    let ns = resScale * (dir > 0 ? 0.85 : 1 / 0.85);
    ns = Math.max(0.45, Math.min(1, ns));
    const np = Math.max(0.4, base * ns);
    if (Math.abs(np - curPR) < 0.01) return null;
    resScale = ns;
    curPR = np;
    applySizes();
    resize();
    shadowForce = true;
    return +curPR.toFixed(2);
  }

  // ---------------- 照片模式：超高分辨率导出 PNG（dataURL） ----------------
  function capturePhoto(scale) {
    const w = container.clientWidth, h = container.clientHeight;
    const k = scale || 2;
    const W = Math.round(w * k), H = Math.round(h * k);
    renderer.setPixelRatio(1); composer.setPixelRatio(1);
    renderer.setSize(W, H, false);
    composer.setSize(W, H);
    camera.aspect = w / h; camera.updateProjectionMatrix();
    composer.render();
    let url = '';
    try { url = renderer.domElement.toDataURL('image/png'); } catch (e) { url = ''; }
    renderer.setPixelRatio(curPR); composer.setPixelRatio(curPR);
    renderer.setSize(w, h);
    composer.setSize(w, h);
    camera.aspect = w / h; camera.updateProjectionMatrix();
    return url;
  }

  // 首帧预热（v1.8）：提前编译全部着色器并空跑两帧后期，避免进游戏后第一次切镜头 / 开夜景时卡顿
  function warmup() {
    try { renderer.compile(scene, camera); } catch (_) {}
    try { composer.render(); composer.render(); } catch (_) {}
  }

  return {
    renderer, scene, camera, controls, sun, ground, aoPass, ssrPass, bloom, gradePass, sharpPass, lampLights, carLights,
    syncRoads, syncZones, syncBuildings, syncUtilities, syncTrees, updateCars, updatePeds, resetCars,
    updateEnv, setHover, pickCell, pickCellStack, resize, setDataView, applyPerf, autoStep, autoRes, capturePhoto, warmup,
    setTheme, dvReadout, cloudMat, get theme() { return themeName; }, get clouds() { return { visible: cloudMesh.visible, opacity: +cloudMat.opacity.toFixed(3), ox: +cloudTex.offset.x.toFixed(3), oy: +cloudTex.offset.y.toFixed(3) }; },
    syncBusRoutes, setBusDraft,
    celebrate: celebrateWorld,
    get decorInfo() { return { children: extDecorGroup.children.length, fireworksAlive: fwLife > 0 }; },
    refreshTerrain, syncFerries, syncMetro, updateMetro, setOneWayHighlight, syncUnlock, thumbnail,
    get perf() { return perfLevel; },
    get effPerf() { return effPreset; },
    get dataView() { return dataViewMode; },
    setCvd, setReducedMotion,
    // v2.7：读档 / 导入 / 新游戏后调用：清空建筑对比表，避免整城重刷时误播长楼 / 扬尘动画
    skipBuildAnim() { bPrev.clear(); bAnim.length = 0; },
    // v2.7 自检入口：正在播放的生长动画数量 / 某栋楼当前 Y 缩放 / 活跃扬尘粒子数
    _animCount: () => bAnim.length,
    _animSample: (bi) => { const a = bAnim.find((x) => x.bi === bi); if (!a || !a.targets.length) return null; const m = a.targets[0].e.wall.instanceMatrix.array; return +m[a.targets[0].i * 16 + 5].toFixed(3); },
    _dustAlive: () => { let n = 0; if (dustLife) for (let i = 0; i < DUST_N; i++) if (dustLife[i] > 0) n++; return n; },
    get hw() { return { gpu: hwGpuName, level: hwLevel, autoIdx }; },
    // 调试 / 自检：当前渲染质量信息（像素比 / 实际缓冲尺寸 / 各向异性 / 锐化强度）
    get renderInfo() {
      return {
        preset: effPreset, pr: +curPR.toFixed(3), dpr: +DPR_BASE.toFixed(3),
        aniso: ANISO_MAX, sharp: sharpPass.uniforms.uSharp.value, sharpOn: !!sharpPass.enabled,
        size: [renderer.domElement.width, renderer.domElement.height],
        resScale: +resScale.toFixed(2), peds: pedCap, shadows: !!renderer.shadowMap.enabled,
        pxBudget: (PERF_PRESETS[effPreset] || PERF_PRESETS.medium).px,
      };
    },
    get season() { return curSeasonKey; },
    get snowCover() { return +snowAmtU.value.toFixed(2); },
    // v4.0：天气自检（雨强 / 雪强 / 当日雨势强度 / 闪电次数）
    weatherInfo() {
      return {
        rainF: +lastRainF.toFixed(3), snowF: +lastSnowF.toFixed(3), power: +lastWPow.toFixed(3), lightning: ltCount,
        rainVisible: rainLines.visible, snowVisible: snowPoints.visible, snowBigVisible: snowBigPoints.visible,
        rainOpacity: +rainMat.opacity.toFixed(3), windK: +windKLast.toFixed(2),
        kind: weatherKindCur, fogF: +fogCur.toFixed(2), windyF: +windyCur.toFixed(2),
      };
    },
    // v5.0：自检——地面岩块 / 烟囱烟雾 / 屋顶设施 / 落叶堆 / 枝头积雪 / 步道 / 路面补丁 / 倒影 / 供货路线
    v5stats() {
      return {
        rocks: rockMesh.count, smoke: smokePoints.visible ? smokeGeo.drawRange.count : 0, roofProps: roofPropMesh.count,
        leafPiles: leafPileMesh.count, snowCaps: snowCapMesh.count, pathCells: pathMesh.count, patches: patchMesh.count,
        refl: reflMesh.visible ? reflMesh.count : 0, supplyLine: supplyLine.visible, smokeSources: smokeSrcList.length,
        weather: { kind: weatherKindCur, fogF: +fogCur.toFixed(2), windyF: +windyCur.toFixed(2) },
      };
    },
    // v5.0：缺货商店 → 工厂供货路线高亮
    showSupplyRoute,
    // v6.0：切换地图后重建河道水面与整张地面
    rebuildMapVisuals() {
      palNow = paletteColors(getActiveMapId());
      extDecorSig = ''; // v6.1：切地图后重建外部天际线（群岛不显示、其它地图按新坐标重排）
      buildRiverMesh();
      buildWaterDepthTex();
      try { refreshTerrain(); } catch (_) {}
      rockBuilt = -1;
      try { rebuildRockDetails(); } catch (_) {}
      // 水面/河水颜色套用当前地图配色
      waterMat.color.copy(palNow.water).multiplyScalar(1.0);
      riverMat.color.copy(palNow.water).multiplyScalar(0.82);
      riverShallowMat.color.copy(palNow.water).lerp(new THREE.Color(0xbfe6e2), 0.42);
      return { map: riverBuiltMap, rivers: riverGroup.children.length };
    },
    // v6.0：服务覆盖圈（教育 / 医疗 / 消防 / 治安 / 公园 / 公交）渲染数据
    coverageInfo() { return { visible: !!coverGroup && coverGroup.visible, rings: coverGroup ? (coverGroup.children.length >> 1) : 0 }; },
    // v6.0：开 / 关服务覆盖图层（kinds: null | 'all' | ['edu','health','fire','police','park','bus']）
    setCoverage(s, kinds) { return setCoverage(s, kinds); },
    // v6.0：拆除扬尘
    puffDust(wx, wz, h) { puffDustAt(wx, wz, h); },
    // v6.0：施工脚手架 / 塔吊统计
    constructionInfo() { return { sites: scafSites, scaffolds: scafMesh.count, cranes: craneMesh.count }; },
    // v6.0：夜空自检（月盘 / 星空 / 太阳高度）
    skyStats() { return { stars: starsPts.visible, starOp: +starsMat.opacity.toFixed(2), moonDisc: moonDisc.visible, sunY: +sunDirV.y.toFixed(3), moonI: +moon.intensity.toFixed(2) }; },
    // v6.0：远景 LOD 统计
    lodStats() { return { lodCells: (typeof lodHiddenCount === 'number' ? lodHiddenCount : 0), dist: +camera.position.distanceTo(controls.target).toFixed(0) }; },
    // v5.0：公共服务车辆定点派遣（火灾等）——沿 A* 路网赶到现场
    dispatchServiceAt(s, kind, gx, gz, plantKind) {
      try {
        const def = SERVE_DEF[kind] || null;
        const pk = plantKind || (def ? def.plantKind : 'fire');
        const plants = (s.plants || []).filter((p) => { const sp = PLANT_SPECS[p.spec]; return sp && sp.kind === pk; });
        if (!plants.length) return false;
        let goal = -1;
        for (const [dx, dz] of DIRS4) {
          const nx = gx + dx, nz = gz + dz;
          if (inBounds(nx, nz) && isGroundType(s.roads[idx(nx, nz)])) { goal = idx(nx, nz); break; }
        }
        if (goal < 0) return false;
        let home = -1;
        for (let att = 0; att < 6 && home < 0; att++) home = serveRoadCell(s, plants[(Math.random() * plants.length) | 0]);
        if (home < 0 || home === goal) return false;
        const path = aStar(s, home, goal);
        if (!path || path.length < 2) return false;
        const n1 = path[1];
        const fx = home % N, fz = (home / N) | 0, tx = n1 % N, tz = (n1 / N) | 0;
        if (!canEnter(s, tx, tz, tx - fx, tz - fz)) return false;
        serves.push({ kind, home, goal, path, pi: 1, fx, fz, tx, tz, t: 0.1 + Math.random() * 0.3, phase: 'out', wait: 0, v: 0.62 + Math.random() * 0.1, gone: false });
        serveStats.dispatched++;
        return true;
      } catch (_) { return false; }
    },
    // v5.0：电影镜头跟车 / 街景漫游：返回离镜头目标最近的一辆车的位置与朝向
    carLead(wx, wz) {
      let best = null, bd = 1e18;
      for (const c of cars) {
        const [ax, az] = cellToWorld(c.fx, c.fz);
        const [bx, bz] = cellToWorld(c.tx, c.tz);
        const x = ax + (bx - ax) * c.t, z = az + (bz - az) * c.t;
        const d = (x - wx) * (x - wx) + (z - wz) * (z - wz);
        if (d < bd) {
          bd = d;
          const dx = bx - ax, dz = bz - az, l = Math.hypot(dx, dz) || 1;
          best = { x, z, dx: dx / l, dz: dz / l, bus: !!c.bus, ext: !!c.ext };
        }
      }
      return best;
    },
    // 把格子中心投影到屏幕像素（给 HUD 的气泡 / 边缘指引箭头用）
    projectCell(cx, cz, wy) {
      _projV.set((cx + 0.5) * CELL - WORLD / 2, wy || 0.3, (cz + 0.5) * CELL - WORLD / 2);
      _projV.project(camera);
      const r = renderer.domElement.getBoundingClientRect();
      return { x: r.left + (_projV.x * 0.5 + 0.5) * r.width, y: r.top + (-_projV.y * 0.5 + 0.5) * r.height, behind: _projV.z > 1, onScreen: _projV.z <= 1 && Math.abs(_projV.x) <= 1 && Math.abs(_projV.y) <= 1, nx: _projV.x, ny: _projV.y };
    },
    // 一次性取回从上一次调用以来的闪电次数（只要大过一次就说明有新的雷击）
    consumeLightning() { const c = ltCount; ltCount -= c; return c; },
    // 调试 / 自检：统计同车道相邻两车的间距与“车身重叠”的对数（正常应为 0）
    carStats() {
      const N2c = N * N;
      const groups = new Map();
      for (const c of cars) {
        const key = idx(c.fx, c.fz) * N2c + idx(c.tx, c.tz);
        let g = groups.get(key);
        if (!g) { g = []; groups.set(key, g); }
        g.push(c);
      }
      const halfLen = (c) => (c.bus ? 0.44 : 0.33);
      let overlapping = 0, minGap = 99, pairs = 0;
      for (const g of groups.values()) {
        if (g.length < 2) continue;
        g.sort((a, b) => a.t - b.t);
        for (let i = 1; i < g.length; i++) {
          const d = g[i].t - g[i - 1].t;
          pairs++;
          if (d < minGap) minGap = d;
          if (d < halfLen(g[i]) + halfLen(g[i - 1])) overlapping++;
        }
      }
      let pathing = 0, stopped = 0;
      for (const c of cars) { if (c.path) pathing++; if (c.t <= 0.02 || c.t >= 0.998) stopped++; }
      return { n: cars.length, pairs, minGap: pairs ? +minGap.toFixed(3) : null, overlapping, pathing, stopped, budget: pathBudget };
    },
    carDebug() {
      let pathing = 0; const noPath = [];
      for (const c of cars) {
        if (c.path) pathing++;
        else if (noPath.length < 12) noPath.push([c.fx, c.fz, c.tx, c.tz, c.goal, c.pi, +c.t.toFixed(2)]);
      }
      return { n: cars.length, pathing, budget: pathBudget, astarCalls, astarNull, rerouteReq, rerouteOk, spawnCalls, spawnNull, noPath };
    },
    get signalTimings() { return sigList.map((g) => +g.ewG.toFixed(3)); },
    get busStopCount() { return busStopMesh.count; },
    get serviceStats() { return { ...serveStats }; },
    get routeBusCount() { return rBuses.length; },
    // v3.0 自检：真实出行统计（车 / 公交 / 行人数量、起终点池规模、当前时段与出行模式）；v3.1 起含城际高速来车数
    extStats,
    agentStats() {
      const s = lastState;
      const mode = s ? travelMode(s) : null;
      let carN = 0, busN = 0, bornCars = 0, extCars = 0, extVisit = 0, extFreightN = 0, cargoN = 0;
      for (const c of cars) { if (c.bus) busN++; else carN++; if ((c.born || 0) < 1) bornCars++; if (c.ext) { extCars++; if (c.extMode === 2) extVisit++; else if (c.extMode === 3) extFreightN++; } if (c.cargo && !c.ext) cargoN++; }
      return {
        cars: carN, buses: busN, peds: peds.length, bornCars, extCars, extVisitors: extVisit, extFreight: extFreightN, cargoTrucks: cargoN,
        tripHome: +tripHome.total.toFixed(1), tripWork: +tripWork.total.toFixed(1), tripShop: +tripShop.total.toFixed(1), tripLeisure: +tripLeisure.total.toFixed(1),
        mode: mode ? mode.dir : '', hour: s ? +hourOf(s).toFixed(2) : -1,
        carShare: mode ? mode.carShare : 0,
      };
    },
    get routeDrawCount() { return routeDraw.length; },
    get manholeCount() { return manholeMesh.count; },
    get neonCount() { return neonMesh.count; },
    get variantStats() {
      let total = 0;
      for (const e of entries) if (e.n > 0) total++;
      return { meshes: entries.length, usedMeshes: total };
    },
    render() {
      frameNo++;
      if (frameNo % 180 === 5) boostAniso(); // 新加载的建筑 / 设施材质也补上各向异性过滤（已处理过的会直接跳过）
      // 阴影隔帧更新：阴影贴图每 shadowEvery 帧重算一次（车辆/行人的影子最多滞后 1 帧，肉眼看不出）
      if (shadowEvery > 1) {
        renderer.shadowMap.autoUpdate = false;
        if (shadowForce || frameNo % shadowEvery === 0) { renderer.shadowMap.needsUpdate = true; shadowForce = false; }
      } else {
        renderer.shadowMap.autoUpdate = true;
      }
      composer.render();
    },
  };
}