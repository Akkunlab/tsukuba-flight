// 飛行場の地面。滑走路・誘導路・駐機場・ヘリポート・刈った草を 1 枚の面にまとめ、境目も標識もシェーダーの計算で描く。
// 面を重ねないので、遠くから見てもちらつかない。標識は 1 画素に入る割合を計算して塗るので、遠くでもぎざぎざしない。
import * as THREE from 'three';
import { HANGAR, PAD, RUNWAY } from '../sim/world';
import { loadKTX2, loadSized } from './ktx2';
import { pixelSize, tuftGeometry, tuftMaterial } from './kit';
import type { BuildContext, WorldPart } from './part';
import { loadTexture, noiseTexture, rng, speckle } from './textures';

/** 面の範囲。滑走路の中心からの距離 [m]（u = 東、v = 南） */
const AREA = { u0: -90, u1: 122, v0: -548, v1: 548 };
/** 地面より上げる高さ [m]。車輪の接地の高さは変えない */
const LIFT = 0.12;
const PAD_U = PAD.x - RUNWAY.x;
const PAD_V = PAD.z - RUNWAY.z;
/** 駐機場（中心と、中心から端まで）。格納庫の床とつながっている */
export const APRON = { x: RUNWAY.x + 72, z: RUNWAY.z + 446, halfX: 31, halfZ: 63 };

/** 舗装の端までの距離（中が負）。草や柵を舗装の上に置かないために、シェーダーと同じ形を計算する */
export function pavedDistance(x: number, z: number): number {
  const box = (px: number, pz: number, bx: number, bz: number) => {
    const qx = Math.abs(px) - bx;
    const qz = Math.abs(pz) - bz;
    return Math.hypot(Math.max(qx, 0), Math.max(qz, 0)) + Math.min(Math.max(qx, qz), 0);
  };
  const smin = (a: number, b: number, k: number) => Math.min(a, b) - (Math.max(k - Math.abs(a - b), 0) / k) ** 2 * k * 0.25;
  const u = x - RUNWAY.x;
  const v = z - RUNWAY.z;
  const apron = Math.min(box(x - APRON.x, z - APRON.z, APRON.halfX, APRON.halfZ), box(x - HANGAR.x, z - HANGAR.z - 1, HANGAR.w / 2 + 0.6, HANGAR.d / 2 + 1.6));
  return smin(box(u, v, 22.5, 506), smin(box(u - 32, v - PAD_V, 14, 7.5), apron, 14), 14);
}

/** 面の形と標識。u は東、v は南。長さはすべて m */
export const SURFACE_GLSL = `
float tfBox(vec2 p, vec2 b) { vec2 q = abs(p) - b; return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0); }
float tfSmin(float a, float b, float k) { float h = max(k - abs(a - b), 0.0) / k; return min(a, b) - h * h * k * 0.25; }
float tfApron(vec2 p) {
  float yard = tfBox(p - vec2(${(APRON.x - RUNWAY.x).toFixed(1)}, ${(APRON.z - RUNWAY.z).toFixed(1)}), vec2(${APRON.halfX.toFixed(1)}, ${APRON.halfZ.toFixed(1)}));
  return min(yard, tfBox(p - vec2(${(HANGAR.x - RUNWAY.x).toFixed(1)}, ${(HANGAR.z + 1 - RUNWAY.z).toFixed(1)}), vec2(${(HANGAR.w / 2 + 0.6).toFixed(1)}, ${(HANGAR.d / 2 + 1.6).toFixed(1)})));
}
float tfPaved(vec2 p) {
  return tfSmin(tfBox(p, vec2(22.5, 506.0)), tfSmin(tfBox(p - vec2(32.0, ${PAD_V.toFixed(1)}), vec2(14.0, 7.5)), tfApron(p), 14.0), 14.0);
}
`;

/** 塗り分けの道具と芝の色。地面と草の束で同じ色を使う */
const TURF_GLSL = `
uniform sampler2D tGrass, tMacro;
/** 中心 c・半幅 h の帯が、幅 w の画素に入る割合 */
float tfBand(float x, float c, float h, float w) { return max(0.0, min(x + w * 0.5, c + h) - max(x - w * 0.5, c - h)) / w; }
/** 周期 period ごとに on だけ塗る縞が、幅 w の画素に入る割合 */
float tfComb(float x, float period, float on, float w) {
  vec2 e = vec2(x - w * 0.5, x + w * 0.5);
  vec2 k = floor(e / period);
  vec2 i = k * on + min(e - k * period, vec2(on));
  return (i.y - i.x) / w;
}
/** 芝の色と、土の見える割合（a）。d は舗装の端までの距離、g1・g2 は草の絵、m1・m2 は大きなむら、w は 1 画素の幅 */
vec4 tfTurf(vec2 p, float d, vec4 g1, vec4 g2, vec4 m1, vec4 m2, float w) {
  float green = clamp(0.58 + (g1.g - 0.5) * 0.9 + (m2.g - 0.5) * 1.3 + (m1.b - 0.5) * 0.9, 0.0, 1.0);
  // 行きと帰りで草の倒れる向きが違うので、刈った幅ごとに明るさが変わる
  float mow = tfComb(p.x + 200.0, 7.2, 3.6, w + 0.4) - 0.5;
  vec3 c = mix(vec3(0.190, 0.160, 0.084), vec3(0.060, 0.092, 0.025), green);
  c *= (0.35 + 1.3 * g1.r) * (0.62 + 0.76 * g2.r) * (0.86 + 0.28 * m2.a) * (1.0 + mow * 0.34);
  // 刈った幅の境目に、枯れた刈り草の筋が残る
  float row = tfBand(mod(p.x + 200.0 + (m1.g - 0.5) * 0.2, 3.6), 1.8, 0.55, w + 0.25);
  c = mix(c, vec3(0.225, 0.185, 0.105) * (0.5 + g1.r), row * smoothstep(0.42, 0.62, m2.b * 0.6 + m1.r * 0.4) * 0.2);
  // はげて土の見える所と、舗装のきわの砂ぼこり
  float soil = smoothstep(0.56, 0.74, m1.a * 0.55 + (1.0 - m2.g) * 0.5 + (0.5 - g1.g) * 0.4);
  float verge = exp(-max(d, 0.0) * 1.3) * (0.3 + 0.9 * m1.g);
  // 点検の車のわだち。滑走路のきわから 8 m を、2 本の筋が並んで走る
  float lane = abs(abs(p.x) - 30.8 - (m2.r - 0.5) * 0.5);
  float rut = tfBand(lane, 0.8, 0.2, w + 0.3) * (0.5 + 1.1 * m1.r);
  return vec4(c, clamp(soil * 0.62 + verge * 0.75 + rut * 0.4, 0.0, 0.9));
}
`;

const FRAGMENT_PARS = `
varying vec2 vField;
uniform sampler2D tAsphalt, tRunway, tDigits;
${SURFACE_GLSL}
${TURF_GLSL}
float tfHash(vec2 p) { return fract(sin(dot(p, vec2(41.3, 289.1))) * 43758.5); }
`;

const MAP_FRAGMENT = `
  vec2 fp = vField;
  vec2 fw = vec2(length(vec2(dFdx(fp.x), dFdy(fp.x))), length(vec2(dFdx(fp.y), dFdy(fp.y)))) + 0.015;
  float fwm = max(fw.x, fw.y);
  float fs = 500.0 - abs(fp.y);
  float fu = abs(fp.x);
  vec4 m1 = texture2D(tMacro, fp / 31.0);
  vec4 m2 = texture2D(tMacro, fp.yx / 163.0 + 0.37);
  float dPave = tfPaved(fp);
  float dApron = tfApron(fp);

  // 草
  vec4 g1 = texture2D(tGrass, fp / 2.5);
  vec4 g2 = texture2D(tGrass, mat2(0.8, -0.6, 0.6, 0.8) * fp / 9.1);
  vec4 turf = tfTurf(fp, dPave, g1, g2, m1, m2, fw.x);
  vec3 grass = mix(turf.rgb, vec3(0.205, 0.168, 0.118) * (0.45 + 1.1 * g1.r), turf.a);
  vec3 gn = vec3((g1.b - 0.5) * 1.1, 1.0, (0.5 - g1.a) * 1.1);

  // 舗装
  // 向きと大きさの違う 2 枚を場所ごとに切り替えて、4 m おきの繰り返しを見えなくする
  vec4 a1 = mix(texture2D(tAsphalt, fp / 4.0), texture2D(tAsphalt, mat2(0.5, 0.866, -0.866, 0.5) * fp / 5.3 + 0.37), smoothstep(0.38, 0.62, m1.b));
  vec4 a2 = texture2D(tAsphalt, mat2(0.8, 0.6, -0.6, 0.8) * fp / 13.7);
  float onRunway = tfBand(fp.x, 0.0, 22.5, fw.x) * tfBand(fp.y, 0.0, 506.0, fw.y);
  vec4 rw = texture2D(tRunway, vec2(fp.x / 45.0 + 0.5, fp.y / 1000.0 + 0.5));
  float rubber = clamp(rw.r * 1.5, 0.0, 1.0) * onRunway;
  float tone = mix(0.42 + 0.12 * m2.g, rw.g, onRunway);
  float crack = rw.b * onRunway;
  float grain = a1.r * 2.0;
  vec3 asphalt = vec3(0.108, 0.105, 0.101) * grain * (0.72 + 0.56 * a2.r) * (0.25 + 1.5 * tone) * (0.8 + 0.4 * m1.r);
  asphalt = mix(asphalt, vec3(0.04), clamp(crack * 0.7, 0.0, 0.9));
  // 駐機場のコンクリート。5 m の板ごとに色が違い、目地に土がたまる
  float isApron = clamp(0.5 - dApron / fwm, 0.0, 1.0);
  vec2 cell = floor(fp / 5.0);
  vec2 jw = fw + 0.03;
  float joint = max(tfComb(fp.x + 0.03, 5.0, 0.06, jw.x), tfComb(fp.y + 0.03, 5.0, 0.06, jw.y));
  vec3 concrete = vec3(0.335, 0.322, 0.298) * (0.88 + 0.2 * tfHash(cell)) * (0.55 + 0.9 * a1.r) * (0.66 + 0.68 * m1.r) * (0.84 + 0.3 * m2.a);
  concrete *= 1.0 - 0.72 * joint;
  float oil = smoothstep(0.80, 1.05, m1.a * 0.7 + (1.0 - a2.r) * 0.45);
  concrete *= 1.0 - 0.3 * oil;
  vec3 pave = mix(asphalt, concrete, isApron);

  // 白い標識
  float white = tfBand(fu, 11.7, 9.9, fw.x) * tfComb(fu - 1.8, 3.6, 1.8, fw.x) * tfBand(fs, 21.0, 15.0, fw.y);
  white += tfBand(fp.x, 0.0, 0.45, fw.x) * tfBand(fp.y, 0.0, 428.0, fw.y) * tfComb(fp.y + 428.0, 51.625, 30.0, fw.y);
  white += tfBand(fu, 10.5, 1.5, fw.x) * tfBand(fs, 161.25, 11.25, fw.y);
  white += tfBand(fu, 12.0, 3.0, fw.x) * tfBand(fs, 272.5, 22.5, fw.y);
  white += tfBand(fu, 21.75, 0.45, fw.x) * tfBand(fs, 250.0, 250.0, fw.y);
  float south = step(0.0, fp.y);
  vec2 dg = clamp(vec2((fp.x * (south * 2.0 - 1.0) + 6.0) / 12.0, (fs - 48.0) / 12.0), 0.0, 1.0);
  white += texture2D(tDigits, vec2(dg.x * 0.5 + 0.5 - 0.5 * south, dg.y)).r * tfBand(fu, 0.0, 6.0, fw.x) * tfBand(fs, 54.0, 6.0, fw.y);
  // ヘリポート
  vec2 hp = fp - vec2(${PAD_U.toFixed(1)}, ${PAD_V.toFixed(1)});
  float hr = length(hp);
  float onPad = clamp(0.5 - (hr - 13.6) / fwm, 0.0, 1.0);
  pave = mix(pave, vec3(0.088, 0.09, 0.092) * grain * (0.7 + 0.6 * m1.r), onPad * 0.93);
  float ha = abs(hp.x);
  white += tfBand(ha, 3.4, 0.85, fw.x) * tfBand(hp.y, 0.0, 5.6, fw.y) + tfBand(hp.x, 0.0, 2.56, fw.x) * tfBand(hp.y, 0.0, 0.85, fw.y);
  white += tfBand(hr, 13.2, 0.3, fwm);
  // 黄色い標識（誘導路の中心線・停止位置・駐機の目印・ヘリポートの円）
  float ty = fp.y - ${PAD_V.toFixed(1)};
  vec2 arc = vec2(fp.x - 22.5, abs(ty) - 22.0);
  float yellow = tfBand(length(arc), 22.0, 0.09, fwm) * step(arc.x, 0.0) * step(arc.y, 0.0);
  yellow += tfBand(ty, 0.0, 0.09, fw.y) * tfBand(fp.x, 47.0, 24.5, fw.x);
  float hold = tfBand(fp.x, 35.0, 0.1, fw.x) + tfBand(fp.x, 35.5, 0.1, fw.x) + (tfBand(fp.x, 36.0, 0.1, fw.x) + tfBand(fp.x, 36.5, 0.1, fw.x)) * tfComb(fp.y, 1.8, 0.9, fw.y);
  yellow += hold * tfBand(ty, 0.0, 9.5, fw.y);
  yellow += tfBand(hr, 10.6, 0.35, fwm);
  float pu = abs(fp.x - 72.0) - 9.0;
  float pv = abs(fp.y - 446.0) - 36.0;
  yellow += (tfBand(pu, 0.0, 0.08, fw.x) * tfBand(pv, 0.0, 6.0, fw.y) + tfBand(pu, 0.0, 1.6, fw.x) * tfBand(pv, 5.0, 0.08, fw.y));
  // 塗装は、骨材の出っぱりと、よく踏まれる所からはげる
  float wear = smoothstep(0.42, 0.86, m1.a * 0.42 + (1.0 - a1.r) * 0.62 + m2.a * 0.22 + rubber * 0.35);
  float worn = 1.0 - 0.62 * wear;
  white = clamp(white, 0.0, 1.0) * worn * (1.0 - 0.45 * crack);
  yellow = clamp(yellow, 0.0, 1.0) * worn;
  pave = mix(pave, vec3(0.60, 0.59, 0.56) * (0.72 + 0.56 * a1.r), white);
  pave = mix(pave, vec3(0.56, 0.36, 0.035) * (0.72 + 0.56 * a1.r), yellow);
  pave *= 1.0 - 0.74 * rubber;
  // 端は砂ぼこりで明るく、草がところどころ食い込む
  float dust = smoothstep(2.6, 0.0, -dPave) * (0.25 + 0.75 * m1.g);
  pave = mix(pave, vec3(0.195, 0.172, 0.138) * (0.6 + 0.8 * a1.r), dust * 0.55);
  float edge = dPave + (m1.a - 0.5) * 0.75 + (g1.r - 0.5) * 0.9;
  float paved = clamp(0.5 - edge / (fwm + 0.12), 0.0, 1.0);

  float fieldRough = mix(0.97, clamp(0.86 + (a1.a - 0.5) * 0.3 - 0.3 * rubber - 0.25 * crack - 0.2 * (white + yellow), 0.35, 1.0), paved);
  vec3 fieldNormal = normalize(mix(gn, vec3((a1.g - 0.5) * 1.5, 1.0, (0.5 - a1.b) * 1.5), paved));
  diffuseColor.rgb = mix(grass, pave, paved);
  // 外側は、縁をぼかして地面の写真になじませる
  float dArea = tfSmin(tfBox(fp, vec2(66.0, 530.0)), tfBox(fp - vec2(68.0, 446.0), vec2(44.0, 76.0)), 20.0);
  diffuseColor.a = max(paved, 1.0 - smoothstep(-13.0, 3.0, dArea + (m2.g - 0.5) * 22.0 + (m1.b - 0.5) * 9.0 + (g1.r - 0.5) * 6.0));
`;

/** 地形に沿わせた格子。範囲の外側は地面と同じ傾きになる */
function drapedGrid(ctx: BuildContext, step: number): THREE.BufferGeometry {
  const nu = Math.round((AREA.u1 - AREA.u0) / step);
  const nv = Math.round((AREA.v1 - AREA.v0) / step);
  const g = new THREE.PlaneGeometry(AREA.u1 - AREA.u0, AREA.v1 - AREA.v0, nu, nv).rotateX(-Math.PI / 2);
  g.translate(RUNWAY.x + (AREA.u0 + AREA.u1) / 2, 0, RUNWAY.z + (AREA.v0 + AREA.v1) / 2);
  const p = g.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) p.setY(i, ctx.world.terrainHeight(p.getX(i), p.getZ(i)) + LIFT);
  return g;
}

export async function buildAirfieldSurface(ctx: BuildContext): Promise<WorldPart> {
  // 絵が読めなくても滑走路は要るので、色だけで描いた軽い版に替える
  const textures = ctx.q.look === 'basic' ? null : await loadTextures(ctx).catch((e) => (console.warn('滑走路の絵を読み込めませんでした', e), null));
  const mat = textures ? detailedMaterial(textures) : await simpleMaterial(ctx);
  mat.transparent = true;
  mat.depthWrite = false;
  mat.polygonOffset = true;
  mat.polygonOffsetFactor = -2;
  mat.polygonOffsetUnits = -4;
  const mesh = new THREE.Mesh(drapedGrid(ctx, 8), mat);
  mesh.receiveShadow = true;
  mesh.renderOrder = -1;
  mesh.name = 'airfield-surface';
  if (!textures || ctx.q.look !== 'full') return { object: mesh };
  const grass = turf(ctx, textures);
  return { object: new THREE.Group().add(mesh, grass.object), update: grass.update };
}

/** 芝の帯。滑走路のきわからの幅と、カメラに合わせて前後に折り返す長さ [m] */
const TURF = { width: 40, length: 150, tufts: 32000 };

/** 滑走路の両脇に立つ草。刈り込んだ短い草と、灯火や舗装のきわの刈り残し。カメラの近くだけに生やす */
function turf({ renderer, world }: BuildContext, { tGrass, tMacro }: Textures): WorldPart {
  const r = rng(12);
  const tufts: number[] = [];
  for (let i = 0; i < TURF.tufts; i++) {
    const rim = i % 4 < 2 ? r() ** 1.6 : 1;
    const out = rim < 1 ? 0.1 + rim * 2.2 : 0.6 + r() ** 1.7 * TURF.width;
    tufts.push((22.5 + out) * (i & 1 ? 1 : -1), r() * TURF.length, r(), 1 - rim);
  }
  const uniforms = { tGrass, tMacro, uPixel: { value: 0 }, uAhead: { value: 0 } };
  const mesh = new THREE.Mesh(
    tuftGeometry(4, tufts),
    tuftMaterial(
      'turf',
      `uniform float uAhead;\n${SURFACE_GLSL}\n${TURF_GLSL}`,
      `vec2 fp = vec2(iTuft.x, iTuft.y + floor((uAhead - iTuft.y) / ${TURF.length.toFixed(1)} + 0.5) * ${TURF.length.toFixed(1)});
  float edge = tfPaved(fp);
  vec4 m1 = textureLod(tMacro, fp / 31.0, 0.0);
  vec3 dice = fract(iTuft.z * vec3(7.0, 17.0, 29.0));
  vec4 turf = tfTurf(fp, 9.0, textureLod(tGrass, fp / 2.5, 3.0), textureLod(tGrass, mat2(0.8, -0.6, 0.6, 0.8) * fp / 9.1, 2.0), m1, textureLod(tMacro, fp.yx / 163.0 + 0.37, 0.0), 0.05);
  // 明るい葉と、枯れた穂を混ぜる
  tone = mix(turf.rgb * (0.95 + 0.9 * dice.y), vec3(0.25, 0.205, 0.115), step(0.8, dice.z) * 0.6);
  foot = vec3(fp.x + ${RUNWAY.x.toFixed(1)}, ${(world.runwayElevation + LIFT).toFixed(3)}, fp.y + ${RUNWAY.z.toFixed(1)});
  tall = mix(0.06 + 0.14 * m1.g * dice.x, 0.16 + 0.2 * dice.x, iTuft.w);
  // 舗装の上と、土の見える所には生やさない
  tall *= smoothstep(0.05, 0.35, edge) * (1.0 - smoothstep(0.2, 0.5, turf.a)) * step(abs(fp.y), 524.0) * (1.0 - smoothstep(60.0, 82.0, distance(foot, cameraPosition)));
  spread = 0.1 + 0.05 * iTuft.w;
  bend = 0.6;
  spin = iTuft.z;`,
      uniforms,
    ),
  );
  mesh.name = 'turf';
  mesh.receiveShadow = true;
  mesh.frustumCulled = mesh.matrixAutoUpdate = false;
  const dir = new THREE.Vector3();
  return {
    object: mesh,
    update: (camera) => {
      const p = camera.position;
      mesh.visible = Math.abs(p.x - RUNWAY.x) < 140 && Math.abs(p.z - RUNWAY.z) < 620 && p.y < world.runwayElevation + 80;
      uniforms.uAhead.value = p.z - RUNWAY.z + camera.getWorldDirection(dir).z * 50;
      uniforms.uPixel.value = pixelSize(camera, renderer);
    },
  };
}

type Textures = Awaited<ReturnType<typeof loadTextures>>;

async function loadTextures(ctx: BuildContext) {
  const [asphalt, grass, macro, runway, digits] = await Promise.all([
    ...['asphalt', 'grass', 'macro'].map((n) => loadSized(`field/${n}`, ctx)),
    loadKTX2('/data/field/runway.ktx2', ctx.renderer),
    loadTexture('/data/field/digits.png', ctx.renderer),
  ]);
  for (const t of [asphalt, grass, macro]) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  digits.colorSpace = THREE.NoColorSpace;
  return { tAsphalt: { value: asphalt }, tGrass: { value: grass }, tMacro: { value: macro }, tRunway: { value: runway }, tDigits: { value: digits } };
}

function detailedMaterial(textures: Textures): THREE.Material {
  const mat = new THREE.MeshStandardMaterial({ roughness: 1, metalness: 0 });
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, textures);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vField;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>\nvField = position.xz - vec2(${RUNWAY.x.toFixed(1)}, ${RUNWAY.z.toFixed(1)});`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>\n${FRAGMENT_PARS}`)
      .replace('#include <map_fragment>', MAP_FRAGMENT)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = fieldRough;')
      .replace('#include <normal_fragment_maps>', 'normal = normalize((viewMatrix * vec4(fieldNormal, 0.0)).xyz);');
  };
  mat.customProgramCacheKey = () => 'airfield-surface';
  return mat;
}

/** 低い段は、滑走路の絵を貼った 1 枚のカンバスで済ませる */
async function simpleMaterial({ renderer }: BuildContext): Promise<THREE.Material> {
  const runway = await new THREE.ImageLoader().loadAsync('/data/field/runway-low.webp').catch(() => null);
  const w = AREA.u1 - AREA.u0;
  const h = AREA.v1 - AREA.v0;
  const c = document.createElement('canvas');
  c.width = 1024;
  c.height = 4096;
  const g = c.getContext('2d')!;
  g.scale(c.width / w, c.height / h);
  g.translate(-AREA.u0, -AREA.v0);
  // 草は縁をぼかして、まわりの写真になじませる
  g.shadowColor = g.fillStyle = '#626d42';
  g.shadowBlur = 44;
  g.fillRect(-58, -522, 116, 1044);
  g.fillRect(24, 382, 84, 130);
  g.shadowBlur = 0;
  // 枯れた所と濃い所のまだら。大きさを変えて 2 回重ねる
  const blot = noiseTexture(41, 256, true).image as HTMLCanvasElement;
  const pen = blot.getContext('2d')!;
  const px = pen.getImageData(0, 0, 256, 256);
  for (let i = 0; i < px.data.length; i += 4) {
    const v = px.data[i] / 255 - 0.5;
    px.data.set(v > 0 ? [160, 144, 96, v * 340] : [46, 62, 30, -v * 400], i);
  }
  pen.putImageData(px, 0, 0);
  g.globalCompositeOperation = 'source-atop';
  for (const size of [131, 37]) for (let u = AREA.u0; u < AREA.u1; u += size) for (let v = AREA.v0; v < AREA.v1; v += size) g.drawImage(blot, u, v, size, size);
  g.globalCompositeOperation = 'source-over';
  g.fillStyle = '#5d5d5b';
  g.fillRect(-22.5, -506, 45, 1012);
  g.fillRect(20, PAD_V - 8, 24, 16);
  g.fillStyle = '#9b9890';
  g.fillRect(41, 383, 62, 126);
  g.fillRect(HANGAR.x - RUNWAY.x - HANGAR.w / 2 - 0.6, HANGAR.z - RUNWAY.z - HANGAR.d / 2 - 0.6, HANGAR.w + 1.2, HANGAR.d + 3.2);
  g.strokeStyle = 'rgba(40,38,34,0.45)';
  g.lineWidth = 0.2;
  for (let u = 46; u < 103; u += 5) g.strokeRect(u, 383, 0, 126);
  for (let v = 388; v < 509; v += 5) g.strokeRect(41, v, 62, 0);
  if (runway) g.drawImage(runway, -22.5, -500, 45, 1000);
  g.translate(PAD_U, PAD_V);
  g.fillStyle = '#56585a';
  g.beginPath();
  g.arc(0, 0, 13.6, 0, Math.PI * 2);
  g.fill();
  g.strokeStyle = '#c99a1e';
  g.lineWidth = 0.7;
  g.beginPath();
  g.arc(0, 0, 10.6, 0, Math.PI * 2);
  g.stroke();
  g.fillStyle = '#dcdad4';
  g.fillRect(-4.25, -5.6, 1.7, 11.2);
  g.fillRect(2.55, -5.6, 1.7, 11.2);
  g.fillRect(-2.6, -0.85, 5.2, 1.7);
  g.resetTransform();
  g.globalCompositeOperation = 'source-atop';
  speckle(g, c.width, c.height, 20000, 0.08, rng(5));
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = renderer.capabilities.getMaxAnisotropy();
  return new THREE.MeshLambertMaterial({ map: t });
}
