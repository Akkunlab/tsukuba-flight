// 道の舗装と白線、歩道、駐車場。航空写真の道の上に、くっきりした面を敷く。
// 面は奥行きを書かずに、下の道から順に重ね塗りするので、交差点で面どうしがちらつかない。
// 白線は、1 画素に入る割合を計算して塗る（遠くでもぎざぎざせず、細くなった分だけ薄くなる）。遠くでは写真の道に溶ける。
// 形のデータは scripts/data/build-roads.py。
import * as THREE from 'three';
import type { World } from '../sim/world';
import { loadSized } from './ktx2';
import type { BuildContext, WorldPart } from './part';
import type { StreetsFile } from './streets';
import { canvasTex, rng } from './textures';
import { LANE, SHOULDER } from './traffic';

/** public/data/roads.json の中身。長さと座標は 0.1 m 単位 */
interface RoadsFile {
  /** streets.json の道ごとに、線を消す区間 [始, 終, …]（中心線・左の端・右の端）と、広がる区間 [始, 終, 左へ, 右へ, …] */
  roads: [number[], number[], number[], number[]][];
  /** 敷地の中の道と歩道 [幅の半分, 点] */
  service: [number, number[]][];
  walks: [number, number[]][];
  /** 面 [0 = 駐車場・1 = 広場, 輪郭] */
  areas: [number, number[]][];
  /** 駐車枠の列 [角の x, z, 並ぶ向き（0.1 度）, 台数, …] */
  rows: number[];
  /** 路面の記号 [種類, 中心, 横の半分, 縦の半分, …] */
  marks: number[];
}

let file: Promise<RoadsFile> | null = null;
/** 舗装と、とまっている車（streets.ts）の両方が使う */
export const loadRoads = () => (file ??= fetch('/data/roads.json').then((r) => r.json() as Promise<RoadsFile>));

/** 面の種類（シェーダーの vKind.x） */
const KIND = { road: 0, walk: 1, area: 2, stalls: 3, zebra: 4, stop: 5, glyph: 6, corner: 7 } as const;
/** 記号の番号のうち、絵から取る物の始まり（scripts/data/build-roads.py と同じ） */
const FIRST_GLYPH = 2;
/** 1 台分の駐車枠 [m] */
const STALL_W = 2.5;
const STALL_D = 5;
/** 地面から持ち上げる高さ [m] */
const LIFT = 0.06;
/** 描く区画の数（横・縦） */
const COLS = 3;
const ROWS = 4;

/** 地面の三角形（ground.ts の 10 m の格子）と同じ高さを返す。面が地面にめり込まないように使う */
function groundSampler(world: World, cols: number, rows: number) {
  const n = world.data.near;
  const nx = cols * Math.round((n.maxX - n.minX) / cols / 10);
  const nz = rows * Math.round((n.maxZ - n.minZ) / rows / 10);
  const [sx, sz] = [(n.maxX - n.minX) / nx, (n.maxZ - n.minZ) / nz];
  const h = new Float32Array((nx + 1) * (nz + 1));
  for (let j = 0; j <= nz; j++) for (let i = 0; i <= nx; i++) h[j * (nx + 1) + i] = world.terrainHeight(n.minX + i * sx, n.minZ + j * sz);
  return (x: number, z: number) => {
    const fx = Math.min(nx - 0.001, Math.max(0, (x - n.minX) / sx));
    const fz = Math.min(nz - 0.001, Math.max(0, (z - n.minZ) / sz));
    const k = Math.floor(fz) * (nx + 1) + Math.floor(fx);
    const [u, v] = [fx % 1, fz % 1];
    const [b, c] = [h[k + 1], h[k + nx + 1]];
    return u + v <= 1 ? h[k] + (b - h[k]) * u + (c - h[k]) * v : h[k + nx + 2] + (c - h[k + nx + 2]) * (1 - u) + (b - h[k + nx + 2]) * (1 - v);
  };
}

/** 1 区画ぶんの頂点 */
class Patch {
  private size = 4096;
  n = 0;
  pos = new Float32Array(this.size * 3);
  uv = new Float32Array(this.size * 2);
  kind = new Uint8Array(this.size * 4);
  show = new Uint8Array(this.size * 4);
  edge = new Uint16Array(this.size * 2);
  tint = new Uint8Array(this.size * 4);
  index: number[] = [];

  add(x: number, y: number, z: number, u: number, v: number, s: Style, tint: ArrayLike<number>, left: number, right: number): number {
    if (this.n === this.size) {
      this.size *= 2;
      const grow = <T extends Float32Array | Uint8Array | Uint16Array>(a: T, b: T) => (b.set(a), b);
      this.pos = grow(this.pos, new Float32Array(this.size * 3));
      this.uv = grow(this.uv, new Float32Array(this.size * 2));
      this.kind = grow(this.kind, new Uint8Array(this.size * 4));
      this.show = grow(this.show, new Uint8Array(this.size * 4));
      this.edge = grow(this.edge, new Uint16Array(this.size * 2));
      this.tint = grow(this.tint, new Uint8Array(this.size * 4));
    }
    const i = this.n++;
    const [i2, i3, i4] = [i * 2, i * 3, i * 4];
    this.pos[i3] = x;
    this.pos[i3 + 1] = y;
    this.pos[i3 + 2] = z;
    this.uv[i2] = u;
    this.uv[i2 + 1] = v;
    this.kind[i4] = s.kind;
    this.kind[i4 + 1] = s.a;
    this.kind[i4 + 2] = s.b;
    this.kind[i4 + 3] = s.lane * 20;
    this.show[i4] = s.center;
    this.show[i4 + 1] = s.left;
    this.show[i4 + 2] = s.right;
    this.show[i4 + 3] = s.shoulder * 20;
    this.edge[i2] = left * 100;
    this.edge[i2 + 1] = right * 100;
    this.tint[i4] = tint[0];
    this.tint[i4 + 1] = tint[1];
    this.tint[i4 + 2] = tint[2];
    this.tint[i4 + 3] = s.random * 255;
    return i;
  }

  geometry(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos.slice(0, this.n * 3), 3));
    g.setAttribute('aRoad', new THREE.BufferAttribute(this.uv.slice(0, this.n * 2), 2));
    g.setAttribute('aKind', new THREE.BufferAttribute(this.kind.slice(0, this.n * 4), 4));
    g.setAttribute('aShow', new THREE.BufferAttribute(this.show.slice(0, this.n * 4), 4));
    g.setAttribute('aEdge', new THREE.BufferAttribute(this.edge.slice(0, this.n * 2), 2));
    g.setAttribute('aTint', new THREE.BufferAttribute(this.tint.slice(0, this.n * 4), 4, true));
    g.setIndex(this.index);
    return g;
  }
}

/** 面 1 枚に共通の決めごと。a・b の意味は種類ごとに違う（道なら、a = 種類の番号、b = 一方通行か） */
interface Style {
  kind: number;
  a: number;
  b: number;
  /** 車線の幅と、外側の線から端まで [m] */
  lane: number;
  shoulder: number;
  /** 線を描くか（中心線・左の端・右の端）。中心線の 2 は、破線を実線にする所 */
  center: number;
  left: number;
  right: number;
  random: number;
}
const style = (kind: number, o: Partial<Style> = {}): Style => ({ kind, a: 0, b: 0, lane: 3, shoulder: 0, center: 0, left: 0, right: 0, random: 0.5, ...o });

/** 道の途中の 1 点。中心線に沿った距離・位置・左向き */
interface Row {
  s: number;
  x: number;
  z: number;
  lx: number;
  lz: number;
}

const inSpans = (spans: number[], s: number) => {
  for (let i = 0; i < spans.length; i += 2) if (s > spans[i] && s < spans[i + 1]) return true;
  return false;
};

class Sheet {
  readonly patches = Array.from({ length: COLS * ROWS }, () => new Patch());
  private readonly n;
  readonly ground: (x: number, z: number) => number;
  private readonly color: number[] = [0, 0, 0];

  constructor(private readonly ctx: BuildContext) {
    this.n = ctx.world.data.near;
    this.ground = groundSampler(ctx.world, ctx.tiles.cols, ctx.tiles.rows);
  }

  at(x: number, z: number): Patch {
    const c = Math.min(COLS - 1, Math.max(0, Math.floor(((x - this.n.minX) / (this.n.maxX - this.n.minX)) * COLS)));
    const r = Math.min(ROWS - 1, Math.max(0, Math.floor(((z - this.n.minZ) / (this.n.maxZ - this.n.minZ)) * ROWS)));
    return this.patches[r * COLS + c];
  }

  /** 写真の色。木や車が写り込んだ極端な明るさは、範囲に収める */
  tint(x: number, z: number, lo: number, hi: number): number[] {
    const c = this.ctx.photo.colorAt(x, z);
    const l = Math.max(0.004, c.r * 0.25 + c.g * 0.6 + c.b * 0.15);
    const k = Math.min(hi, Math.max(lo, l)) / l;
    this.color[0] = c.r * k;
    this.color[1] = c.g * k;
    this.color[2] = c.b * k;
    return this.color;
  }

  /** 中心線に沿った帯。地面の起伏に合わせて切り、区間の境目（breaks）では線の有無を切り替える */
  strip(pts: number[], half: (s: number, side: 0 | 1) => number, styleAt: (s: number) => Style, breaks: number[], tone: [number, number], columns: number) {
    const rows = this.rows(pts, breaks);
    if (rows.length < 2) return;
    const colors = this.smoothTint(rows, tone);
    const enc = (v: number) => Math.min(255, Math.sqrt(v) * 255);
    let last: number[] | null = null;
    let lastStyle: Style | null = null;
    let lastPatch: Patch | null = null;
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const next = rows[Math.min(rows.length - 1, i + 1)];
      const put = (p: Patch, st: Style) => {
        const [l, w] = [half(r.s, 0), half(r.s, 1)];
        const c = [enc(colors[i * 3]), enc(colors[i * 3 + 1]), enc(colors[i * 3 + 2])];
        const ids: number[] = [];
        for (let k = 0; k < columns; k++) {
          // 端を 0.2 m 広げておき、そこで面をなめらかに消す
          const u = -l - 0.2 + ((l + w + 0.4) * k) / (columns - 1);
          const [x, z] = [r.x - r.lx * u, r.z - r.lz * u];
          ids.push(p.add(x, this.ground(x, z) + LIFT, z, u, r.s, st, c, l, w));
        }
        return ids;
      };
      if (last && lastPatch && lastStyle) {
        const b = put(lastPatch, lastStyle);
        for (let k = 0; k + 1 < columns; k++) lastPatch.index.push(last[k], last[k + 1], b[k], b[k], last[k + 1], b[k + 1]);
        const st = styleAt((r.s + next.s) / 2);
        const p = this.at((r.x + next.x) / 2, (r.z + next.z) / 2);
        if (st !== lastStyle || p !== lastPatch) {
          lastStyle = st;
          lastPatch = p;
          last = i + 1 < rows.length ? put(p, st) : null;
        } else last = b;
      } else {
        lastStyle = styleAt((r.s + next.s) / 2);
        lastPatch = this.at((r.x + next.x) / 2, (r.z + next.z) / 2);
        last = put(lastPatch, lastStyle);
      }
    }
  }

  /** 折れ線を、地面とのずれが 3 cm に収まるように切る。角では左右の向きを両側の平均にする */
  private rows(pts: number[], breaks: number[]): Row[] {
    const rows: Row[] = [];
    const n = pts.length / 2;
    let s = 0;
    const cuts = [...breaks].sort((a, b) => a - b);
    let c = 0;
    const dir = (i: number) => {
      const [x, z] = [pts[i * 2 + 2] - pts[i * 2], pts[i * 2 + 3] - pts[i * 2 + 1]];
      const l = Math.hypot(x, z) || 1;
      return [x / l, z / l, l];
    };
    for (let i = 0; i + 1 < n; i++) {
      const [dx, dz, len] = dir(i);
      if (len < 0.05) continue;
      const [x0, z0] = [pts[i * 2], pts[i * 2 + 1]];
      // 角の点
      let [lx, lz] = [dz, -dx];
      if (i > 0) {
        const [px, pz] = dir(i - 1);
        const [mx, mz] = [dz + pz, -dx - px];
        const m = mx * mx + mz * mz;
        const k = m > 0.5 ? 2 / m : 1;
        [lx, lz] = [mx * k, mz * k];
      }
      rows.push({ s, x: x0, z: z0, lx, lz });
      const at = (t: number): Row => ({ s: s + t, x: x0 + dx * t, z: z0 + dz * t, lx: dz, lz: -dx });
      let from = 0;
      let fromY = this.ground(x0, z0);
      while (c < cuts.length && cuts[c] <= s + 0.05) c++;
      while (from < len - 0.01) {
        const stop = c < cuts.length && cuts[c] < s + len - 0.05 ? cuts[c] - s : len;
        let to = from;
        let toY = fromY;
        // 4 m ずつ伸ばし、途中の地面が 3 cm 以上ずれたら手前で切る
        const seen: number[] = [];
        while (to < stop) {
          const t = Math.min(stop, to + 4);
          const y = this.ground(x0 + dx * t, z0 + dz * t);
          const slope = (y - fromY) / (t - from);
          if (to > from && (t - from > 24 || seen.some((h, q) => Math.abs(h - fromY - slope * 4 * (q + 1)) > 0.03))) break;
          seen.push(y);
          to = t;
          toY = y;
        }
        if (to >= len - 0.01) break;
        rows.push(at(to));
        if (to === stop) c++;
        from = to;
        fromY = toY;
      }
      s += len;
    }
    const [dx, dz] = dir(n - 2);
    rows.push({ s, x: pts[n * 2 - 2], z: pts[n * 2 - 1], lx: dz, lz: -dx });
    return rows;
  }

  /** 道に沿った写真の色。前後にならして、車や木の影の斑点を消す */
  private smoothTint(rows: Row[], [lo, hi]: [number, number]): Float32Array {
    const raw = new Float32Array(rows.length * 3);
    rows.forEach((r, i) => raw.set(this.tint(r.x, r.z, lo, hi), i * 3));
    const out = new Float32Array(raw.length);
    for (let i = 0; i < rows.length; i++) {
      const sum = [0, 0, 0];
      let w = 0;
      for (let k = Math.max(0, i - 4); k <= Math.min(rows.length - 1, i + 4); k++) {
        const q = Math.max(0, 1 - Math.abs(rows[k].s - rows[i].s) / 45);
        for (let c = 0; c < 3; c++) sum[c] += raw[k * 3 + c] * q;
        w += q;
      }
      for (let c = 0; c < 3; c++) out[i * 3 + c] = sum[c] / w;
    }
    return out;
  }

  /** 平行四辺形。中心と、横・縦の半分の向き。uv は中心からの距離 [m] */
  quad(cx: number, cz: number, ax: number, az: number, bx: number, bz: number, st: Style, tint: ArrayLike<number>) {
    // 横断歩道の線は、どちら側から描かれているか決まっていない。面が下を向くなら左右を入れ替える
    if (ax * bz - az * bx > 0) [ax, az] = [-ax, -az];
    const [w, h] = [Math.hypot(ax, az), Math.hypot(bx, bz)];
    const cols = Math.max(1, Math.ceil(w / 2.5));
    const lines = Math.max(1, Math.ceil(h / 2.5));
    const p = this.at(cx, cz);
    const base = p.n;
    for (let j = 0; j <= lines; j++) {
      for (let i = 0; i <= cols; i++) {
        const [s, t] = [(i / cols) * 2 - 1, (j / lines) * 2 - 1];
        const [x, z] = [cx + ax * s + bx * t, cz + az * s + bz * t];
        p.add(x, this.ground(x, z) + LIFT + 0.01, z, s * w, t * h, st, tint, w, h);
      }
    }
    for (let j = 0; j < lines; j++) {
      for (let i = 0; i < cols; i++) {
        const a = base + j * (cols + 1) + i;
        p.index.push(a, a + 1, a + cols + 1, a + cols + 1, a + 1, a + cols + 2);
      }
    }
  }

  /** 多角形を、地面の格子（10 m）で切って張る */
  polygon(ring: [number, number][], st: Style, tint: ArrayLike<number>) {
    const { minX, maxX, minZ, maxZ } = this.n;
    const { cols, rows } = this.ctx.tiles;
    const sx = (maxX - minX) / (cols * Math.round((maxX - minX) / cols / 10));
    const sz = (maxZ - minZ) / (rows * Math.round((maxZ - minZ) / rows / 10));
    const xs = ring.map((p) => p[0]);
    const zs = ring.map((p) => p[1]);
    const [i0, i1] = [Math.floor((Math.min(...xs) - minX) / sx), Math.floor((Math.max(...xs) - minX) / sx)];
    const [j0, j1] = [Math.floor((Math.min(...zs) - minZ) / sz), Math.floor((Math.max(...zs) - minZ) / sz)];
    for (let j = j0; j <= j1; j++) {
      const band = clip(clip(ring, 1, minZ + j * sz, 1), 1, minZ + (j + 1) * sz, -1);
      if (band.length < 3) continue;
      for (let i = i0; i <= i1; i++) {
        const cell = clip(clip(band, 0, minX + i * sx, 1), 0, minX + (i + 1) * sx, -1);
        if (cell.length < 3) continue;
        const whole = cell.length === 4 && Math.abs((cell[2][0] - cell[0][0]) * (cell[3][1] - cell[1][1]) - (cell[3][0] - cell[1][0]) * (cell[2][1] - cell[0][1])) > sx * sz * 1.99;
        const faces = whole ? [[0, 1, 2], [0, 2, 3]] : THREE.ShapeUtils.triangulateShape(cell.map(([x, z]) => new THREE.Vector2(x, z)), []);
        const p = this.at(minX + (i + 0.5) * sx, minZ + (j + 0.5) * sz);
        const base = p.n;
        for (const [x, z] of cell) p.add(x, this.ground(x, z) + LIFT, z, x, z, st, tint, 0, 0);
        for (const f of faces) {
          const [a, b, c] = f.map((k) => cell[k]);
          const up = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]) < 0;
          p.index.push(base + f[0], base + f[up ? 1 : 2], base + f[up ? 2 : 1]);
        }
      }
    }
  }
}

/** 軸に沿った線の片側だけを残す（side = 1 なら値の大きい側） */
function clip(poly: [number, number][], axis: 0 | 1, v: number, side: 1 | -1): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[(i + poly.length - 1) % poly.length];
    const b = poly[i];
    const [ia, ib] = [(a[axis] - v) * side >= 0, (b[axis] - v) * side >= 0];
    if (ia !== ib) {
      const t = (v - a[axis]) / (b[axis] - a[axis]);
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
    if (ib) out.push(b);
  }
  return out;
}

/** 角を丸めるとき、交差点から見た道 1 本 */
interface Arm {
  /** 道の番号（-1 は敷地の道）と、交差点の位置（道に沿った距離）、向き（1 = 道の終わりへ） */
  road: number;
  s: number;
  way: 1 | -1;
  dx: number;
  dz: number;
  half: number;
  cls: number;
  oneway: number;
}

/** 交差点の角を丸める面を敷き、その間の道の端の線を消す区間を足す */
function roundCorners(sheet: Sheet, lines: { pts: number[]; half: number; cls: number; oneway: number; road: number }[], open: { l: number[]; r: number[] }[]) {
  const keyOf = (x: number, z: number) => (Math.round(x * 10) + 40000) * 100000 + Math.round(z * 10) + 40000;
  const seen = new Set<number>();
  const nodes = new Map<number, Arm[]>();
  for (const { pts } of lines) {
    for (let i = 0; i < pts.length; i += 2) {
      const key = keyOf(pts[i], pts[i + 1]);
      if (seen.has(key)) nodes.set(key, []);
      else seen.add(key);
    }
  }
  for (const { pts, half, cls, oneway, road } of lines) {
    let s = 0;
    for (let i = 0; i < pts.length; i += 2) {
      if (i) s += Math.hypot(pts[i] - pts[i - 2], pts[i + 1] - pts[i - 1]);
      const at = nodes.get(keyOf(pts[i], pts[i + 1]));
      if (!at) continue;
      for (const way of [1, -1] as const) {
        const k = i + way * 2;
        if (k < 0 || k >= pts.length) continue;
        const [dx, dz] = [pts[k] - pts[i], pts[k + 1] - pts[i + 1]];
        const l = Math.hypot(dx, dz) || 1;
        at.push({ road, s, way, dx: dx / l, dz: dz / l, half, cls, oneway });
      }
    }
  }
  for (const [key, arms] of nodes) {
    if (arms.length < 2 || (arms.length === 2 && arms[0].road === arms[1].road)) continue;
    const [cx, cz] = [(Math.floor(key / 100000) - 40000) / 10, ((key % 100000) - 40000) / 10];
    const angle = arms.map((a) => Math.atan2(a.dz, a.dx));
    const order = arms.map((_, i) => i).sort((a, b) => angle[a] - angle[b]);
    for (let k = 0; k < order.length; k++) {
      const [i, j] = [order[k], order[(k + 1) % order.length]];
      const [a, b] = [arms[i], arms[j]];
      const gap = (angle[j] - angle[i] + Math.PI * 2) % (Math.PI * 2);
      if (gap < 0.35 || gap > 2.85) continue;
      const [sin, cos] = [Math.sin(gap), Math.cos(gap)];
      const low = Math.max(a.cls, b.cls);
      const radius = low <= 3 ? 9 : low <= 5 ? (Math.min(a.cls, b.cls) <= 3 ? 5 : 3) : 2.5;
      const reach = Math.min(12, radius / Math.tan(gap / 2));
      const along = (b.half + a.half * cos) / sin;
      if (Math.abs(along) > 30) continue;
      // 角の点 p と、そこから両方の道に沿って進んだ点の間を、丸い線で結ぶ。a から見て b のある側は、進む向きの右
      const [px, pz] = [cx - a.dz * a.half + a.dx * along, cz + a.dx * a.half + a.dz * along];
      const back = (a.half + b.half * cos) / sin;
      // 上下線の分かれた道どうしでは、中央分離帯の側（交差点の内側）に縁石を描かない
      const inner = a.oneway && b.oneway && !(a.way === -1 && b.way === 1);
      const st = style(KIND.corner, { a: low, shoulder: 1, left: low <= 3 && !inner ? 1 : 0 });
      const c = sheet.tint(cx, cz, 0.075, 0.13).map((v) => Math.sqrt(v) * 255);
      const patch = sheet.at(cx, cz);
      const depth = (reach * Math.cos(gap / 2)) / 2;
      const add = (x: number, z: number, d: number) => patch.add(x, sheet.ground(x, z) + LIFT, z, 0, 0, st, c, d, 9);
      // 扇の要は、道の舗装と重なる所まで交差点の側へずらす（境目に地面がのぞかないように）
      const pull = Math.min(1.5, Math.hypot(px - cx, pz - cz)) / (Math.hypot(px - cx, pz - cz) || 1);
      const top = add(px + (cx - px) * pull, pz + (cz - pz) * pull, depth + 1.2);
      let last = -1;
      for (let q = 0; q <= 5; q++) {
        const t = q / 5;
        const [u, w] = [(1 - t) * (1 - t) * reach, t * t * reach];
        const id = add(px + a.dx * u + b.dx * w, pz + a.dz * u + b.dz * w, 0);
        if (q) patch.index.push(top, id, last);
        last = id;
      }
      for (const [arm, far, right] of [[a, along + reach, true], [b, back + reach, false]] as const) {
        if (arm.road < 0) continue;
        const span = arm.way === 1 ? [arm.s, arm.s + far] : [arm.s - far, arm.s];
        open[arm.road][right === (arm.way === 1) ? 'r' : 'l'].push(...span);
      }
    }
  }
}

/** 矢印と「止まれ」。白い形を 1 枚の絵に並べ、濃さとして使う */
function glyphTexture(): THREE.Texture {
  const t = canvasTex(1152, 256, (g, w, h) => {
    g.fillStyle = '#000';
    g.fillRect(0, 0, w, h);
    g.fillStyle = g.strokeStyle = '#fff';
    g.lineWidth = 15;
    const shape = (x: number, points: [number, number][]) => {
      g.beginPath();
      points.forEach(([a, b], i) => (i ? g.lineTo(x + a, b) : g.moveTo(x + a, b)));
      g.fill();
    };
    const through = (x: number) => {
      g.fillRect(x + 56, 96, 15, 156);
      shape(x, [[64, 4], [94, 104], [34, 104]]);
    };
    const side = (x: number, s: 1 | -1) => {
      g.beginPath();
      g.moveTo(x + 64, 252);
      g.lineTo(x + 64, 150);
      g.quadraticCurveTo(x + 64, 100, x + 64 + s * 28, 96);
      g.stroke();
      shape(x, [[64 + s * 60, 90], [64 + s * 22, 42], [64 + s * 22, 142]]);
    };
    through(0);
    side(128, -1);
    side(256, 1);
    through(384);
    side(384, -1);
    through(512);
    side(512, 1);
    g.font = '900 100px "Hiragino Kaku Gothic ProN", "Yu Gothic", "Meiryo", sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    [...'止まれ'].forEach((c, i) => {
      g.save();
      g.translate(1024 + 64, 43 + i * 85);
      g.scale(1.2, 0.86);
      g.fillText(c, 0, 0);
      g.restore();
    });
  }, false);
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  return t;
}

const VERTEX_PARS = /* glsl */ `
attribute vec2 aRoad;
attribute vec4 aKind;
attribute vec4 aShow;
attribute vec2 aEdge;
attribute vec4 aTint;
varying vec2 vRoad;
varying vec2 vEdge;
varying vec3 vTint;
varying vec3 vPlace;
flat varying vec4 vKind;
flat varying vec4 vShow;
flat varying float vRandom;
`;

const VERTEX = /* glsl */ `
#include <begin_vertex>
vRoad = aRoad;
vEdge = aEdge * 0.01;
vTint = aTint.rgb;
vPlace = position;
vKind = aKind;
vShow = aShow;
vRandom = aTint.a;
`;

const FRAGMENT_PARS = /* glsl */ `
varying vec2 vRoad;
varying vec2 vEdge;
varying vec3 vTint;
varying vec3 vPlace;
flat varying vec4 vKind;
flat varying vec4 vShow;
flat varying float vRandom;
uniform sampler2D tAsphalt, tMacro, tGlyph, tfLight;
uniform vec4 tfLightUv;
uniform vec2 uFade;
/** 中心 c・半幅 h の帯が、幅 w の画素に入る割合 */
float tfBand(float x, float c, float h, float w) { return max(0.0, min(x + w * 0.5, c + h) - max(x - w * 0.5, c - h)) / w; }
/** 周期 period ごとに on だけ塗る縞が、幅 w の画素に入る割合 */
float tfComb(float x, float period, float on, float w) {
  vec2 e = vec2(x - w * 0.5, x + w * 0.5);
  vec2 k = floor(e / period);
  vec2 i = k * on + min(e - k * period, vec2(on));
  return (i.y - i.x) / w;
}
float tfHash(vec2 p) { return fract(sin(dot(p, vec2(41.3, 289.1))) * 43758.5); }
`;

const FRAGMENT = /* glsl */ `
vec2 tfP = vPlace.xz;
float tfDist = distance(vPlace, cameraPosition);
if (tfDist > uFade.y) discard;
vec4 tfL = texture2D(tfLight, tfP * tfLightUv.zw + tfLightUv.xy);
float tfBakedSun = tfL.r;
float tfSky = tfL.a;
vec2 fw = vec2(length(vec2(dFdx(vRoad.x), dFdy(vRoad.x))), length(vec2(dFdx(vRoad.y), dFdy(vRoad.y)))) + 0.01;
vec4 a1 = texture2D(tAsphalt, tfP / 4.3);
vec4 m1 = texture2D(tMacro, tfP / 29.0);
vec4 m2 = texture2D(tMacro, mat2(0.8, 0.6, -0.6, 0.8) * tfP / 147.0);
int kind = int(vKind.x + 0.5);
// 遠くの細い三角形では、頂点の色が外側へ引き延ばされて 1 を大きく超え、光の点になる。範囲に収める
vec3 photo = clamp(vTint, 0.0, 1.0);
photo *= photo;
float bright = dot(photo, vec3(0.25, 0.6, 0.15));
float grain = 0.3 + 1.4 * a1.r;
float tfRough = 0.9;
float cover = 1.0;
float white = 0.0;
float yellow = 0.0;
// アスファルト。写真の明るさと色味を少し残し、大きなまだら・骨材の粒を重ねる
vec3 asphalt = mix(vec3(bright), photo, 0.45) * (0.72 + 0.56 * m1.r) * (0.76 + 0.48 * m2.g) * grain;
vec3 color = asphalt;
float dl = vRoad.x + vEdge.x;
float dr = vEdge.y - vRoad.x;
if (kind == 0 || kind == 7) {
  float cls = vKind.y;
  float lane = vKind.w * 0.05;
  float shoulder = vShow.w * 0.05;
  float edge = min(dl, dr);
  float major = step(cls, 3.5);
  // 車輪の通る所は磨かれて明るく、車線のまん中は油で暗い
  float x = mod(dl - shoulder + lane * 64.0, max(lane, 0.5)) - lane * 0.5;
  float track = exp(-pow2((abs(x) - 0.82) * 3.2)) - 0.9 * exp(-pow2(x * 2.6));
  color *= 1.0 + 0.13 * track * (0.4 + 1.2 * m1.g) * step(cls, 4.5) * float(kind == 0) * (1.0 - smoothstep(1.0, 2.6, fw.x));
  if (kind == 0) {
    // 掘り返して埋め直した跡と、マンホール
    float block = floor(vRoad.y / 27.0);
    vec2 r = vec2(tfHash(vec2(block, vRandom * 91.0)), tfHash(vec2(block + 0.5, vRandom * 57.0)));
    if (r.x < 0.34) {
      float size = 2.0 + 9.0 * r.y;
      float middle = (r.y - 0.5) * (vEdge.x + vEdge.y - 2.6) + (vEdge.y - vEdge.x) * 0.5;
      float inside = tfBand(vRoad.x, middle, 0.7 + 0.9 * r.x * 2.9, fw.x) * tfBand(vRoad.y, (block + 0.5) * 27.0, size, fw.y);
      color *= 1.0 - (r.y < 0.7 ? 0.24 : -0.16) * inside;
    }
    vec2 hole = vec2(vRoad.x - (r.y - 0.5) * 1.6 * lane, vRoad.y - (block + r.x * 0.8 + 0.1) * 27.0);
    float ring = length(hole);
    float px = max(fw.x, fw.y);
    color *= 1.0 - 0.45 * clamp(0.5 - (ring - 0.34) / px, 0.0, 1.0) * step(r.y, 0.6);
    // 白線
    float dash = max(vShow.x - 1.0, tfComb(vRoad.y, 10.0, 5.0, fw.y)) * step(0.5, vShow.x);
    float across = dl - shoulder;
    float width = vEdge.x + vEdge.y - shoulder * 2.0;
    float oneway = vKind.z;
    if (major > 0.5) {
      float inner = tfBand(across, width * 0.5, width * 0.5 - lane * 0.5, fw.x);
      float lines = tfComb(across + 0.075, lane, 0.15, fw.x) * inner;
      if (oneway < 0.5) {
        float middle = tfBand(vRoad.x, 0.0, lane * 0.5, fw.x);
        lines *= 1.0 - middle;
        float center = tfBand(vRoad.x, 0.0, 0.075, fw.x);
        if (width > lane * 3.0) center = tfBand(abs(vRoad.x), 0.16, 0.075, fw.x);
        if (vRandom < 0.55 || width > lane * 3.0) yellow += center * step(0.5, vShow.x);
        else white += center * dash;
      }
      white += lines * dash;
    }
    float sides = major > 0.5 || (cls < 4.5 ? vRandom < 0.6 : vRandom < 0.22) ? 1.0 : 0.0;
    white += (tfBand(dl, shoulder, 0.075, fw.x) * vShow.y + tfBand(dr, shoulder, 0.075, fw.x) * vShow.z) * sides;
  }
  // 端のコンクリート。幹線は縁石と側溝、住宅地は L 型の側溝
  float side = dl < dr ? vShow.y : vShow.z;
  float curbed = kind == 7 ? vShow.y : major > 0.5 ? side : cls < 5.5 ? side * step(0.35, vRandom) : 0.0;
  float gutter = tfBand(edge, 0.24, 0.24, fw.x) * curbed;
  float seam = tfComb(vRoad.y, major > 0.5 ? 2.0 : 0.6, 0.02, fw.y);
  vec3 concrete = vec3(0.25, 0.243, 0.226) * (0.5 + 0.55 * a1.r + 0.45 * m1.r) * (1.0 - 0.5 * seam);
  color = mix(color, concrete, gutter * 0.85);
  float curb = tfBand(edge, 0.08, 0.08, fw.x) * curbed * max(major, float(kind == 7));
  color = mix(color, vec3(0.40, 0.39, 0.37) * (0.6 + 0.5 * m1.g), curb);
  color *= 1.0 - 0.45 * tfBand(edge, 0.2, 0.035, fw.x) * curbed * major;
  // 端にたまる砂と、はみ出す草
  float dust = exp(-max(edge - 0.45 * curbed, 0.0) * 1.7) * (0.15 + 0.8 * m1.b);
  color = mix(color, vec3(0.15, 0.135, 0.108) * grain, dust * 0.5);
  float ragged = curbed > 0.5 ? 0.0 : (m1.a - 0.5) * 0.5 + (a1.r - 0.5) * 0.35;
  cover = clamp((edge + ragged) / max(fw.x, 0.06) + 0.5, 0.0, 1.0);
} else if (kind == 1) {
  // 歩道。写真の色を下地に、平板の目地と縁石
  vec3 slab = photo * (0.62 + 0.38 * a1.r + 0.38 * m1.r);
  vec2 cell = vec2(vRoad.x, vRoad.y);
  float joint = max(tfComb(cell.x + 9.0, 0.3, 0.02, fw.x), tfComb(cell.y, 0.3, 0.02, fw.y));
  float tone = tfHash(floor(cell / 0.3 + 0.03));
  slab *= 1.0 + (tone - 0.5) * 0.3 * (1.0 - smoothstep(0.06, 0.2, max(fw.x, fw.y)));
  slab *= 1.0 - 0.5 * joint;
  float edge = min(dl, dr);
  color = mix(slab, vec3(0.34, 0.33, 0.31) * (0.6 + 0.5 * m1.g), tfBand(edge, 0.07, 0.07, fw.x));
  color = mix(color, vec3(0.13, 0.12, 0.09) * grain, exp(-edge * 3.0) * m1.b * 0.5);
  cover = clamp((edge + (m1.a - 0.5) * 0.3) / max(fw.x, 0.06) + 0.5, 0.0, 1.0);
  tfRough = 0.88;
} else if (kind == 2) {
  if (vKind.y > 0.5) {
    // 広場の平板
    vec2 q = mat2(0.88, 0.47, -0.47, 0.88) * tfP;
    float joint = max(tfComb(q.x, 0.6, 0.025, fw.x), tfComb(q.y, 0.6, 0.025, fw.y));
    color = photo * (0.62 + 0.38 * a1.r + 0.38 * m1.r) * (1.0 - 0.45 * joint);
  }
} else if (kind == 3) {
  // 駐車枠。枠の線・車止め・油のしみ
  float slot = mod(vRoad.x, ${STALL_W.toFixed(1)}) - ${(STALL_W / 2).toFixed(2)};
  float stain = exp(-pow2(slot * 1.5)) * exp(-pow2((vRoad.y - 2.7) * 0.75)) * tfHash(vec2(floor(vRoad.x / ${STALL_W.toFixed(1)}), vRandom * 71.0));
  color = vec3(0.012);
  cover = 0.24 * stain * (0.4 + 1.2 * m1.g);
  float line = tfComb(vRoad.x + 0.06, ${STALL_W.toFixed(1)}, 0.12, fw.x) * tfBand(vRoad.y, 2.5, 2.4, fw.y);
  line = max(line, tfBand(vRoad.y, 0.12, 0.06, fw.y));
  white = line * (0.55 + 0.45 * vRandom);
  float block = tfBand(abs(slot), 0.55, 0.3, fw.x) * tfBand(vRoad.y, 0.85, 0.07, fw.y);
  color = mix(color, vec3(0.42, 0.41, 0.39), block);
  cover = max(cover, max(block, white));
} else if (kind == 4) {
  white = tfComb(vRoad.x + vEdge.x, 0.9, 0.45, fw.x) * tfBand(vRoad.y, 0.0, vEdge.y, fw.y) * tfBand(vRoad.x, 0.0, vEdge.x, fw.x);
  cover = white;
} else if (kind == 5) {
  white = tfBand(vRoad.y, 0.0, 0.225, fw.y) * tfBand(vRoad.x, 0.0, vEdge.x, fw.x);
  cover = white;
} else {
  vec2 g = vec2((vRoad.x / vEdge.x * 0.5 + 0.5 + vKind.y) / 9.0, vRoad.y / vEdge.y * 0.5 + 0.5);
  white = texture2D(tGlyph, g).r;
  cover = white;
}
// 塗装は、骨材の出っぱりと、よく踏まれる所からはげる
float worn = 1.0 - 0.6 * smoothstep(0.5, 1.0, m1.a * 0.5 + (1.0 - a1.r) * 0.62 + m2.a * 0.2);
if (kind >= 4 && kind <= 6) cover *= worn;
else white *= worn;
color = mix(color, vec3(0.52, 0.51, 0.49) * (0.7 + 0.6 * a1.r), clamp(white, 0.0, 1.0));
color = mix(color, vec3(0.50, 0.29, 0.03) * (0.7 + 0.6 * a1.r), clamp(yellow, 0.0, 1.0) * worn);
tfRough = clamp(tfRough + (a1.a - 0.5) * 0.25 - 0.2 * white, 0.4, 1.0);
diffuseColor.rgb = clamp(color, 0.004, 1.0);
diffuseColor.a = cover * (1.0 - smoothstep(uFade.x, uFade.y, tfDist));
if (diffuseColor.a < 0.004) discard;
`;

function roadMaterial(uniforms: Record<string, { value: unknown }>): THREE.Material {
  // 太陽が照らした割合の欄（透明度）は、下の地面が書いた値を残す。雲の影が、まわりの地面と同じ濃さで落ちる
  const mat = new THREE.MeshStandardMaterial({
    roughness: 0.9, metalness: 0, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -4,
    blending: THREE.CustomBlending, blendSrc: THREE.SrcAlphaFactor, blendDst: THREE.OneMinusSrcAlphaFactor, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
  });
  mat.defines = { ...mat.defines, TF_BAKED_SUN: '' };
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, uniforms);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>\n${VERTEX_PARS}`)
      .replace('#include <beginnormal_vertex>', 'vec3 objectNormal = vec3(0.0, 1.0, 0.0);')
      .replace('#include <begin_vertex>', VERTEX);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>\n${FRAGMENT_PARS}`)
      .replace('#include <map_fragment>', FRAGMENT)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = tfRough;')
      .replace('#include <normal_fragment_maps>', 'normal = normalize(normal + mat3(viewMatrix) * vec3((a1.g - 0.5) * 0.9, 0.0, (0.5 - a1.b) * 0.9));')
      .replace('#include <aomap_fragment>', 'reflectedLight.indirectDiffuse *= tfSky;\nreflectedLight.indirectSpecular *= tfSky;');
  };
  mat.customProgramCacheKey = () => 'roads';
  return mat;
}

/** すべての面を敷く */
function pave(ctx: BuildContext, streets: StreetsFile, data: RoadsFile): Patch[] {
  const sheet = new Sheet(ctx);
  const rand = rng(77);
  const m = (v: number) => v / 10;
  const enc = (c: number[]) => c.map((v) => Math.min(255, Math.sqrt(v) * 255));

  // 駐車場と広場。写り込んだ車に引っぱられないよう、面の中の色はまん中の値を取る
  for (const [kind, flat] of data.areas) {
    const ring: [number, number][] = [];
    for (let i = 0; i < flat.length; i += 2) ring.push([m(flat[i]), m(flat[i + 1])]);
    const lot = kind === 0;
    const cx = ring.reduce((a, p) => a + p[0], 0) / ring.length;
    const cz = ring.reduce((a, p) => a + p[1], 0) / ring.length;
    const samples = ring.flatMap(([x, z]) => [0.25, 0.5, 0.75].map((t) => [...sheet.tint(cx + (x - cx) * t, cz + (z - cz) * t, lot ? 0.045 : 0.12, lot ? 0.125 : 0.34)]));
    samples.sort((a, b) => a[1] - b[1]);
    sheet.polygon(ring, style(KIND.area, { a: kind, random: rand() }), enc(samples[Math.floor(samples.length * 0.42)]));
  }
  const ribbon = (half: number, pts: number[], st: Style, tone: [number, number]) => sheet.strip(pts.map(m), () => half, () => st, [], tone, 2);
  for (const [half, pts] of data.service) ribbon(m(half), pts, style(KIND.road, { a: 6, lane: m(half) * 2, random: rand() }), [0.07, 0.125]);

  for (let i = 0; i < data.rows.length; i += 4) {
    const [x, z, a, n] = [m(data.rows[i]), m(data.rows[i + 1]), THREE.MathUtils.degToRad(m(data.rows[i + 2])), data.rows[i + 3]];
    const [ux, uz] = [Math.cos(a), Math.sin(a)];
    const st = style(KIND.stalls, { random: rand() });
    const base = sheet.at(x, z);
    const first = base.n;
    const steps = Math.ceil(n / 3);
    for (let k = 0; k <= steps; k++) {
      const u = Math.min(n, k * 3) * STALL_W;
      for (const v of [0, STALL_D]) {
        const [px, pz] = [x + ux * u - uz * v, z + uz * u + ux * v];
        base.add(px, sheet.ground(px, pz) + LIFT, pz, u, v, st, [90, 90, 90], 0, 0);
      }
    }
    for (let k = 0; k < steps; k++) base.index.push(first + k * 2, first + k * 2 + 1, first + k * 2 + 2, first + k * 2 + 2, first + k * 2 + 1, first + k * 2 + 3);
  }

  for (const [half, pts] of data.walks) ribbon(m(half), pts, style(KIND.walk, { random: rand() }), [0.13, 0.3]);

  // 車の走る道。細い道から先に敷き、太い道を上に重ねる
  const roads = streets.roads.map(([cls, oneway, lanes, pts], i) => ({ cls, oneway, pts: pts.map(m), half: LANE[cls] * (oneway ? lanes / 2 : lanes) + SHOULDER[cls], road: i }));
  const open = data.roads.map(([, l, r]) => ({ l: l.map(m), r: r.map(m) }));
  roundCorners(sheet, [...data.service.map(([half, pts]) => ({ pts: pts.map(m), half: m(half), cls: 6, oneway: 0, road: -1 })), ...roads], open);
  for (const r of [...roads].sort((a, b) => b.cls - a.cls)) {
    const [center, , , wide] = data.roads[r.road].map((a) => a.map(m));
    const { l, r: right } = open[r.road];
    const random = rand();
    // 交差点の 28 m 手前からは、車線の線が実線になる
    const solid = center.flatMap((v, i) => (i % 2 ? [v, v + (r.oneway ? 0 : 28)] : [v - 28, v]));
    const styles = new Map<number, Style>();
    const styleAt = (s: number) => {
      const c = inSpans(center, s) ? 0 : inSpans(solid, s) ? 2 : 1;
      const [a, b] = [inSpans(l, s) ? 0 : 1, inSpans(right, s) ? 0 : 1];
      const key = c * 4 + a * 2 + b;
      let st = styles.get(key);
      if (!st) styles.set(key, (st = style(KIND.road, { a: r.cls, b: r.oneway, lane: LANE[r.cls], shoulder: SHOULDER[r.cls], center: c, left: a, right: b, random })));
      return st;
    };
    const half = (s: number, side: 0 | 1) => {
      let w = r.half;
      for (let i = 0; i < wide.length; i += 4) w = Math.max(w, r.half + wide[i + 2 + side] * THREE.MathUtils.smoothstep(s, wide[i] - 6, wide[i] + 16) * (s < wide[i + 1] + 1 ? 1 : 0));
      return w;
    };
    const breaks = [...center, ...solid, ...l, ...right, ...wide.flatMap((v, i) => (i % 4 === 0 ? [v - 6, v, v + 5, v + 10, v + 16] : i % 4 === 1 ? [v + 0.9, v + 1.1] : []))];
    sheet.strip(r.pts, half, styleAt, breaks, [0.075, 0.13], r.half > 4 ? 3 : 2);
  }

  const dark = [80, 80, 80];
  for (let i = 0; i < data.marks.length; i += 7) {
    const k = data.marks[i];
    const [cx, cz, ax, az, bx, bz] = data.marks.slice(i + 1, i + 7).map(m);
    // 停止線の幅は細いので、画素に合わせて薄められるよう、面を少し広げておく
    const grow = k === 1 ? 2 : 1;
    sheet.quad(cx, cz, ax, az, bx * grow, bz * grow, style(k === 0 ? KIND.zebra : k === 1 ? KIND.stop : KIND.glyph, { a: Math.max(0, k - FIRST_GLYPH) }), dark);
  }
  return sheet.patches.filter((p) => p.n);
}

export async function buildRoads(ctx: BuildContext, streets: StreetsFile): Promise<WorldPart> {
  const { world, q } = ctx;
  const group = new THREE.Group();
  group.name = 'roads';
  if (!q.roads.reach) return { object: group };
  const [data, asphalt, macro] = await Promise.all([
    loadRoads(),
    ...['asphalt', 'macro'].map((n) => loadSized(`field/${n}`, ctx)),
  ] as const);
  for (const t of [asphalt, macro]) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  const patches = pave(ctx, streets, data);

  const blank = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
  blank.needsUpdate = true;
  const light: { value: THREE.Texture } = { value: blank };
  void loadSized('ground/light', ctx)
    .then((tex) => {
      tex.colorSpace = THREE.NoColorSpace;
      light.value = tex;
    })
    .catch(() => undefined);
  const n = world.data.near;
  const lightUv = new THREE.Vector4(-n.minX / (n.maxX - n.minX), -n.minZ / (n.maxZ - n.minZ), 1 / (n.maxX - n.minX), 1 / (n.maxZ - n.minZ));
  const reach = q.roads.reach;
  const uniforms = { tAsphalt: { value: asphalt }, tMacro: { value: macro }, tGlyph: { value: glyphTexture() }, tfLight: light, tfLightUv: { value: lightUv }, uFade: { value: new THREE.Vector2(reach * 0.55, reach) } };
  const mat = roadMaterial(uniforms);
  const meshes = patches.map((p) => {
    const mesh = new THREE.Mesh(p.geometry(), mat);
    mesh.geometry.computeBoundingSphere();
    mesh.name = 'roads';
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    mesh.renderOrder = -2;
    group.add(mesh);
    return mesh;
  });
  return {
    object: group,
    update(camera) {
      for (const m of meshes) {
        const s = m.geometry.boundingSphere!;
        m.visible = s.center.distanceTo(camera.position) - s.radius < reach;
      }
    },
  };
}
