#!/usr/bin/env python3
"""近景（建物と木が 1 つずつある範囲）の外側 約 3 km の、遠目に足りる軽い建物と木立を public/data/outskirts.bin にまとめる。

  - 建物: 3D都市モデル（Project PLATEAU、つくば市 2023 年度）。市の外は OpenStreetMap。1 棟を長方形 1〜6 個にし、屋根の色は航空写真から取る
  - 木立: 国土地理院の空中写真（年度別 2008、z16）から濃い緑を拾う。手本は近景の木（trees.bin）。幅 5〜26 m の丸い群れにまとめる

使い方:
  (cd scripts/data && npm i && node plateau-outer.mjs)
  python3 scripts/data/build-outskirts.py [確認用の画像を置くフォルダ]   # numpy, scipy, opencv, pillow, numba, shapely

形式（リトルエンディアン）: Uint32 建物の数 n、Uint32 木立の数 m、Uint16 x[n]、z[n]、屋根の色 RGB565[n]、
  Uint8 長さ[n]、奥行き[n]、向き[n]、高さ[n]、種類[n]、続けて（2 の倍数に詰めて）Uint16 x[m]、z[m]、Uint8 半径[m]、高さ[m]、種類[m]、色むら[m]
  x, z: 0..65535 が ±5300 / ±6000 m。長さと奥行きと高さ: 2 × 80^(値 / 255) m。向き: 0..255 が 0..180 度（長い辺が東から南へ回る角度）
  建物の種類: 下 2 bit = 屋根（0 平ら 1 切妻 2 寄棟 3 ゆるい切妻）、次の 3 bit = 壁（0 家 1 集合住宅 2 事務所・学校 3 金属の壁 4 塔）、上 3 bit = 色の番号
  木立の半径と高さ: 0.1 m。種類: 0 広葉樹の群れ 1 針葉樹の混じる群れ 2 1〜3 本。色むら: 上 4 bit = 明るさ、下 4 bit = 黄み（8 が平均）
  どちらも、間引くときに残したい物（大きい物）から順に並べる
"""
import importlib.util
import json
import math
import os
import sys
import time
import urllib.parse
import urllib.request

import cv2
import numpy as np
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
CACHE = os.path.join(ROOT, ".cache")
OUT = os.path.join(ROOT, "public", "data", "outskirts.bin")
HALF_X, HALF_Z = 5300, 6000
STEP = 2.0
LAT, LON = 36.106, 140.102
M_LAT, M_LON = 110950.0, 111320 * math.cos(math.radians(LAT))
HEADERS = {"User-Agent": "tile-fetch/1.0"}
cv2.setNumThreads(4)


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, os.path.join(HERE, path))
    module = sys.modules[name] = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


ground = load("build_ground", "build-ground.py")
trees = load("build_trees", "build-trees.py")
W, H = round(2 * HALF_X / STEP), round(2 * HALF_Z / STEP)
to_px = lambda x, z: ((np.asarray(x) + HALF_X) / STEP - 0.5, (np.asarray(z) + HALF_Z) / STEP - 0.5)


def fetch(url, path, data=None):
    if not os.path.exists(path):
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with urllib.request.urlopen(urllib.request.Request(url, data=data, headers=HEADERS), timeout=150) as r:
            body = r.read()
        with open(path, "wb") as f:
            f.write(body)
        time.sleep(0.05)
    with open(path, "rb") as f:
        return f.read()


def load_photo():
    """範囲の写真を、東西・南北にそろった STEP m の升目に取り直す"""
    def tile(lat, lon, z=16):
        n = 2**z
        return (lon + 180) / 360 * n * 256, (1 - np.arcsinh(np.tan(np.radians(lat))) / math.pi) / 2 * n * 256
    lon = LON + (np.arange(W) + 0.5 - W / 2) * STEP / M_LON
    lat = LAT - (np.arange(H) + 0.5 - H / 2) * STEP / M_LAT
    u, v = tile(lat[0], lon)[0], tile(lat, lon[0])[1]
    x0, x1, y0, y1 = int(u[0]) // 256, int(u[-1]) // 256, int(v[0]) // 256, int(v[-1]) // 256
    img = np.zeros(((y1 - y0 + 1) * 256, (x1 - x0 + 1) * 256, 3), np.uint8)
    for tx in range(x0, x1 + 1):
        for ty in range(y0, y1 + 1):
            path = os.path.join(CACHE, "tiles-outer", "nendophoto2008", "16", str(tx), f"{ty}.png")
            fetch(f"https://cyberjapandata.gsi.go.jp/xyz/nendophoto2008/16/{tx}/{ty}.png", path)
            if os.path.getsize(path):
                img[(ty - y0) * 256:(ty - y0 + 1) * 256, (tx - x0) * 256:(tx - x0 + 1) * 256] = np.asarray(Image.open(path).convert("RGB"))
    mx, my = np.meshgrid((u - x0 * 256 - 0.5).astype(np.float32), (v - y0 * 256 - 0.5).astype(np.float32))
    return cv2.remap(img, mx, my, cv2.INTER_LINEAR)


def features(photo):
    """場所ごとの色と、細かさの違う 2 つの凹凸"""
    f = photo.astype(np.float32) / 255
    lum = f @ np.array([0.3, 0.59, 0.11], np.float32)
    total = f.sum(-1) + 0.05
    green, blue = (2 * f[..., 1] - f[..., 0] - f[..., 2]) / total, (f[..., 2] - f[..., 0]) / total
    blur = trees.blur
    fine, wide = lum - blur(lum, 1.6), blur(lum, 1.6) - blur(lum, 5)
    F = np.stack([blur(green, 0.8), blur(green, 3), blur(blue, 0.8), blur(blue, 3), blur(lum, 0.8), blur(lum, 3), np.log(blur(fine**2, 3) + 1e-5), np.log(blur(wide**2, 5) + 1e-5)], -1)
    flat = F[::7, ::5].reshape(-1, F.shape[-1])
    # 森は細かくざらつき、作物の茂った畑はなめらか
    rough = np.sqrt(blur(fine**2, 1.5)) / np.maximum(blur(lum, 2), 0.05)
    return np.clip((F - flat.mean(0)) / flat.std(0), -4, 4), lum, green, blue, rough


def learn(F, pos, neg):
    """手本（あり・なしの升目）から、升目ごとの確からしさを求める。手本の間違いは、いちど学んだ結果で除いて学び直す"""
    rand = np.random.default_rng(3)
    pos, neg = rand.choice(np.flatnonzero(pos.ravel()), 80000), rand.choice(np.flatnonzero(neg.ravel()), 160000)
    X = trees.quad(F.reshape(-1, F.shape[-1])[np.concatenate([pos, neg])])
    y = np.concatenate([np.ones(len(pos)), np.zeros(len(neg))])
    keep = np.ones(len(y), bool)
    for _ in range(3):
        beta = trees.fit(X[keep], y[keep], np.where(y[keep] > 0, 1.6, 1.0))
        p = 1 / (1 + np.exp(-np.clip(X @ beta, -30, 30)))
        keep = np.where(y > 0, p > 0.25, p < 0.75)
    rows = [1 / (1 + np.exp(-np.clip(trees.quad(F[i:i + 500]) @ beta, -30, 30))) for i in range(0, H, 500)]
    return trees.blur(np.concatenate(rows).astype(np.float32), 0.7)


def paint(rects):
    """長方形を升目に塗る"""
    m = np.zeros((H, W), np.uint8)
    for x, z, w, d, ang in rects:
        cv2.fillPoly(m, [np.round(np.stack(to_px(*cv2.boxPoints(((x, z), (w, d), ang)).T), -1) * 16).astype(np.int32)], 1, shift=4)
    return m


# --- 建物 ---

def largest_box(m):
    """升目 m の中の、一番大きい長方形（上, 左, 下, 右）"""
    best, run = (0, 0, 0, 0, 0), np.zeros(m.shape[1] + 1, int)
    for i, row in enumerate(m):
        run[:-1] = (run[:-1] + 1) * row
        stack = []
        for j, h in enumerate(run):
            at = j
            while stack and stack[-1][1] >= h:
                at, top = stack.pop()
                if top * (j - at) > best[0]:
                    best = (top * (j - at), i - top + 1, at, i + 1, j)
            stack.append((at, h))
    return best[1:]


def boxes(points, tri):
    """上から見た形を長方形に分ける。[(中心 x, 中心 z, 長さ, 奥行き, 角度)]"""
    (cx, cz), (a, b), ang = cv2.minAreaRect(points)
    if a < b:
        a, b, ang = b, a, ang + 90
    if tri is None:
        area = cv2.contourArea(points)
    else:
        p, q = tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0]
        area = np.abs(p[:, 0] * q[:, 1] - p[:, 1] * q[:, 0]).sum() / 2
    if a * b < 260 or area > 0.8 * a * b:
        k = math.sqrt(min(1, max(0.5, area / max(a * b, 1))))
        return [(cx, cz, a * k, b * k, ang)]
    # 凹んだ大きな建物は、向きをそろえた升目に塗って、大きい長方形から順に取り出す
    t = math.radians(ang)
    c, s = math.cos(t), math.sin(t)
    turn = lambda p: np.stack([(p[..., 0] - cx) * c + (p[..., 1] - cz) * s, -(p[..., 0] - cx) * s + (p[..., 1] - cz) * c], -1)
    cell = max(1.0, a / 90)
    m = np.zeros((int(b / cell) + 1, int(a / cell) + 1), np.uint8)
    for q in (turn(tri) if tri is not None else [turn(points)]):
        cv2.fillPoly(m, [np.round((q + [a / 2, b / 2]) / cell * 16 - 8).astype(np.int32)], 1, shift=4)
    total, out = m.sum(), []
    while len(out) < 6 and m.sum() > 0.12 * total:
        y0, x0, y1, x1 = largest_box(m)
        w, d = (x1 - x0) * cell, (y1 - y0) * cell
        if min(w, d) < 3 or w * d < 30:
            break
        m[y0:y1, x0:x1] = 0
        u, v = (x0 + x1) / 2 * cell - a / 2, (y0 + y1) / 2 * cell - b / 2
        out.append((cx + u * c - v * s, cz + u * s + v * c, w, d, ang) if w >= d else (cx + u * c - v * s, cz + u * s + v * c, d, w, ang + 90))
    return out


def plateau_buildings(near, taken):
    """[(長方形, 高さ, 用途, 堅ろうか, 面積)] と、PLATEAU の建物のある所の升目"""
    with open(os.path.join(CACHE, "plateau-outer", "bldg.json")) as f:
        meta = json.load(f)
    tri = np.fromfile(os.path.join(CACHE, "plateau-outer", "bldg.bin"), np.float32).reshape(-1, 3, 3)
    n = np.array([m["n"] for m in meta])
    owner = np.repeat(np.arange(len(meta)), n)
    up = np.cross((tri[:, 1] - tri[:, 0]).astype(np.float64), (tri[:, 2] - tri[:, 0]).astype(np.float64))
    top = up[:, 1] > 0.15 * np.linalg.norm(up, axis=1)
    area = np.bincount(owner, np.where(top, up[:, 1] / 2, 0), len(meta))
    out, seen = [], np.zeros((H // 25 + 1, W // 25 + 1), np.uint8)
    for m, size in zip(meta, area):
        t = tri[m["tri"]:m["tri"] + m["n"]]
        x, z = (t[..., 0].min() + t[..., 0].max()) / 2, (t[..., 2].min() + t[..., 2].max()) / 2
        if abs(x) >= HALF_X or abs(z) >= HALF_Z:
            continue
        seen[int((z + HALF_Z) / 50), int((x + HALF_X) / 50)] = 1
        # 近景の建物（縁からはみ出す分も）は、近景の担当
        if near["minX"] < x < near["maxX"] and near["minZ"] < z < near["maxZ"] or taken[int((z + HALF_Z) / STEP), int((x + HALF_X) / STEP)]:
            continue
        # 物置や屋根だけの車庫など、遠目に見えない物は捨てる
        if size < (60 if "無壁舎" in m["cls"] else 24):
            continue
        flat = t[top[m["tri"]:m["tri"] + m["n"]]][..., [0, 2]]
        h = float(t[..., 1].max() - t[..., 1].min())
        for r in boxes(flat.reshape(-1, 2), flat):
            out.append((r, h, m["use"], "堅ろう" in m["cls"], size))
    return out, seen


def osm_buildings(near, seen):
    """PLATEAU の無い所（市の外）の建物"""
    s, n, w, e = LAT - HALF_Z / M_LAT, LAT + HALF_Z / M_LAT, LON + 2600 / M_LON, LON + HALF_X / M_LON
    query = f'[out:json][timeout:120];way["building"]({s:.5f},{w:.5f},{n:.5f},{e:.5f});out tags geom;'
    data = json.loads(fetch("https://overpass-api.de/api/interpreter", os.path.join(CACHE, "osm-outer.json"), urllib.parse.urlencode({"data": query}).encode()))
    covered = cv2.dilate(seen, np.ones((3, 3), np.uint8))
    use = {"house": "住宅", "detached": "住宅", "apartments": "共同住宅", "industrial": "工場", "warehouse": "工場", "school": "文教厚生施設", "retail": "商業施設", "commercial": "商業施設"}
    out = []
    for el in data["elements"]:
        p = np.array([((g["lon"] - LON) * M_LON, -(g["lat"] - LAT) * M_LAT) for g in el["geometry"]], np.float32)
        x, z = p.mean(0)
        if abs(x) >= HALF_X or abs(z) >= HALF_Z or (x < near["maxX"] and abs(z) < near["maxZ"]) or covered[int((z + HALF_Z) / 50), int((x + HALF_X) / 50)]:
            continue
        size = cv2.contourArea(p)
        if size < 24:
            continue
        tags = el.get("tags", {})
        levels = tags.get("building:levels", "")
        kind = use.get(tags.get("building"), "不明")
        h = float(levels) * 3.2 + 1 if levels.replace(".", "", 1).isdigit() else 7.2 if size < 260 else {"共同住宅": 11, "文教厚生施設": 12}.get(kind, 8)
        for r in boxes(p, None):
            out.append((r, h, kind, h > 12, size))
    return out


def guess_buildings(near, F, lum, items, seen):
    """どちらのデータにも無い集落（市の外）は、写真から屋根らしい所を拾って、家くらいの大きさの箱を置く"""
    known = paint([i[0] for i in items])
    away = cv2.resize(cv2.dilate(seen, np.ones((7, 7), np.uint8)), (W, H), interpolation=cv2.INTER_NEAREST) == 0
    away[:, :int(to_px(2000, 0)[0])] = False
    inside = cv2.resize(seen, (W, H), interpolation=cv2.INTER_NEAREST) > 0
    roof = learn(F, inside & (cv2.erode(known, np.ones((2, 2), np.uint8)) > 0), inside & (cv2.dilate(known, np.ones((4, 4), np.uint8)) == 0))
    score = -cv2.Laplacian(trees.blur(roof, 2.0), cv2.CV_32F, ksize=1) * 4
    ys, xs = np.nonzero((cv2.dilate(score, np.ones((3, 3), np.uint8)) == score) & (score > 0.2) & (trees.blur(roof, 1.0) > 0.6) & away)
    order = np.argsort(-score[ys, xs])
    xs, ys = xs[order].astype(np.float64), ys[order].astype(np.float64)
    ok = trees.pick(xs, ys, np.full(len(xs), 2.6), W, H, 1.0)
    # 向きは、まわりの明るさの境目がそろっている方向に合わせる
    gx, gy = cv2.Sobel(lum, cv2.CV_32F, 1, 0), cv2.Sobel(lum, cv2.CV_32F, 0, 1)
    c, s = (trees.blur(v, 6) for v in ((gx * gx + gy * gy) * np.cos(4 * np.arctan2(gy, gx)), (gx * gx + gy * gy) * np.sin(4 * np.arctan2(gy, gx))))
    rand = np.random.default_rng(5)
    out = []
    for x, y in zip(xs[ok].astype(int), ys[ok].astype(int)):
        w, d = rand.uniform(9.5, 15), rand.uniform(6.8, 9)
        ang = math.degrees(math.atan2(s[y, x], c[y, x]) / 4) + (90 if rand.random() < 0.3 else 0)
        out.append((((x + 0.5) * STEP - HALF_X, (y + 0.5) * STEP - HALF_Z, w, d, ang), rand.uniform(5.5, 8), "不明", False, w * d))
    return out


HOUSE_ROOF = [0x4B4D50, 0x404347, 0x5E5A55, 0x685A4F, 0x56605A, 0x505963, 0x70574C, 0x8A8C8C, 0x666A6C, 0x574E47]
FLAT_ROOF = [0x9A9890, 0x8D8B84, 0xA8A69E, 0x7F837F]
METAL_ROOF = [0xB4B8B9, 0x9DA4A6, 0x7F909A, 0x8C9288, 0x74847A, 0xC4C6C4]


def build_buildings(near, taken, F, lum, color, rand):
    items, seen = plateau_buildings(near, taken)
    own = len(items)
    items += osm_buildings(near, seen)
    osm = len(items) - own
    items += guess_buildings(near, F, lum, items, seen)
    print(f"建物の長方形 {len(items)} 個（うち OpenStreetMap {osm}、写真から {len(items) - own - osm}）")
    rows = []
    for (x, z, w, d, ang), h, use, strong, size in items:
        house = use in ("住宅", "店舗等併用住宅", "作業所併用住宅", "農林漁業用施設", "不明") and size < 260 and h < 10.5 and not strong
        flats = use in ("共同住宅", "店舗等併用共同住宅") or (use == "不明" and h > 10.5 and size < 1500)
        factory = use in ("工場", "運輸倉庫施設", "供給処理施設") or (not flats and (h < 9.5 and size > 420 or size > 5000) and use in ("不明", "商業施設"))
        slab = max(w, 1) / max(d, 1)
        # 1 棟を分けた長方形どうしで、壁と屋根をそろえるための番号
        same = int(size * 997 + h * 1009)
        if house or (flats and h < 7.8 and not strong):
            roof, wall = (1 if rand.random() < 0.55 else 2), 0
        elif factory:
            roof, wall = (3 if slab > 1.25 and same // 8 % 10 < 7 else 0), 3
        else:
            roof, wall = 0, 1 if flats else 2
        if h > 32 and size < 60:
            wall = 4
        # 屋根の色。土や草の色なら、写真のあとに建った物とみなして、よくある屋根の色にする
        px, pz = to_px(x, z)
        r = int(np.clip(min(w, d) / STEP * 0.3, 0, 12))
        c = color[max(0, int(pz) - r):int(pz) + r + 2, max(0, int(px) - r):int(px) + r + 2].reshape(-1, 3)
        c = np.median(c, 0) if len(c) else np.zeros(3)
        warm, green = c[0] / (c[2] + 1e-3), c[1] / (max(c[0], c[2]) + 1e-3)
        if warm > (1.75 if roof in (1, 2) else 1.4) or green > 1.12 or c.max() < 0.012:
            pick = HOUSE_ROOF if roof in (1, 2) else METAL_ROOF if wall == 3 else FLAT_ROOF
            v = pick[same // 80 % len(pick)]
            srgb = np.array([v >> 16, v >> 8 & 255, v & 255], float)
        else:
            srgb = ground.to_srgb8(np.clip(c, 0.02, 0.62)).astype(float)
        rows.append((x, z, w, d, ang % 180, max(2.6, h), roof | wall << 2 | same % 8 << 5, *srgb))
        # 屋上の階段室。長い団地には 2 つ
        if wall in (1, 2) and h > 11 and w > 14 and d > 7:
            c, s = math.cos(math.radians(ang)), math.sin(math.radians(ang))
            for at in ((-0.3, 0.3) if w > 45 else (rand.uniform(-0.3, 0.3),)):
                rows.append((x + c * w * at, z + s * w * at, rand.uniform(4.5, 7), min(5.5, d * 0.5), ang % 180, h + rand.uniform(2.6, 3.6), 4 << 2 | 6 << 5, *srgb))
    a = np.array(rows)
    return a[np.argsort(-(a[:, 2] * a[:, 3]) ** 0.5 * (a[:, 5] + 3) * rand.uniform(0.7, 1.3, len(a)))]


# --- 木立 ---

def tree_mask(near, F, rough, built):
    """近景の木を手本に、外側の木の範囲を求める"""
    with open(os.path.join(ROOT, "public", "data", "trees.bin"), "rb") as fp:
        buf = fp.read()
    n = int(np.frombuffer(buf, "<u4", 1)[0])
    xs, zs = np.frombuffer(buf, "<u2", n, 4) / 65535, np.frombuffer(buf, "<u2", n, 4 + 2 * n) / 65535
    radius = np.frombuffer(buf, np.uint8, n, 4 + 5 * n) * 0.05
    crown = np.zeros((H, W), np.uint8)
    px, pz = to_px(near["minX"] + xs * (near["maxX"] - near["minX"]), near["minZ"] + zs * (near["maxZ"] - near["minZ"]))
    for x, z, r in zip(px, pz, radius / STEP):
        cv2.circle(crown, (round(x * 16), round(z * 16)), max(4, round(r * 16)), 1, -1, shift=4)
    inner = np.zeros((H, W), bool)
    (x0, x1), (z0, z1) = to_px([near["minX"], near["maxX"]], [near["minZ"], near["maxZ"]])
    inner[int(z0) + 4:int(z1) - 4, int(x0) + 4:int(x1) - 4] = True
    (a0, a1), (b0, b1) = to_px([-120, 260], [-2100, -600])
    inner[int(b0):int(b1), int(a0):int(a1)] = False  # 滑走路のまわりは、木を切り開いてある
    wood = trees.blur(crown.astype(np.float32), 1.0)
    prob = learn(F, inner & (wood > 0.8), inner & (wood < 0.15))
    leafy = cv2.blur((rough > 0.05).astype(np.float32), (5, 5)) > 0.5
    mask = (prob > 0.52) & leafy & (built == 0)
    mask = cv2.morphologyEx(mask.astype(np.uint8), cv2.MORPH_OPEN, np.ones((2, 2), np.uint8)) > 0
    print(f"木の範囲: 近景 {mask[inner].mean() * 100:.1f} %（手本 {(crown[inner] > 0).mean() * 100:.1f} %）、外側 {mask[~inner].mean() * 100:.1f} %")
    return mask


def build_groves(near, F, lum, green, blue, rough, built, rand):
    mask = tree_mask(near, F, rough, built)
    (x0, x1), (z0, z1) = to_px([near["minX"], near["maxX"]], [near["minZ"], near["maxZ"]])
    left = mask.astype(np.uint8)
    # 広い森は大きな群れで、細い並木や屋敷林は小さな群れで埋める
    found = []
    for r, need, gap in ((13.0, 0.6, 0.6), (9.0, 0.55, 0.62), (6.4, 0.5, 0.7), (4.6, 0.45, 0.85)):
        dist = cv2.distanceTransform(left, cv2.DIST_L2, 5)
        score = np.minimum(trees.blur(dist, 0.8), r * 0.8 / STEP) + trees.blur(rand.standard_normal(dist.shape).astype(np.float32), 1.2) * 1.5
        k = np.ones((3, 3), np.uint8)
        ys, xs = np.nonzero((cv2.dilate(score, k) == score) & (dist * STEP > r * need))
        order = np.argsort(-np.minimum(dist[ys, xs] * STEP, r) - rand.random(len(xs)) * 2)
        xs, ys = xs[order].astype(np.float64), ys[order].astype(np.float64)
        ok = trees.pick(xs, ys, np.full(len(xs), r / STEP), W, H, gap)
        size = np.minimum(r * rand.uniform(0.85, 1.12, ok.sum()), dist[ys[ok].astype(int), xs[ok].astype(int)] * STEP * 1.35 + 1.5)
        found.append(np.stack([xs[ok], ys[ok], size], 1))
        for x, y, s in found[-1]:
            cv2.circle(left, (int(x), int(y)), max(1, round(s * 0.95 / STEP)), 0, -1)
    g = np.concatenate(found)
    xs, ys, r = g.T
    out = ((xs < x0) | (xs > x1) | (ys < z0) | (ys > z1))
    xs, ys, r = xs[out], ys[out], r[out]
    ix, iy = xs.astype(int), ys.astype(int)
    forest = trees.blur(mask.astype(np.float32), 9)[iy, ix]
    cl, cw = trees.blur(lum, 2.5)[iy, ix], (trees.blur(green, 2.5) * 0.4 - trees.blur(blue, 2.5))[iy, ix]
    slow = lambda s: cv2.resize(trees.blur(rand.standard_normal((H // 16 + 1, W // 16 + 1)).astype(np.float32), s), (W, H), interpolation=cv2.INTER_LINEAR)[iy, ix] * s * 3.5
    noise = slow(3.0)
    h = (5.5 + 0.55 * r) * (1 - forest) + (12.5 + 1.6 * noise + 0.12 * r) * forest
    h = np.clip(h * rand.uniform(0.88, 1.12, len(h)), 4, 21)
    zl = (cl - cl.mean()) / cl.std()
    conifer = (-zl + 0.5 * noise + 0.4 * rand.standard_normal(len(r)) > 0.95) & (forest > 0.4)
    kind = np.where(r < 5.6, 2, np.where(conifer, 1, 0))
    h[conifer] *= 1.12
    q = lambda v: np.clip(np.round((v - v.mean()) / (v.std() * 1.6) * 4 + 8), 0, 15).astype(int)
    tint = q(cl) << 4 | q(cw)
    order = np.argsort(-r * rand.uniform(0.6, 1.4, len(r)))
    x, z = (xs + 0.5) * STEP - HALF_X, (ys + 0.5) * STEP - HALF_Z
    print(f"木立 {len(r)} 個", np.bincount(kind), "半径", np.percentile(r, [5, 50, 95]).round(1), "高さ", np.percentile(h, [5, 50, 95]).round(1))
    return np.stack([x, z, r, h, kind, tint], 1)[order], mask


def main():
    with open(os.path.join(ROOT, "public", "data", "world.json")) as f:
        world = json.load(f)
    near, taken = world["near"], np.zeros((H, W), np.uint8)
    for item in world["buildings"]:
        cv2.fillPoly(taken, [np.round(np.stack(to_px(*np.array(item["p"], float).T), -1) * 16).astype(np.int32)], 1, shift=4)
    rand = np.random.default_rng(11)
    photo = load_photo()
    linear = ground.LINEAR[photo]
    color = ground.albedo(ground.lift_shadows(linear, STEP))
    F, lum, green, blue, rough = features(photo)
    b = build_buildings(near, taken, F, lum, color, rand)
    t, mask = build_groves(near, F, lum, green, blue, rough, paint(b[:, :5]) | taken, rand)

    u16 = lambda v, half: np.clip(np.round((v / half * 0.5 + 0.5) * 65535), 0, 65535).astype("<u2").tobytes()
    size = lambda v: np.clip(np.round(np.log(v / 2) / math.log(80) * 255), 0, 255).astype(np.uint8).tobytes()
    u8 = lambda v: np.clip(np.round(v), 0, 255).astype(np.uint8).tobytes()
    rgb = b[:, 7:].astype(int)
    body = u16(b[:, 0], HALF_X) + u16(b[:, 1], HALF_Z) + (rgb[:, 0] >> 3 << 11 | rgb[:, 1] >> 2 << 5 | rgb[:, 2] >> 3).astype("<u2").tobytes()
    body += size(b[:, 2]) + size(b[:, 3]) + (np.round(b[:, 4] / 180 * 256).astype(int) % 256).astype(np.uint8).tobytes() + size(b[:, 5]) + u8(b[:, 6])
    body += b"\0" * (len(body) % 2)
    body += u16(t[:, 0], HALF_X) + u16(t[:, 1], HALF_Z) + u8(t[:, 2] * 10) + u8(t[:, 3] * 10) + u8(t[:, 4]) + u8(t[:, 5])
    with open(OUT, "wb") as f:
        f.write(np.array([len(b), len(t)], "<u4").tobytes() + body)
    print(f"建物 {len(b)}、木立 {len(t)}、{os.path.getsize(OUT) / 1e6:.2f} MB")

    if len(sys.argv) > 1:
        view = photo.copy()
        view[mask] = view[mask] * 0.5 + np.array([0, 120, 0])
        for x, z, r, *_ in t:
            px, pz = to_px(x, z)
            cv2.circle(view, (int(px), int(pz)), max(1, int(r / STEP)), (255, 230, 60), 1)
        for x, z, w, d, ang, h, *_ in b:
            cv2.polylines(view, [np.round(np.stack(to_px(*cv2.boxPoints(((x, z), (w, d), ang)).T), -1) * 16).astype(np.int32)], True, (255, 60, 60), 1, shift=4)
        Image.fromarray(view).save(f"{sys.argv[1]}/map.jpg", quality=88)


if __name__ == "__main__":
    main()
