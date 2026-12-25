// 建物。当たり判定（World の obstacles）と同じ輪郭と高さから形を作り、写真のタイルごとに「壁」と「屋根」の 2 つにまとめる。
// 屋上の機械・軒先・柱などの細かい部品は小さな区画に分け、カメラの近くの区画だけを描く。
import * as THREE from 'three';
import { pointInPolygon, type BuildingData, type Obstacle } from '../sim/world';
import { FACADES, ROOF, roofMaterial, wallMaterial, type FacadeName } from './facade';
import type { BuildContext, WorldPart } from './part';
import type { PhotoTile } from './photoTiles';
import { rng } from './textures';

type Vec2 = [number, number];
type RGB = [number, number, number];

/** 足りなくなったら倍に伸ばす配列 */
class Grow<T extends Float32Array | Uint8Array | Int8Array | Uint32Array> {
  n = 0;
  constructor(public a: T) {}
  push(...v: number[]) {
    if (this.n + v.length > this.a.length) {
      const b = new (this.a.constructor as new (n: number) => T)(this.a.length * 2);
      b.set(this.a);
      this.a = b;
    }
    for (let i = 0; i < v.length; i++) this.a[this.n++] = v[i];
  }
  cut(): T {
    return this.a.slice(0, this.n) as T;
  }
}

class Buf {
  pos: Grow<Float32Array>;
  nor: Grow<Int8Array>;
  uv: Grow<Float32Array>;
  info: Grow<Uint8Array>;
  tint: Grow<Uint8Array>;
  top: Grow<Float32Array>;
  idx: Grow<Uint32Array>;
  /** 影を落とさない面（上を向く面と小さな飾り）。影の地図を描くときは省く */
  quiet: Grow<Uint32Array>;

  /** size = はじめに用意する頂点の数 */
  constructor(size = 1 << 14) {
    this.pos = new Grow(new Float32Array(3 * size));
    this.nor = new Grow(new Int8Array(4 * size));
    this.uv = new Grow(new Float32Array(2 * size));
    this.info = new Grow(new Uint8Array(4 * size));
    this.tint = new Grow(new Uint8Array(4 * size));
    this.top = new Grow(new Float32Array(size));
    this.idx = new Grow(new Uint32Array(6 * size));
    this.quiet = new Grow(new Uint32Array(2 * size));
  }

  get count() {
    return this.pos.n / 3;
  }

  vert(x: number, y: number, z: number, n: number[], u: number, v: number, info: number[], tint: number[], top = 0) {
    this.pos.push(x, y, z);
    this.nor.push(n[0] * 127, n[1] * 127, n[2] * 127, 0);
    this.uv.push(u, v);
    this.info.push(info[0], info[1], info[2], info[3]);
    this.tint.push(tint[0], tint[1], tint[2], tint[3] ?? 255);
    this.top.push(top);
  }

  /** 外から見て反時計回りの凸多角形 */
  fan(n: number, cast = true) {
    const s = this.count - n;
    for (let i = 1; i < n - 1; i++) (cast ? this.idx : this.quiet).push(s, s + i, s + i + 1);
  }

  geometry(names: { uv: string; info: string; tint: string; top?: string }): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos.cut(), 3));
    g.setAttribute('normal', new THREE.BufferAttribute(this.nor.cut(), 4, true));
    g.setAttribute(names.uv, new THREE.BufferAttribute(this.uv.cut(), 2));
    g.setAttribute(names.info, new THREE.BufferAttribute(this.info.cut(), 4));
    g.setAttribute(names.tint, new THREE.BufferAttribute(this.tint.cut(), 4, true));
    if (names.top) g.setAttribute(names.top, new THREE.BufferAttribute(this.top.cut(), 1));
    const idx = new Uint32Array(this.idx.n + this.quiet.n);
    idx.set(this.idx.cut());
    idx.set(this.quiet.cut(), this.idx.n);
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    g.userData.cast = this.idx.n;
    g.computeBoundingSphere();
    g.computeBoundingBox();
    return g;
  }
}

interface Chunk {
  wall: Buf;
  roof: Buf;
}

/** 向きの刻みの数 */
const TURNS = 64;

/** 壁の三角形を向きの順に並べ、カメラに背を向ける壁の範囲を描かずに済ませる。索引は 2 周ぶん並べ、見える範囲がいつもひと続きになるようにする */
function sortByFacing(g: THREE.BufferGeometry): (camera: THREE.Camera) => void {
  const idx = g.index!.array as Uint32Array;
  const nor = g.getAttribute('normal').array as Int8Array;
  const n = idx.length;
  const turnOf = (t: number) => Math.floor(((Math.atan2(nor[idx[t] * 4 + 2], nor[idx[t] * 4]) / (2 * Math.PI) + 1) % 1) * TURNS) % TURNS;
  // 1 周めの start[k] から、向き k の三角形が始まる
  const start = new Uint32Array(TURNS * 2 + 1);
  for (let t = 0; t < n; t += 3) start[turnOf(t) + 1] += 3;
  for (let k = 0; k < TURNS; k++) start[k + 1] += start[k];
  for (let k = 1; k <= TURNS; k++) start[TURNS + k] = n + start[k];
  const next = start.slice(0, TURNS);
  const out = new Uint32Array(n * 2);
  for (let t = 0; t < n; t += 3) {
    const k = turnOf(t);
    out.set(idx.subarray(t, t + 3), next[k]);
    next[k] += 3;
  }
  out.copyWithin(n, 0, n);
  g.setIndex(new THREE.BufferAttribute(out, 1));
  g.userData.cast = n;
  const { min, max } = g.boundingBox!;
  return (camera) => {
    const x = camera.matrixWorld.elements[12];
    const z = camera.matrixWorld.elements[14];
    g.setDrawRange(0, n);
    if (x > min.x - 1 && x < max.x + 1 && z > min.z - 1 && z < max.z + 1) return;
    // 区画の四隅からカメラを見た向きの幅。壁は、その幅のどこからも 90 度より離れた向きなら見えない
    const mid = Math.atan2(z - (min.z + max.z) / 2, x - (min.x + max.x) / 2);
    let lo = 0;
    let hi = 0;
    for (const cx of [min.x, max.x]) {
      for (const cz of [min.z, max.z]) {
        const d = Math.atan2(z - cz, x - cx) - mid;
        const a = Math.atan2(Math.sin(d), Math.cos(d));
        lo = Math.min(lo, a);
        hi = Math.max(hi, a);
      }
    }
    const from = Math.floor(((mid + lo - Math.PI / 2) / (2 * Math.PI)) * TURNS) - 1;
    const to = Math.ceil(((mid + hi + Math.PI / 2) / (2 * Math.PI)) * TURNS) + 1;
    if (to - from >= TURNS) return;
    const k = ((from % TURNS) + TURNS) % TURNS;
    g.setDrawRange(start[k], start[k + to - from] - start[k]);
  };
}

/** 細かい部品の区画の大きさ [m] */
const CELL = 250;

const signedArea = (p: Vec2[]) => {
  let a = 0;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) a += p[j][0] * p[i][1] - p[i][0] * p[j][1];
  return a / 2;
};

/** 同じ点・ほぼ一直線の点を除き、外側の輪は正、穴は負の向きにそろえる（どちらも外向きの法線が (dz, -dx) になる） */
function ringOf(p: Vec2[], positive: boolean): Vec2[] {
  const out: Vec2[] = [];
  for (let i = 0; i < p.length; i++) {
    const a = p[(i + p.length - 1) % p.length];
    const b = p[i];
    const c = p[(i + 1) % p.length];
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 0.05) continue;
    const cross = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
    if (Math.abs(cross) < 0.02 * Math.hypot(c[0] - a[0], c[1] - a[1])) continue;
    out.push(b);
  }
  if (out.length < 3) return p;
  return signedArea(out) > 0 === positive ? out : out.reverse();
}

/** 面積最小の外接長方形の向き */
function mainAngle(poly: Vec2[]): number {
  let best = Infinity;
  let ang = 0;
  for (let i = 0; i < poly.length; i++) {
    const [ax, az] = poly[i];
    const [bx, bz] = poly[(i + 1) % poly.length];
    const a = Math.atan2(bz - az, bx - ax);
    const c = Math.cos(a);
    const s = Math.sin(a);
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (const [x, z] of poly) {
      const u = x * c + z * s;
      const v = -x * s + z * c;
      u0 = Math.min(u0, u);
      u1 = Math.max(u1, u);
      v0 = Math.min(v0, v);
      v1 = Math.max(v1, v);
    }
    if ((u1 - u0) * (v1 - v0) < best) {
      best = (u1 - u0) * (v1 - v0);
      ang = a;
    }
  }
  return ang;
}

/** 曲がった壁は短い辺に分かれている。となりとの向きの差が 25 度未満の辺をひと続きとみなし、辺ごとに、その全長を返す */
function runLengths(ring: Vec2[]): number[] {
  const n = ring.length;
  const edge = ring.map((a, i): Vec2 => [ring[(i + 1) % n][0] - a[0], ring[(i + 1) % n][1] - a[1]]);
  const len = edge.map(([x, z]) => Math.hypot(x, z));
  const corner = (i: number) => edge[i % n][0] * edge[(i + 1) % n][0] + edge[i % n][1] * edge[(i + 1) % n][1] < 0.906 * len[i % n] * len[(i + 1) % n];
  const first = edge.findIndex((_, i) => corner(i + n - 1));
  if (first < 0) return len.fill(len.reduce((a, b) => a + b, 0));
  const out = [...len];
  for (let i = 0; i < n; ) {
    let j = i;
    let sum = len[(first + j) % n];
    while (j + 1 < n && !corner(first + j)) sum += len[(first + ++j) % n];
    for (; i <= j; i++) out[(first + i) % n] = sum;
  }
  return out;
}

type Rect = [number, number, number, number];

/** L 字や凸凹の輪郭を、少し重なる長方形に分ける（家の屋根を 1 つずつ載せる）。覆えた割合も返す */
function coverRects(poly: Vec2[], ang: number): { rects: Rect[]; cover: number } {
  const c = Math.cos(ang);
  const s = Math.sin(ang);
  const p = poly.map(([x, z]): Vec2 => [x * c + z * s, -x * s + z * c]);
  const lines = (k: 0 | 1) => {
    const v = p.map((q) => q[k]).sort((a, b) => a - b);
    return v.filter((x, i) => i === 0 || x - v[i - 1] > 0.35);
  };
  const us = lines(0);
  const vs = lines(1);
  const nu = us.length - 1;
  const nv = vs.length - 1;
  if (nu < 1 || nv < 1 || nu * nv > 200) return { rects: [], cover: 0 };
  const inside: boolean[] = [];
  const free: boolean[] = [];
  let total = 0;
  for (let j = 0; j < nv; j++) {
    for (let i = 0; i < nu; i++) {
      const ok = pointInPolygon((us[i] + us[i + 1]) / 2, (vs[j] + vs[j + 1]) / 2, p);
      inside.push(ok);
      free.push(ok);
      if (ok) total += (us[i + 1] - us[i]) * (vs[j + 1] - vs[j]);
    }
  }
  const rects: Rect[] = [];
  let left = total;
  while (rects.length < 4 && left > total * 0.06) {
    let best = 0;
    let pick: [number, number, number, number] | null = null;
    for (let j0 = 0; j0 < nv; j0++) {
      for (let i0 = 0; i0 < nu; i0++) {
        let iMax = nu;
        for (let j1 = j0; j1 < nv && iMax > i0; j1++) {
          let i = i0;
          while (i < iMax && inside[j1 * nu + i]) i++;
          iMax = i;
          let gain = 0;
          for (let i1 = i0; i1 < iMax; i1++) {
            for (let j = j0; j <= j1; j++) if (free[j * nu + i1]) gain += (us[i1 + 1] - us[i1]) * (vs[j + 1] - vs[j]);
            const size = (us[i1 + 1] - us[i0]) * (vs[j1 + 1] - vs[j0]);
            const short = Math.min(us[i1 + 1] - us[i0], vs[j1 + 1] - vs[j0]);
            const score = gain * (short > 2 ? 1 : 0.2) + size * 0.05;
            if (gain > 0 && score > best) {
              best = score;
              pick = [i0, i1 + 1, j0, j1 + 1];
            }
          }
        }
      }
    }
    if (!pick) break;
    const [i0, i1, j0, j1] = pick;
    for (let j = j0; j < j1; j++) {
      for (let i = i0; i < i1; i++) {
        if (free[j * nu + i]) left -= (us[i + 1] - us[i]) * (vs[j + 1] - vs[j]);
        free[j * nu + i] = false;
      }
    }
    rects.push([us[i0], us[i1], vs[j0], vs[j1]]);
  }
  const area = Math.abs(signedArea(poly));
  return { rects, cover: area > 0 ? (total - left) / area : 0 };
}

// 色はどれも sRGB の 16 進。日本の町で見る外壁と屋根の色
const TILE_BROWN = [0x8b6a57, 0x957361, 0x7d5f50, 0xa1816c, 0x8f7463];
const TILE_BEIGE = [0xb39f86, 0xbfae97, 0xa8927a, 0xc7baa5];
const CONCRETE = [0xb9b4a9, 0xaba69b, 0xc4c0b6];
const PANEL = [0xd6d6d2, 0xc9cbca, 0xdedcd5];
const APARTMENT = [0xddd9ce, 0xd2c9b8, 0xe2dfd8, 0xb9a48c, 0xa3836c, 0xcabba3, 0x968d81, 0xd9d2c4, 0xc8beb0];
const APATO = [0xddd6c6, 0xcfc2aa, 0xe0dcd2, 0xb7a58b, 0x9a8672, 0xc9c6bf, 0x9a6a5a, 0xd8cfc0];
const HOUSE = [0xe0dace, 0xd6ccba, 0xc9b99f, 0xb9b6b0, 0xdedbd4, 0xe4e1d9, 0xcfc5b4, 0x8f8f90, 0x6b5f55, 0x57504a, 0xb79f82, 0xd9d3c5, 0x494c50, 0xc2a98a];
const METAL = [0xb4b8b9, 0x9da4a6, 0xccccc6, 0x7f909a, 0xa9a390, 0x74847a, 0xd4d1c8];
const EQUIP = [0xd2d1cb, 0xc6c7c4, 0xbdbab0];
const HOUSE_ROOF = [0x4b4d50, 0x404347, 0x5e5a55, 0x685a4f, 0x56605a, 0x505963, 0x70574c, 0x8a8c8c, 0x666a6c, 0x574e47];

const linear = (hex: number): RGB => {
  const c = new THREE.Color(hex);
  return [c.r * 255, c.g * 255, c.b * 255];
};

/** 塗りの色。素材の白（0.8）で割って使うので、上限をそろえる */
const shade = (hex: number, k: number) => linear(hex).map((v) => Math.min(204, v * k)) as RGB;

/** OSM の色名は原色に近いので、実際の外壁の色に置き換える */
const NAMED_COLORS: Record<string, number> = {
  brown: 0x8e6d5a, firebrick: 0x935f4f, maroon: 0x7a5549, red: 0x99604f, pink: 0xc9aea2, beige: 0xcbbda3, lightyellow: 0xd6ccb0, yellow: 0xcdbb88,
  ivory: 0xdcd6c6, white: 0xdad9d4, lightgrey: 0xbcbcb8, lightgray: 0xbcbcb8, grey: 0x929396, gray: 0x929396, green: 0x7a8770, lightblue: 0x8c9da8, blue: 0x5f7282,
};

interface Style {
  main: FacadeName;
  /** 裏側・横の壁 */
  back: FacadeName;
  side: FacadeName;
  /** 1 階だけ別の柄（ground の段）。-1 はなし */
  shop: number;
  palette: number[];
  pitched: boolean;
  /** 上からの雨だれの強さ 0〜1 */
  stain: number;
}

const style = (main: FacadeName, back: FacadeName, side: FacadeName, palette: number[], o: Partial<Style> = {}): Style => ({ main, back, side, palette, shop: -1, pitched: false, stain: 1, ...o });

/** 筑波大学の敷地のあたり */
const onCampus = (x: number, z: number) => Math.abs(x + 30) < 480 && z > -1650 && z < 1350;

function styleOf(b: BuildingData, h: number, area: number, x: number, z: number, r: number): Style {
  const campus = (): Style => {
    if (area < 90 || h < 4.6) return r < 0.5 ? style('blank', 'blank', 'blank', CONCRETE) : style('tileBlank', 'tileBlank', 'tileBlank', TILE_BROWN);
    if (h < 8 && area > 900 && r < 0.4) return style('metal', 'metal', 'metal', METAL);
    if (b.c === 'brown') return r < 0.6 ? style('uniBand', 'uniBand', 'tileBlank', TILE_BROWN) : style('uniPunch', 'uniPunch', 'tileBlank', TILE_BROWN);
    if (r < 0.26) return style('uniBand', 'uniBand', 'tileBlank', TILE_BROWN, { shop: r < 0.1 ? 2 : -1 });
    if (r < 0.46) return style('uniPunch', 'uniPunch', 'tileBlank', r < 0.36 ? TILE_BEIGE : TILE_BROWN);
    if (r < 0.68) return style('uniConc', 'uniConc', 'blank', CONCRETE, { shop: r < 0.52 ? 2 : -1 });
    if (r < 0.84) return style('uniBalcony', 'uniPunch', 'tileBlank', TILE_BEIGE);
    return style('labWhite', 'labWhite', 'blank', PANEL, { stain: 0.4 });
  };
  const flats = (): Style => {
    if (h < 7.8 && !b.s) return style('apato', 'houseSide', 'houseSide', APATO, { pitched: true, stain: 0.3 });
    const front: FacadeName = r < 0.6 ? 'aptSolid' : 'aptRail';
    return style(front, 'aptCorridor', 'blank', APARTMENT, { shop: h > 20 && r > 0.3 ? 3 : -1 });
  };
  const office = (): Style => {
    if (r < 0.34) return style('officeGrid', 'officeGrid', 'blank', PANEL, { shop: 0 });
    if (r < 0.52) return style('curtain', 'officeGrid', 'blank', PANEL, { shop: 0, stain: 0.3 });
    if (r < 0.78) return style('uniPunch', 'uniPunch', 'tileBlank', TILE_BEIGE, { shop: 1 });
    return style('labWhite', 'labWhite', 'blank', PANEL, { stain: 0.5 });
  };
  const store = (): Style => (h < 9 ? style(area > 700 ? 'metal' : 'blank', 'metal', 'metal', area > 700 ? METAL : APARTMENT, { shop: 0 }) : office());
  const house = style('houseSouth', 'houseSide', 'houseSide', HOUSE, { pitched: true, stain: 0.25 });
  if (/駐車場/.test(b.n ?? '') && h > 6) return style('parking', 'parking', 'parking', CONCRETE);
  switch (b.t) {
    case 'house':
    case 'detached':
      return area < 420 && h < 11 ? house : flats();
    case 'apartments':
    case 'residential':
    case 'hotel':
      return area < 28 ? style('blank', 'blank', 'blank', APARTMENT) : flats();
    case 'dormitory':
      return style('dorm', 'dorm', 'blank', APARTMENT);
    case 'hospital':
      return area < 60 ? style('blank', 'blank', 'blank', PANEL) : style('hospital', r < 0.5 ? 'hospital' : 'labWhite', 'hospital', PANEL);
    case 'university':
    case 'college':
    case 'school':
    case 'kindergarten':
    case 'public':
    case 'hall':
      return campus();
    case 'commercial':
    case 'retail':
      return store();
    case 'office':
      return area < 45 ? style('blank', 'blank', 'blank', APARTMENT) : h < 7.5 && area < 220 ? style('blank', 'houseSide', 'houseSide', APATO, { shop: 1 }) : office();
    case 'industrial':
    case 'warehouse':
    case 'service':
    case 'shed':
    case 'garage':
    case 'greenhouse':
      return style('metal', 'metal', 'metal', METAL, { stain: 0.6 });
  }
  if (onCampus(x, z)) return campus();
  if (area < 26 || h < 3.2) return r < 0.6 ? style('metal', 'metal', 'metal', METAL) : style('blank', 'blank', 'blank', HOUSE);
  if (area < 260 && h < 10.5) return house;
  if (h < 9 && area > 420) return style('metal', 'metal', 'metal', METAL, { shop: r < 0.4 ? 1 : -1 });
  return h < 12 ? (r < 0.5 ? flats() : office()) : r < 0.6 ? flats() : office();
}

interface RoofInfo {
  dx: number;
  dz: number;
  color: RGB;
  photo: boolean;
  /** 地面の写真の中での、屋根の平均の色 */
  base: RGB;
  /** 写真の濃淡を屋根の模様に使える度合い。0 = 写真に屋根が写っていない、1〜255 */
  fit: number;
}

/** 写真に写っていない陸屋根の色（コンクリート・防水シート・緑がかった塗膜） */
const FLAT_ROOF = [0x9a9890, 0x8d8b84, 0xa8a69e, 0x7f837f, 0x87908a, 0xb0afa8, 0x757a78];

/** scripts/data/facade/roofs.py が作る、建物ごとの屋根の情報（world.json の buildings と同じ順） */
async function loadRoofs(list: BuildingData[]): Promise<Map<BuildingData, RoofInfo>> {
  const v = new DataView(await (await fetch('/data/buildings/roofs.bin')).arrayBuffer());
  const out = new Map<BuildingData, RoofInfo>();
  const n = v.byteLength / 10;
  const rgb = (o: number) => linear((v.getUint8(o) << 16) | (v.getUint8(o + 1) << 8) | v.getUint8(o + 2));
  list.forEach((b, i) => {
    if (i >= n) return;
    const o = i * 6;
    const f = n * 6 + i * 4;
    out.set(b, { dx: v.getInt8(o), dz: v.getInt8(o + 1), color: rgb(o + 2), photo: v.getUint8(o + 5) === 1, base: rgb(f), fit: v.getUint8(f + 3) });
  });
  return out;
}

interface Shape {
  x: number;
  z: number;
  kind: Uint8Array;
  pos: Int16Array;
}

/** 屋根の形まである 939 棟の三角形 */
async function loadShapes(): Promise<Map<number, Shape>> {
  const buf = await (await fetch('/data/buildings/shapes.bin')).arrayBuffer();
  const [n, m] = new Uint32Array(buf, 0, 2);
  const id = new Uint32Array(buf, 8, n);
  const x = new Float32Array(buf, 8 + n * 4, n);
  const z = new Float32Array(buf, 8 + n * 8, n);
  const size = new Uint32Array(buf, 8 + n * 12, n);
  const at = 8 + n * 16;
  const kind = new Uint8Array(buf, at, m);
  const pos = new Int16Array(buf, at + Math.ceil(m / 4) * 4, m * 9);
  const out = new Map<number, Shape>();
  for (let i = 0, t = 0; i < n; t += size[i++]) out.set(id[i], { x: x[i], z: z[i], kind: kind.subarray(t, t + size[i]), pos: pos.subarray(t * 9, (t + size[i]) * 9) });
  return out;
}

const UP = [0, 1, 0];
const DOWN = [0, -1, 0];

/** 高い建物の横の壁。廊下や階段の小窓が縦に並ぶ */
const END: Partial<Record<FacadeName, FacadeName>> = { blank: 'dorm', tileBlank: 'uniPunch' };

/**
 * 壁の柄を向きと長さで選ぶ。南（と東）を向く長い辺が表、短い辺は横。run はひと続きの壁の長さ、len はこの辺の長さ、long は建物のいちばん長い壁。
 * 2 つ目の値は、表や裏の柄にならない壁か（入口や店を並べない）
 */
function facadeOf(st: Style, nx: number, nz: number, len: number, run: number, long: number, h: number, seed: number): [FacadeName, boolean] {
  const front = nz * 0.95 + nx * 0.3 > 0;
  const end = !st.pitched && run < Math.min(15, long * 0.45);
  const plain = end ? st.side : (st.pitched ? nz > 0.45 : front) ? st.main : st.back;
  // 4 棟に 1 棟は、窓の無い横の壁のまま残す
  const name = (end && run > 6 && h > 11 && seed % 4 && END[plain]) || plain;
  if (len >= FACADES[name].span * 0.55) return [name, plain === 'blank' || plain === 'tileBlank'];
  return [st.pitched ? 'houseSide' : st.side === 'tileBlank' ? 'tileBlank' : 'blank', true];
}

export async function buildBuildings(ctx: BuildContext): Promise<WorldPart> {
  const { world, tiles, q } = ctx;
  const detail = q.buildings.facade === 'pbr';
  const fine = q.look === 'full';
  const [material, roofs, shapes] = await Promise.all([wallMaterial(ctx), loadRoofs(world.data.buildings), loadShapes()]);
  const chunks = new Map<PhotoTile, Chunk>();
  const chunkAt = (x: number, z: number): Chunk => {
    const tile = tiles.at(x, z);
    let c = chunks.get(tile);
    if (!c) chunks.set(tile, (c = { wall: new Buf(), roof: new Buf() }));
    return c;
  };
  /** 近くでだけ描く細かい部品（室外機・パラペットの内側・鼻隠し・軒裏・柱） */
  const fittings = new Map<string, Chunk>();
  const fittingAt = (x: number, z: number): Chunk => {
    const key = `${Math.floor(x / CELL)},${Math.floor(z / CELL)}`;
    let c = fittings.get(key);
    if (!c) fittings.set(key, (c = { wall: new Buf(256), roof: new Buf(1024) }));
    return c;
  };
  const rand = rng(42);

  /** 1 枚の壁。a → b は輪郭の向き（外から見て右 → 左）。スパンの数を長さに合わせて割り付ける。level = いちばん下の段が何階目か */
  const wall = (buf: Buf, a: Vec2, b: Vec2, y0: number, y1: number, ground: number, name: FacadeName, row: number, rows: number, tint: RGB, seed: number, o: { top?: number; eave?: boolean; stain?: number; shift?: number; level?: number; cast?: boolean; spans?: number } = {}) => {
    const f = FACADES[name];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const n = [(b[1] - a[1]) / len, 0, -(b[0] - a[0]) / len];
    const spans = o.spans ?? Math.max(1, Math.round(len / f.span));
    const u0 = o.shift ?? seed % 4;
    const top = o.top ?? y1;
    const info = [f.layer, seed, (o.eave ? 1 : 0) + 2 * (row - (o.level ?? 0)), Math.round((o.stain ?? 1) * 255)];
    const v0 = row + (y0 < ground ? (y0 - ground) / f.floor : 0);
    const paint = [...tint, Math.min(255, spans)];
    buf.vert(b[0], y0, b[1], n, u0, v0, info, paint, top - y0);
    buf.vert(a[0], y0, a[1], n, u0 + spans, v0, info, paint, top - y0);
    buf.vert(a[0], y1, a[1], n, u0 + spans, row + rows, info, paint, top - y1);
    buf.vert(b[0], y1, b[1], n, u0, row + rows, info, paint, top - y1);
    buf.fan(4, o.cast);
  };

  /** 建物の壁 1 辺ぶん。向きで表・裏・横を選び、階を割り付ける */
  const side = (buf: Buf, st: Style, a: Vec2, b: Vec2, base: number, top: number, wallTop: number, tint: RGB, seed: number, run: number, long: number, eave: boolean, floors?: number) => {
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len < 0.05) return;
    const nz = -(b[0] - a[0]) / len;
    const nx = (b[1] - a[1]) / len;
    const front = nz * 0.95 + nx * 0.3 > 0;
    const h = top - base;
    const [name, bare] = facadeOf(st, nx, nz, len, run, long, h, seed);
    const f = FACADES[name];
    const low = Math.min(base, world.terrainHeight(a[0], a[1]), world.terrainHeight(b[0], b[1])) - 0.4;
    const n = Math.max(1, floors && Math.abs(h / floors - f.floor) < 1.1 ? floors : Math.round(h / f.floor));
    const opt = { top: wallTop, eave, stain: st.stain };
    if (st.pitched) {
      // 家は 2 階ぶんで 1 組。1 階建ては下の段だけ
      const v = (seed >> 3) % 2 ? 2 : 0;
      wall(buf, a, b, low, top, base, name, v, Math.min(2, n), tint, seed, { ...opt, shift: len < 1.3 ? 3 : undefined });
      return;
    }
    const shop = st.shop >= 0 && n > 1 && len > 2.2 && !bare ? st.shop : st.shop >= 0 && n === 1 && len > 5 && front ? st.shop : -1;
    if (shop < 0) {
      wall(buf, a, b, low, top, base, name, 0, n, tint, seed, opt);
      return;
    }
    const y = base + (n > 1 ? h / n : h);
    wall(buf, a, b, low, y, base, 'ground', shop, 1, tint, seed, { ...opt, stain: 0 });
    if (n > 1) wall(buf, a, b, y, top, base, name, 1 + (seed % 3), n - 1, tint, seed, { ...opt, level: 1 });
  };

  /** 平らな面（上向き）。写真のタイルの境目をまたぐ三角形は、境目で切り分ける */
  const plate = (poly: Vec2[], holes: Vec2[][], y: number, info: number[], tint: number[], ang = mainAngle(poly)) => {
    const v2 = (r: Vec2[]) => r.map(([x, z]) => new THREE.Vector2(x, z));
    const all = [...poly, ...holes.flat()];
    const faces = THREE.ShapeUtils.triangulateShape(v2(poly), holes.map(v2));
    const [dx, dz] = photoShift(info, tint);
    const home = tiles.at(all[0][0] + dx, all[0][1] + dz);
    if (!detail || all.some(([x, z]) => tiles.at(x + dx, z + dz) !== home)) {
      for (const t of faces) flatTri(t.map((i) => all[i]) as Vec2[], y, info, tint, ang);
      return;
    }
    // 1 枚の写真に収まる屋根は、三角形どうしで頂点を分け合う
    const buf = chunkAt((home.minX + home.maxX) / 2, (home.minZ + home.maxZ) / 2).roof;
    const c = Math.cos(ang);
    const s = Math.sin(ang);
    const first = buf.count;
    for (const [x, z] of all) buf.vert(x, y, z, UP, x * c + z * s, z * c - x * s, info, tint);
    for (const t of faces) {
      if (signedArea(t.map((i) => all[i])) > 0) t.reverse();
      buf.quiet.push(first + t[0], first + t[1], first + t[2]);
    }
  };
  /** 地面の写真の中での屋根のずれ [m]。写真を使わない屋根は 0 */
  const photoShift = (info: number[], tint: number[]): Vec2 => (info[3] === ROOF.photo || (tint[3] ?? 0) > 0 ? [(info[0] > 127 ? info[0] - 256 : info[0]) * 0.2, (info[1] > 127 ? info[1] - 256 : info[1]) * 0.2] : [0, 0]);
  const flatTri = (tri: Vec2[], y: number | number[], info: number[], tint: number[], ang: number, normal = UP, corners?: Map<string, number>) => {
    const c = Math.cos(ang);
    const s = Math.sin(ang);
    const ys = typeof y === 'number' ? [y, y, y] : y;
    if (signedArea(tri) > 0) {
      tri = [tri[0], tri[2], tri[1]];
      ys.splice(0, 3, ys[0], ys[2], ys[1]);
    }
    const photo = info[3] === ROOF.photo || (tint[3] ?? 0) > 0;
    const [dx, dz] = photoShift(info, tint);
    const home = tiles.at(tri[0][0] + dx, tri[0][1] + dz);
    const one = !photo || tri.every(([x, z]) => tiles.at(x + dx, z + dz) === home);
    for (const tile of one ? [home] : tiles.tiles) {
      let part = tri.map(([x, z], i): number[] => [x, z, ys[i]]);
      if (!one) {
        const last = tiles.cols - 1;
        if (tile.col > 0) part = clip(part, 0, tile.minX - dx, 1);
        if (tile.col < last) part = clip(part, 0, tile.maxX - dx, -1);
        if (tile.row > 0) part = clip(part, 1, tile.minZ - dz, 1);
        if (tile.row < tiles.rows - 1) part = clip(part, 1, tile.maxZ - dz, -1);
      }
      if (part.length < 3) continue;
      const buf = chunkAt((tile.minX + tile.maxX) / 2, (tile.minZ + tile.maxZ) / 2).roof;
      if (one && corners && normal === UP) {
        // となりの三角形と同じ角の頂点を分け合う
        for (const v of part) {
          const key = `${tile.col},${tile.row},${v},${info},${tint}`;
          let i = corners.get(key);
          if (i === undefined) {
            corners.set(key, (i = buf.count));
            buf.vert(v[0], v[2], v[1], UP, v[0] * c + v[1] * s, v[1] * c - v[0] * s, info, tint);
          }
          buf.quiet.push(i);
        }
        continue;
      }
      for (const [x, z, h] of part) buf.vert(x, h, z, normal, x * c + z * s, z * c - x * s, info, tint);
      buf.fan(part.length, normal !== UP);
    }
  };

  const quad = (buf: Buf, p: number[][], n: number[], uv: Vec2[], info: number[], tint: RGB, cast = true) => {
    p.forEach((v, i) => buf.vert(v[0], v[1], v[2], n, uv[i][0], uv[i][1], info, tint));
    buf.fan(p.length, cast);
  };

  /** 長方形 1 つぶんの寄棟・切妻の屋根。軒を出し、鼻隠しと軒裏も付ける */
  const pitchedRoof = (chunk: Chunk, r: Rect, ang: number, eave: number, pitch: number, hip: boolean, kind: number, seed: number, color: RGB, tint: RGB, solar: boolean) => {
    const c = Math.cos(ang);
    const s = Math.sin(ang);
    const alongU = r[1] - r[0] >= r[3] - r[2];
    // 長いほうを L、短いほうを W とする
    const at = (l: number, w: number, y: number) => {
      const [u, v] = alongU ? [l, w] : [w, l];
      return [u * c - v * s, y, u * s + v * c];
    };
    const [l0, l1, w0, w1] = alongU ? r : [r[2], r[3], r[0], r[1]];
    const out = hip ? 0.5 : 0.42;
    const half = (w1 - w0) / 2;
    const mid = (w0 + w1) / 2;
    const ridge = eave + half * pitch;
    const edge = eave - out * pitch;
    const cut = hip ? Math.min(half, (l1 - l0) / 2) : -out;
    const info = [0, 0, seed, kind];
    const dir = (l: number, w: number) => (alongU ? [l * c - w * s, l * s + w * c] : [w * c - l * s, w * s + l * c]);
    const buf = chunk.roof;
    const cos = 1 / Math.hypot(1, pitch);
    const order = (p: number[][], uv: Vec2[], n: number[]) => {
      // 外から見て反時計回りにそろえる
      const e1 = [p[1][0] - p[0][0], p[1][1] - p[0][1], p[1][2] - p[0][2]];
      const e2 = [p[2][0] - p[0][0], p[2][1] - p[0][1], p[2][2] - p[0][2]];
      const k = (e1[1] * e2[2] - e1[2] * e2[1]) * n[0] + (e1[2] * e2[0] - e1[0] * e2[2]) * n[1] + (e1[0] * e2[1] - e1[1] * e2[0]) * n[2];
      return k < 0 ? ([[...p].reverse(), [...uv].reverse()] as const) : ([p, uv] as const);
    };
    const face = (p: number[][], uv: Vec2[], n: number[], i = info, t = color, cast = true, to = buf) => {
      const [a, b] = order(p, uv, n);
      quad(to, a, n, b, i, t, cast);
    };
    const run = (half + out) / cos;
    for (const sgn of [-1, 1]) {
      const w = mid + sgn * (half + out);
      const [nx, nz] = dir(0, sgn);
      const n = [nx * pitch * cos, cos, nz * pitch * cos];
      const p = [at(l0 - out, w, edge), at(l1 + out, w, edge), at(l1 - cut, mid, ridge), at(l0 + cut, mid, ridge)];
      const uv: Vec2[] = [[l0 - out, 0], [l1 + out, 0], [l1 - cut, run], [l0 + cut, run]];
      face(p, uv, n);
      // 南を向く面の太陽光パネル
      const rows = Math.max(1, Math.floor((run * 0.62) / 1.65)) * 1.65;
      const m = Math.min((l1 - l0) * 0.36, (l1 - l0) / 2 + out - (0.2 + rows / run) * (cut + out) - 0.3);
      if (solar && nz > 0.35 && m > 1.2) {
        const lc = (l0 + l1) / 2;
        const up = (k: number, l: number) => {
          const q = at(l, w - sgn * (half + out) * k, edge + (ridge - edge) * k);
          return [q[0] + n[0] * 0.09, q[1] + n[1] * 0.09, q[2] + n[2] * 0.09];
        };
        const cols = Math.max(2, Math.round(m * 2));
        face([up(0.2, lc - m), up(0.2, lc + m), up(0.2 + rows / run, lc + m), up(0.2 + rows / run, lc - m)], [[0, 0], [cols, 0], [cols, rows], [0, rows]], n, [0, 0, seed, ROOF.solar], color, false);
      }
    }
    for (const sgn of [-1, 1]) {
      const l = sgn < 0 ? l0 : l1;
      const [nx, nz] = dir(sgn, 0);
      if (hip) {
        const apex = sgn < 0 ? l0 + cut : l1 - cut;
        const k = (ridge - edge) / (cut + out);
        const m = 1 / Math.hypot(1, k);
        face([at(l + sgn * out, w0 - out, edge), at(l + sgn * out, w1 + out, edge), at(apex, mid, ridge)], [[w0 - out, 0], [w1 + out, 0], [mid, run]], [nx * k * m, m, nz * k * m]);
      } else {
        // 妻側の三角の壁（窓の無い 1 区画を横に伸ばして貼る）
        const f = FACADES.houseSide;
        const inf = [f.layer, seed, 1, 0];
        const v1 = Math.min(0.9, (ridge - eave) / f.floor);
        const tuck = detail ? 0.08 : 0.02;
        const tri = [at(l, w0, eave - tuck), at(l, w1, eave - tuck), at(l, mid, ridge - tuck)];
        const [p, uv] = order(tri, [[3.15, 1.05], [3.85, 1.05], [3.5, 1.05 + v1]], [nx, 0, nz]);
        p.forEach((v, i) => chunk.wall.vert(v[0], v[1], v[2], [nx, 0, nz], uv[i][0], uv[i][1], inf, tint, 0.3));
        chunk.wall.fan(3);
      }
    }
    if (!detail) return;
    // 鼻隠しと軒裏
    const centre = at((l0 + l1) / 2, mid, 0);
    const small = fittingAt(centre[0], centre[2]).roof;
    const trim: RGB = seed % 3 ? linear(0xd8d5cc) : linear(0x4a4541);
    const plain = [0, 0, seed, ROOF.plain];
    const t = 0.17;
    const corner = [[l0 - out, w0 - out], [l1 + out, w0 - out], [l1 + out, w1 + out], [l0 - out, w1 + out]];
    for (let i = 0; i < 4; i++) {
      const a = corner[i];
      const b = corner[(i + 1) % 4];
      const gable = !hip && i % 2 === 1;
      const [nx, nz] = dir(i === 1 ? 1 : i === 3 ? -1 : 0, i === 0 ? -1 : i === 2 ? 1 : 0);
      if (gable) {
        // 破風: 勾配に沿った板
        const m = [a[0], mid];
        face([at(a[0], a[1], edge - t), at(m[0], m[1], ridge - t), at(m[0], m[1], ridge), at(a[0], a[1], edge)], [[0, 0], [1, 0], [1, 1], [0, 1]], [nx, 0, nz], plain, trim, false, small);
        face([at(m[0], m[1], ridge - t), at(b[0], b[1], edge - t), at(b[0], b[1], edge), at(m[0], m[1], ridge)], [[0, 0], [1, 0], [1, 1], [0, 1]], [nx, 0, nz], plain, trim, false, small);
      } else face([at(a[0], a[1], edge - t), at(b[0], b[1], edge - t), at(b[0], b[1], edge), at(a[0], a[1], edge)], [[0, 0], [1, 0], [1, 1], [0, 1]], [nx, 0, nz], plain, trim, false, small);
    }
    if (hip) face(corner.map(([l, w]) => at(l, w, edge - t)), [[0, 0], [1, 0], [1, 1], [0, 1]], DOWN, plain, linear(0xb8b4aa), true, small);
    else {
      for (const sgn of [-1, 1]) {
        const w = mid + sgn * (half + out);
        const [nx, nz] = dir(0, sgn);
        face([at(l0 - out, w, edge - t), at(l1 + out, w, edge - t), at(l1 + out, mid, ridge - t), at(l0 - out, mid, ridge - t)], [[0, 0], [1, 0], [1, 1], [0, 1]], [-nx * pitch * cos, -cos, -nz * pitch * cos], plain, linear(0xb8b4aa), true, small);
      }
    }
  };

  /** 屋上の機械・塔屋などの箱。壁の素材の equip（屋上の機械）を各面に貼る */
  const box = (chunk: Chunk, x: number, z: number, ang: number, w: number, d: number, y: number, h: number, row: number, tint: RGB, seed: number, lid: RGB) => {
    const c = Math.cos(ang);
    const s = Math.sin(ang);
    const p: Vec2[] = [[-w / 2, -d / 2], [w / 2, -d / 2], [w / 2, d / 2], [-w / 2, d / 2]].map(([u, v]) => [x + u * c - v * s, z + u * s + v * c]);
    const ring = ringOf(p, true);
    for (let i = 0; i < 4; i++) {
      // 室外機の羽根は正面だけ。横は無地の板、裏は放熱板
      const plain = row === 0 && i % 2 === (w > d ? 1 : 0);
      wall(chunk.wall, ring[i], ring[(i + 1) % 4], y, y + h, y, 'equip', row === 0 && !plain && i > 1 ? 1 : row, 1, tint, seed, { stain: 0, cast: fine, ...(plain && { shift: 0.012, spans: 0.05 }) });
    }
    const info = [0, 0, seed, ROOF.plain];
    for (const [px, pz] of [...ring].reverse()) chunk.roof.vert(px, y + h, pz, UP, 0, 0, info, lid);
    chunk.roof.fan(4, false);
  };

  /** 平らな屋根の素材。写真が合う屋根は写真の色と濃淡を使い、合わない屋根はありふれた色にして、どちらにも継ぎ目や汚れを重ねる */
  const flatSkin = (roof: RoofInfo, st: Style, area: number, h: number, seed: number, plain: RGB): { info: number[]; tint: number[] } => {
    if (!detail) return roof.photo ? { info: [roof.dx & 255, roof.dz & 255, seed, ROOF.photo], tint: roof.color } : { info: [0, 0, seed, ROOF.concrete], tint: plain };
    const kind = st.main === 'metal' || (st.shop === 0 && h < 9 && area > 420) ? ROOF.deck : seed % 9 < 4 ? ROOF.sheet : ROOF.concrete;
    return { info: [roof.dx & 255, roof.dz & 255, seed, kind], tint: [...(roof.fit ? roof.base : linear(FLAT_ROOF[seed % FLAT_ROOF.length])), roof.fit] };
  };

  /** 陸屋根。縁の立ち上がり（パラペット）と、屋上の機械 */
  const flatRoof = (chunk: Chunk, small: Chunk, rings: Vec2[][], y: number, lip: number, area: number, h: number, skin: { info: number[]; tint: number[] }, seed: number, tint: RGB, machines: boolean) => {
    plate(rings[0], rings.slice(1), y, skin.info, skin.tint);
    if (lip > 0) {
      const cap = linear([0x9a9994, 0x8b8a86, 0xa6a49e][seed % 3]);
      const pi = [0, 0, seed, ROOF.plain];
      const t = 0.3;
      for (const ring of rings) {
        const n = ring.length;
        const norm = ring.map((a, i): Vec2 => {
          const b = ring[(i + 1) % n];
          const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
          return [(b[1] - a[1]) / l, -(b[0] - a[0]) / l];
        });
        const inner = ring.map((p, i): Vec2 => {
          const a = norm[(i + n - 1) % n];
          const b = norm[i];
          const k = t / Math.max(0.35, 1 + a[0] * b[0] + a[1] * b[1]);
          return [p[0] - (a[0] + b[0]) * k, p[1] - (a[1] + b[1]) * k];
        });
        for (let i = 0; i < n; i++) {
          const j = (i + 1) % n;
          const [a, b, c, d] = [ring[i], ring[j], inner[j], inner[i]];
          quad(small.roof, [[a[0], y + lip, a[1]], [d[0], y + lip, d[1]], [c[0], y + lip, c[1]], [b[0], y + lip, b[1]]], UP, [[0, 0], [0, 0], [0, 0], [0, 0]], pi, cap, false);
          quad(small.roof, [[d[0], y, d[1]], [c[0], y, c[1]], [c[0], y + lip, c[1]], [d[0], y + lip, d[1]]], [-norm[i][0], 0, -norm[i][1]], [[0, 0], [0, 0], [0, 0], [0, 0]], pi, cap, fine);
        }
      }
    }
    if (!machines || area < 120) return;
    const ang = mainAngle(rings[0]);
    const c = Math.cos(ang);
    const s = Math.sin(ang);
    const us = rings[0].map(([x, z]) => x * c + z * s);
    const vs = rings[0].map(([x, z]) => -x * s + z * c);
    const [u0, u1, v0, v1] = [Math.min(...us), Math.max(...us), Math.min(...vs), Math.max(...vs)];
    const place = (u: number, v: number, w: number, d: number, tall: number, row: number, color2: RGB) => {
      const ok = [[-1, -1], [1, -1], [1, 1], [-1, 1]].every(([a, b]) => {
        const uu = u + a * (w / 2 + 0.7);
        const vv = v + b * (d / 2 + 0.7);
        const x = uu * c - vv * s;
        const z = uu * s + vv * c;
        return pointInPolygon(x, z, rings[0]) && !rings.slice(1).some((r) => pointInPolygon(x, z, r));
      });
      if (ok) box(w > 3 ? chunk : small, u * c - v * s, u * s + v * c, ang, w, d, y, tall, row, color2, (seed + Math.floor(rand() * 200)) & 255, row === 3 ? linear(0x9b9992) : color2);
      return ok;
    };
    const L = u1 - u0;
    const W = v1 - v0;
    if (h > 8.5 && area > 160) place(u0 + L * (0.25 + 0.5 * rand()), v0 + W * (rand() < 0.5 ? 0.3 : 0.7), Math.min(6, L * 0.25), Math.min(4.2, W * 0.4), 2.7, 3, tint);
    if (h > 11 && rand() < 0.5) place(u0 + L * (0.15 + 0.7 * rand()), v0 + W * 0.5, 2.6, 2.2, 2.3, 2, linear(EQUIP[0]));
    // 室外機は向きをそろえて列に並ぶ
    const groups = Math.min(7, Math.floor(area / 170));
    for (let g = 0; g < groups; g++) {
      const v = v0 + W * (0.2 + 0.6 * rand());
      const big = rand() < 0.4;
      const [w, d, tall] = big ? [1.3, 0.85, 1.65] : [0.95, 0.4, 0.85];
      let u = u0 + L * (0.08 + 0.7 * rand());
      const k = 2 + Math.floor(rand() * 6);
      for (let i = 0; i < k; i++, u += w + 0.18) place(u, v, w, d, tall, 0, linear(EQUIP[(seed + g) % 3]));
    }
    if (area > 700) for (let i = 0; i < Math.min(4, area / 900); i++) place(u0 + L * (0.12 + 0.76 * rand()), v0 + W * (0.25 + 0.5 * rand()), 4 + rand() * 4, 2.2 + rand(), 1.9, 1, linear(EQUIP[i % 3]));
  };

  /** 無壁舎（カーポート・駐輪場・渡り廊下）: 薄い屋根と柱 */
  const canopy = (chunk: Chunk, small: Chunk, ring: Vec2[], y: number, color: RGB, seed: number) => {
    const t = 0.14;
    const info = [0, 0, seed, ROOF.metal];
    const plain = [0, 0, seed, ROOF.plain];
    plate(ring, [], y, info, color);
    const n = ring.length;
    const trim = linear(0x9a9b9a);
    for (let i = 0; i < n; i++) {
      const a = ring[i];
      const b = ring[(i + 1) % n];
      const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      quad(small.roof, [[b[0], y - t, b[1]], [a[0], y - t, a[1]], [a[0], y, a[1]], [b[0], y, b[1]]], [(b[1] - a[1]) / l, 0, -(b[0] - a[0]) / l], [[0, 0], [1, 0], [1, 1], [0, 1]], plain, trim, false);
    }
    // 裏の面。影はこの面が落とす
    const first = chunk.roof.count;
    for (const [x, z] of ring) chunk.roof.vert(x, y - t, z, DOWN, 0, 0, plain, linear(0x8d8f8e));
    for (const k of THREE.ShapeUtils.triangulateShape(ring.map(([x, z]) => new THREE.Vector2(x, z)), [])) {
      if (signedArea(k.map((i) => ring[i])) < 0) k.reverse();
      chunk.roof.idx.push(first + k[0], first + k[1], first + k[2]);
    }
    if (!detail) return;
    // 柱は細い 3 角柱。輪郭の角から少し内側に立てる
    const cx = ring.reduce((p, v) => p + v[0], 0) / n;
    const cz = ring.reduce((p, v) => p + v[1], 0) / n;
    const step = Math.max(1, Math.floor(n / 6));
    for (let i = 0; i < n; i += step) {
      const d = Math.hypot(cx - ring[i][0], cz - ring[i][1]) || 1;
      const px = ring[i][0] + ((cx - ring[i][0]) / d) * 0.35;
      const pz = ring[i][1] + ((cz - ring[i][1]) / d) * 0.35;
      const g = world.terrainHeight(px, pz) - 0.2;
      for (let k = 0; k < 3; k++) {
        const a0 = (k * 2 * Math.PI) / 3;
        const a1 = ((k + 1) * 2 * Math.PI) / 3;
        const m = (a0 + a1) / 2;
        const p0 = [px + Math.cos(a0) * 0.07, pz + Math.sin(a0) * 0.07];
        const p1 = [px + Math.cos(a1) * 0.07, pz + Math.sin(a1) * 0.07];
        quad(small.roof, [[p1[0], g, p1[1]], [p0[0], g, p0[1]], [p0[0], y - t, p0[1]], [p1[0], y - t, p1[1]]], [Math.cos(m), 0, Math.sin(m)], [[0, 0], [0, 0], [0, 0], [0, 0]], plain, trim, fine);
      }
    }
  };

  /** 家の屋根の色。写真に写っていない家は、よくある屋根の色から選ぶ */
  const pitchedColor = (info: RoofInfo, seed: number): RGB => (info.photo ? info.color : linear(HOUSE_ROOF[seed % HOUSE_ROOF.length]));

  const none: RoofInfo = { dx: 0, dz: 0, color: linear(0x8f8d86), photo: false, base: linear(0x8f8d86), fit: 0 };
  const groups = new Map<number, Obstacle[]>();
  for (const o of world.obstacles) {
    if (o.kind !== 'building' || !o.src || o.src.t === 'tower') continue;
    const b = o.src;
    if (b.m !== undefined && shapes.has(b.m)) {
      const list = groups.get(b.m);
      if (list) list.push(o);
      else groups.set(b.m, [o]);
      continue;
    }
    const ring = ringOf(o.poly, true);
    const holes = (b.hl ?? []).map((r) => ringOf(r, false));
    const area = Math.abs(signedArea(o.poly));
    const h = o.top - o.base;
    const cx = (o.minX + o.maxX) / 2;
    const cz = (o.minZ + o.maxZ) / 2;
    const seed = Math.floor(rand() * 256);
    const chunk = chunkAt(cx, cz);
    const small = detail ? fittingAt(cx, cz) : chunk;
    const roof = roofs.get(b) ?? none;
    if (b.t === 'roof' || b.t === 'carport' || b.t === 'bridge') {
      canopy(chunk, small, ring, o.top, roof.photo ? roof.color : linear(0x9b9c9b), seed);
      continue;
    }
    const st = styleOf(b, h, area, cx, cz, rand());
    const named = b.c ? NAMED_COLORS[b.c.toLowerCase()] : undefined;
    const tint = shade(named ?? st.palette[seed % st.palette.length], 0.88 + 0.22 * rand());
    const runs = runLengths(ring);
    const long = Math.max(...runs);
    if (st.pitched && b.rs !== 'flat') {
      const ang = mainAngle(ring);
      const { rects, cover } = coverRects(ring, ang);
      const short = rects.length ? Math.min(rects[0][1] - rects[0][0], rects[0][3] - rects[0][2]) : 0;
      if (cover > 0.8 && short > 2.6) {
        const pitch = Math.min(0.42 + (seed % 5) * 0.03, (h * 0.42) / (short / 2));
        const eave = o.top - (short / 2) * pitch;
        const hip = b.rs === 'hipped' || (b.rs !== 'gabled' && (seed % 100) / 100 < (b.t === 'apartments' ? 0.3 : 0.5));
        const old = seed % 7 < 2;
        const kind = old ? ROOF.kawara : seed % 5 === 4 ? ROOF.metal : ROOF.slate;
        const solar = !old && detail && rand() < 0.16;
        // 壁の上端が屋根の面から点々とのぞかないよう、少し下げる（すき間は軒裏が隠す）
        const tuck = detail ? 0.08 : 0;
        for (let i = 0; i < ring.length; i++) side(chunk.wall, st, ring[i], ring[(i + 1) % ring.length], o.base, eave - tuck, eave, tint, seed, runs[i], long, true);
        for (const r of rects) {
          const w = Math.min(r[1] - r[0], r[3] - r[2]);
          pitchedRoof(chunk, r, ang, eave, Math.min(pitch, (o.top - eave) / (w / 2)), hip, kind, seed, pitchedColor(roof, seed), tint, solar && r === rects[0]);
        }
        if (cover < 0.985) plate(ring, [], eave - 0.03, [0, 0, seed, ROOF.plain], pitchedColor(roof, seed));
        continue;
      }
    }
    // 立ち上がりは見た目だけ。着陸できる高さ（o.top）は屋上の面にそろえる
    const lip = detail && h > 4.5 && area > 60 ? (h > 12 ? 0.7 : 0.4) : 0;
    const rings = [ring, ...holes];
    for (const r of rings) {
      const run = r === ring ? runs : runLengths(r);
      for (let i = 0; i < r.length; i++) side(chunk.wall, st, r[i], r[(i + 1) % r.length], o.base, o.top + lip, o.top + lip, tint, seed, run[i], long, false, b.lv);
    }
    const skin = flatSkin(roof, st, area, h, seed, linear([0x9a9890, 0x8d8b84, 0xa8a69e, 0x7f837f][seed % 4]));
    flatRoof(chunk, small, rings, o.top, lip, area, h, skin, seed, tint, detail && st.main !== 'parking');
  }

  // 屋根の形まである建物。壁は同じ素材、屋根は写真か瓦
  for (const [m, list] of groups) {
    const shape = shapes.get(m)!;
    let main = list[0];
    let sum = 0;
    let base = 0;
    const size = (o: Obstacle) => Math.abs(signedArea(o.poly));
    for (const o of list) {
      if (size(o) > size(main)) main = o;
      base += o.base * size(o);
      sum += size(o);
    }
    base /= sum || 1;
    const b = main.src!;
    const h = Math.max(...list.map((o) => o.top - o.base));
    const seed = Math.floor(rand() * 256);
    const st = styleOf(b, h, sum, shape.x, shape.z, rand());
    const named = b.c ? NAMED_COLORS[b.c.toLowerCase()] : undefined;
    const tint = shade(named ?? st.palette[seed % st.palette.length], 0.88 + 0.22 * rand());
    const chunk = chunkAt(shape.x, shape.z);
    const at = (t: number, k: number) => [shape.x + shape.pos[t * 9 + k * 3] * 0.02, base + shape.pos[t * 9 + k * 3 + 1] * 0.02, shape.z + shape.pos[t * 9 + k * 3 + 2] * 0.02];
    const turn = mainAngle(main.poly);
    const roofAt = (x: number, z: number) => list.find((o) => pointInPolygon(x, z, o.poly))?.src ?? b;
    const count = shape.kind.length;
    let long = 0;
    const starts: number[] = [];
    for (let t = 0; t < count; t++) if (shape.kind[t] & 128) starts.push(t);
    const walls = starts.map((t0, i) => {
      let t1 = starts[i + 1] ?? count;
      while (t1 > t0 + 1 && (shape.kind[t1 - 1] & 127) !== 0) t1--;
      const [p, q2, r] = [at(t0, 0), at(t0, 1), at(t0, 2)];
      let nx = (q2[1] - p[1]) * (r[2] - p[2]) - (q2[2] - p[2]) * (r[1] - p[1]);
      let nz = (q2[0] - p[0]) * (r[1] - p[1]) - (q2[1] - p[1]) * (r[0] - p[0]);
      const l = Math.hypot(nx, nz) || 1;
      nx /= l;
      nz /= l;
      let u0 = Infinity, u1 = -Infinity, top = -Infinity;
      for (let t = t0; t < t1; t++) {
        for (let k = 0; k < 3; k++) {
          const v = at(t, k);
          const u = v[0] * nz - v[2] * nx;
          u0 = Math.min(u0, u);
          u1 = Math.max(u1, u);
          top = Math.max(top, v[1]);
        }
      }
      long = Math.max(long, u1 - u0);
      return { t0, t1, nx, nz, u0, u1, top };
    });
    for (const w of walls) {
      const len = w.u1 - w.u0;
      const wallH = Math.max(1, w.top - base);
      const f = FACADES[facadeOf(st, w.nx, w.nz, len, len, long, wallH, seed)[0]];
      const spans = Math.max(1, Math.round(len / f.span));
      const floors = Math.max(1, Math.round(wallH / f.floor));
      const row = st.pitched && (seed >> 3) % 2 ? 2 : 0;
      const info = [f.layer, seed, 2 * row, Math.round((st.pitched ? 0 : st.stain) * 255)];
      const paint = [...tint, Math.min(255, spans)];
      const corners = new Map<string, number>();
      for (let t = w.t0; t < w.t1; t++) {
        for (let k = 0; k < 3; k++) {
          const v = at(t, k);
          const key = v.join();
          let i = corners.get(key);
          if (i === undefined) {
            corners.set(key, (i = chunk.wall.count));
            const low = v[1] < base + 0.06;
            const y = low ? Math.min(base, world.terrainHeight(v[0], v[2])) - 0.4 : v[1];
            chunk.wall.vert(v[0], y, v[2], [w.nx, 0, w.nz], (seed % 4) + ((v[0] * w.nz - v[2] * w.nx - w.u0) / (len || 1)) * spans, row + (low ? 0 : ((v[1] - base) / wallH) * floors), info, paint, w.top - y);
          }
          chunk.wall.idx.push(i);
        }
      }
    }
    const corners = detail ? new Map<string, number>() : undefined;
    for (let t = 0; t < count; t++) {
      const kind = shape.kind[t] & 127;
      if (kind === 0) continue;
      const [p, q2, r] = [at(t, 0), at(t, 1), at(t, 2)];
      const src = roofAt((p[0] + q2[0] + r[0]) / 3, (p[2] + q2[2] + r[2]) / 3);
      const info = roofs.get(src) ?? none;
      const flat = kind === 1 || (!st.pitched && info.photo);
      if (flat) {
        const n = kind === 1 ? UP : faceNormal(p, q2, r);
        const skin = flatSkin(info, st, sum, h, seed, info.color);
        flatTri([[p[0], p[2]], [q2[0], q2[2]], [r[0], r[2]]], [p[1], q2[1], r[1]], skin.info, skin.tint, turn, n, corners);
      } else slope(chunk, [p, q2, r], [0, 0, seed, !st.pitched ? ROOF.metal : seed % 7 < 2 ? ROOF.kawara : ROOF.slate], pitchedColor(info, seed));
    }
  }

  function slope(chunk: Chunk, p: number[][], info: number[], color: RGB) {
    const n = faceNormal(p[0], p[1], p[2]);
    const h = Math.hypot(n[0], n[2]) || 1;
    // 横 = 棟と平行、縦 = 斜面に沿って上へ
    quad(chunk.roof, p, n, p.map((v): Vec2 => [(v[0] * n[2] - v[2] * n[0]) / h, v[1] / h]), info, color);
  }

  const group = new THREE.Group();
  group.name = 'buildings';
  const add = (g: THREE.BufferGeometry, mat: THREE.Material, name: string) => {
    if (!g.index!.count) return [];
    const mesh = new THREE.Mesh(g, mat);
    mesh.name = name;
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    // 地面より先に描き、建物に隠れる地面の計算を省く
    if (detail) mesh.renderOrder = -0.25;
    const cast = g.userData.cast as number;
    mesh.castShadow = cast > 0;
    mesh.onBeforeShadow = () => g.setDrawRange(0, cast);
    mesh.onAfterShadow = () => g.setDrawRange(0, Infinity);
    group.add(mesh);
    return [mesh];
  };
  const wallNames = { uv: 'facadeUv', info: 'facadeInfo', tint: 'facadeTint', top: 'facadeTop' };
  const roofNames = { uv: 'roofUv', info: 'roofInfo', tint: 'roofColor' };
  for (const [tile, c] of chunks) {
    const walls = c.wall.geometry(wallNames);
    if (detail) {
      const face = sortByFacing(walls);
      for (const m of add(walls, material, 'walls')) m.onBeforeRender = (_r, _s, camera) => face(camera);
    } else add(walls, material, 'walls');
    add(c.roof.geometry(roofNames), roofMaterial(ctx, tile), 'roofs');
  }
  // 組み立てに使った配列は、下の関数が残る間ずっと捨てられずに残るので、ここで手放す
  chunks.clear();
  if (!fittings.size) return { object: group };

  const plain = roofMaterial(ctx, tiles.tiles[0]);
  const cells = [...fittings.values()].map((c) => {
    const meshes = [...add(c.wall.geometry(wallNames), material, 'fittings'), ...add(c.roof.geometry(roofNames), plain, 'fittings')];
    const box = new THREE.Box3();
    for (const m of meshes) box.union(m.geometry.boundingBox!);
    return { meshes, box };
  });
  fittings.clear();
  // 初めて見えたときに引っかからないよう、1 フレームに 1 区画ずつ GPU へ送っておく
  let sent = 0;
  return {
    object: group,
    update(camera) {
      cells.forEach(({ meshes, box }, i) => {
        const show = i === sent || box.distanceToPoint(camera.position) < q.buildings.fittings;
        for (const m of meshes) {
          m.visible = show;
          m.frustumCulled = i !== sent;
        }
      });
      sent++;
    },
  };
}

function faceNormal(a: number[], b: number[], c: number[]): number[] {
  const n = [(b[1] - a[1]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[1] - a[1]), (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]), (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])];
  const l = Math.hypot(n[0], n[1], n[2]) || 1;
  return n.map((v) => v / l);
}

/** 凸多角形 [x, z, y] を軸に平行な線で切る */
function clip(p: number[][], axis: 0 | 1, at: number, sign: 1 | -1): number[][] {
  const out: number[][] = [];
  for (let i = 0; i < p.length; i++) {
    const a = p[(i + p.length - 1) % p.length];
    const b = p[i];
    const da = (a[axis] - at) * sign;
    const db = (b[axis] - at) * sign;
    if (da >= 0 !== db >= 0) {
      const t = da / (da - db);
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]);
    }
    if (db >= 0) out.push(b);
  }
  return out;
}
