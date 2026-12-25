// 回る羽根の残像と、噴き出す炎。
import * as THREE from 'three';
import type { Detail } from './assets';

export interface DiscSpec {
  at: [number, number, number];
  radius: number;
  axis: 'x' | 'y' | 'z';
  blades: number;
  /** 羽根の幅（半径に対する割合） */
  chord: number;
  color?: string;
  /** 先端の帯の色 */
  tip?: string;
  /** シャッターが開いている間に羽根が動く角度 [rad]。大きいほど円盤に近づく */
  sweep?: number;
}

/** main が不透明度に入れる最大値。これで割って 0..1 に戻す */
const FULL = 0.28;

function discTexture(s: DiscSpec): THREE.DataTexture {
  const n = 256;
  const data = new Uint8Array(n * n * 4);
  const body = new THREE.Color(s.color ?? '#17181a').convertLinearToSRGB();
  const tip = s.tip ? new THREE.Color(s.tip).convertLinearToSRGB() : body;
  const sweep = s.sweep ?? 1.0;
  const pitch = (Math.PI * 2) / s.blades;
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const x = ((i + 0.5) / n) * 2 - 1;
      const y = ((j + 0.5) / n) * 2 - 1;
      const r = Math.hypot(x, y);
      const o = (j * n + i) * 4;
      let a = Math.atan2(y, x) / pitch;
      a = Math.abs(a - Math.round(a)) * pitch;
      // 羽根の幅を、動いた角度に広げてならす
      const width = (s.chord * (1 - 0.45 * r)) / Math.max(r, 0.06);
      const edge = Math.max(0, Math.min(1, ((sweep + width) / 2 - a) / Math.max(width, 0.02)));
      const cover = Math.min(1, width / (sweep + width)) * edge * edge * (3 - 2 * edge);
      const rim = Math.max(0, Math.min(1, (0.985 - r) * 60));
      const c = r > 0.93 && r < 0.98 ? tip : body;
      data[o] = c.r * 255;
      data[o + 1] = c.g * 255;
      data[o + 2] = c.b * 255;
      data[o + 3] = Math.min(255, 255 * rim * cover * 1.15);
    }
  }
  const t = new THREE.DataTexture(data, n, n, THREE.RGBAFormat);
  t.colorSpace = THREE.SRGBColorSpace;
  t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipMapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.anisotropy = 4;
  t.needsUpdate = true;
  return t;
}

const discTextures = new Map<string, THREE.Texture>();
let circle: THREE.BufferGeometry | null = null;

/** 回る羽根の残像。写真のシャッターのように、羽根が動いた分だけ扇形に広がって見える */
export function bladeBlur(s: DiscSpec): THREE.Mesh {
  const key = JSON.stringify({ ...s, at: 0, radius: 0 });
  const map = discTextures.get(key) ?? discTexture(s);
  discTextures.set(key, map);
  const material = new THREE.MeshLambertMaterial({ map, transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false });
  material.onBeforeCompile = (sh) => {
    sh.fragmentShader = sh.fragmentShader.replace('#include <map_fragment>', `#include <map_fragment>\ndiffuseColor.a = min(1.0, diffuseColor.a * ${(1 / FULL).toFixed(3)});`);
  };
  material.customProgramCacheKey = () => 'tf-blade-blur';
  circle ??= new THREE.CircleGeometry(1, 64);
  const m = new THREE.Mesh(circle, material);
  m.scale.setScalar(s.radius);
  m.position.set(...s.at);
  if (s.axis === 'y') m.rotation.x = -Math.PI / 2;
  if (s.axis === 'x') m.rotation.y = Math.PI / 2;
  m.renderOrder = 3;
  const base = m.quaternion.clone();
  const spin = new THREE.Quaternion();
  const z = new THREE.Vector3(0, 0, 1);
  m.onBeforeRender = () => {
    m.quaternion.copy(base).multiply(spin.setFromAxisAngle(z, (performance.now() * 0.041) % (Math.PI * 2)));
    m.updateMatrixWorld();
  };
  return m;
}

export interface FlameSpec {
  at: [number, number, number];
  radius: number;
  length: number;
  /** 上へ噴くか（熱気球）。省略時は後ろ（+z） */
  up?: boolean;
  down?: boolean;
  core: number;
  outer: number;
  /** 炎の揺らぎの速さ */
  speed?: number;
}

const FLAME_VERTEX = /* glsl */ `
varying vec3 vPos;
varying vec3 vN;
varying vec3 vV;
uniform float uTime;
void main() {
  vPos = position;
  float k = position.z;
  vec3 p = position;
  p.xy += vec2(sin(uTime * 1.7 + k * 5.0), cos(uTime * 1.3 + k * 4.0)) * 0.05 * k * k;
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  vN = normalize(normalMatrix * normal);
  vV = normalize(-mv.xyz);
  gl_Position = projectionMatrix * mv;
}`;

const FLAME_FRAGMENT = /* glsl */ `
varying vec3 vPos;
varying vec3 vN;
varying vec3 vV;
uniform float uTime;
uniform vec3 uCore;
uniform vec3 uOuter;
uniform float uGain;
float hash(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float noise(vec3 x) {
  vec3 i = floor(x); vec3 f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(hash(i), hash(i + vec3(1, 0, 0)), f.x), mix(hash(i + vec3(0, 1, 0)), hash(i + vec3(1, 1, 0)), f.x), f.y),
    mix(mix(hash(i + vec3(0, 0, 1)), hash(i + vec3(1, 0, 1)), f.x), mix(hash(i + vec3(0, 1, 1)), hash(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}
void main() {
  float face = abs(dot(normalize(vN), normalize(vV)));
  float k = clamp(vPos.z, 0.0, 1.0);
  float n = noise(vec3(vPos.xy * 3.0, k * 5.0 - uTime * 6.0)) * 0.6 + noise(vec3(vPos.xy * 7.0, k * 12.0 - uTime * 13.0)) * 0.4;
  float a = face * face * (1.0 - smoothstep(0.25, 1.0, k + (n - 0.5) * 0.55)) * smoothstep(0.0, 0.04, k + 0.02);
  vec3 c = mix(uCore, uOuter, clamp(k * 1.5 + (1.0 - face) * 0.6, 0.0, 1.0));
  gl_FragColor = vec4(c * uGain * a, 1.0);
}`;

let unit: THREE.BufferGeometry | null = null;

/** 炎。ふくらんで細くなる筒を、中の芯と外の炎で 2 枚重ねる */
export function flame(s: FlameSpec, detail: Detail): THREE.Group {
  unit ??= new THREE.LatheGeometry([[0.55, 0], [0.82, 0.08], [1, 0.22], [0.96, 0.4], [0.72, 0.65], [0.4, 0.86], [0.02, 1]].map(([r, z]) => new THREE.Vector2(r, z)), 24).rotateX(Math.PI / 2);
  const g = new THREE.Group();
  // 明暗の幅が広い描画（中・高・最高）では、光って見える明るさにする
  const gain = detail === 'simple' ? 1 : 9;
  for (const [r, l, w] of [[1, 1, 0.55], [0.5, 0.62, 1.6]]) {
    const m = new THREE.Mesh(
      unit,
      new THREE.ShaderMaterial({
        vertexShader: FLAME_VERTEX,
        fragmentShader: FLAME_FRAGMENT,
        uniforms: { uTime: { value: 0 }, uCore: { value: new THREE.Color(s.core) }, uOuter: { value: new THREE.Color(w > 1 ? s.core : s.outer) }, uGain: { value: gain * w } },
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      }),
    );
    m.scale.set(s.radius * r, s.radius * r, s.length * l);
    m.renderOrder = 4;
    m.onBeforeRender = () => {
      (m.material as THREE.ShaderMaterial).uniforms.uTime.value = (performance.now() / 1000) * (s.speed ?? 1);
    };
    g.add(m);
  }
  g.position.set(...s.at);
  if (s.up) g.rotation.x = -Math.PI / 2;
  if (s.down) g.rotation.x = Math.PI / 2;
  return g;
}
