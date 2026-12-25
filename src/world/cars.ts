// 車の形と、たくさんの車をまとめて描く仕組み。走る車も、とまっている車も、同じ形と同じ描画にまとめる。
// 近くは窓・灯り・車輪まである形、遠くは軽い形。影は、車を 2 つの箱とみなして地面への落ち方を画素ごとに計算する。
import * as THREE from 'three';
import { toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { BuildContext } from './part';

type V2 = [number, number];
type V3 = [number, number, number];
/** 色・塗装の色が乗るか・粗さ */
type Part = [V3, 0 | 1, number];
const PAINT: Part = [[1, 1, 1], 1, 0.28];
const GLASS: Part = [[0.012, 0.015, 0.018], 0, 0.14];
const TRIM: Part = [[0.018, 0.018, 0.02], 0, 0.6];
const RUBBER: Part = [[0.017, 0.017, 0.018], 0, 0.88];
const RIM: Part = [[0.42, 0.43, 0.45], 0, 0.35];
const LAMP: Part = [[0.78, 0.79, 0.78], 0, 0.2];
const TAIL: Part = [[0.36, 0.012, 0.01], 0, 0.15];
const PLATE: Part = [[0.66, 0.66, 0.63], 0, 0.5];
const YELLOW: Part = [[0.6, 0.42, 0.04], 0, 0.5];
const BOARD: Part = [[0.6, 0.61, 0.61], 0, 0.45];

class Shape {
  private pos: number[] = [];
  private color: number[] = [];
  private surface: number[] = [];

  tri(a: V3, b: V3, c: V3, [rgb, paint, rough]: Part) {
    // つぶれた三角形は、法線が決まらず光の点になるので捨てる
    const [u, v] = [new THREE.Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2]), new THREE.Vector3(c[0] - a[0], c[1] - a[1], c[2] - a[2])];
    if (u.cross(v).length() < 1e-5) return;
    this.pos.push(...a, ...b, ...c);
    for (let i = 0; i < 3; i++) {
      this.color.push(...rgb);
      this.surface.push(paint, rough);
    }
  }

  quad(a: V3, b: V3, c: V3, d: V3, p: Part) {
    this.tri(a, b, c, p);
    this.tri(a, c, d, p);
  }

  /** 左右に同じ面を張る。点は右側（x > 0）で、外から見て左回り */
  both(a: V3, b: V3, c: V3, d: V3, p: Part) {
    this.quad(a, b, c, d, p);
    const m = ([x, y, z]: V3): V3 => [-x, y, z];
    this.quad(m(d), m(c), m(b), m(a), p);
  }

  /** 断面（右半分を下から上へ）を前から後ろへつないだ殻。両端はふさぐ */
  loft(sections: { z: number; half: V2[] }[], p: Part) {
    const rings = sections.map(({ z, half }) => [...half.map(([x, y]): V3 => [x, y, z]), ...[...half].reverse().slice(1).map(([x, y]): V3 => [-x, y, z])]);
    for (let i = 0; i + 1 < rings.length; i++) {
      const [f, r] = [rings[i], rings[i + 1]];
      for (let k = 0; k + 1 < f.length; k++) this.quad(f[k], f[k + 1], r[k + 1], r[k], p);
    }
    const [f, r] = [rings[0], rings[rings.length - 1]];
    for (let k = 1; k + 1 < f.length; k++) {
      this.tri(f[0], f[k + 1], f[k], p);
      this.tri(r[0], r[k], r[k + 1], p);
    }
  }

  box(w: number, h: number, l: number, x: number, y: number, z: number, p: Part) {
    const g = new THREE.BoxGeometry(w, h, l).translate(x, y, z).toNonIndexed().getAttribute('position');
    const v = (i: number): V3 => [g.getX(i), g.getY(i), g.getZ(i)];
    for (let i = 0; i < g.count; i += 3) this.tri(v(i), v(i + 1), v(i + 2), p);
  }

  /** 車輪。暗い覆いの穴・タイヤ・ホイール */
  wheel(x: number, z: number, r: number, seg: number, arch: boolean) {
    for (const s of [1, -1] as const) {
      const at = (d: number, a: number, out: number): V3 => [s * (x + out), Math.max(0.005, r + Math.sin(a) * d), z + Math.cos(a) * d * s];
      const disc = (d: number, out: number, p: Part) => {
        for (let i = 0; i < seg; i++) this.tri([s * (x + out), r, z], at(d, ((i + 1) / seg) * Math.PI * 2, out), at(d, (i / seg) * Math.PI * 2, out), p);
      };
      if (arch) disc(r + 0.075, 0.004, TRIM);
      disc(r, 0.012, RUBBER);
      if (!arch) continue;
      disc(r * 0.64, 0.02, RIM);
      disc(r * 0.2, 0.024, TRIM);
      for (let i = 0; i < seg; i++) {
        const [a, b] = [(i / seg) * Math.PI * 2, ((i + 1) / seg) * Math.PI * 2];
        this.quad(at(r, a, 0.012), at(r, b, 0.012), at(r, b, -0.2), at(r, a, -0.2), RUBBER);
      }
    }
  }

  geometry(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.color, 3));
    g.setAttribute('surface', new THREE.Float32BufferAttribute(this.surface, 2));
    return toCreasedNormals(g, 0.62);
  }
}

/** 乗用車の寸法。前は -z、床は y = 0。長さはすべて m */
interface Plan {
  /** 車体 [z, 下の高さ, 上の高さ, 半幅] */
  body: [number, number, number, number][];
  /** 窓 [z, 下, 上, 下の半幅, 上の半幅] */
  cabin: [number, number, number, number, number][];
  /** 屋根 [z, 高さ, 半幅] */
  roof: [number, number, number][];
  /** 柱 [下の z, 上の z, 太さ] */
  pillars: [number, number, number][];
  /** 車輪 [前の z, 後ろの z, 半径] */
  wheels: [number, number, number];
  /** 灯りの高さ（前・後ろ）と、後ろの灯りの縦の長さ */
  lamps: [number, number, number];
  plate: Part;
}

const PLANS: Record<'sedan' | 'kei' | 'minivan' | 'hatch', Plan> = {
  sedan: {
    body: [[-2.25, 0.34, 0.6, 0.6], [-2.2, 0.26, 0.66, 0.72], [-2, 0.2, 0.74, 0.82], [-1.5, 0.18, 0.84, 0.865], [-0.95, 0.18, 0.93, 0.875], [0.2, 0.18, 0.95, 0.875], [1.5, 0.18, 0.98, 0.875], [1.95, 0.2, 0.97, 0.84], [2.18, 0.25, 0.93, 0.77], [2.25, 0.36, 0.82, 0.66]],
    cabin: [[-1.1, 0.88, 0.92, 0.73, 0.7], [-0.32, 0.9, 1.385, 0.76, 0.565], [0.1, 0.92, 1.435, 0.77, 0.58], [0.7, 0.92, 1.43, 0.77, 0.575], [1.1, 0.93, 1.38, 0.76, 0.56], [1.75, 0.93, 0.99, 0.71, 0.66]],
    roof: [[-0.34, 1.39, 0.57], [0.1, 1.445, 0.585], [0.7, 1.44, 0.58], [1.12, 1.385, 0.565]],
    pillars: [[-1.02, -0.33, 0.07], [0.22, 0.2, 0.09], [1.5, 1.08, 0.2]],
    wheels: [-1.36, 1.34, 0.315], lamps: [0.64, 0.82, 0.13], plate: PLATE,
  },
  kei: {
    body: [[-1.7, 0.34, 0.78, 0.6], [-1.64, 0.25, 0.88, 0.69], [-1.4, 0.2, 0.97, 0.73], [-1, 0.18, 1.03, 0.737], [0, 0.18, 1.04, 0.737], [1.45, 0.18, 1.05, 0.737], [1.62, 0.22, 1.04, 0.72], [1.7, 0.32, 0.95, 0.68]],
    cabin: [[-1.12, 1, 1.02, 0.66, 0.64], [-0.62, 1, 1.68, 0.7, 0.6], [0, 1.01, 1.76, 0.71, 0.62], [1.2, 1.01, 1.75, 0.71, 0.62], [1.58, 1.01, 1.7, 0.7, 0.61], [1.68, 1, 1.1, 0.67, 0.64]],
    roof: [[-0.64, 1.69, 0.61], [0, 1.77, 0.63], [1.2, 1.76, 0.63], [1.6, 1.705, 0.62]],
    pillars: [[-1.06, -0.64, 0.07], [-0.02, -0.02, 0.09], [0.92, 0.92, 0.09], [1.56, 1.5, 0.15]],
    wheels: [-1.16, 1.2, 0.285], lamps: [0.76, 1.02, 0.3], plate: YELLOW,
  },
  minivan: {
    body: [[-2.34, 0.34, 0.8, 0.64], [-2.28, 0.26, 0.92, 0.77], [-2, 0.2, 1.02, 0.84], [-1.5, 0.18, 1.09, 0.86], [0, 0.18, 1.1, 0.865], [2.05, 0.18, 1.12, 0.865], [2.24, 0.22, 1.1, 0.84], [2.34, 0.32, 1, 0.78]],
    cabin: [[-1.78, 1.05, 1.08, 0.77, 0.74], [-0.95, 1.05, 1.74, 0.81, 0.68], [-0.3, 1.06, 1.84, 0.82, 0.71], [1.6, 1.07, 1.84, 0.82, 0.71], [2.1, 1.07, 1.79, 0.81, 0.7], [2.3, 1.06, 1.2, 0.77, 0.73]],
    roof: [[-0.97, 1.75, 0.69], [-0.3, 1.85, 0.72], [1.6, 1.85, 0.72], [2.12, 1.8, 0.71]],
    pillars: [[-1.7, -0.97, 0.08], [-0.35, -0.35, 0.1], [0.85, 0.85, 0.1], [2.05, 2, 0.2]],
    wheels: [-1.45, 1.42, 0.325], lamps: [0.8, 1.15, 0.42], plate: PLATE,
  },
  hatch: {
    body: [[-2, 0.34, 0.66, 0.6], [-1.94, 0.26, 0.74, 0.72], [-1.7, 0.2, 0.83, 0.82], [-1.2, 0.18, 0.92, 0.845], [-0.6, 0.18, 0.96, 0.8475], [0.9, 0.18, 1, 0.8475], [1.7, 0.2, 1.01, 0.83], [1.92, 0.25, 0.98, 0.78], [2, 0.36, 0.88, 0.7]],
    cabin: [[-1.12, 0.92, 0.95, 0.71, 0.68], [-0.3, 0.93, 1.42, 0.75, 0.575], [0.2, 0.95, 1.5, 0.76, 0.59], [1.1, 0.97, 1.47, 0.76, 0.58], [1.55, 0.97, 1.36, 0.75, 0.57], [1.88, 0.97, 1.02, 0.72, 0.66]],
    roof: [[-0.32, 1.43, 0.58], [0.2, 1.51, 0.6], [1.1, 1.48, 0.59], [1.58, 1.37, 0.575]],
    pillars: [[-1.04, -0.32, 0.07], [0.18, 0.18, 0.09], [1.62, 1.4, 0.24]],
    wheels: [-1.26, 1.24, 0.3], lamps: [0.7, 0.98, 0.26], plate: PLATE,
  },
};

const lerp = THREE.MathUtils.lerp;
/** 断面の並びの途中の値 */
function between<T extends number[]>(rows: T[], z: number): number[] {
  const i = Math.max(0, Math.min(rows.length - 2, rows.findIndex((r) => r[0] > z) - 1));
  const t = Math.min(1, Math.max(0, (z - rows[i][0]) / (rows[i + 1][0] - rows[i][0])));
  return rows[i].map((v, k) => lerp(v, rows[i + 1][k], t));
}

function passengerCar(p: Plan, near: boolean): THREE.BufferGeometry {
  const s = new Shape();
  const pick = <T>(a: T[], keep: (i: number, n: number) => boolean) => (near ? a : a.filter((_, i) => keep(i, a.length)));
  s.loft(
    pick(p.body, (i, n) => i === 0 || i === 2 || i === 4 || i === n - 3 || i === n - 1).map(([z, y0, y1, w]) => {
      const h = y1 - y0;
      const half: V2[] = near
        ? [[w * 0.9, y0], [w, y0 + h * 0.2], [w * 0.995, y0 + h * 0.6], [w * 0.96, y0 + h * 0.88], [w * 0.87, y1 - 0.012], [w * 0.45, y1 + 0.014], [0, y1 + 0.022]]
        : [[w * 0.94, y0], [w, y0 + h * 0.5], [w * 0.92, y1 - 0.02], [0, y1 + 0.02]];
      return { z, half };
    }),
    PAINT,
  );
  s.loft(
    pick(p.cabin, (i, n) => i < 2 || i === n - 3 || i === n - 1).map(([z, y0, y1, wb, wt]) => {
      const half: V2[] = near ? [[wb, y0], [lerp(wb, wt, 0.5), lerp(y0, y1, 0.52)], [wt, y1 - 0.05], [wt * 0.88, y1 - 0.012], [0, y1]] : [[wb, y0], [wt, y1 - 0.03], [0, y1]];
      return { z, half };
    }),
    GLASS,
  );
  s.loft(p.roof.map(([z, y, w]) => ({ z, half: [[w, y - 0.055], [w * 0.88, y + 0.002], [0, y + 0.02]] as V2[] })), PAINT);
  for (const [z0, z1, width] of p.pillars) {
    const at = (z: number, top: boolean): V3 => {
      const c = between(p.cabin, z);
      return top ? [c[4] + 0.008, c[2] - 0.04, z] : [c[3] + 0.008, c[1] + 0.02, z];
    };
    s.both(at(z0 + width / 2, false), at(z0 - width / 2, false), at(z1 - width / 2, true), at(z1 + width / 2, true), PAINT);
  }
  const [w0, w1, r] = p.wheels;
  for (const z of [w0, w1]) s.wheel(between(p.body, z)[3], z, r, near ? 14 : 7, near);
  // 前の灯りと格子、後ろの灯り。車体の丸みに沿わせて、角を回り込ませる
  const front = p.body[1];
  const back = p.body[p.body.length - 2];
  const [fz, bz] = [p.body[0][0], p.body[p.body.length - 1][0]];
  const [fy, by, tall] = p.lamps;
  s.both([front[3] * 0.62, fy - 0.07, fz - 0.012], [front[3] * 0.62, fy + 0.06, fz + 0.02], [front[3] + 0.03, fy + 0.08, front[0] + 0.12], [front[3] + 0.02, fy - 0.05, front[0] + 0.08], LAMP);
  s.both([back[3] + 0.02, by - tall / 2, back[0] - 0.04], [back[3] + 0.02, by + tall / 2, back[0] - 0.06], [back[3] * 0.66, by + tall / 2, bz + 0.012], [back[3] * 0.66, by - tall / 2, bz + 0.012], TAIL);
  if (!near) return s.geometry();
  s.quad([-0.4, fy - 0.16, fz - 0.01], [-0.4, fy - 0.03, fz - 0.01], [0.4, fy - 0.03, fz - 0.01], [0.4, fy - 0.16, fz - 0.01], TRIM);
  s.box(front[3] * 1.5, 0.1, 0.06, 0, 0.3, fz + 0.04, TRIM);
  s.box(back[3] * 1.5, 0.12, 0.06, 0, 0.32, bz - 0.03, TRIM);
  s.box(0.33, 0.165, 0.02, 0, fy - 0.17, fz - 0.015, p.plate);
  s.box(0.33, 0.165, 0.02, 0, by - (tall > 0.2 ? 0.28 : 0.14), bz + 0.012, p.plate);
  // ドアの合わせ目と、ドアミラー
  const belt = between(p.body, 0);
  for (const z of p.pillars.slice(1, -1).map((q) => q[0]).concat(p.pillars[0][0] + 0.1)) {
    const w = between(p.body, z)[3] + 0.003;
    s.both([w, 0.3, z + 0.008], [w, 0.3, z - 0.008], [w * 0.985, belt[2] - 0.13, z - 0.008], [w * 0.985, belt[2] - 0.13, z + 0.008], TRIM);
  }
  const mz = p.pillars[0][0] + 0.34;
  for (const x of [1, -1]) s.box(0.17, 0.12, 0.1, x * (belt[3] + 0.06), belt[2] + 0.07, mz, PAINT);
  return s.geometry();
}

function truck(): THREE.BufferGeometry {
  const s = new Shape();
  const cab = (z: number, y0: number, y1: number, w: number, t: number) => ({ z, half: [[w * 0.95, y0], [w, y0 + 0.2], [w, y0 + (y1 - y0) * 0.5], [t, y1 - 0.08], [t * 0.85, y1], [0, y1 + 0.02]] as V2[] });
  s.loft([cab(-3.1, 0.5, 1.95, 0.88, 0.78), cab(-3, 0.42, 2.08, 0.93, 0.84), cab(-1.75, 0.42, 2.1, 0.93, 0.85)], BOARD);
  s.quad([-0.8, 1.25, -3.075], [-0.72, 1.9, -3.03], [0.72, 1.9, -3.03], [0.8, 1.25, -3.075], GLASS);
  s.both([0.935, 1.25, -2.15], [0.935, 1.25, -2.85], [0.885, 1.85, -2.75], [0.885, 1.85, -2.15], GLASS);
  s.box(1.96, 2.05, 4.55, 0, 1.78, 0.8, PAINT);
  s.box(0.85, 0.25, 5.2, 0, 0.62, 0.3, TRIM);
  s.wheel(0.93, -2.35, 0.4, 14, true);
  s.wheel(0.93, 1.6, 0.4, 14, true);
  for (const x of [1, -1]) {
    s.box(0.3, 0.16, 0.05, x * 0.66, 0.78, -3.11, LAMP);
    s.box(0.24, 0.12, 0.05, x * 0.78, 0.66, 3.08, TAIL);
  }
  return s.geometry();
}

function bus(): THREE.BufferGeometry {
  const s = new Shape();
  const ring = (z: number, w: number, y1: number) => ({ z, half: [[w * 0.97, 0.34], [w, 0.55], [w, y1 - 0.35], [w * 0.95, y1 - 0.08], [w * 0.8, y1], [0, y1 + 0.03]] as V2[] });
  s.loft([ring(-5.3, 1.16, 2.92), ring(-5.15, 1.235, 3.02), ring(5.15, 1.235, 3.02), ring(5.3, 1.17, 2.92)], PAINT);
  for (let i = 0; i < 7; i++) s.both([1.243, 1.45, -3.05 + i * 1.18], [1.243, 1.45, -4.12 + i * 1.18], [1.243, 2.45, -4.12 + i * 1.18], [1.243, 2.45, -3.05 + i * 1.18], GLASS);
  s.quad([-1.08, 1.15, -5.31], [-1.08, 2.55, -5.31], [1.08, 2.55, -5.31], [1.08, 1.15, -5.31], GLASS);
  s.quad([0.95, 1.7, 5.31], [0.95, 2.5, 5.31], [-0.95, 2.5, 5.31], [-0.95, 1.7, 5.31], GLASS);
  s.box(1.7, 0.26, 2.6, 0, 3.14, 1.2, BOARD);
  s.wheel(1.235, -3, 0.48, 16, true);
  s.wheel(1.235, 2.5, 0.48, 16, true);
  for (const x of [1, -1]) {
    s.box(0.34, 0.2, 0.05, x * 0.86, 0.78, -5.3, LAMP);
    s.box(0.2, 0.4, 0.05, x * 1, 1, 5.3, TAIL);
  }
  return s.geometry();
}

export interface CarKind {
  length: number;
  width: number;
  height: number;
}

/** 車の種類（番号順）: 乗用車・軽・ミニバン・トラック・バス・小型車 */
export const CAR_KINDS: CarKind[] = [
  { length: 4.5, width: 1.75, height: 1.46 },
  { length: 3.4, width: 1.475, height: 1.79 },
  { length: 4.69, width: 1.73, height: 1.87 },
  { length: 6.2, width: 1.96, height: 2.8 },
  { length: 10.6, width: 2.48, height: 3.05 },
  { length: 4, width: 1.695, height: 1.53 },
];
const VAN = CAR_KINDS[2];
/** 遠くの軽い形の選び分け（0 = 乗用車の形、1 = 箱に近い形） */
const FAR_SHAPE = [0, 1, 1, 1, 1, 0];

/** 日本の道で見かける車の色（白・銀・黒が多い）。[ここまでの割合, 色] */
const COLORS: [number, V3][] = [
  [0.35, [0.74, 0.74, 0.72]], [0.4, [0.55, 0.53, 0.47]], [0.55, [0.36, 0.37, 0.385]], [0.63, [0.15, 0.155, 0.165]], [0.83, [0.014, 0.014, 0.016]],
  [0.88, [0.02, 0.034, 0.085]], [0.92, [0.3, 0.018, 0.018]], [0.95, [0.17, 0.25, 0.3]], [0.98, [0.25, 0.2, 0.13]], [1, [0.08, 0.12, 0.07]],
];
/** 0〜1 の数から色を選ぶ。トラックとバスはほとんど白 */
export const carColor = (r: number, kind: number): V3 => COLORS.find(([p]) => (kind === 3 || kind === 4 ? r * 0.42 : r) <= p)![1];

function paintMaterial(): THREE.Material {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1 });
  m.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec2 surface;\nvarying float vRough;')
      // 塗装の所だけに車の色を掛ける
      .replace('#include <color_vertex>', 'vColor = vec4(color * mix(vec3(1.0), instanceColor, surface.x), 1.0);\nvRough = surface.y;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vRough;')
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = vRough;')
      // 遠くの小さな車のガラスが、桁あふれするほど光らないようにする
      .replace('#include <opaque_fragment>', 'outgoingLight = min(outgoingLight, vec3(12.0));\n#include <opaque_fragment>');
  };
  m.customProgramCacheKey = () => 'car-paint';
  return m;
}

/** 車の影。車体と屋根を箱とみなし、地面の点から太陽へ向かう線が箱を通る長さで濃さを決める。真下は空の光も届かず暗い */
function shadeMaterial(ctx: BuildContext, light: { value: THREE.Texture }): THREE.Material {
  const n = ctx.world.data.near;
  return new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -6,
    // 太陽が照らした割合の欄（透明度）は、地面が書いた値のまま残す
    blending: THREE.CustomBlending, blendSrc: THREE.SrcAlphaFactor, blendDst: THREE.OneMinusSrcAlphaFactor, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
    uniforms: {
      sun: { value: ctx.sunDir },
      tfLight: light,
      tfLightUv: { value: new THREE.Vector4(-n.minX / (n.maxX - n.minX), -n.minZ / (n.maxZ - n.minZ), 1 / (n.maxX - n.minX), 1 / (n.maxZ - n.minZ)) },
    },
    vertexShader: /* glsl */ `
      attribute vec4 aPlace;
      attribute vec4 aSize;
      uniform vec3 sun;
      varying vec2 vLocal;
      varying vec2 vWorld;
      flat varying vec4 vSize;
      flat varying vec3 vSun;
      void main() {
        // aPlace = 位置と高さと向き、aSize = 半幅・高さ・半長・大きさ
        vec2 f = vec2(sin(aPlace.w), -cos(aPlace.w));
        vec2 r = vec2(-f.y, f.x);
        vSize = aSize;
        vSun = vec3(dot(sun.xz, r), sun.y, dot(sun.xz, f));
        vec2 reach = -vSun.xz / vSun.y * aSize.y;
        vec2 lo = min(vec2(0.0), reach) - aSize.xz - 0.5;
        vec2 hi = max(vec2(0.0), reach) + aSize.xz + 0.5;
        vLocal = mix(lo, hi, position.xz + 0.5);
        vWorld = aPlace.xz + r * vLocal.x + f * vLocal.y;
        gl_Position = projectionMatrix * viewMatrix * vec4(vWorld.x, aPlace.y, vWorld.y, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform sampler2D tfLight;
      uniform vec4 tfLightUv;
      varying vec2 vLocal;
      varying vec2 vWorld;
      flat varying vec4 vSize;
      flat varying vec3 vSun;
      /** 線が箱の中を通る長さ [m] */
      float through(vec2 p, vec3 s, vec2 half_, vec2 y) {
        vec2 k = vec2(abs(s.x) < 1e-3 ? 1e-3 : s.x, abs(s.z) < 1e-3 ? 1e-3 : s.z);
        vec2 a = (-half_ - p) / k;
        vec2 b = (half_ - p) / k;
        vec2 n = min(a, b);
        vec2 f = max(a, b);
        return min(min(f.x, f.y), y.y / s.y) - max(max(n.x, n.y), y.x / s.y);
      }
      void main() {
        float body = vSize.y * (vSize.y < 1.6 ? 0.64 : 0.6);
        float hit = max(through(vLocal, vSun, vSize.xz * 0.97, vec2(0.16, body)), through(vLocal, vSun, vec2(vSize.x * 0.76, vSize.z * (vSize.y < 1.6 ? 0.52 : 0.86)), vec2(body, vSize.y)));
        float soft = 0.16 + 0.12 * fwidth(vLocal.x);
        float fall = smoothstep(0.0, soft * 3.0, hit);
        vec2 q = abs(vLocal) - vSize.xz;
        float d = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0);
        float under = 1.0 - smoothstep(-0.32, 0.42, d);
        float sunny = texture2D(tfLight, vWorld * tfLightUv.zw + tfLightUv.xy).r;
        gl_FragColor = vec4(0.0, 0.0, 0.0, (1.0 - (1.0 - 0.8 * fall * sunny) * (1.0 - 0.72 * under)) * vSize.w);
        if (gl_FragColor.a < 0.004) discard;
      }`,
  });
}

/** 1 台の置き方 */
export interface CarPose {
  kind: number;
  x: number;
  z: number;
  /** 進む向き（単位ベクトル） */
  dx: number;
  dz: number;
  color: V3;
}

/** すべての車を、形ごとに 1 回の描画で描く。とまっている車は前の方に置き、カメラが動いたときだけ詰め直す */
export class Fleet {
  readonly object = new THREE.Group();
  private readonly near: THREE.InstancedMesh[];
  private readonly far: THREE.InstancedMesh[];
  private readonly shade: THREE.InstancedMesh;
  private readonly place: THREE.InstancedBufferAttribute;
  private readonly size: THREE.InstancedBufferAttribute;
  private readonly used: { mesh: THREE.InstancedMesh; still: number; n: number }[];
  private stillShades = 0;
  private shades = 0;

  constructor(private readonly ctx: BuildContext, light: { value: THREE.Texture }, closeUp: number, all: number, private readonly closeRange: number) {
    this.object.name = 'cars';
    const paint = paintMaterial();
    const make = (g: THREE.BufferGeometry, n: number) => {
      const m = new THREE.InstancedMesh(g, paint, n);
      m.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(n * 3).fill(1), 3);
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      m.instanceColor.setUsage(THREE.DynamicDrawUsage);
      m.frustumCulled = false;
      m.receiveShadow = true;
      m.count = 0;
      this.object.add(m);
      return m;
    };
    const { sedan, kei, minivan, hatch } = PLANS;
    this.near = [passengerCar(sedan, true), passengerCar(kei, true), passengerCar(minivan, true), truck(), bus(), passengerCar(hatch, true)].map((g) => make(g, closeUp));
    this.far = [passengerCar(sedan, false), passengerCar(minivan, false)].map((g) => make(g, all));
    this.used = [...this.near, ...this.far].map((mesh) => ({ mesh, still: 0, n: 0 }));
    const plane = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
    this.place = new THREE.InstancedBufferAttribute(new Float32Array(all * 4), 4).setUsage(THREE.DynamicDrawUsage);
    this.size = new THREE.InstancedBufferAttribute(new Float32Array(all * 4), 4).setUsage(THREE.DynamicDrawUsage);
    plane.setAttribute('aPlace', this.place);
    plane.setAttribute('aSize', this.size);
    this.shade = new THREE.InstancedMesh(plane, shadeMaterial(ctx, light), all);
    this.shade.frustumCulled = false;
    this.shade.count = 0;
    this.shade.renderOrder = -0.8;
    this.object.add(this.shade);
  }

  /** 詰め直しを始める。still なら、とまっている車から詰め直す */
  begin(still: boolean) {
    for (const u of this.used) u.n = still ? (u.still = 0) : u.still;
    this.shades = still ? (this.stillShades = 0) : this.stillShades;
  }

  /** ここまでに足した車を、とまっている車とする */
  keep() {
    for (const u of this.used) u.still = u.n;
    this.stillShades = this.shades;
  }

  add(c: CarPose, distance: number, scale: number, lean = 0) {
    const kind = CAR_KINDS[c.kind];
    const close = distance < this.closeRange;
    let slot = this.used[close ? c.kind : this.near.length + FAR_SHAPE[c.kind]];
    if (close && slot.n >= slot.mesh.instanceMatrix.count) slot = this.used[this.near.length + FAR_SHAPE[c.kind]];
    if (slot.n >= slot.mesh.instanceMatrix.count || this.shades >= this.size.count) return;
    const base = slot.mesh === this.near[c.kind] ? kind : FAR_SHAPE[c.kind] ? VAN : CAR_KINDS[0];
    const [w, h, l] = [(kind.width / base.width) * scale, (kind.height / base.height) * scale, (kind.length / base.length) * scale];
    const y = this.ctx.world.terrainHeight(c.x, c.z) + 0.06;
    slot.mesh.instanceMatrix.array.set([-c.dz * w, 0, c.dx * w, 0, 0, h, 0, 0, -c.dx * l, -lean * l, -c.dz * l, 0, c.x, y, c.z, 1], slot.n * 16);
    slot.mesh.instanceColor!.array.set(c.color, slot.n * 3);
    slot.n++;
    const k = this.shades++;
    this.place.array.set([c.x, y + 0.03, c.z, Math.atan2(c.dx, -c.dz)], k * 4);
    this.size.array.set([kind.width / 2, kind.height, kind.length / 2, scale], k * 4);
  }

  end() {
    for (const { mesh, n } of this.used) {
      mesh.count = n;
      mesh.visible = n > 0;
      if (!n) continue;
      const [m, c] = [mesh.instanceMatrix, mesh.instanceColor!];
      m.clearUpdateRanges();
      c.clearUpdateRanges();
      m.addUpdateRange(0, n * 16);
      c.addUpdateRange(0, n * 3);
      m.needsUpdate = c.needsUpdate = true;
    }
    this.shade.count = this.shades;
    this.shade.visible = this.shades > 0;
    for (const a of [this.place, this.size]) {
      a.clearUpdateRanges();
      a.addUpdateRange(0, this.shades * 4);
      a.needsUpdate = true;
    }
  }
}
