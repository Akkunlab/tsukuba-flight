// 地面。近景（キャンパスのまわり 4 × 5 km）とそのすぐ外の帯は写真のタイルごとに分け、その外に遠景（約 30 km 四方）と、さらに先の地平を置く。
// 色は航空写真、影と空の見え具合は焼き込み、低い所から見たときの細かさは世界座標で重ねる模様が受け持つ。
import * as THREE from 'three';
import type { HeightGrid } from '../sim/world';
import { reliefPixels } from './dem';
import { loadKTX2, loadSized } from './ktx2';
import type { BuildContext, WorldPart } from './part';
import { OUTER, streamPhotoTiles, type PhotoTile } from './photoTiles';
import { loadTexture } from './textures';

type Uniforms = Record<string, { value: unknown }>;

/** 遠景の中で、細かい写真を使う所（scripts/data/build-ground.py と同じ値） */
const PATCHES = {
  mid: { minX: -6500, maxX: 6500, minZ: -9000, maxZ: 6000 },
  mountain: { minX: -2600, maxX: 4600, minZ: -16600, maxZ: -9400 },
};

/** 写真の色から、草・舗装の割合を見分ける。残りは土とみなす */
const CLASSIFY = /* glsl */ `
float tfBright(vec3 c) { return dot(c, vec3(0.25, 0.6, 0.15)); }
vec2 tfKind(vec3 c) {
  float hi = max(c.r, max(c.g, c.b));
  float lo = min(c.r, min(c.g, c.b));
  float green = smoothstep(0.015, 0.10, (c.g - max(c.r, c.b)) / (c.r + c.g + c.b + 0.01));
  float paved = (1.0 - green) * (1.0 - smoothstep(0.22, 0.42, (hi - lo) / (hi + 0.01)));
  return vec2(green, paved);
}
// 近景の外には建物の影が焼き込まれていないので、離れるほど町の灰色を暗くして補う
float tfTown(vec2 p, float paved) {
  vec2 q = (abs(p * tfNearUv.zw + tfNearUv.xy - 0.5) - 0.5) / tfNearUv.zw;
  return 1.0 - 0.38 * paved * smoothstep(0.0, 400.0, max(q.x, q.y));
}`;

const NEAR_PARS = /* glsl */ `
uniform sampler2D tfPhoto;
uniform vec4 tfPhotoUv;
uniform vec4 tfNearUv;
#if defined(TF_LIGHT) || defined(TF_LIGHT_STACKED)
uniform sampler2D tfLight;
#endif
#ifdef TF_DETAIL
uniform mediump sampler2DArray tfDetail;
#ifdef TF_LIGHT
uniform sampler2D tfPlain;
#endif
${CLASSIFY}
#endif`;

// 焼き込みの影と、写真の色。detail があれば、写真の 1 画素より細かい模様と凹凸を重ねる。
// 模様は近い所だけで読み、草・土・舗装のうち一番強い 1 種類で済ませる（遠くの画素は写真と影とむらの 3 回だけ）
const NEAR_MAP = /* glsl */ `
vec2 tfP = vGround.xz;
float tfBakedSun = 1.0;
float tfSky = 1.0;
#ifdef TF_LIGHT_STACKED
vec2 tfL = clamp(tfP * tfNearUv.zw + tfNearUv.xy, 0.001, 0.999);
tfBakedSun = texture2D(tfLight, vec2(tfL.x, 1.0 - tfL.y * 0.5)).r;
tfSky = texture2D(tfLight, vec2(tfL.x, 0.5 - tfL.y * 0.5)).r;
#elif defined(TF_LIGHT)
vec4 tfL = texture2D(tfLight, tfP * tfNearUv.zw + tfNearUv.xy);
tfBakedSun = tfL.r;
tfSky = tfL.a;
#endif
#ifdef TF_DETAIL
vec2 tfDx = dFdx(tfP);
vec2 tfDy = dFdy(tfP);
const mat2 tfTurn = mat2(0.80, 0.60, -0.60, 0.80);
float tfDist = distance(vGround, cameraPosition);
#ifdef TF_RICH
float tfClose = 1.0 - smoothstep(180.0, 420.0, tfDist);
#else
float tfClose = 1.0 - smoothstep(110.0, 240.0, tfDist);
#endif
vec4 tfWide = texture(tfDetail, vec3(tfP / 331.0, 4.0));
vec2 tfShift = vec2(0.0);
vec4 tfPatch = vec4(0.5);
if (tfDist < 520.0) {
  tfPatch = textureGrad(tfDetail, vec3(tfTurn * tfP / 61.0, 4.0), tfTurn * tfDx / 61.0, tfTurn * tfDy / 61.0);
  tfPatch = mix(tfPatch, vec4(0.5), smoothstep(160.0, 520.0, tfDist));
  // 写真の画素の継ぎ目がなめらかにぼやけて見えないよう、取り出す場所を模様に沿ってわずかにずらす
  tfShift = (tfPatch.rg - 0.5) * 1.8 * (1.0 - smoothstep(50.0, 170.0, tfDist));
}
diffuseColor.rgb = textureGrad(tfPhoto, (tfP + tfShift) * tfPhotoUv.zw + tfPhotoUv.xy, tfDx * tfPhotoUv.zw, tfDy * tfPhotoUv.zw).rgb;
vec2 tfK = tfKind(diffuseColor.rgb);
#ifndef TF_LIGHT
// 写真に写った車と白線は、近くでは地面に貼り付いて見える。まわりをならした色から大きく外れる所だけを抑える
if (tfDist < 480.0) {
  vec3 broad = textureLod(tfPhoto, tfP * tfPhotoUv.zw + tfPhotoUv.xy, 3.6).rgb;
  float lot = tfKind(broad).y * (1.0 - smoothstep(200.0, 480.0, tfDist));
  diffuseColor.rgb = mix(diffuseColor.rgb, clamp(diffuseColor.rgb, broad * 0.75, broad * 1.15), lot * 0.85);
}
diffuseColor.rgb *= tfTown(tfP, tfK.y);
#else
if (tfDist < 520.0) {
  vec4 plain = textureLod(tfPlain, tfP * tfNearUv.zw + tfNearUv.xy, 0.0);
  float dim = max(tfBright(plain.rgb), 0.01);
  // 木の無い所に写った森は、真上から見た樹冠が地面に貼り付いて見えるので、濃淡をならして下草の明るさにする（画像が届くまでの 0 では何もしない）
  float wild = step(0.001, plain.g) * (1.0 - plain.a) * max(tfKind(plain.rgb).x, 1.0 - smoothstep(0.045, 0.08, dim)) * (1.0 - smoothstep(240.0, 520.0, tfDist));
  vec3 under = plain.rgb * pow(max(tfBright(diffuseColor.rgb) / dim, 0.05), 0.35) * clamp(0.075 / dim, 1.0, 2.0);
  diffuseColor.rgb = mix(diffuseColor.rgb, under, wild * 0.9);
  // 舗装は、写真に写った車や白線のぼけを、ならした色に置き換える。草が混ざる所はそのまま残す（一面の舗装の中の緑は車とみなす）
  float even = tfClose * mix(plain.a * (1.0 - tfK.x), 1.0, smoothstep(0.65, 0.9, plain.a));
  diffuseColor.rgb = mix(diffuseColor.rgb, plain.rgb, even * 0.94);
  tfK = mix(tfK, vec2(0.0, 1.0), even);
}
#endif
float tfSoil = max(0.0, 1.0 - tfK.x - tfK.y);
vec2 tfBump = (tfPatch.rg - 0.5) * (0.4 - 0.3 * tfK.y);
float tfTone = mix(1.0, tfPatch.b * 2.0, 0.85 - 0.45 * tfK.y);
tfTone *= mix(1.0, tfWide.b * 2.0, 0.6 - 0.35 * tfK.y);
// 草地は、よく茂った所と乾いた所で色味も変わる
diffuseColor.rgb *= 1.0 + tfK.x * ((tfWide.a - 0.5) * 0.35 + (tfPatch.a - 0.5) * 0.35) * vec3(0.45, 0.1, -0.2);
#ifdef TF_RICH
// 写真の 1 画素（0.5 m）と大きなむらの間を埋める、草の株や土の荒れ
if (tfDist < 700.0 && tfK.y < 0.5) {
  vec4 mid = textureGrad(tfDetail, vec3(tfP / 17.0, 0.0), tfDx / 17.0, tfDy / 17.0);
  float m = (1.0 - smoothstep(350.0, 700.0, tfDist)) * (1.0 - tfK.y);
  tfTone *= mix(1.0, mid.b * 2.0, 0.8 * m);
  tfBump += (mid.rg - 0.5) * 0.9 * m;
}
#endif
if (tfClose > 0.0) {
  float layer = tfK.x > max(tfK.y, tfSoil) ? 0.0 : tfK.y > tfSoil ? 2.0 : 1.0;
  float scale = layer < 0.5 ? 2.7 : layer < 1.5 ? 3.1 : 3.9;
  vec4 fine = textureGrad(tfDetail, vec3(tfTurn * tfP / scale, layer), tfTurn * tfDx / scale, tfTurn * tfDy / scale);
  tfBump += (fine.rg - 0.5) * (1.6 - 0.9 * tfK.y) * tfClose;
  tfTone *= mix(1.0, fine.b * 2.0, tfClose);
}
diffuseColor.rgb *= max(tfTone, 0.2);
#else
diffuseColor.rgb = texture2D(tfPhoto, tfP * tfPhotoUv.zw + tfPhotoUv.xy).rgb;
#endif`;

const FAR_PARS = /* glsl */ `
uniform sampler2D tfPhoto;
uniform vec4 tfPhotoUv;
uniform sampler2D tfRelief;
uniform vec4 tfWholeUv;
uniform vec4 tfNearUv;
uniform vec3 tfSunDir;
#ifdef TF_DETAIL
uniform mediump sampler2DArray tfDetail;
uniform float tfPixel;
${CLASSIFY}
#endif`;

// 山の影と谷の暗さは、標高から計算した絵（reliefPixels）から取る。範囲の外は写真を折り返して地平まで続ける
const FAR_MAP = /* glsl */ `
vec2 tfP = vGround.xz;
vec2 tfWhole = tfP * tfWholeUv.zw + tfWholeUv.xy;
vec2 tfOut = abs(tfWhole - 0.5) - 0.5;
float tfIn = 1.0 - smoothstep(0.0, 0.02, max(tfOut.x, tfOut.y));
vec4 tfR = texture2D(tfRelief, tfWhole);
float tfBakedSun = 1.0;
float tfSky = mix(1.0, tfR.a, tfIn);
vec2 tfSlope = (tfR.rg * 2.0 - 1.0) * tfIn;
vec3 tfN = vec3(tfSlope.x, sqrt(max(0.05, 1.0 - dot(tfSlope, tfSlope))), tfSlope.y);
#ifdef TF_DETAIL
vec2 tfDx = dFdx(tfP);
vec2 tfDy = dFdy(tfP);
const mat2 tfTurn = mat2(0.80, 0.60, -0.60, 0.80);
// 山の森は、写真の染みを少しぼかし、木の形は模様で見せる
float tfHill = smoothstep(55.0, 130.0, vGround.y);
diffuseColor.rgb = texture2D(tfPhoto, tfP * tfPhotoUv.zw + tfPhotoUv.xy, tfHill * (tfPixel > 5.0 ? 1.2 : 0.0)).rgb;
vec2 tfK = tfKind(diffuseColor.rgb);
diffuseColor.rgb *= tfTown(tfP, tfK.y);
float tfLuma = tfBright(diffuseColor.rgb);
float tfWood = max(tfK.x * (1.0 - smoothstep(0.075, 0.13, tfLuma)), tfHill * (1.0 - smoothstep(0.26, 0.38, tfLuma)) * smoothstep(0.0, 0.35, tfK.x + 0.2));
// 写真の明るい斜面も、9 月は一面の濃い緑
diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.036, 0.054, 0.024) * clamp(tfLuma / 0.07, 0.65, 1.5), 0.7 * tfHill * (1.0 - smoothstep(0.26, 0.38, tfLuma)));
vec2 tfBump = vec2(0.0);
float tfTone = 1.0;
float tfDist = distance(vGround, cameraPosition);
// 林なら木の形、それ以外ならむら。片方だけを、模様が画素より細かくなる距離まで読む
if (tfDist < 7000.0) {
  float fade = 1.0 - smoothstep(4500.0, 7000.0, tfDist);
  if (tfWood > 0.35) {
    vec4 tree = textureGrad(tfDetail, vec3(tfP / 170.0, 3.0), tfDx / 170.0, tfDy / 170.0);
    float other = 0.5;
#ifdef TF_RICH
    other = textureGrad(tfDetail, vec3(tfTurn * tfP / 613.0, 4.0), tfTurn * tfDx / 613.0, tfTurn * tfDy / 613.0).b;
#endif
    tfTone = mix(1.0, tree.b * 2.0 * mix(1.0, other * 2.0, 0.7), (tfPixel > 3.0 ? 1.0 : 0.7) * tfWood * fade);
    tfBump = (tree.rg - 0.5) * 1.6 * tfWood * fade;
  } else {
    vec4 field = textureGrad(tfDetail, vec3(tfTurn * tfP / 331.0, 4.0), tfTurn * tfDx / 331.0, tfTurn * tfDy / 331.0);
    tfTone = mix(1.0, field.b * 2.0, 0.8 * fade);
    tfBump = (field.rg - 0.5) * 0.5 * fade;
  }
}
diffuseColor.rgb *= tfTone;
tfN = normalize(tfN + vec3(tfBump.x, 0.0, -tfBump.y));
#else
diffuseColor.rgb = texture2D(tfPhoto, tfP * tfPhotoUv.zw + tfPhotoUv.xy).rgb;
#endif
// 山の影は、影の地図が届く所でも消えないように、法線を太陽から背けて付ける
tfN -= tfSunDir * (max(0.0, dot(tfN, tfSunDir)) * 0.98 * (1.0 - mix(1.0, tfR.b, tfIn)));`;

/** 色と法線の目印を差し替えて、地面の材質にする。照り返しの無い材質にして、逆光で土や草が白っぽくなるのを防ぐ */
function groundMaterial(kind: 'near' | 'far', defines: Record<string, string>, uniforms: Uniforms): THREE.Material {
  const mat = new THREE.MeshLambertMaterial();
  mat.defines = { ...mat.defines, TF_BAKED_SUN: '', ...defines };
  const detail = 'TF_DETAIL' in defines;
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, uniforms);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vGround;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvGround = position;');
    const normal = kind === 'far' ? 'normal = normalize(mat3(viewMatrix) * tfN);' : detail ? 'normal = normalize(normal + mat3(viewMatrix) * vec3(tfBump.x, 0.0, -tfBump.y));' : '';
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vGround;\n${kind === 'far' ? FAR_PARS : NEAR_PARS}`)
      .replace('#include <map_fragment>', kind === 'far' ? FAR_MAP : NEAR_MAP)
      .replace('#include <normal_fragment_maps>', normal)
      .replace('#include <aomap_fragment>', 'reflectedLight.indirectDiffuse *= tfSky;');
  };
  mat.customProgramCacheKey = () => `ground-${kind}`;
  return mat;
}

type Area = Pick<HeightGrid, 'minX' | 'maxX' | 'minZ' | 'maxZ'>;
type Skirt = Record<'w' | 'e' | 'n' | 's', boolean>;
const within = (a: Area, x: number, z: number) => x > a.minX && x < a.maxX && z > a.minZ && z < a.maxZ;

/**
 * 横 xs・縦 zs の線で切った格子。part は四角ごとの材質の番号（負なら張らない）。
 * skirt の辺には、境目のすき間を隠す垂れ幕を付ける
 */
function gridGeometry(xs: number[], zs: number[], height: (x: number, z: number) => number, part?: (x: number, z: number) => number, skirt?: Skirt): THREE.BufferGeometry {
  const nx = xs.length;
  const pos: number[] = [];
  const parts: number[][] = [[]];
  for (const z of zs) for (const x of xs) pos.push(x, height(x, z), z);
  for (let j = 0; j + 1 < zs.length; j++) {
    for (let i = 0; i + 1 < nx; i++) {
      const k = part ? part((xs[i] + xs[i + 1]) / 2, (zs[j] + zs[j + 1]) / 2) : 0;
      if (k < 0) continue;
      const a = j * nx + i;
      (parts[k] ??= []).push(a, a + nx, a + 1, a + 1, a + nx, a + nx + 1);
    }
  }
  const index = parts.flat();
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex(index);
  geo.computeVertexNormals();
  let start = 0;
  if (part) {
    parts.forEach((p, k) => {
      geo.addGroup(start, p.length, k);
      start += p.length;
    });
  }
  if (!skirt) return geo;
  const nor = [...(geo.attributes.normal.array as Float32Array)];
  const curtain = (ids: number[]) => {
    const base = pos.length / 3;
    for (const k of ids) {
      pos.push(pos[k * 3], pos[k * 3 + 1] - 8, pos[k * 3 + 2]);
      nor.push(nor[k * 3], nor[k * 3 + 1], nor[k * 3 + 2]);
    }
    for (let i = 0; i + 1 < ids.length; i++) index.push(ids[i], base + i, ids[i + 1], ids[i + 1], base + i, base + i + 1);
  };
  const last = zs.length - 1;
  if (skirt.n) curtain(xs.map((_, i) => nx - 1 - i));
  if (skirt.s) curtain(xs.map((_, i) => last * nx + i));
  if (skirt.w) curtain(zs.map((_, j) => j * nx));
  if (skirt.e) curtain(zs.map((_, j) => (last - j) * nx + nx - 1));
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  geo.setIndex(index);
  return geo;
}

/** a から b までを、およそ step おきに切る（b は含まない） */
function span(a: number, b: number, step: number): number[] {
  const n = Math.max(1, Math.round((b - a) / step));
  return Array.from({ length: n }, (_, i) => a + ((b - a) * i) / n);
}

/** 画像が届くまでの代わりの 1 画素 */
function onePixel(v: number) {
  const tex = new THREE.DataTexture(new Uint8Array([v, v, v, v]), 1, 1);
  tex.needsUpdate = true;
  return tex;
}

function still(mesh: THREE.Mesh, name: string) {
  mesh.name = name;
  mesh.receiveShadow = true;
  mesh.matrixAutoUpdate = false;
  return mesh;
}

export async function buildGround(ctx: BuildContext): Promise<WorldPart> {
  const { renderer, world, q, sunDir, tiles } = ctx;
  const lite = q.ground.photo === 'lite';
  const rich = q.ground.photo === 'tiles';
  const defines: Record<string, string> = q.ground.detail && !lite ? { TF_DETAIL: '', ...(rich ? { TF_RICH: '' } : {}) } : {};
  const [lightLow, detail, farLite] = await Promise.all([
    lite ? loadTexture('/data/ground/light-low.jpg', renderer) : null,
    lite ? null : loadKTX2('/data/ground/detail.ktx2', renderer),
    loadTexture(lite ? '/data/far.jpg' : '/data/ground/far.jpg', renderer),
  ]);
  if (lightLow) lightLow.colorSpace = THREE.NoColorSpace;
  if (detail) {
    detail.wrapS = detail.wrapT = THREE.RepeatWrapping;
    // 遠くでは平均の色に近づくので、斜めの見え方の丁寧さは写真より落とす
    detail.anisotropy = q.msaa > 2 ? 12 : 4;
  }
  // 焼き込みの影と、ならした地面の色は大きいので、タイトルを待たせない。届くまでは、影の無い白と、何もしない 0 で描く
  const light: { value: THREE.Texture } = { value: lightLow ?? onePixel(255) };
  const plain: { value: THREE.Texture } = { value: onePixel(0) };
  if (!lite) {
    void loadSized('ground/light', ctx)
      .then((tex) => {
        tex.colorSpace = THREE.NoColorSpace;
        renderer.initTexture(tex);
        light.value = tex;
        return loadKTX2('/data/ground/plain.ktx2', renderer);
      })
      .then((tex) => {
        renderer.initTexture(tex);
        plain.value = tex;
      })
      .catch((e) => console.warn('焼き込みの影か、ならした地面の色を読み込めませんでした', e));
  }
  const group = new THREE.Group();
  group.name = 'ground';
  const add = (geo: THREE.BufferGeometry, mat: THREE.Material | THREE.Material[], name: string) => {
    const mesh = still(new THREE.Mesh(geo, mat), name);
    // 建物や木に隠れる所を塗らずに済むよう、不透明な物の中で最後に描く
    if (!lite) mesh.renderOrder = 1;
    group.add(mesh);
  };
  const n = world.data.near;
  const f = world.data.far;
  const height = (x: number, z: number) => world.terrainHeight(x, z);
  const sx = 1 / (f.maxX - f.minX);
  const sz = 1 / (f.maxZ - f.minZ);
  /** 全体の軽い 1 枚（far.jpg）での位置 */
  const farUv = () => new THREE.Vector4(-f.minX * sx, 1 + f.minZ * sz, sx, -sz);

  const nearUv = new THREE.Vector4(-n.minX / (n.maxX - n.minX), -n.minZ / (n.maxZ - n.minZ), 1 / (n.maxX - n.minX), 1 / (n.maxZ - n.minZ));
  const tileMaterial = (t: PhotoTile, lit: Record<string, string>) => groundMaterial('near', { ...defines, ...lit }, {
    tfPhoto: t.map, tfPhotoUv: t.uv, tfLight: light, tfNearUv: { value: nearUv }, tfPlain: plain, tfDetail: { value: detail },
  });
  const cell = lite ? 20 : 10;
  for (const t of tiles.tiles) {
    const xs = [...span(t.minX, t.maxX, cell), t.maxX];
    const zs = [...span(t.minZ, t.maxZ, cell), t.maxZ];
    const geo = gridGeometry(xs, zs, height, undefined, { w: t.col === 0, e: t.col === tiles.cols - 1, n: t.row === 0, s: t.row === tiles.rows - 1 });
    add(geo, tileMaterial(t, lite ? { TF_LIGHT_STACKED: '' } : { TF_LIGHT: '' }), 'terrain-near');
  }

  // 遠景。山のあたりと近景のまわりは細かく、残りは粗く切る。範囲の外は、端の高さから低くならしながら地平まで伸ばす
  const step = ((f.maxX - f.minX) / (f.size - 1)) * (lite ? 4 : 2);
  const outside = [75000, 34000, 15000, 7000, 3200, 1400, 500];
  const { mid, mountain } = PATCHES;
  // 近景のすぐ外の帯。写真のタイルの境目でも網目を切る
  const { outer } = tiles;
  const ring = outer.length ? { minX: n.minX - OUTER, maxX: n.maxX + OUTER, minZ: n.minZ - OUTER, maxZ: n.maxZ + OUTER } : { minX: -4000, maxX: 4000, minZ: -4700, maxZ: 4700 };
  const inside = (lo: 'minX' | 'minZ', a: number, b: number): [number, number][] => [...new Set(outer.map((t) => t[lo]))].filter((v) => v > a && v < b).sort((p, q) => p - q).map((v) => [v, step]);
  const cuts = (points: [number, number][]) => points.slice(0, -1).flatMap(([a, s], i) => span(a, points[i + 1][0], s));
  const xs = [
    ...outside.map((d) => f.minX - d),
    ...cuts([[f.minX, step * 4], [mid.minX, step * 3], [ring.minX, step * 2], [mountain.minX, step], [n.minX, step], ...inside('minX', n.minX, n.maxX), [n.maxX, step], [ring.maxX, step], [mountain.maxX, step], [mid.maxX, step], [9400, step * 4], [f.maxX, 0]]),
    f.maxX, ...[...outside].reverse().map((d) => f.maxX + d),
  ];
  const zs = [
    ...outside.map((d) => f.minZ - d),
    ...cuts([[f.minZ, step], [mountain.minZ, step], [mountain.maxZ, step], [mid.minZ, step * 2], [ring.minZ, step], [n.minZ, step], ...inside('minZ', n.minZ, n.maxZ), [n.maxZ, step], [ring.maxZ, step * 2], [mid.maxZ, step * 4], [f.maxZ, 0]]),
    f.maxZ, ...[...outside].reverse().map((d) => f.maxZ + d),
  ];
  const farHeight = (x: number, z: number) => {
    const d = Math.hypot(Math.max(0, f.minX - x, x - f.maxX), Math.max(0, f.minZ - z, z - f.maxZ));
    if (d === 0) return height(x, z);
    const k = THREE.MathUtils.smoothstep(d, 0, 5000);
    // 地球の丸みの分だけ下げて、地平線の高さを空とそろえる
    return height(x, z) * (1 - k) + 20 * k - (d * d) / (2 * 7.4e6);
  };
  const relief = reliefPixels(f, sunDir, lite ? 2 : 1);
  const reliefTex = new THREE.DataTexture(relief.data, relief.size, relief.size);
  reliefTex.magFilter = THREE.LinearFilter;
  reliefTex.minFilter = THREE.LinearMipmapLinearFilter;
  reliefTex.generateMipmaps = true;
  reliefTex.anisotropy = 4;
  reliefTex.needsUpdate = true;
  farLite.wrapS = farLite.wrapT = THREE.MirroredRepeatWrapping;
  // 写真は 3 枚。どれも、まず全体の軽い 1 枚（far.jpg）で始める。材質の番号は、この 3 つのあとに外の帯のタイルが続く
  const photos = [{ name: 'far', area: f }, { name: 'mid', area: mid }, { name: 'mountain', area: mountain }].map((p) => ({
    ...p,
    map: { value: farLite as THREE.Texture },
    uv: { value: farUv() },
    pixel: { value: 1 / sx / 2048 },
  }));
  const mats = photos.map((p) => groundMaterial('far', defines, {
    tfPhoto: p.map, tfPhotoUv: p.uv, tfPixel: p.pixel, tfRelief: { value: reliefTex }, tfWholeUv: { value: new THREE.Vector4(-f.minX * sx, -f.minZ * sz, sx, sz) }, tfNearUv: { value: nearUv }, tfSunDir: { value: sunDir }, tfDetail: { value: detail },
  }));
  for (const t of outer) {
    // 細かい写真のほうが先に届いていたら、そのまま使う
    if (!(t.map.value as THREE.CompressedTexture).isCompressedTexture) {
      t.map.value = farLite;
      t.uv.value = farUv();
    }
    mats.push(tileMaterial(t, {}));
  }
  const farGeo = gridGeometry(xs, zs, farHeight, (x, z) => {
    if (within(n, x, z)) return -1;
    const band = outer.findIndex((t) => within(t, x, z));
    return band >= 0 ? photos.length + band : within(mountain, x, z) ? 2 : within(mid, x, z) ? 1 : 0;
  });
  add(farGeo, mats, 'terrain-far');
  // 山の当たり判定と、遠くの家や木の足元を、見えている網目に合わせる
  world.drawnFar = drawnHeight(farGeo);

  /** 細かい写真を、よく見える所から 1 枚ずつ読んで差し替える */
  const sharpen = async () => {
    for (const { name, area, map, uv, pixel } of [photos[1], photos[2], ...(rich ? [photos[0]] : [])]) {
      const tex = await loadSized(`ground/${name}`, ctx);
      if (!rich) tex.anisotropy = 6;
      if (name === 'far') tex.wrapS = tex.wrapT = THREE.MirroredRepeatWrapping;
      renderer.initTexture(tex);
      const u = 1 / (area.maxX - area.minX);
      const v = 1 / (area.maxZ - area.minZ);
      map.value = tex;
      uv.value.set(-area.minX * u, -area.minZ * v, u, v);
      pixel.value = 1 / u / tex.image.width;
      // 外の帯のうち、細かい写真がまだの所にも使う
      for (const t of outer) {
        if (t.map.value !== farLite) continue;
        t.map.value = tex;
        t.uv.value.copy(uv.value);
      }
    }
    if (rich) farLite.dispose();
  };
  let sharp = lite;
  return {
    object: group,
    update(camera) {
      streamPhotoTiles(tiles, camera);
      if (sharp) return;
      sharp = true;
      sharpen().catch((e) => console.warn('遠景の細かい写真を読み込めませんでした', e));
    },
  };
}

/** 格子の網目の、描かれているとおりの高さ */
function drawnHeight(g: THREE.BufferGeometry): (x: number, z: number) => number {
  const p = g.getAttribute('position').array;
  const count = p.length / 3;
  let nx = 1;
  while (nx < count && p[nx * 3 + 2] === p[2]) nx++;
  const nz = count / nx;
  const xs = Float32Array.from({ length: nx }, (_, i) => p[i * 3]);
  const zs = Float32Array.from({ length: nz }, (_, j) => p[j * nx * 3 + 2]);
  const find = (a: Float32Array, v: number) => {
    let lo = 0;
    let hi = a.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (a[mid] <= v) lo = mid;
      else hi = mid;
    }
    return lo;
  };
  return (x, z) => {
    const i = find(xs, x);
    const j = find(zs, z);
    const u = (x - xs[i]) / (xs[i + 1] - xs[i]);
    const v = (z - zs[j]) / (zs[j + 1] - zs[j]);
    const y = (a: number, b: number) => p[((j + b) * nx + i + a) * 3 + 1];
    // 四角は、右上と左下を結ぶ線で 2 つの三角に分かれている
    return u + v < 1 ? y(0, 0) + (y(1, 0) - y(0, 0)) * u + (y(0, 1) - y(0, 0)) * v : y(1, 1) + (y(0, 1) - y(1, 1)) * (1 - u) + (y(1, 0) - y(1, 1)) * (1 - v);
  };
}
