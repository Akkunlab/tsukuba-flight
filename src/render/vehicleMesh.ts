// 乗り物の 3D モデル。前が -z、上が +y、原点は機体の一番下。
// 形と塗りは scripts/data/vehicle で作った物を読む（public/data/vehicle）。届くまでは空のまま返し、届いたら中身を入れる。
// データを作らず、three.js の部品だけで組むこともできる（ShapeSpec の make）。
import * as THREE from 'three';
import { loadVehicle, type Detail } from './vehicle/assets';
import { bladeBlur, flame, type DiscSpec, type FlameSpec } from './vehicle/effects';

export interface VehicleModel {
  group: THREE.Group;
  spinners: { obj: THREE.Object3D; axis: 'x' | 'y' | 'z'; speed: number }[];
  /** 回転が速いときに見える残像の円盤 */
  discs: THREE.Mesh[];
  flames: THREE.Object3D[];
  /** 軌跡が出る位置（ローカル座標） */
  tail: THREE.Vector3;
}

interface ShapeSpec {
  /** 機体の半径 [m]（影の範囲） */
  radius: number;
  tail: [number, number, number];
  /** 回る部品（形のデータの spin0, spin1, … の順）。solid は、速く回っても残像に替えず見せ続ける */
  spin?: { axis: 'x' | 'y' | 'z'; speed: number; solid?: boolean }[];
  discs?: DiscSpec[];
  flames?: FlameSpec[];
  /** 塗り分けの帯が見えなくなる、ほぼ白い色を選んだときの帯の色 */
  accent?: string;
  /** 形のデータを使わず、その場で組む。parts は回る部品（spin の順）。材質は simple なら MeshLambertMaterial、full なら MeshStandardMaterial などにする */
  make?: (color: THREE.Color, detail: Detail) => { body: THREE.Object3D; parts?: THREE.Object3D[] };
}

/** 4 隅の羽根。隣どうしは逆に回る */
const corners = (x: number, y: number, z: number, speed: number, disc: Omit<DiscSpec, 'at' | 'axis'>) => {
  const at: [number, number, number][] = [[-x, y, -z], [x, y, -z], [-x, y, z], [x, y, z]];
  return { spin: [1, -1, -1, 1].map((k) => ({ axis: 'y' as const, speed: speed * k })), discs: at.map((p) => ({ ...disc, at: p, axis: 'y' as const })) };
};

const SHAPES: Record<string, ShapeSpec> = {
  prop: {
    radius: 5.6,
    tail: [0, 1.6, 4],
    spin: [{ axis: 'z', speed: 60 }],
    discs: [{ at: [0, 1.45, -4.42], radius: 0.98, axis: 'z', blades: 2, chord: 0.17, tip: '#d8a915', sweep: 0.95 }],
    accent: '#17355f',
  },
  paper: {
    radius: 4.5,
    tail: [0, 1, 3],
    spin: [{ axis: 'z', speed: 40 }],
    discs: [{ at: [0, 1, 3.3], radius: 0.43, axis: 'z', blades: 4, chord: 0.3, color: '#7d9dbd', sweep: 0.8 }],
  },
  glider: { radius: 8.6, tail: [0, 1.1, 5.5] },
  drone: { radius: 1.4, tail: [0, 0.72, 0.64], ...corners(0.8, 0.925, 0.896, 80, { radius: 0.41, blades: 2, chord: 0.14, sweep: 1.3 }) },
  heli: {
    radius: 5.6,
    tail: [0, 2.2, 5.6],
    spin: [{ axis: 'y', speed: 45 }, { axis: 'x', speed: 60 }],
    discs: [
      { at: [0, 3.46, -0.2], radius: 4.7, axis: 'y', blades: 4, chord: 0.075, tip: '#d8a915', sweep: 0.3 },
      { at: [0.24, 2.55, 5.2], radius: 0.57, axis: 'x', blades: 2, chord: 0.2, sweep: 1.1 },
    ],
  },
  broom: { radius: 2.6, tail: [0, 1.2, 3.5] },
  carpet: { radius: 2.6, tail: [0, 0.9, 2.4] },
  blimp: {
    radius: 7,
    tail: [0, 3.6, 6.6],
    spin: [{ axis: 'z', speed: 30 }, { axis: 'z', speed: 30 }],
    discs: [-0.75, 0.75].map((x) => ({ at: [x, 0.75, 0.5], radius: 0.57, axis: 'z', blades: 3, chord: 0.18, tip: '#d8a915', sweep: 0.7 })),
  },
  balloon: {
    radius: 12,
    tail: [0, 0.6, 0],
    flames: [-0.19, 0.19].map((x) => ({ at: [x, 3.4, 0], radius: 0.24, length: 2.5, up: true, core: 0x9fc4ff, outer: 0xff8a2c })),
  },
  kotatsu: { radius: 2, tail: [0, 0.4, 1.2], ...corners(0.75, 0.1, 0.75, 50, { radius: 0.31, blades: 5, chord: 0.3, sweep: 0.8 }) },
  rocket: { radius: 10, tail: [0, 0, 1], flames: [{ at: [0, 0, 0.35], radius: 0.95, length: 8.5, core: 0xfff0d0, outer: 0xff8424, speed: 1.8 }] },
  mamachari: {
    radius: 1.8,
    tail: [0, 1.82, 2.8],
    spin: [{ axis: 'x', speed: -30 }, { axis: 'x', speed: -30 }],
    discs: [-0.77, 0.77].map((z) => ({ at: [0, 0.462, z], radius: 0.4, axis: 'x', blades: 28, chord: 0.012, color: '#9a9da1', sweep: 0.4 })),
    flames: [{ at: [0, 1.295, 2.12], radius: 0.21, length: 2.6, core: 0xfff0d0, outer: 0xff8a34, speed: 1.8 }],
  },
  ufo: {
    radius: 6.4,
    tail: [0, 1.6, 0],
    spin: [{ axis: 'y', speed: 4, solid: true }],
    flames: [{ at: [0, 0.5, 0], radius: 1.15, length: 1.5, down: true, core: 0xb8fff0, outer: 0x38e8c8 }],
  },
};

export const SHAPE_IDS = Object.keys(SHAPES);

/** main は速く回る部品を隠すので、隠したくない部品は身代わりを回してもらい、描く直前に向きを写す */
function standIn(obj: THREE.Object3D): THREE.Object3D {
  const dummy = new THREE.Object3D();
  obj.traverse((o) => {
    o.onBeforeRender = () => {
      obj.rotation.copy(dummy.rotation);
      obj.updateMatrixWorld(true);
    };
  });
  return dummy;
}

/** 画面に出す前に読んでおく */
export async function preloadVehicle(shape: string, detail: Detail): Promise<THREE.Object3D> {
  const id = shape in SHAPES ? shape : 'prop';
  return SHAPES[id].make?.(new THREE.Color(), detail).body ?? (await loadVehicle(id, detail)).scene;
}

/** detail は細かさ（simple は軽い設定用） */
export function buildVehicleModel(shape: string, color: string, detail: Detail = 'full'): VehicleModel {
  const id = shape in SHAPES ? shape : 'prop';
  const s = SHAPES[id];
  const group = new THREE.Group();
  group.userData.radius = s.radius;
  const discs = (s.discs ?? []).map(bladeBlur);
  const flames = (s.flames ?? []).map((f) => flame(f, detail));
  for (const o of [...discs, ...flames]) group.add(o);
  const model: VehicleModel = { group, spinners: [], discs, flames, tail: new THREE.Vector3(...s.tail) };
  const paint = new THREE.Color(color);
  const hsl = paint.getHSL({ h: 0, s: 0, l: 0 });
  if (s.accent && hsl.l > 0.8 && hsl.s < 0.5) paint.set(s.accent);
  const attach = (body: THREE.Object3D, part: (i: number) => THREE.Object3D | undefined) => {
    group.add(body);
    (s.spin ?? []).forEach(({ axis, speed, solid }, i) => {
      const obj = part(i);
      if (obj) model.spinners.push({ obj: solid ? standIn(obj) : obj, axis, speed });
    });
  };
  if (s.make) {
    const { body, parts } = s.make(paint, detail);
    body.traverse((o) => (o.castShadow = o.receiveShadow = true));
    attach(body, (i) => parts?.[i]);
    return model;
  }
  loadVehicle(id, detail)
    .then((a) => {
      a.paint.value.copy(paint);
      const body = a.scene.clone();
      // ガラスや灯りだけの回る部品は、名前の後ろに材質が付く（spin0_glasslight）
      attach(body, (i) => body.children.find((o) => o.name === `spin${i}` || o.name.startsWith(`spin${i}_`)));
    })
    .catch((e) => console.warn(`乗り物の形を読み込めませんでした（${id}）`, e));
  return model;
}
