#!/usr/bin/env python3
"""近景の外に立てる木立の絵を、木の絵（scripts/data/trees/bake.py と atlas.py が作る、1 本ずつの 8 × 8 の向き）から組み立てる。

使い方: python3 build-outskirts-trees.py <atlas.py が作った _atlas フォルダ> <ktx コマンド> [確認用の画像を置くフォルダ]
  public/data/outskirts-trees.ktx2  横に 8 方位、縦に 4 つの見下ろす角度 × 3 種類（広葉樹の群れ、針葉樹の混じる群れ、1〜3 本）。1 枚 128 画素
  rgb = 9 月の午後の日ざしと空の光で照らした色（明るさ 1 の光を当てたときの色の 4.5 倍）、a = 透明度
"""
import math
import os
import subprocess
import sys
import tempfile

import cv2
import numpy as np
from PIL import Image

SRC, KTX = sys.argv[1:3]
OUT = os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))), "public", "data", "outskirts-trees.ktx2")
GAIN, GRID, CELL, SIZE = 4.5, 8, 256, 128
# 木の種類の番号と、絵の中での樹冠の半径。atlas.py の NAMES・src/world/trees.ts の MODELS と同じ並び
KUSU, KASHI, KONARA, KEYAKI, MATSU, SUGI, HINOKI, YABU = 0, 1, 2, 3, 6, 7, 8, 10
CROWN = {KUSU: 0.753, KASHI: 0.759, KONARA: 0.755, KEYAKI: 0.754, MATSU: 0.752, SUGI: 0.721, HINOKI: 0.750, YABU: 0.759}
AZIMUTHS, ELEVATIONS, LEVELS = 8, [3, 14, 32, 62], 5
# 太陽の向き（2026-09-23 14:45、つくば）。日光と空の光の強さの比は、ゲームの中の値に合わせる
SUN = np.array([-0.745, 0.537, 0.394])
DIRECT, AMBIENT = 11.9, 2.5
# 種類ごとの（全体の半径, 高さ, 木の本数, 木の半径, 使う木, 縁の低い木の本数と半径）
KINDS = [
    (12.0, 14.0, 13, (3.0, 4.6), [KUSU, KASHI, KONARA, KEYAKI, KUSU, KONARA], 16, (1.7, 2.6)),
    (12.0, 15.0, 17, (2.3, 3.4), [SUGI, SUGI, HINOKI, MATSU, KASHI, SUGI], 6, (1.4, 2.2)),
    (5.0, 9.0, 3, (2.6, 3.3), [KUSU, KONARA, KASHI], 6, (1.2, 1.8)),
]


def linear(v):
    v = v.astype(np.float32) / 255
    return np.where(v <= 0.04045, v / 12.92, ((v + 0.055) / 1.055) ** 2.4)


def srgb(v):
    v = np.clip(v, 0, 1)
    return np.where(v <= 0.0031308, v * 12.92, 1.055 * v ** (1 / 2.4) - 0.055)


def step(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def axes(d):
    """向き d から見たときの、画面の右と上"""
    right = np.array([d[2], 0, -d[0]]) if abs(d[0]) + abs(d[2]) > 1e-3 else np.array([1.0, 0, 0])
    right = right / np.linalg.norm(right)
    return right, np.cross(d, right)


def cell_dir(i, j):
    p, q = (i + 0.5) / GRID * 2 - 1, (j + 0.5) / GRID * 2 - 1
    x, z = (p + q) / 2, (p - q) / 2
    d = np.array([x, 1 - abs(x) - abs(z), z])
    return d / np.linalg.norm(d)


DIRS = np.array([[cell_dir(i, j) for i in range(GRID)] for j in range(GRID)])
PAINT = {}


def picture(model):
    if model not in PAINT:
        read = lambda kind: np.asarray(Image.open(f"{SRC}/{kind}-0-{model}.png"))
        sun, sky = read("sun"), read("sky")
        a = sun[..., 3:] / 255
        PAINT[model] = np.concatenate([linear(sun[..., :3]) / GAIN * a, linear(sky[..., :3]) / GAIN * a, (sky[..., 3:] / 255 * 2 - 1) * a, a], -1).astype(np.float32)
    return PAINT[model]


def plant(kind, seed):
    """木の並び。(x, z, 半径, 高さ, 木の種類, 影に入る高さ)"""
    R, H, n, (r0, r1), models, low, (l0, l1) = KINDS[kind]
    rand = np.random.default_rng(seed)
    out = []
    for _ in range(4000):
        if len(out) >= n:
            break
        r = rand.uniform(r0, r1)
        t, d = rand.uniform(0, 2 * math.pi), (R - r) * math.sqrt(rand.random())
        x, z = d * math.cos(t), d * math.sin(t)
        if all(math.hypot(x - o[0], z - o[1]) > (0.72 if kind < 2 else 0.55) * (r + o[2]) for o in out):
            out.append([x, z, r, H * rand.uniform(0.72, 1.0) * (0.86 + 0.14 * (1 - d / R)), models[int(rand.random() * len(models))], -1e3])
    out[0][3] = H
    # 林の縁は、低い木や茂みで足元が隠れている
    for i in range(low):
        r, t = rand.uniform(l0, l1), (i + rand.uniform(0, 0.8)) / low * 2 * math.pi
        out.append([(R - r) * math.cos(t), (R - r) * math.sin(t), r, r * rand.uniform(1.7, 2.6), YABU, -1e3])
    flat = np.linalg.norm(SUN[[0, 2]])
    s, fall = SUN[[0, 2]] / flat, SUN[1] / flat
    for a in out:
        for b in out:
            t, p = (b[0] - a[0]) * s[0] + (b[1] - a[1]) * s[1], abs(-(b[0] - a[0]) * s[1] + (b[1] - a[1]) * s[0])
            if b is not a and t > 0 and p < b[2]:
                a[5] = max(a[5], b[3] * (0.5 + 0.46 * math.sqrt(1 - (p / b[2]) ** 2)) - (t - a[2]) * fall - a[2] * fall)
    return out


def draw(kind, trees, azimuth, elevation):
    """木立を 1 方向から見た絵。奥の木から順に重ねる"""
    R, H = KINDS[kind][:2]
    a, e = azimuth * 2 * math.pi / AZIMUTHS, math.radians(elevation)
    d = np.array([math.cos(e) * math.cos(a), math.sin(e), math.cos(e) * math.sin(a)])
    right, up = axes(d)
    half = np.array([R * 1.06, math.hypot(math.cos(e) * H / 2, math.sin(e) * R) * 1.06])
    N = SIZE * 2
    xs = ((np.arange(N) + 0.5) / N * 2 - 1) * half[0]
    ys = (1 - (np.arange(N) + 0.5) / N * 2) * half[1]
    X, Y = np.meshgrid(xs, ys)
    canvas = np.zeros((N, N, 4), np.float32)
    flat = np.linalg.norm(SUN[[0, 2]])
    for x, z, r, h, model, shade in sorted(trees, key=lambda t: t[0] * d[0] + t[1] * d[2] + t[3] / 2 * d[1]):
        S = np.array([r / CROWN[model], h / 2, r / CROWN[model]])
        c = np.array([x, h / 2 - H / 2, z])
        ray = d / S
        ray /= np.linalg.norm(ray)
        j, i = np.unravel_index(np.argmax(DIRS @ ray), (GRID, GRID))
        n = DIRS[j, i]
        r1, u1 = axes(n)
        # 画面の点を、木が単位の球になる空間へ移し、用意してある向きの絵の上の場所にする
        p = ((X - c @ right)[..., None] * right + (Y - c @ up)[..., None] * up) / S
        q = p - ray * ((p @ n) / (ray @ n))[..., None]
        u, v = q @ r1, q @ u1
        at = lambda w, o: ((w * 0.5 / 1.04 + 0.5) * CELL + o * CELL - 0.5).astype(np.float32)
        inside = (np.abs(u) < 1.03) & (np.abs(v) < 1.03)
        t = cv2.remap(picture(model), at(u, i), at(-v, j), cv2.INTER_LINEAR)
        alpha = t[..., 7] * inside
        k = 1 / np.maximum(t[..., 7:], 1e-3)
        local = (r1 * u[..., None] + u1 * v[..., None] + n * (t[..., 6:7] * k)) * S
        height = local[..., 1] + h / 2
        # まわりの木の影に入る所と、込んだ木の足元は暗い
        lit = step(-1, 1.4, height - shade - (local[..., [0, 2]] @ SUN[[0, 2]]) / flat * SUN[1] / flat)
        light = 0.35 + 0.65 * step(0.1, 0.9, height / h)
        rgb = (t[..., :3] * k * lit[..., None] * DIRECT + t[..., 3:6] * k * light[..., None] * AMBIENT) / (DIRECT + AMBIENT)
        canvas[..., :3] = canvas[..., :3] * (1 - alpha[..., None]) + rgb * alpha[..., None]
        canvas[..., 3] = canvas[..., 3] * (1 - alpha) + alpha
    return canvas


def shrink(v):
    return cv2.resize(v, (v.shape[1] // 2, v.shape[0] // 2), interpolation=cv2.INTER_AREA)


def finish(v, cover):
    """縮めても木が痩せない濃さにし、透明な所を木の色で埋める"""
    a = v[..., 3]
    lo, hi = 0.5, 4.0
    for _ in range(16):
        m = (lo + hi) / 2
        lo, hi = (m, hi) if (a * m > 0.5).mean() < cover else (lo, m)
    color = v[..., :3] / np.maximum(a[..., None], 1e-3)
    known = (a > 0.2).astype(np.float32)
    fill = np.dstack([cv2.GaussianBlur(color[..., c] * known, (0, 0), 6) for c in range(3)]) / np.maximum(cv2.GaussianBlur(known, (0, 0), 6), 1e-4)[..., None]
    k = np.clip(a * 4, 0, 1)[..., None]
    return np.concatenate([color * k + fill * (1 - k), np.clip(a * (lo + hi) / 2, 0, 1)[..., None]], -1)


def main():
    rows = []
    for kind in range(len(KINDS)):
        trees = plant(kind, 4 + kind)
        rows += [np.concatenate([shrink(draw(kind, trees, a, e)) for a in range(AZIMUTHS)], 1) for e in ELEVATIONS]
    sheet = np.concatenate(rows, 0)
    cover = (sheet[..., 3] > 0.5).mean()
    with tempfile.TemporaryDirectory() as tmp:
        files = []
        for level in range(LEVELS):
            v = finish(sheet, cover)
            rgba = (np.concatenate([srgb(v[..., :3] * GAIN), v[..., 3:]], -1) * 255 + 0.5).astype(np.uint8)
            files.append(f"{tmp}/{level}.png")
            Image.fromarray(rgba).save(files[-1], compress_level=1)
            if level == 0 and len(sys.argv) > 3:
                k = rgba[..., 3:] / 255
                Image.fromarray((rgba[..., :3] * k + 120 * (1 - k)).astype(np.uint8)).save(f"{sys.argv[3]}/groves.jpg", quality=90)
            sheet = shrink(sheet)
        subprocess.run([KTX, "create", "--format", "R8G8B8A8_SRGB", "--assign-tf", "srgb", "--encode", "basis-lz", "--clevel", "2", "--qlevel", "190", "--threads", "4", "--levels", str(LEVELS), *files, OUT], check=True)
    print(f"{os.path.getsize(OUT) / 1e3:.0f} KB")


if __name__ == "__main__":
    main()
