// 木。航空写真から拾った 1 本ずつの位置（trees.bin）に、いろいろな向きから描いておいた本物らしい木の絵を立てる。
// 太陽の向きは固定なので、日なた・日かげ・葉の透けまで絵に焼き込んである（scripts/data/trees/bake.py）。
// 絵は「単位の球」に入った木を 8 × 8 の向きから見たもの。見る向きに近い 3 枚を奥行きで補正しながら混ぜる。
// すぐ近くは葉の束を貼った立体の木に、遠くの林は数本をまとめた 1 枚の絵に入れ替える。
import * as THREE from 'three';
import type { World } from '../sim/world';
import { loadKTX2, loadSized } from './ktx2';
import type { BuildContext, WorldPart } from './part';
import { loadTexture, rng } from './textures';

/**
 * 木の絵。並びは scripts/data/trees/bake.py、値は atlas.py が書き出したもの。
 * crown = 単位の球の中での樹冠の半径、tall = 縦に使う割合
 */
const MODELS = [
  { name: 'kusu', crown: 0.753, tall: 1 },
  { name: 'kashi', crown: 0.759, tall: 1 },
  { name: 'konara', crown: 0.755, tall: 1 },
  { name: 'keyaki', crown: 0.754, tall: 1 },
  { name: 'sakura', crown: 0.789, tall: 0.8 },
  { name: 'icho', crown: 0.748, tall: 1 },
  { name: 'matsu', crown: 0.752, tall: 1 },
  { name: 'sugi', crown: 0.721, tall: 1 },
  { name: 'hinoki', crown: 0.750, tall: 1 },
  { name: 'take', crown: 0.758, tall: 1 },
  { name: 'yabu', crown: 0.759, tall: 1 },
  { name: 'kabu', crown: 0.749, tall: 1 },
  { name: 'karikomi', crown: 0.762, tall: 0.62 },
  { name: 'mori', crown: 0.815, tall: 0.66 },
  { name: 'mori-sugi', crown: 0.768, tall: 0.66 },
] as const;
type ModelName = (typeof MODELS)[number]['name'];
const MODEL = Object.fromEntries(MODELS.map((m, i) => [m.name, i])) as Record<ModelName, number>;
/** 絵の番号に足す印。鏡映し、遠くで消える木（まとめた絵に入れ替わる林の木と、低木）、まとめた絵 */
const FLIP = 16;
const FADES = 32;
const CLUMP = 64;
/** 絵を書いたときの明るさの倍率（atlas.py の GAIN） */
const GAIN = 4.5;
const GRID = 8;
/** 木全体の色の補正。実際の樹冠の反射率（緑で 0.06 ほど）に合わせる */
const CANOPY = [0.84, 0.85, 0.95];
/** 立体の木と板の絵が入れ替わる時間 [秒] */
const SWAP = 0.3;

/** low の木の絵（lite.webp）の樹冠の半径と、trees.bin の種類ごとに使う絵 */
const LITE_CROWN = [0.759, 0.766, 0.764, 0.758, 0.76, 0.752, 0.721, 0.776];
const KINDS = [[0, 1, 2], [3, 4], [5], [6], [7, 0, 2], [7]];
/** low 用の絵の向き。横から 7 方向と、真上 */
const LITE_CELLS = [[7, 4], [6, 6], [4, 7], [1, 6], [0, 3], [1, 1], [4, 0], [4, 4]];
/** low では光の計算をしないので、日光の強さと色をここで掛ける */
const LITE_LIGHT = 'vec3(0.112, 0.107, 0.088)';
/** low では鏡映しの面を決めるだけなので、太陽の向きは決め打ちでよい */
const LITE_SUN = new THREE.Vector3(-0.745, 0.537, 0.394);
/** 描画をまとめる区画の広さ [m] */
const CELL = 800;

interface Trees {
  n: number;
  x: Float32Array;
  y: Float32Array;
  z: Float32Array;
  h: Float32Array;
  r: Float32Array;
  /** trees.bin の種類 */
  kind: Uint8Array;
  /** 絵の番号（low では鏡映しに 8 を足す。ほかの段では FLIP などの印を足す） */
  model: Uint8Array;
  /** まわりの木や建物の影に入る高さ（木の高さに対する割合） */
  shade: Float32Array;
  /** まわりがどれだけ木か（0..1）。空の光の届きにくさに使う */
  crowd: Float32Array;
  tint: Float32Array;
}

export async function buildTrees(ctx: BuildContext): Promise<WorldPart> {
  const trees = await loadTrees(ctx);
  if (ctx.q.look === 'basic') return liteTrees(ctx, trees);
  shadeByNeighbours(ctx.world, trees, ctx.sunDir);
  castSpecies(trees);
  return bakedTrees(ctx, trees);
}

const emptyTrees = (n: number): Trees => {
  const f = () => new Float32Array(n);
  return { n, x: f(), y: f(), z: f(), h: f(), r: f(), kind: new Uint8Array(n), model: new Uint8Array(n), shade: f(), crowd: f(), tint: new Float32Array(n * 3) };
};

let file: Promise<ArrayBuffer> | null = null;
async function readTrees(): Promise<ArrayBuffer> {
  const res = await fetch('/data/trees.bin');
  if (!res.ok) throw new Error(`trees.bin: ${res.status}`);
  return res.arrayBuffer();
}
/** 木の位置と大きさ（池に映る木立の形にも使う）。失敗したら 1 回だけ読み直す */
export const treesFile = () => (file ??= readTrees().catch(readTrees));

async function loadTrees({ world, q, photo }: BuildContext): Promise<Trees> {
  const buf = await treesFile();
  const total = new DataView(buf).getUint32(0, true);
  const px = new Uint16Array(buf, 4, total);
  const pz = new Uint16Array(buf, 4 + total * 2, total);
  const bytes = (i: number) => new Uint8Array(buf, 4 + total * (4 + i), total);
  const [ph, pr, pk, pt] = [0, 1, 2, 3].map(bytes);
  const b = world.data.near;
  const rand = rng(7);
  // 少ない本数で描く段は、大きい木から選ぶ
  let picked = Array.from({ length: total }, (_, i) => i);
  if (total > q.trees.max) {
    const score = picked.map((i) => pr[i] * (0.6 + rand() * 0.8));
    picked = picked.sort((i, j) => score[j] - score[i]).slice(0, q.trees.max).sort((i, j) => i - j);
  }
  const n = picked.length;
  // 間引いた分だけ 1 本を広げ、森にすき間を作らない
  const spread = n < total ? 1.2 : 1;
  const t = emptyTrees(n);
  const c = new THREE.Color();
  const lums = new Float32Array(n);
  picked.forEach((s, i) => {
    t.x[i] = b.minX + (px[s] / 65535) * (b.maxX - b.minX);
    t.z[i] = b.minZ + (pz[s] / 65535) * (b.maxZ - b.minZ);
    t.y[i] = world.terrainHeight(t.x[i], t.z[i]);
    t.h[i] = ph[s] / 10;
    t.r[i] = pr[s] * 0.05 * spread;
    t.kind[i] = pk[s];
    const set = KINDS[pk[s]] ?? KINDS[0];
    t.model[i] = set[Math.floor(rand() * set.length)] + (rand() < 0.5 ? 8 : 0);
    // 写真のその場所の色に寄せる。明るさと黄みは 1 本ずつの値（色むら）でも変える
    photo.colorAt(t.x[i], t.z[i]).getRGB(c);
    lums[i] = c.r * 0.3 + c.g * 0.59 + c.b * 0.11;
    const light = 1 + ((pt[s] >> 4) - 8) * 0.045 + (rand() - 0.5) * 0.12;
    const warm = ((pt[s] & 15) - 8) * 0.018 + (rand() - 0.5) * 0.08;
    t.tint.set([CANOPY[0] * light * (1 + warm), CANOPY[1] * light, CANOPY[2] * light * (1 - warm * 1.4)], i * 3);
  });
  const mid = Float32Array.from(lums).sort()[n >> 1] || 0.08;
  for (let i = 0; i < n; i++) {
    const k = THREE.MathUtils.clamp((lums[i] / mid) ** 0.45, 0.75, 1.3);
    for (let a = 0; a < 3; a++) t.tint[i * 3 + a] = THREE.MathUtils.clamp(t.tint[i * 3 + a] * k, 0.4, 1.9);
  }
  return t;
}

/** 場所でゆるやかに変わるむら（0..1）。size はむらの大きさ [m] */
function patch(x: number, z: number, size: number, seed: number) {
  const i = Math.floor(x / size);
  const j = Math.floor(z / size);
  const at = (a: number, b: number) => {
    const v = Math.sin(a * 127.1 + b * 311.7 + seed * 74.7) * 43758.5453;
    return v - Math.floor(v);
  };
  const ease = (v: number) => v * v * (3 - 2 * v);
  const u = ease(x / size - i);
  const w = ease(z / size - j);
  return (at(i, j) * (1 - u) + at(i + 1, j) * u) * (1 - w) + (at(i, j + 1) * (1 - u) + at(i + 1, j + 1) * u) * w;
}

/** trees.bin の大まかな種類と、まわりの込みぐあい・縦横の比から、1 本ずつの木の種類と色のくせを決める */
function castSpecies(t: Trees) {
  const rand = rng(29);
  for (let i = 0; i < t.n; i++) {
    const [x, z, slim, crowd, u] = [t.x[i], t.z[i], t.h[i] / t.r[i], t.crowd[i], rand()];
    // 同じ種類の木は、かたまって生える
    const near = patch(x, z, 95, 1) * 0.65 + rand() * 0.35;
    const row = patch(x, z, 48, 2) * 0.85 + rand() * 0.15;
    let m: ModelName;
    if (t.kind[i] === 5) m = row < 0.5 ? 'karikomi' : 'kabu';
    else if (t.kind[i] === 4) m = row < 0.3 ? 'icho' : row < 0.46 ? 'kashi' : row < 0.6 ? 'keyaki' : slim < 3.7 && row < 0.78 ? 'sakura' : 'kabu';
    else if (t.kind[i] === 3) m = patch(x, z, 130, 3) * 0.85 + u * 0.15 < 0.55 ? 'sugi' : 'hinoki';
    else if (t.kind[i] === 2) m = u < 0.8 ? 'matsu' : 'konara';
    else if (crowd > 0.4 && patch(x, z, 62, 4) > 0.8) m = 'take';
    // 林の縁は、つる草や低い枝が地面まで覆う
    else if (crowd > 0.2 && crowd < 0.8 && u < 0.5) m = 'yabu';
    else if (t.kind[i] === 1) m = slim < 3.3 && u < 0.8 ? 'sakura' : near < 0.5 ? 'keyaki' : near < 0.72 ? 'konara' : 'kusu';
    else m = near < 0.4 ? 'kusu' : near < 0.58 ? 'kashi' : near < 0.8 ? 'konara' : 'keyaki';
    t.model[i] = MODEL[m] + (rand() < 0.5 ? FLIP : 0);
    // くすみ。サクラは夏の終わりから葉が傷み、少し黄ばむ
    const dull = rand() * 0.22 + (m === 'sakura' ? 0.12 : 0);
    const warm = m === 'sakura' ? rand() * 0.22 : 0;
    const light = 0.9 + patch(x, z, 60, 5) * 0.2;
    const k = i * 3;
    const grey = t.tint[k] * 0.3 + t.tint[k + 1] * 0.7;
    t.tint[k] = (t.tint[k] * (1 + warm) + (grey * 1.12 - t.tint[k]) * dull) * light;
    t.tint[k + 1] = (t.tint[k + 1] + (grey * 0.96 - t.tint[k + 1]) * dull) * light;
    t.tint[k + 2] = (t.tint[k + 2] * (1 - warm) + (grey * 1.2 - t.tint[k + 2]) * dull) * light;
  }
}

/** 遠くで使う林のまとまりを作る。込んだ所の木を半径 12 m までの組に分け、組にならない木は 1 本ずつのまま残す。fall は、影が 1 m 進むごとに下がる高さ */
function gather(t: Trees, fall: number) {
  const REACH = 9.5;
  const rand = rng(41);
  const key = (x: number, z: number) => Math.floor(x / REACH + 1000) * 4096 + Math.floor(z / REACH + 1000);
  const grid = new Map<number, number[]>();
  const wood: number[] = [];
  const solo: number[] = [];
  const members: number[] = [];
  for (let i = 0; i < t.n; i++) {
    if (t.kind[i] === 5) members.push(i);
    else if (t.crowd[i] < 0.6 || t.kind[i] === 4) solo.push(i);
    else {
      wood.push(i);
      const k = key(t.x[i], t.z[i]);
      const g = grid.get(k);
      if (g) g.push(i);
      else grid.set(k, [i]);
    }
  }
  // 並びに目が出ないよう、でたらめな順に組を作る
  for (let i = wood.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [wood[i], wood[j]] = [wood[j], wood[i]];
  }
  const taken = new Uint8Array(t.n);
  const sets: number[][] = [];
  for (const i of wood) {
    if (taken[i]) continue;
    const set: number[] = [];
    for (let a = -1; a <= 1; a++) {
      for (let b = -1; b <= 1; b++) {
        for (const j of grid.get(key(t.x[i] + a * REACH, t.z[i] + b * REACH)) ?? []) {
          if (!taken[j] && Math.hypot(t.x[j] - t.x[i], t.z[j] - t.z[i]) < REACH) set.push(j);
        }
      }
    }
    for (const j of set) taken[j] = 1;
    if (set.length < 3) solo.push(...set);
    else {
      sets.push(set);
      members.push(...set);
    }
  }
  for (const i of members) t.model[i] += FADES;
  const c = emptyTrees(sets.length);
  sets.forEach((set, k) => {
    let area = 0;
    let conifers = 0;
    for (const i of set) {
      const w = t.r[i] ** 2;
      area += w;
      if (t.kind[i] === 2 || t.kind[i] === 3) conifers += w;
      for (const f of ['x', 'y', 'z', 'shade', 'crowd'] as const) c[f][k] += t[f][i] * w;
      for (let a = 0; a < 3; a++) c.tint[k * 3 + a] += t.tint[i * 3 + a] * w;
      c.h[k] = Math.max(c.h[k], t.h[i]);
    }
    for (const f of ['x', 'y', 'z', 'shade', 'crowd'] as const) c[f][k] /= area;
    for (let a = 0; a < 3; a++) c.tint[k * 3 + a] /= area;
    for (const i of set) c.r[k] = Math.max(c.r[k], Math.min(12.7, Math.hypot(t.x[i] - c.x[k], t.z[i] - c.z[k]) + t.r[i]));
    // 中の木どうしの影は絵に入っているので、隣の影が届くのは太陽側の縁だけ
    c.shade[k] = THREE.MathUtils.clamp(c.shade[k] - (c.r[k] * fall) / c.h[k], -1, 2);
    c.model[k] = (conifers > area / 2 ? MODEL['mori-sugi'] : MODEL.mori) + (rand() < 0.5 ? FLIP : 0) + CLUMP;
  });
  return { solo, members, clumps: c };
}

/**
 * まわりの木と建物の影が、それぞれの木のどの高さまで届くかを 1 回だけ計算しておく（影の地図は使わない）。
 * 建物と樹冠の高さを 3 m の升目に書き、太陽の側から順に「影の高さ」を送っていく
 */
function shadeByNeighbours(world: World, t: Trees, sun: THREE.Vector3) {
  const S = 3;
  const b = world.data.near;
  const W = Math.ceil((b.maxX - b.minX) / S);
  const H = Math.ceil((b.maxZ - b.minZ) / S);
  const top = new Float32Array(W * H).fill(-1e3);
  const wood = new Float32Array(W * H);
  for (const o of world.obstacles) {
    if (o.kind !== 'building') continue;
    for (let j = Math.max(0, Math.floor((o.minZ - b.minZ) / S)); j <= Math.min(H - 1, (o.maxZ - b.minZ) / S); j++) {
      for (let i = Math.max(0, Math.floor((o.minX - b.minX) / S)); i <= Math.min(W - 1, (o.maxX - b.minX) / S); i++) {
        if (inside(b.minX + (i + 0.5) * S, b.minZ + (j + 0.5) * S, o.poly)) top[j * W + i] = Math.max(top[j * W + i], o.top);
      }
    }
  }
  for (let k = 0; k < t.n; k++) {
    const r = t.r[k];
    for (let j = Math.max(0, Math.floor((t.z[k] - r - b.minZ) / S)); j <= Math.min(H - 1, (t.z[k] + r - b.minZ) / S); j++) {
      for (let i = Math.max(0, Math.floor((t.x[k] - r - b.minX) / S)); i <= Math.min(W - 1, (t.x[k] + r - b.minX) / S); i++) {
        const d = Math.hypot(b.minX + (i + 0.5) * S - t.x[k], b.minZ + (j + 0.5) * S - t.z[k]) / r;
        if (d > 1) continue;
        const c = j * W + i;
        top[c] = Math.max(top[c], t.y[k] + t.h[k] * (0.5 + 0.46 * Math.sqrt(1 - d * d)));
        wood[c] = 1;
      }
    }
  }
  const flat = Math.hypot(sun.x, sun.z) || 1;
  const fall = sun.y / flat;
  // 太陽は西南西。x の 1 列ごとに、太陽の側の列から影の高さを受け取る
  const slope = sun.z / Math.max(0.2, Math.abs(sun.x));
  const from = sun.x < 0 ? -1 : 1;
  const drop = Math.hypot(1, slope) * S * fall;
  const dark = new Float32Array(W * H).fill(-1e3);
  for (let a = 1; a < W; a++) {
    const i = from < 0 ? a : W - 1 - a;
    for (let j = 0; j < H; j++) {
      const s = j + slope;
      const j0 = Math.floor(s);
      const u = s - j0;
      let v = -1e3;
      for (const [jj, w] of [[j0, 1 - u], [j0 + 1, u]] as const) {
        if (jj < 0 || jj >= H || w < 0.25) continue;
        const c = jj * W + i + from;
        v = Math.max(v, top[c], dark[c]);
      }
      dark[j * W + i] = v - drop;
    }
  }
  const at = (g: Float32Array, x: number, z: number) => g[Math.min(H - 1, Math.max(0, Math.floor((z - b.minZ) / S))) * W + Math.min(W - 1, Math.max(0, Math.floor((x - b.minX) / S)))];
  for (let k = 0; k < t.n; k++) {
    // 自分の樹冠の外（太陽の側）で受け取った影が、自分の中心に届く高さ
    const d = t.r[k] + S;
    const x = t.x[k] + (sun.x / flat) * d;
    const z = t.z[k] + (sun.z / flat) * d;
    t.shade[k] = THREE.MathUtils.clamp((Math.max(at(dark, x, z), at(top, x, z)) - d * fall - t.y[k]) / t.h[k], -1, 2);
    let near = 0;
    for (let a = 0; a < 8; a++) near += at(wood, t.x[k] + Math.cos((a * Math.PI) / 4) * (t.r[k] + 5), t.z[k] + Math.sin((a * Math.PI) / 4) * (t.r[k] + 5));
    t.crowd[k] = near / 8;
  }
}

function inside(x: number, z: number, poly: [number, number][]) {
  let hit = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, zi] = poly[i];
    const [xj, zj] = poly[j];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) hit = !hit;
  }
  return hit;
}

/** シェーダーに渡す 1 本分の値。高さ（0.1 m）・樹冠の半径（0.05 m）・絵の番号・影の高さ */
const infoOf = (t: Trees, i: number) => [Math.round(t.h[i] * 10), Math.min(255, Math.round(t.r[i] / 0.05)), t.model[i], Math.round((t.shade[i] + 1) * 85)];
/** 色（1 が 127）と、まわりの込みぐあい */
const tintOf = (t: Trees, i: number) => [t.tint[i * 3] * 127, t.tint[i * 3 + 1] * 127, t.tint[i * 3 + 2] * 127, t.crowd[i] * 255];

/** 区画ごとに、木を並べたジオメトリを作る。1 本は八角形の板 1 枚（四角より 2 割せまく、重ね塗りが減る） */
function cells(t: Trees, size = CELL, list = Array.from({ length: t.n }, (_, i) => i)) {
  const groups = new Map<number, number[]>();
  for (const i of list) {
    const k = Math.floor(t.x[i] / size + 100) * 1000 + Math.floor(t.z[i] / size + 100);
    const g = groups.get(k);
    if (g) g.push(i);
    else groups.set(k, [i]);
  }
  const s = Math.tan(Math.PI / 8);
  const corner = new THREE.Float32BufferAttribute([1, s, 0, s, 1, 1, -s, 1, 1, -1, s, 0, -1, -s, 0, -s, -1, 1, s, -1, 1, 1, -s, 0], 3);
  return [...groups.values()].map((list) => {
    const center = new THREE.Vector3();
    for (const i of list) center.add(new THREE.Vector3(t.x[i], t.y[i], t.z[i]));
    center.divideScalar(list.length);
    const pos = new Float32Array(list.length * 3);
    const info = new Uint8Array(list.length * 4);
    const tint = new Uint8Array(list.length * 4);
    let reach = 0;
    list.forEach((i, k) => {
      pos.set([t.x[i] - center.x, t.y[i] - center.y, t.z[i] - center.z], k * 3);
      info.set(infoOf(t, i), k * 4);
      tint.set(tintOf(t, i), k * 4);
      reach = Math.max(reach, Math.hypot(pos[k * 3], pos[k * 3 + 1], pos[k * 3 + 2]) + t.h[i] + t.r[i]);
    });
    const geometry = new THREE.InstancedBufferGeometry();
    geometry.instanceCount = list.length;
    geometry.setAttribute('position', corner);
    geometry.setIndex([0, 1, 2, 0, 2, 3, 0, 3, 4, 0, 4, 5, 0, 5, 6, 0, 6, 7]);
    geometry.setAttribute('aPos', new THREE.InstancedBufferAttribute(pos, 3));
    geometry.setAttribute('aInfo', new THREE.InstancedBufferAttribute(info, 4));
    geometry.setAttribute('aTint', new THREE.InstancedBufferAttribute(tint, 4, true));
    geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), reach);
    geometry.boundingBox = geometry.boundingSphere.getBoundingBox(new THREE.Box3());
    return { geometry, center, sort: sorter(geometry, reach) };
  });
}

/** 区画の中の木を、カメラに近い順へ並べ直す関数を作る（手前から描けば、奥の隠れる木を塗らずに済む） */
function sorter(g: THREE.InstancedBufferGeometry, reach: number) {
  const n = g.instanceCount;
  const attrs = ['aPos', 'aInfo', 'aTint'].map((k) => g.getAttribute(k) as THREE.InstancedBufferAttribute);
  const words = attrs.map((a) => new Uint32Array(a.array.buffer));
  const source = words.map((w) => w.slice());
  const pos = new Float32Array(source[0].buffer);
  const bin = new Uint16Array(n);
  const last = new THREE.Vector3(Infinity, 0, 0);
  /** eye = 区画の中心から見たカメラの位置。並べ直したら true */
  return (eye: THREE.Vector3) => {
    const far = eye.length();
    if (last.distanceTo(eye) < 12 + Math.max(0, far - reach) * 0.15) return false;
    last.copy(eye);
    const from = Math.max(0, far - reach);
    const k = 511 / (far + reach - from);
    const start = new Uint32Array(513);
    for (let i = 0; i < n; i++) {
      bin[i] = (Math.hypot(pos[i * 3] - eye.x, pos[i * 3 + 1] - eye.y, pos[i * 3 + 2] - eye.z) - from) * k;
      start[bin[i] + 1]++;
    }
    for (let i = 0; i < 512; i++) start[i + 1] += start[i];
    for (let i = 0; i < n; i++) {
      const o = start[bin[i]]++;
      words[0].set(source[0].subarray(i * 3, i * 3 + 3), o * 3);
      words[1][o] = source[1][i];
      words[2][o] = source[2][i];
    }
    for (const a of attrs) a.needsUpdate = true;
    return true;
  };
}

// 升目の番号 → 見る向き。scripts/data/trees/bake.py の oct_dir と同じ式
const PROJECT = /* glsl */ `
vec3 treeCellDir(vec2 cell) {
  vec2 p = (cell + 0.5) / ${GRID}.0 * 2.0 - 1.0;
  vec2 d = vec2(p.x + p.y, p.x - p.y) * 0.5;
  return normalize(vec3(d.x, 1.0 - abs(d.x) - abs(d.y), d.y));
}

// 板の上の点 p を、向き cell の絵の上の場所（xy）と、奥行き 1 あたりのずれ（zw）にする
vec4 treeProject(vec2 cell, vec3 p, vec3 ray) {
  vec3 e = treeCellDir(cell);
  vec3 right = normalize(vec3(e.z, 0.0, -e.x));
  vec3 up = cross(e, right);
  float k = 1.0 / max(dot(ray, e), 0.25);
  vec3 q = p - ray * dot(p, e) * k;
  return vec4(dot(q, right), dot(q, up), dot(ray, right) * k, dot(ray, up) * k);
}
`;

const VERTEX_PARS = /* glsl */ `
attribute vec3 aPos;
attribute vec4 aInfo;
attribute vec4 aTint;
uniform vec3 treeSunDir;
/** 樹冠の半径と、縦に使う割合 */
const vec2 SHAPE[${MODELS.length}] = vec2[](${MODELS.map((m) => `vec2(${m.crown.toFixed(3)}, ${m.tall.toFixed(3)})`).join(', ')});
// 立体の木は光を頂点で借りるので、絵の位置を画素へ渡さない。渡せる数の上限（15）が低いスマホでも動くようにする
#ifdef TREE_MESH
#define TREE_PASS
#define TREE_FLAT
#else
#define TREE_PASS varying
#define TREE_FLAT flat varying
#endif
TREE_PASS vec4 vViewA;
TREE_FLAT vec2 vCellA;
#ifdef TREE_BLEND
TREE_PASS vec4 vViewB;
TREE_PASS vec4 vViewC;
TREE_FLAT vec4 vCellBC;
TREE_FLAT vec3 vWeight;
#endif
TREE_FLAT float vLayer;
flat varying vec4 vTint;
/** x = 影の境目からの高さ [m]、y = 地面からの高さの割合、z = 奥行きで x がどれだけ変わるか */
varying vec3 vLit;
varying vec3 vRound;
/** この距離 [m] より遠い木は、ほぼ 1 枚の絵だけで描く */
uniform float treeBlend;
/** 林の木を、数本まとめた絵に入れ替える距離 [m]（0 なら入れ替えない） */
uniform float treeFarAt;
/** 立体の木を置く範囲。前の中心（xyz）と、いまの中心（xyz）と広さ [m]（0 なら置かない）。treeSwap は、いまの範囲へ移る途中の割合 */
uniform vec3 treeWas;
uniform vec4 treeNow;
uniform float treeSwap;
#ifdef TREE_MESH
attribute vec2 leafUv;
/** 葉の束の板の大きさ（木の高さの半分を 1 とした、一辺の半分）と、枚数 */
uniform vec2 treeCard[${MODELS.length}];
uniform float treeTime;
uniform sampler2DArray treeSunMap;
uniform sampler2DArray treeSkyMap;
varying vec3 vLeaf;
varying vec3 vSun;
varying vec3 vSky;
#else
/** 絵の向きごとの輪郭（八角形）。横に 64 の向き、縦に木の種類ごとの 2 行（上下左右と、四隅） */
uniform sampler2D treeHull;
#endif
${PROJECT}
vec2 treeTurn(vec2 p, vec2 t) {
  return vec2(p.x * t.x - p.y * t.y, p.x * t.y + p.y * t.x);
}

#ifdef TREE_MESH
vec3 treeAt(vec2 cell, vec2 p) {
  return vec3((cell + clamp(p * vec2(1.0, -1.0) * ${(0.5 / 1.04).toFixed(5)} + 0.5, 0.05, 0.95)) / ${GRID}.0, mod(aInfo.z, 16.0));
}
void treeBorrow(vec2 cell, vec2 p, vec3 at, float w, inout float behind) {
  vec3 uv = treeAt(cell, p);
  vec4 sky = textureLod(treeSkyMap, uv, 1.5);
  behind += (sky.a * 2.0 - 1.0 - dot(at, treeCellDir(cell))) * w;
  vSky += sky.rgb * w;
  vSun += textureLod(treeSunMap, uv, 2.0).rgb * w;
}
#endif
`;

const BEGIN_VERTEX = /* glsl */ `
  float treeModel = mod(aInfo.z, 16.0);
  vec2 treeShape = SHAPE[int(treeModel)];
  float treeH = aInfo.x * 0.1;
  // 遠くの林は、まとめた絵が先に育ってから、1 本ずつの木が縮んで消える
  float treeKeep = 1.0;
#ifndef TREE_SHADOW
  if (treeFarAt > 0.0 && aInfo.z > ${FADES - 0.5}) {
    float k = distance(cameraPosition, modelMatrix[3].xyz + aPos) / treeFarAt;
    treeKeep = aInfo.z > ${CLUMP - 0.5} ? smoothstep(0.88, 0.98, k) : 1.0 - smoothstep(0.98, 1.1, k);
  }
#endif
  treeH *= max(treeKeep, 0.01);
  vec3 treeScale = vec3(aInfo.y * 0.05 / treeShape.x * max(treeKeep, 0.01));
  treeScale.y = treeH * 0.5 / treeShape.y;
  vec3 treeCenter = aPos + vec3(0.0, treeH * 0.5, 0.0);
  // 木が単位の球になる空間で考える
#ifdef TREE_SHADOW
  vec3 treeEye = treeSunDir * 1e4 / treeScale;
#else
  vec3 treeEye = (cameraPosition - modelMatrix[3].xyz - treeCenter) / treeScale;
#endif
  float treeFar = max(length(treeEye), 1.05);
  vec3 treeView = treeEye / treeFar;
  // 同じ絵が並んで見えないよう、1 本ずつ向きを少し（26 度まで）回す。鏡映しは、太陽の向きを含む縦の面で裏返す（光の当たり方はほとんど変わらない）
  float treeAngle = fract(dot(vec4(aInfo.xy, aTint.xy * 255.0), vec4(0.137, 0.291, 0.731, 0.419))) * 0.9 - 0.45;
  vec2 treeSpin = vec2(cos(treeAngle), sin(treeAngle));
  vec2 treeToSun = normalize(treeSunDir.xz);
  vec3 treeSide = mod(aInfo.z, 32.0) > 15.5 ? vec3(-treeToSun.y, 0.0, treeToSun.x) : vec3(0.0);
  // 絵を焼いたときの向きで見た、カメラの方向と、近い絵の升目
  vec3 treeO = vec3(treeTurn(treeView.xz, treeSpin), treeView.y).xzy;
  treeO -= treeSide * dot(treeO, treeSide) * 2.0;
  treeO.y = max(treeO.y, 0.001);
  treeO /= abs(treeO.x) + treeO.y + abs(treeO.z);
  vec2 treeG = clamp((vec2(treeO.x + treeO.z, treeO.x - treeO.z) * 0.5 + 0.5) * ${GRID}.0 - 0.5, 0.0, ${GRID - 1}.0);
  vec2 treeI = min(floor(treeG), ${GRID - 2}.0);
  vec2 treeF = treeG - treeI;
#ifdef TREE_BLEND
  vCellA = treeI;
  vCellBC = vec4(treeI + (treeF.x > treeF.y ? vec2(1.0, 0.0) : vec2(0.0, 1.0)), treeI + 1.0);
  vWeight = vec3(min(1.0 - treeF.x, 1.0 - treeF.y), abs(treeF.x - treeF.y), min(treeF.x, treeF.y));
  // 一番近い絵を強めにして、葉がぼけるのを抑える。遠い木ほど 1 枚に寄せて、読む枚数を減らす
  vWeight = pow(vWeight, vec3(mix(6.0, 14.0, smoothstep(treeBlend * 0.25, treeBlend, length(treeEye * treeScale)))));
  vWeight = max(vWeight / (vWeight.x + vWeight.y + vWeight.z) - 0.05, 0.0);
  vWeight /= vWeight.x + vWeight.y + vWeight.z;
#else
  vCellA = treeI + step(0.5, treeF);
#endif
#ifndef TREE_SHADOW
  vec3 treeRoot = modelMatrix[3].xyz + treeCenter;
  bool treeIsNow = distance(treeRoot, treeNow.xyz) < treeNow.w;
  bool treeIsWas = distance(treeRoot, treeWas) < treeNow.w;
#endif
#ifdef TREE_MESH
  vec3 treeP = position * 1.25;
  treeP -= treeSide * dot(treeP, treeSide) * 2.0;
  treeP.xz = treeTurn(treeP.xz, vec2(treeSpin.x, -treeSpin.y));
  vLeaf = vec3(leafUv * 5.0 - 1.0, 1.0);
  float treeGrow = treeIsNow ? (treeIsWas ? 1.0 : treeSwap) : (treeIsWas ? 1.0 - treeSwap : 0.0);
  if (vLeaf.x > -0.5) {
    // 葉の束は、少しずつ違う角度でカメラの方へ向ける（横から見て線になる板を出さない）。針葉樹は枝が水平に張るので、上向きに寄せる
    vec3 r = fract(float(gl_VertexID / 4) * vec3(0.7549, 0.5698, 0.4301) + aInfo.xyw * 0.37);
    vec3 n = normalize(normalize((treeEye - treeP) * treeScale) + (r - 0.5) * 1.1 + vec3(0.0, treeModel > 5.5 && treeModel < 8.5 ? 1.0 : 0.25, 0.0));
    vec3 x = normalize(vec3(n.z + 1e-4, 0.0, -n.x));
    int k = gl_VertexID % 4;
    // 遠い木ほど板を減らし、残りを大きくする。入れ替わるときは、束ごとに少しずれて育つ（縮む）
    float few = mix(1.0, 0.5, clamp(length(treeEye * treeScale) / treeNow.w * 2.5 - 0.75, 0.0, 1.0));
    float rank = float(gl_VertexID / 4) / treeCard[int(treeModel)].y;
    float size = clamp((few - rank) * 12.0, 0.0, 1.0) / sqrt(few) * smoothstep(0.0, 1.0, treeGrow * 1.7 - r.z * 0.7);
    vec2 c = vec2(k == 1 || k == 2 ? 1.0 : -1.0, k > 1 ? 1.0 : -1.0) * treeCard[int(treeModel)].x * treeScale.y * (0.75 + 0.5 * r.y) * size;
    // 風で葉がわずかに揺れる
    float a = r.x * 6.2832 + sin(treeTime * (1.1 + r.y) + r.z * 40.0) * 0.07;
    treeP += (x * (c.x * cos(a) - c.y * sin(a)) + cross(n, x) * (c.x * sin(a) + c.y * cos(a))) / treeScale;
    vLeaf.z = 0.84 + 0.24 * r.z;
  } else if (treeGrow < 0.7) treeP = vec3(0.0);
#else
  vec3 treeRight = normalize(abs(treeView.x) + abs(treeView.z) < 1e-3 ? vec3(1.0, 0.0, 0.0) : vec3(treeView.z, 0.0, -treeView.x));
  vec3 treeUp = cross(treeView, treeRight);
  // 板は絵の輪郭に合わせた八角形に切り詰める。position は、角の左右・上下の向きと、八角形のどちらの角か（0 と 1。2 は四角の角）
  int treeRow = int(treeModel) * 2;
  vec4 treeEdge = texelFetch(treeHull, ivec2(int(vCellA.x + vCellA.y * ${GRID}.0), treeRow), 0);
  vec4 treeSlant = texelFetch(treeHull, ivec2(int(vCellA.x + vCellA.y * ${GRID}.0), treeRow + 1), 0);
#ifdef TREE_BLEND
  if (vWeight.y > 0.0) {
    treeEdge = max(treeEdge, texelFetch(treeHull, ivec2(int(vCellBC.x + vCellBC.y * ${GRID}.0), treeRow), 0));
    treeSlant = max(treeSlant, texelFetch(treeHull, ivec2(int(vCellBC.x + vCellBC.y * ${GRID}.0), treeRow + 1), 0));
  }
  if (vWeight.z > 0.0) {
    treeEdge = max(treeEdge, texelFetch(treeHull, ivec2(int(vCellBC.z + vCellBC.w * ${GRID}.0), treeRow), 0));
    treeSlant = max(treeSlant, texelFetch(treeHull, ivec2(int(vCellBC.z + vCellBC.w * ${GRID}.0), treeRow + 1), 0));
  }
#endif
  // 鏡映しの木は、輪郭の左右も逆になる
  bool treeEast = position.x * (dot(treeSide, treeSide) > 0.5 ? -1.0 : 1.0) > 0.0;
  vec2 treeReach = vec2(treeEast ? treeEdge.x : treeEdge.y, position.y > 0.0 ? treeEdge.z : treeEdge.w);
  float treeCut = 2.0 * (treeEast ? (position.y > 0.0 ? treeSlant.x : treeSlant.y) : (position.y > 0.0 ? treeSlant.z : treeSlant.w));
  if (position.z < 0.5) treeReach.y = min(treeReach.y, max(treeCut - treeReach.x, 0.0));
  else if (position.z < 1.5) treeReach.x = min(treeReach.x, max(treeCut - treeReach.y, 0.0));
  // 近いほど、球の輪郭は大きく見える
  treeReach *= sign(position.xy) * 1.1 * min(1.0 / sqrt(max(1.0 - 1.0 / (treeFar * treeFar), 0.2)), 1.6);
#ifndef TREE_SHADOW
  // 立体の木が育ちきるまでは板も残す（立体は板の手前にあるので、重なっても見えない）
  if (treeKeep < 0.02 || (treeIsNow && treeIsWas)) treeReach = vec2(0.0);
#endif
  vec3 treeP = treeRight * treeReach.x + treeUp * treeReach.y;
#endif
  vec3 transformed = treeCenter + treeP * treeScale;
  vec3 treeRay = normalize(treeEye - treeP);
  float treeDown = treeSunDir.y / max(length(treeSunDir.xz), 0.05);
  // 影の境目は、太陽に近づくほど高くなる
  vec3 treeLocal = treeP * treeScale + vec3(0.0, treeH * 0.5, 0.0);
  float treeShade = (aInfo.w / 85.0 - 1.0) * treeH;
  vLit = vec3(treeLocal.y - treeShade - dot(treeLocal.xz, treeToSun) * treeDown, treeLocal.y / treeH, treeView.y * treeScale.y - dot(treeView.xz * treeScale.xz, treeToSun) * treeDown);
  vRound = treeP + treeView * 0.6;
  // ここから先は、絵を焼いたときの向きで考える
  treeP.xz = treeTurn(treeP.xz, treeSpin);
  treeRay.xz = treeTurn(treeRay.xz, treeSpin);
  treeP -= treeSide * dot(treeP, treeSide) * 2.0;
  treeRay -= treeSide * dot(treeRay, treeSide) * 2.0;
  vLayer = treeModel;
  vTint = vec4(aTint.rgb * 2.0, aTint.a);
  vViewA = treeProject(vCellA, treeP, treeRay);
#ifdef TREE_BLEND
  vViewB = treeProject(vCellBC.xy, treeP, treeRay);
  vViewC = treeProject(vCellBC.zw, treeP, treeRay);
#endif
#ifdef TREE_MESH
  // 光は、板の絵の同じ場所から借りる（ぼかして読む）。絵の表面より奥にある葉は、奥ほど暗くする
  float treeBehind = 0.0;
  vSun = vec3(0.0);
  vSky = vec3(0.0);
  treeBorrow(vCellA, vViewA.xy, treeP, vWeight.x, treeBehind);
  treeBorrow(vCellBC.xy, vViewB.xy, treeP, vWeight.y, treeBehind);
  treeBorrow(vCellBC.zw, vViewC.xy, treeP, vWeight.z, treeBehind);
  float treeCave = exp(-max(treeBehind - 0.05, 0.0) * 3.4);
  vSun *= treeCave;
  vSky *= mix(treeCave, 1.0, 0.25);
#endif
`;

const FRAGMENT_PARS = /* glsl */ `
uniform vec3 treeSunDir;
flat varying vec4 vTint;
varying vec3 vLit;
varying vec3 vRound;
vec3 treeSun = vec3(0.0);
vec3 treeSky = vec3(0.0);
float treeDepth = 0.0;
float treeAlpha = 0.0;

#ifdef TREE_MESH
uniform sampler2D treeLeaves;
varying vec3 vLeaf;
varying vec3 vSun;
varying vec3 vSky;
#else
uniform sampler2DArray treeSunMap;
uniform sampler2DArray treeSkyMap;
varying vec4 vViewA;
flat varying vec2 vCellA;
#ifdef TREE_BLEND
varying vec4 vViewB;
varying vec4 vViewC;
flat varying vec4 vCellBC;
flat varying vec3 vWeight;
#endif
flat varying float vLayer;

vec3 treeUv(vec2 cell, vec2 p) {
  vec2 q = clamp(p * vec2(1.0, -1.0) * ${(0.5 / 1.04).toFixed(5)} + 0.5, 0.003, 0.997);
  return vec3((cell + q) / ${GRID}.0, vLayer);
}

void treeSample(vec2 cell, vec4 v, vec4 grad, float w) {
  grad *= ${(0.5 / 1.04 / GRID).toFixed(6)};
  vec4 sky = textureGrad(treeSkyMap, treeUv(cell, v.xy), grad.xy, grad.zw);
#ifdef TREE_BLEND
  // 奥行きの分だけ、読む場所をずらす
  float depth = sky.a * 2.0 - 1.0;
  vec4 sun = textureGrad(treeSunMap, treeUv(cell, v.xy + v.zw * depth), grad.xy, grad.zw);
#else
  float depth = 0.3;
  vec4 sun = textureGrad(treeSunMap, treeUv(cell, v.xy), grad.xy, grad.zw);
#endif
  w *= sun.a;
  treeSun += sun.rgb * w;
  treeSky += sky.rgb * w;
  treeDepth += depth * w;
  treeAlpha += w;
}
#endif
`;

const MAP_FRAGMENT = /* glsl */ `
#ifdef TREE_MESH
  treeSun = vSun;
  treeSky = vSky;
  if (vLeaf.x > -0.5) {
    vec2 uv = vLeaf.xy * 0.25;
    // 少し細かい絵を読み、束が 1 枚の塗りつぶした形に見えないよう葉のすき間を残す
    vec4 leaf = texture2D(treeLeaves, uv, -0.3);
    // 縮小した絵では葉が痩せるので、その分だけ濃くする
    vec2 size = fwidth(uv) * 1024.0;
    float level = max(0.0, log2(max(size.x, size.y)) - 0.3);
    treeAlpha = leaf.a * (1.0 + level * 0.14);
    // 葉ごとの明暗。束の中のゆるい明暗は絵の側でならしてあるので、遠くでも残して葉の粒を見せる
    vec3 tone = leaf.rgb * 4.76;
    tone *= mix(vec3(1.0), tone, 0.5) * vLeaf.z;
    treeSun *= tone;
    treeSky *= mix(vec3(1.0), tone, 0.8);
  } else {
    // 幹と枝
    treeAlpha = 1.0;
    treeSun = vec3(0.10, 0.08, 0.06) * dot(treeSun, vec3(5.0));
    treeSky = vec3(0.10, 0.08, 0.06) * max(dot(treeSky, vec3(3.0)), 1.6);
  }
  diffuseColor.a = treeAlpha;
#else
  vec4 gradA = vec4(dFdx(vViewA.xy), dFdy(vViewA.xy));
#ifdef TREE_BLEND
  vec4 gradB = vec4(dFdx(vViewB.xy), dFdy(vViewB.xy));
  vec4 gradC = vec4(dFdx(vViewC.xy), dFdy(vViewC.xy));
  if (vWeight.x > 0.0) treeSample(vCellA, vViewA, gradA, vWeight.x);
  if (vWeight.y > 0.0) treeSample(vCellBC.xy, vViewB, gradB, vWeight.y);
  if (vWeight.z > 0.0) treeSample(vCellBC.zw, vViewC, gradC, vWeight.z);
#else
  treeSample(vCellA, vViewA, gradA, 1.0);
#endif
  diffuseColor.a = treeAlpha;
  treeSun /= max(treeAlpha, 1e-3);
  treeSky /= max(treeAlpha, 1e-3);
  treeDepth /= max(treeAlpha, 1e-3);
#endif
`;

// 光は標準の計算にまかせ、向きだけ「太陽と空の両方が当たる面」にして、焼いた色を掛ける
const NORMAL_FRAGMENT = /* glsl */ `
  vec3 treeNormal = normalize(treeSunDir + vec3(0.0, 0.5, 0.0) + vRound * 0.45);
  float treeFacing = max(dot(treeNormal, treeSunDir), 0.2);
  normal = normalize((viewMatrix * vec4(treeNormal, 0.0)).xyz);
`;

const AFTER_LIGHTS = /* glsl */ `
  // まわりの木や建物の影に入る所は日が当たらず、木の込んだ所の低い枝には空の光も届きにくい
  float treeLit = smoothstep(-1.0, 1.4, vLit.x + vLit.z * treeDepth);
  float treeOpen = mix(1.0, 0.32 + 0.68 * smoothstep(0.05, 0.9, vLit.y + treeDepth * 0.15), vTint.a * 0.85);
  // 日なたの葉は、焼いた色のままだと白っぽい抹茶色になる。9 月の濃い緑に寄せる
  reflectedLight.directDiffuse *= treeSun * vTint.rgb * vec3(0.80, 0.84, 0.64) * (treeLit / (treeFacing * ${GAIN.toFixed(1)}));
  reflectedLight.indirectDiffuse *= treeSky * vTint.rgb * (treeOpen / ${GAIN.toFixed(1)});
  reflectedLight.directSpecular = vec3(0.0);
  reflectedLight.indirectSpecular = vec3(0.0);
`;

function treeMaterial(uniforms: Record<string, THREE.IUniform>, defines: string[], smooth: boolean): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({ roughness: 1, metalness: 0, alphaTest: 0.5, shadowSide: THREE.DoubleSide });
  mat.alphaToCoverage = smooth;
  mat.defines = { ...mat.defines, ...Object.fromEntries(defines.map((d) => [d, ''])) };
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, uniforms);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>\n${VERTEX_PARS}`)
      .replace('#include <beginnormal_vertex>', 'vec3 objectNormal = vec3(0.0, 1.0, 0.0);')
      .replace('#include <begin_vertex>', BEGIN_VERTEX);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>\n${FRAGMENT_PARS}`)
      .replace('#include <map_fragment>', MAP_FRAGMENT)
      .replace('#include <normal_fragment_maps>', NORMAL_FRAGMENT)
      .replace('#include <aomap_fragment>', AFTER_LIGHTS);
  };
  mat.customProgramCacheKey = () => `trees|${defines.join()}`;
  return mat;
}

async function bakedTrees(ctx: BuildContext, t: Trees): Promise<WorldPart> {
  const { renderer, q, sunDir } = ctx;
  const full = q.look === 'full';
  const [sunMap, skyMap, edges] = await Promise.all([
    loadKTX2('/data/trees/sun-half.ktx2', renderer),
    loadSized('trees/sky', ctx),
    fetch('/data/trees/hull.bin').then((r) => r.arrayBuffer()),
  ]);
  const hull = new THREE.DataTexture(new Uint8Array(edges), GRID * GRID, MODELS.length * 2);
  hull.needsUpdate = true;
  const uniforms = {
    treeHull: { value: hull },
    treeSunMap: { value: sunMap },
    treeSkyMap: { value: skyMap },
    treeSunDir: { value: sunDir.clone() },
    treeBlend: { value: full ? 320 : 150 },
    treeFarAt: { value: q.trees.clumpAt },
    treeWas: { value: new THREE.Vector3() },
    treeNow: { value: new THREE.Vector4() },
    treeSwap: { value: 1 },
  };
  // まず半分の細かさで始め、細かい絵は遊びながら読む
  if (full) {
    void loadKTX2('/data/trees/sun.ktx2', renderer).then((fine) => {
      uniforms.treeSunMap.value.dispose();
      uniforms.treeSunMap.value = fine;
    }).catch((e) => console.warn('細かい木の影を読み込めませんでした', e));
  }
  const near = treeMaterial(uniforms, ['TREE_BLEND'], q.msaa > 0);
  const far = treeMaterial(uniforms, [], q.msaa > 0);
  const depth = shadowMaterial(uniforms);
  const group = new THREE.Group();
  group.name = 'trees';
  const { solo, members, clumps } = gather(t, sunDir.y / Math.max(0.05, Math.hypot(sunDir.x, sunDir.z)));
  /** 遠くだけで使う四角い板（遠い木は小さいので、角を削るより頂点を減らすほうが軽い） */
  const square = new THREE.Float32BufferAttribute([-1, -1, 2, 1, -1, 2, 1, 1, 2, -1, 1, 2], 3);
  const add = (list: ReturnType<typeof cells>, casts: boolean, from: number, to: number) =>
    list.map(({ geometry, center, sort }) => {
      const reach = geometry.boundingSphere!.radius;
      const plain = new THREE.InstancedBufferGeometry();
      plain.instanceCount = geometry.instanceCount;
      plain.setAttribute('position', square);
      plain.setIndex([0, 1, 2, 0, 2, 3]);
      for (const k of ['aPos', 'aInfo', 'aTint']) plain.setAttribute(k, geometry.getAttribute(k));
      plain.boundingSphere = geometry.boundingSphere;
      plain.boundingBox = geometry.boundingBox;
      const mesh = new THREE.Mesh(geometry, near);
      mesh.position.copy(center);
      mesh.updateMatrix();
      mesh.matrixAutoUpdate = false;
      group.add(mesh);
      // 木が受ける影は焼き込みと計算で付けてあるので、影の地図には落とすだけ
      if (casts && q.shadow.staticMap) {
        const caster = mesh.clone();
        caster.userData.shadowOnly = true;
        caster.visible = false;
        caster.castShadow = true;
        caster.customDepthMaterial = depth;
        group.add(caster);
      }
      return { mesh, geometry, plain, sort, reach, from, to };
    });
  const far0 = q.trees.clumpAt;
  const meshes = [
    ...add(cells(t, 1000, solo), true, 0, Infinity),
    ...add(cells(t, 500, members), true, 0, far0 * 1.1),
    ...add(cells(clumps, 1000), false, far0 * 0.88, Infinity),
  ];
  const eye = new THREE.Vector3();
  let close: ((camera: THREE.Camera, time: number) => void) | null = null;
  if (q.trees.meshRadius) {
    void nearTrees(renderer, t, uniforms, q.trees.meshRadius, q.msaa > 0).then((n) => {
      group.add(n.object);
      close = n.update;
    }).catch((e) => console.warn('近くの木の形を読み込めませんでした', e));
  }
  return {
    object: group,
    update(camera, time) {
      close?.(camera, time);
      let sorted = false;
      for (const { mesh, geometry, plain, sort, reach, from, to } of meshes) {
        eye.subVectors(camera.position, mesh.position);
        const away = eye.length();
        const gap = away - reach;
        mesh.visible = gap < to && away + reach > from;
        if (!mesh.visible) continue;
        mesh.material = gap < 420 ? near : far;
        mesh.geometry = gap < 420 ? geometry : plain;
        // 並べ直すのは、近い区画を 1 フレームに 1 つまで
        if (!sorted && gap < 900) sorted = sort(eye);
      }
    },
  };
}

/** 立体の木と板の絵の入れ替えに使う値 */
type SwapUniforms = { treeWas: { value: THREE.Vector3 }; treeNow: { value: THREE.Vector4 }; treeSwap: { value: number } };

/** カメラのまわりだけ、葉の束を貼った立体の木（1 本 2,300 三角形ほど。遠めの木は 1,300）を並べる */
async function nearTrees(renderer: THREE.WebGLRenderer, t: Trees, shared: Record<string, THREE.IUniform> & SwapUniforms, radius: number, smooth: boolean) {
  const [buf, leaves] = await Promise.all([fetch('/data/trees/near.bin').then((r) => r.arrayBuffer()), loadTexture('/data/trees/leaves.webp', renderer)]);
  leaves.flipY = false;
  leaves.needsUpdate = true;
  const head = new DataView(buf);
  const count = head.getUint32(0, true);
  const card = MODELS.map(() => new THREE.Vector2(0, 1));
  const clock = { value: 0 };
  const mat = treeMaterial({ ...shared, treeLeaves: { value: leaves }, treeCard: { value: card }, treeTime: clock }, ['TREE_BLEND', 'TREE_MESH'], smooth);
  mat.side = THREE.DoubleSide;
  const object = new THREE.Group();
  object.name = 'trees-near';
  let offset = 4 + count * 12;
  // 同じ種類だけが密に植わった杉林でも足りる数
  const max = Math.ceil(radius * radius * 0.12);
  const batches = Array.from({ length: count }, (_, k) => {
    const [vertices, triangles] = [head.getUint32(4 + k * 12, true), head.getUint32(8 + k * 12, true)];
    const position = new THREE.BufferAttribute(new Int16Array(buf, offset, vertices * 3), 3, true);
    const uv = new Uint8Array(buf, offset + vertices * 6, vertices * 2);
    const index = new Uint16Array(buf, offset + vertices * 8, triangles * 3);
    offset += Math.ceil((vertices * 8 + triangles * 6) / 4) * 4;
    // 葉の板（1 枚 4 頂点）が先に並び、幹と枝（uv が 0）がその後に続く
    let cards = 0;
    while (uv[cards * 8] > 0) cards++;
    card[k].set(head.getFloat32(12 + k * 12, true), cards);
    const thin = new Uint16Array([...index.subarray(0, (cards >> 1) * 6), ...index.subarray(cards * 6)]);
    const leafUv = new THREE.BufferAttribute(uv, 2, true);
    return [index, thin].map((order) => {
      const g = new THREE.InstancedBufferGeometry();
      g.setAttribute('position', position);
      g.setAttribute('leafUv', leafUv);
      g.setIndex(new THREE.BufferAttribute(order, 1));
      const attr = (name: string, a: THREE.InstancedBufferAttribute) => {
        a.setUsage(THREE.DynamicDrawUsage);
        g.setAttribute(name, a);
        return a;
      };
      const pos = attr('aPos', new THREE.InstancedBufferAttribute(new Float32Array(max * 3), 3));
      const info = attr('aInfo', new THREE.InstancedBufferAttribute(new Uint8Array(max * 4), 4));
      const tint = attr('aTint', new THREE.InstancedBufferAttribute(new Uint8Array(max * 4), 4, true));
      g.instanceCount = 0;
      const mesh = new THREE.Mesh(g, mat);
      mesh.frustumCulled = false;
      mesh.matrixAutoUpdate = false;
      object.add(mesh);
      return { g, mesh, pos, info, tint };
    });
  });
  // 近い木をすぐ拾えるよう、64 m の升目に分けておく
  const S = 64;
  const grid = new Map<number, number[]>();
  const key = (x: number, z: number) => Math.floor(x / S + 100) * 1000 + Math.floor(z / S + 100);
  for (let i = 0; i < t.n; i++) {
    const k = key(t.x[i], t.z[i]);
    const g = grid.get(k);
    if (g) g.push(i);
    else grid.set(k, [i]);
  }
  const { treeWas: was, treeNow: now, treeSwap: swap } = shared;
  const here = new THREE.Vector3(Infinity, 0, 0);
  const seen = new THREE.Vector3(Infinity, 0, 0);
  const speed = new THREE.Vector3();
  const c = new THREE.Vector3();
  const found: { i: number; d: number }[] = [];
  let last = 0;
  /** 前の中心といまの中心の、どちらかの範囲に入る木を並べる */
  const fill = (c: THREE.Vector3) => {
    for (const lods of batches) for (const m of lods) m.g.instanceCount = 0;
    const reach = radius + here.distanceTo(was.value);
    const near = (i: number, p: THREE.Vector3) => Math.hypot(t.x[i] - p.x, t.y[i] + t.h[i] / 2 - p.y, t.z[i] - p.z);
    for (let x = Math.floor((c.x - reach) / S) * S; x <= c.x + reach; x += S) {
      for (let z = Math.floor((c.z - reach) / S) * S; z <= c.z + reach; z += S) {
        for (const i of grid.get(key(x, z)) ?? []) {
          const d = near(i, here);
          if (d < radius + 1 || near(i, was.value) < radius + 1) found.push({ i, d });
        }
      }
    }
    // 手前の木から並べる
    for (const { i, d } of found.sort((a, b) => a.d - b.d)) {
      const m = batches[t.model[i] & 15][d > radius * 0.72 ? 1 : 0];
      const n = m.g.instanceCount;
      if (n >= max) continue;
      m.pos.setXYZ(n, t.x[i], t.y[i], t.z[i]);
      (m.info.array as Uint8Array).set(infoOf(t, i), n * 4);
      (m.tint.array as Uint8Array).set(tintOf(t, i), n * 4);
      m.g.instanceCount++;
    }
    found.length = 0;
    for (const m of batches.flat()) {
      m.mesh.visible = m.g.instanceCount > 0;
      for (const a of [m.pos, m.info, m.tint]) {
        a.clearUpdateRanges();
        a.addUpdateRange(0, m.g.instanceCount * a.itemSize);
        a.needsUpdate = true;
      }
    }
  };
  const update = (camera: THREE.Camera, time: number) => {
    clock.value = time;
    const dt = Math.max(0, time - last);
    last = time;
    const step = Math.min(0.05, dt) / SWAP;
    // 入れ替えの間にも前へ進むので、範囲の中心を進む先へずらす。カメラが飛んだときは、ずらさない
    const jump = seen.distanceTo(camera.position) > radius;
    if (jump) speed.set(0, 0, 0);
    else if (dt > 0) speed.lerp(c.subVectors(camera.position, seen).divideScalar(dt), Math.min(1, dt * 5));
    seen.copy(camera.position);
    c.copy(speed).multiplyScalar(SWAP * 1.6).clampLength(0, radius * 0.6).add(camera.position);
    if (swap.value < 1) {
      swap.value = Math.min(1, swap.value + step);
      return;
    }
    const moved = here.distanceTo(c);
    if (moved < 3 && was.value.equals(here)) return;
    // 入れ替えが済んだら、いまの場所を次の範囲にする。カメラが飛んだときは、待たずに置き換える
    was.value.copy(moved > radius * 1.5 ? c : here);
    if (moved >= 3) here.copy(c);
    now.value.set(here.x, here.y, here.z, radius);
    swap.value = was.value.equals(here) ? 1 : 0;
    fill(c);
  };
  return { object, update };
}

/** 影の地図に描く材質。太陽の側から見た絵の輪郭で切り抜くので、葉のすき間のある影になる */
function shadowMaterial(uniforms: Record<string, THREE.IUniform>): THREE.MeshDepthMaterial {
  const mat = new THREE.MeshDepthMaterial();
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, uniforms);
    sh.vertexShader = sh.vertexShader.replace('#include <common>', `#include <common>\n#define TREE_SHADOW\n${VERTEX_PARS}`).replace('#include <begin_vertex>', BEGIN_VERTEX);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>\n${FRAGMENT_PARS}`)
      .replace('#include <map_fragment>', 'if (texture2D(treeSunMap, treeUv(vCellA, vViewA.xy)).a < 0.45) discard;');
  };
  mat.customProgramCacheKey = () => 'trees|shadow';
  return mat;
}

const LITE_VERTEX_PARS = /* glsl */ `
attribute vec3 aPos;
attribute vec4 aInfo;
attribute vec4 aTint;
uniform vec3 treeSunDir;
const float CROWN[8] = float[](${LITE_CROWN.map((v) => v.toFixed(3)).join(', ')});
const vec2 LITE_CELL[8] = vec2[](${LITE_CELLS.map(([i, j]) => `vec2(${i}.0, ${j}.0)`).join(', ')});
varying vec4 vViewA;
flat varying vec2 vCellA;
flat varying float vLayer;
flat varying vec4 vTint;
varying float vUp;
${PROJECT}`;

const LITE_BEGIN_VERTEX = /* glsl */ `
  float treeModel = mod(aInfo.z, 8.0);
  float treeH = aInfo.x * 0.1;
  vec3 treeScale = vec3(aInfo.y * 0.05 / CROWN[int(treeModel)]).xyz;
  treeScale.y = treeH * 0.5;
  vec3 treeCenter = aPos + vec3(0.0, treeScale.y, 0.0);
  // 木が単位の球になる空間で考える
  vec3 treeEye = (cameraPosition - modelMatrix[3].xyz - treeCenter) / treeScale;
  float treeFar = max(length(treeEye), 1.05);
  vec3 treeView = treeEye / treeFar;
  vec3 treeRight = normalize(abs(treeView.x) + abs(treeView.z) < 1e-3 ? vec3(1.0, 0.0, 0.0) : vec3(treeView.z, 0.0, -treeView.x));
  vec3 treeUp = cross(treeView, treeRight);
  // 近いほど球の輪郭は大きく見える
  float treeGrow = min(1.0 / sqrt(max(1.0 - 1.0 / (treeFar * treeFar), 0.2)), 1.6);
  vec3 treeP = (treeRight * position.x + treeUp * position.y) * treeGrow;
  vec3 transformed = treeCenter + treeP * treeScale;
  vec3 treeRay = normalize(treeEye - treeP);
  vUp = (treeP.y * treeScale.y + treeScale.y) / treeH;
  // 鏡映しの木は、太陽の向きを含む縦の面で裏返す（光の当たり方は変わらない）
  if (aInfo.z > 7.5) {
    vec2 treeToSun = normalize(treeSunDir.xz);
    vec3 side = vec3(-treeToSun.y, 0.0, treeToSun.x);
    treeP -= side * dot(treeP, side) * 2.0;
    treeRay -= side * dot(treeRay, side) * 2.0;
    treeView -= side * dot(treeView, side) * 2.0;
  }
  vLayer = treeModel;
  vTint = vec4(aTint.rgb * 2.0, aTint.a);
  // 用意した 8 方向のうち一番近い物
  float treeBest = -2.0;
  vec2 treeCell = vec2(4.0);
  for (int i = 0; i < 8; i++) {
    float c = dot(treeCellDir(LITE_CELL[i]), normalize(treeView));
    if (c > treeBest) {
      treeBest = c;
      treeCell = LITE_CELL[i];
      vCellA = vec2(float(i), 0.0);
    }
  }
  vViewA = treeProject(treeCell, treeP, treeRay);
`;

/** 低：横から 7 方向と真上の絵から、向きの近い 1 枚を貼るだけ。日光と空の光は足して焼いてある */
async function liteTrees({ renderer }: BuildContext, t: Trees): Promise<WorldPart> {
  const map = await new THREE.TextureLoader().loadAsync('/data/trees/lite.webp');
  map.colorSpace = THREE.SRGBColorSpace;
  map.flipY = false;
  map.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy());
  const mat = new THREE.MeshBasicMaterial({ alphaTest: 0.5 });
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, { treeMap: { value: map }, treeSunDir: { value: LITE_SUN } });
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>\n${LITE_VERTEX_PARS}`)
      .replace('#include <begin_vertex>', LITE_BEGIN_VERTEX);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform sampler2D treeMap;\nvarying vec4 vViewA;\nflat varying float vLayer;\nflat varying vec2 vCellA;\nflat varying vec4 vTint;\nvarying float vUp;')
      .replace(
        '#include <map_fragment>',
        `vec4 leaf = texture2D(treeMap, vec2(vCellA.x, vLayer) / 8.0 + clamp(vViewA.xy * vec2(1.0, -1.0) * ${(0.5 / 1.04).toFixed(5)} + 0.5, 0.01, 0.99) / 8.0);
        diffuseColor = vec4(leaf.rgb * vTint.rgb * ${LITE_LIGHT} * mix(1.0, 0.45 + 0.55 * smoothstep(0.1, 0.9, vUp), vTint.a), leaf.a);`,
      );
  };
  const group = new THREE.Group();
  group.name = 'trees';
  for (const { geometry, center } of cells(t)) {
    const mesh = new THREE.Mesh(geometry, mat);
    mesh.position.copy(center);
    mesh.updateMatrix();
    mesh.matrixAutoUpdate = false;
    group.add(mesh);
  }
  return { object: group };
}
