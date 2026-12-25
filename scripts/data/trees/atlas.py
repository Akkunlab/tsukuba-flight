#!/usr/bin/env python3
"""bake.py が焼いた絵を 1 枚の大きな絵に並べ、public/data/trees/ に置く。

使い方: python3 atlas.py <bake.py の出力フォルダ> <ktx コマンド> <mesh.py の出力フォルダ> [near]
  最後に near を付けると、近くの立体の木の分（leaves.webp と near.bin）だけを作り直す
  sun.ktx2 / sun-half.ktx2 / sky.ktx2   木の種類ごとに 1 層、1 層に 8 × 8 の向き。sun.ktx2 だけ 2 倍の細かさ（high・ultra が後から読む）
  sun: rgb = 太陽だけで照らした色、a = 透明度。sky: rgb = 空だけで照らした色、a = 中心からの奥行き
  hull.bin                絵の向きごとの輪郭（八角形）。板の余白を描かないために使う
  leaves.webp / near.bin  カメラのすぐ近くの立体の木の、葉の束（4 種類 × 4 通り。明るさは平均を 0.5 にそろえる）と頂点
最後に、src/world/trees.ts の MODELS に書く値を出す。
low の lite.webp は、木の形を作り直す前の版で作った物。ここでは作り直さない。
"""
import json
import math
import os
import struct
import subprocess
import sys
from concurrent.futures import ProcessPoolExecutor

import cv2
import numpy as np
import OpenEXR
from PIL import Image

SRC, KTX, NEAR = sys.argv[1:4]
OUT = os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))), 'public', 'data', 'trees')
NAMES = ['kusu', 'kashi', 'konara', 'keyaki', 'sakura', 'icho', 'matsu', 'sugi', 'hinoki', 'take', 'yabu', 'kabu', 'karikomi', 'mori', 'mori-sugi']
CONIFERS = ('sugi', 'hinoki', 'mori-sugi')
TMP = f'{SRC}/_atlas'
GRID, SIZE = 8, 256
GAIN = 4.5  # 暗い色を 8 bit で細かく持つため、明るくして書く。ゲーム側で割り戻す
LEVELS = 6
# 樹冠の平均の色（線形、日光 + 空の光 × 0.35）。航空写真の木の色に合わせる
TONE = {
    'kusu': (0.048, 0.076, 0.024), 'kashi': (0.036, 0.060, 0.022), 'konara': (0.056, 0.083, 0.026), 'keyaki': (0.050, 0.077, 0.028), 'sakura': (0.060, 0.078, 0.030),
    'icho': (0.060, 0.090, 0.026), 'matsu': (0.046, 0.066, 0.027), 'sugi': (0.034, 0.051, 0.022), 'hinoki': (0.042, 0.065, 0.024), 'take': (0.072, 0.100, 0.034),
    'yabu': (0.052, 0.082, 0.025), 'kabu': (0.046, 0.072, 0.025), 'karikomi': (0.040, 0.067, 0.022), 'mori': (0.047, 0.073, 0.025), 'mori-sugi': (0.036, 0.055, 0.022),
}
BARK = dict(matsu=(1.36, 0.92, 0.66))  # 樹皮の色（明るさ 1 あたり）。ほかの木は灰色がかった茶
QUALITY = {'sun-half': '170', 'sky': '150', 'sun': '150'}


def srgb(v):
    v = np.clip(v, 0, 1)
    return np.where(v <= 0.0031308, v * 12.92, 1.055 * v ** (1 / 2.4) - 0.055)


def spread(c, a):
    """透明な所を、まわりの色で埋める（縮小や圧縮で縁が黒くならないように）"""
    levels = [(c * a[..., None], a)]
    while min(levels[-1][1].shape) > 1:
        x, w = levels[-1]
        levels.append((cv2.resize(x, (w.shape[1] // 2, w.shape[0] // 2), interpolation=cv2.INTER_AREA).reshape(w.shape[0] // 2, w.shape[1] // 2, -1), cv2.resize(w, (w.shape[1] // 2, w.shape[0] // 2), interpolation=cv2.INTER_AREA)))
    fill = levels[-1][0] / np.maximum(levels[-1][1][..., None], 1e-6)
    for x, w in levels[-2::-1]:
        up = cv2.resize(fill, (w.shape[1], w.shape[0]), interpolation=cv2.INTER_LINEAR).reshape(*w.shape, -1)
        k = np.clip(w * 4, 0, 1)[..., None]
        fill = x / np.maximum(w[..., None], 1e-6) * k + up * (1 - k)
    return fill.astype(np.float32)


def read(tree, slot, k):
    with OpenEXR.File(f'{SRC}/{tree}/{slot}{k:04d}.exr') as f:
        return next(iter(f.channels().values())).pixels.astype(np.float32)


def load(tree):
    sun = np.zeros((GRID * SIZE, GRID * SIZE, 4), np.float32)
    sky = np.zeros_like(sun)
    for j in range(GRID):
        for i in range(GRID):
            k = j * GRID + i
            a = np.clip(read(tree, 'all', k)[..., 3], 0, 1)
            z = read(tree, 'depth', k)
            hit = ((z < 100) & (a > 0.3)).astype(np.float32)
            d = spread(np.clip((4 - np.minimum(z, 100)) * 0.5 + 0.5, 0, 1)[..., None], hit)[..., 0]
            # 細かい凹凸を残すと、奥行きの補正で絵が渦を巻く
            d = cv2.GaussianBlur(cv2.medianBlur(d, 5), (0, 0), 5.0)
            cell = np.s_[j * SIZE:(j + 1) * SIZE, i * SIZE:(i + 1) * SIZE]
            for dst, slot, extra in ((sun, 'sun', a), (sky, 'sky', d)):
                c = np.maximum(read(tree, slot, k)[..., :3], 0) / np.maximum(a[..., None], 1e-3)
                # 飛び抜けて明るい画素（描画のノイズ）を、まわりの 3 倍までに抑える
                c = np.minimum(c, cv2.blur(np.minimum(c, 0.4), (7, 7)) * 3 + 0.004)
                dst[cell] = np.concatenate([spread(c, np.where(a > 0.25, a, 0)), extra[..., None]], -1)
    # 葉のつやで白っぽくなった分だけ鮮やかさを戻し、平均の色を狙いにそろえる
    # 幹と枝（緑でない所）は、明るさだけをそろえて、くすんだ樹皮の色にする
    w = sun[..., 3:]
    grey = np.array([0.3, 0.59, 0.11], np.float32)
    leaf = []
    for t in (sun, sky):
        c = t[..., :3]
        lum = (c @ grey)[..., None]
        g = np.clip((c[..., 1:2] / np.maximum(c[..., :1], 1e-4) - 1.0) * 5, 0, 1) if tree not in CONIFERS else np.ones_like(lum)
        leaf.append(cv2.GaussianBlur(g, (0, 0), 0.8)[..., None])
        t[..., :3] = np.maximum(lum + (c - lum) * 1.35, lum * 0.12) * leaf[-1] + lum * BARK.get(tree, (1.12, 0.98, 0.82)) * (1 - leaf[-1])
    k = np.array(TONE[tree]) / (((sun[..., :3] + sky[..., :3] * 0.35) * w).sum((0, 1)) / w.sum())
    for t, g in zip((sun, sky), leaf):
        t[..., :3] *= k * g + (k @ grey) * (1 - g)
        # 葉のつや（白い反射）が桃色に転ばないよう、赤と青は緑の割合までに抑える
        c = t[..., :3]
        t[..., :3] = np.minimum(c, c[..., 1:2] * np.array([0.92, 1, 0.62], np.float32)) * g + c * (1 - g)
    return sun, sky


def shrink(sun, sky):
    """半分にする。色は葉のある所だけで平均する"""
    half = lambda v: cv2.resize(v, None, fx=0.5, fy=0.5, interpolation=cv2.INTER_AREA)
    w = sun[..., 3:] + 0.02
    a = half(sun[..., 3])
    W = half(w)[..., None]
    f = lambda t: half(t[..., :3] * w) / W
    return np.concatenate([f(sun), a[..., None]], -1), np.concatenate([f(sky), half(sky[..., 3])[..., None]], -1)


def keep_cover(a, target):
    """縮めると葉が痩せて消えるので、半分より濃い画素の割合が元と同じになるまで濃くする"""
    lo, hi = 0.5, 4.0
    for _ in range(18):
        m = (lo + hi) / 2
        lo, hi = (m, hi) if (a * m > 0.5).mean() < target else (lo, m)
    return np.clip(a * (lo + hi) / 2, 0, 1)


def hull(alpha):
    """向きごとに、絵がちょうど収まる八角形を求める。中心から見た右・左・上・下と、四隅（右上・右下・左上・左下の斜め）の張り出し"""
    out = np.zeros((2, GRID * GRID, 4))
    for k in range(GRID * GRID):
        j, i = divmod(k, GRID)
        ys, xs = np.nonzero(alpha[j * SIZE:(j + 1) * SIZE, i * SIZE:(i + 1) * SIZE] > 0.3)
        x, y = ((xs + 0.5) / SIZE * 2 - 1) * 1.04, ((ys + 0.5) / SIZE * -2 + 1) * 1.04
        far = lambda v: np.percentile(v, 99.96) + 0.02
        out[0, k] = [far(x), far(-x), far(y), far(-y)]
        out[1, k] = [far(x + y) / 2, far(x - y) / 2, far(y - x) / 2, far(-x - y) / 2]
    return np.clip(out / 1.1 * 255 + 0.5, 4, 255).astype(np.uint8)


def save(path, v):
    Image.fromarray((np.concatenate([srgb(v[..., :3] * GAIN), np.clip(v[..., 3:], 0, 1)], -1) * 255 + 0.5).astype(np.uint8)).save(path, compress_level=1)


def near():
    sheet = np.zeros((4 * 256, 4 * 256, 4), np.float32)
    for j, kind in enumerate(('small', 'island', 'fir', 'pine')):
        for i in range(4):
            with OpenEXR.File(f'{NEAR}/leaves-{kind}-{i}.exr') as f:
                v = next(iter(f.channels().values())).pixels.astype(np.float32)
            v = cv2.resize(v, (256, 256), interpolation=cv2.INTER_AREA)
            a = np.clip(v[..., 3], 0, 1)
            c = spread(v[..., :3] / np.maximum(a[..., None], 1e-3), np.where(a > 0.3, a, 0))
            mean = (c * a[..., None]).sum((0, 1)) / a.sum()
            # 束の真ん中は葉が重なって暗く、縁は明るい。そのまま並べると縁が光る模様になるので、束の中のゆるい明暗をならす
            soft = lambda v: cv2.GaussianBlur(v, (0, 0), 14)
            c = c * (mean @ [0.3, 0.59, 0.11]) / (soft((c @ [0.3, 0.59, 0.11]) * a) / np.maximum(soft(a), 1e-3) + 1e-5)[..., None]
            c = c * mean / ((c * a[..., None]).sum((0, 1)) / a.sum())
            # 色は遠くの絵から借りるので、ここには葉ごとの明暗と色のちがいだけを残す
            sheet[j * 256:(j + 1) * 256, i * 256:(i + 1) * 256] = np.concatenate([np.clip(c / mean, 0.25, 2.6) * 0.21, a[..., None]], -1)
    v = np.concatenate([srgb(sheet[..., :3]), sheet[..., 3:]], -1)
    Image.fromarray((v * 255 + 0.5).astype(np.uint8)).save(f'{OUT}/leaves.webp', quality=86, alpha_quality=88, method=6, exact=True)
    table = json.load(open(f'{NEAR}/near.json'))
    assert [t['name'] for t in table] == NAMES[:len(table)]
    head = struct.pack('<I', len(table)) + b''.join(struct.pack('<2If', t['vertices'], t['triangles'], t['card']) for t in table)
    open(f'{OUT}/near.bin', 'wb').write(head + open(f'{NEAR}/near.bin', 'rb').read())


def layer(n):
    """木 1 種類の絵を、縮小した段まで書き出す。ゲームに書く値と、向きごとの輪郭を返す"""
    name = NAMES[n]
    meta = json.load(open(f'{SRC}/{name}/meta.json'))
    sun, sky = load(name)
    outline = hull(sun[..., 3])
    cover = (sun[..., 3] > 0.5).mean()
    lum = [float((t[..., :3] * sun[..., 3:]).sum((0, 1)).mean() / sun[..., 3].sum()) for t in (sun, sky)]
    print(name, '日光', round(lum[0], 4), '空', round(lum[1], 4), '99% の明るさ', np.percentile(sun[..., 1][sun[..., 3] > 0.5], 99).round(3), flush=True)
    for level in range(LEVELS + 1):
        a = sun[..., 3] if level == 0 else keep_cover(sun[..., 3], cover)
        save(f'{TMP}/sun-{level}-{n}.png', np.concatenate([sun[..., :3], a[..., None]], -1))
        save(f'{TMP}/sky-{level}-{n}.png', sky)
        sun, sky = shrink(sun, sky)
    return f"  {{ name: '{name}', crown: {meta['crown']:.3f}, tall: {meta['tall']} }},", outline


def pack(job):
    kind, name, first = job
    files = [f'{TMP}/{kind}-{l}-{n}.png' for l in range(first, first + LEVELS) for n in range(len(NAMES))]
    subprocess.run([KTX, 'create', '--format', 'R8G8B8A8_SRGB', '--assign-tf', 'srgb', '--encode', 'basis-lz', '--clevel', '1', '--qlevel', QUALITY[name], '--threads', '4', '--layers', str(len(NAMES)), '--levels', str(LEVELS), *files, f'{OUT}/{name}.ktx2'], check=True)


def main():
    os.makedirs(OUT, exist_ok=True)
    near()
    if 'near' in sys.argv[4:]:
        return
    os.makedirs(TMP, exist_ok=True)
    with ProcessPoolExecutor(4) as pool:
        lines, hulls = zip(*pool.map(layer, range(len(NAMES))))
        open(f'{OUT}/hull.bin', 'wb').write(np.concatenate(hulls).tobytes())
        print('\n'.join(lines), flush=True)
        # 細かい絵は日光の分だけ。空の光はゆるやかに変わるので、半分の細かさで足りる
        list(pool.map(pack, (('sun', 'sun-half', 1), ('sky', 'sky', 1), ('sun', 'sun', 0))))
    print({f: os.path.getsize(f'{OUT}/{f}') // 1000 for f in sorted(os.listdir(OUT))}, 'KB')


if __name__ == '__main__':
    main()
