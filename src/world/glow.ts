// 灯火の光。1 回の描画で全部を描き、遠くでも 1 画素より小さくならないようにして、またたきを防ぐ。
import * as THREE from 'three';

export interface GlowLight {
  x: number;
  y: number;
  z: number;
  color: THREE.ColorRepresentation;
  /** 光のにじみの直径 [m] */
  size: number;
  /** 明るさ（1 がふつう） */
  power?: number;
  /** 光を向ける向き。省くと全方向 */
  dir?: [number, number, number];
  /** 進入角指示灯の境目の角度 [度]。これより上から見ると白、下からは赤 */
  papi?: number;
}

export interface Glow {
  points: THREE.Points;
  /** i 番目の明るさ（0〜1）。動かすときだけ書く */
  level: Float32Array;
  touch(): void;
}

const VERTEX = `
attribute vec3 tint;
attribute vec4 aim; // xyz = 向き（0 なら全方向）、w = PAPI の角度
attribute vec2 shape; // 直径、明るさ
attribute float level;
uniform float uScale;
varying vec3 vTint;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vec3 toCam = cameraPosition - (modelMatrix * vec4(position, 1.0)).xyz;
  float dist = max(length(toCam), 0.1);
  toCam /= dist;
  float k = level * shape.y;
  if (dot(aim.xyz, aim.xyz) > 0.01) k *= pow(max(dot(toCam, aim.xyz), 0.0), 3.0);
  vec3 c = tint;
  if (aim.w > 0.0) {
    float deg = degrees(asin(clamp(toCam.y, -1.0, 1.0)));
    c = mix(vec3(1.0, 0.03, 0.02), vec3(1.0, 0.93, 0.8), smoothstep(aim.w - 0.06, aim.w + 0.06, deg));
  }
  float px = shape.x * uScale / dist;
  float shown = clamp(px, 3.0, 160.0);
  k *= clamp(px / shown, 0.12, 1.0);
  vTint = c * k;
  gl_PointSize = shown;
  gl_Position = projectionMatrix * mv;
}`;

const FRAGMENT = `
varying vec3 vTint;
uniform float uGain;
void main() {
  float r2 = dot(gl_PointCoord - 0.5, gl_PointCoord - 0.5) * 4.0;
  float a = (exp(-r2 * 26.0) * 1.4 + exp(-r2 * 5.0) * 0.22) * clamp((1.0 - r2) * 3.0, 0.0, 1.0);
  gl_FragColor = vec4(vTint * a * uGain, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

export function buildGlow(lights: GlowLight[], gain: number): Glow {
  const n = lights.length;
  const geo = new THREE.BufferGeometry();
  const level = new Float32Array(n).fill(1);
  const c = new THREE.Color();
  const attr = (name: string, size: number, f: (l: GlowLight) => number[]) => geo.setAttribute(name, new THREE.Float32BufferAttribute(lights.flatMap(f), size));
  attr('position', 3, (l) => [l.x, l.y, l.z]);
  attr('tint', 3, (l) => c.set(l.color).toArray());
  attr('aim', 4, (l) => [...(l.dir ? new THREE.Vector3(...l.dir).normalize().toArray() : [0, 0, 0]), l.papi ?? 0]);
  attr('shape', 2, (l) => [l.size, l.power ?? 1]);
  const levels = new THREE.BufferAttribute(level, 1).setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute('level', levels);
  const mat = new THREE.ShaderMaterial({
    vertexShader: VERTEX,
    fragmentShader: FRAGMENT,
    uniforms: { uScale: { value: 900 }, uGain: { value: gain } },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const points = new THREE.Points(geo, mat);
  points.frustumCulled = false;
  const size = new THREE.Vector2();
  points.onBeforeRender = (renderer, _scene, camera) => {
    const h = renderer.getRenderTarget()?.height ?? renderer.getDrawingBufferSize(size).y;
    mat.uniforms.uScale.value = (h / 2) * (camera as THREE.PerspectiveCamera).projectionMatrix.elements[5];
  };
  return { points, level, touch: () => (levels.needsUpdate = true) };
}
