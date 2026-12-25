"""建物ごとの屋根の情報と、屋根の形まである建物の三角形をまとめる。

出力（public/data/buildings/）
  roofs.bin   world.json の buildings と同じ順に 6 バイトずつ。
              写真の中の屋根のずれ dx, dz（int8、0.2 m 単位）、屋根の色 r, g, b（sRGB）、印（1 = 写真の屋根が使える）
              続けて 4 バイトずつ。地面の写真（build-ground.py が直した色）での屋根の平均の色 r, g, b（sRGB）と、
              合い具合（0 = 撮影の後に建った・木に隠れている、1〜255 = 写真の濃淡をどれだけ屋根の模様に使えるか）
  shapes.bin  uint32 棟数 n・三角形の数 t、uint32 番号[n]、float32 中心 x[n]・z[n]、uint32 三角形の数[n]、
              uint8 種類[t]（0 = 壁、1 = 陸屋根、2 = 斜めの屋根。+128 = 新しい壁の始まり。4 の倍数まで埋める）、
              int16 座標[t × 9]（2 cm 単位、中心と地面からの差）

航空写真は真上からの写真に直してあるが、高い所ほど撮影点から外へずれて写る。
建物の輪郭と写真の輪郭が一番よく重なるずれを探し、近所どうしで「ずれ = c + k × 高さ」にそろえる。

使い方: python scripts/data/facade/roofs.py   # numpy, scipy, opencv, pillow, numba。.cache/tiles と .cache/plateau を使う
"""
import importlib.util
import json
import math
import os
import struct

import cv2
import numpy as np
from numba import njit, prange

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
CACHE = os.path.join(ROOT, ".cache")
OUT = os.path.join(ROOT, "public", "data", "buildings")
LAYER, Z = "nendophoto2008", 18
LAT, LON = 36.106, 140.102
M_LAT, M_LON = 110950.0, 111320 * math.cos(math.radians(LAT))


def tile_xy(lat, lon):
    n = 2**Z
    return (lon + 180) / 360 * n, (1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * n


def mosaic(near):
    x0, y0 = tile_xy(near["north"], near["west"])
    x1, y1 = tile_xy(near["south"], near["east"])
    X0, Y0, X1, Y1 = int(x0), int(y0), int(x1), int(y1)
    m = np.zeros(((Y1 - Y0 + 1) * 256, (X1 - X0 + 1) * 256, 3), np.uint8)
    for ty in range(Y0, Y1 + 1):
        for tx in range(X0, X1 + 1):
            im = cv2.imread(os.path.join(CACHE, "tiles", LAYER, str(Z), str(tx), f"{ty}.png"))
            if im is not None:
                m[(ty - Y0) * 256:(ty - Y0 + 1) * 256, (tx - X0) * 256:(tx - X0 + 1) * 256] = im
    return m, X0, Y0


@njit(parallel=True, cache=True)
def search(gx, gy, start, count, px, py, nx, ny, cx, cy, rad, step, out):
    """輪郭を少しずつずらし、写真の明るさの境目と一番よく重なるずれを探す"""
    H, W = gx.shape
    for b in prange(len(start)):
        best, mean, m = -1.0, 0.0, 0
        k = int(rad[b] / step)
        for iy in range(-k, k + 1):
            for ix in range(-k, k + 1):
                if ix * ix + iy * iy > k * k:
                    continue
                sx, sy = cx[b] + ix * step, cy[b] + iy * step
                s = 0.0
                for i in range(start[b], start[b] + count[b]):
                    u, v = int(px[i] + sx), int(py[i] + sy)
                    if 0 <= u < W and 0 <= v < H:
                        s += abs(gx[v, u] * nx[i] + gy[v, u] * ny[i])
                s = s / count[b] * (1 - 0.15 * (ix * ix + iy * iy) / (k * k + 1e-9))
                mean += s
                m += 1
                if s > best:
                    best = s
                    out[b, 0], out[b, 1] = sx, sy
        out[b, 2] = best
        out[b, 3] = mean / max(1, m)


def main():
    with open(os.path.join(ROOT, "public", "data", "world.json")) as f:
        world = json.load(f)
    near, blds = world["near"], world["buildings"]
    photo, X0, Y0 = mosaic(near)
    mpp = 1 / ((tile_xy(LAT, LON + 1 / M_LON)[0] - tile_xy(LAT, LON)[0]) * 256)

    def to_px(p):
        p = np.asarray(p, float)
        lat, lon = LAT - p[:, 1] / M_LAT, LON + p[:, 0] / M_LON
        n = 2**Z
        x = (lon + 180) / 360 * n
        y = (1 - np.arcsinh(np.tan(np.radians(lat))) / math.pi) / 2 * n
        return np.stack([(x - X0) * 256, (y - Y0) * 256], 1)

    lum = cv2.GaussianBlur(cv2.cvtColor(photo, cv2.COLOR_BGR2GRAY).astype(np.float32), (0, 0), 1.0)
    gx, gy = cv2.Sobel(lum, cv2.CV_32F, 1, 0, scale=0.125), cv2.Sobel(lum, cv2.CV_32F, 0, 1, scale=0.125)
    lim = 25.0
    gx, gy = lim * np.tanh(gx / lim), lim * np.tanh(gy / lim)

    polys = [to_px(b["p"]) for b in blds]
    h = np.array([b["h"] for b in blds])
    area = np.array([abs(cv2.contourArea(p.astype(np.float32))) * mpp**2 for p in polys])
    centre = np.array([(np.min(b["p"], 0) + np.max(b["p"], 0)) / 2 for b in blds])
    start, count, P, Nn, total = [], [], [], [], 0
    for p in polys:
        q = np.roll(p, -1, 0)
        start.append(total)
        for a, b in zip(p, q):
            L = np.hypot(*(b - a))
            if L < 1.5:
                continue
            k = max(2, int(L))
            t = (np.arange(k) + 0.5)[:, None] / k
            P.append(a + (b - a) * t)
            Nn.append(np.tile([(b - a)[1] / L, -(b - a)[0] / L], (k, 1)))
            total += k
        count.append(total - start[-1])
    P, Nn = np.concatenate(P), np.concatenate(Nn)
    start, count = np.array(start), np.maximum(np.array(count), 1)

    def run(cx, cy, rad, step):
        out = np.zeros((len(blds), 4), np.float32)
        search(gx, gy, start, count, P[:, 0], P[:, 1], Nn[:, 0], Nn[:, 1], cx, cy, rad, step, out)
        return out

    zero = np.zeros(len(blds))
    first = run(zero, zero, (np.minimum(0.4 * h, 16) + 2.0) / mpp, 1.0)
    shift = first[:, :2] * mpp
    ratio = first[:, 2] / (first[:, 3] + 1e-6)
    good = (area > 90) & (ratio > 1.5)
    # 近所の建物で ずれ = c + k × 高さ を合わせる（外れ値は外しながら 4 回）
    pred = np.zeros((len(blds), 2))
    gi = np.nonzero(good)[0]
    for i in range(len(blds)):
        d = np.hypot(centre[gi, 0] - centre[i, 0], centre[gi, 1] - centre[i, 1])
        w = np.exp(-((d / 260) ** 2)) * (ratio[gi] - 1.4) * np.sqrt(np.minimum(area[gi], 1500))
        A = np.stack([np.ones(len(gi)), h[gi]], 1)
        ww = w.copy()
        c = np.zeros((2, 2))
        for _ in range(4):
            M = (A * ww[:, None]).T @ A + np.diag([2.0, 200.0])
            c = np.linalg.solve(M, (A * ww[:, None]).T @ shift[gi])
            e = np.hypot(*(shift[gi] - A @ c).T)
            ww = w / (1 + (e / 1.0) ** 2)
        pred[i] = c[0] + c[1] * h[i]
    fine = run(pred[:, 0] / mpp, pred[:, 1] / mpp, (0.05 * h + 1.0) / mpp, 0.5)
    use = (fine[:, 2] / (fine[:, 3] + 1e-6) > 1.12) & (area > 25)
    final = np.where(use[:, None], fine[:, :2] * mpp, pred)
    print("ずれ [m] 中央値", np.median(np.hypot(*final.T)), "高さ 20 m 以上", np.median(np.hypot(*final[h > 20].T)), "最大", np.hypot(*final.T).max())

    # 屋根の色。輪郭を少し縮めた中の、明るさが真ん中へんの画素の平均
    photo_lin = ((photo[..., ::-1].astype(np.float32) / 255 + 0.055) / 1.055) ** 2.4
    recs = bytearray()
    green = 0
    for i, p in enumerate(polys):
        q = p + final[i] / mpp
        c = q.mean(0)
        q = c + (q - c) * 0.86
        x0, y0 = np.floor(q.min(0)).astype(int)
        x1, y1 = np.ceil(q.max(0)).astype(int) + 1
        x0, y0, x1, y1 = max(x0, 0), max(y0, 0), min(x1, photo.shape[1]), min(y1, photo.shape[0])
        ok = 0
        col = np.array([0.3, 0.3, 0.3])
        if x1 - x0 > 1 and y1 - y0 > 1:
            mask = np.zeros((y1 - y0, x1 - x0), np.uint8)
            cv2.fillPoly(mask, [np.round((q - [x0, y0]) * 16).astype(np.int32)], 1, shift=4)
            v = photo_lin[y0:y1, x0:x1][mask > 0]
            if len(v) >= 3:
                s = v.sum(1)
                a, b = np.quantile(s, [0.25, 0.8])
                col = v[(s >= a) & (s <= b)].mean(0)
                # 撮影（2008 年）の後に建った所は、草か土が写っていて、輪郭もはっきりしない
                veg = ((v[:, 1] > v[:, 0] * 1.10) & (v[:, 1] > v[:, 2] * 1.16)).mean()
                edge = fine[i, 2]
                grass = col[1] > col[2] * 1.22 and col[1] > col[0] * 0.94
                soil = col[0] > col[2] * 1.45
                ok = int(veg < 0.4 and edge > 3.2 and not (grass and edge < 9.5) and not (soil and edge < 7.5))
                green += 1 - ok
        # 日なたの写真の明るさを反射率に直す（アスファルトが 0.12、白い屋根が 0.65 になる）
        alb = np.clip(0.025 + col * 0.62, 0.03, 0.66)
        rgb = np.round(np.clip(1.055 * alb ** (1 / 2.4) - 0.055, 0, 1) * 255).astype(int)
        dx, dz = np.clip(np.round(final[i] / 0.2), -127, 127).astype(int)
        recs += struct.pack("<bbBBBB", dx, dz, *rgb, ok)
    os.makedirs(OUT, exist_ok=True)
    recs += fits(blds, near, np.frombuffer(bytes(recs), np.uint8).reshape(-1, 6))
    with open(os.path.join(OUT, "roofs.bin"), "wb") as f:
        f.write(recs)
    print("屋根", len(blds), "写真に建物が無い", green)
    shapes({b["m"] for b in blds if "m" in b})


def fits(blds, near, recs):
    """ゲームで貼る写真の色で、屋根ごとの平均の色と、写真の濃淡を屋根の模様に使ってよいかを調べる"""
    spec = importlib.util.spec_from_file_location("build_ground", os.path.join(ROOT, "scripts", "data", "build-ground.py"))
    ground = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(ground)
    img, _, box = ground.mosaic(LAYER, "png", Z, ground.NEAR)
    scale = np.array([(box[2] - box[0]) / (near["maxX"] - near["minX"]), (box[3] - box[1]) / (near["maxZ"] - near["minZ"])])
    x0, z0, step = near["minX"] - box[0] / scale[0], near["minZ"] - box[1] / scale[1], 1 / scale[0]
    outlines, pitches = ground.load_outlines()
    roof = ground.draw(outlines, img.shape[:2], x0, z0, step)
    a = ground.albedo(ground.lift_shadows(ground.LINEAR[img], step, 1 - 0.55 * roof))
    a = ground.september(a, step, x0, z0, np.maximum(roof, ground.draw(pitches, roof.shape, x0, z0, step)))
    lum = ground.luma(a)
    soft = cv2.GaussianBlur(np.log(lum + 0.01), (0, 0), 2.2)
    out, sure = bytearray(), 0
    for b, r in zip(blds, recs):
        q = (np.array(b["p"], float) + r[:2].astype(np.int8) * 0.2 - [near["minX"], near["minZ"]]) * scale + box[:2]
        x0, y0 = np.maximum(np.floor(q.min(0)).astype(int), 0)
        x1, y1 = np.minimum(np.ceil(q.max(0)).astype(int) + 1, [a.shape[1], a.shape[0]])
        fit, col = 0, np.array([0.3, 0.3, 0.28])
        if x1 - x0 > 1 and y1 - y0 > 1:
            mask = np.zeros((y1 - y0, x1 - x0), np.uint8)
            cv2.fillPoly(mask, [np.round((q - [x0, y0]) * 16).astype(np.int32)], 1, shift=4)
            inner = cv2.erode(mask, np.ones((3, 3), np.uint8), iterations=2)
            mask = (inner if inner.sum() > 12 else mask) > 0
            v, light = a[y0:y1, x0:x1][mask], lum[y0:y1, x0:x1][mask]
            if len(v) > 3:
                lo, hi = np.quantile(light, [0.3, 0.85])
                col = v[(light >= lo) & (light <= hi)].mean(0)
                veg = ((v[:, 1] > v[:, 0] * 1.12) & (v[:, 1] > v[:, 2] * 1.25)).mean()
                dark = (light < np.median(light) * 0.5).mean()
                patch = soft[y0:y1, x0:x1][mask].std()
                # 草や木が見える所と、木の影のように暗い所は、屋根でなく地面が写っている
                if r[5] and veg < 0.1 and np.median(light) > 0.06:
                    fit = max(1, round(255 * np.clip(1 - (patch - 0.12) / 0.25, 0, 1) * np.clip(1 - (dark - 0.02) / 0.12, 0, 1)))
                    sure += fit > 127
        out += bytes([*ground.to_srgb8(col).tolist(), fit])
    print("写真の濃淡をそのまま使える屋根", sure, "色だけ使える屋根", sum(out[i] > 0 for i in range(3, len(out), 4)) - sure)
    return bytes(out)


def shapes(ids):
    with open(os.path.join(CACHE, "plateau", "bldg.json")) as f:
        meta = [b for b in json.load(f)["buildings"] if b["tri"] in ids]
    tris = np.fromfile(os.path.join(CACHE, "plateau", "bldg.bin"), np.float32).reshape(-1, 3, 5)
    head, kinds, pos = [], [], []
    for b in meta:
        t = tris[b["tri"]:b["tri"] + b["n"], :, :3].astype(np.float64)
        lo, hi = t.reshape(-1, 3).min(0), t.reshape(-1, 3).max(0)
        c = np.array([(lo[0] + hi[0]) / 2, lo[1], (lo[2] + hi[2]) / 2])
        t = np.round((t - c) / 0.02)
        n = np.cross(t[:, 1] - t[:, 0], t[:, 2] - t[:, 0])
        size = np.linalg.norm(n, axis=1)
        keep = size * 0.0002 > 0.02
        n = n / (size[:, None] + 1e-12)
        kind = np.where(np.abs(n[:, 1]) <= 0.15, 0, np.where(n[:, 1] > 0.97, 1, np.where(n[:, 1] > 0.15, 2, 9)))
        keep &= kind != 9
        ang = np.round(np.degrees(np.arctan2(n[:, 2], n[:, 0])) / 3)
        dist = np.round((t.mean(1) * n * [1, 0, 1]).sum(1) * 0.02 / 0.25)
        order = [i for i in np.lexsort((dist, ang, kind)) if keep[i]]
        prev = None
        for i in order:
            key = (int(kind[i]), ang[i], dist[i])
            kinds.append(int(kind[i]) + (128 if kind[i] == 0 and key != prev else 0))
            prev = key
            pos.append(t[i].reshape(-1))
        head.append((b["tri"], c[0], c[2], len(order)))
    n, m = len(head), len(kinds)
    ks = np.array(kinds, np.uint8)
    with open(os.path.join(OUT, "shapes.bin"), "wb") as f:
        f.write(struct.pack("<II", n, m))
        f.write(np.array([x[0] for x in head], np.uint32).tobytes())
        f.write(np.array([x[1] for x in head], np.float32).tobytes())
        f.write(np.array([x[2] for x in head], np.float32).tobytes())
        f.write(np.array([x[3] for x in head], np.uint32).tobytes())
        f.write(ks.tobytes() + b"\0" * (-m % 4))
        f.write(np.array(pos, np.int16).tobytes())
        print("屋根の形", n, "棟", m, "三角形", round(f.tell() / 1e6, 2), "MB")


main()
