#!/usr/bin/env python3
"""地面の細かい模様を、1 つの配列テクスチャ（public/data/ground/detail.ktx2）にまとめる。

写真は 1 画素 0.5 m なので、低く飛ぶとぼやける。その上に世界座標で重ねる模様で、色は写真のまま、
明るさのむら・法線・粗さだけを足す。

  層 0 草      ambientCG Grass004（CC0）   https://ambientcg.com/view?id=Grass004
  層 1 土と草  ambientCG Ground037（CC0）  https://ambientcg.com/view?id=Ground037
  層 2 舗装    ambientCG Asphalt012（CC0） https://ambientcg.com/view?id=Asphalt012
  層 3 樹冠    このファイルで計算する（遠くの森に使う。1 枚で 160 m 四方）
  層 4 むら    このファイルで計算する（茂り具合や湿り気の斑。向きの無い模様なので、引き伸ばしても筆の跡に見えない。A はゆるやかなむら）
  RG = 法線の x と y、B = 明るさのむら（0.5 が平均）、A = 粗さ（樹冠では高さ）

使い方: python3 scripts/data/build-ground-detail.py <ambientCG の 1K-JPG を展開したフォルダ> [--ktx ktx コマンドの場所]
"""
import argparse
import os
import subprocess
import tempfile

import cv2
import numpy as np
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
SIZE = 512
wrap = cv2.BORDER_WRAP


def read(folder, name, kind):
    a = np.asarray(Image.open(os.path.join(folder, name, f"{name}_1K-JPG_{kind}.jpg")).convert("RGB")).astype(np.float32) / 255
    return cv2.resize(a, (SIZE, SIZE), interpolation=cv2.INTER_AREA)


def blur(a, s):
    p = int(s * 3) + 2
    return cv2.GaussianBlur(np.pad(a, p, mode="wrap"), (0, 0), s)[p:-p, p:-p]


def ambient(folder, name, contrast, bump):
    """写真素材から、明るさのむらと法線と粗さを取り出す。大きなむらは繰り返しが目立つので弱める"""
    lum = np.power(read(folder, name, "Color"), 2.2) @ np.array([0.25, 0.6, 0.15], np.float32)
    lum = np.log(lum + 0.004)
    lum -= 0.65 * blur(lum, SIZE / 6)
    lum = (lum - lum.mean()) * contrast
    n = read(folder, name, "NormalGL")
    rough = read(folder, name, "Roughness")[..., 0]
    xy = (n[..., :2] - n[..., :2].reshape(-1, 2).mean(0)) * bump + 0.5
    return np.dstack([xy, np.clip(0.5 * np.exp(lum), 0, 1), rough])


def canopy(meters=160.0, spacing=7.5, seed=5):
    """上から見た森。木ごとの丸い樹冠と葉のかたまりを、端でつながる高さの画像にする"""
    r = np.random.default_rng(seed)
    k = int(meters / spacing)
    c = (np.stack(np.meshgrid(np.arange(k), np.arange(k)), -1).reshape(-1, 2) + 0.5 + r.uniform(-0.42, 0.42, (k * k, 2))) * SIZE / k
    rad = r.uniform(0.62, 1.05, k * k) * SIZE / k
    top = r.uniform(0.55, 1.0, k * k)
    tone = r.normal(0, 0.16, k * k)
    yy, xx = np.mgrid[0:SIZE, 0:SIZE].astype(np.float32)
    noise = lambda s: (lambda q: q / q.std())(blur(r.normal(size=(SIZE, SIZE)).astype(np.float32), s))
    lump = noise(2.2) * 0.6 + noise(4.5) * 0.4
    best, color = np.zeros((SIZE, SIZE), np.float32), np.zeros((SIZE, SIZE), np.float32)
    for (x, y), q, t, m in zip(c, rad, top, tone):
        dx, dy = np.abs(xx - x), np.abs(yy - y)
        d = np.hypot(np.minimum(dx, SIZE - dx), np.minimum(dy, SIZE - dy)) / q
        h = t * np.sqrt(np.clip(1 - (d * (1 + 0.10 * lump)) ** 2, 0, 1))
        s = h > best
        best[s], color[s] = h[s], m
    h = best + 0.05 * lump * (best > 0.05)
    meter = meters / SIZE
    gx = (np.roll(h, -1, 1) - np.roll(h, 1, 1)) * 5.0 / (2 * meter)
    gy = (np.roll(h, -1, 0) - np.roll(h, 1, 0)) * 5.0 / (2 * meter)
    nz = 1 / np.sqrt(1 + gx ** 2 + gy ** 2)
    # 木と木の間は暗い
    gap = np.clip((blur(h, 5) - h) * 1.6, 0, 1)
    lum = np.exp(color + 0.07 * lump) * (1 - 0.75 * gap) * (0.55 + 0.6 * np.clip(best, 0, 1))
    lum *= 0.5 / lum.mean()
    return np.dstack([-gx * nz * 0.5 + 0.5, gy * nz * 0.5 + 0.5, np.clip(lum, 0, 1), np.clip(best, 0, 1)])


def mottle(seed=11):
    """大きさの違う斑を重ねた、向きの無いむら"""
    r = np.random.default_rng(seed)
    noise = lambda s: (lambda q: q / q.std())(blur(r.normal(size=(SIZE, SIZE)).astype(np.float32), s))
    clump = noise(1.6) * 0.30 + noise(4.0) * 0.42 + noise(9.0) * 0.55 + noise(20.0) * 0.45
    clump /= clump.std()
    slow = noise(22.0) * 0.6 + noise(46.0) * 0.8
    gx, gy = (np.roll(clump, -1, 1) - np.roll(clump, 1, 1)) * 0.9, (np.roll(clump, -1, 0) - np.roll(clump, 1, 0)) * 0.9
    lum = np.exp(0.20 * clump)
    return np.dstack([np.clip(0.5 - gx * 0.5, 0, 1), np.clip(0.5 + gy * 0.5, 0, 1), np.clip(0.5 * lum / lum.mean(), 0, 1), np.clip(0.5 + 0.16 * slow / slow.std(), 0, 1)])


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("folder")
    ap.add_argument("--ktx", default="ktx")
    args = ap.parse_args()
    layers = [ambient(args.folder, "Grass004", 0.9, 1.0), ambient(args.folder, "Ground037", 0.9, 1.0), ambient(args.folder, "Asphalt012", 0.8, 1.0), canopy(), mottle()]
    out = os.path.join(ROOT, "public", "data", "ground", "detail.ktx2")
    with tempfile.TemporaryDirectory() as d:
        files = []
        for i, a in enumerate(layers):
            files.append(os.path.join(d, f"{i}.png"))
            Image.fromarray((np.clip(a, 0, 1) * 255 + 0.5).astype(np.uint8), "RGBA").save(files[-1])
        subprocess.run([args.ktx, "create", "--format", "R8G8B8A8_UNORM", "--assign-tf", "linear", "--layers", str(len(files)), "--encode", "uastc", "--uastc-quality", "2", "--uastc-rdo", "--uastc-rdo-l", "1.0", "--zstd", "18", "--generate-mipmap", "--mipmap-wrap", "wrap", *files, out], check=True)
    print(f"detail.ktx2 {os.path.getsize(out) / 1e6:.2f} MB")
