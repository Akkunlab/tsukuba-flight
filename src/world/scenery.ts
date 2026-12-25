// 景色の要素のビルダー。content/scenery.ts の kind がここのキーに対応する。
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { SceneryDef } from '../content/types';
import { SIX_WAY_GLSL, hdrGain, sheetPair } from '../render/particles';
import type { Vec3 } from '../sim/physics';
import type { World } from '../sim/world';
import { pavedDistance } from './airfieldSurface';
import { buildGlow, type GlowLight } from './glow';
import { Kit, kitMaterial, type Paint } from './kit';

export interface SceneryContext {
  world: World;
  /** 今の風（m/s） */
  wind: () => Vec3;
  /** 雲の明るさの倍率 */
  cloudBrightness?: number;
}

export interface SceneryObject {
  object: THREE.Object3D;
  update?: (dt: number, time: number) => void;
}

type Builder = (def: SceneryDef, ctx: SceneryContext) => SceneryObject;

const num = (v: unknown, d: number) => (typeof v === 'number' ? v : d);
const text = (v: unknown, d: string) => (typeof v === 'string' ? v : d);

export function textSprite(label: string, opts: { color?: string; scale?: number } = {}): THREE.Sprite {
  const c = document.createElement('canvas');
  const g = c.getContext('2d')!;
  const font = '600 52px "Hiragino Sans", "Noto Sans JP", sans-serif';
  g.font = font;
  const w = Math.ceil(g.measureText(label).width) + 40;
  c.width = w;
  c.height = 80;
  g.font = font;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.lineWidth = 8;
  g.strokeStyle = 'rgba(8,14,22,0.75)';
  g.strokeText(label, w / 2, 42);
  g.fillStyle = opts.color ?? '#f4f7fa';
  g.fillText(label, w / 2, 42);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthWrite: false, transparent: true }));
  // 明暗の幅が広い描画では、白い文字が灰色に沈まないように明るくする
  s.onBeforeRender = (renderer) => s.material.color.setScalar(hdrGain(renderer) > 1 ? 2.6 : 1);
  const scale = opts.scale ?? 1;
  s.scale.set((w / 80) * 7 * scale, 7 * scale, 1);
  return s;
}

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** 軽い段（low）では、模様の計算と影を省く */
const isSimple = (ctx: SceneryContext) => (ctx.cloudBrightness ?? 1) <= 1;
const glowGain = (ctx: SceneryContext) => (isSimple(ctx) ? 0.9 : 7);

/** 柱や箱をまとめた、動かない部品 */
function fixture(kit: Kit, ctx: SceneryContext): THREE.Mesh {
  const m = new THREE.Mesh(kit.build(), kitMaterial(isSimple(ctx), glowGain(ctx)));
  m.castShadow = m.receiveShadow = !isSimple(ctx);
  return m;
}

const STEEL: Paint = { color: 0xc9cdcc, rough: 0.42, metal: 0.7 };
const FOOTING: Paint = { color: 0x8f8b82, rough: 0.95, finish: 'concrete' };

/** 布・紙の材質。裏から当たった日も、透けて明るく見える。inner は中の火の明るさ */
function clothMaterial(through: number, inner = 0): THREE.MeshLambertMaterial {
  const mat = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
  if (inner) mat.defines = { USE_UV: '' };
  mat.onBeforeCompile = (sh) => {
    sh.fragmentShader = sh.fragmentShader.replace(
      '#include <lights_fragment_end>',
      `#include <lights_fragment_end>
  #if NUM_DIR_LIGHTS > 0
    reflectedLight.directDiffuse += diffuseColor.rgb * directionalLights[0].color * ${through.toFixed(3)} * max(-dot(normal, directionalLights[0].direction), 0.0);
  #endif
  ${inner ? `totalEmissiveRadiance += vec3(1.0, 0.43, 0.11) * ${inner.toFixed(2)} * exp(-vUv.y * 2.2);` : ''}`,
    );
  };
  mat.customProgramCacheKey = () => `cloth-${through}-${inner}`;
  return mat;
}

/** 四角（三角形 2 つ）ごとに、中心の位置で色を決めて塗る。色の境目がにじまないよう頂点は分ける（法線はなめらかなまま） */
function paint(geo: THREE.BufferGeometry, color: (x: number, y: number, z: number) => THREE.ColorRepresentation): THREE.BufferGeometry {
  const g = geo.index ? geo.toNonIndexed() : geo;
  const p = g.attributes.position;
  const col = new Float32Array(p.count * 3);
  const c = new THREE.Color();
  const mid = new THREE.Vector3();
  const v = new THREE.Vector3();
  for (let i = 0; i < p.count; i += 6) {
    mid.set(0, 0, 0);
    for (let k = 0; k < 6; k++) mid.addScaledVector(v.fromBufferAttribute(p, i + k), 1 / 6);
    c.set(color(mid.x, mid.y, mid.z));
    for (let k = 0; k < 6; k++) c.toArray(col, (i + k) * 3);
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}

/** 1 色で塗る（つながった頂点のまま） */
function tint(geo: THREE.BufferGeometry, color: THREE.ColorRepresentation): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(n * 3).map((_, i) => [c.r, c.g, c.b][i % 3]), 3));
  return geo;
}

/** 毎フレーム形が変わる布。もとの形の点を f で動かし、法線を計算し直す。遠いときや画面の外では形を止めて、計算を省く */
class Cloth {
  readonly mesh: THREE.Mesh;
  private rest: Float32Array;
  private v = new THREE.Vector3();
  private eye = new THREE.Vector3();
  private near = true;

  constructor(parts: THREE.BufferGeometry[], through: number, shadow: boolean) {
    const g = mergeGeometries(parts);
    this.rest = (g.attributes.position.array as Float32Array).slice();
    (g.attributes.position as THREE.BufferAttribute).setUsage(THREE.DynamicDrawUsage);
    this.mesh = new THREE.Mesh(g, clothMaterial(through));
    this.mesh.castShadow = this.mesh.receiveShadow = shadow;
    this.mesh.onBeforeRender = (_r, _s, camera) => {
      const b = g.boundingSphere!;
      this.near = this.v.copy(b.center).applyMatrix4(this.mesh.matrixWorld).distanceTo(this.eye.setFromMatrixPosition(camera.matrixWorld)) < b.radius + 400;
    };
  }

  shape(f: (v: THREE.Vector3, i: number) => void) {
    if (!this.near) return;
    this.near = false;
    const g = this.mesh.geometry;
    const p = g.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < p.count; i++) {
      f(this.v.fromArray(this.rest, i * 3), i);
      p.setXYZ(i, this.v.x, this.v.y, this.v.z);
    }
    p.needsUpdate = true;
    g.computeVertexNormals();
    if (g.boundingSphere) return;
    // 風で動く分の余裕を足しておく
    g.computeBoundingSphere();
    g.boundingSphere!.radius += 20;
  }
}

export const SCENERY_BUILDERS: Record<string, Builder> = {
  label(def, ctx) {
    const g = new THREE.Group();
    const x = num(def.params.x, 0);
    const z = num(def.params.z, 0);
    const y = num(def.params.y, 40);
    const s = textSprite(text(def.params.text, def.name), { scale: num(def.params.scale, 1.4) });
    s.position.set(x, y + 4, z);
    g.add(s);
    const ground = ctx.world.terrainHeight(x, z);
    const line = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(x, ground + 2, z), new THREE.Vector3(x, y, z)]),
      new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.45 }),
    );
    g.add(line);
    return { object: g };
  },

  // 吹き流し。風が弱いと垂れ、強いと伸びる。首のところから布がしなる
  windsock(def, ctx) {
    const g = new THREE.Group();
    const x = num(def.params.x, 0);
    const z = num(def.params.z, 0);
    g.position.set(x, ctx.world.terrainHeight(x, z), z);
    const k = new Kit().box(0, 0.1, 0, 1.2, 0.3, 1.2, FOOTING).tube([0, 0.2, 0], [0, 6.9, 0], 0.11, 0.06, STEEL, 10);
    for (const [dx, dz] of [[0.5, 0.5], [-0.5, 0.5], [0.5, -0.5], [-0.5, -0.5]]) k.tube([dx, 0.2, dz], [0, 1.9, 0], 0.025, 0.025, STEEL, 5);
    g.add(fixture(k, ctx));
    const LEN = 3.6;
    const STEPS = 20;
    const stripes = [0, 1, 2, 3, 4].map((i) => {
      const r = (t: number) => 0.46 - 0.24 * t;
      return tint(new THREE.CylinderGeometry(r((i + 1) / 5), r(i / 5), LEN / 5, 18, 4, true).translate(0, ((i + 0.5) * LEN) / 5, 0).rotateX(Math.PI / 2), i % 2 ? 0xe6e4de : 0xe2420f);
    });
    const hoop = tint(new THREE.TorusGeometry(0.46, 0.022, 6, 20), 0x9a9ea0);
    const sock = new Cloth([...stripes, hoop], 0.11, !isSimple(ctx));
    sock.mesh.position.y = 6.75;
    g.add(sock.mesh);
    const line = Array.from({ length: STEPS + 1 }, () => ({ y: 0, z: 0, a: 0 }));
    let yaw = 0;
    return {
      object: g,
      update: (dt, t) => {
        const w = ctx.wind();
        const speed = Math.hypot(w.x, w.z);
        const to = Math.atan2(w.x, w.z);
        yaw += Math.atan2(Math.sin(to - yaw), Math.cos(to - yaw)) * Math.min(1, dt * 1.5);
        sock.mesh.rotation.y = yaw + Math.sin(t * 0.7) * 0.12 + Math.sin(t * 1.9) * 0.05;
        const droop = 1.3 * Math.max(0.06, 1 - speed / 5) + Math.sin(t * 1.1) * 0.07;
        for (let i = 1; i <= STEPS; i++) {
          const u = i / STEPS;
          const p = line[i - 1];
          const a = droop * (1 - Math.exp(-u * 4.5)) + Math.sin(t * 5.2 - u * 5) * 0.09 * u * (0.4 + Math.min(1, speed / 4));
          line[i].a = a;
          line[i].y = p.y - (Math.sin(a) * LEN) / STEPS;
          line[i].z = p.z + (Math.cos(a) * LEN) / STEPS;
        }
        sock.shape((v) => {
          const f = Math.min(STEPS - 0.001, Math.max(0, (v.z / LEN) * STEPS));
          const p = line[Math.floor(f)];
          const q = line[Math.floor(f) + 1];
          const m = f - Math.floor(f);
          const a = p.a + (q.a - p.a) * m;
          // 風が弱いと、口から離れるほど布がつぶれる
          const flat = 1 - Math.max(0, 0.5 - speed / 8) * (f / STEPS);
          v.set(v.x * flat, p.y + (q.y - p.y) * m + v.y * Math.cos(a), p.z + (q.z - p.z) * m + v.y * Math.sin(a));
        });
      },
    };
  },

  // 板の雲。計算で焼いた積雲の絵に、太陽の向きに合わせた陰影を付ける。全部を 1 回で描く
  clouds(def, ctx) {
    const r = rng(num(def.params.seed, 1));
    const count = num(def.params.count, 30);
    const RANGE = 9000;
    const boards: { x: number; y: number; z: number; w: number; tile: number; flip: number; far: number }[] = [];
    for (let i = 0; i < count; i++) {
      const x = (r() - 0.5) * RANGE * 2;
      const z = (r() - 0.5) * RANGE * 2;
      const y = 820 + r() * 380;
      const w = 700 + r() ** 1.6 * 1500;
      boards.push({ x, y, z, w, tile: Math.floor(r() * 8), flip: r() < 0.5 ? 0 : 1, far: 0 });
      // となりに小さな雲を添えて、板 1 枚に見えないようにする
      for (let j = 0; j < 2; j++) {
        const s = w * (0.3 + r() * 0.35);
        const a = r() * Math.PI * 2;
        boards.push({ x: x + Math.cos(a) * w * 0.55, y: y - w * 0.11 + s * 0.11, z: z + Math.sin(a) * w * 0.55, w: s, tile: Math.floor(r() * 8), flip: r() < 0.5 ? 0 : 1, far: 0 });
      }
    }
    const geo = new THREE.InstancedBufferGeometry();
    const quad = new THREE.PlaneGeometry(1, 1);
    geo.index = quad.index;
    for (const k of ['position', 'normal', 'uv']) geo.setAttribute(k, quad.attributes[k]);
    const at = new THREE.InstancedBufferAttribute(new Float32Array(boards.length * 4), 4).setUsage(THREE.DynamicDrawUsage);
    const kind = new THREE.InstancedBufferAttribute(new Float32Array(boards.length * 2), 2).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('iAt', at);
    geo.setAttribute('iKind', kind);
    geo.instanceCount = boards.length;
    const [a, b] = sheetPair('cloud');
    const mat = new THREE.MeshLambertMaterial({ transparent: true, depthWrite: false, fog: false });
    mat.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, { tCloudA: { value: a }, tCloudB: { value: b } });
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nattribute vec4 iAt;\nattribute vec2 iKind;\nvarying vec2 vCard;\nvarying vec2 vKind;\nvarying vec3 vRight, vUp, vFront;\nvarying float vFar;')
        .replace(
          '#include <project_vertex>',
          `vec3 front = cameraPosition - iAt.xyz;
  vFar = length(front);
  front /= max(vFar, 1.0);
  vec3 right = normalize(vec3(front.z, 0.0001, -front.x));
  vec3 up = cross(front, right);
  vec4 mvPosition = viewMatrix * vec4(iAt.xyz + right * position.x * iAt.w + up * position.y * iAt.w * 0.5, 1.0);
  gl_Position = projectionMatrix * mvPosition;
  vCard = uv;
  vKind = iKind;
  vRight = right;
  vUp = up;
  vFront = front;`,
        );
      sh.fragmentShader = sh.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
uniform sampler2D tCloudA, tCloudB;
varying vec2 vCard;
varying vec2 vKind;
varying vec3 vRight, vUp, vFront;
varying float vFar;
${SIX_WAY_GLSL}`,
        )
        .replace(
          '#include <map_fragment>',
          `vec2 card = vec2(vKind.y > 0.5 ? 1.0 - vCard.x : vCard.x, vCard.y);
  // 番号は補間でわずかにずれるので、丸めてから使う
  float tile = floor(vKind.x + 0.5);
  vec2 cell = vec2((mod(tile, 2.0) + clamp(card.x, 0.004, 0.996)) * 0.5, 1.0 - (floor(tile * 0.5 + 0.1) + 1.0 - clamp(card.y, 0.008, 0.992)) * 0.25);
  vec2 gx = dFdx(vCard) * vec2(0.5, 0.25), gy = dFdy(vCard) * vec2(0.5, 0.25);
  vec4 sa = textureGrad(tCloudA, cell, gx, gy);
  vec4 sb = textureGrad(tCloudB, cell, gx, gy);
  diffuseColor.rgb = vec3(${isSimple(ctx) ? '0.92' : '0.74'});
  // 遠い雲は空気に溶け、目の前の雲は板に見える前に薄れる
  diffuseColor.a = sa.a * exp(-vFar / 14000.0) * smoothstep(120.0, 700.0, vFar);
  if (diffuseColor.a < 0.004) discard;`,
        )
        .replace(
          '#include <normal_fragment_maps>',
          `vec3 toSun = vec3(0.0, 1.0, 0.0);
  #if NUM_DIR_LIGHTS > 0
    toSun = directionalLights[0].direction;
  #endif
  normal = toSun;`,
        )
        .replace(
          '#include <lights_fragment_end>',
          `#include <lights_fragment_end>
  vec3 sun = (vec4(toSun, 0.0) * viewMatrix).xyz;
  vec3 Lp = normalize(vec3(dot(sun, vRight) * (vKind.y > 0.5 ? -1.0 : 1.0), dot(sun, vUp), dot(sun, vFront)));
  // 雲の中で何度も散った光が、頭を明るく、底を暗くする
  float lift = smoothstep(0.12, 0.7, vCard.y);
  reflectedLight.directDiffuse *= tfSixWay(sa.rgb, sb.rgb, Lp) * (0.7 + 0.5 * lift);
  reflectedLight.indirectDiffuse *= 0.25 + 0.2 * lift + tfSkyWay(sa.rgb, sb.rgb);`,
        );
    };
    const mesh = new THREE.Mesh(geo, mat);
    mesh.frustumCulled = false;
    // 奥行きを書かない滑走路の面（-1）と水面（-1.5）より後に描いて、雲の手前に出ないようにする
    mesh.renderOrder = -0.5;
    const eye = new THREE.Vector3();
    mesh.onBeforeRender = (_r, _s, camera) => eye.setFromMatrixPosition(camera.matrixWorld);
    let due = 0;
    const wrap = (v: number) => (v > RANGE ? v - RANGE * 2 : v < -RANGE ? v + RANGE * 2 : v);
    return {
      object: mesh,
      update: (dt) => {
        const w = ctx.wind();
        for (const c of boards) {
          c.x = wrap(c.x + w.x * dt * 0.5);
          c.z = wrap(c.z + w.z * dt * 0.5);
        }
        // 半透明なので遠い順に並べる。雲はゆっくりしか動かないので、ときどきでよい
        due -= dt;
        if (due > 0) return;
        due = 0.25;
        for (const c of boards) c.far = (c.x - eye.x) ** 2 + (c.y - eye.y) ** 2 + (c.z - eye.z) ** 2;
        boards.sort((p, q) => q.far - p.far);
        boards.forEach((c, i) => {
          at.setXYZW(i, c.x, c.y, c.z, c.w);
          kind.setXY(i, c.tile, c.flip);
        });
        at.needsUpdate = kind.needsUpdate = true;
      },
    };
  },

  // V 字の隊列で飛ぶ渡り鳥（ハクガン）。羽ばたきは頂点シェーダーで動かし、全部を 1 回で描く
  birds(def, ctx) {
    const r = rng(num(def.params.seed, 1));
    const count = num(def.params.count, 7);
    const cx = num(def.params.x, 0);
    const cz = num(def.params.z, 0);
    const radius = num(def.params.radius, 400);
    const alt = num(def.params.alt, 90);
    const speed = num(def.params.speed, 0.05);
    const white = 0xe9e8e2;
    // 胴から首・くちばしまで。+z が前
    const body = new THREE.LatheGeometry(([[0.001, -0.66], [0.05, -0.5], [0.1, -0.3], [0.128, -0.05], [0.11, 0.2], [0.058, 0.38], [0.036, 0.56], [0.046, 0.7], [0.038, 0.78], [0.016, 0.83], [0.001, 0.9]] as [number, number][]).map(([a, b]) => new THREE.Vector2(a, b)), 10).rotateX(Math.PI / 2);
    const parts = [paint(body, (_x, _y, z) => (z > 0.8 ? 0xc9743a : white))];
    for (const side of [-1, 1]) {
      // 翼。根もとから先へ細くなり、先は少し後ろへ流れる
      const wing = new THREE.PlaneGeometry(1, 1, 8, 2).rotateX(-Math.PI / 2);
      const p = wing.attributes.position;
      for (let i = 0; i < p.count; i++) {
        const u = p.getX(i) + 0.5;
        const chord = 0.4 * (1 - u ** 2.4 * 0.8);
        p.setXYZ(i, side * (0.08 + u * 0.92), 0.05, 0.12 + (p.getZ(i) * -1) * chord - 0.26 * Math.max(0, u - 0.45) ** 1.5);
      }
      wing.computeVertexNormals();
      parts.push(paint(wing, (x) => (Math.abs(x) > 0.76 ? 0x24221f : white)));
    }
    const mat = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
    const clock = { value: 0 };
    mat.onBeforeCompile = (sh) => {
      sh.uniforms.uTime = clock;
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nuniform float uTime;').replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
  float span = max(abs(position.x) - 0.1, 0.0);
  if (span > 0.0) {
    // 先のほうが遅れて動く。ときどき羽を止めて滑空する
    float own = float(gl_InstanceID) * 1.9;
    float beat = uTime * (8.2 + sin(own) * 0.6) + own;
    float glide = 0.35 + 0.65 * smoothstep(-0.5, 0.1, sin(uTime * 0.45 + own));
    float inner = 0.10 + 0.55 * glide * sin(beat);
    float outer = inner + 0.6 * glide * sin(beat - 1.1);
    float a = min(span, 0.4), b = max(span - 0.4, 0.0);
    transformed.y += a * sin(inner) + b * sin(outer);
    transformed.x = sign(position.x) * (0.1 + a * cos(inner) + b * cos(outer));
  }`,
      );
    };
    const mesh = new THREE.InstancedMesh(mergeGeometries(parts.map((g) => (g.deleteAttribute('uv'), g))), mat, count);
    mesh.frustumCulled = false;
    const off = Array.from({ length: count }, () => r() * 6);
    const ground = ctx.world.terrainHeight(cx, cz);
    const o = new THREE.Object3D();
    o.rotation.order = 'YXZ';
    o.scale.setScalar(1.9);
    return {
      object: mesh,
      update: (_dt, t) => {
        clock.value = t;
        for (let i = 0; i < count; i++) {
          const side = i % 2 === 0 ? 1 : -1;
          const rank = Math.ceil(i / 2);
          const ang = t * speed - (rank * 6 + Math.sin(t * 0.21 + off[i]) * 1.2) / radius;
          const rr = radius + side * rank * 4.6 + Math.sin(t * 0.17 + off[i] * 2) * 0.8;
          o.position.set(cx + Math.cos(ang) * rr, ground + alt + Math.sin(t * 0.3 + off[i]) * 1.6, cz + Math.sin(ang) * rr);
          o.rotation.set(0, -ang, 0.1);
          o.updateMatrix();
          mesh.setMatrixAt(i, o.matrix);
        }
        mesh.instanceMatrix.needsUpdate = true;
      },
    };
  },

  // 滑走路から北へ延びる、順に光る誘導灯の列（光が先へ流れて進む向きを示す）
  beacons(def, ctx) {
    const g = new THREE.Group();
    const x = num(def.params.x, 0);
    const z0 = num(def.params.z, 0);
    const dz = num(def.params.dz, -120);
    const count = num(def.params.count, 12);
    const k = new Kit();
    const lights: GlowLight[] = [];
    const flash: number[] = [];
    for (let i = 0; i < count; i++) {
      const z = z0 + dz * i;
      const y = ctx.world.terrainHeight(x, z);
      flash.push(lights.length);
      if (pavedDistance(x, z) < 3) {
        // 舗装の上では、車輪で踏める埋め込みの灯にする
        k.tube([x, y + 0.1, z], [x, y + 0.17, z], 0.2, 0.16, { color: 0x3a3c3d, rough: 0.5, metal: 0.6 }, 12);
        lights.push({ x, y: y + 0.3, z, color: 0xffe2b0, size: 3.2, power: 1.4 });
        continue;
      }
      // 進入灯。横に並んだ 5 つの灯と、まん中の順に光る灯
      const top = y + 4.2;
      for (const dx of [-1.3, 1.3]) {
        k.box(x + dx, y + 0.1, z, 0.6, 0.3, 0.6, FOOTING);
        k.tube([x + dx, y, z], [x + dx, top, z], 0.055, 0.045, { ...STEEL, color: 0xd98324, metal: 0.1 }, 8);
      }
      for (const h of [1.5, 3]) k.tube([x - 1.3, y + h, z], [x + 1.3, y + h - 1.2, z], 0.02, 0.02, STEEL, 5);
      k.box(x, top, z, 5.2, 0.09, 0.09, { ...STEEL, color: 0xd98324, metal: 0.1 });
      for (const dx of [-2.4, -1.2, 0, 1.2, 2.4]) {
        k.tube([x + dx, top + 0.05, z - 0.1], [x + dx, top + 0.2, z + 0.12], 0.11, 0.13, { color: 0x4a4d4e, rough: 0.5, metal: 0.5 }, 10);
        if (dx) lights.push({ x: x + dx, y: top + 0.22, z, color: 0xffdca6, size: 1.7, power: 0.7 });
      }
      lights.push({ x, y: top + 0.24, z, color: 0xfff0d2, size: 5, power: 1.6 });
      flash[i] = lights.length - 1;
    }
    const glow = buildGlow(lights, glowGain(ctx));
    g.add(fixture(k, ctx), glow.points);
    return {
      object: g,
      update: (_dt, t) => {
        const head = (t * 2.5) % (count + 3);
        flash.forEach((at, i) => {
          const d = head - i;
          glow.level[at] = 0.12 + (d >= 0 && d < 3 ? Math.exp(-d * 2.2) : 0);
        });
        glow.touch();
      },
    };
  },

  // ゆっくり昇っていく空の灯り。高く昇ると消えて、地上近くからまた昇りはじめる
  lanterns(def, ctx) {
    const x0 = num(def.params.x, 0);
    const z0 = num(def.params.z, 0);
    const spread = num(def.params.spread, 300);
    const count = num(def.params.count, 18);
    const rise = num(def.params.rise, 120);
    const r = rng(num(def.params.seed, 1));
    const ground = ctx.world.terrainHeight(x0, z0);
    // 紙の袋。口は竹の輪で開き、上は丸くふくらむ
    const profile = ([[0.62, -1.05], [0.66, -0.95], [0.86, -0.3], [0.98, 0.35], [0.94, 0.8], [0.7, 1.12], [0.35, 1.26], [0.001, 1.3]] as [number, number][]).map(([a, b]) => new THREE.Vector2(a, b));
    const paper = new THREE.LatheGeometry(new THREE.SplineCurve(profile).getPoints(18).map((p) => p.setX(Math.max(0.001, p.x))), 20);
    const mesh = new THREE.InstancedMesh(tint(paper, 0xf0dcb8), clothMaterial(0.16, glowGain(ctx) * 0.6), count);
    mesh.frustumCulled = false;
    const items = Array.from({ length: count }, () => ({ x: x0 + (r() - 0.5) * spread, z: z0 + (r() - 0.5) * spread, phase: r(), speed: 0.012 + r() * 0.01 }));
    const o = new THREE.Object3D();
    return {
      object: mesh,
      update: (_dt, t) => {
        const w = ctx.wind();
        items.forEach((it, i) => {
          const u = (it.phase + t * it.speed) % 1;
          o.position.set(it.x + w.x * u * 40 + Math.sin(t * 0.4 + it.phase * 9) * 1.5, ground + 15 + u * rise, it.z + w.z * u * 40);
          o.rotation.set(Math.sin(t * 0.8 + it.phase * 20) * 0.1, it.phase * 6 + t * 0.15, Math.cos(t * 0.7 + it.phase * 15) * 0.1);
          o.scale.setScalar(1.15 * Math.min(1, u * 14) * Math.min(1, (1 - u) * 9));
          o.updateMatrix();
          mesh.setMatrixAt(i, o.matrix);
        });
        mesh.instanceMatrix.needsUpdate = true;
      },
    };
  },

  // 道ぞいに立つ旗の列。風になびき、風上から風下へ向きが変わる。南から滑走路へ向かう目印になる
  pennants(def, ctx) {
    const g = new THREE.Group();
    const x = num(def.params.x, 0);
    const z0 = num(def.params.z, 0);
    const dz = num(def.params.dz, -100);
    const count = num(def.params.count, 6);
    const colors = [0xb92a1f, 0xe4e3de, 0x1f56a0];
    const LEN = 4.6;
    const k = new Kit();
    const flags: THREE.BufferGeometry[] = [];
    const roots: THREE.Vector3[] = [];
    const cols = 16;
    const rows = 4;
    for (let i = 0; i < count; i++) {
      const z = z0 + dz * i;
      const y = ctx.world.terrainHeight(x, z);
      k.box(x, y + 0.05, z, 0.8, 0.3, 0.8, FOOTING).tube([x, y, z], [x, y + 10, z], 0.085, 0.045, STEEL, 10);
      k.geometry(new THREE.SphereGeometry(0.1, 10, 8).translate(x, y + 10.06, z), { color: 0xb08a3a, rough: 0.3, metal: 0.9 });
      roots.push(new THREE.Vector3(x, y + 9.1, z));
      const f = new THREE.PlaneGeometry(1, 1, cols, rows).translate(0.5, 0, 0);
      const p = f.attributes.position;
      // 先細りの三角の旗。x = 根もとからの長さ、y = 高さ
      for (let j = 0; j < p.count; j++) p.setXY(j, p.getX(j) * LEN, p.getY(j) * 1.7 * (1 - 0.86 * p.getX(j)));
      flags.push(tint(f, colors[i % colors.length]));
    }
    const cloth = new Cloth(flags, 0.13, !isSimple(ctx));
    const per = (cols + 1) * (rows + 1);
    g.add(fixture(k, ctx), cloth.mesh);
    return {
      object: g,
      update: (_dt, t) => {
        const w = ctx.wind();
        const speed = Math.hypot(w.x, w.z);
        const yaw = Math.atan2(-w.z, w.x);
        const sag = 0.75 * Math.max(0.08, 1 - speed / 4);
        cloth.shape((v, i) => {
          const n = Math.floor(i / per);
          const u = v.x / LEN;
          const ph = t * 5.4 - u * 6.5 + n * 1.3;
          const side = (Math.sin(ph) * 0.34 + Math.sin(ph * 1.7 + v.y * 1.2) * 0.12) * u;
          const a = yaw + Math.sin(t * 0.9 + n * 0.7) * 0.16;
          const along = v.x * (1 - 0.35 * sag * u);
          const root = roots[n];
          v.set(root.x + Math.cos(a) * along + Math.sin(a) * side, root.y + v.y - sag * u * u * LEN * 0.55 + Math.sin(ph * 0.8) * 0.08 * u, root.z - Math.sin(a) * along + Math.cos(a) * side);
        });
      },
    };
  },

  // 地面に並ぶ道しるべの灯り。光が滑走路のほうへ順に走り、低く飛んでもコースが見える
  guidelights(def, ctx) {
    const g = new THREE.Group();
    const x = num(def.params.x, 0);
    const z0 = num(def.params.z, 0);
    const dz = num(def.params.dz, -60);
    const count = num(def.params.count, 12);
    const k = new Kit();
    const lights: GlowLight[] = [];
    for (let i = 0; i < count; i++) {
      const z = z0 + dz * i;
      const y = ctx.world.terrainHeight(x, z);
      const paved = pavedDistance(x, z) < 1;
      if (paved) k.tube([x, y + 0.1, z], [x, y + 0.16, z], 0.16, 0.13, { color: 0x3a3c3d, rough: 0.5, metal: 0.6 }, 12);
      else {
        k.box(x, y + 0.08, z, 0.7, 0.24, 0.7, FOOTING).tube([x, y + 0.2, z], [x, y + 0.62, z], 0.05, 0.05, { ...STEEL, color: 0xd98324, metal: 0.1 }, 8);
        k.tube([x, y + 0.6, z], [x, y + 0.78, z], 0.13, 0.1, { color: 0x9fd6e2, rough: 0.12 }, 12);
      }
      lights.push({ x, y: y + (paved ? 0.25 : 0.72), z, color: 0x74ddff, size: 3, power: 1.2 });
    }
    const glow = buildGlow(lights, glowGain(ctx));
    g.add(fixture(k, ctx), glow.points);
    return {
      object: g,
      update: (_dt, t) => {
        const head = (t * 3) % (count + 4);
        for (let i = 0; i < count; i++) {
          const d = head - i;
          glow.level[i] = 0.16 + (d >= 0 && d < 4 ? 1 - d / 4 : 0);
        }
        glow.touch();
      },
    };
  },

  // 滑走路の脇に立つ距離標識。南端からの距離（m）が読めて、離陸の走り出しの目安になる
  markers(def, ctx) {
    const g = new THREE.Group();
    const x = num(def.params.x, 0);
    const z0 = num(def.params.z, 0);
    const dz = num(def.params.dz, -250);
    const count = num(def.params.count, 5);
    // 黒地に白い数字の板。数字は 1 枚の絵に縦に並べる
    const W = 512;
    const H = 192;
    const c = document.createElement('canvas');
    c.width = W;
    c.height = H * count;
    const pen = c.getContext('2d')!;
    const k = new Kit();
    const faces: THREE.BufferGeometry[] = [];
    for (let i = 0; i < count; i++) {
      pen.fillStyle = '#e9e8e2';
      pen.fillRect(0, i * H, W, H);
      pen.fillStyle = '#101112';
      pen.fillRect(9, i * H + 9, W - 18, H - 18);
      pen.fillStyle = '#f3f2ec';
      pen.font = '700 138px "Helvetica Neue", Arial, sans-serif';
      pen.textAlign = 'center';
      pen.textBaseline = 'middle';
      pen.fillText(`${Math.abs(dz) * (i + 1)} m`, W / 2, i * H + H / 2 + 8);
      const z = z0 + dz * (i + 1);
      const y = ctx.world.terrainHeight(x, z);
      k.box(x, y + 1.35, z, 3.3, 1.28, 0.16, { color: 0x4b4e50, rough: 0.5, metal: 0.4 });
      for (const dx of [-1.15, 1.15]) k.tube([x + dx, y, z], [x + dx, y + 0.8, z], 0.05, 0.05, STEEL, 8).box(x + dx, y + 0.08, z, 0.5, 0.24, 0.5, FOOTING);
      for (const back of [0, 1]) {
        const f = new THREE.PlaneGeometry(3.2, 1.2).translate(0, 0, 0.085).rotateY(back * Math.PI).translate(x, y + 1.35, z);
        const uv = f.attributes.uv;
        for (let j = 0; j < 4; j++) uv.setY(j, 1 - (i + 1 - uv.getY(j)) / count);
        faces.push(f);
      }
    }
    const map = new THREE.CanvasTexture(c);
    map.colorSpace = THREE.SRGBColorSpace;
    map.anisotropy = 4;
    // 夜も読めるよう、中から照らす板
    const board = new THREE.Mesh(mergeGeometries(faces), new THREE.MeshLambertMaterial({ map, emissiveMap: map, emissive: 0xffffff, emissiveIntensity: isSimple(ctx) ? 0.06 : 0.3 }));
    g.add(fixture(k, ctx), board);
    return { object: g };
  },
  // ゆっくり漂う熱気球。風のままに流れ、行き過ぎたら元の位置の反対側から戻ってくる
  balloons(def, ctx) {
    const g = new THREE.Group();
    const r = rng(num(def.params.seed, 1));
    const cx = num(def.params.x, 0);
    const cz = num(def.params.z, 0);
    const spread = num(def.params.spread, 500);
    const alt = num(def.params.alt, 140);
    const count = num(def.params.count, 3);
    const simple = isSimple(ctx);
    // 色の組。布の継ぎ目（ゴア）ごとに塗り分ける
    const looks = [
      { colors: [0xc2281b, 0xe8e4d8, 0xc2281b, 0xd9962a], twist: 0 },
      { colors: [0xe0a21c, 0xcf5a18, 0x9c1f1a, 0xe0a21c], twist: 1 },
      { colors: [0x1d4f96, 0xe6e4dc, 0x1d4f96, 0x3f8fc4], twist: 0 },
      { colors: [0x2f7d46, 0xe6dfc8, 0xd9b32c, 0x2f7d46], twist: 1 },
      { colors: [0x6f2c86, 0xd8557a, 0xe9c9a0, 0x6f2c86], twist: 0 },
    ];
    const GORES = 24;
    const fine = simple ? 2 : 4;
    const profile = new THREE.SplineCurve(([[2, 7.5], [4.5, 10.3], [7.6, 14.2], [10.2, 18.5], [11.7, 22.6], [12, 25.6], [11.3, 28.7], [9.3, 31.4], [6.3, 33.3], [3, 34.3], [0.01, 34.6]] as [number, number][]).map(([a, b]) => new THREE.Vector2(a, b))).getPoints(simple ? 16 : 26);
    const mat = clothMaterial(0.15);
    const items: { root: THREE.Mesh; off: number }[] = [];
    for (let i = 0; i < count; i++) {
      const look = looks[i % looks.length];
      const env = new THREE.LatheGeometry(profile, GORES * fine);
      const p = env.attributes.position;
      // 布は縫い目のあいだで外へふくらむ
      for (let j = 0; j < p.count; j++) {
        const a = Math.atan2(p.getX(j), p.getZ(j) || 1e-6);
        const swell = 1 + 0.028 * Math.abs(Math.sin((a * GORES) / 2));
        p.setXYZ(j, p.getX(j) * swell, p.getY(j), p.getZ(j) * swell);
      }
      env.computeVertexNormals();
      const envelope = paint(env, (x, y, z) => {
        const gore = Math.floor(((Math.atan2(x, z) / (Math.PI * 2) + 1) * GORES) % GORES);
        if (y > 32.6) return look.colors[0];
        if (y < 10.4) return look.colors[2];
        const row = look.twist ? Math.floor((y - 10.4) / 2.8) : 0;
        return look.colors[(((gore + row) >> 1) + (look.twist ? 0 : y > 17 && y < 21.5 ? 1 : 0)) % 4];
      });
      // 口の下の風よけ・綱・火口・かご
      const k = new Kit().geometry(new THREE.CylinderGeometry(2.02, 1.7, 1.7, 24, 1, true).translate(0, 6.7, 0), { color: 0xd8d2c2 });
      const wicker = { color: 0x6b4523 };
      for (const [sx, sz] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
        k.tube([sx * 1.42, 7.4, sz * 1.42], [sx * 1.1, 3.9, sz * 0.75], 0.025, 0.025, { color: 0x55524c }, 4);
        k.tube([sx * 1.1, 3.9, sz * 0.75], [sx * 1.15, 1.9, sz * 0.8], 0.05, 0.05, { color: 0x2c2a28 }, 6);
      }
      k.box(0, 3.9, 0, 2.3, 0.07, 0.07, { color: 0x8d9092 }).box(0, 3.9, 0, 0.07, 0.07, 1.6, { color: 0x8d9092 });
      for (const bx of [-0.35, 0.35]) k.tube([bx, 3.7, 0], [bx, 4.5, 0], 0.16, 0.24, { color: 0xa4a7a8 }, 10);
      for (let h = 0; h < 6; h++) k.box(0, 0.75 + h * 0.2, 0, 2.5 + (h % 2) * 0.05, 0.19, 1.75 + (h % 2) * 0.05, { color: h % 2 ? 0x6b4523 : 0x835a30 });
      k.box(0, 1.95, 0, 2.66, 0.14, 1.9, { color: 0x3a2416 }).box(0, 0.6, 0, 2.55, 0.12, 1.8, wicker);
      for (const px of [-0.55, 0.5]) k.tube([px, 1.6, 0.1], [px, 2.45, 0.1], 0.2, 0.17, { color: px < 0 ? 0x27405e : 0x8c3a2c }, 8).geometry(new THREE.SphereGeometry(0.14, 10, 8).translate(px, 2.62, 0.1), { color: 0xa9795c });
      const rig = k.build();
      for (const geo of [envelope, rig]) for (const name of Object.keys(geo.attributes)) if (!['position', 'normal', 'color'].includes(name)) geo.deleteAttribute(name);
      const root = new THREE.Mesh(mergeGeometries([envelope, rig]), mat);
      root.castShadow = !simple;
      root.position.set(cx + (r() - 0.5) * spread, 0, cz + (r() - 0.5) * spread);
      g.add(root);
      items.push({ root, off: r() * 10 });
    }
    return {
      object: g,
      update: (dt, t) => {
        const w = ctx.wind();
        for (const it of items) {
          const p = it.root.position;
          p.x += w.x * dt * 0.3 + 0.8 * dt;
          p.z += w.z * dt * 0.3;
          if (p.x > cx + spread) p.x -= spread * 2;
          if (p.x < cx - spread) p.x += spread * 2;
          if (p.z > cz + spread) p.z -= spread * 2;
          if (p.z < cz - spread) p.z += spread * 2;
          p.y = ctx.world.terrainHeight(p.x, p.z) + alt + Math.sin(t * 0.25 + it.off) * 6;
          it.root.rotation.set(Math.sin(t * 0.31 + it.off) * 0.012, t * 0.02 + it.off, Math.sin(t * 0.27 + it.off * 2) * 0.012);
        }
      },
    };
  },
  // 風にたなびく凧。地面の一点から糸でつながり、風上へ流れて揺れる
  kites(def, ctx) {
    const g = new THREE.Group();
    const r = rng(num(def.params.seed, 1));
    const cx = num(def.params.x, 0);
    const cz = num(def.params.z, 0);
    const alt = num(def.params.alt, 60);
    const count = num(def.params.count, 3);
    const colors = [0xb92a1f, 0x1f56a0, 0xd99a1c, 0x2f7d46];
    const TAIL = 26;
    const parts: THREE.BufferGeometry[] = [];
    const plain = (geo: THREE.BufferGeometry) => {
      geo.deleteAttribute('uv');
      return geo;
    };
    // 六角凧。骨に沿って少し折れ、上下に色の帯が入る。尾は 2 本
    for (let i = 0; i < count; i++) {
      const hex = [[0, 1.75], [-1.35, 0.85], [-1.35, -0.85], [0, -1.75], [1.35, -0.85], [1.35, 0.85]];
      const face: number[] = [];
      const quad = (a: number[], b: number[], c: number[], d: number[]) => face.push(...a, ...b, ...c, ...a, ...c, ...d);
      const at = (x: number, y: number) => [x, y, 0.28 * (1 - Math.abs(x) / 1.35)];
      for (const s of [-1, 1]) {
        const e = hex[s < 0 ? 1 : 5];
        const f = hex[s < 0 ? 2 : 4];
        const steps = 6;
        for (let j = 0; j < steps; j++) {
          const top = (x: number) => 1.75 - (0.9 * Math.abs(x)) / 1.35;
          const lerp = (x: number, k: number) => top(x) * (1 - (2 * k) / steps);
          quad(at(0, lerp(0, j)), at(e[0], lerp(e[0], j)), at(f[0], lerp(f[0], j + 1)), at(0, lerp(0, j + 1)));
        }
      }
      const body = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(face, 3));
      body.computeVertexNormals();
      const main = colors[i % colors.length];
      parts.push(paint(body, (_x, y) => (Math.abs(y) < 0.42 ? 0xe9e6da : Math.abs(y) < 0.85 ? main : y > 0 ? 0x1b1c20 : main)));
      for (const s of [-1, 1]) {
        const tail = plain(new THREE.PlaneGeometry(0.16, 8, 1, TAIL).translate(s * 0.75, -5.3, 0));
        parts.push(tint(tail.toNonIndexed(), 0xe9e6da));
      }
    }
    const cloth = new Cloth(parts, 0.15, !isSimple(ctx));
    const per = parts[0].attributes.position.count + parts[1].attributes.position.count * 2;
    // 糸は風をはらんで、ゆるくたわむ
    const SEG = 14;
    const thread = new THREE.BufferAttribute(new Float32Array(count * SEG * 6), 3).setUsage(THREE.DynamicDrawUsage);
    const lines = new THREE.LineSegments(new THREE.BufferGeometry().setAttribute('position', thread), new THREE.LineBasicMaterial({ color: 0xdedcd2, transparent: true, opacity: 0.4 }));
    lines.frustumCulled = false;
    g.add(cloth.mesh, lines);
    const items = Array.from({ length: count }, () => {
      const off = r() * 10;
      const x = cx + (r() - 0.5) * 120;
      const z = cz + (r() - 0.5) * 120;
      return { off, x, z, y: ctx.world.terrainHeight(x, z), at: new THREE.Vector3(), turn: new THREE.Matrix4() };
    });
    const e = new THREE.Euler(0, 0, 0, 'YXZ');
    return {
      object: g,
      update: (_dt, t) => {
        const w = ctx.wind();
        const dir = Math.atan2(w.x, w.z);
        items.forEach((it, i) => {
          const sway = Math.sin(t * 0.8 + it.off);
          it.at.set(it.x + w.x * 4 + Math.sin(dir) * 45 + sway * 6, it.y + alt + Math.sin(t * 0.5 + it.off) * 4, it.z + w.z * 4 + Math.cos(dir) * 45);
          // 風上へ向いて、少し寝る
          it.turn.makeRotationFromEuler(e.set(-0.5 + Math.sin(t * 1.3 + it.off) * 0.06, dir + Math.PI + sway * 0.1, sway * 0.22));
          for (let j = 0; j < SEG; j++) {
            for (const end of [0, 1]) {
              const u = (j + end) / SEG;
              thread.setXYZ(i * SEG * 2 + j * 2 + end, it.x + (it.at.x - it.x) * u, it.y + 1 + (it.at.y - it.y - 1) * u - Math.sin(Math.PI * u) * 5, it.z + (it.at.z - it.z) * u);
            }
          }
        });
        thread.needsUpdate = true;
        cloth.shape((v, n) => {
          const it = items[Math.floor(n / per)];
          const down = Math.max(0, -v.y - 1.3);
          const ph = t * 4.6 - down * 1.1 + it.off + v.x;
          v.x += Math.sin(ph) * 0.09 * down;
          v.z += Math.cos(ph * 0.8) * 0.07 * down - down * 0.35;
          v.applyMatrix4(it.turn).add(it.at);
        });
      },
    };
  },
};

export const SCENERY_KINDS = Object.keys(SCENERY_BUILDERS);

export function buildScenery(defs: SceneryDef[], ctx: SceneryContext): SceneryObject[] {
  const out: SceneryObject[] = [];
  for (const d of defs) {
    const b = SCENERY_BUILDERS[d.kind];
    if (!b) continue;
    try {
      out.push(b(d, ctx));
    } catch (e) {
      console.warn('scenery failed', d.id, e);
    }
  }
  return out;
}
