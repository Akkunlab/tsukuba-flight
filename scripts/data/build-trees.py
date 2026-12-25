#!/usr/bin/env python3
"""近景の航空写真から木を 1 本ずつ見つけ、public/data/trees.bin にする。

使い方: python3 scripts/data/build-trees.py [確認用の画像を置くフォルダ]
  要る物: numpy, pillow, opencv-python, numba と、.cache/tiles/nendophoto2008/18（z18 の写真）、public/data/world.json

手順:
  1. 写真の色と細かい凹凸から「木らしさ」を求める。手本は OSM の森（木）と、それ以外（木でない）。手本の間違いは、いちど学んだ結果で除いて学び直す
  2. 木の範囲の中で、明るい盛り上がり（樹冠）を大きさを変えながら探し、重ならないように選ぶ。すき間は後から埋める
  3. 建物・水・滑走路のまわりを除き、樹冠の広さと、まわりがどれだけ森かで高さと種類を決める

形式（リトルエンディアン）: Uint32 本数 n、Uint16 x[n]、Uint16 z[n]（0..65535 を near の minX..maxX / minZ..maxZ に対応）、
Uint8 高さ[n]（0.1 m）、Uint8 樹冠の半径[n]（0.05 m）、Uint8 種類[n]、Uint8 色むら[n]
  種類: 0 丸い広葉樹 / 1 横に広がる広葉樹（ケヤキやサクラ） / 2 松 / 3 杉・ヒノキ / 4 小さい木 / 5 低木
  色むら: 上 4 bit = 明るさ、下 4 bit = 黄み（どちらも写真の樹冠の色から。8 が平均）
"""
import json
import math
import os
import sys

import cv2
import numpy as np
from numba import njit
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
TILES = os.path.join(ROOT, '.cache', 'tiles', 'nendophoto2008', '18')
DATA = os.path.join(ROOT, 'public', 'data')
RUNWAY = dict(x=50, z=-1300, length=1000, width=45)
Image.MAX_IMAGE_PIXELS = None
cv2.setNumThreads(4)


def tile_xy(lat, lon, z=18):
    n = 2 ** z
    return (lon + 180) / 360 * n, (1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * n


def load_photo(near):
    x0, y0 = tile_xy(near['north'], near['west'])
    x1, y1 = tile_xy(near['south'], near['east'])
    ax, ay = int(x0), int(y0)
    im = Image.new('RGB', ((int(x1) - ax + 1) * 256, (int(y1) - ay + 1) * 256))
    for x in range(ax, int(x1) + 1):
        for y in range(ay, int(y1) + 1):
            im.paste(Image.open(f'{TILES}/{x}/{y}.png').convert('RGB'), ((x - ax) * 256, (y - ay) * 256))
    return np.asarray(im.crop([round((v - a) * 256) for v, a in ((x0, ax), (y0, ay), (x1, ax), (y1, ay))]))


def blur(a, s):
    return cv2.GaussianBlur(a, (0, 0), s, borderType=cv2.BORDER_REFLECT)


def features(rgb):
    """木を見分ける特徴（半分の細かさ、約 1 m/画素）"""
    f = rgb.astype(np.float32) / 255
    lum = f @ np.array([0.3, 0.59, 0.11], np.float32)
    s = f.sum(-1) + 0.05
    green = (2 * f[..., 1] - f[..., 0] - f[..., 2]) / s
    blue = (f[..., 2] - f[..., 0]) / s
    half = lambda a: cv2.resize(a, None, fx=0.5, fy=0.5, interpolation=cv2.INTER_AREA)
    # 凹凸：葉の束くらいの細かさ（1〜2 m）と、樹冠くらいの細かさ（3〜6 m）
    fine = lum - blur(lum, 2.5)
    crown = blur(lum, 2.5) - blur(lum, 9)
    out = [blur(green, 2), blur(green, 8), blur(blue, 2), blur(blue, 8), blur(lum, 2), blur(lum, 8),
           np.log(blur(fine * fine, 5) + 1e-5), np.log(blur(crown * crown, 9) + 1e-5), blur((lum < 0.3).astype(np.float32), 6)]
    return np.stack([half(a) for a in out], -1), lum, green, blue


def quad(F):
    """2 次までの項"""
    k = F.shape[-1]
    return np.concatenate([np.ones((*F.shape[:-1], 1), np.float32), F] + [F[..., i:i + 1] * F[..., i:] for i in range(k)], -1)


def fit(X, y, w, lam=1e-3, it=12):
    """重みつきロジスティック回帰（ニュートン法）"""
    b = np.zeros(X.shape[1], np.float64)
    X = X.astype(np.float64)
    for _ in range(it):
        p = 1 / (1 + np.exp(-np.clip(X @ b, -30, 30)))
        r = w * np.maximum(p * (1 - p), 1e-5)
        b += np.linalg.solve((X * r[:, None]).T @ X + lam * len(y) * np.eye(len(b)), X.T @ (w * (y - p)) - lam * len(y) * b)
    return b.astype(np.float32)


@njit(cache=True)
def pick(xs, ys, rs, W, H, overlap):
    """点数の高い順に見て、もう選んだ樹冠と重なりすぎる物を捨てる"""
    cell = 16
    gw, gh = W // cell + 1, H // cell + 1
    head = np.full(gw * gh, -1, np.int64)
    nxt = np.full(len(xs), -1, np.int64)
    keep = np.zeros(len(xs), np.bool_)
    for i in range(len(xs)):
        cx, cy = int(xs[i]) // cell, int(ys[i]) // cell
        ok = True
        for gy in range(max(0, cy - 2), min(gh, cy + 3)):
            for gx in range(max(0, cx - 2), min(gw, cx + 3)):
                j = head[gy * gw + gx]
                while j >= 0:
                    d = math.hypot(xs[i] - xs[j], ys[i] - ys[j])
                    if d < overlap * (rs[i] + rs[j]):
                        ok = False
                        break
                    j = nxt[j]
                if not ok:
                    break
            if not ok:
                break
        if ok:
            keep[i] = True
            k = cy * gw + cx
            nxt[i] = head[k]
            head[k] = i
    return keep


def vary_small(x, z, h, r, kind):
    """低木と小さい木は、写真からは大きさを読み切れず、どれも同じになる。植え込みの並びごとに大きさを変え、1 本ずつも少しずらす"""
    dice = lambda v: np.modf(np.abs(np.sin(v)) * 43758.5453)[0]

    def drift(size, seed):
        """場所でゆるやかに変わるむら（-1..1）"""
        i, j = np.floor(x / size), np.floor(z / size)
        u, v = x / size - i, z / size - j
        u, v = u * u * (3 - 2 * u), v * v * (3 - 2 * v)
        g = lambda a, b: dice(a * 127.1 + b * 311.7 + seed * 74.7)
        return ((g(i, j) * (1 - u) + g(i + 1, j) * u) * (1 - v) + (g(i, j + 1) * (1 - u) + g(i + 1, j + 1) * u) * v) * 2 - 1

    one = lambda seed: dice(x * 12.9898 + z * 78.233 + seed) * 2 - 1
    scale = lambda base, wide, seed, each, lo, hi: np.clip(base + wide * drift(24, seed) + each * one(seed), lo, hi)
    h = np.where(kind == 5, h * scale(0.88, 0.6, 1, 0.16, 0.38, 1.55), np.where(kind == 4, h * scale(0.98, 0.34, 2, 0.14, 0.58, 1.45), h))
    r = np.where(kind == 5, r * scale(0.92, 0.36, 3, 0.2, 0.5, 1.35), np.where(kind == 4, r * scale(1.0, 0.24, 4, 0.14, 0.62, 1.35), r))
    return h, r


def main():
    world = json.load(open(os.path.join(DATA, 'world.json')))
    near = world['near']
    rgb = load_photo(near)
    H, W = rgb.shape[:2]
    mx, mz = (near['maxX'] - near['minX']) / W, (near['maxZ'] - near['minZ']) / H
    to_px = lambda poly, k=1.0: np.round(np.array([((x - near['minX']) / mx * k, (z - near['minZ']) / mz * k) for x, z in poly]) * 16).astype(np.int32)

    def raster(polys, k=1.0):
        m = np.zeros((int(H * k), int(W * k)), np.uint8)
        for p in polys:
            cv2.fillPoly(m, [to_px(p, k)], 1, shift=4)
        return m

    built = raster(b['p'] for b in world['buildings'])
    water = raster(world['water'])
    wood = raster(world['woods'], 0.5)[: H // 2, : W // 2]

    # 1. 木らしさ
    F, lum, green, blue = features(rgb)
    F = F[: H // 2, : W // 2]
    mean, std = F.reshape(-1, F.shape[-1]).mean(0), F.reshape(-1, F.shape[-1]).std(0)
    Q = quad(np.clip((F - mean) / std, -4, 4))
    rand = np.random.default_rng(1)
    blocked = cv2.resize(cv2.dilate(built | water, np.ones((5, 5), np.uint8)), (W // 2, H // 2), interpolation=cv2.INTER_NEAREST)
    inner = cv2.erode(wood, np.ones((9, 9), np.uint8)) > 0
    outer = cv2.dilate(wood, np.ones((9, 9), np.uint8)) == 0
    pos = np.flatnonzero((inner & (blocked == 0)).ravel())
    neg = np.flatnonzero((outer & (blocked == 0)).ravel())
    pos, neg = rand.choice(pos, 90000, replace=False), rand.choice(neg, 150000, replace=False)
    X = np.concatenate([Q.reshape(-1, Q.shape[-1])[pos], Q.reshape(-1, Q.shape[-1])[neg]])
    y = np.concatenate([np.ones(len(pos)), np.zeros(len(neg))])
    keep = np.ones(len(y), bool)
    for _ in range(3):
        beta = fit(X[keep], y[keep], np.where(y[keep] > 0, (keep & (y == 0)).sum() / (keep & (y > 0)).sum(), 1.0))
        p = 1 / (1 + np.exp(-np.clip(X @ beta, -30, 30)))
        keep = np.where(y > 0, p > 0.35, p < 0.6)
    prob = 1 / (1 + np.exp(-np.clip(Q @ beta, -30, 30)))
    prob = blur(prob, 0.8)
    prob = np.clip(prob + 0.12 * wood, 0, 1)
    tree = cv2.resize(prob, (W, H), interpolation=cv2.INTER_LINEAR)
    # 木の範囲。緑でない所（屋根・道・土）は、色で念を押す
    # 1 本だけ立つ木はまわりが森でないので、濃い緑で凹凸のある所も木とみなす（芝や作物は明るくなめらか）
    soft, tone = blur(lum, 1.6), blur(green, 1.8)
    rough = np.sqrt(blur((lum - blur(lum, 2.5)) ** 2, 2.5))
    single = (tone > 0.075) & (soft < 0.40) & (rough > 0.032) & (tree > 0.06)
    mask = ((tree > 0.55) & (blur(green, 2.2) > 0.035) | single) & (built == 0) & (water == 0)
    mask = cv2.morphologyEx(mask.astype(np.uint8), cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3)))
    print(f'木の範囲 {mask.mean() * 100:.1f} %', file=sys.stderr)

    # 2. 樹冠。範囲の外は暗いことにして、明るい盛り上がりを探す
    local = blur(lum, 16)
    rel = (lum - local) / (np.sqrt(blur((lum - local) ** 2, 16)) + 0.02)
    crown = np.where(mask > 0, np.clip(rel, -1.6, 1.6), -1.8).astype(np.float32)
    best = np.full((H, W), -9, np.float32)
    radius = np.zeros((H, W), np.float32)
    dense = blur(mask.astype(np.float32), 16)
    for sigma in (2.4, 3.2, 4.3, 5.6, 7.2, 9.0):
        r = -cv2.Laplacian(blur(crown, sigma), cv2.CV_32F, ksize=1) * sigma ** 2 * (sigma / 4.3) ** 0.35
        # 森の中の小さい山は、1 つの樹冠の中の枝ぶりとみなす
        win = r > best if sigma > 4 else (r > best) & (dense < (0.45 if sigma < 3 else 0.7))
        best[win] = r[win]
        radius[win] = sigma * 1.72
    size = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (7, 7))
    top = (cv2.dilate(best, size) == best) & (mask > 0) & (best > 0.12)
    ys, xs = np.nonzero(top)
    order = np.argsort(-best[ys, xs] * np.sqrt(radius[ys, xs]))
    xs, ys = xs[order].astype(np.float64), ys[order].astype(np.float64)
    rs = radius[ys.astype(int), xs.astype(int)].astype(np.float64)
    keep = pick(xs, ys, rs, W, H, 0.7)
    xs, ys, rs = xs[keep], ys[keep], rs[keep]
    # すき間を埋める
    for _ in range(3):
        cover = np.zeros((H, W), np.uint8)
        for x, y_, r in zip(xs, ys, rs):
            cv2.circle(cover, (int(x), int(y_)), int(r * 1.05), 1, -1)
        gap = cv2.distanceTransform((mask & (1 - cover)).astype(np.uint8), cv2.DIST_L2, 5)
        g = blur(gap, 1.2)
        ny, nx = np.nonzero((cv2.dilate(g, size) == g) & (gap > 2.8))
        nr = np.clip(gap[ny, nx] * 1.7, 4.0, 10).astype(np.float64)
        o = np.argsort(-nr)
        nx, ny, nr = nx[o].astype(np.float64), ny[o].astype(np.float64), nr[o]
        k = pick(np.concatenate([xs, nx]), np.concatenate([ys, ny]), np.concatenate([rs, nr]), W, H, 0.6)
        k[: len(xs)] = True
        xs, ys, rs = (np.concatenate([a, b])[k] for a, b in ((xs, nx), (ys, ny), (rs, nr)))

    # 並木・庭木・生け垣。町の中で、まわりより暗い緑の小さな点を拾う
    # 建物の縁は影が緑に見えるので、1.4 m より近い所は見ない
    away = cv2.distanceTransform((built == 0).astype(np.uint8), cv2.DIST_L2, 5) * mx
    town = (away > 1.4) & (away < 32)
    leafy = np.clip((blur(green, 1.0) - 0.055) / 0.07, 0, 1) * np.clip((blur(lum, 9) - blur(lum, 1.1) + 0.02) / 0.13, 0, 1) * np.clip((0.46 - blur(lum, 1.1)) / 0.08, 0, 1)
    leafy *= (cv2.dilate(mask, np.ones((5, 5), np.uint8)) == 0) & (built == 0) & (water == 0) & town
    best, radius = np.zeros((H, W), np.float32), np.zeros((H, W), np.float32)
    for sigma in (1.7, 2.3, 3.1, 4.1):
        v = -cv2.Laplacian(blur(leafy.astype(np.float32), sigma), cv2.CV_32F, ksize=1) * sigma ** 2
        best, radius = np.where(v > best, v, best), np.where(v > best, sigma * 1.65, radius)
    ny, nx = np.nonzero((cv2.dilate(best, np.ones((5, 5), np.uint8)) == best) & (best > 0.21))
    o = np.argsort(-best[ny, nx])
    nx, ny = nx[o].astype(np.float64), ny[o].astype(np.float64)
    nr = radius[ny.astype(int), nx.astype(int)].astype(np.float64)
    k = pick(np.concatenate([xs, nx]), np.concatenate([ys, ny]), np.concatenate([rs, nr]), W, H, 0.75)
    k[: len(xs)] = True
    print(f'並木と庭木 {k[len(xs):].sum()} 本', file=sys.stderr)
    xs, ys, rs = (np.concatenate([a, b])[k] for a, b in ((xs, nx), (ys, ny), (rs, nr)))

    # 3. 建物・水・滑走路のまわりを除き、高さと種類を決める
    ix, iy = xs.astype(int), ys.astype(int)
    wall = cv2.distanceTransform((built == 0).astype(np.uint8), cv2.DIST_L2, 5)[iy, ix] * mx
    shore = cv2.distanceTransform((water == 0).astype(np.uint8), cv2.DIST_L2, 5)[iy, ix] * mx
    r = np.minimum(rs * mx, np.minimum(wall + 0.6, shore + 1.5))
    x, z = near['minX'] + (xs + 0.5) * mx, near['minZ'] + (ys + 0.5) * mz
    dx, dz = np.abs(x - RUNWAY['x']) - RUNWAY['width'] / 2, np.abs(z - RUNWAY['z']) - RUNWAY['length'] / 2
    clear = (dx > np.where(x > RUNWAY['x'], 120, 75)) | (dz > 160)
    forest = blur(mask.astype(np.float32), 38)[iy, ix]
    ok = (r > 0.9) & clear
    noise = blur(rand.standard_normal((H // 32 + 1, W // 32 + 1)).astype(np.float32), 2.2)
    noise = noise[iy // 32, ix // 32] / noise.std()
    # 樹冠の中の色（写真）
    cl, cb, cg = (blur(a.astype(np.float32), 2.5)[iy, ix] for a in (lum, blue, green))
    wl, wb = blur(lum, 22)[iy, ix], blur(blue, 22)[iy, ix]
    ref = ok & (forest > 0.5)
    zl, zb = (wl - wl[ref].mean()) / wl[ref].std(), (wb - wb[ref].mean()) / wb[ref].std()
    f = np.clip((forest - 0.3) / 0.45, 0, 1)
    u = rand.random(len(x))
    h = (2.6 + 2.35 * r) * (1 - f) + (9.5 + 1.9 * r) * f
    h *= 0.88 + 0.24 * u
    kind = np.where(noise + 0.5 * rand.standard_normal(len(x)) > 0.35, 1, 0)
    dark = -zl + 0.35 * zb + 0.35 * noise
    conifer = (dark > 0.75) & (forest > 0.35)
    kind[conifer] = np.where(noise[conifer] + 0.4 * rand.standard_normal(conifer.sum()) > 0.1, 3, 2)
    h[conifer] *= 1.12
    small = (r < 2.1) & (f < 0.6) & ~conifer
    kind[small] = 4
    shrub = (r < 1.45) & (forest < 0.3)
    kind[shrub] = 5
    h[shrub] = 0.9 + 1.0 * r[shrub] * (0.8 + 0.4 * u[shrub])
    # 滑走路の延長上は、離着陸のじゃまにならない高さまで
    lane = (np.abs(x - RUNWAY['x']) < 110) & (dz > 0)
    limit = np.where(lane, 2 + dz / 28, 99)
    h = np.minimum(h, limit)
    kind[(limit < 5) & (h < 5)] = 5
    h = np.clip(h, 1, 24)
    r = np.minimum(r, np.maximum(h * 0.75, 1.0))
    h, r = vary_small(x, z, h, r, kind)
    h = np.minimum(h, np.maximum(limit, 0.8))

    q = lambda v, m, s: np.clip(np.round((v - m) / s * 4 + 8), 0, 15).astype(np.uint8)
    yellow = cg * 0.4 - cb
    tint = (q(cl, cl[ok].mean(), cl[ok].std() * 1.6) << 4) | q(yellow, yellow[ok].mean(), yellow[ok].std() * 1.6)
    enc = lambda v, a, b: np.clip(np.round((v - a) / (b - a) * 65535), 0, 65535).astype('<u2')
    # 近い物どうしをまとめて読めるよう、64 m の升目の順に並べる
    idx = np.flatnonzero(ok)
    idx = idx[np.lexsort((x[idx], (x[idx] // 64), (z[idx] // 64)))]
    with open(os.path.join(DATA, 'trees.bin'), 'wb') as fp:
        fp.write(np.uint32(len(idx)).astype('<u4').tobytes())
        fp.write(enc(x[idx], near['minX'], near['maxX']).tobytes() + enc(z[idx], near['minZ'], near['maxZ']).tobytes())
        fp.write(np.round(h[idx] * 10).astype(np.uint8).tobytes() + np.round(r[idx] / 0.05).astype(np.uint8).tobytes())
        fp.write(kind[idx].astype(np.uint8).tobytes() + tint[idx].tobytes())
    print(f'{len(idx)} 本', np.bincount(kind[idx], minlength=6), f'高さ {np.percentile(h[idx], [5, 50, 95]).round(1)} 半径 {np.percentile(r[idx], [5, 50, 95]).round(2)}', file=sys.stderr)

    if len(sys.argv) > 1:
        out = sys.argv[1]
        color = [(80, 255, 80), (255, 230, 60), (255, 90, 60), (80, 160, 255), (255, 120, 255), (255, 255, 255)]
        for name, (cx, cz) in dict(library=(-100, -400), hospital=(-60, 1420), field=(50, -1300), houses=(800, -700), center=(850, 2350), west=(-1500, 1000)).items():
            a = int((cx - near['minX']) / mx)
            b = int((cz - near['minZ']) / mz)
            x0, y0 = max(0, a - 450), max(0, b - 450)
            c = rgb[y0:y0 + 900, x0:x0 + 900].copy()
            o = c.copy()
            for i in idx[(np.abs(xs[idx] - x0 - 450) < 450) & (np.abs(ys[idx] - y0 - 450) < 450)]:
                cv2.circle(o, (int(xs[i] - x0), int(ys[i] - y0)), int(r[i] / mx), color[kind[i]], 1)
            Image.fromarray(np.concatenate([c, o], 1)).save(f'{out}/pos-{name}.png')


if __name__ == '__main__':
    main()
