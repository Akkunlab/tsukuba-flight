// 地面の航空写真。近景を 4 × 5 のタイルに分け、まず軽い 1 枚で始めて、届いたタイルから細かい写真に差し替える。
// 地面だけでなく、建物の屋根も同じ写真を使う。
import * as THREE from 'three';
import type { QualitySpec } from '../render/quality';
import type { World } from '../sim/world';
import { loadKTX2 } from './ktx2';
import { loadTexture } from './textures';

export interface PhotoTile {
  col: number;
  row: number;
  /** タイルの範囲（ワールド座標 [m]） */
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  /** シェーダーに渡す写真。細かい写真が届くと value が差し替わる */
  map: { value: THREE.Texture };
  /** 写真の座標 = worldPosition.xz * uv.zw + uv.xy。map と一緒に差し替わる */
  uv: { value: THREE.Vector4 };
}

export interface PhotoTiles {
  cols: number;
  rows: number;
  tiles: PhotoTile[];
  /** 近景のすぐ外の帯（地面だけが使う。low では空） */
  outer: PhotoTile[];
  /** その場所のタイル（範囲の外は一番近いタイル） */
  at(x: number, z: number): PhotoTile;
}

/** タイルの写真の外側に重ねて入れてある幅（写真の幅に対する割合。scripts/data/build-ground.py と同じ値） */
const GUTTER = 8 / 2048;
/** 近景のすぐ外に、細かい写真を足す帯の幅 [m]（scripts/data/build-ground.py と同じ値） */
export const OUTER = 1300;
/** 帯の写真を 1 枚にまとめた outer-half.ktx2 の、横と縦の枚数 */
const OUTER_COLS = 6;
const OUTER_ROWS = 3;

const streams = new WeakMap<PhotoTiles, (camera: THREE.Camera) => void>();

/** 毎フレーム呼ぶ。カメラに近いタイルから順に、細かい写真を読んで差し替える */
export function streamPhotoTiles(tiles: PhotoTiles, camera: THREE.Camera) {
  streams.get(tiles)?.(camera);
}

/** 帯を 18 枚（北 5・南 5・西 4・東 4）に分ける。並びは scripts/data/build-ground.py と同じ */
function outerAreas(n: { minX: number; maxX: number; minZ: number; maxZ: number }): [number, number, number, number][] {
  const cut = (a: number, b: number, k: number) => Array.from({ length: k }, (_, i): [number, number] => [a + ((b - a) * i) / k, a + ((b - a) * (i + 1)) / k]);
  const wide = cut(n.minX - OUTER, n.maxX + OUTER, 5);
  const tall = cut(n.minZ, n.maxZ, 4);
  return [
    ...wide.map(([a, b]): [number, number, number, number] => [a, b, n.minZ - OUTER, n.minZ]),
    ...wide.map(([a, b]): [number, number, number, number] => [a, b, n.maxZ, n.maxZ + OUTER]),
    ...tall.map(([a, b]): [number, number, number, number] => [n.minX - OUTER, n.minX, a, b]),
    ...tall.map(([a, b]): [number, number, number, number] => [n.maxX, n.maxX + OUTER, a, b]),
  ];
}

export async function loadPhotoTiles(renderer: THREE.WebGLRenderer, world: World, q: QualitySpec): Promise<PhotoTiles> {
  const cols = 4;
  const rows = 5;
  const n = world.data.near;
  const w = (n.maxX - n.minX) / cols;
  const h = (n.maxZ - n.minZ) / rows;
  const low = q.ground.photo === 'lite';
  const lite = await loadTexture(low ? '/data/near.jpg' : '/data/ground/near.jpg', renderer);
  // JPEG は上（北 = minZ）が v = 1、KTX2 は上が v = 0
  const whole = new THREE.Vector4(-n.minX / (n.maxX - n.minX), 1 + n.minZ / (n.maxZ - n.minZ), 1 / (n.maxX - n.minX), -1 / (n.maxZ - n.minZ));
  const tiles: PhotoTile[] = [];
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      tiles.push({ col, row, minX: n.minX + col * w, maxX: n.minX + (col + 1) * w, minZ: n.minZ + row * h, maxZ: n.minZ + (row + 1) * h, map: { value: lite }, uv: { value: whole.clone() } });
    }
  }
  const outer = low ? [] : outerAreas(n).map(([minX, maxX, minZ, maxZ], i): PhotoTile => ({ col: i % OUTER_COLS, row: Math.floor(i / OUTER_COLS), minX, maxX, minZ, maxZ, map: { value: lite }, uv: { value: whole.clone() } }));
  const clamp = (v: number, max: number) => Math.min(max, Math.max(0, Math.floor(v)));
  const out: PhotoTiles = { cols, rows, tiles, outer, at: (x, z) => tiles[clamp((z - n.minZ) / h, rows - 1) * cols + clamp((x - n.minX) / w, cols - 1)] };

  if (q.ground.photo === 'half') {
    const sharpen = async () => {
      const near = await loadKTX2('/data/ground/near-half.ktx2', renderer);
      near.anisotropy = 6;
      renderer.initTexture(near);
      for (const t of tiles) {
        t.map.value = near;
        t.uv.value.set(-n.minX / (n.maxX - n.minX), -n.minZ / (n.maxZ - n.minZ), 1 / (n.maxX - n.minX), 1 / (n.maxZ - n.minZ));
      }
      const around = await loadKTX2('/data/ground/outer-half.ktx2', renderer);
      around.anisotropy = 6;
      renderer.initTexture(around);
      for (const t of outer) {
        const k = 1 - 4 * GUTTER;
        const su = k / (t.maxX - t.minX) / OUTER_COLS;
        const sv = k / (t.maxZ - t.minZ) / OUTER_ROWS;
        t.map.value = around;
        t.uv.value.set((t.col + 2 * GUTTER) / OUTER_COLS - t.minX * su, (t.row + 2 * GUTTER) / OUTER_ROWS - t.minZ * sv, su, sv);
      }
      lite.dispose();
    };
    sharpen().catch((e) => console.warn('細かい写真を読み込めませんでした', e));
  } else if (q.ground.photo === 'tiles') {
    const files: [PhotoTile, string][] = [...tiles.map((t): [PhotoTile, string] => [t, `near-${t.col}-${t.row}`]), ...outer.map((t, i): [PhotoTile, string] => [t, `outer-${i}`])];
    streams.set(out, tileStream(renderer, files, lite));
  }
  return out;
}

/** 近いタイルから 2 枚ずつ読み、GPU へは間を空けて 1 枚ずつ送る（送るときに画面が引っかからないように） */
function tileStream(renderer: THREE.WebGLRenderer, files: [PhotoTile, string][], lite: THREE.Texture) {
  const waiting = new Map(files);
  const arrived: [PhotoTile, THREE.Texture][] = [];
  let loading = 0;
  let nextUpload = 0;
  let left = files.length;
  const ahead = new THREE.Vector3();
  return (camera: THREE.Camera) => {
    if (!left) return;
    const now = performance.now();
    if (arrived.length && now >= nextUpload) {
      const [t, tex] = arrived.shift()!;
      renderer.initTexture(tex);
      const k = 1 - 2 * GUTTER;
      const su = k / (t.maxX - t.minX);
      const sv = k / (t.maxZ - t.minZ);
      t.map.value = tex;
      t.uv.value.set(GUTTER - t.minX * su, GUTTER - t.minZ * sv, su, sv);
      nextUpload = now + 90;
      if (--left === 0) lite.dispose();
      return;
    }
    if (loading + arrived.length >= 2 || !waiting.size) return;
    // カメラの少し前を中心に、近い順に選ぶ
    camera.getWorldDirection(ahead).multiplyScalar(350).add(camera.position);
    const away = (t: PhotoTile) => Math.hypot(Math.max(t.minX - ahead.x, 0, ahead.x - t.maxX), Math.max(t.minZ - ahead.z, 0, ahead.z - t.maxZ));
    let best: PhotoTile | null = null;
    for (const t of waiting.keys()) if (!best || away(t) < away(best)) best = t;
    const tile = best!;
    const name = waiting.get(tile)!;
    waiting.delete(tile);
    loading++;
    loadKTX2(`/data/ground/${name}.ktx2`, renderer)
      .then((tex) => arrived.push([tile, tex]))
      .catch((e) => {
        console.warn('細かい写真を読み込めませんでした', e);
        left--;
      })
      .finally(() => loading--);
  };
}
