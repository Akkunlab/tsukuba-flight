// 煙と炎の粒。流体計算から焼いた連番の絵（scripts/data/field/puff.py）を、1 回の描画でまとめて出す。
// 絵には 6 方向それぞれの光の当たり方が入っていて、太陽の向きに合わせて混ぜるので、どこから見ても陰影が合う。
import * as THREE from 'three';
import type { TrailSetting } from '../content/types';

const WHITE = new THREE.Color(1, 1, 1);

/** 明暗の幅が広い描画（medium 以上）では、光る物をこの倍率で明るくする */
export const hdrGain = (renderer: THREE.WebGLRenderer) => (renderer.toneMapping === THREE.NoToneMapping ? 5 : 1);

const loader = new THREE.TextureLoader();
export function sheetPair(name: string): [THREE.Texture, THREE.Texture] {
  return ['a', 'b'].map((k) => {
    const t = loader.load(`/data/field/${name}-${k}.webp`);
    t.colorSpace = THREE.NoColorSpace;
    t.premultiplyAlpha = false;
    t.anisotropy = 2;
    return t;
  }) as [THREE.Texture, THREE.Texture];
}

/**
 * 6 方向の光を混ぜる式。
 * a = 右・左・上（平方根で入っている）、b = 下・奥・手前、L = 絵の座標での太陽の向き（x 右、y 上、z 手前）
 */
export const SIX_WAY_GLSL = `
float tfSixWay(vec3 a, vec3 b, vec3 L) {
  a *= a;
  b *= b;
  vec3 w = L * L;
  return (L.x > 0.0 ? a.x : a.y) * w.x + (L.y > 0.0 ? a.z : b.x) * w.y + (L.z > 0.0 ? b.z : b.y) * w.z;
}
float tfSkyWay(vec3 a, vec3 b) {
  a *= a;
  b *= b;
  return a.z * 0.5 + (a.x + a.y + b.y + b.z) * 0.1 + b.x * 0.1;
}
`;

/**
 * 煙が空を隠す割合だけ、奥行きを散らして書く。立体の雲と空のもやは奥行きを見て描かれるので、これが無いと、煙の手前に雲が重なる。
 * 書く奥行きは一律に 600 m 先。空と遠くの山だけに効き、近くの地面の陰影（AO）は乱さない。うすい煙では書かない（ざらつきだけが目立つため）。
 * 散らし方は毎フレーム変える（雲は何枚もの絵を平均して描かれるので、ざらつきがならされる）
 */
const VEIL_DEPTH = 'if (-mvPosition.z < 600.0) { vec4 veil = projectionMatrix * vec4(0.0, 0.0, -600.0, 1.0); gl_Position.z = veil.z / veil.w * gl_Position.w; }';
const VEIL_SEED = 'vSeed = float(gl_InstanceID % 61) * 5.6 + uFrame;';
const veilDiscard = (amount: string) => `if (${amount} <= fract(sin(dot(gl_FragCoord.xy + vSeed, vec2(12.9898, 78.233))) * 43758.5453)) discard;`;

/** 面を太陽に正対させて光の強さだけを受け取る。陰影は絵のほうで掛ける */
const FACE_SUN_GLSL = `vec3 toSun = vec3(0.0, 1.0, 0.0);
  #if NUM_DIR_LIGHTS > 0
    toSun = directionalLights[0].direction;
  #endif
  normal = toSun;`;

/** 散らし方の種。毎フレーム 1 回進める */
const frame = { value: 0 };
const nextFrame = () => (frame.value = (frame.value + 7.31) % 311);

/** 煙の材質。veil は、色を塗らずに奥行きだけを散らして書く版 */
function smokeMaterial(veil: boolean): THREE.MeshLambertMaterial {
  return new THREE.MeshLambertMaterial({
    transparent: true, depthWrite: veil, colorWrite: !veil, premultipliedAlpha: true,
    // 透明度の欄は、雲の影の濃さを決めるのに使われる。煙の奥の地面の影が煙に掛からないよう、「太陽が直接照らした分は無い」の値（0.95）へ寄せる
    blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor, blendSrcAlpha: THREE.ConstantAlphaFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor, blendAlpha: 0.95,
  });
}

/** 四角 1 枚を、粒の数だけ並べる形 */
function quads(attributes: Record<string, THREE.InstancedBufferAttribute>): THREE.InstancedBufferGeometry {
  const quad = new THREE.PlaneGeometry(1, 1);
  const g = new THREE.InstancedBufferGeometry();
  g.index = quad.index;
  for (const k of ['position', 'normal', 'uv']) g.setAttribute(k, quad.attributes[k]);
  for (const [k, a] of Object.entries(attributes)) g.setAttribute(k, a.setUsage(THREE.DynamicDrawUsage));
  g.instanceCount = 0;
  return g;
}
const perPuff = (n: number, size: number) => new THREE.InstancedBufferAttribute(new Float32Array(n * size), size);

export interface Puff {
  p: THREE.Vector3;
  v: THREE.Vector3;
  /** 大きさ [m] と、1 秒あたりの広がり */
  size: number;
  grow: number;
  life: number;
  max: number;
  roll: number;
  spin: number;
  /** 使うコマの範囲（0〜63） */
  from: number;
  to: number;
  sheet: 0 | 1;
  tint: THREE.Color;
  /** 濃さと、炎の強さ */
  opacity: number;
  heat: number;
  /** 上へ昇る速さ [m/s²] と、空気の抵抗 */
  lift: number;
  drag: number;
  /** 風に流される割合 */
  drift: number;
  /** 地面の高さ。これより下は消え、境目はぼかす */
  ground: number;
  flip: boolean;
}

const MAX = 420;

export class Puffs {
  readonly mesh: THREE.Mesh;
  private list: Puff[] = [];
  private eye = new THREE.Vector3();
  private buf = { iPos: perPuff(MAX, 4), iLook: perPuff(MAX, 4), iTint: perPuff(MAX, 4), iMore: perPuff(MAX, 2) };
  private geo = quads(this.buf);

  /** lite は、弱い端末のための段。画面いっぱいに重なる粒が重いので、数を減らし、奥行き（立体の雲や空のもやを煙の手前に重ねないための物）も書かない */
  constructor(private readonly lite = false) {
    const [fireA, fireB] = sheetPair('fire');
    const [dustA, dustB] = sheetPair('dust');
    const gain = { value: 1 };
    const material = (veil: boolean) => {
      const mat = smokeMaterial(veil);
      mat.customProgramCacheKey = () => `puffs-${veil}`;
      mat.onBeforeCompile = (sh) => {
        Object.assign(sh.uniforms, { tFireA: { value: fireA }, tFireB: { value: fireB }, tDustA: { value: dustA }, tDustB: { value: dustB }, uGain: gain, uFrame: frame });
        sh.vertexShader = sh.vertexShader
          .replace(
            '#include <common>',
            `#include <common>
attribute vec4 iPos, iLook, iTint;
attribute vec2 iMore;
uniform float uFrame, uGain;
varying vec2 vCorner;
varying vec4 vLook, vTint;
varying vec3 vMore;
varying float vDepth;
flat varying float vSeed;`,
          )
          .replace(
            '#include <project_vertex>',
            `float cr = cos(iLook.y), sr = sin(iLook.y);
  vec2 turned = vec2(cr * position.x - sr * position.y, sr * position.x + cr * position.y) * iPos.w;
  vec4 mvPosition = viewMatrix * vec4(iPos.xyz, 1.0);
  mvPosition.xy += turned;
  gl_Position = projectionMatrix * mvPosition;
  vCorner = position.xy + 0.5;
  vLook = iLook;
  vTint = iTint;
  vMore = vec3(iPos.y + turned.x * viewMatrix[1][0] + turned.y * viewMatrix[1][1] - iMore.x, iMore.y, iPos.w);
  vDepth = -mvPosition.z;
  ${VEIL_SEED}
  ${veil ? VEIL_DEPTH : ''}`,
          );
        sh.fragmentShader = sh.fragmentShader
          .replace(
            '#include <common>',
            `#include <common>
uniform sampler2D tFireA, tFireB, tDustA, tDustB;
uniform float uGain;
varying vec2 vCorner;
varying vec4 vLook, vTint;
varying vec3 vMore;
varying float vDepth;
flat varying float vSeed;
${SIX_WAY_GLSL}
vec2 tfCell(float f, vec2 p) { f = clamp(floor(f), 0.0, 63.0); return vec2((mod(f, 8.0) + p.x) / 8.0, 1.0 - (floor(f / 8.0) + 1.0 - p.y) / 8.0); }`,
          )
          .replace(
            '#include <map_fragment>',
            `vec2 cell = vec2(vMore.y > 0.5 ? 1.0 - vCorner.x : vCorner.x, vCorner.y);
  cell = clamp(cell, 0.004, 0.996);
  vec2 c0 = tfCell(vLook.x, cell), c1 = tfCell(vLook.x + 1.0, cell);
  float fr = fract(vLook.x);
  vec2 gx = dFdx(vCorner) / 8.0, gy = dFdy(vCorner) / 8.0;
  vec4 sa, sb;
  if (vLook.w < 0.5) {
    sa = mix(textureGrad(tFireA, c0, gx, gy), textureGrad(tFireA, c1, gx, gy), fr);
    sb = mix(textureGrad(tFireB, c0, gx, gy), textureGrad(tFireB, c1, gx, gy), fr);
  } else {
    sa = mix(textureGrad(tDustA, c0, gx, gy), textureGrad(tDustA, c1, gx, gy), fr);
    sb = mix(textureGrad(tDustB, c0, gx, gy), textureGrad(tDustB, c1, gx, gy), fr);
    sb.a = 0.0;
  }
  float heat = sb.a * vTint.a;
  // 地面との境目と、カメラの目の前はうすくする
  float soft = smoothstep(0.0, vMore.z * 0.16, vMore.x) * smoothstep(0.6, 4.0, vDepth);
  diffuseColor.rgb = vTint.rgb;
  diffuseColor.a = clamp(max(sa.a, heat * 0.7) * vLook.z * soft, 0.0, 1.0);
  ${veil ? veilDiscard('smoothstep(0.08, 0.5, diffuseColor.a)') : 'if (diffuseColor.a < 0.004) discard;'}`,
          )
          .replace('#include <normal_fragment_maps>', FACE_SUN_GLSL)
          .replace(
            '#include <lights_fragment_end>',
            `#include <lights_fragment_end>
  float cr = cos(vLook.y), sr = sin(vLook.y);
  vec3 Lp = vec3(cr * toSun.x + sr * toSun.y, cr * toSun.y - sr * toSun.x, toSun.z);
  if (vMore.y > 0.5) Lp.x = -Lp.x;
  // 爆発の閃光をまともに受けると、煙も土ぼこりも白い塊になる。日なたの 1.5 倍までにとどめる
  #if NUM_DIR_LIGHTS > 0
    if (uGain > 1.0) reflectedLight.directDiffuse = min(reflectedLight.directDiffuse, BRDF_Lambert(diffuseColor.rgb) * directionalLights[0].color * 1.5);
  #endif
  reflectedLight.directDiffuse *= tfSixWay(sa.rgb, sb.rgb, Lp);
  reflectedLight.indirectDiffuse *= tfSkyWay(sa.rgb, sb.rgb);
  // 炎の色。熱い所は白っぽい黄、冷えると橙から暗い赤
  vec3 flame = vec3(pow(heat, 1.2) * 1.7, pow(heat, 1.75) * 0.9, pow(heat, 3.4) * 0.45);
  // 燃えはじめは全体が熱くて平らに見えるので、芯と折り目の明るさの差を広げる
  float fresh = 1.0 - smoothstep(8.0, 30.0, vLook.x);
  flame *= mix(1.0, (0.25 + 1.5 * pow(heat, 6.0)) * (0.35 + 1.1 * sb.b * sb.b), fresh);
  totalEmissiveRadiance += flame * uGain / max(diffuseColor.a, 0.25) * vLook.z;`,
          );
      };
      return mat;
    };
    this.mesh = new THREE.Mesh(this.geo, material(false));
    this.mesh.renderOrder = 5;
    const veil = new THREE.Mesh(this.geo, material(true));
    veil.renderOrder = 5.5;
    if (!lite) this.mesh.add(veil);
    this.mesh.frustumCulled = veil.frustumCulled = false;
    this.mesh.onBeforeRender = (renderer, _scene, camera) => {
      this.eye.setFromMatrixPosition(camera.matrixWorld);
      gain.value = hdrGain(renderer);
    };
  }

  add(p: Omit<Puff, 'max' | 'roll' | 'flip'> & Partial<Puff>) {
    if (this.list.length >= MAX || (this.lite && Math.random() > 0.35)) return;
    this.list.push({ max: p.life, roll: (Math.random() - 0.5) * 0.9, flip: Math.random() < 0.5, ...p });
  }

  clear() {
    this.list = [];
    this.geo.instanceCount = 0;
  }

  update(dt: number, wind: { x: number; z: number }) {
    if (!this.list.length) {
      this.geo.instanceCount = 0;
      return;
    }
    for (const p of this.list) {
      p.life -= dt;
      p.v.multiplyScalar(Math.max(0, 1 - p.drag * dt));
      p.v.y += p.lift * dt;
      p.p.addScaledVector(p.v, dt);
      p.p.x += wind.x * p.drift * dt;
      p.p.z += wind.z * p.drift * dt;
      p.size += p.grow * dt;
      p.grow *= Math.max(0, 1 - 0.35 * dt);
      p.roll += p.spin * dt;
    }
    this.list = this.list.filter((p) => p.life > 0);
    // 半透明なので、遠い順に描く
    const { iPos, iLook, iTint, iMore } = this.buf;
    this.list.sort((a, b) => b.p.distanceToSquared(this.eye) - a.p.distanceToSquared(this.eye));
    this.list.forEach((p, i) => {
      const t = 1 - p.life / p.max;
      iPos.setXYZW(i, p.p.x, p.p.y, p.p.z, p.size);
      const fade = Math.min(1, (1 - t) * 2.2) * Math.min(1, t * 30 + 0.3);
      iLook.setXYZW(i, p.from + (p.to - p.from) * t ** 0.75, p.roll, p.opacity * fade, p.sheet);
      iTint.setXYZW(i, p.tint.r, p.tint.g, p.tint.b, p.heat);
      iMore.setXY(i, p.ground, p.flip ? 1 : 0);
    });
    for (const a of [iPos, iLook, iTint, iMore]) a.needsUpdate = true;
    this.geo.instanceCount = this.list.length;
  }
}

/** 軌跡の煙の 1 粒 */
interface Wisp {
  p: THREE.Vector3;
  v: THREE.Vector3;
  /** 飛ぶ向きと、煙の芯からのずれ（長さ 0〜1） */
  dir: THREE.Vector3;
  side: THREE.Vector3;
  color: THREE.Color;
  /** 太さの基準 [m] と、となりの粒との間隔 [m] */
  width: number;
  gap: number;
  /** 飛んだ距離（太さの何個ぶんか。模様に使う）と、出てからの時間 [秒] */
  at: number;
  age: number;
  /** 間引く順番。大きいほど最後まで残る */
  rank: number;
  roll: number;
  /** 絵の番号（0〜3。鏡映しは 4 を足す）と、ほどけ具合のずれ */
  look: number;
  loose: number;
  /** カメラからの距離（並べ替え用） */
  far: number;
}

const WISPS = 600;
/** 煙が消えるまで [秒] */
const LIFE = 10;
/** 太さ 1 つぶんに重ねる粒の数 */
const LAYERS = 4.5;

/**
 * 航空ショーのような煙の軌跡。流体の計算から焼いた煙の塊（smoke）を、飛んだ道に沿って並べる。
 * 機体の近くは細く濃く、うしろへ行くほど広がり、ほどけて、風に流れて消える。広がるにつれて粒を間引くので、重ね塗りは増えない
 */
export class SmokeTrail {
  readonly mesh: THREE.Mesh;
  private list: Wisp[] = [];
  private buf = { iPos: perPuff(WISPS, 4), iLook: perPuff(WISPS, 4), iTint: perPuff(WISPS, 4), iAlong: perPuff(WISPS, 4), iSide: perPuff(WISPS, 3) };
  private geo = quads(this.buf);
  private eye = new THREE.Vector3();
  private last: THREE.Vector3 | null = null;
  private speed = 0;
  private at = 0;
  private due = 0;
  private born = 0;
  private time = 0;
  private c = new THREE.Color();

  constructor() {
    const [a, b] = sheetPair('smoke');
    const gain = { value: 1 };
    const material = (veil: boolean) => {
      const mat = smokeMaterial(veil);
      mat.customProgramCacheKey = () => `smoke-trail-${veil}`;
      mat.onBeforeCompile = (sh) => {
        Object.assign(sh.uniforms, { tSmokeA: { value: a }, tSmokeB: { value: b }, uGain: gain, uFrame: frame });
        const varyings = 'varying vec2 vCorner;\nvarying float vDepth;\nflat varying vec4 vLook, vTint;\nflat varying vec3 vSide;\nflat varying float vSize, vSeed;';
        sh.vertexShader = sh.vertexShader.replace('#include <common>', `#include <common>\nattribute vec4 iPos, iLook, iTint, iAlong;\nattribute vec3 iSide;\nuniform float uFrame;\n${varyings}`).replace(
          '#include <project_vertex>',
          `float cr = cos(iLook.y), sr = sin(iLook.y);
  vec2 turned = vec2(cr * position.x - sr * position.y, sr * position.x + cr * position.y);
  // 出たばかりの煙は、飛ぶ向きに引き伸ばされている
  vec2 along = (viewMatrix * vec4(iAlong.xyz, 0.0)).xy;
  turned += along * dot(turned, along) / max(length(along), 0.001) * (iAlong.w - 1.0);
  vec4 mvPosition = viewMatrix * vec4(iPos.xyz, 1.0);
  mvPosition.xy += turned * iPos.w;
  gl_Position = projectionMatrix * mvPosition;
  vCorner = position.xy + 0.5;
  vLook = iLook;
  vTint = iTint;
  vSide = (viewMatrix * vec4(iSide, 0.0)).xyz;
  vDepth = -mvPosition.z;
  vSize = iPos.w;
  ${VEIL_SEED}
  ${veil ? VEIL_DEPTH : ''}`,
        );
        sh.fragmentShader = sh.fragmentShader.replace('#include <common>', `#include <common>\nuniform sampler2D tSmokeA, tSmokeB;\nuniform float uGain;\n${varyings}\n${SIX_WAY_GLSL}`).replace(
          '#include <map_fragment>',
          `float flip = step(3.5, vLook.w);
  vec2 cell = clamp(vec2(mix(vCorner.x, 1.0 - vCorner.x, flip), vCorner.y), 0.004, 0.996);
  // 絵は、横に形の違う 4 個、縦にほどけ具合の 4 段。となりの段と混ぜて、なめらかにほどけさせる
  float row = clamp(floor(vLook.x), 0.0, 2.0);
  float fr = clamp(vLook.x - row, 0.0, 1.0);
  vec2 c0 = vec2(vLook.w - flip * 4.0 + cell.x, 3.0 - row + cell.y) * 0.25;
  vec2 c1 = c0 - vec2(0.0, 0.25);
  vec2 gx = dFdx(vCorner) * 0.25, gy = dFdy(vCorner) * 0.25;
  vec4 sa = mix(textureGrad(tSmokeA, c0, gx, gy), textureGrad(tSmokeA, c1, gx, gy), fr);
  diffuseColor.rgb = vTint.rgb;
  // 機体を後ろから追うカメラには自分の煙が大きく写るので、近い所ほどうすくして、前の景色をふさがない
  diffuseColor.a = sa.a * vLook.z * smoothstep(1.0, 8.0, vDepth) * mix(0.34, 1.0, smoothstep(14.0, 75.0, vDepth));
  ${veil ? veilDiscard('smoothstep(0.12, 0.6, diffuseColor.a)') : 'if (diffuseColor.a < 0.003) discard;\n  vec4 sb = mix(textureGrad(tSmokeB, c0, gx, gy), textureGrad(tSmokeB, c1, gx, gy), fr);'}`,
        );
        if (veil) return;
        sh.fragmentShader = sh.fragmentShader.replace('#include <normal_fragment_maps>', FACE_SUN_GLSL).replace(
          '#include <lights_fragment_end>',
          `#include <lights_fragment_end>
  float cr = cos(vLook.y), sr = sin(vLook.y);
  vec3 Lp = vec3(cr * toSun.x + sr * toSun.y, cr * toSun.y - sr * toSun.x, toSun.z);
  Lp.x *= 1.0 - 2.0 * flip;
  // 粒ごとの陰影に、煙の帯ぜんたいの陰影（太陽の側が明るく、反対側が暗い）を重ねる
  float lit = tfSixWay(sa.rgb, sb.rgb, Lp);
  reflectedLight.directDiffuse *= lit * (0.5 + 0.8 * lit) * (0.7 + 0.45 * dot(vSide, toSun));
  reflectedLight.indirectDiffuse *= 0.2 + 0.8 * tfSkyWay(sa.rgb, sb.rgb);
  if (vTint.a > 0.0) {
    // きらめき。煙の中の 1 点が、十字のすじを引いて一瞬だけ光る
    vec2 g = (vCorner - 0.5 - 0.2 * vec2(cos(vLook.y * 7.0), sin(vLook.y * 11.0))) / max(0.1 / vSize, 4.4 * length(gx));
    vec2 ray = exp(-abs(g) * 0.55 - g.yx * g.yx * 3.0);
    totalEmissiveRadiance += (0.4 + 0.6 * vTint.rgb) * (exp(-dot(g, g)) * 1.4 + (ray.x + ray.y) * 0.4) * vTint.a * uGain / diffuseColor.a;
  }`,
        );
      };
      return mat;
    };
    this.mesh = new THREE.Mesh(this.geo, material(false));
    this.mesh.renderOrder = 4;
    const veil = new THREE.Mesh(this.geo, material(true));
    veil.renderOrder = 4.5;
    this.mesh.add(veil);
    this.mesh.frustumCulled = veil.frustumCulled = false;
    this.mesh.onBeforeRender = (renderer, _scene, camera) => {
      this.eye.setFromMatrixPosition(camera.matrixWorld);
      gain.value = hdrGain(renderer);
      nextFrame();
    };
  }

  clear() {
    this.list = [];
    this.last = null;
    this.geo.instanceCount = 0;
  }

  /** 毎フレーム呼ぶ。width は太さの基準 [m]、color は今の色。custom があれば、軌跡ぜんたいをその色にする */
  update(dt: number, pos: THREE.Vector3, width: number, color: THREE.Color, emit: boolean, style: TrailSetting['style'], custom: THREE.Color | null, wind: { x: number; z: number }) {
    this.time += dt;
    for (const w of this.list) {
      w.age += dt;
      w.p.addScaledVector(w.v, dt);
      w.p.x += wind.x * dt;
      w.p.z += wind.z * dt;
    }
    if (emit) this.emit(dt, pos, width, color);
    this.last = emit ? (this.last ?? new THREE.Vector3()).copy(pos) : null;
    this.draw(style, custom);
  }

  private emit(dt: number, pos: THREE.Vector3, base: number, color: THREE.Color) {
    if (!this.last || dt <= 0) return;
    const step = pos.distanceTo(this.last);
    if (step > 60 || step < 1e-4) return;
    this.speed += (step / dt - this.speed) * (this.list.length ? Math.min(1, dt * 4) : 1);
    // 速い機体ほど太く吐き、間隔を広げて、粒の数を上限に収める
    const width = base * (0.9 + this.speed / 130);
    const gap = Math.max(width * 0.36, (this.speed * 1.7 * width) / WISPS);
    const dir = new THREE.Vector3().subVectors(pos, this.last).divideScalar(step);
    this.due += step;
    this.at += step / width;
    while (this.due > gap) {
      this.due -= gap;
      const at = this.at - this.due / width;
      const side = new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5);
      side.addScaledVector(dir, -side.dot(dir)).normalize().multiplyScalar(Math.sqrt(Math.random()));
      const sway = (k: number, shift: number) => Math.sin(at / k + shift) * 0.45 + (Math.random() - 0.5) * 0.4;
      let rank = 0;
      while (rank < 6 && !((this.born >> rank) & 1)) rank++;
      this.born++;
      this.list.push({
        p: pos.clone().addScaledVector(dir, -this.due),
        v: new THREE.Vector3(sway(13, 1.3), sway(9, 0) * 0.6 + 0.12, sway(17, 4)),
        dir, side, color: color.clone().multiplyScalar(0.94 + Math.random() * 0.12), width: width * (0.9 + Math.random() * 0.2), gap, at, age: this.due / Math.max(this.speed, 1), rank,
        roll: Math.random() * Math.PI * 2, look: Math.floor(Math.random() * 8), loose: (Math.random() - 0.5) * 0.7, far: 0,
      });
    }
    // 上限を超えたら、うすれた古い粒から捨てる
    if (this.list.length > WISPS) this.list = this.list.sort((a, b) => a.age - b.age).slice(0, WISPS);
  }

  private draw(style: TrailSetting['style'], custom: THREE.Color | null) {
    const { iPos, iLook, iTint, iAlong, iSide } = this.buf;
    // 半透明なので、遠い順に描く
    for (const w of this.list) w.far = w.p.distanceToSquared(this.eye);
    this.list.sort((a, b) => b.far - a.far);
    let n = 0;
    this.list = this.list.filter((w) => {
      let size = w.width * (0.4 + 2 * Math.sqrt(w.age));
      // 広がって重なりが増えたら、順番に間引く。消える粒はうすれていき、残る粒がそのぶん濃くなる
      const thin = Math.log2(Math.max(1, size / (w.gap * LAYERS)));
      const keep = Math.min(1, w.rank + 1 - thin);
      if (w.age > LIFE || keep <= 0) return false;
      let amount = (0.32 + 0.5 * Math.exp(-((w.age / 1.1) ** 1.5))) * (1 - w.age / LIFE) ** 1.2 * Math.min(1, w.age * 20);
      let glint = 0;
      const c = this.c.copy(custom ?? w.color);
      if (style === 'rainbow') c.setHSL((w.at / 26) % 1, 0.95, 0.5);
      else if (style === 'dots') {
        // ぽっぽっと、丸い煙に分ける
        const t = (w.at / 9) % 1;
        if (t > 0.42) return true;
        size *= 0.6 + 0.5 * Math.sin((t / 0.42) * Math.PI);
      } else if (style === 'pulse') {
        // 音のひびきのように、太さが拍をうってふくらむ。ふくらみは軌跡にそって後ろへ流れる
        const beat = Math.max(0, Math.sin((w.at / 13) * Math.PI * 2 - this.time * 9)) ** 2;
        size *= 0.5 + 0.95 * beat;
        amount *= 0.35 + 0.65 * beat;
      } else if (style === 'sparkle') {
        amount *= 0.55;
        c.lerp(WHITE, 0.3);
        glint = Math.max(0, Math.sin(w.at * 9.7 + this.time * (5 + w.roll))) ** 12 * 3;
      }
      const spacing = (w.gap * 2 ** Math.floor(thin) * 2) / (2 - (thin % 1));
      const alpha = (1 - (1 - amount) ** Math.min(1, (spacing / size) * 1.5)) * keep;
      iPos.setXYZW(n, w.p.x + w.side.x * size * 0.24, w.p.y + w.side.y * size * 0.24, w.p.z + w.side.z * size * 0.24, size * 1.25);
      iLook.setXYZW(n, 3 * Math.sqrt(w.age / LIFE) + w.loose, w.roll, alpha, w.look);
      iTint.setXYZW(n, c.r, c.g, c.b, glint);
      iAlong.setXYZW(n, w.dir.x, w.dir.y, w.dir.z, Math.max(1, (w.gap * 2.4) / size, 1 + 1.4 * Math.exp(-w.age * 5)));
      iSide.setXYZ(n, w.side.x, w.side.y, w.side.z);
      n++;
      return true;
    });
    for (const a of Object.values(this.buf)) a.needsUpdate = true;
    this.geo.instanceCount = n;
  }
}

/** 火花と火の粉。飛ぶ向きに伸びた短い線を、1 回の描画でまとめて出す */
export class Sparks {
  readonly mesh: THREE.LineSegments;
  private list: { p: THREE.Vector3; v: THREE.Vector3; life: number; max: number; gravity: number; ground: number }[] = [];
  private pos: THREE.BufferAttribute;
  private col: THREE.BufferAttribute;
  private gain = 1;

  constructor(private max = 260) {
    this.pos = new THREE.BufferAttribute(new Float32Array(max * 6), 3).setUsage(THREE.DynamicDrawUsage);
    this.col = new THREE.BufferAttribute(new Float32Array(max * 6), 3).setUsage(THREE.DynamicDrawUsage);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', this.pos);
    g.setAttribute('color', this.col);
    g.setDrawRange(0, 0);
    this.mesh = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 6;
    this.mesh.onBeforeRender = (renderer) => (this.gain = hdrGain(renderer));
  }

  add(p: THREE.Vector3, v: THREE.Vector3, life: number, gravity: number, ground: number) {
    if (this.list.length < this.max) this.list.push({ p, v, life, max: life, gravity, ground });
  }

  clear() {
    this.list = [];
    this.mesh.geometry.setDrawRange(0, 0);
  }

  update(dt: number, wind: { x: number; z: number }) {
    for (const s of this.list) {
      s.life -= dt;
      s.v.y -= s.gravity * dt;
      s.p.addScaledVector(s.v, dt);
      s.p.x += wind.x * dt * 0.5;
      s.p.z += wind.z * dt * 0.5;
      if (s.p.y < s.ground + 0.05) {
        s.p.y = s.ground + 0.05;
        s.v.set(s.v.x * 0.5, Math.abs(s.v.y) * 0.35, s.v.z * 0.5);
      }
    }
    this.list = this.list.filter((s) => s.life > 0);
    this.list.forEach((s, i) => {
      const k = Math.min(1, (s.life / s.max) * 1.6) * this.gain;
      this.pos.setXYZ(i * 2, s.p.x, s.p.y, s.p.z);
      this.pos.setXYZ(i * 2 + 1, s.p.x - s.v.x * 0.03, s.p.y - s.v.y * 0.03, s.p.z - s.v.z * 0.03);
      this.col.setXYZ(i * 2, 1.6 * k, 0.75 * k, 0.22 * k);
      this.col.setXYZ(i * 2 + 1, 0.5 * k, 0.1 * k, 0.01 * k);
    });
    this.pos.needsUpdate = this.col.needsUpdate = true;
    this.mesh.geometry.setDrawRange(0, this.list.length * 2);
  }
}
