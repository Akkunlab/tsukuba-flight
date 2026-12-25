// 道を走る車の動き。左側通行、赤信号で止まり、前の車に詰めすぎない。描画は streets.ts。

/** [道の種類, 一方通行か, 片側の車線数, [x, z, x, z, …]（0.1 m 単位）] */
export type RoadData = [number, 0 | 1, number, number[]];
/** [道の番号, 停止線の位置（道の始点からの距離 m）, 信号の向き（1 = 道の向き、-1 = 逆）, 交差点の番号, 青になる組] */
export type SignalData = [number, number, number, number, 0 | 1];

// 道の種類ごと: 国道・県道（主要）・県道・市の幹線・通り抜けの道・住宅地の道
const SPEED = [16.5, 14, 13, 11.5, 9, 6.5];
const PER_KM = [28, 24, 14, 8, 1.6, 0.6];
/** 1 車線の幅と、外側の車線から舗装の端まで [m]（scripts/data/build-streets.py と同じ値） */
export const LANE = [3.5, 3.4, 3.25, 3.2, 2.8, 2.6];
export const SHOULDER = [1.1, 1.0, 1.0, 1.0, 0.45, 0.4];
const CYCLE = 60;

interface Road {
  cls: number;
  oneway: boolean;
  lanes: number;
  pts: number[];
  /** 始点から各点までの距離 */
  cum: number[];
  length: number;
  signals: { s: number; dir: number; cross: number; axis: 0 | 1 }[];
}

export interface Car {
  road: number;
  dir: 1 | -1;
  lane: number;
  /** 進む向きに測った、道の端からの距離 */
  s: number;
  v: number;
  kind: number;
  length: number;
  pace: number;
  x: number;
  z: number;
  /** 進む向き（単位ベクトル） */
  dx: number;
  dz: number;
  /** 現れてから消えるまでの大きさ（0〜1） */
  size: number;
  /** 道を乗り換えたときの位置のずれ。少しずつ 0 に戻す */
  ox: number;
  oz: number;
}

const randomOf = (seed: number) => () => {
  seed = (seed * 16807) % 2147483647;
  return (seed - 1) / 2147483646;
};

export class Traffic {
  readonly cars: Car[] = [];
  readonly roads: Road[];
  private time = 0;
  private joints = new Map<number, { road: number; index: number }[]>();
  private rnd = randomOf(20260923);
  private order: Car[] = [];

  constructor(roads: RoadData[], signals: SignalData[], density: number, lengths: number[], pickKind: (r: number, cls: number) => number) {
    this.roads = roads.map(([cls, oneway, lanes, dm]) => {
      const pts = dm.map((v) => v / 10);
      const cum = [0];
      for (let i = 2; i < pts.length; i += 2) cum.push(cum[cum.length - 1] + Math.hypot(pts[i] - pts[i - 2], pts[i + 1] - pts[i - 1]));
      return { cls, oneway: oneway === 1, lanes, pts, cum, length: cum[cum.length - 1], signals: [] };
    });
    for (const [road, s, dir, cross, axis] of signals) this.roads[road].signals.push({ s, dir, cross, axis });
    roads.forEach(([, , , dm], road) => {
      for (let i = 0; i < dm.length; i += 2) {
        const k = this.key(dm[i], dm[i + 1]);
        const at = this.joints.get(k);
        if (at) at.push({ road, index: i / 2 });
        else this.joints.set(k, [{ road, index: i / 2 }]);
      }
    });
    this.roads.forEach((r, road) => {
      const n = (r.length / 1000) * PER_KM[r.cls] * density;
      for (let i = 0; i < Math.floor(n) + (this.rnd() < n % 1 ? 1 : 0); i++) {
        const kind = pickKind(this.rnd(), r.cls);
        const car: Car = { road, dir: 1, lane: 0, s: 0, v: 0, kind, length: lengths[kind], pace: 0.9 + this.rnd() * 0.2, x: 0, z: 0, dx: 0, dz: 1, size: 1, ox: 0, oz: 0 };
        this.put(car, road, this.rnd() * r.length);
        this.cars.push(car);
      }
    });
    this.order = [...this.cars];
    // 信号待ちの列ができた所から始める
    for (let i = 0; i < 400; i++) this.step(0.1, 0, 0);
  }

  private key(x: number, z: number) {
    return (x + 40000) * 100000 + z + 40000;
  }

  private put(car: Car, road: number, s: number) {
    const r = this.roads[road];
    car.road = road;
    car.dir = r.oneway || this.rnd() < 0.5 ? 1 : -1;
    car.lane = Math.floor(this.rnd() * r.lanes);
    car.s = s;
    car.v = SPEED[r.cls] * car.pace;
    car.ox = car.oz = 0;
    this.pose(car, 0);
  }

  /** 信号の色（0 = 青、1 = 黄、2 = 赤） */
  light(cross: number, axis: 0 | 1): 0 | 1 | 2 {
    const t = (this.time + cross * 17.3 + axis * (CYCLE / 2)) % CYCLE;
    return t < CYCLE / 2 - 5 ? 0 : t < CYCLE / 2 - 2 ? 1 : 2;
  }

  /** 道に沿った位置から、左側の車線の座標と向きを求める */
  private pose(car: Car, dt: number) {
    const r = this.roads[car.road];
    const at = car.dir === 1 ? car.s : r.length - car.s;
    let lo = 0;
    let hi = r.cum.length - 2;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (r.cum[mid] <= at) lo = mid;
      else hi = mid - 1;
    }
    const i = lo * 2;
    const len = Math.max(0.01, r.cum[lo + 1] - r.cum[lo]);
    const tx = ((r.pts[i + 2] - r.pts[i]) / len) * car.dir;
    const tz = ((r.pts[i + 3] - r.pts[i + 1]) / len) * car.dir;
    const k = Math.min(1, Math.max(0, (at - r.cum[lo]) / len));
    const left = r.oneway ? ((r.lanes - 1) / 2 - car.lane) * LANE[r.cls] : (r.lanes - car.lane - 0.5) * LANE[r.cls];
    const decay = Math.exp(-dt * 2.2);
    car.ox *= decay;
    car.oz *= decay;
    car.x = r.pts[i] + (r.pts[i + 2] - r.pts[i]) * k + tz * left + car.ox;
    car.z = r.pts[i + 1] + (r.pts[i + 3] - r.pts[i + 1]) * k - tx * left + car.oz;
    // 向きは少し遅らせて、折れ線の角でなめらかに曲がる
    const w = dt === 0 ? 1 : 1 - Math.exp(-dt * 4);
    const hx = car.dx + (tx - car.dx) * w;
    const hz = car.dz + (tz - car.dz) * w;
    const h = Math.hypot(hx, hz) || 1;
    car.dx = hx / h;
    car.dz = hz / h;
  }

  /** 道の終わりで、つながる道を選ぶ。入る先の車線が空くまでは 'wait'、つながる道が無ければ 'end' */
  private follow(car: Car): 'go' | 'wait' | 'end' {
    const r = this.roads[car.road];
    const end = car.dir === 1 ? r.pts.length - 2 : 0;
    const at = this.joints.get(this.key(Math.round(r.pts[end] * 10), Math.round(r.pts[end + 1] * 10)));
    if (!at) return 'end';
    let best: { road: number; dir: 1 | -1; s: number } | null = null;
    let score = 0;
    for (const { road, index } of at) {
      if (road === car.road) continue;
      const o = this.roads[road];
      for (const dir of [1, -1] as const) {
        const to = index + dir;
        if (to < 0 || to >= o.cum.length || (dir === -1 && o.oneway)) continue;
        const len = Math.max(0.01, Math.abs(o.cum[to] - o.cum[index]));
        const cos = ((o.pts[to * 2] - o.pts[index * 2]) * car.dx + (o.pts[to * 2 + 1] - o.pts[index * 2 + 1]) * car.dz) / len;
        const p = Math.max(0, cos + 0.4) * (7 - o.cls) * this.rnd();
        if (p > score) {
          score = p;
          best = { road, dir, s: dir === 1 ? o.cum[index] : o.length - o.cum[index] };
        }
      }
    }
    if (!best) return 'end';
    const to = best;
    const lanes = this.roads[to.road].lanes;
    const busy = this.cars.filter((o) => o !== car && o.road === to.road && o.dir === to.dir && Math.abs(o.s - to.s) < (o.length + car.length) / 2 + 1.5);
    let lane = Math.min(car.lane, lanes - 1);
    for (let i = 0; i < lanes && busy.some((o) => o.lane === lane); i++) lane = i;
    if (busy.some((o) => o.lane === lane)) return 'wait';
    const { x, z } = car;
    Object.assign(car, to);
    car.lane = lane;
    car.ox = car.oz = 0;
    this.pose(car, 0.0001);
    car.ox = x - car.x;
    car.oz = z - car.z;
    return 'go';
  }

  step(dt: number, camX: number, camZ: number) {
    this.time += dt;
    const group = (c: Car) => c.road * 8 + (c.dir === 1 ? 0 : 4) + c.lane;
    // 同じ車線の車を、前から順に並べる
    this.order.sort((a, b) => group(a) - group(b) || b.s - a.s);
    let ahead: Car | null = null;
    for (const car of this.order) {
      const r = this.roads[car.road];
      if (ahead && group(ahead) !== group(car)) ahead = null;
      let gap = ahead ? ahead.s - car.s - (ahead.length + car.length) / 2 : 1000;
      for (const g of r.signals) {
        if (g.dir !== car.dir) continue;
        // 停止線の 1 m ほど手前で止まる
        const d = (car.dir === 1 ? g.s : r.length - g.s) - car.s - car.length / 2 + 1.2;
        const light = this.light(g.cross, g.axis);
        if (d > -1 && d < 90 && light > 0 && !(light === 1 && d < car.v * 1.6)) gap = Math.min(gap, d);
      }
      const want = Math.min(SPEED[r.cls] * car.pace, Math.max(0, (gap - 2) * 0.55));
      car.v += Math.max(-7 * dt, Math.min(2.2 * dt, want - car.v));
      car.s += car.v * dt;
      const next = car.s > r.length - 0.01 ? this.follow(car) : 'go';
      const fading = next === 'end';
      car.size = Math.max(0, Math.min(1, car.size + (fading ? -dt * 1.5 : dt * 1.5)));
      if (next !== 'go') car.s = r.length - 0.005;
      if (next === 'wait') car.v = 0;
      if (fading && car.size === 0) {
        // 行き止まりや地図の端まで来たら、カメラから離れた別の道の始めに置き直す
        for (let i = 0; i < 12; i++) {
          this.put(car, Math.floor(this.rnd() * this.roads.length), 0);
          const far = Math.hypot(car.x - camX, car.z - camZ) > 500;
          if (far && this.rnd() * 16 < PER_KM[this.roads[car.road].cls]) break;
        }
      }
      this.pose(car, dt);
      ahead = car;
    }
  }
}
