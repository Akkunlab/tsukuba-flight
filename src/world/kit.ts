// 小さな部品（箱・筒・板）を 1 つの形にまとめ、色・粗さ・模様を頂点に持たせて 1 回で描くための道具。
import * as THREE from 'three';
import { RUNWAY } from '../sim/world';
import { rng } from './textures';

/** 表面の模様。plain 以外は、世界座標から計算するので UV が要らない */
export const FINISH = { plain: 0, sheet: 1, concrete: 2, glass: 3, light: 4, door: 5 } as const;
export type Finish = keyof typeof FINISH;

export interface Paint {
  color: THREE.ColorRepresentation;
  rough?: number;
  metal?: number;
  finish?: Finish;
}

const UP = new THREE.Vector3(0, 1, 0);

export class Kit {
  private pos: number[] = [];
  private nor: number[] = [];
  private col: number[] = [];
  private surf: number[] = [];
  private c = new THREE.Color();
  /** 以後に足す部品の置き場所 */
  readonly at = new THREE.Matrix4();

  geometry(geo: THREE.BufferGeometry, p: Paint, m?: THREE.Matrix4): this {
    const g = geo.index ? geo.toNonIndexed() : geo.clone();
    if (m) g.applyMatrix4(m);
    g.applyMatrix4(this.at);
    if (!g.attributes.normal) g.computeVertexNormals();
    const { array: a, count } = g.attributes.position;
    const n = g.attributes.normal.array;
    this.c.set(p.color);
    const s = [p.rough ?? 0.7, p.metal ?? 0, FINISH[p.finish ?? 'plain']];
    for (let i = 0; i < count * 3; i++) {
      this.pos.push(a[i]);
      this.nor.push(n[i]);
    }
    for (let i = 0; i < count; i++) {
      this.col.push(this.c.r, this.c.g, this.c.b);
      this.surf.push(...s);
    }
    return this;
  }

  /** 中心と大きさで箱を置く */
  box(x: number, y: number, z: number, w: number, h: number, d: number, p: Paint, rotY = 0, rotZ = 0): this {
    const m = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(0, rotY, rotZ)).setPosition(x, y, z);
    return this.geometry(new THREE.BoxGeometry(w, h, d), p, m);
  }

  /** 2 点を結ぶ筒。r1 は先の太さ */
  tube(a: [number, number, number], b: [number, number, number], r0: number, r1: number, p: Paint, sides = 8): this {
    const from = new THREE.Vector3(...a);
    const dir = new THREE.Vector3(...b).sub(from);
    const len = dir.length();
    const m = new THREE.Matrix4().compose(from.addScaledVector(dir, 0.5), new THREE.Quaternion().setFromUnitVectors(UP, dir.normalize()), new THREE.Vector3(1, 1, 1));
    return this.geometry(new THREE.CylinderGeometry(r1, r0, len, sides), p, m);
  }

  /** 同じ平面の点を並べた板（表から見て反時計回り） */
  plate(pts: [number, number, number][], p: Paint): this {
    const g = new THREE.BufferGeometry();
    const v: number[] = [];
    for (let i = 1; i < pts.length - 1; i++) v.push(...pts[0], ...pts[i], ...pts[i + 1]);
    g.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
    g.computeVertexNormals();
    return this.geometry(g, p);
  }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.setAttribute('surf', new THREE.Float32BufferAttribute(this.surf, 3));
    return g;
  }
}

/** Kit の形に使う材質。低い段は模様なしの軽い材質にする */
export function kitMaterial(simple: boolean, lightGain: number): THREE.Material {
  if (simple) return new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, metalness: 1, side: THREE.DoubleSide });
  mat.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec3 surf;\nvarying vec3 vSurf;\nvarying vec3 vKitT;\nvarying vec2 vKit;')
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
vSurf = surf;
// 面の上の横方向（壁も屋根も、波板の溝に直角な向き）と、その向きの位置
vKitT = abs(normal.y) > 0.99 ? vec3(1.0, 0.0, 0.0) : normalize(cross(normal, vec3(0.0, 1.0, 0.0)));
vKit = vec2(dot(position - vec3(${RUNWAY.x}.0, 0.0, ${RUNWAY.z}.0), vKitT), position.y);`,
      );
    sh.fragmentShader = sh.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec3 vSurf;
varying vec3 vKitT;
varying vec2 vKit;
float kitHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float kitNoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(kitHash(i), kitHash(i + vec2(1.0, 0.0)), f.x), mix(kitHash(i + vec2(0.0, 1.0)), kitHash(i + 1.0), f.x), f.y);
}`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
  int finish = int(vSurf.z + 0.5);
  float kitRough = vSurf.x;
  float kitMetal = vSurf.y;
  float along = vKit.x;
  float grime = kitNoise(vec2(along * 0.9, vKit.y * 0.35)) * 0.6 + kitNoise(vec2(along * 5.0, vKit.y * 0.7)) * 0.4;
  float bend = 0.0;
  if (finish == 1 || finish == 5) {
    // 波板。0.25 m ごとの溝と、たてに流れた汚れ
    float period = finish == 1 ? 0.25 : 0.5;
    float ph = along / period;
    // 溝が 3 画素より細かくなる遠くでは、しま模様のちらつきになるので消す
    float fine = 1.0 - smoothstep(0.12, 0.34, fwidth(ph));
    float w = fract(ph);
    float down = smoothstep(0.18, 0.26, w) - smoothstep(0.62, 0.70, w);
    // 溝の傾きは、1 画素の幅で平均してから使う。細い光の点が、丸いしま模様になって見えるのを防ぐ
    float px = max(0.04, fwidth(ph) * 0.75);
    vec2 gr = fract(vec2(ph + px, ph - px));
    vec2 gh = smoothstep(0.14, 0.30, gr) - smoothstep(0.58, 0.74, gr);
    bend = (gh.x - gh.y) / px * 0.052 * (1.0 - smoothstep(0.10, 0.22, fwidth(ph)));
    diffuseColor.rgb *= 1.0 - 0.16 * down * fine;
    float sheet = floor(along / 0.95);
    diffuseColor.rgb *= 0.95 + 0.08 * kitHash(vec2(sheet, floor(vKit.y / 5.2)));
    float streak = kitNoise(vec2(along * 7.0, vKit.y * 0.22));
    diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(0.62, 0.55, 0.47), smoothstep(0.62, 0.95, streak) * 0.45 * (1.0 - smoothstep(0.1, 0.4, fwidth(along * 7.0))));
    kitRough = clamp(kitRough + (grime - 0.5) * 0.25, 0.1, 1.0);
  } else if (finish == 2) {
    // コンクリート。型枠の継ぎ目と雨だれ
    float gx = abs(fract(along / 1.8) - 0.5) * 1.8, gy = abs(fract(vKit.y / 0.9) - 0.5) * 0.9;
    float fine = clamp(1.0 - fwidth(along) * 6.0, 0.0, 1.0);
    diffuseColor.rgb *= 1.0 - 0.25 * fine * max(1.0 - smoothstep(0.0, 0.02, 0.9 - gx), 1.0 - smoothstep(0.0, 0.02, 0.45 - gy));
    diffuseColor.rgb *= 0.74 + 0.4 * grime;
  } else if (finish == 0) {
    diffuseColor.rgb *= 0.88 + 0.22 * grime;
    kitRough = clamp(kitRough + (grime - 0.5) * 0.2, 0.08, 1.0);
  }`,
      )
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = kitRough;')
      .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = kitMetal;')
      .replace(
        '#include <normal_fragment_maps>',
        `normal = normalize(normal + (viewMatrix * vec4(normalize(vKitT) * bend, 0.0)).xyz);
  if (finish == 4) totalEmissiveRadiance += diffuseColor.rgb * ${lightGain.toFixed(1)};`,
      );
  };
  mat.customProgramCacheKey = () => `kit-${lightGain}`;
  return mat;
}

/** 草の束の形。先のとがった葉を blades 枚まとめて 1 束にし、tufts（場所などの 4 つの値）の数だけ並べる */
export function tuftGeometry(blades: number, tufts: number[]): THREE.InstancedBufferGeometry {
  const r = rng(blades);
  const pos: number[] = [];
  const blade: number[] = [];
  for (let i = 0; i < blades; i++) {
    const a = ((i + r() * 0.7) / blades) * Math.PI * 2;
    const [d, h, lean] = [Math.sqrt(r()), i ? 0.6 + r() * 0.4 : 1, 0.3 + r() * 0.7];
    for (const [side, up] of [[-1, 0], [1, 0], [0, h]]) {
      pos.push(Math.cos(a) * d, up, Math.sin(a) * d);
      blade.push(Math.cos(a) * lean * up, Math.sin(a) * lean * up, side);
    }
  }
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(pos.map((_, i) => (i % 3 === 1 ? 1 : 0)), 3));
  g.setAttribute('blade', new THREE.Float32BufferAttribute(blade, 3));
  g.setAttribute('iTuft', new THREE.InstancedBufferAttribute(new Float32Array(tufts), 4));
  g.instanceCount = tufts.length / 4;
  return g;
}

/** 草の束の材質。root は、iTuft から束の根元 foot・高さ tall・広がり spread・傾き bend・向き spin（0..1 の乱数）・色 tone を決める GLSL */
export function tuftMaterial(key: string, pars: string, root: string, uniforms: Record<string, THREE.IUniform>): THREE.Material {
  const mat = new THREE.MeshLambertMaterial({ side: THREE.DoubleSide });
  mat.customProgramCacheKey = () => `tuft-${key}`;
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, uniforms);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>\nattribute vec3 blade;\nattribute vec4 iTuft;\nuniform float uPixel;\nvarying vec3 vTone;\n${pars}`)
      .replace(
        '#include <begin_vertex>',
        `vec3 foot, tone;
  float tall, spread, bend, spin;
  ${root}
  spin *= 61.0;
  vec2 off = mat2(cos(spin), -sin(spin), sin(spin), cos(spin)) * (position.xz * spread + blade.xy * tall * bend);
  vec3 transformed = foot + vec3(off.x, position.y * tall, off.y);
  vTone = tone * (0.6 + 0.55 * position.y);`,
      )
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>
  // 葉はカメラを向き、遠くでも 1 画素より細くしない（ちらつき防止）。生えていない束は画面の外へ出す
  mvPosition.x += blade.z * max(0.004 + 0.011 * tall, -mvPosition.z * uPixel * 0.6);
  gl_Position = tall < 0.01 ? vec4(2.0, 2.0, 2.0, 1.0) : projectionMatrix * mvPosition;`,
      );
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vTone;')
      .replace('#include <map_fragment>', 'diffuseColor.rgb = vTone;')
      .replace('#include <normal_fragment_maps>', 'normal = normalize(vNormal);');
  };
  return mat;
}

/** 1 m 先の 1 画素の大きさ [m] */
export const pixelSize = (camera: THREE.PerspectiveCamera, renderer: THREE.WebGLRenderer) => 2 / (camera.projectionMatrix.elements[5] * renderer.domElement.height);
