// 飛行場の施設と小物（格納庫・管制室つきの事務所・駐機した飛行機・燃料車・柵・灯火・案内板）。
// 動かない物は 1 つの形にまとめて、1 回で描く。
import * as THREE from 'three';
import { HANGAR, PAD, RUNWAY, TOWER, type World } from '../sim/world';
import { APRON } from './airfieldSurface';
import { buildGlow, type Glow, type GlowLight } from './glow';
import { Kit, kitMaterial, type Paint } from './kit';
import type { BuildContext } from './part';
import { canvasTex, rng } from './textures';

const STEEL: Paint = { color: '#a9a39a', rough: 0.55, metal: 0.5 };
const RUBBER: Paint = { color: '#17181a', rough: 0.9 };
const GLASS: Paint = { color: '#0b1013', rough: 0.06, metal: 0.0, finish: 'glass' };
const WHITE: Paint = { color: '#d9d9d4', rough: 0.42 };

const move = (k: Kit, x: number, y: number, z: number, rotY = 0) => k.at.makeRotationY(rotY).setPosition(x, y, z);

/** 鉄骨と波板の格納庫。南（+z）の扉が開いていて、中が見える */
function hangar(k: Kit, w: number, d: number, eave: number, ridge: number) {
  const wall: Paint = { color: '#c3c7c5', rough: 0.5, metal: 0.25, finish: 'sheet' };
  const inner: Paint = { color: '#8f918c', rough: 0.7, metal: 0.2, finish: 'sheet' };
  const roof: Paint = { color: '#5d7480', rough: 0.45, metal: 0.35, finish: 'sheet' };
  const door: Paint = { color: '#51697a', rough: 0.5, metal: 0.3, finish: 'door' };
  const trim: Paint = { color: '#39464e', rough: 0.5, metal: 0.3 };
  const frame: Paint = { color: '#7f4a35', rough: 0.7, metal: 0.2 };
  const hw = w / 2;
  const hd = d / 2;
  const base: Paint = { color: '#8d8b85', rough: 0.9, finish: 'concrete' };
  for (const s of [-1, 1]) {
    k.box(s * hw, 0.45, 0, 0.3, 0.6, d, base);
    k.box(s * hw, eave / 2 + 0.35, 0, 0.12, eave - 0.6, d, wall);
    k.box(s * (hw - 0.09), eave / 2 + 0.35, 0, 0.05, eave - 0.6, d, inner);
    // 高い所の横長の窓
    for (let z = -hd + 3; z < hd - 1; z += 4.6) k.box(s * (hw + 0.02), eave - 1.7, z, 0.14, 1.1, 3.2, GLASS);
    k.box(s * (hw + 0.12), eave / 2, hd - 0.4, 0.12, eave, 0.12, WHITE);
  }
  // 妻の壁（北はふさがり、南は扉のぶんだけ開く）
  const gable = (z: number, y0: number, p: Paint) =>
    k.plate(
      z > 0
        ? [[-hw, y0, z], [hw, y0, z], [hw, eave, z], [0, ridge, z], [-hw, eave, z]]
        : [[hw, y0, z], [-hw, y0, z], [-hw, eave, z], [0, ridge, z], [hw, eave, z]],
      p,
    );
  gable(-hd, 0.1, wall);
  gable(-hd + 0.1, 0.1, inner);
  gable(hd, eave - 1.2, wall);
  gable(hd - 0.1, eave - 1.2, inner);
  k.box(0, eave - 1.2, hd + 0.05, w, 0.35, 0.5, trim);
  // 引き戸。両わきに 3 枚ずつ重ねて寄せてある
  const leaf = w * 0.155;
  for (const s of [-1, 1]) {
    for (let i = 0; i < 3; i++) {
      const x = s * (hw - leaf / 2 - i * 0.55);
      const z = hd + 0.15 + i * 0.16;
      k.box(x, (eave - 1.2) / 2 + 0.12, z, leaf, eave - 1.45, 0.1, door);
      k.box(x, eave - 2.6, z + 0.06, leaf * 0.72, 1.1, 0.04, GLASS);
      for (const e of [-1, 1]) k.box(x + e * (leaf / 2 - 0.06), (eave - 1.2) / 2 + 0.12, z + 0.05, 0.12, eave - 1.45, 0.06, trim);
    }
  }
  // 屋根。明かり取りの半透明の板と、棟の換気
  const slope = Math.atan2(ridge - eave, hw);
  const len = hw / Math.cos(slope) + 0.7;
  for (const s of [-1, 1]) {
    const cx = s * (Math.cos(slope) * len) / 2;
    const cy = ridge - (Math.sin(slope) * len) / 2 + 0.12;
    k.box(cx, cy, 0, len, 0.12, d + 1.4, roof, 0, -s * slope);
    for (const z of [-hd * 0.62, -hd * 0.2, hd * 0.22, hd * 0.64]) k.box(cx, cy + 0.08, z, len * 0.62, 0.04, 1.0, { color: '#b9c4c2', rough: 0.35 }, 0, -s * slope);
    k.box(s * (hw + 0.55), eave - 0.05, 0, 0.18, 0.22, d + 1.4, trim);
  }
  k.box(0, ridge + 0.2, 0, 0.9, 0.18, d + 1.4, trim);
  for (const z of [-hd * 0.6, 0, hd * 0.6]) {
    k.tube([0, ridge + 0.2, z], [0, ridge + 1.0, z], 0.42, 0.42, STEEL, 12);
    k.tube([0, ridge + 1.0, z], [0, ridge + 1.35, z], 0.62, 0.15, STEEL, 12);
  }
  // 中の鉄骨。柱と梁とすじかい
  for (let z = -hd + 0.4; z <= hd; z += (d - 0.8) / 5) {
    for (const s of [-1, 1]) {
      k.box(s * (hw - 0.35), eave / 2, z, 0.4, eave, 0.22, frame);
      k.box(s * (hw - 0.35) * 0.5, (eave + ridge) / 2 - 0.45, z, hw / Math.cos(slope), 0.5, 0.2, frame, 0, -s * slope);
    }
    k.tube([-hw + 0.5, eave - 0.2, z], [hw - 0.5, eave - 0.2, z], 0.05, 0.05, frame, 6);
  }
  for (let i = 1; i < 8; i++) for (const s of [-1, 1]) k.box((s * hw * i) / 8, ridge - ((ridge - eave) * i) / 8 - 0.12, 0, 0.12, 0.16, d - 0.4, frame);
  for (const x of [-hw * 0.45, hw * 0.45]) for (const z of [-hd * 0.6, -hd * 0.1, hd * 0.4]) {
    k.box(x, eave - 0.1, z, 0.5, 0.18, 1.6, STEEL);
    k.box(x, eave - 0.22, z, 0.4, 0.05, 1.5, { color: '#fff1d8', finish: 'light' });
  }
  // 作業台・工具箱・ドラム缶
  const r = rng(8);
  k.box(-hw + 2, 0.75, -hd + 3.2, 1.2, 0.9, 5, { color: '#5c6b57', rough: 0.6 });
  k.box(-hw + 1.6, 1.05, -hd + 7.4, 1.0, 1.4, 1.6, { color: '#8c1f1a', rough: 0.4 });
  k.box(hw - 1.8, 1.5, -hd + 3, 1.2, 2.4, 3.6, { color: '#6e7275', rough: 0.5, metal: 0.3 });
  for (let i = 0; i < 7; i++) {
    const x = hw - 1.4 - (i % 2) * 0.72;
    const z = -hd + 6.2 + i * 0.52;
    k.tube([x, 0.15, z], [x, 1.05, z], 0.3, 0.3, { color: r() < 0.5 ? '#25507e' : '#9a3a22', rough: 0.45, metal: 0.4 }, 14);
  }
}

/** 事務所の上に、ななめのガラスの管制室が載った建物 */
function tower(k: Kit) {
  const wall: Paint = { color: '#c9c5ba', rough: 0.85, finish: 'concrete' };
  const trim: Paint = { color: '#7d8488', rough: 0.4, metal: 0.4 };
  k.box(0, 1.2, 0, 13, 5.2, 9, wall);
  k.box(0, 3.95, 0, 13.4, 0.3, 9.4, trim);
  for (const s of [-1, 1]) {
    for (let x = -5; x <= 5; x += 2.5) k.box(x, 2.1, s * 4.5, 1.7, 1.25, 0.12, GLASS);
    for (let z = -2.5; z <= 2.5; z += 2.5) k.box(s * 6.5, 2.1, z, 0.12, 1.25, 1.5, GLASS);
  }
  k.box(3, 1.35, 4.56, 1.9, 2.4, 0.14, { color: '#39444a', rough: 0.3 });
  k.box(3, 2.9, 5.2, 3.2, 0.14, 1.6, trim);
  k.box(-2.6, 6.6, 0, 5.2, 5.2, 5.2, wall);
  for (const s of [-1, 1]) k.box(-2.6, 6.8, s * 2.62, 1.6, 1.1, 0.1, GLASS);
  const cab = (r0: number, r1: number, y0: number, y1: number, p: Paint, sides = 8) => {
    const g = new THREE.CylinderGeometry(r1, r0, y1 - y0, sides, 1).rotateY(Math.PI / 8);
    k.geometry(g, p, new THREE.Matrix4().makeTranslation(-2.6, (y0 + y1) / 2, 0));
  };
  cab(4.4, 4.4, 9.1, 9.4, trim);
  cab(2.9, 2.95, 9.4, 10.3, wall);
  cab(2.95, 3.5, 10.3, 12.2, GLASS);
  cab(4.0, 4.0, 12.2, 12.5, trim);
  cab(3.6, 2.4, 12.5, 12.95, { color: '#8b9296', rough: 0.4, metal: 0.4 });
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2 + Math.PI / 8;
    const p = (r: number, y: number): [number, number, number] => [-2.6 + Math.sin(a) * r, y, Math.cos(a) * r];
    k.tube(p(2.95, 10.3), p(3.5, 12.2), 0.06, 0.06, WHITE, 6);
    const b = a + Math.PI / 4;
    const q = (y: number): [number, number, number] => [-2.6 + Math.sin(b) * 4.25, y, Math.cos(b) * 4.25];
    k.tube(p(4.25, 9.4), p(4.25, 10.45), 0.03, 0.03, WHITE, 5);
    for (const y of [9.9, 10.45]) k.tube(p(4.25, y), q(y), 0.03, 0.03, WHITE, 5);
  }
  k.tube([-2.6, 12.9, 0], [-2.6, 17.5, 0], 0.05, 0.02, STEEL, 5);
  k.tube([-1.4, 12.7, 0.7], [-1.4, 15.0, 0.7], 0.03, 0.02, STEEL, 5);
  for (const [x, z] of [[2.2, -2], [4.6, -2], [4.6, 1.2]]) {
    k.box(x, 4.65, z, 1.1, 1.1, 0.8, { color: '#c8cbc8', rough: 0.5, metal: 0.2 });
    k.tube([x, 4.7, z + 0.41], [x, 4.7, z + 0.43], 0.38, 0.38, { color: '#33383b', rough: 0.6 }, 14);
  }
}

/** 高い翼の軽飛行機（駐機中）。機首は -z */
function plane(k: Kit, stripe: string) {
  const body: Paint = { color: '#e2e2de', rough: 0.25, metal: 0.05 };
  const accent: Paint = { color: stripe, rough: 0.3, metal: 0.05 };
  // 胴体は、輪切りの形（前後の位置・中心の高さ・半分の幅・半分の高さ）をつないで作る
  const ring: [number, number, number, number][] = [
    [-2.55, 1.2, 0.16, 0.2], [-2.35, 1.2, 0.42, 0.42], [-1.6, 1.22, 0.54, 0.52], [-0.95, 1.3, 0.58, 0.6], [-0.3, 1.5, 0.6, 0.78], [0.9, 1.52, 0.58, 0.74], [1.9, 1.45, 0.42, 0.52], [3.6, 1.42, 0.22, 0.3], [5.1, 1.5, 0.07, 0.16],
  ];
  const N = 16;
  const at = (i: number, j: number): [number, number, number] => {
    const [z, y, w, h] = ring[i];
    const a = (j / N) * Math.PI * 2;
    const e = 0.78;
    const c = Math.cos(a);
    const s = Math.sin(a);
    return [Math.sign(c) * Math.abs(c) ** e * w, y + Math.sign(s) * Math.abs(s) ** e * h, z];
  };
  const skin = (from: number, to: number, pick: (j: number, i: number) => Paint) => {
    for (let i = from; i < to; i++) for (let j = 0; j < N; j++) k.plate([at(i, j), at(i, j + 1), at(i + 1, j + 1), at(i + 1, j)], pick(j, i));
  };
  skin(0, ring.length - 1, (j, i) => (i >= 3 && i <= 5 && j >= 1 && j <= 6 && !(i === 5 && j > 2 && j < 5) ? GLASS : j === 0 || j === 7 ? accent : body));
  k.plate(Array.from({ length: N }, (_, j) => at(0, N - j)), body);
  // 主翼・支柱・尾翼
  k.box(0, 2.32, 0.15, 10.9, 0.14, 1.5, body);
  k.box(0, 2.32, -0.62, 10.9, 0.08, 0.1, body);
  for (const s of [-1, 1]) {
    k.box(s * 5.3, 2.33, 0.15, 0.7, 0.16, 1.5, accent);
    k.tube([s * 0.55, 0.95, 0.1], [s * 2.6, 2.26, 0.1], 0.05, 0.05, body, 6);
    k.tube([s * 0.5, 0.85, 0.35], [s * 1.25, 0.28, 0.45], 0.05, 0.045, STEEL, 6);
    k.tube([s * 1.2, 0.22, 0.45], [s * 1.38, 0.22, 0.45], 0.22, 0.22, RUBBER, 14);
  }
  k.box(0, 1.62, 4.85, 3.4, 0.07, 0.95, body);
  k.plate([[0.04, 1.6, 3.9], [0.04, 1.6, 5.3], [0.04, 3.0, 5.45], [0.04, 3.0, 4.85]], accent);
  k.plate([[-0.04, 1.6, 5.3], [-0.04, 1.6, 3.9], [-0.04, 3.0, 4.85], [-0.04, 3.0, 5.45]], accent);
  k.tube([0, 0.85, -1.9], [0, 0.3, -2.0], 0.05, 0.04, STEEL, 6);
  k.tube([-0.08, 0.2, -2.0], [0.08, 0.2, -2.0], 0.2, 0.2, RUBBER, 14);
  k.tube([0, 1.2, -2.55], [0, 1.2, -2.85], 0.15, 0.03, accent, 12);
  k.box(0, 1.2, -2.66, 1.9, 0.13, 0.04, { color: '#26282a', rough: 0.4 }, 0, 0.5);
}

/** 車（燃料車・軽トラック・牽引車）。前は -z */
function truck(k: Kit, kind: 'fuel' | 'pickup' | 'tug') {
  const wheel = (x: number, z: number, r: number, w = 0.26) => k.tube([x - w / 2, r, z], [x + w / 2, r, z], r, r, RUBBER, 14);
  if (kind === 'fuel') {
    k.box(0, 0.85, 0.6, 2.1, 0.25, 6.4, { color: '#24272a', rough: 0.7 });
    k.box(0, 1.75, -2.3, 2.2, 1.8, 1.7, { color: '#d8d9d6', rough: 0.3 });
    k.box(0, 2.1, -3.12, 1.95, 0.85, 0.1, GLASS);
    for (const s of [-1, 1]) k.box(s * 1.1, 2.1, -2.45, 0.06, 0.7, 0.95, GLASS);
    k.box(0, 1.0, -3.18, 2.1, 0.35, 0.12, { color: '#34383b', rough: 0.6 });
    const tank = new THREE.CylinderGeometry(1, 1, 4.5, 24).rotateX(Math.PI / 2).scale(1.08, 0.86, 1);
    k.geometry(tank, { color: '#dcdcd8', rough: 0.22, metal: 0.2 }, new THREE.Matrix4().makeTranslation(0, 1.92, 1.15));
    k.box(0, 1.92, 1.15, 2.2, 0.26, 4.4, { color: '#b3261e', rough: 0.35 });
    k.box(0, 2.86, 1.15, 0.7, 0.12, 3.6, STEEL);
    k.box(0, 1.3, 3.6, 1.9, 1.0, 0.5, { color: '#c4c6c3', rough: 0.4 });
    for (const s of [-1, 1]) for (const z of [-2.2, 1.4, 2.5]) wheel(s * 0.95, z, 0.46, 0.3);
  } else if (kind === 'pickup') {
    k.box(0, 0.62, 0, 1.44, 0.4, 3.35, WHITE);
    k.box(0, 1.25, -1.05, 1.42, 1.0, 1.15, WHITE);
    k.box(0, 1.4, -1.64, 1.25, 0.55, 0.08, GLASS);
    for (const s of [-1, 1]) {
      k.box(s * 0.71, 1.42, -1.05, 0.05, 0.45, 0.75, GLASS);
      k.box(s * 0.7, 0.95, 0.62, 0.05, 0.32, 2.05, WHITE);
      for (const z of [-1.15, 1.05]) wheel(s * 0.62, z, 0.28, 0.2);
    }
    k.box(0, 0.95, 1.66, 1.4, 0.32, 0.05, WHITE);
  } else {
    k.box(0, 0.75, 0, 1.5, 0.7, 2.6, { color: '#c98a10', rough: 0.45 });
    k.box(0, 1.25, 0.5, 1.2, 0.5, 0.7, { color: '#2b2d2f', rough: 0.8 });
    for (const s of [-1, 1]) for (const z of [-0.8, 0.85]) wheel(s * 0.68, z, 0.36, 0.28);
  }
}

function cone(k: Kit, x: number, y: number, z: number) {
  k.box(x, y + 0.02, z, 0.42, 0.04, 0.42, { color: '#c8421a', rough: 0.6 });
  k.tube([x, y + 0.04, z], [x, y + 0.42, z], 0.15, 0.075, { color: '#d24a1c', rough: 0.55 }, 12);
  k.tube([x, y + 0.42, z], [x, y + 0.55, z], 0.075, 0.05, { color: '#e8e6e0', rough: 0.4 }, 12);
  k.tube([x, y + 0.55, z], [x, y + 0.7, z], 0.05, 0.025, { color: '#d24a1c', rough: 0.55 }, 12);
}

/** 看板の絵をまとめた 1 枚と、それを貼る板 */
function signs(world: World, k: Kit): { geo: THREE.BufferGeometry; map: THREE.Texture } {
  const map = canvasTex(1024, 512, (g, w, h) => {
    g.fillStyle = '#c4c7c4';
    g.fillRect(0, 0, w, h);
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    const put = (x: number, y: number, bw: number, bh: number, bg: string, fg: string, s: string, px: number) => {
      g.fillStyle = bg;
      g.fillRect(x, y, bw, bh);
      g.fillStyle = fg;
      g.font = `700 ${px}px "Arial Narrow", Arial, sans-serif`;
      g.fillText(s, x + bw / 2, y + bh / 2 + px * 0.05);
    };
    put(0, 0, 1024, 192, '#c1c5c3', '#28404f', 'T S U K U B A', 128);
    put(0, 192, 512, 128, '#a81c16', '#f3f1ec', '36 - 18', 100);
    put(512, 192, 256, 128, '#17191b', '#e6b012', 'A', 104);
    put(768, 192, 256, 128, '#e0ac12', '#17191b', 'A ←', 100);
  });
  const pos: number[] = [];
  const uv: number[] = [];
  const nor: number[] = [];
  /** 中心・向き（表の法線が +z のとき 0）・大きさと、絵の中の場所 */
  const board = (x: number, y: number, z: number, rot: number, w: number, h: number, u0: number, v0: number, u1: number, v1: number) => {
    const c = Math.cos(rot);
    const s = Math.sin(rot);
    const P = [[-1, -1, u0, v1], [1, -1, u1, v1], [1, 1, u1, v0], [-1, -1, u0, v1], [1, 1, u1, v0], [-1, 1, u0, v0]];
    for (const [a, b, u, v] of P) {
      pos.push(x + (a * w * c) / 2, y + (b * h) / 2, z - (a * w * s) / 2);
      nor.push(s, 0, c);
      uv.push(u, 1 - v);
    }
  };
  const y0 = world.runwayElevation;
  board(HANGAR.x, y0 + 9.4, HANGAR.z + HANGAR.d / 2 + 0.06, 0, 12, 2.25, 0, 0, 1, 0.375);
  for (const [z, back] of [[PAD.z - 13, 0], [PAD.z + 13, 0]] as const) {
    const x = RUNWAY.x + 35;
    k.at.identity();
    k.box(x, y0 + 0.62, z, 0.24, 0.8, 3.3, { color: '#2a2c2e', rough: 0.6 });
    for (const s of [-1, 1]) k.tube([x, y0, z + s], [x, y0 + 0.3, z + s], 0.05, 0.05, STEEL, 6);
    board(x + 0.13, y0 + 0.62, z, Math.PI / 2 + back, 3.1, 0.68, 0, 0.375, 0.5, 0.625);
    board(x - 0.13, y0 + 0.62, z, -Math.PI / 2, 3.1, 0.68, 0.5, 0.375, 0.75, 0.625);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  return { geo, map };
}

/** 柵の通る所（滑走路の中心からの距離） */
const FENCE: [number, number][] = [[-64, -528], [-64, 528], [112, 528], [112, 372], [100, 360], [100, 340], [66, 340], [66, -528], [-64, -528]];

function fence(world: World, k: Kit): THREE.BufferGeometry {
  const pos: number[] = [];
  const uv: number[] = [];
  const nor: number[] = [];
  const post: Paint = { color: '#a7aaa8', rough: 0.5, metal: 0.5 };
  k.at.identity();
  const H = 1.9;
  for (let i = 0; i < FENCE.length - 1; i++) {
    const [u0, v0] = FENCE[i];
    const [u1, v1] = FENCE[i + 1];
    const len = Math.hypot(u1 - u0, v1 - v0);
    const n = Math.max(1, Math.round(len / 6));
    const at = (t: number) => {
      const x = RUNWAY.x + u0 + (u1 - u0) * t;
      const z = RUNWAY.z + v0 + (v1 - v0) * t;
      return { x, z, y: world.terrainHeight(x, z) };
    };
    const nx = (v1 - v0) / len;
    const nz = -(u1 - u0) / len;
    for (let j = 0; j < n; j++) {
      const a = at(j / n);
      const b = at((j + 1) / n);
      k.tube([a.x, a.y - 0.2, a.z], [a.x, a.y + H + 0.1, a.z], 0.035, 0.035, post, 5);
      const s0 = (len * j) / n;
      const s1 = (len * (j + 1)) / n;
      const P: [typeof a, number, number][] = [[a, 0, s0], [b, 0, s1], [b, H, s1], [a, 0, s0], [b, H, s1], [a, H, s0]];
      for (const [p, h, s] of P) {
        pos.push(p.x, p.y + h, p.z);
        nor.push(nx, 0, nz);
        uv.push(s / 1.2, h / 1.2);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  return g;
}

/** ひし形の金網。遠くでは、うすい膜のように見える */
function meshTexture(): THREE.Texture {
  return canvasTex(256, 256, (g, w) => {
    g.clearRect(0, 0, w, w);
    g.strokeStyle = 'rgba(190,194,192,1)';
    g.lineWidth = 3;
    for (let i = -16; i < 32; i++) {
      for (const s of [1, -1]) {
        g.beginPath();
        g.moveTo(i * 16, s > 0 ? 0 : w);
        g.lineTo(i * 16 + w, s > 0 ? w : 0);
        g.stroke();
      }
    }
    g.fillStyle = 'rgba(190,194,192,1)';
    g.fillRect(0, 0, w, 3);
  });
}

/** 滑走路灯・しきいの灯・進入角指示灯・誘導路灯。器具は k に足し、光はまとめて返す */
function runwayLights(world: World, k: Kit): GlowLight[] {
  const y = world.runwayElevation;
  const out: GlowLight[] = [];
  const body: Paint = { color: '#c9a21c', rough: 0.5 };
  const lens: Paint = { color: '#d9d6c8', rough: 0.15 };
  k.at.identity();
  const fixture = (x: number, z: number, tint: string, o: Partial<GlowLight> = {}) => {
    k.tube([x, y, z], [x, y + 0.24, z], 0.09, 0.07, body, 8);
    k.tube([x, y + 0.24, z], [x, y + 0.38, z], 0.1, 0.05, lens, 8);
    out.push({ x, y: y + 0.36, z, color: tint, size: 1.5, power: 0.8, ...o });
  };
  const end = RUNWAY.length / 2;
  for (let v = -end + 20; v <= end - 20; v += 60) for (const s of [-1, 1]) fixture(RUNWAY.x + s * (RUNWAY.width / 2 + 1.6), RUNWAY.z + v, '#ffe2a8');
  for (const s of [-1, 1]) {
    for (let i = 0; i < 12; i++) {
      const x = RUNWAY.x + (i - 5.5) * 3.9;
      const z = RUNWAY.z + s * (end + 4);
      k.tube([x, y, z], [x, y + 0.2, z], 0.12, 0.12, body, 8);
      // 進入してくる側には緑、滑走路の中からは赤
      out.push({ x, y: y + 0.24, z, color: '#18ff6a', size: 1.8, power: 1.3, dir: [0, 0.08, s] });
      out.push({ x, y: y + 0.24, z, color: '#ff2412', size: 1.8, power: 1.0, dir: [0, 0.08, -s] });
    }
    // PAPI。進入する側から見て左に 4 台。角度は外側ほど低い
    for (let i = 0; i < 4; i++) {
      const x = RUNWAY.x - s * (RUNWAY.width / 2 + 15 + i * 6);
      const z = RUNWAY.z + s * (end - 262);
      k.box(x, y + 0.42, z, 1.3, 0.36, 1.1, { color: '#c4571b', rough: 0.5 });
      k.box(x, y + 0.42, z + s * 0.57, 1.05, 0.22, 0.04, GLASS);
      for (const e of [-0.5, 0.5]) k.tube([x + e, y, z], [x + e, y + 0.26, z], 0.05, 0.05, STEEL, 5);
      out.push({ x, y: y + 0.42, z: z + s * 0.62, color: '#ffffff', size: 3.2, power: 3, dir: [0, 0.05, s], papi: 3.5 - i * 0.333 });
    }
  }
  // 誘導路と駐機場の青い灯
  for (const s of [-1, 1]) for (const dx of [24, 29, 34]) fixture(RUNWAY.x + dx + 1, PAD.z + s * (dx === 24 ? 14 : 9.6), '#2a62ff', { size: 1.0, power: 0.7 });
  for (let v = -58; v <= 58; v += 14.5) if (Math.abs(APRON.z + v - PAD.z) > 14) fixture(APRON.x - APRON.halfX - 1.2, APRON.z + v, '#2a62ff', { size: 1.0, power: 0.7 });
  return out;
}

export interface Props {
  object: THREE.Object3D;
  glow: Glow;
}

export function buildAirfieldProps({ world, q }: BuildContext): Props {
  const simple = q.look === 'basic';
  const group = new THREE.Group();
  const k = new Kit();
  const y = world.runwayElevation;
  const ground = (x: number, z: number) => world.terrainHeight(x, z);

  move(k, HANGAR.x, y, HANGAR.z);
  hangar(k, HANGAR.w, HANGAR.d, 8.6, 11.8);
  move(k, TOWER.x, ground(TOWER.x, TOWER.z), TOWER.z);
  tower(k);
  // 物置代わりのコンテナ
  const box: Paint[] = [{ color: '#2f5670', rough: 0.6, metal: 0.3, finish: 'sheet' }, { color: '#7d3b27', rough: 0.7, metal: 0.3, finish: 'sheet' }];
  box.forEach((p, i) => {
    move(k, HANGAR.x - HANGAR.w / 2 - 2.9 - i * 3.1, y, HANGAR.z + 4 + i * 0.6);
    k.box(0, 1.42, 0, 2.44, 2.6, 6.06, p);
    k.box(0, 0.08, 0, 2.5, 0.16, 6.1, RUBBER);
  });
  // 駐機中の飛行機。2 機は駐機場、1 機は格納庫の中
  for (const [x, z, rot, c] of [
    [APRON.x - 9, APRON.z - 40, 0.04, '#a5232b'],
    [APRON.x + 9, APRON.z - 41, -0.05, '#23508c'],
    [HANGAR.x + 4, HANGAR.z - 1, Math.PI - 0.25, '#c28a16'],
    [APRON.x - 9, APRON.z + 38, Math.PI + 0.06, '#2c6e4a'],
  ] as const) {
    move(k, x, y + (Math.abs(x - HANGAR.x) < 10 && z < HANGAR.z + 10 ? 0.15 : 0.12), z, rot);
    plane(k, c);
  }
  move(k, APRON.x + 24, y + 0.12, APRON.z - 48, 0.3);
  truck(k, 'fuel');
  move(k, APRON.x + 14, y + 0.12, APRON.z - 58.5, Math.PI / 2);
  truck(k, 'pickup');
  move(k, HANGAR.x - 13, y + 0.12, HANGAR.z + 21, 0.8);
  truck(k, 'tug');
  k.at.identity();
  const spots = [[-3, -47], [3, -47], [-15, -46.5], [15, -47], [29, -40], [29, -52], [-28, -8.5], [-28, 8.5], [-30.5, -11], [-30.5, 11]];
  for (const [dx, dz] of spots) cone(k, APRON.x + dx, y + 0.12, dz === 8.5 || dz === -8.5 || Math.abs(dz) === 11 ? PAD.z + dz : APRON.z + dz);
  const lights = runwayLights(world, k);
  const wire = fence(world, k);
  const board = signs(world, k);

  const solid = new THREE.Mesh(k.build(), kitMaterial(simple, simple ? 1 : 6));
  solid.castShadow = solid.receiveShadow = true;
  solid.name = 'airfield-props';
  const signMat = simple ? new THREE.MeshLambertMaterial({ map: board.map }) : new THREE.MeshStandardMaterial({ map: board.map, roughness: 0.55 });
  const sign = new THREE.Mesh(board.geo, signMat);
  sign.receiveShadow = true;
  const netOpts = { map: meshTexture(), transparent: true, depthWrite: false, side: THREE.DoubleSide } as const;
  const net = new THREE.Mesh(wire, simple ? new THREE.MeshLambertMaterial(netOpts) : new THREE.MeshStandardMaterial({ ...netOpts, roughness: 0.6, metalness: 0.2 }));
  net.renderOrder = 1;
  const glow = buildGlow(lights, simple ? 0.9 : 7);
  group.add(solid, sign, net, glow.points);
  return { object: group, glow };
}
