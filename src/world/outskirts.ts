// 近景の外の街と森。ぶつかる相手にはならないので、遠目に足りる軽い形で置く。
// 建物は「長方形の壁と屋根」の 1 つの形を並べる。high・ultra では近景と同じ外壁と屋根の材質を貼り、medium では窓だけをシェーダーで描く。
// 木立は、8 方位 × 4 つの見下ろす角度の絵を貼った板を立てる。
// 影の地図が届かないので、地面に落ちる影は最初に 1 回だけ 1 枚の絵に描き、地面と同じ形の面で掛ける。
import * as THREE from 'three';
import { FACADES, NO_SHADOW, ROOF, roofMaterial, wallMaterial, type FacadeName, type Feed } from './facade';
import { loadKTX2 } from './ktx2';
import type { BuildContext, WorldPart } from './part';

/** 並べる範囲の半分 [m]（scripts/data/build-outskirts.py と同じ値） */
const HALF = { x: 5300, z: 6000 };
/** 描画をまとめる区画の数（東西 × 南北） */
const COLS = 3;
const ROWS = 4;
/** 木立の絵を書いたときの明るさの倍率（build-outskirts-trees.py の GAIN） */
const GAIN = 4.5;

const WALLS = {
  house: [0xe0dace, 0xd6ccba, 0xc9b99f, 0xb9b6b0, 0xe4e1d9, 0x8f8f90, 0xcfc5b4, 0x6b5f55],
  flats: [0xddd9ce, 0xd2c9b8, 0xe2dfd8, 0xb9a48c, 0xa3836c, 0xcabba3, 0xd9d2c4, 0xc8beb0],
  office: [0xd6d6d2, 0xc9cbca, 0xb9b4a9, 0xc4c0b6, 0x957361, 0xb39f86, 0xdedcd5, 0xaba69b],
  metal: [0xb4b8b9, 0xa5abac, 0xccccc6, 0xa9b6bd, 0xbdb7a6, 0xa6b0a6, 0xd4d1c8, 0xc0c4c4],
};
/** 種類の番号の順 */
const WALL_KINDS = [WALLS.house, WALLS.flats, WALLS.office, WALLS.metal, WALLS.metal];

export async function buildOutskirts(ctx: BuildContext): Promise<WorldPart> {
  const object = new THREE.Group();
  object.name = 'outskirts';
  if (!ctx.q.outskirts.buildings && !ctx.q.outskirts.trees) return { object };
  let started = false;
  let thin: ((camera: THREE.Camera) => void) | null = null;
  return {
    object,
    update(camera) {
      thin?.(camera);
      if (started) return;
      started = true;
      // タイトルを待たせないよう、最初の 1 枚を描いてから読む
      fill(ctx, object, camera)
        .then((f) => (thin = f))
        .catch((e) => console.warn('遠くの街を読み込めませんでした', e));
    },
  };
}

/** 街と森を組み立てて object に入れ、遠い区画の数を間引く関数を返す */
async function fill(ctx: BuildContext, object: THREE.Group, camera: THREE.Camera) {
  const { renderer, world, q, sunDir } = ctx;
  const full = q.look === 'full';
  const [buf, picture, skins] = await Promise.all([
    fetch('/data/outskirts.bin').then((r) => r.arrayBuffer()),
    loadKTX2('/data/outskirts-trees.ktx2', renderer),
    full ? houseSkins(ctx) : [{ shape: houseShape(), material: houseMaterial() }],
  ]);
  const terrain = object.parent?.getObjectByName('terrain-far') as THREE.Mesh | undefined;
  const height = (x: number, z: number) => world.terrainHeight(x, z);
  const [n, m] = new Uint32Array(buf, 0, 2);
  const houses = houseChunks(buf, 8, n, height);
  const lots = skins.map(({ shape, material }) => ({ material, list: houses.map(({ geometry, center }) => ({ center, geometry: dressed(shape, geometry) })) }));
  const groves = groveChunks(buf, 8 + n * 11 + (n % 2), m, height);

  const shared = { groveMap: { value: picture }, groveSun: { value: sunDir.clone() }, groveGrow: { value: q.outskirts.trees ** -0.3 } };
  const leaf = groveMaterial(shared, q.msaa > 0);
  const chunks: { mesh: THREE.Mesh; geometry: THREE.InstancedBufferGeometry; total: number; reach: number; fade: number }[] = [];
  const add = (list: Chunk[], material: THREE.Material, part: number, fade: number) => {
    for (const { geometry, center } of list) {
      const mesh = new THREE.Mesh(geometry, material);
      mesh.position.copy(center);
      mesh.updateMatrix();
      mesh.matrixAutoUpdate = false;
      chunks.push({ mesh, geometry, total: geometry.instanceCount * part, reach: geometry.boundingSphere!.radius, fade });
    }
  };
  for (const { list, material } of lots) add(list, material, q.outskirts.buildings, 4400);
  add(groves, leaf, q.outskirts.trees, 5500);
  for (const c of chunks) c.geometry.instanceCount = Math.ceil(c.total);

  const root = new THREE.Group();
  root.add(...chunks.map((c) => c.mesh));
  // 影の面は画面の広い範囲を塗るので、medium では描かない
  if (terrain && full) root.add(shadowSheet(renderer, terrain, chunks.map((c) => c.mesh), sunDir));
  // 描くときに引っかからないよう、シェーダーは先に用意しておく（本番と同じく、絵に描く設定で）
  let scene: THREE.Object3D = object;
  while (scene.parent) scene = scene.parent;
  const before = renderer.getRenderTarget();
  const canvas = new THREE.WebGLRenderTarget(1, 1);
  renderer.setRenderTarget(canvas);
  const compiled = renderer.compileAsync(root, camera, scene as THREE.Scene);
  renderer.setRenderTarget(before);
  await compiled;
  canvas.dispose();
  object.add(root);
  return (view: THREE.Camera) => {
    for (const c of chunks) {
      const d = Math.max(0, view.position.distanceTo(c.mesh.position) - c.reach);
      c.geometry.instanceCount = Math.ceil(c.total * THREE.MathUtils.clamp(1.2 - d / c.fade, 0.3, 1));
    }
  };
}

interface Chunk {
  geometry: THREE.InstancedBufferGeometry;
  center: THREE.Vector3;
}

/** 区画ごとに番号を分ける。並び（残したい物が先）はそのまま */
function split(px: Uint16Array, pz: Uint16Array) {
  const lists: number[][] = Array.from({ length: COLS * ROWS }, () => []);
  for (let i = 0; i < px.length; i++) lists[Math.min(ROWS - 1, Math.floor((pz[i] / 65536) * ROWS)) * COLS + Math.min(COLS - 1, Math.floor((px[i] / 65536) * COLS))].push(i);
  return lists.filter((l) => l.length);
}

/** 区画 1 つ分の並べ方。write は i 番目の値を k 番目に書く */
function chunk(shape: THREE.BufferGeometry, list: number[], px: Uint16Array, pz: Uint16Array, height: (x: number, z: number) => number, attrs: [string, boolean, (i: number) => number[]][]): Chunk {
  const at = (v: number, half: number) => (v / 65535) * 2 * half - half;
  const pos = new Float32Array(list.length * 3);
  const box = new THREE.Box3();
  const p = new THREE.Vector3();
  list.forEach((i, k) => {
    p.set(at(px[i], HALF.x), 0, at(pz[i], HALF.z));
    p.y = height(p.x, p.z);
    box.expandByPoint(p);
    p.toArray(pos, k * 3);
  });
  const center = box.getCenter(new THREE.Vector3());
  let reach = 0;
  for (let k = 0; k < pos.length; k += 3) {
    pos[k] -= center.x;
    pos[k + 1] -= center.y;
    pos[k + 2] -= center.z;
    reach = Math.max(reach, Math.hypot(pos[k], pos[k + 1], pos[k + 2]));
  }
  const geometry = new THREE.InstancedBufferGeometry();
  for (const [name, a] of Object.entries(shape.attributes)) geometry.setAttribute(name, a);
  geometry.setIndex(shape.index);
  geometry.instanceCount = list.length;
  geometry.setAttribute('aPos', new THREE.InstancedBufferAttribute(pos, 3));
  for (const [name, normalized, read] of attrs) {
    const data = new Uint8Array(list.length * 4);
    list.forEach((i, k) => data.set(read(i), k * 4));
    geometry.setAttribute(name, new THREE.InstancedBufferAttribute(data, 4, normalized));
  }
  geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), reach + 150);
  geometry.boundingBox = geometry.boundingSphere.getBoundingBox(new THREE.Box3());
  return { geometry, center };
}

/** 並べ方（1 棟ごとの値）はそのままで、1 棟の形だけを取り替えた物 */
function dressed(shape: THREE.BufferGeometry, lots: THREE.InstancedBufferGeometry): THREE.InstancedBufferGeometry {
  const g = new THREE.InstancedBufferGeometry();
  for (const [name, a] of Object.entries({ ...lots.attributes, ...shape.attributes })) g.setAttribute(name, a);
  g.setIndex(shape.index);
  g.instanceCount = lots.instanceCount;
  g.boundingSphere = lots.boundingSphere;
  g.boundingBox = lots.boundingBox;
  return g;
}

/** 明るさの平方根で 1 バイトに詰める（暗い色の段差を細かくする）。シェーダーで 2 乗して戻す */
const packed = (c: THREE.Color) => [c.r, c.g, c.b].map((v) => Math.round(Math.sqrt(v) * 255));

function houseChunks(buf: ArrayBuffer, at: number, n: number, height: (x: number, z: number) => number): Chunk[] {
  const [px, pz, roof] = [0, 1, 2].map((k) => new Uint16Array(buf, at + n * 2 * k, n));
  const [long, deep, turn, tall, kind] = [0, 1, 2, 3, 4].map((k) => new Uint8Array(buf, at + n * (6 + k), n));
  const walls = WALL_KINDS.map((list) => list.map((hex) => packed(new THREE.Color(hex))));
  const c = new THREE.Color();
  const shape = houseShape();
  return split(px, pz).map((list) => chunk(shape, list, px, pz, height, [
    ['aSize', true, (i) => [long[i], deep[i], turn[i], tall[i]]],
    ['aRoof', true, (i) => [...packed(c.setRGB((roof[i] >> 11) / 31, ((roof[i] >> 5) & 63) / 63, (roof[i] & 31) / 31, THREE.SRGBColorSpace)), (kind[i] & 3) * 85]],
    ['aWall', true, (i) => [...walls[(kind[i] >> 2) & 7][kind[i] >> 5], ((kind[i] >> 2) & 7) * 51]],
  ]));
}

/**
 * 壁 4 面と屋根 4 面（part があれば壁か屋根だけ。妻側の三角は、切妻なら壁、寄棟なら屋根なので、どちらにも入れる）。position の x は長い辺の方向（-1..1）、z は奥行き（-1..1、棟は 0）、y は 0 = 足元・1 = 軒・2 = 棟。
 * normal は面の種類（y = 0 は壁、1 は屋根の斜面）と向き
 */
function houseShape(part?: 'wall' | 'roof') {
  const pos: number[] = [];
  const nor: number[] = [];
  const index: number[] = [];
  const face = (n: number[], ...p: number[][]) => {
    const base = pos.length / 3;
    for (const v of p) {
      pos.push(...v);
      nor.push(...n);
    }
    for (let i = 2; i < p.length; i++) index.push(base, base + i - 1, base + i);
  };
  for (const s of [1, -1]) {
    if (part !== 'roof') {
      face([0, 0, s], [-s, 0, s], [s, 0, s], [s, 1, s], [-s, 1, s]);
      face([s, 0, 0], [s, 0, s], [s, 0, -s], [s, 1, -s], [s, 1, s]);
    }
    if (part !== 'wall') face([0, 1, s], [-s, 1, s], [s, 1, s], [s, 2, 0], [-s, 2, 0]);
    face([s, 1, 0], [s, 1, s], [s, 1, -s], [s, 2, 0]);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setIndex(index);
  return g;
}

const HOUSE_PARS = /* glsl */ `
attribute vec3 aPos;
attribute vec4 aSize;
attribute vec4 aRoof;
attribute vec4 aWall;
/** 壁に沿った長さ・地面からの高さ・軒の高さ [m]（屋根は、軒の高さが 0） */
varying vec3 vWall;
flat varying vec4 vTone;`;

const HOUSE_SHAPE = /* glsl */ `
vec4 hSize = 2.0 * exp(aSize * ${Math.log(80).toFixed(5)});
float hKind = floor(aRoof.a * 3.0 + 0.5);
vec2 hHalf = hSize.xy * 0.5;
// 屋根の高さ。切妻と寄棟はおよそ 27 度、工場のゆるい屋根はおよそ 8 度
float hRise = hKind < 0.5 ? 0.0 : min(hHalf.y * (hKind > 2.5 ? 0.14 : 0.5), hSize.w * 0.42);
float hEave = hSize.w - hRise;
float hRidge = hKind > 1.5 && hKind < 2.5 ? max(hHalf.x - hHalf.y, hHalf.x * 0.04) : hHalf.x;
float hTurn = aSize.z * ${((255 / 256) * Math.PI).toFixed(5)};
vec3 hLong = vec3(cos(hTurn), 0.0, sin(hTurn));
vec3 hDeep = vec3(-hLong.z, 0.0, hLong.x);
bool hSlope = normal.y > 0.5 && (abs(normal.z) > 0.5 || hRidge < hHalf.x - 0.01);
// 住宅の屋根は、壁より少し張り出す
float hOver = normal.y > 0.5 && hKind > 0.5 && hKind < 2.5 ? 0.45 : 0.0;
vec3 hAt = vec3(
  position.x * (position.y > 1.5 ? hRidge + (hKind < 1.5 ? hOver : 0.0) : hHalf.x + hOver),
  position.y < 0.5 ? -3.0 : position.y < 1.5 ? hEave - hOver * hRise / hHalf.y : hSize.w,
  position.z * (hHalf.y + hOver));`;

const HOUSE_NORMAL = /* glsl */ `
${HOUSE_SHAPE}
vec3 hN = !hSlope ? vec3(normal.x, 0.0, normal.z) : abs(normal.z) > 0.5 ? normalize(vec3(0.0, hHalf.y, normal.z * hRise)) : normalize(vec3(normal.x * hRise, hHalf.x - hRidge, 0.0));
vec3 objectNormal = hLong * hN.x + vec3(0.0, hN.y, 0.0) + hDeep * hN.z;`;

const HOUSE_VERTEX = /* glsl */ `
vec3 transformed = aPos + hLong * hAt.x + vec3(0.0, hAt.y, 0.0) + hDeep * hAt.z;
vWall = vec3(abs(normal.z) > 0.5 ? hAt.x : hAt.z + 40.0, hAt.y, hSlope ? 0.0 : hSize.w);
vTone = hSlope ? vec4(aRoof.rgb * aRoof.rgb, 0.0) : vec4(aWall.rgb * aWall.rgb, floor(aWall.a * 5.0 + 0.5) + (abs(normal.z) > 0.5 ? 0.0 : 10.0));`;

// 窓。1 画素より細かい並びは、ならした濃さになる（遠くでちらつかない）
const HOUSE_COLOR = /* glsl */ `
diffuseColor.rgb = vTone.rgb;
float hShade = 1.0;
if (vWall.z > 0.0) {
  bool side = vTone.a > 9.5;
  float kind = side ? vTone.a - 10.0 : vTone.a;
  // 階の高さと窓の間隔 [m]、窓の始まりと終わり（割合）
  vec4 a = vec4(2.9, 3.4, 0.0, 0.0);
  vec4 b = vec4(0.30, 0.72, 0.22, 0.72);
  if (kind > 0.5) { a.xy = vec2(2.9, 6.4); b = vec4(0.40, 0.94, 0.04, 0.96); }
  if (kind > 1.5) { a.xy = vec2(3.7, 3.2); b = vec4(0.28, 0.74, 0.08, 0.92); }
  if (kind > 2.5) { a.xy = vec2(6.0, 5.0); b = vec4(0.55, 0.72, 0.10, 0.62); }
  vec2 p = vec2(vWall.y / a.x, vWall.x / a.y);
  vec2 w = max(fwidth(p), 1e-3);
  vec2 on = b.yw - b.xz;
  vec2 hi = p + w * 0.5;
  vec2 lo = p - w * 0.5;
  vec2 window = (floor(hi) * on + clamp(fract(hi) - b.xz, vec2(0.0), on) - floor(lo) * on - clamp(fract(lo) - b.xz, vec2(0.0), on)) / w;
  float glass = window.x * window.y;
  // 集合住宅の妻側・塔・一番上の階の途中は窓が無い
  if (kind > 3.5 || (side && kind > 0.5 && kind < 1.5)) glass = 0.0;
  glass *= step(vWall.y, vWall.z - 0.4);
  // 窓ごとの濃さの違い（カーテンと空の映り込み）。遠くでは平均になる
  float pick = fract(sin(dot(floor(p), vec2(12.9898, 78.233))) * 43758.5453);
  float pane = mix(0.33, pick * pick, 1.0 - smoothstep(0.2, 0.6, max(w.x, w.y)));
  diffuseColor.rgb = mix(diffuseColor.rgb, mix(vec3(0.05, 0.058, 0.068), vec3(0.2, 0.21, 0.22), pane), glass * 0.86);
  // 足元は、まわりの建物や地面で空が隠れて暗い
  hShade = 0.55 + 0.45 * smoothstep(-0.5, 7.0, vWall.y);
}`;

/** 外壁の柄の番号と、1 区画の幅・階の高さ [m] */
const face = (name: FacadeName) => `vec3(${FACADES[name].layer}.0, ${FACADES[name].span.toFixed(2)}, ${FACADES[name].floor.toFixed(2)})`;

/** 1 棟ごとの値から、近景と同じ外壁の材質（facade.ts）が使う値を作る */
const WALL_FEED: Feed = {
  key: 'outskirts',
  pars: /* glsl */ `
attribute vec3 aPos;
attribute vec4 aSize;
attribute vec4 aRoof;
attribute vec4 aWall;
/** 向きと建物の種類から、柄を選ぶ */
vec3 houseFace(float kind, float pick, bool end, vec3 n, vec4 size, float eave) {
  bool front = n.z * 0.95 + n.x * 0.3 > 0.0;
  if (kind < 0.5 || (kind < 1.5 && eave < 7.8)) {
    if (!end && n.z > 0.45) return kind > 0.5 || (size.x > 13.0 && eave > 4.6) ? ${face('apato')} : ${face('houseSouth')};
    return ${face('houseSide')};
  }
  // 高い建物の横の壁には、廊下や階段の小窓が並ぶ。4 棟に 1 棟は窓が無い
  bool windows = size.y > 6.0 && eave > 11.0 && fract(pick * 7.0) > 0.25;
  if (kind < 1.5) return end ? (windows ? ${face('dorm')} : ${face('blank')}) : !front ? ${face('aptCorridor')} : pick < 0.6 ? ${face('aptSolid')} : ${face('aptRail')};
  if (kind < 2.5) {
    if (end && size.y < 13.0) return windows ? ${face('uniPunch')} : ${face('blank')};
    return pick < 0.26 ? ${face('officeGrid')} : pick < 0.36 ? ${face('curtain')} : pick < 0.58 ? ${face('uniPunch')} : pick < 0.8 ? ${face('labWhite')} : ${face('hospital')};
  }
  return kind < 3.5 ? ${face('metal')} : ${face('blank')};
}`,
  normal: HOUSE_NORMAL,
  begin: /* glsl */ `
vec3 transformed = aPos + hLong * hAt.x + vec3(0.0, hAt.y, 0.0) + hDeep * hAt.z;
bool hGable = normal.y > 0.5;
// 寄棟の三角は屋根のほうで描く
if (hGable && hSlope) transformed = aPos;
float hSort = floor(aWall.a * 5.0 + 0.5);
float hSeed = floor(256.0 * fract(sin(dot(aPos.xz, vec2(12.9898, 78.233))) * 43758.5453));
float hPick = fract(hSeed * 0.618034);
bool hEnd = abs(normal.z) < 0.5;
vec3 hFace = houseFace(hSort, hPick, hEnd, objectNormal, hSize, hEave);
bool hHome = hFace.x > ${FACADES.apato.layer - 0.5} && hFace.x < ${FACADES.houseSide.layer}.5;
float hWide = hEnd ? hSize.y : hSize.x;
float hBays = max(1.0, floor(hWide / hFace.y + 0.5));
float hRows = max(1.0, floor(hEave / hFace.z + 0.5));
float hAlong = dot(transformed - aPos, vec3(objectNormal.z, 0.0, -objectNormal.x)) / hWide;
// 家の柄は 2 階ぶんで 1 組
float hRow = hHome && mod(floor(hSeed / 8.0), 2.0) > 0.5 ? 2.0 : 0.0;
vFacade = vec2(mod(hSeed, 4.0) + (hAlong + 0.5) * hBays, hRow + hAt.y / hEave * (hHome ? min(hRows, 2.0) : hRows));
// 妻側の三角には、窓の無い 1 区画を横に伸ばして貼る
if (hGable && hSort < 1.5) vFacade = vec2(3.5 + hAlong * 0.7, 1.05 + (hAt.y - hEave) / hFace.z);
vFacadeInfo = vec4(hFace.x, hSeed, (hKind > 0.5 ? 1.0 : 0.0) + 2.0 * hRow, hSort < 0.5 ? 0.0 : 255.0 * (0.35 + 0.65 * fract(hPick * 7.0)));
vFacadeTint = vec4(min(aWall.rgb * aWall.rgb * (0.88 + 0.22 * fract(hPick * 13.0)), 0.8), hBays / 255.0);
vFacadeTop = hGable ? 0.3 : hEave - hAt.y;
vFacadePos = transformed + modelMatrix[3].xyz;
vFacadeN = objectNormal;`,
};

/** 陸屋根の縁の立ち上がり（パラペット）の高さと幅 [m]。形は作らず、笠木の明るい線と、内側に落ちる影だけを描く */
const LIP = { height: 0.8, width: 0.28 };

const ROOF_FEED: Feed = {
  key: 'outskirts',
  pars: /* glsl */ `
attribute vec3 aPos;
attribute vec4 aSize;
attribute vec4 aRoof;
attribute vec4 aWall;
uniform vec2 houseSlant;
varying vec2 vRoofAt;
/** 建物の半分の大きさ [m]（陸屋根でなければ 0）と、高さ 1 m の物が落とす影の長さ（建物の向きで見た値） */
flat varying vec4 vRoofLip;`,
  normal: HOUSE_NORMAL,
  begin: /* glsl */ `
vec3 transformed = aPos + hLong * hAt.x + vec3(0.0, hAt.y, 0.0) + hDeep * hAt.z;
bool hEnd = abs(normal.z) < 0.5;
if (hEnd && !hSlope) transformed = aPos;
float hSeed = floor(256.0 * fract(sin(dot(aPos.xz, vec2(12.9898, 78.233))) * 43758.5453));
float hPick = fract(hSeed * 0.618034);
bool hFlat = hKind < 0.5;
bool hShed = hKind > 2.5 || floor(aWall.a * 5.0 + 0.5) == 3.0;
vec2 hRun = hHalf + hOver;
vRoofUv = hFlat ? hAt.xz : hEnd ? vec2(hAt.z, (hRun.x - abs(hAt.x)) * length(vec2(hRise, hHalf.x - hRidge)) / max(hHalf.x - hRidge, 0.1)) : vec2(hAt.x, (hRun.y - abs(hAt.z)) * length(vec2(hRise, hHalf.y)) / hHalf.y);
float hSkin = hShed ? ${ROOF.deck}.0 : hFlat ? (hPick < 0.45 ? ${ROOF.sheet}.0 : ${ROOF.concrete}.0) : hPick < 0.3 ? ${ROOF.kawara}.0 : hPick < 0.82 ? ${ROOF.slate}.0 : ${ROOF.metal}.0;
vRoofInfo = vec4(0.0, 0.0, hSeed, hSkin);
vRoofColor = vec4(aRoof.rgb * aRoof.rgb, 0.0);
vRoofPos = transformed + modelMatrix[3].xyz;
vRoofN = objectNormal;
vRoofAt = hAt.xz;
vRoofLip = hFlat && hSize.w > 5.0 ? vec4(hHalf, dot(houseSlant, hLong.xz), dot(houseSlant, hDeep.xz)) : vec4(0.0);`,
  roof: {
    pars: 'varying vec2 vRoofAt;\nflat varying vec4 vRoofLip;',
    color: /* glsl */ `
float tfLip = 1.0;
if (vRoofLip.x > 0.0) {
  vec2 px = max(fwidth(vRoofAt), vec2(0.01));
  vec2 e = vRoofLip.xy - abs(vRoofAt);
  float rim = max(1.0 - smoothstep(-0.5, 0.5, (e.x - ${LIP.width}) / px.x), 1.0 - smoothstep(-0.5, 0.5, (e.y - ${LIP.width}) / px.y));
  // 太陽の側の立ち上がりから、内側へ落ちる影
  vec2 d = vRoofLip.xy - ${LIP.width} - vRoofAt * sign(vRoofLip.zw) - abs(vRoofLip.zw) * ${LIP.height};
  vec2 soft = 0.5 * px + 0.02;
  vec2 dark = 1.0 - smoothstep(-soft, soft, d);
  tfLip = 1.0 - max(dark.x, dark.y) * (1.0 - rim);
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.40, 0.395, 0.38), rim * 0.8);
}`,
    light: 'reflectedLight.directDiffuse *= tfLip;\nreflectedLight.directSpecular *= tfLip;',
  },
};

/** high・ultra の建物。壁と屋根に分け、近景と同じ材質で描く */
async function houseSkins(ctx: BuildContext) {
  const { sunDir } = ctx;
  const none = new THREE.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1);
  none.needsUpdate = true;
  const slant = { value: new THREE.Vector2(sunDir.x / sunDir.y, sunDir.z / sunDir.y) };
  return [
    { shape: houseShape('wall'), material: await wallMaterial(ctx, WALL_FEED) },
    { shape: houseShape('roof'), material: roofMaterial(ctx, { map: { value: none }, uv: { value: new THREE.Vector4() } }, { ...ROOF_FEED, uniforms: { houseSlant: slant } }) },
  ];
}

function houseMaterial(): THREE.Material {
  const mat = new THREE.MeshLambertMaterial();
  mat.onBeforeCompile = (sh) => {
    sh.vertexShader = NO_SHADOW + sh.vertexShader
      .replace('#include <common>', `#include <common>\n${HOUSE_PARS}`)
      .replace('#include <beginnormal_vertex>', HOUSE_NORMAL)
      .replace('#include <begin_vertex>', HOUSE_VERTEX);
    sh.fragmentShader = NO_SHADOW + sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWall;\nflat varying vec4 vTone;')
      .replace('#include <map_fragment>', HOUSE_COLOR)
      .replace('#include <aomap_fragment>', 'reflectedLight.indirectDiffuse *= hShade;');
  };
  mat.customProgramCacheKey = () => 'outskirts-house';
  return mat;
}

function groveChunks(buf: ArrayBuffer, at: number, m: number, height: (x: number, z: number) => number): Chunk[] {
  const [px, pz] = [0, 1].map((k) => new Uint16Array(buf, at + m * 2 * k, m));
  const [r, h, kind, tint] = [0, 1, 2, 3].map((k) => new Uint8Array(buf, at + m * (4 + k), m));
  const quad = new THREE.PlaneGeometry(2, 2);
  return split(px, pz).map((list) => chunk(quad, list, px, pz, height, [['aGrove', false, (i) => [r[i], h[i], kind[i], tint[i]]]]));
}

const GROVE_PARS = /* glsl */ `
attribute vec3 aPos;
/** 半径・高さ（0.1 m）・種類・色むら */
attribute vec4 aGrove;
/** 間引いた分だけ 1 つを広げる */
uniform float groveGrow;
varying vec2 vGroveUv;
flat varying vec3 vGroveTint;`;

const GROVE_VERTEX = /* glsl */ `
float gR = aGrove.x * 0.1 * groveGrow;
float gH = aGrove.y * 0.1;
vec3 gCenter = aPos + vec3(0.0, gH * 0.5, 0.0);
vec3 gEye = cameraPosition - modelMatrix[3].xyz;
float gFar = max(length(gEye - gCenter), 1.0);
vec3 gView = (gEye - gCenter) / gFar;
float gFlat = max(length(gView.xz), 1e-3);
vec3 gRight = vec3(gView.z, 0.0, -gView.x) / gFlat;
vec3 gUp = cross(gView, gRight);
vec3 transformed = gCenter + gRight * position.x * gR * 1.06 + gUp * position.y * length(vec2(gFlat * gH * 0.5, gView.y * gR)) * 1.06;
// 板の下が地面にもぐって切れないよう、見える大きさを変えずに手前へ寄せる
transformed += (gEye - transformed) * min(gR * 0.7 / gFar, 0.5);
// 絵の並び: 横に 8 方位（東から南回り）、縦に見下ろす角度 3・14・32・62 度 × 種類
float gTurn = atan(gView.z, gView.x + (abs(gView.x) + abs(gView.z) < 1e-5 ? 1.0 : 0.0)) * ${(4 / Math.PI).toFixed(6)};
float gJitter = fract(aGrove.x * 0.37 + aGrove.w * 0.61 + aGrove.y * 0.13);
float gDown = gView.y + (gJitter - 0.5) * 0.08;
float gRow = aGrove.z * 4.0 + step(0.148, gDown) + step(0.391, gDown) + step(0.731, gDown);
vGroveUv = (vec2(mod(floor(gTurn + 0.5 + (gJitter - 0.5) * 0.4), 8.0), gRow) + vec2(position.x, -position.y) * 0.495 + 0.5) / vec2(8.0, 12.0);
float gLight = 1.0 + (floor(aGrove.w / 16.0) - 8.0) * 0.04;
float gWarm = (mod(aGrove.w, 16.0) - 8.0) * 0.016;
vGroveTint = vec3(0.71 * (1.0 + gWarm), 0.73, 0.86 * (1.0 - gWarm * 1.4)) * gLight * ${(1 / GAIN).toFixed(5)};`;

/** 絵には日なたと日かげが描いてある。光は標準の計算にまかせ、向きだけ「太陽と空の両方が当たる面」にする */
function groveMaterial(uniforms: Record<string, THREE.IUniform>, smooth: boolean): THREE.Material {
  const mat = new THREE.MeshLambertMaterial({ alphaTest: 0.5 });
  mat.alphaToCoverage = smooth;
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, uniforms);
    sh.vertexShader = NO_SHADOW + sh.vertexShader
      .replace('#include <common>', `#include <common>\n${GROVE_PARS}`)
      .replace('#include <beginnormal_vertex>', 'vec3 objectNormal = vec3(0.0, 1.0, 0.0);')
      .replace('#include <begin_vertex>', GROVE_VERTEX);
    sh.fragmentShader = NO_SHADOW + sh.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform sampler2D groveMap;\nuniform vec3 groveSun;\nvarying vec2 vGroveUv;\nflat varying vec3 vGroveTint;')
      .replace('#include <map_fragment>', 'diffuseColor = texture2D(groveMap, vGroveUv) * vec4(vGroveTint, 1.0);')
      .replace('#include <normal_fragment_maps>', 'normal = normalize((viewMatrix * vec4(groveSun + vec3(0.0, 0.5, 0.0), 0.0)).xyz);');
  };
  mat.customProgramCacheKey = () => 'outskirts-grove';
  return mat;
}

/**
 * 建物と木立の影を、真上から見た 1 枚の絵に 1 回だけ描き、遠景の地面とまったく同じ三角形に貼って色に掛ける。
 * 地面の材質は変えないので、写真が差し替わってもそのまま効く
 */
function shadowSheet(renderer: THREE.WebGLRenderer, terrain: THREE.Mesh, casters: THREE.Mesh[], sun: THREE.Vector3): THREE.Mesh {
  const target = new THREE.WebGLRenderTarget(4096, 4096, { format: THREE.RedFormat, depthBuffer: false, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, anisotropy: 4 });
  const uniforms = { slant: { value: new THREE.Vector2(-sun.x / sun.y, -sun.z / sun.y) } };
  const place = `gl_Position = vec4((modelMatrix * vec4(p, 1.0)).xz / vec2(${HALF.x}.0, ${HALF.z}.0), 0.0, 1.0);`;
  const flat = { uniforms, side: THREE.DoubleSide, depthTest: false, blending: THREE.CustomBlending, blendEquation: THREE.MaxEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor } as const;
  const house = new THREE.ShaderMaterial({
    ...flat,
    vertexShader: `uniform vec2 slant;\n${HOUSE_PARS}\nvoid main() {\n${HOUSE_SHAPE}\nvec3 p = aPos + hLong * hAt.x + hDeep * hAt.z;\np.xz += slant * max(hAt.y, 0.0);\n${place} }`,
    fragmentShader: 'void main() { gl_FragColor = vec4(1.0); }',
  });
  // 木立の影は、足元から影の先までを覆う、ふちのぼけた長丸
  const grove = new THREE.ShaderMaterial({
    ...flat,
    vertexShader: `uniform vec2 slant;\nattribute vec3 aPos;\nattribute vec4 aGrove;\nvarying vec2 vAt;\nvoid main() {\nvec2 way = slant * aGrove.y * 0.075;\nfloat r = aGrove.x * 0.1;\nfloat l = length(way) * 0.5 + r;\nvec2 t = normalize(way);\nvec3 p = aPos;\np.xz += way * 0.5 + t * position.x * l + vec2(-t.y, t.x) * position.y * r;\nvAt = position.xy;\n${place} }`,
    fragmentShader: 'varying vec2 vAt; void main() { gl_FragColor = vec4(1.0 - smoothstep(0.55, 1.0, length(vAt))); }',
  });
  const stage = new THREE.Scene();
  for (const c of casters) {
    const mesh = new THREE.Mesh(c.geometry, c.geometry.hasAttribute('aGrove') ? grove : house);
    mesh.position.copy(c.position);
    mesh.frustumCulled = false;
    stage.add(mesh);
  }
  const before = renderer.getRenderTarget();
  const color = renderer.getClearColor(new THREE.Color());
  const alpha = renderer.getClearAlpha();
  renderer.setClearColor(0x000000, 0);
  renderer.setRenderTarget(target);
  renderer.clear();
  renderer.render(stage, new THREE.Camera());
  renderer.setRenderTarget(before);
  renderer.setClearColor(color, alpha);
  house.dispose();
  grove.dispose();

  const source = terrain.geometry;
  const p = source.getAttribute('position').array;
  const all = source.index!.array;
  const index: number[] = [];
  for (let i = 0; i < all.length; i += 3) {
    const [a, b, c] = [all[i] * 3, all[i + 1] * 3, all[i + 2] * 3];
    if (Math.min(Math.abs(p[a]), Math.abs(p[b]), Math.abs(p[c])) < HALF.x && Math.min(Math.abs(p[a + 2]), Math.abs(p[b + 2]), Math.abs(p[c + 2])) < HALF.z) index.push(all[i], all[i + 1], all[i + 2]);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', source.getAttribute('position'));
  geometry.setIndex(index);
  geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 30, 0), Math.hypot(HALF.x, HALF.z));
  const material = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
    // 色には掛け算し、透明度の欄（太陽が直接照らした割合）は「日が当たっていない」の値へ寄せる
    blending: THREE.CustomBlending,
    blendSrc: THREE.ZeroFactor,
    blendDst: THREE.SrcColorFactor,
    blendSrcAlpha: THREE.OneFactor,
    blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
    uniforms: { sheet: { value: target.texture } },
    vertexShader: `varying vec2 vAt; void main() { vAt = position.xz / vec2(${HALF.x * 2}.0, ${HALF.z * 2}.0) + 0.5; gl_Position = projectionMatrix * (modelViewMatrix * vec4(position, 1.0)); }`,
    fragmentShader: /* glsl */ `
      uniform sampler2D sheet;
      varying vec2 vAt;
      void main() {
        vec2 e = min(vAt, 1.0 - vAt);
        float s = texture2D(sheet, vAt).r * smoothstep(0.0, 0.01, min(e.x, e.y));
        gl_FragColor = vec4(mix(vec3(1.0), vec3(0.24, 0.29, 0.38), s), s * 0.93);
      }`,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'outskirts-shadow';
  mesh.renderOrder = -0.4;
  mesh.matrixAutoUpdate = false;
  return mesh;
}
