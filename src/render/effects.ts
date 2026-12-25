// 軌跡（テール）・リング・爆発・影。
import * as THREE from 'three';
import type { TrailSetting } from '../content/types';
import { Kit } from '../world/kit';
import { noiseTexture } from '../world/textures';
import { Puffs, SmokeTrail, Sparks, hdrGain } from './particles';

const MAX = 600;
const WHITE = new THREE.Color(1, 1, 1);

/** 軽い段（low）の軌跡。帯を筒のように見せる陰影と、ところどころほつれる縁を足す */
const RIBBON_VERTEX = `
vec3 toCam = normalize(cameraPosition - position);
vec3 wide = cross(aDir, toCam);
float wl = length(wide);
wide = wl > 0.08 ? wide / wl : aSide;
transformed = position + wide * aShape.x * aShape.y;
vTrail = vec4(aShape.x, aShape.z, aShape.w, aShape.y);
vWide = (viewMatrix * vec4(wide, 0.0)).xyz;
vAlong = (viewMatrix * vec4(aDir, 0.0)).xyz;
vToCam = (viewMatrix * vec4(toCam, 0.0)).xyz;
`;

class RibbonTrail {
  readonly mesh: THREE.Mesh;
  private positions = new Float32Array(MAX * 2 * 3);
  private sides = new Float32Array(MAX * 2 * 3);
  private dirs = new Float32Array(MAX * 2 * 3);
  /** 端（-1 か 1）・半分の太さ・飛んだ距離・古さ */
  private shapes = new Float32Array(MAX * 2 * 4);
  private colors = new Float32Array(MAX * 2 * 4);
  /** c: おまかせの色、w: 太さ、id: 通し番号（点線と虹の模様に使う）、d: 飛んだ距離 */
  private pts: { p: THREE.Vector3; side: THREE.Vector3; c: THREE.Color; w: number; id: number; d: number }[] = [];
  private geo: THREE.BufferGeometry;
  private emitTimer = 0;
  private nextId = 0;
  private time = 0;
  private tmp = new THREE.Color();
  private dir = new THREE.Vector3();

  constructor() {
    this.geo = new THREE.BufferGeometry();
    const put = (name: string, array: Float32Array, size: number) => this.geo.setAttribute(name, new THREE.BufferAttribute(array, size).setUsage(THREE.DynamicDrawUsage));
    put('position', this.positions, 3);
    put('aSide', this.sides, 3);
    put('aDir', this.dirs, 3);
    put('aShape', this.shapes, 4);
    put('color', this.colors, 4);
    this.geo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(MAX * 2 * 3).fill(0.577), 3));
    const idx: number[] = [];
    for (let i = 0; i < MAX - 1; i++) {
      const a = i * 2;
      idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
    this.geo.setIndex(idx);
    const noise = { value: noiseTexture(31, 256) };
    // solid = 濃い所の奥行きだけを書く（立体の雲が、手前の煙に重ならないように）
    const material = (solid: boolean) => {
      const mat = new THREE.MeshLambertMaterial({ vertexColors: true, transparent: true, side: THREE.DoubleSide, depthWrite: solid, colorWrite: !solid });
      mat.customProgramCacheKey = () => `trail-${solid}`;
      mat.onBeforeCompile = (sh) => {
        sh.uniforms.tNoise = noise;
        sh.vertexShader = sh.vertexShader
          .replace('#include <common>', '#include <common>\nattribute vec3 aSide, aDir;\nattribute vec4 aShape;\nvarying vec4 vTrail;\nvarying vec3 vWide, vAlong, vToCam;')
          .replace('#include <begin_vertex>', `#include <begin_vertex>\n${RIBBON_VERTEX}`);
        sh.fragmentShader = sh.fragmentShader
          .replace(
            '#include <common>',
            `#include <common>
uniform sampler2D tNoise;
varying vec4 vTrail;
varying vec3 vWide, vAlong, vToCam;
float tfPuff(vec2 m) { return clamp((texture2D(tNoise, m * 0.041).r * 0.6 + texture2D(tNoise, m * 0.13 + 0.37).g * 0.4 - 0.5) * 2.3 + 0.5, 0.0, 1.0); }`,
          )
          .replace(
            '#include <color_fragment>',
            `#include <color_fragment>
  // もくもくした縁。機体の近くは細くまとまり、うしろへ行くほどほつれる
  float across = vTrail.x;
  vec2 place = vec2(vTrail.y, across * vTrail.w);
  float puff = tfPuff(place);
  float body = max(1.0 - across * across, 0.0);
  float loose = min(1.0, 0.35 + vTrail.z * 1.6);
  diffuseColor.a *= smoothstep(0.02, 0.5, body - (1.0 - puff) * loose * 0.75);
  diffuseColor.rgb *= 0.72 + 0.4 * puff;
  ${solid ? 'if (diffuseColor.a < 0.5) discard;' : ''}`,
          )
          .replace(
            '#include <normal_fragment_maps>',
            `vec2 slope = vec2(tfPuff(place + vec2(0.35, 0.0)), tfPuff(place + vec2(0.0, 0.35))) - puff;
  normal = normalize(vWide * (across - slope.y * 2.2) - vAlong * slope.x * 2.2 + vToCam * (sqrt(body) + 0.12));`,
          )
          // 煙は光を通すので、日陰の側にも光が回る。色が分かるよう、暗くなりすぎないようにする
          .replace(
            '#include <lights_fragment_end>',
            `#include <lights_fragment_end>
  #if NUM_DIR_LIGHTS > 0
    reflectedLight.directDiffuse = reflectedLight.directDiffuse * 0.65 + directionalLights[0].color * diffuseColor.rgb * RECIPROCAL_PI * 0.32;
  #endif`,
          );
      };
      return mat;
    };
    this.mesh = new THREE.Mesh(this.geo, material(false));
    this.mesh.renderOrder = 4;
    const depth = new THREE.Mesh(this.geo, material(true));
    depth.renderOrder = 4.5;
    this.mesh.add(depth);
    this.mesh.frustumCulled = depth.frustumCulled = false;
  }

  clear() {
    this.pts = [];
    this.geo.setDrawRange(0, 0);
  }

  update(dt: number, pos: THREE.Vector3, right: THREE.Vector3, width: number, autoColor: THREE.Color, emit: boolean, style: TrailSetting['style'], custom: THREE.Color | null) {
    this.emitTimer += dt;
    this.time += dt;
    if (emit && this.emitTimer >= 1 / 30) {
      this.emitTimer = 0;
      const last = this.pts[this.pts.length - 1];
      if (!last || last.p.distanceToSquared(pos) > 0.04) {
        this.pts.push({ p: pos.clone(), side: right.clone(), c: autoColor.clone(), w: width, id: this.nextId++, d: last ? last.d + last.p.distanceTo(pos) : 0 });
        if (this.pts.length > MAX) this.pts.shift();
      }
    }
    const n = this.pts.length;
    for (let i = 0; i < n; i++) {
      const pt = this.pts[i];
      const age = 1 - i / Math.max(n - 1, 1);
      // 出てすぐは細く、うしろへ行くほど広がって薄れる
      let w = pt.w * (0.55 + 0.75 * Math.min(1, age * 3)) * (1 - age * 0.25);
      if (style === 'dots' && pt.id % 6 >= 3) w = 0;
      let c = style === 'rainbow' ? this.tmp.setHSL((pt.d / 26) % 1, 0.95, 0.5) : (custom ?? pt.c);
      let a = Math.min(1, (1 - age) * 1.5) * 0.95;
      if (style === 'sparkle') {
        // 星くずのように、場所ごとにまたたいて白く光る（太さは変えない。帯が大きいと、四角い板に見える）
        const tw = 0.5 + 0.5 * Math.sin(pt.id * 1.7 + this.time * 9);
        a *= 0.35 + 0.65 * tw;
        c = this.tmp.copy(custom ?? pt.c).lerp(WHITE, tw * 0.6);
      }
      if (style === 'pulse') {
        // 音のひびきのように、太さが拍をうってふくらむ。ふくらみは軌跡にそって後ろへ流れる
        const beat = Math.max(0, Math.sin(pt.id * 0.5 - this.time * 12));
        w *= 0.55 + beat * beat * 1.5;
        a *= 0.5 + 0.5 * beat;
      }
      const next = this.pts[Math.min(n - 1, i + 1)];
      this.dir.copy(next.p).sub(this.pts[Math.max(0, i - 1)].p).normalize();
      for (let sd = 0; sd < 2; sd++) {
        const k = i * 2 + sd;
        pt.p.toArray(this.positions, k * 3);
        pt.side.toArray(this.sides, k * 3);
        this.dir.toArray(this.dirs, k * 3);
        this.shapes[k * 4] = sd * 2 - 1;
        this.shapes[k * 4 + 1] = w;
        this.shapes[k * 4 + 2] = pt.d;
        this.shapes[k * 4 + 3] = age;
        this.colors[k * 4] = c.r;
        this.colors[k * 4 + 1] = c.g;
        this.colors[k * 4 + 2] = c.b;
        this.colors[k * 4 + 3] = a;
      }
    }
    for (const name of ['position', 'aSide', 'aDir', 'aShape', 'color']) this.geo.attributes[name].needsUpdate = true;
    this.geo.setDrawRange(0, Math.max(0, (n - 1) * 6));
  }
}

/** 機体のうしろに残る軌跡。軽い段は 1 枚の帯、ほかの段は煙の粒で描く */
export class Trail {
  readonly mesh = new THREE.Group();
  /** 色と形は描くたびに読むので、変えるとすぐ軌跡全体に反映される */
  setting: TrailSetting = { mode: 'auto', color: '#ffffff', style: 'ribbon' };
  baseWidth = 1.5;
  private ribbon = new RibbonTrail();
  private smoke: SmokeTrail | null = null;
  private custom = new THREE.Color();

  constructor() {
    this.mesh.add(this.ribbon.mesh);
    // 明暗の幅が広い段（medium 以上）と分かったら、煙に取り替える。軽い段では煙の絵を読み込まない
    this.ribbon.mesh.onBeforeRender = (renderer) => {
      if (this.smoke || hdrGain(renderer) <= 1) return;
      this.smoke = new SmokeTrail();
      this.mesh.add(this.smoke.mesh);
      this.ribbon.mesh.visible = false;
    };
  }

  clear() {
    this.ribbon.clear();
    this.smoke?.clear();
  }

  /** 毎フレーム呼ぶ。autoColor はおまかせのときの今の色、level は音の大きさ (0..1)、wind は煙を流す風 [m/s] */
  update(dt: number, pos: THREE.Vector3, right: THREE.Vector3, autoColor: THREE.Color, level: number, emit: boolean, wind = { x: 0, z: 0 }) {
    const { mode, color, style } = this.setting;
    const custom = mode === 'custom' ? this.custom.set(color) : null;
    if (this.smoke) this.smoke.update(dt, pos, this.baseWidth * (0.8 + level * 0.6), autoColor, emit, style, custom, wind);
    else this.ribbon.update(dt, pos, right, this.baseWidth * (0.6 + level * 1.4), autoColor, emit, style, custom);
  }
}

/** 通過の目印の輪。金属の枠に灯りの列が走り、まわりがほのかに光る */
export class Rings {
  readonly group = new THREE.Group();
  private rings: THREE.Group[] = [];
  private beam: THREE.Mesh;
  private time = { value: 0 };
  private gain = { value: 1 };
  /** 1 m 先の 1 m が何画素になるか */
  private px = { value: 900 };
  private size = new THREE.Vector2();
  private active = this.material(new THREE.Color(1, 0.33, 0.025), 0.62, 1, 3);
  private later = this.material(new THREE.Color(0.1, 0.5, 1), 0.6, 0, 2);
  private halo = this.haloMaterial(new THREE.Color(1, 0.4, 0.06), 0.42);
  private haloLater = this.haloMaterial(new THREE.Color(0.2, 0.6, 1), 0.18);

  constructor() {
    this.beam = new THREE.Mesh(
      new THREE.CylinderGeometry(1, 1.6, 1, 20, 1, true),
      new THREE.ShaderMaterial({
        uniforms: { uTime: this.time, uGain: this.gain },
        vertexShader: 'varying vec2 vUv; varying float vRim; void main() { vUv = uv; vec4 mv = modelViewMatrix * vec4(position, 1.0); vRim = abs(dot(normalize(normalMatrix * vec3(normal.x, 0.0, normal.z)), normalize(-mv.xyz))); gl_Position = projectionMatrix * mv; }',
        fragmentShader: `varying vec2 vUv; varying float vRim; uniform float uTime, uGain;
void main() {
  float a = pow(clamp(vRim, 0.0, 1.0), 2.5) * (0.10 + 0.10 * smoothstep(0.86, 1.0, fract(vUv.y * 3.0 - uTime * 0.5))) * (1.0 - vUv.y * 0.65);
  gl_FragColor = vec4(vec3(1.0, 0.6, 0.16) * a * uGain, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      }),
    );
    this.group.add(this.beam);
  }

  /** 明るさの物差しと、画面の細かさを伝える */
  private prepare = (renderer: THREE.WebGLRenderer, _scene: THREE.Scene, camera: THREE.Camera) => {
    this.gain.value = hdrGain(renderer);
    const h = renderer.getRenderTarget()?.height ?? renderer.getDrawingBufferSize(this.size).y;
    this.px.value = (h / 2) * camera.projectionMatrix.elements[5];
  };

  /** chase = 光が輪を走る強さ、thin = 遠くで細くなりすぎないようにする最小の太さ（半径、画素） */
  private material(light: THREE.Color, power: number, chase: number, thin: number): THREE.Material {
    const mat = new THREE.MeshStandardMaterial({ color: 0x8f969c, roughness: 0.34, metalness: 0.85 });
    mat.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, { uLight: { value: light.clone().multiplyScalar(power) }, uTime: this.time, uGain: this.gain, uPx: this.px });
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec2 vRing;\nuniform float uPx;')
        .replace('#include <begin_vertex>', `#include <begin_vertex>\nvRing = uv;\ntransformed += normal * max(0.0, ${thin.toFixed(1)} * length((modelViewMatrix * vec4(position, 1.0)).xyz) / uPx - 1.0);`);
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying vec2 vRing;\nuniform vec3 uLight;\nuniform float uTime, uGain;')
        .replace(
          '#include <emissivemap_fragment>',
          `float seg = vRing.x * 72.0;
  float lamp = smoothstep(0.08, 0.16, fract(seg)) * (1.0 - smoothstep(0.84, 0.92, fract(seg)));
  // 灯りは輪に沿った 4 列。光の濃い所が輪を走る。遠くでは粒が見えないので、輪全体を光らせる
  float strip = 1.0 - smoothstep(0.10, 0.17, abs(fract(vRing.y * 4.0) - 0.5));
  float far = smoothstep(0.2, 0.7, fwidth(seg));
  lamp = mix(lamp, 0.85, far);
  strip = mix(strip, 0.9, far);
  float run = ${chase.toFixed(1)} * pow(0.5 + 0.5 * cos((vRing.x * 3.0 - uTime * 0.55) * 6.2831853), 6.0);
  totalEmissiveRadiance += uLight * uGain * strip * lamp * (0.75 + 1.6 * run);
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.03), strip);`,
        );
    };
    mat.customProgramCacheKey = () => `ring-${chase}-${thin}`;
    return mat;
  }

  private haloMaterial(color: THREE.Color, power: number): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
      uniforms: { uColor: { value: color.clone().multiplyScalar(power) }, uTime: this.time, uGain: this.gain },
      vertexShader: 'varying float vR; void main() { vR = uv.x; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: `varying float vR; uniform vec3 uColor; uniform float uTime, uGain;
void main() {
  float d = abs(vR);
  float a = exp(-d * d * 9.0) * (1.0 - d) + (vR < 0.0 ? 0.05 * (1.0 + vR) : 0.0);
  // 明暗の幅が広い描画では、明るい空に負けないよう強める
  gl_FragColor = vec4(uColor * a * uGain * (uGain > 1.5 ? 2.4 : 1.0) * (0.82 + 0.18 * sin(uTime * 3.2)), 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
  }

  set(points: THREE.Vector3[], radius: number, groundAt: (x: number, z: number) => number) {
    for (const r of this.rings) {
      this.group.remove(r);
      for (const m of r.children) (m as THREE.Mesh).geometry.dispose();
    }
    const frame = new THREE.TorusGeometry(radius, 1.0, 12, 96);
    // 輪の内と外へ広がる光。u = -1（内側の端）〜 0（輪）〜 1（外側の端）
    const glow = new THREE.RingGeometry(radius - 9, radius + 9, 96, 2);
    const p = glow.attributes.position;
    const uv = glow.attributes.uv as THREE.BufferAttribute;
    for (let i = 0; i < p.count; i++) uv.setX(i, (Math.hypot(p.getX(i), p.getY(i)) - radius) / 9);
    this.rings = points.map((at, i) => {
      const m = new THREE.Group();
      m.add(new THREE.Mesh(frame, this.later), new THREE.Mesh(glow, this.haloLater));
      m.children[0].onBeforeRender = this.prepare;
      m.position.copy(at);
      const next = points[i + 1] ?? points[i - 1];
      if (next) m.lookAt(next.x, at.y, next.z);
      m.userData.ground = groundAt(at.x, at.z);
      this.group.add(m);
      return m;
    });
    this.setCurrent(0);
  }

  setCurrent(i: number) {
    this.rings.forEach((r, k) => {
      r.visible = k >= i;
      (r.children[0] as THREE.Mesh).material = k === i ? this.active : this.later;
      (r.children[1] as THREE.Mesh).material = k === i ? this.halo : this.haloLater;
    });
    const cur = this.rings[i];
    this.beam.visible = !!cur;
    if (cur) {
      const g = cur.userData.ground as number;
      const h = cur.position.y - g - 40;
      this.beam.scale.set(1.2, Math.max(h, 1), 1.2);
      this.beam.position.set(cur.position.x, g + Math.max(h, 1) / 2, cur.position.z);
    }
  }

  update(t: number) {
    this.time.value = t;
  }
}

/** 焦げ跡の濃さ。中心が濃く、縁は飛び散ったすすでまだらになる */
function scorchTexture(): THREE.CanvasTexture {
  const N = 256;
  const c = document.createElement('canvas');
  c.width = c.height = N;
  const g = c.getContext('2d')!;
  const noise = noiseTexture(77, N, true).image as HTMLCanvasElement;
  const soot = noise.getContext('2d')!.getImageData(0, 0, N, N).data;
  const img = g.createImageData(N, N);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const dx = x / N - 0.5;
      const dy = y / N - 0.5;
      const r = Math.hypot(dx, dy) * 2;
      const a = Math.atan2(dy, dx || 1e-6);
      const at = (u: number, v: number) => soot[((v & (N - 1)) * N + (u & (N - 1))) * 4] / 255 - 0.5;
      // 外へ飛んだ筋（向きごとの濃さ）と、まだら
      const streak = at(Math.round((a / Math.PI + 1) * 128), 40);
      const k = THREE.MathUtils.smoothstep(1.02 - r + (streak * 0.7 + at(x, y) * 0.7) * r, 0.12, 0.8);
      img.data.set([255, 255, 255, 255].map((v, i) => (i < 3 ? v * k * (0.8 + at(x * 3, y * 3) * 0.5) : v)), (y * N + x) * 4);
    }
  }
  g.putImageData(img, 0, 0);
  return new THREE.CanvasTexture(c);
}

let scorchTex: THREE.Texture | null = null;

interface Debris {
  p: THREE.Vector3;
  v: THREE.Vector3;
  rot: THREE.Euler;
  spin: THREE.Vector3;
  scale: THREE.Vector3;
  life: number;
  ground: number;
  /** 煙を引く大きな破片 */
  burning: number;
}

const DEBRIS = 40;
const rand = (a: number, b: number) => a + Math.random() * (b - a);
const spread = (y0: number, y1: number) => new THREE.Vector3(rand(-1, 1), rand(y0, y1), rand(-1, 1)).normalize();

/** 墜落の爆発：閃光・火球・破片・火花・黒煙・残り火・土ぼこり・焦げ跡・画面の揺れ */
export class Explosion {
  readonly group = new THREE.Group();
  private puffs: Puffs;
  private sparks = new Sparks();
  private debris: Debris[] = [];
  private pieces: THREE.InstancedMesh;
  private flash = new THREE.PointLight(0xffa040, 0, 400, 1.6);
  private wrecks: { at: THREE.Vector3; ground: number; t: number; scale: number; due: number }[] = [];
  private decals: THREE.Mesh[] = [];
  private tmp = new THREE.Object3D();
  /** カメラを揺らす強さ（main で読む） */
  shake = 0;

  constructor(lite = false) {
    this.puffs = new Puffs(lite);
    // 墜落の瞬間に止まらないよう、焦げ跡の絵は先に作っておく
    scorchTex ??= scorchTexture();
    // 四角や三角のそろった形に見えないよう、ひしゃげた板にする
    const shard = new THREE.IcosahedronGeometry(0.6, 0);
    const p = shard.attributes.position;
    for (let i = 0; i < p.count; i++) p.setXYZ(i, p.getX(i) * (1 + 0.5 * Math.sin(p.getZ(i) * 9)), p.getY(i) * 0.22, p.getZ(i) * (0.7 + 0.4 * Math.sin(p.getX(i) * 7)));
    shard.computeVertexNormals();
    this.pieces = new THREE.InstancedMesh(shard, new THREE.MeshStandardMaterial({ roughness: 0.5, metalness: 0.45 }), DEBRIS);
    this.pieces.count = 0;
    this.pieces.castShadow = true;
    this.pieces.frustumCulled = false;
    this.group.add(this.flash, this.pieces, this.puffs.mesh, this.sparks.mesh);
  }

  burst(at: THREE.Vector3, scale: number, color: THREE.ColorRepresentation = 0xcccccc, ground = at.y - 1) {
    const s = Math.max(1.5, scale);
    this.flash.position.copy(at).setY(at.y + s);
    this.flash.intensity = 4000 * s;
    this.shake = 1.2;
    // 火球。大きい塊が重なってふくらみ、黒い煙に変わる
    for (let i = 0; i < 9; i++) this.fire(at.clone().addScaledVector(spread(0, 1), s * rand(0.2, 1.3)), spread(0.05, 0.9).multiplyScalar(s * rand(2.5, 7)), s * rand(4.5, 7.5), rand(2.4, 3.8), ground);
    for (let i = 0; i < 12; i++) this.fire(at.clone().addScaledVector(spread(0, 0.7), s * rand(0.6, 2)), spread(0.1, 1).multiplyScalar(s * rand(5, 12)), s * rand(1.8, 3.4), rand(1.9, 3), ground);
    // 地面をはって広がる土ぼこり
    const low = at.y - ground < s * 4;
    for (let i = 0; low && i < 22; i++) {
      const a = (i / 22) * Math.PI * 2 + rand(-0.3, 0.3);
      const out = new THREE.Vector3(Math.cos(a), rand(0.05, 0.3), Math.sin(a));
      this.dust(new THREE.Vector3(at.x, ground + s * 0.6, at.z).addScaledVector(out, s), out.multiplyScalar(s * rand(3, 12)), s * rand(1.6, 4.4), rand(2.5, 6), ground);
    }
    const c = new THREE.Color();
    for (let i = 0; i < DEBRIS; i++) {
      const big = i < 7;
      const sz = s * (big ? rand(0.3, 0.6) : rand(0.06, 0.26));
      this.debris[i] = {
        p: at.clone(),
        v: spread(0.25, 1.1).multiplyScalar(s * rand(5, big ? 13 : 20)),
        rot: new THREE.Euler(rand(0, 6), rand(0, 6), rand(0, 6)),
        spin: new THREE.Vector3(rand(-12, 12), rand(-12, 12), rand(-12, 12)),
        scale: new THREE.Vector3(sz * rand(0.6, 1.6), sz, sz * rand(0.6, 1.4)),
        life: rand(16, 24),
        ground,
        burning: big ? rand(1.2, 3) : 0,
      };
      this.pieces.setColorAt(i, i % 5 < 2 ? c.set(color).multiplyScalar(rand(0.35, 0.8)) : c.setScalar(rand(0.015, 0.09)));
    }
    this.pieces.instanceColor!.needsUpdate = true;
    for (let i = 0; i < 110; i++) this.sparks.add(at.clone(), spread(-0.1, 1).multiplyScalar(rand(12, 48)), rand(0.5, 1.9), 9.8, ground);
    const scorch = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2).rotateY(rand(0, 6)),
      new THREE.MeshBasicMaterial({ alphaMap: scorchTex, color: 0x050403, transparent: true, opacity: 0.88, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -8 }),
    );
    scorch.scale.setScalar(s * 11);
    scorch.position.set(at.x, ground + 0.2, at.z);
    this.group.add(scorch);
    this.decals.push(scorch);
    this.wrecks.push({ at: new THREE.Vector3(at.x, ground + 0.5, at.z), ground, t: 0, scale: s, due: 0 });
  }

  /** 車輪が着いたときのタイヤの煙と土ぼこり。at は地面の上の位置、v は進む速さ [m/s]、radius は機体の大きさ、paved は舗装の上かどうか */
  touchdown(at: THREE.Vector3, v: THREE.Vector3, radius: number, paved: boolean) {
    const across = new THREE.Vector3(-v.z, 0, v.x).normalize();
    for (let i = 0; i < 18; i++) {
      const side = i & 1 ? 1 : -1;
      const p = at.clone().addScaledVector(across, side * radius * rand(0.18, 0.3)).addScaledVector(v, -rand(0, 0.12)).setY(at.y + 0.25);
      const out = v.clone().multiplyScalar(rand(0.1, 0.45)).addScaledVector(across, side * rand(0.2, 1.6)).setY(rand(0.3, 1.4));
      this.puffs.add({
        p, v: out, size: radius * rand(0.12, 0.24), grow: radius * rand(0.3, 0.6), life: paved ? rand(0.8, 1.6) : rand(1.4, 2.8), spin: rand(-0.4, 0.4), from: rand(10, 20), to: 62, sheet: 1,
        tint: new THREE.Color(paved ? 0x9a9a9c : 0x8c7d69).multiplyScalar(rand(0.85, 1.15)), roll: rand(0, 6.28), opacity: rand(0.3, 0.55), heat: 0, lift: 0.3, drag: 1.6, drift: 0.9, ground: at.y,
      });
    }
  }

  private fire(p: THREE.Vector3, v: THREE.Vector3, size: number, life: number, ground: number) {
    this.puffs.add({ p, v, size, grow: size * 0.55, life, spin: rand(-0.12, 0.12), from: rand(0, 5), to: 60, sheet: 0, tint: new THREE.Color(0.055, 0.05, 0.046), opacity: 1, heat: 1, lift: 2.6, drag: 1.5, drift: 0.8, ground });
  }

  private smoke(p: THREE.Vector3, size: number, dark: number, ground: number) {
    this.puffs.add({
      p, v: new THREE.Vector3(rand(-0.6, 0.6), rand(2.6, 4.4), rand(-0.6, 0.6)), size, grow: size * 0.75, life: rand(7, 11), spin: rand(-0.1, 0.1), from: rand(8, 16), to: 63, sheet: 1,
      tint: new THREE.Color(dark, dark * 0.95, dark * 0.9), opacity: 0.92, heat: 0, lift: 0.5, drag: 0.16, drift: 1, ground,
    });
  }

  private dust(p: THREE.Vector3, v: THREE.Vector3, size: number, life: number, ground: number) {
    this.puffs.add({ p, v, size, grow: size * 0.9, life, spin: rand(-0.1, 0.1), from: rand(14, 22), to: 62, sheet: 1, tint: new THREE.Color(0.27, 0.21, 0.145).multiplyScalar(rand(0.8, 1.15)), roll: rand(0, 6.28), opacity: rand(0.3, 0.6), heat: 0, lift: 0.35, drag: 1.7, drift: 0.8, ground });
  }

  update(dt: number, wind: { x: number; z: number } = { x: 0, z: 0 }) {
    this.shake = Math.max(0, this.shake - dt * 1.5);
    this.flash.intensity *= Math.max(0, 1 - dt * 7);
    // 残骸からは、しばらく炎と黒煙が出続ける
    for (const w of this.wrecks) {
      w.t += dt;
      const k = 1 - w.t / 24;
      w.due -= dt;
      while (w.due <= 0 && k > 0) {
        w.due += 0.2;
        const near = () => w.at.clone().add(new THREE.Vector3(rand(-0.8, 0.8) * w.scale, rand(0, 0.5), rand(-0.8, 0.8) * w.scale));
        if (Math.random() < 0.35 + k * 0.6) this.fire(near(), new THREE.Vector3(rand(-0.5, 0.5), rand(1.5, 3), rand(-0.5, 0.5)), w.scale * rand(1, 1.9) * (0.5 + k * 0.5), rand(0.7, 1.3), w.ground);
        if (Math.random() < 0.75) this.smoke(near().setY(w.at.y + w.scale * 0.8), w.scale * rand(1.5, 2.4), rand(0.025, 0.06), w.ground);
        if (Math.random() < 0.8) this.sparks.add(near(), new THREE.Vector3(rand(-1.5, 1.5), rand(3, 7), rand(-1.5, 1.5)), rand(1, 2.6), 0.6, w.ground);
      }
    }
    this.wrecks = this.wrecks.filter((w) => w.t < 24);
    for (const d of this.debris) {
      d.life -= dt;
      d.v.y -= 9.8 * dt;
      d.p.addScaledVector(d.v, dt);
      if (d.p.y < d.ground + 0.1) {
        d.p.y = d.ground + 0.1;
        d.v.set(d.v.x * 0.55, Math.abs(d.v.y) * 0.28, d.v.z * 0.55);
        d.spin.multiplyScalar(0.45);
      }
      d.rot.set(d.rot.x + d.spin.x * dt, d.rot.y + d.spin.y * dt, d.rot.z + d.spin.z * dt);
      if (d.burning > 0) {
        d.burning -= dt;
        if (Math.random() < dt * 26) this.puffs.add({ p: d.p.clone(), v: new THREE.Vector3(rand(-0.4, 0.4), rand(0.4, 1.4), rand(-0.4, 0.4)), size: d.scale.y * 1.2, grow: 1.5, life: rand(1.2, 2.6), spin: 0, from: 8, to: 62, sheet: Math.random() < 0.2 ? 0 : 1, tint: new THREE.Color(0.07, 0.065, 0.06), opacity: 0.6, heat: 0.75, lift: 0.5, drag: 0.6, drift: 1, ground: d.ground });
      }
    }
    this.debris = this.debris.filter((d) => d.life > 0);
    this.pieces.count = this.debris.length;
    this.debris.forEach((d, i) => {
      this.tmp.position.copy(d.p);
      this.tmp.rotation.copy(d.rot);
      this.tmp.scale.copy(d.scale).multiplyScalar(Math.min(1, d.life));
      this.tmp.updateMatrix();
      this.pieces.setMatrixAt(i, this.tmp.matrix);
    });
    if (this.debris.length) this.pieces.instanceMatrix.needsUpdate = true;
    this.puffs.update(dt, wind);
    this.sparks.update(dt, wind);
  }

  clear() {
    for (const d of this.decals) {
      this.group.remove(d);
      d.geometry.dispose();
      (d.material as THREE.Material).dispose();
    }
    this.puffs.clear();
    this.sparks.clear();
    this.debris = [];
    this.pieces.count = 0;
    this.decals = [];
    this.wrecks = [];
    this.flash.intensity = 0;
    this.shake = 0;
  }
}

export function blobShadow(): THREE.Mesh {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, 'rgba(0,0,0,0.55)');
  grad.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  const m = new THREE.Mesh(
    new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(c), transparent: true, depthWrite: false }),
  );
  m.renderOrder = 1;
  return m;
}

/** 風船の形。下がすぼまって口で結ばれ、ひもが垂れる。ひもだけ白くする */
function balloonGeometry(r: number, color: THREE.ColorRepresentation): THREE.BufferGeometry {
  const profile = [new THREE.Vector2(0.001, -1.47 * r), new THREE.Vector2(0.085 * r, -1.46 * r), new THREE.Vector2(0.04 * r, -1.38 * r)];
  for (let i = 1; i <= 28; i++) {
    const a = Math.PI * (1 - i / 28);
    const low = Math.max(0, -Math.cos(a));
    profile.push(new THREE.Vector2(Math.max(0.001, r * Math.sin(a) * (1 - 0.2 * low * low)), r * Math.cos(a) * (1 + 0.34 * low)));
  }
  const string = new THREE.CatmullRomCurve3([0, 1, 2, 3, 4].map((i) => new THREE.Vector3(Math.sin(i * 1.7) * 0.12 * i, -1.44 * r - i * r * 0.42, Math.cos(i * 1.3) * 0.08 * i)));
  return new Kit()
    .geometry(new THREE.LatheGeometry(profile, 40), { color })
    .geometry(new THREE.TubeGeometry(string, 16, 0.035, 4), { color: 0xe8e8e4 })
    .build();
}

const BALLOON_RED = 0xc40d16;
const SHREDS = 22;

export class Balloons {
  readonly group = new THREE.Group();
  private items: { x: number; y: number; z: number; pop: number; phase: number }[] = [];
  private mesh: THREE.InstancedMesh | null = null;
  private radius = 1;
  private tmp = new THREE.Object3D();
  private mat = new THREE.MeshPhysicalMaterial({ vertexColors: true, roughness: 0.2, clearcoat: 0.8, clearcoatRoughness: 0.14 });
  /** 割れたゴムの切れはし */
  private shreds: { p: THREE.Vector3; v: THREE.Vector3; turn: number; life: number }[] = [];
  private bits: THREE.InstancedMesh;

  constructor() {
    // 薄いゴムは光を通すので、日の当たらない側も内側から明るい
    this.mat.onBeforeCompile = (sh) => {
      sh.fragmentShader = sh.fragmentShader.replace(
        '#include <lights_fragment_end>',
        `#include <lights_fragment_end>
  #if NUM_DIR_LIGHTS > 0
    reflectedLight.directDiffuse += diffuseColor.rgb * directionalLights[0].color * (0.07 - 0.05 * dot(normal, directionalLights[0].direction));
  #endif`,
      );
    };
    const bit = new THREE.SphereGeometry(1, 5, 3, 0, 1.1, 0.8, 0.9).translate(-0.4, -0.5, -0.4);
    this.bits = new THREE.InstancedMesh(bit, new THREE.MeshStandardMaterial({ color: BALLOON_RED, roughness: 0.35, side: THREE.DoubleSide }), SHREDS * 6);
    this.bits.count = 0;
    this.bits.frustumCulled = false;
    this.group.add(this.bits);
  }

  set(points: { x: number; y: number; z: number }[], radius: number) {
    if (this.mesh) {
      this.group.remove(this.mesh);
      this.mesh.geometry.dispose();
      this.mesh.dispose();
      this.mesh = null;
    }
    this.shreds = [];
    this.radius = radius * 0.55;
    this.items = points.map((p, i) => ({ x: p.x, y: p.y, z: p.z, pop: -1, phase: i * 1.7 }));
    if (!points.length) return;
    this.mesh = new THREE.InstancedMesh(balloonGeometry(this.radius, BALLOON_RED), this.mat, points.length);
    this.mesh.castShadow = true;
    this.mesh.frustumCulled = false;
    this.group.add(this.mesh);
  }

  pop(i: number) {
    const it = this.items[i];
    if (!it || it.pop >= 0) return;
    it.pop = 0;
    for (let k = 0; k < SHREDS && this.shreds.length < SHREDS * 6; k++) {
      const out = new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.4, Math.random() - 0.5).normalize();
      this.shreds.push({ p: new THREE.Vector3(it.x, it.y, it.z).addScaledVector(out, this.radius * 0.8), v: out.multiplyScalar(6 + Math.random() * 14), turn: Math.random() * 6, life: 2 + Math.random() });
    }
  }

  /** リプレイの時刻 t に合わせる。この呼び出しで新しく割れた風船の番号を返す */
  replayAt(t: number, popTimes: number[]): number[] {
    const popped: number[] = [];
    this.items.forEach((it, i) => {
      const done = popTimes[i] >= 0 && popTimes[i] <= t;
      if (done && it.pop < 0) {
        this.pop(i);
        popped.push(i);
      } else if (!done) it.pop = -1;
    });
    return popped;
  }

  update(dt: number, t: number) {
    const o = this.tmp;
    this.items.forEach((it, i) => {
      if (it.pop >= 0) it.pop += dt * 14;
      o.position.set(it.x, it.y + Math.sin(t * 0.8 + it.phase) * 1.2, it.z);
      o.rotation.set(Math.sin(t * 0.9 + it.phase) * 0.09, it.phase + Math.sin(t * 0.3 + it.phase) * 0.4, Math.sin(t * 0.7 + it.phase * 2) * 0.09);
      o.scale.setScalar(it.pop < 0 ? 1 : it.pop < 1 ? 1 + it.pop * 0.25 : 0);
      o.updateMatrix();
      this.mesh?.setMatrixAt(i, o.matrix);
    });
    if (this.mesh) this.mesh.instanceMatrix.needsUpdate = true;
    if (!this.shreds.length && !this.bits.count) return;
    for (const s of this.shreds) {
      s.life -= dt;
      s.v.multiplyScalar(Math.max(0, 1 - 2.2 * dt));
      s.v.y -= 6 * dt;
      s.p.addScaledVector(s.v, dt);
    }
    this.shreds = this.shreds.filter((s) => s.life > 0);
    this.shreds.forEach((s, i) => {
      o.position.copy(s.p);
      o.rotation.set(s.turn + t * 5, s.turn * 2 + t * 3, t * 4);
      o.scale.setScalar(this.radius * (0.12 + 0.03 * (s.turn % 4)) * Math.min(1, s.life * 2));
      o.updateMatrix();
      this.bits.setMatrixAt(i, o.matrix);
    });
    this.bits.count = this.shreds.length;
    this.bits.instanceMatrix.needsUpdate = true;
  }
}

export function pathLine(points: { x: number; y: number; z: number }[], ground: (x: number, z: number) => number): THREE.Line {
  const pos: number[] = [];
  const col: number[] = [];
  const c = new THREE.Color();
  for (const p of points) {
    pos.push(p.x, p.y, p.z);
    const alt = p.y - ground(p.x, p.z);
    c.setHSL(0.58 - Math.min(1, alt / 300) * 0.5, 0.9, 0.55);
    col.push(c.r, c.g, c.b);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  const line = new THREE.Line(g, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.9, depthTest: true }));
  line.frustumCulled = false;
  return line;
}
