// 町の細かい物: 走る車・信号・街灯・電柱と電線・送電線の鉄塔。
// 場所は OpenStreetMap の道と送電線から作ったデータ（scripts/data/build-streets.py）。
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { CAR_KINDS, Fleet, carColor, type CarPose } from './cars';
import { loadSized } from './ktx2';
import type { BuildContext, WorldPart } from './part';
import { loadRoads } from './roads';
import { LANE, SHOULDER, Traffic, type RoadData, type SignalData } from './traffic';
import { canvasTex, rng } from './textures';

export interface StreetsFile {
  roads: RoadData[];
  signals: SignalData[];
  /** [x, z, 道の方を向く角度（度）] */
  lamps: [number, number, number][];
  /** 1 続きの電線でつながる電柱の列 */
  poles: [number, number][][];
  /** [x, z, 高さ] */
  towers: [number, number, number][];
  /** 1 続きの送電線が通る鉄塔の番号 */
  lines: number[][];
}

type RGB = [number, number, number];
const METAL: RGB = [0.36, 0.37, 0.38];

function tint(g: THREE.BufferGeometry, [r, gr, b]: RGB): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) c.set([r, gr, b], i * 3);
  g.setAttribute('color', new THREE.BufferAttribute(c, 3));
  g.deleteAttribute('uv');
  return g.index ? g.toNonIndexed() : g;
}
const box = (w: number, h: number, d: number, x: number, y: number, z: number, c: RGB) => tint(new THREE.BoxGeometry(w, h, d).translate(x, y, z), c);
const rod = (r0: number, r1: number, h: number, x: number, y: number, z: number, c: RGB, seg = 7) => tint(new THREE.CylinderGeometry(r1, r0, h, seg).translate(x, y + h / 2, z), c);

/** 走る車の種類。軽と小型車が多く、広い道ほどトラックとバスが混ざる */
const pickKind = (r: number, cls: number) => (r < 0.33 ? 1 : r < 0.52 ? 5 : r < 0.7 ? 0 : r < 0.92 ? 2 : r < 0.985 || cls > 3 || cls === 0 ? 3 : 4);

/** 決まった場所に並ぶ物を、カメラの近くの分だけ描く */
class Nearby {
  readonly mesh: THREE.InstancedMesh;
  private readonly last = new THREE.Vector3(1e9, 0, 0);

  constructor(geometry: THREE.BufferGeometry, material: THREE.Material, private readonly items: THREE.Matrix4[], private readonly radius: number) {
    this.mesh = new THREE.InstancedMesh(geometry, material, items.length);
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = this.mesh.receiveShadow = true;
    this.mesh.count = 0;
  }

  update(p: THREE.Vector3) {
    if (p.distanceTo(this.last) < 60) return;
    this.last.copy(p);
    let n = 0;
    for (const m of this.items) {
      const [x, z] = [m.elements[12] - p.x, m.elements[14] - p.z];
      if (x * x + z * z < this.radius * this.radius) this.mesh.setMatrixAt(n++, m);
    }
    this.mesh.count = n;
    this.mesh.instanceMatrix.needsUpdate = true;
  }
}

/** 垂れ下がった線を、折れ線の頂点で足す */
function sag(out: number[], a: THREE.Vector3, b: THREE.Vector3, drop: number, seg: number) {
  const at = (t: number) => [a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t - 4 * drop * t * (1 - t), a.z + (b.z - a.z) * t];
  for (let i = 0; i < seg; i++) out.push(...at(i / seg), ...at((i + 1) / seg));
}

/** 太さ width m の線。離れて 1 画素より細くなった分だけ薄くする */
function wires(points: number[], width: number, name: string): THREE.LineSegments {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(points, 3));
  const m = new THREE.LineBasicMaterial({ color: 0x1c1e20, transparent: true, depthWrite: false });
  m.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader.replace('void main() {', 'varying float vWireDist;\nvoid main() {').replace('#include <fog_vertex>', '#include <fog_vertex>\nvWireDist = -mvPosition.z;');
    sh.fragmentShader = sh.fragmentShader
      .replace('void main() {', 'varying float vWireDist;\nvoid main() {')
      .replace('#include <color_fragment>', `#include <color_fragment>\ndiffuseColor.a *= min(1.0, ${(width * 1100).toFixed(1)} / max(vWireDist, 1.0));`);
  };
  m.customProgramCacheKey = () => `wire${width}`;
  const mesh = new THREE.LineSegments(g, m);
  mesh.name = name;
  mesh.matrixAutoUpdate = false;
  return mesh;
}

/** 鉄塔の鉄骨の模様。実物も平らな骨組み 4 面でできているので、板に貼る */
function latticeTexture(): THREE.Texture {
  const t = canvasTex(128, 128, (ctx, s) => {
    ctx.clearRect(0, 0, s, s);
    ctx.strokeStyle = '#a4a9ab';
    ctx.lineWidth = 7;
    ctx.strokeRect(3, 3, s - 6, s - 6);
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(3, 3);
    ctx.lineTo(s - 3, s - 3);
    ctx.moveTo(s - 3, 3);
    ctx.lineTo(3, s - 3);
    ctx.stroke();
  });
  return t;
}

function buildTowers({ world }: BuildContext, data: StreetsFile): THREE.Object3D[] {
  if (!data.towers.length) return [];
  const pos: number[] = [];
  const uv: number[] = [];
  const quad = (a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, d: THREE.Vector3) => {
    for (const v of [a, b, c, a, c, d]) pos.push(v.x, v.y, v.z);
    uv.push(0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1);
  };
  // 腕は、送電線の向き（前後の鉄塔を結ぶ向き）に直角に出す
  const across = data.towers.map(() => new THREE.Vector3(1, 0, 0));
  const seen = new Set<number>();
  for (const line of data.lines) {
    line.forEach((t, i) => {
      if (seen.has(t)) return;
      seen.add(t);
      const [a, b] = [data.towers[line[Math.max(0, i - 1)]], data.towers[line[Math.min(line.length - 1, i + 1)]]];
      across[t].set(-(b[1] - a[1]), 0, b[0] - a[0]).normalize();
    });
  }
  const tips = data.towers.map(([x, z, h], i) => {
    const base = new THREE.Vector3(x, world.terrainHeight(x, z), z);
    const u = across[i];
    const w = new THREE.Vector3(-u.z, 0, u.x);
    const at = (a: number, y: number, b: number) => base.clone().addScaledVector(u, a).addScaledVector(w, b).setY(base.y + y);
    const half = (y: number) => (y < h * 0.62 ? THREE.MathUtils.lerp(h * 0.085, h * 0.026, y / (h * 0.62)) : THREE.MathUtils.lerp(h * 0.026, 0.45, (y - h * 0.62) / (h * 0.38)));
    let y = -0.5;
    while (y < h) {
      const y1 = Math.min(h, y + Math.max(1.4, half(Math.max(0, y)) * 1.9));
      const [r0, r1] = [half(Math.max(0, y)), half(y1)];
      const [c0, c1] = [[-r0, -r0], [r0, -r0], [r0, r0], [-r0, r0]].map(([a, b], k) => [at(a, y, b), at([-r1, r1, r1, -r1][k], y1, [-r1, -r1, r1, r1][k])] as const).reduce<[THREE.Vector3[], THREE.Vector3[]]>((o, [p, q]) => (o[0].push(p), o[1].push(q), o), [[], []]);
      for (let k = 0; k < 4; k++) quad(c0[k], c0[(k + 1) % 4], c1[(k + 1) % 4], c1[k]);
      y = y1;
    }
    const arm = h * 0.115;
    return [0.66, 0.79, 0.92].flatMap((f) => [-1, 1].map((s) => {
      const ay = h * f;
      const tip = at(s * arm, ay, 0);
      for (let k = 0; k < 3; k++) {
        const [t0, t1] = [k / 3, (k + 1) / 3];
        const p = (t: number, b: number, up: number) => at(s * THREE.MathUtils.lerp(half(ay), arm, t), ay + up * (1 - t) * 1.1, b * (1 - t) * half(ay));
        quad(p(t0, -1, 0), p(t1, -1, 0), p(t1, 1, 0), p(t0, 1, 0));
        quad(p(t0, -1, 0), p(t1, -1, 0), p(t1, 0, 1), p(t0, 0, 1));
        quad(p(t0, 1, 0), p(t1, 1, 0), p(t1, 0, 1), p(t0, 0, 1));
      }
      return tip.setY(tip.y - 1.3);
    }));
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.computeVertexNormals();
  const steel = new THREE.Mesh(g, new THREE.MeshLambertMaterial({ map: latticeTexture(), transparent: true, depthWrite: false, side: THREE.DoubleSide }));
  steel.name = 'towers';
  steel.matrixAutoUpdate = false;
  const line: number[] = [];
  for (const l of data.lines) {
    for (let i = 0; i + 1 < l.length; i++) {
      const [a, b] = [tips[l[i]], tips[l[i + 1]]];
      const span = a[0].distanceTo(b[0]);
      // 腕の左右は鉄塔ごとに入れ替わることがあるので、近い方どうしを結ぶ
      const swap = a[0].distanceTo(b[0]) + a[1].distanceTo(b[1]) > a[0].distanceTo(b[1]) + a[1].distanceTo(b[0]);
      for (let k = 0; k < 6; k++) sag(line, a[k], b[swap ? k ^ 1 : k], span * span * 0.000085, 14);
    }
  }
  return [steel, wires(line, 0.05, 'power-lines')];
}

export async function buildStreets(ctx: BuildContext, data: StreetsFile): Promise<WorldPart> {
  const { world, q } = ctx;
  const group = new THREE.Group();
  group.name = 'streets';
  group.add(...buildTowers(ctx, data));
  if (!q.streets.radius) return { object: group };

  const radius = q.streets.radius;
  const y = (x: number, z: number) => world.terrainHeight(x, z);
  const rand = rng(41);
  const post = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.75 });
  const place = (x: number, z: number, angle: number) => new THREE.Matrix4().makeRotationY(-angle).setPosition(x, y(x, z), z);

  // 街灯（+x の側に腕が出る）
  const lamp = mergeGeometries([rod(0.09, 0.06, 8.6, 0, 0, 0, METAL), box(2, 0.07, 0.07, 1, 8.6, 0, METAL), box(0.62, 0.09, 0.24, 1.9, 8.58, 0, [0.5, 0.51, 0.52]), rod(0.15, 0.13, 0.5, 0, 0, 0, METAL)]);
  const lamps = new Nearby(lamp, post, data.lamps.map(([x, z, deg]) => place(x, z, THREE.MathUtils.degToRad(deg))), radius * 0.7);

  // 電柱（腕金は x 方向）と電線
  const CONCRETE: RGB = [0.36, 0.35, 0.33];
  const poleParts = [rod(0.17, 0.11, 10.6, 0, 0, 0, CONCRETE, 8), box(1.7, 0.09, 0.09, 0, 10.1, 0.1, METAL), box(1.3, 0.08, 0.08, 0, 8.6, 0.1, METAL), ...[-0.75, 0, 0.75].map((x) => rod(0.05, 0.05, 0.24, x, 10.15, 0.1, [0.6, 0.6, 0.57], 5))];
  const plain = mergeGeometries(poleParts);
  const withTransformer = mergeGeometries([...poleParts, rod(0.27, 0.27, 0.85, 0.42, 7.5, 0, [0.42, 0.43, 0.42], 10), box(0.5, 0.08, 0.3, 0.3, 7.45, 0, METAL)]);
  const poles: [THREE.Matrix4[], THREE.Matrix4[]] = [[], []];
  const wire: number[] = [];
  for (const run of data.poles) {
    let prev: THREE.Vector3[] | null = null;
    run.forEach(([x, z], i) => {
      const [a, b] = [run[Math.max(0, i - 1)], run[Math.min(run.length - 1, i + 1)]];
      const along = run.length > 1 ? Math.atan2(b[1] - a[1], b[0] - a[0]) : 0;
      const m = place(x, z, along + Math.PI / 2);
      poles[rand() < 0.3 ? 1 : 0].push(m);
      const pins = [[-0.75, 10.36], [0, 10.36], [0.75, 10.36], [0.12, 6.1], [-0.12, 5.7]].map(([px, py]) => new THREE.Vector3(px, py, 0.1).applyMatrix4(m));
      if (prev) prev.forEach((p, k) => sag(wire, p, pins[k], k < 3 ? 0.35 : 0.6, 5));
      prev = pins;
    });
  }
  const near = [lamps, new Nearby(plain, post, poles[0], radius * 0.7), new Nearby(withTransformer, post, poles[1], radius * 0.7)];
  group.add(...near.map((n) => n.mesh), wires(wire, 0.025, 'wires'));

  // 車。影の濃さは、地面の焼き込みの影と合わせる
  const traffic = new Traffic(data.roads, data.signals, q.streets.cars, CAR_KINDS.map((k) => k.length), pickKind);
  const colors = traffic.cars.map((c) => carColor(rand(), c.kind));
  const parked = q.roads.parked ? parkedCars((await loadRoads()).rows) : [];
  const light: { value: THREE.Texture } = { value: canvasTex(1, 1, (g) => ((g.fillStyle = '#fff'), g.fillRect(0, 0, 1, 1)), false) };
  void loadSized('ground/light', ctx)
    .then((tex) => {
      tex.colorSpace = THREE.NoColorSpace;
      light.value = tex;
    })
    .catch(() => undefined);
  const closeRange = q.look === 'full' ? 130 : 80;
  // とまっている車は、900 m 以内にいちばん多い所で 6,500 台ほど
  const fleet = new Fleet(ctx, light, 220, traffic.cars.length + (parked.length ? 7000 : 0), closeRange);
  group.add(fleet.object);

  // 信号機。向かってくる車の左の先に立てる
  const lightAt = data.signals.map(([road, s, dir]) => {
    const r = traffic.roads[road];
    const i = Math.max(1, r.cum.findIndex((c) => c >= s - 0.1)) * 2;
    const [ax, az, bx, bz] = [r.pts[i - 2], r.pts[i - 1], r.pts[i], r.pts[i + 1]];
    const h = Math.atan2(bz - az, bx - ax) + (dir === -1 ? Math.PI : 0);
    const k = (s - r.cum[i / 2 - 1]) / Math.max(0.01, r.cum[i / 2] - r.cum[i / 2 - 1]);
    const side = 0.7 + SHOULDER[r.cls] + (r.oneway ? r.lanes / 2 : r.lanes) * LANE[r.cls];
    const [x, z] = [ax + (bx - ax) * k + Math.sin(h) * side + Math.cos(h) * 1.6, az + (bz - az) * k - Math.cos(h) * side + Math.sin(h) * 1.6];
    return place(x, z, h);
  });
  const signal = mergeGeometries([rod(0.1, 0.08, 6.2, 0, 0, 0, METAL), box(0.07, 0.07, 3.2, 0, 5.7, 1.6, METAL), box(0.16, 0.42, 1.25, -0.05, 5.6, 2.9, [0.5, 0.51, 0.5])]);
  near.push(new Nearby(signal, post, lightAt, radius * 0.7));
  group.add(near[near.length - 1].mesh);
  const bulbs = new THREE.InstancedMesh(new THREE.CircleGeometry(0.15, 10).rotateY(-Math.PI / 2).translate(-0.14, 5.6, 0), new THREE.MeshBasicMaterial(), Math.max(1, data.signals.length));
  bulbs.frustumCulled = false;
  const LIGHTS = [new THREE.Color(0.1, 2.2, 1.5), new THREE.Color(2.4, 1.3, 0.1), new THREE.Color(2.8, 0.12, 0.08)];
  const lit = new Int8Array(data.signals.length).fill(-1);
  group.add(bulbs);
  const shift = new THREE.Matrix4();
  const updateLights = () => {
    let changed = false;
    data.signals.forEach(([, , , cross, axis], i) => {
      const c = traffic.light(cross, axis);
      if (lit[i] === c) return;
      lit[i] = c;
      changed = true;
      bulbs.setMatrixAt(i, shift.makeTranslation(0, 0, 2.5 + c * 0.4).premultiply(lightAt[i]));
      bulbs.setColorAt(i, LIGHTS[c]);
    });
    if (!changed) return;
    bulbs.instanceMatrix.needsUpdate = true;
    bulbs.instanceColor!.needsUpdate = true;
  };

  const frustum = new THREE.Frustum();
  const view = new THREE.Matrix4();
  const ball = new THREE.Sphere(new THREE.Vector3(), 6);
  const settled = new THREE.Vector3(1e9, 0, 0);
  let last = -1;
  return {
    object: group,
    update(camera, time) {
      const p = camera.position;
      for (const n of near) n.update(p);
      const dt = last < 0 ? 0 : Math.min(0.1, time - last);
      last = time;
      if (dt > 0) traffic.step(dt, p.x, p.z);
      updateLights();
      // とまっている車は、カメラが 20 m 動くごとに選び直す
      const moved = parked.length > 0 && p.distanceTo(settled) > 20;
      fleet.begin(moved);
      if (moved) {
        settled.copy(p);
        const reach = q.roads.parked;
        for (const c of parked) {
          const [x, z] = [c.x - p.x, c.z - p.z];
          if (x * x + z * z < reach * reach) fleet.add(c, Math.hypot(x, z, p.y - 26), 1);
        }
        fleet.keep();
      }
      camera.updateMatrixWorld();
      frustum.setFromProjectionMatrix(view.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
      traffic.cars.forEach((c, i) => {
        const d = Math.hypot(c.x - p.x, c.z - p.z);
        if (d > radius || c.size <= 0) return;
        ball.center.set(c.x, 26, c.z);
        ball.radius = 6 + Math.abs(y(c.x, c.z) - 26);
        if (frustum.intersectsSphere(ball)) fleet.add({ kind: c.kind, x: c.x, z: c.z, dx: c.dx, dz: c.dz, color: colors[i] }, Math.hypot(d, p.y - 26), c.size);
      });
      fleet.end();
    },
  };
}

/** とまっている車。駐車場ごとに埋まり具合を変え（5〜8 割）、後ろ向きに入れる車を多くする */
function parkedCars(rows: number[]): CarPose[] {
  const rand = rng(909);
  const out: CarPose[] = [];
  let full = 0.65;
  let [px, pz] = [1e9, 0];
  for (let i = 0; i < rows.length; i += 4) {
    const [x, z, a, n] = [rows[i] / 10, rows[i + 1] / 10, (rows[i + 2] / 1800) * Math.PI, rows[i + 3]];
    if (Math.hypot(x - px, z - pz) > 45) full = 0.5 + rand() * 0.3;
    [px, pz] = [x, z];
    for (let k = 0; k < n; k++) {
      const [taken, r, tone, back, turn, slide] = [rand(), rand(), rand(), rand(), rand(), rand()];
      if (taken > full) continue;
      const kind = r < 0.36 ? 1 : r < 0.6 ? 5 : r < 0.76 ? 0 : r < 0.985 ? 2 : 3;
      const depth = 0.45 + slide * 0.35 + CAR_KINDS[kind].length / 2;
      const u = (k + 0.5) * 2.5 + (tone * 7 % 1 - 0.5) * 0.3;
      const h = a + Math.PI / 2 + (turn - 0.5) * 0.06 + (back < 0.7 ? 0 : Math.PI);
      out.push({ kind, x: x + Math.cos(a) * u - Math.sin(a) * depth, z: z + Math.sin(a) * u + Math.cos(a) * depth, dx: Math.cos(h), dz: Math.sin(h), color: carColor(tone, kind) });
    }
  }
  return out;
}
