// 国土地理院の標高タイル（dem_png）をブラウザで直接読み込み、標高グリッドにする。
// 標高は測量法の基本測量成果なので、加工したものを配らず、遊ぶたびにその場で読み込む。
import type { GridSpec, HeightGrid } from '../sim/world';

const URL = 'https://cyberjapandata.gsi.go.jp/xyz/dem_png';

function tileXY(lat: number, lon: number, z: number) {
  const n = 2 ** z;
  const x = ((lon + 180) / 360) * n;
  const y = ((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * n;
  return { x, y };
}

async function tilePixels(z: number, x: number, y: number): Promise<Uint8ClampedArray | null> {
  const res = await fetch(`${URL}/${z}/${x}/${y}.png`);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`標高タイル ${z}/${x}/${y}: ${res.status}`);
  const bmp = await createImageBitmap(await res.blob());
  const c = new OffscreenCanvas(256, 256);
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.drawImage(bmp, 0, 0);
  return g.getImageData(0, 0, 256, 256).data;
}

/** dem_png の画素を標高 [m] にする（無効値は NaN） */
function decode(r: number, g: number, b: number) {
  const v = r * 65536 + g * 256 + b;
  if (v === 8388608) return NaN;
  return (v >= 8388608 ? v - 16777216 : v) * 0.01;
}

export async function loadHeights(spec: GridSpec, onProgress?: (done: number, total: number) => void): Promise<HeightGrid> {
  const { z, size } = spec;
  const p0 = tileXY(spec.north, spec.west, z);
  const p1 = tileXY(spec.south, spec.east, z);
  const tx0 = Math.floor(p0.x);
  const ty0 = Math.floor(p0.y);
  const tx1 = Math.floor(p1.x);
  const ty1 = Math.floor(p1.y);
  const cols = tx1 - tx0 + 1;
  const rows = ty1 - ty0 + 1;
  const W = cols * 256;
  const H = rows * 256;
  const mosaic = new Float32Array(W * H).fill(NaN);
  let done = 0;
  const jobs: Promise<void>[] = [];
  for (let ty = ty0; ty <= ty1; ty++) {
    for (let tx = tx0; tx <= tx1; tx++) {
      jobs.push(
        tilePixels(z, tx, ty).then((px) => {
          if (px) {
            const ox = (tx - tx0) * 256;
            const oy = (ty - ty0) * 256;
            for (let j = 0; j < 256; j++) {
              for (let i = 0; i < 256; i++) {
                const k = (j * 256 + i) * 4;
                mosaic[(oy + j) * W + ox + i] = decode(px[k], px[k + 1], px[k + 2]);
              }
            }
          }
          onProgress?.(++done, cols * rows);
        }),
      );
    }
  }
  await Promise.all(jobs);
  // 無効値（海や湖）は、まわりの低地の高さで埋める
  const valid = mosaic.filter((v, i) => i % 7 === 0 && !Number.isNaN(v)).sort();
  const fill = valid.length ? valid[valid.length >> 1] : 0;
  // bbox にぴったり合わせて size × size に双線形で取り直す
  const x0 = (p0.x - tx0) * 256;
  const y0 = (p0.y - ty0) * 256;
  const x1 = (p1.x - tx0) * 256;
  const y1 = (p1.y - ty0) * 256;
  const at = (x: number, y: number) => {
    const v = mosaic[Math.min(H - 1, Math.max(0, y)) * W + Math.min(W - 1, Math.max(0, x))];
    return Number.isNaN(v) ? fill : v;
  };
  const heights = new Float32Array(size * size);
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const fx = x0 + ((x1 - x0) * i) / (size - 1) - 0.5;
      const fy = y0 + ((y1 - y0) * j) / (size - 1) - 0.5;
      const ix = Math.floor(fx);
      const iy = Math.floor(fy);
      const tx = fx - ix;
      const ty = fy - iy;
      const a = at(ix, iy) * (1 - tx) + at(ix + 1, iy) * tx;
      const b = at(ix, iy + 1) * (1 - tx) + at(ix + 1, iy + 1) * tx;
      heights[j * size + i] = a * (1 - ty) + b * ty;
    }
  }
  const { minX, maxX, minZ, maxZ } = spec;
  return { minX, maxX, minZ, maxZ, size, heights };
}

/** 横と縦に平均をとってぼかす（端はその場の値を延ばす） */
function boxBlur(src: Float32Array, n: number, r: number): Float32Array {
  const pass = (a: Float32Array, step: number, line: number) => {
    const out = new Float32Array(a.length);
    for (let k = 0; k < n; k++) {
      const o = k * line;
      let sum = 0;
      for (let i = -r; i <= r; i++) sum += a[o + Math.min(n - 1, Math.max(0, i)) * step];
      for (let i = 0; i < n; i++) {
        out[o + i * step] = sum / (2 * r + 1);
        sum += a[o + Math.min(n - 1, i + r + 1) * step] - a[o + Math.max(0, i - r) * step];
      }
    }
    return out;
  };
  return pass(pass(src, 1, n), n, 1);
}

/**
 * 標高から、遠景の陰影を計算する。RG = 法線の x と z、B = 山の影（255 = 日なた）、A = 谷の暗さ（255 = 開けている）。
 * 網目より細かい尾根と谷を見せるためのもの。
 */
export function reliefPixels(g: HeightGrid, sun: { x: number; y: number; z: number }, stride: number): { data: Uint8Array<ArrayBuffer>; size: number } {
  const n = Math.floor((g.size - 1) / stride) + 1;
  const dx = ((g.maxX - g.minX) / (g.size - 1)) * stride;
  const dz = ((g.maxZ - g.minZ) / (g.size - 1)) * stride;
  const h = new Float32Array(n * n);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) h[j * n + i] = g.heights[j * stride * g.size + i * stride];

  // 太陽は西にあるので、西の列から順に「影の天井」を東へ渡していく。1 列進むたびに、太陽の高さの分だけ下がる
  const shift = (-sun.z / sun.x) * (dx / dz);
  const drop = (Math.hypot(sun.x, sun.z) * dx) / Math.abs(sun.x) * (sun.y / Math.hypot(sun.x, sun.z));
  const roof = new Float32Array(n * n).fill(-1e4);
  for (let i = 1; i < n; i++) {
    for (let j = 0; j < n; j++) {
      const f = Math.min(n - 1.001, Math.max(0, j + shift));
      const a = Math.floor(f) * n + i - 1;
      const t = f - Math.floor(f);
      const top = (k: number) => Math.max(h[k], roof[k]);
      roof[j * n + i] = top(a) * (1 - t) + top(a + n) * t - drop;
    }
  }
  const near = boxBlur(h, n, Math.max(1, Math.round(150 / dx)));
  const wide = boxBlur(h, n, Math.max(2, Math.round(520 / dx)));
  const data = new Uint8Array(n * n * 4);
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const k = j * n + i;
      const e = h[j * n + Math.min(n - 1, i + 1)] - h[j * n + Math.max(0, i - 1)];
      const s = h[Math.min(n - 1, j + 1) * n + i] - h[Math.max(0, j - 1) * n + i];
      const nx = -e / (2 * dx);
      const nz = -s / (2 * dz);
      const l = 1 / Math.sqrt(1 + nx * nx + nz * nz);
      const lit = Math.min(1, Math.max(0, 0.5 + (h[k] - roof[k]) / 24));
      const valley = Math.max(0, near[k] - h[k]) / 38 + Math.max(0, wide[k] - h[k]) / 210;
      data[k * 4] = Math.round((nx * l * 0.5 + 0.5) * 255);
      data[k * 4 + 1] = Math.round((nz * l * 0.5 + 0.5) * 255);
      data[k * 4 + 2] = Math.round(lit * 255);
      data[k * 4 + 3] = Math.round(255 / (1 + valley));
    }
  }
  return { data, size: n };
}
