// 写真の読み込みと、コードで描く模様の部品。
import * as THREE from 'three';
import type { World } from '../sim/world';

export interface PhotoSampler {
  colorAt(x: number, z: number): THREE.Color;
}

export async function loadTexture(url: string, renderer: THREE.WebGLRenderer): Promise<THREE.Texture> {
  const tex = await new THREE.TextureLoader().loadAsync(url);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
  return tex;
}

/** 写真を小さく読み、場所ごとの色を引けるようにする（屋根や木の色に使う） */
export async function loadPhotoSampler(world: World, url = '/data/near.jpg', width = 1024): Promise<PhotoSampler> {
  const img = await new THREE.ImageLoader().loadAsync(url);
  const w = Math.min(width, img.width);
  const h = Math.round((img.height / img.width) * w);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(img, 0, 0, w, h);
  const data = ctx.getImageData(0, 0, w, h).data;
  const n = world.data.near;
  return {
    colorAt(x, z) {
      const u = Math.min(w - 1, Math.max(0, Math.floor(((x - n.minX) / (n.maxX - n.minX)) * w)));
      const v = Math.min(h - 1, Math.max(0, Math.floor(((z - n.minZ) / (n.maxZ - n.minZ)) * h)));
      const i = (v * w + u) * 4;
      return new THREE.Color().setRGB(data[i] / 255, data[i + 1] / 255, data[i + 2] / 255, THREE.SRGBColorSpace);
    },
  };
}

export function canvasTex(w: number, h: number, draw: (g: CanvasRenderingContext2D, w: number, h: number) => void, srgb = true): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  draw(c.getContext('2d')!, w, h);
  const t = new THREE.CanvasTexture(c);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 8;
  t.generateMipmaps = true;
  return t;
}

export function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

export function speckle(g: CanvasRenderingContext2D, w: number, h: number, n: number, alpha: number, r: () => number) {
  for (let i = 0; i < n; i++) {
    const v = Math.floor(r() * 255);
    g.fillStyle = `rgba(${v},${v},${v},${alpha * r()})`;
    g.fillRect(r() * w, r() * h, 1 + r() * 2, 1 + r() * 2);
  }
}

/** 値ノイズ。gray なら白黒（色の模様用）、そうでなければ r と g に別の値（詳細・法線用） */
export function noiseTexture(seed: number, size = 256, gray = false): THREE.CanvasTexture {
  const r = rng(seed);
  const t = canvasTex(
    size,
    size,
    (g, w, h) => {
      const img = g.createImageData(w, h);
      const layers = [8, 32, 128].map((n) => {
        const grid = Array.from({ length: (n + 1) * (n + 1) }, () => r());
        return { n, grid };
      });
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          let v = 0;
          let amp = 0.5;
          for (const { n, grid } of layers) {
            const fx = (x / w) * n;
            const fy = (y / h) * n;
            const ix = Math.floor(fx);
            const iy = Math.floor(fy);
            const tx = fx - ix;
            const ty = fy - iy;
            const at = (i: number, j: number) => grid[((j % n) * (n + 1)) + (i % n)];
            const a = at(ix, iy) * (1 - tx) + at(ix + 1, iy) * tx;
            const b = at(ix, iy + 1) * (1 - tx) + at(ix + 1, iy + 1) * tx;
            v += (a * (1 - ty) + b * ty) * amp;
            amp *= 0.5;
          }
          const c = Math.round((v / 0.875) * 255);
          const i = (y * w + x) * 4;
          img.data[i] = c;
          img.data[i + 1] = gray ? c : 255 - c;
          img.data[i + 2] = c;
          img.data[i + 3] = 255;
        }
      }
      g.putImageData(img, 0, 0);
    },
    false,
  );
  return t;
}
