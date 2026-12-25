#!/usr/bin/env python3
"""国土地理院の空中写真（年度別 2008）を、地面の材質の色に直してゲーム用の画像にする。

写真は「光が当たった後の色」なので、もやを引き、写り込んだ影を薄め、明るさを現実の反射率に合わせる。
5 月に撮られた写真なので、田畑・草地・林の色は 9 月下旬に直す。年度の違う写真の継ぎ目は、境目をまたぐ段差だけを消して組み直す。

出力（public/data/ground。low が使う public/data/near.jpg と far.jpg は作り直さない）:
  near-<col>-<row>.ktx2   近景を 4 × 5 に分けた細かい写真（1 画素 0.5 m。high・ultra）
  outer-<番号>.ktx2       近景のすぐ外の幅 1.3 km の帯を 18 枚に分けた写真（1 画素 0.65 m。high・ultra）
  near-half.ktx2          近景 1 枚の半分の細かさ（medium）
  outer-half.ktx2         外の帯の 18 枚を、半分の細かさで 6 × 3 に並べた 1 枚（medium）
  plain.ktx2              車・白線・屋根を除いてならした近景の地面の色と、舗装の割合（1 画素 4 m。medium 以上）
  near.jpg                細かい写真が届くまでの近景（medium 以上）
  far.jpg / far.ktx2      遠景 約 30 km 四方（medium / high・ultra）
  mid.ktx2                近景のまわり 13 × 15 km（1 画素 3.8 m。medium 以上）
  mountain.ktx2           筑波山のまわり 7 km 四方（1 画素 2 m。medium 以上）

使い方: python3 scripts/data/build-ground.py [--ktx ktx コマンドの場所] [--only near|far]
  写真のタイルが .cache/tiles に無ければ取りに行く。numpy・scipy・opencv・pillow と KTX-Software が要る
"""
import argparse
import importlib.util
import io
import json
import math
import os
import subprocess
import tempfile
from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor

import cv2
import numpy as np
from PIL import Image
from scipy import ndimage as ndi

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
OUT = os.path.join(ROOT, "public", "data", "ground")

spec = importlib.util.spec_from_file_location("fetch_data", os.path.join(ROOT, "scripts", "fetch-data.py"))
fetch_data = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fetch_data)
fetch_data.UA = "tile-fetch/1.0"
NEAR, FAR = fetch_data.NEAR, fetch_data.FAR

COLS, ROWS, TILE = 4, 5, 2048
# 近景のすぐ外に、細かい写真を足す帯の幅 [m]（photoTiles.ts と同じ値）
OUTER = 1300
# 遠景の中で細かい写真を使う所。(名前, 写真のズーム, ワールド座標の範囲 minX, maxX, minZ, maxZ, 画像の大きさ)。ground.ts と同じ値
PATCHES = [
    ("mid", 15, (-6500, 6500, -9000, 6000), (3392, 3904)),
    ("mountain", 16, (-2600, 4600, -16600, -9400), (3584, 3584)),
]
# タイルの外側に重ねて入れる画素。縮小表示や斜めの見え方で、隣のタイルとの境目に線が出ないようにする（photoTiles.ts と同じ値）
GUTTER = 8


def bounds(minX, maxX, minZ, maxZ):
    """ワールド座標の範囲を緯度と経度にする"""
    lat, lon = lambda v: fetch_data.ORIGIN_LAT - v / fetch_data.M_PER_DEG_LAT, lambda v: fetch_data.ORIGIN_LON + v / fetch_data.M_PER_DEG_LON
    return dict(south=lat(maxZ), north=lat(minZ), west=lon(minX), east=lon(maxX))


def mosaic(layer, ext, z, bbox):
    """bbox を覆うタイルを並べた (H, W, 3) と、写真のある所、bbox の左上・右下の画素の位置"""
    x0, y0 = fetch_data.tile_xy(bbox["north"], bbox["west"], z)
    x1, y1 = fetch_data.tile_xy(bbox["south"], bbox["east"], z)
    tx0, ty0, tx1, ty1 = int(x0), int(y0), int(x1), int(y1)
    img = np.zeros(((ty1 - ty0 + 1) * 256, (tx1 - tx0 + 1) * 256, 3), np.uint8)
    has = np.zeros(img.shape[:2], bool)

    def put(t):
        tx, ty = t
        data = fetch_data.fetch(f"https://cyberjapandata.gsi.go.jp/xyz/{layer}/{z}/{tx}/{ty}.{ext}", f"{layer}/{z}/{tx}/{ty}.{ext}")
        if data:
            s = np.s_[(ty - ty0) * 256:(ty - ty0 + 1) * 256, (tx - tx0) * 256:(tx - tx0 + 1) * 256]
            tile = np.asarray(Image.open(io.BytesIO(data)).convert("RGBA"))
            img[s] = tile[..., :3]
            has[s] = tile[..., 3] > 0

    with ThreadPoolExecutor(4) as ex:
        list(ex.map(put, [(tx, ty) for ty in range(ty0, ty1 + 1) for tx in range(tx0, tx1 + 1)]))
    return img, has, ((x0 - tx0) * 256, (y0 - ty0) * 256, (x1 - tx0) * 256, (y1 - ty0) * 256)


LINEAR = np.array([v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4 for v in np.arange(256) / 255], np.float32)


def to_srgb8(a):
    a = np.clip(a, 0, 1)
    return (np.where(a <= 0.0031308, a * 12.92, 1.055 * np.power(np.maximum(a, 1e-6), 1 / 2.4) - 0.055) * 255 + 0.5).astype(np.uint8)


def smooth(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def luma(a):
    return a[..., 0] * 0.25 + a[..., 1] * 0.6 + a[..., 2] * 0.15


def lift_shadows(a, step, mask=None):
    """写真に写り込んだ影を薄める。まわり 50 m の日なたの明るさと比べて極端に暗い所だけを持ち上げる"""
    L = np.maximum(luma(a), 1e-4)
    k = max(2, round(4 / step))
    h, w = L.shape
    small = cv2.resize(a, (w // k, h // k), interpolation=cv2.INTER_AREA)
    level = luma(small)
    size = max(5, round(50 / (k * step)))
    wide = lambda q: cv2.GaussianBlur(q, (0, 0), size / 4)
    up = lambda q: cv2.resize(q, (w, h), interpolation=cv2.INTER_LINEAR)
    low = wide(ndi.percentile_filter(level, 62, size=size))
    ref = np.maximum(up(low), 1e-4)
    d = np.log(L / ref)
    s = smooth(0.50, 1.25, -d)
    green = smooth(0.03, 0.12, (a[..., 1] - np.maximum(a[..., 0], a[..., 2])) / (a.sum(-1) + 1e-4))
    strength = 0.92 - 0.40 * green
    if mask is not None:
        strength = strength * mask
    amount = (s * strength)[..., None]
    out = a * np.exp(amount[..., 0] * np.maximum(0, -d - 0.3))[..., None]
    # 影の中は空の光だけで照らされて色が分からないので、まわりの日なたの色へ寄せる
    lit = (smooth(0.7, 0.95, level / np.maximum(low, 1e-4)) + 1e-3)[..., None]
    near = up(wide(small * lit) / wide(np.repeat(lit, 3, -1)))
    tone = near / np.maximum(luma(near), 1e-4)[..., None]
    return out + (tone * luma(out)[..., None] - out) * amount * 0.7


def albedo(a):
    """写真の明るさ（線形）→ 反射率。舗装 0.12、芝 0.13、森 0.07、白い屋根 0.7 前後になるように決めた"""
    a = np.maximum(a - np.array([0.008, 0.010, 0.004], np.float32), 1e-4)
    out = 0.84 * np.power(a, 1.45)
    # 写真は中間の明るさだけ青が沈んでいる（灰色の舗装が黄色っぽく写る）
    out[..., 2] *= np.clip(0.95 * np.power(a[..., 2], -0.15), 1, 1 + 0.22 * smooth(0.02, 0.09, a[..., 2]))
    # 初夏の青みがかった緑を、9 月の草と葉の色へ少し寄せる
    total = out.sum(-1) + 1e-4
    green = smooth(0.02, 0.14, (out[..., 1] - np.maximum(out[..., 0], out[..., 2])) / total)[..., None]
    out *= 1 + green * (np.array([1.10, 0.93, 0.74], np.float32) - 1)
    return np.clip(out, 0.004, 0.8)


def world_noise(cell, seed):
    """場所で決まるなめらかなむら（平均 0、ばらつき 1）。写真の細かさが違っても、同じ場所なら同じ値になる"""
    n = int(36000 / cell) + 4
    g = np.random.default_rng(seed).normal(size=(n, n)).astype(np.float32) * 1.35
    return lambda x, z: cv2.remap(g, ((x + 18000) / cell + 1).astype(np.float32), ((z + 19500) / cell + 1).astype(np.float32), cv2.INTER_CUBIC, borderMode=cv2.BORDER_REFLECT)


BROAD, PLOT = world_noise(420.0, 3), world_noise(95.0, 4)
# 0 = 若い緑 → 1 = 刈り取りの後（田）、掘り返した土（畑）
RICE = [(0, (0.070, 0.108, 0.031)), (0.35, (0.112, 0.140, 0.041)), (0.65, (0.184, 0.166, 0.054)), (0.85, (0.205, 0.172, 0.070)), (1, (0.162, 0.138, 0.080))]
CROP = [(0, (0.043, 0.077, 0.025)), (0.3, (0.062, 0.100, 0.032)), (0.6, (0.098, 0.128, 0.044)), (0.82, (0.150, 0.142, 0.058)), (0.92, (0.136, 0.110, 0.062)), (1, (0.112, 0.085, 0.053))]


def ramp(t, stops):
    return np.stack([np.interp(t, [s[0] for s in stops], [s[1][c] for s in stops]) for c in range(3)], -1).astype(np.float32)


def september(a, step, x0, z0, keep=None):
    """5 月に撮られた農地と林の色を、9 月下旬に直す。区画の形や、うねと水路の模様は残す

    田植えの前後で黒い田 → 青い稲・黄金色の稲・刈り株、乾いた畑と枯れ草 → 茂った作物と草（ところどころ土）、新緑の林 → 濃い緑。
    x0, z0 は左上のワールド座標、keep は色を変えない所（屋根と運動場。1 = 変えない）
    """
    k = max(1, round(4 / step))
    h, w = a.shape[:2]
    s = step * k
    shrink = lambda q: cv2.resize(q, (w // k, h // k), interpolation=cv2.INTER_AREA)
    up = lambda q: cv2.resize(q, (w, h), interpolation=cv2.INTER_LINEAR)
    blur = lambda q, m=4.8: cv2.GaussianBlur(q, (0, 0), max(0.5, m / s))
    L = luma(a)
    small, cell, power = shrink(a), shrink(L), shrink(L * L)
    if k == 1:
        cell, power = blur(cell), blur(power)
    m, ref = blur(small), blur(shrink(L))
    total = m.sum(-1) + 1e-4
    brown = (m[..., 0] - m[..., 2]) / total
    warm = m[..., 0] / (m[..., 1] + 1e-4)
    vivid = (m.max(-1) - m.min(-1)) / (m.max(-1) + 1e-4)
    # 田と畑は細かく見てもなめらかで、森と町は粗い（粗い写真では、あぜ道が 1 画素に混ざる分だけ大きく出る）
    rough = blur(np.sqrt(np.maximum(power - cell * cell, 0)) / (cell + 1e-4), 3.2)
    flat = smooth(0.30, 0.16, rough) if k > 1 else smooth(0.75, 0.45, rough)
    if k > 1:
        flat = np.maximum(flat, cv2.morphologyEx(flat, cv2.MORPH_CLOSE, np.ones((5, 5), np.uint8)) * smooth(0.55, 0.40, rough))
    zz, xx = np.meshgrid(z0 + (np.arange(h // k) + 0.5) * s, x0 + (np.arange(w // k) + 0.5) * s, indexing="ij")
    broad, plot = BROAD(xx, zz), PLOT(xx, zz)
    # 区画ごとの色の違いは、写真に写った明るさの違いを広げて作る（細いあぜ道は除いて測る）
    plain = blur(cv2.morphologyEx(ref, cv2.MORPH_OPEN, np.ones((3, 3), np.uint8)), 3.2) if k > 1 else ref
    own = np.clip(np.log((plain + 0.004) / (blur(plain, 70) + 0.004)), -0.8, 0.8)
    free = 1 if keep is None else 1 - shrink(keep.astype(np.float32))
    detail = np.power(np.maximum(a, 1e-4) / np.maximum(up(m), 1e-4), 0.75)

    def paint(out, score, color, level, rest, size=3, fine=1):
        """score の所を color にする。level は元の明るさの基準、rest は元の明るさの違いを残す割合、size より細い所は塗らない。fine は細かい画素ごとの割合"""
        q = (up(blur(cv2.morphologyEx(score.astype(np.float32), cv2.MORPH_OPEN, np.ones((size, size), np.uint8)) * free, 2.6)) * fine)[..., None]
        return out * (1 - q) + up(color) * detail * np.power(np.clip(up(ref) / level, 0.3, 3), rest)[..., None] * q

    # 林は、葉の黒い影と日なたが混ざって粗く、草地はなめらか
    wood = smooth(0.02, 0.10, (m[..., 1] - np.maximum(m[..., 0], m[..., 2])) / total) * np.maximum(smooth(0.105, 0.065, ref), smooth(0.24, 0.40, rough) * smooth(0.16, 0.11, ref))
    a = a * (1 + up(blur(wood, 3.2))[..., None] * (np.array([0.74, 0.80, 0.70], np.float32) - 1))
    rice = np.clip(0.48 + 0.75 * own + 0.16 * broad + 0.16 * plot, 0, 1)
    paddy = smooth(0.12, 0.085, plain) * smooth(-0.02, 0.03, brown) * smooth(0.88, 0.96, warm) * flat * 0.95
    # 明るいあぜ道と農道は、田の色で塗らない
    path = smooth(0.17, 0.105, L)
    a = paint(a, paddy, ramp(rice, RICE), 0.045, 0.22, fine=path)
    # 水を張った黒い田（池や川は緑が勝つので、赤と緑の比で分ける）
    pool = smooth(0.034, 0.022, plain) * smooth(0.60, 0.70, warm) * (1 - np.clip(paddy, 0, 1)) * (flat if k > 1 else 1)
    a = paint(a, pool, ramp(rice, RICE), 0.02, 0.15, max(3, round(28 / s) | 1) if k > 1 else 3, path)
    dry = smooth(0.10, 0.15, ref) * smooth(0.42, 0.32, ref) * smooth(0.26, 0.40, vivid) * smooth(0.86, 0.93, warm) * flat * 0.88
    crop = np.clip(0.22 + 0.55 * smooth(0.95, 1.25, warm) + 0.35 * own + 0.13 * broad + 0.20 * plot, 0, 1)
    return paint(a, dry, ramp(crop, CROP), 0.20, 0.45)


def level_woods(a, near_sigma, wide_sigma):
    """山の森の、斜面ごとの日なたと日陰をならす（陰影はゲームが標高から計算して付ける）"""
    L = np.log(luma(a) + 1e-3)
    wood = smooth(0.02, 0.10, (a[..., 1] - np.maximum(a[..., 0], a[..., 2])) / (a.sum(-1) + 1e-4)) * smooth(0.17, 0.10, luma(a)) + 1e-3
    mean = lambda s: cv2.GaussianBlur(L * wood, (0, 0), s) / cv2.GaussianBlur(wood, (0, 0), s)
    return a * np.exp(-0.7 * (mean(near_sigma) - mean(wide_sigma)) * np.clip(wood, 0, 1))[..., None]


def load_outlines():
    """近景の屋根と、運動場（土のグラウンドやコート）の輪郭"""
    with open(os.path.join(ROOT, "public", "data", "world.json")) as f:
        roofs = [np.array(b["p"], np.float64) for b in json.load(f)["buildings"]]
    pitches = []
    osm = os.path.join(ROOT, ".cache", "osm.json")
    if os.path.exists(osm):
        with open(osm) as f:
            for e in json.load(f)["elements"]:
                if e.get("tags", {}).get("leisure") == "pitch" and len(e.get("geometry", [])) > 3:
                    pitches.append(np.array([fetch_data.to_xz(g["lat"], g["lon"]) for g in e["geometry"]], np.float64))
    return roofs, pitches


def draw(outlines, shape, x0, z0, step):
    m = np.zeros(shape, np.float32)
    for p in outlines:
        q = (p - (x0, z0)) / step
        if q[:, 0].max() > 0 and q[:, 1].max() > 0 and q[:, 0].min() < shape[1] and q[:, 1].min() < shape[0]:
            cv2.fillPoly(m, [np.round(q).astype(np.int32)], 1.0)
    return m


def resample(a, box, w, h, margin=0.0, marginY=None):
    """a の box（画素）を w × h に取り直す。margin は出力の画素で外側に足す幅"""
    mx, my = margin, margin if marginY is None else marginY
    sx, sy = (box[2] - box[0]) / (w - 2 * mx), (box[3] - box[1]) / (h - 2 * my)
    k = max(sx, sy)
    if k > 1.4:
        # 大きく縮めるときは、先に面積平均でなましてから取り直す
        a = cv2.GaussianBlur(a, (0, 0), 0.42 * k, borderType=cv2.BORDER_REPLICATE)
    M = np.array([[sx, 0, box[0] + (0.5 - mx) * sx - 0.5], [0, sy, box[1] + (0.5 - my) * sy - 0.5]], np.float64)
    return cv2.warpAffine(a, M, (w, h), flags=cv2.INTER_CUBIC | cv2.WARP_INVERSE_MAP, borderMode=cv2.BORDER_REPLICATE)


def ktx(cmd, img, path, qlevel):
    """色の画像（RGB か RGBA）を KTX2 にする"""
    with tempfile.TemporaryDirectory() as d:
        png = os.path.join(d, "a.png")
        Image.fromarray(img).save(png, compress_level=1)
        subprocess.run([cmd, "create", "--format", "R8G8B8A8_SRGB" if img.shape[-1] == 4 else "R8G8B8_SRGB", "--assign-tf", "srgb", "--encode", "basis-lz", "--clevel", "2", "--qlevel", str(qlevel), "--threads", "2", "--generate-mipmap", png, path], check=True)
    return os.path.getsize(path)


def near_areas():
    """近景のタイル 20 枚と、外の帯 18 枚（北 5・南 5・西 4・東 4）の (名前, 範囲)。並びは photoTiles.ts と同じ"""
    n = fetch_data.bbox_meters(NEAR)
    x0, x1, z0, z1 = n["minX"], n["maxX"], n["minZ"], n["maxZ"]
    cut = lambda a, b, k: [(a + (b - a) * i / k, a + (b - a) * (i + 1) / k) for i in range(k)]
    near = [(f"near-{c}-{r}", (*x, *z)) for r, z in enumerate(cut(z0, z1, ROWS)) for c, x in enumerate(cut(x0, x1, COLS))]
    wide = cut(x0 - OUTER, x1 + OUTER, 5)
    outer = [(*x, z0 - OUTER, z0) for x in wide] + [(*x, z1, z1 + OUTER) for x in wide]
    outer += [(x0 - OUTER, x0, *z) for z in cut(z0, z1, 4)] + [(x1, x1 + OUTER, *z) for z in cut(z0, z1, 4)]
    return near + [(f"outer-{i}", a) for i, a in enumerate(outer)]


def plain_ground(a, roof, step):
    """車・白線・屋根を除いてならした地面の色（RGB）と、舗装の割合（A）。低く飛ぶとき、写真に写った車や白線のぼけを隠すのに使う"""
    L = luma(a)
    vivid = (a.max(-1) - a.min(-1)) / (a.max(-1) + 1e-4)
    # 舗装らしい灰色だけを数える。明るい白線と車、色のある車、暗い影は外す
    w = (1 - roof) * (smooth(0.26, 0.17, L) * smooth(0.035, 0.06, L) * smooth(0.40, 0.25, vivid) + 0.02)
    blur = lambda q: cv2.GaussianBlur(q, (0, 0), 4.5 / step)
    k = blur(w)[..., None]
    color = blur(a * w[..., None]) / np.maximum(k, 1e-5)
    hi, lo = color.max(-1), color.min(-1)
    green = smooth(0.015, 0.10, (color[..., 1] - np.maximum(color[..., 0], color[..., 2])) / (color.sum(-1) + 0.01))
    many = blur((1 - roof) * (1 - smooth(0.05, 0.14, (a[..., 1] - np.maximum(a[..., 0], a[..., 2])) / (a.sum(-1) + 1e-4))))
    paved = (1 - green) * smooth(0.42, 0.24, (hi - lo) / (hi + 0.01)) * smooth(0.10, 0.35, k[..., 0] / np.maximum(blur(1 - roof), 0.05)) * smooth(0.3, 0.7, many / np.maximum(blur(1 - roof), 0.05))
    return np.dstack([color, paved])


def build_tile(cmd, name, area):
    """1 枚分の写真を直して書き出し、半分の細かさの画像を返す。まわりも一緒に計算して、隣との境目に差が出ないようにする"""
    cv2.setNumThreads(1)
    minX, maxX, minZ, maxZ = area
    rim = 130
    img, _, box = mosaic("nendophoto2008", "png", 18, bounds(minX - rim, maxX + rim, minZ - rim, maxZ + rim))
    kx, kz = (box[2] - box[0]) / (maxX - minX + 2 * rim), (box[3] - box[1]) / (maxZ - minZ + 2 * rim)
    x0, z0, step = minX - rim - box[0] / kx, minZ - rim - box[1] / kz, 1 / kx
    roofs, pitches = load_outlines()
    roof = draw(roofs, img.shape[:2], x0, z0, step)
    # 屋根の所は影の持ち上げを弱める（もともと黒い瓦や金属の屋根があるため）
    a = albedo(lift_shadows(LINEAR[img], step, 1 - 0.55 * roof))
    a = september(a, step, x0, z0, np.maximum(roof, draw(pitches, roof.shape, x0, z0, step)))
    b = ((minX - x0) * kx, (minZ - z0) * kz, (maxX - x0) * kx, (maxZ - z0) * kz)
    outer = name.startswith("outer")
    plain = None if outer else resample(plain_ground(a, roof, step), b, 256, 256)
    # 縮小や圧縮で甘くなる分だけ、輪郭を立てる
    a = np.clip(a + 0.55 * (a - cv2.GaussianBlur(a, (0, 0), 1.0)), 0.004, 0.85)
    if outer:
        # 外側の縁は、その先の粗い写真へ少しずつ近づける
        n = fetch_data.bbox_meters(NEAR)
        xx, zz = x0 + (np.arange(a.shape[1]) + 0.5) * step, z0 + (np.arange(a.shape[0]) + 0.5) / kz
        inside = np.minimum(np.minimum(xx - n["minX"], n["maxX"] - xx)[None, :], np.minimum(zz - n["minZ"], n["maxZ"] - zz)[:, None]) + OUTER
        k = smooth(0, 160, inside.astype(np.float32))[..., None]
        a = a * k + cv2.GaussianBlur(a, (0, 0), 1.7 / step) * (1 - k)
    size = ktx(cmd, to_srgb8(resample(a, b, TILE, TILE, GUTTER)), os.path.join(OUT, f"{name}.ktx2"), 205 if outer else 215)
    return resample(a, b, TILE // 2, TILE // 2, GUTTER if outer else 0), plain, size


def build_near(cmd):
    areas = near_areas()
    with ProcessPoolExecutor(4) as ex:
        done = list(ex.map(build_tile, [cmd] * len(areas), *zip(*areas)))
    sizes = [d[2] for d in done]
    n = COLS * ROWS
    grid = lambda images, cols: np.vstack([np.hstack(images[i:i + cols]) for i in range(0, len(images), cols)])
    half, ring, plain = grid([d[0] for d in done[:n]], COLS), grid([d[0] for d in done[n:]], 6), grid([d[1] for d in done[:n]], COLS)
    ktx(cmd, np.dstack([to_srgb8(plain[..., :3]), (np.clip(plain[..., 3], 0, 1) * 255 + 0.5).astype(np.uint8)]), os.path.join(OUT, "plain.ktx2"), 160)
    with ThreadPoolExecutor(2) as ex:
        jobs = [(half, "near-half.ktx2", 150), (ring, "outer-half.ktx2", 140)]
        sizes += ex.map(lambda j: ktx(cmd, to_srgb8(j[0]), os.path.join(OUT, j[1]), j[2]), jobs)
    lite = to_srgb8(cv2.resize(half, (1216, 1636), interpolation=cv2.INTER_AREA))
    Image.fromarray(lite).save(os.path.join(OUT, "near.jpg"), quality=62, optimize=True, progressive=True)
    print(f"近景: {sum(sizes[:n]) / 1e6:.1f} MB、外の帯 {sum(sizes[n:-2]) / 1e6:.1f} MB、半分 {sizes[-2] / 1e6:.1f} + {sizes[-1] / 1e6:.1f} MB、near.jpg {os.path.getsize(os.path.join(OUT, 'near.jpg')) / 1e6:.2f} MB")
    return [d[0] for d in done]


def match_strip(img, y, sigma=120, band=160):
    """y の行より下の、撮影時期の違う帯の色を、上の帯の平均とばらつきにそろえる（横方向になめらかに変わる倍率）"""
    up, down = np.log(img[y - band:y] + 0.01), np.log(img[y:y + band] + 0.01)
    f = lambda s: ndi.gaussian_filter1d(s, sigma, axis=0, mode="nearest")
    um, dm = f(up.mean(0)), f(down.mean(0))
    us, ds = f(up.std(0)), f(down.std(0))
    rest = np.log(img[y:] + 0.01)
    img[y:] = np.clip(np.exp((rest - dm) * np.clip(us / ds, 0.7, 1.4) + um) - 0.01, 0, 1)


def build_far(cmd, tiles):
    img, has, box = mosaic("nendophoto2008", "png", 14, FAR)
    sub, _, _ = mosaic("seamlessphoto", "jpg", 14, FAR)
    a = LINEAR[img]
    east = int(np.argmin(has[:3500].mean(0) > 0.99)) - 2
    # 東の端の 1 列は別の写真で埋め、色を隣とそろえる
    fill = LINEAR[sub[:, east - 4:]].copy()
    ref = np.log(a[:, east - 300:east - 4] + 0.01)
    cuts = [0] + [int(y) + 1 for y in np.argsort(-np.abs(np.diff(fill.mean(1), axis=0)).sum(-1))[:4]] + [fill.shape[0]]
    cuts = sorted(cuts)
    for y0, y1 in zip(cuts, cuts[1:]):
        if y1 - y0 < 8:
            continue
        f, r = np.log(fill[y0:y1] + 0.01), ref[y0:y1].reshape(-1, 3)
        fill[y0:y1] = np.clip(np.exp((f - f.reshape(-1, 3).mean(0)) / f.reshape(-1, 3).std(0) * r.std(0) + r.mean(0)) - 0.01, 0, 1)
    a[:, east - 4:] = fill
    # 南の端の帯は撮影時期が違う
    south = int(np.argmax(np.abs(np.diff(a[3500:, :east - 8].mean(1), axis=0)).sum(-1))) + 3501
    match_strip(a, south)
    # 残った継ぎ目をまたぐ段差だけを消し、画像を組み直す
    s = np.power(np.clip(a, 0, 1), 1 / 2.2).astype(np.float64)
    v, h = fetch_data.seam_mask(s)
    h[south - 2:south + 1, :] = True
    v[:, east - 6:east - 3] = True
    s = np.clip(fetch_data.poisson(s, v, h), 0, 1)
    a = np.power(s, 2.2).astype(np.float32)
    f, n = fetch_data.bbox_meters(FAR), fetch_data.bbox_meters(NEAR)
    kx, kz = (box[2] - box[0]) / (f["maxX"] - f["minX"]), (box[3] - box[1]) / (f["maxZ"] - f["minZ"])
    a = level_woods(september(albedo(lift_shadows(a, 7.72)), 7.72, f["minX"] - box[0] / kx, f["minZ"] - box[1] / kz), 7, 160)
    # 年度ごとの色味の差を、大きくぼかした平均との差で弱める。山の緑は残す
    s = np.power(a, 1 / 2.2)
    m = cv2.GaussianBlur(s, (0, 0), 170, borderType=cv2.BORDER_REFLECT)
    target = m.reshape(-1, 3).mean(0)
    gray = (m - target).mean(-1, keepdims=True)
    a = np.power(np.clip(s - 0.5 * ((m - target) - gray) - 0.35 * gray, 0, 1), 2.2).astype(np.float32)

    W = H = 4096
    far = resample(a, box, W, H)
    # 近景と外の帯に重なる所はその写真を縮めて使い、外側の色は境目の差がなだらかに消えるように合わせる
    px = lambda x, z: ((x - f["minX"]) / (f["maxX"] - f["minX"]) * W, (z - f["minZ"]) / (f["maxZ"] - f["minZ"]) * H)
    canvas = np.zeros((H, W, 3), np.float32)
    for (name, (minX, maxX, minZ, maxZ)), t in zip(near_areas(), tiles):
        (x0, y0), (x1, y1) = px(minX, minZ), px(maxX, maxZ)
        i0, j0, i1, j1 = (math.ceil(v - 0.5) for v in (x0, y0, x1, y1))
        g = GUTTER if name.startswith("outer") else 0
        sx, sy = (t.shape[1] - 2 * g) / (x1 - x0), (t.shape[0] - 2 * g) / (y1 - y0)
        canvas[j0:j1, i0:i1] = resample(t, (g + (i0 - x0) * sx, g + (j0 - y0) * sy, g + (i1 - x0) * sx, g + (j1 - y0) * sy), i1 - i0, j1 - j0)
    (x0, y0), (x1, y1) = px(n["minX"] - OUTER, n["minZ"] - OUTER), px(n["maxX"] + OUTER, n["maxZ"] + OUTER)
    ix0, iy0, ix1, iy1 = math.ceil(x0), math.ceil(y0), math.floor(x1), math.floor(y1)
    inner = canvas[iy0:iy1, ix0:ix1].copy()
    ratio = np.zeros((H, W, 3), np.float32)
    mask = np.zeros((H, W), np.float32)
    ratio[iy0:iy1, ix0:ix1] = np.log((cv2.GaussianBlur(inner, (0, 0), 6) + 0.01) / (cv2.GaussianBlur(far[iy0:iy1, ix0:ix1], (0, 0), 6) + 0.01))
    mask[iy0:iy1, ix0:ix1] = 1
    whole = (ratio[iy0:iy1, ix0:ix1]).reshape(-1, 3).mean(0)
    blur = lambda q: cv2.GaussianBlur(q, (0, 0), 60)
    local = blur(ratio) / np.maximum(blur(mask), 1e-3)[..., None]
    dist = ndi.distance_transform_edt(mask == 0).astype(np.float32)[..., None]
    k = np.exp(-dist / 260)
    far = np.clip((far + 0.01) * np.exp(whole * (1 - k) + local * k) - 0.01, 0.004, 0.8)
    edge = np.clip(np.minimum.reduce([np.arange(ix1 - ix0)[None, :] + 1 + 0 * np.arange(iy1 - iy0)[:, None], np.arange(ix1 - ix0)[::-1][None, :] + 1 + 0 * np.arange(iy1 - iy0)[:, None], np.arange(iy1 - iy0)[:, None] + 1 + 0 * np.arange(ix1 - ix0)[None, :], np.arange(iy1 - iy0)[::-1][:, None] + 1 + 0 * np.arange(ix1 - ix0)[None, :]]) / 12, 0, 1).astype(np.float32)[..., None]
    far[iy0:iy1, ix0:ix1] = far[iy0:iy1, ix0:ix1] * (1 - edge) + inner * edge
    blur = cv2.GaussianBlur(far, (0, 0), 1.0)
    far = np.clip(far + 0.5 * (far - blur), 0.004, 0.8)
    big = to_srgb8(far)
    size = ktx(cmd, big, os.path.join(OUT, "far.ktx2"), 170)
    Image.fromarray(cv2.resize(big, (2048, 2048), interpolation=cv2.INTER_AREA)).save(os.path.join(OUT, "far.jpg"), quality=66, optimize=True, progressive=True)
    print(f"遠景: {size / 1e6:.1f} MB、far.jpg {os.path.getsize(os.path.join(OUT, 'far.jpg')) / 1e6:.2f} MB")
    with ThreadPoolExecutor(2) as ex:
        list(ex.map(lambda p: build_patch(cmd, far, f, *p), PATCHES))


def build_patch(cmd, far, f, name, z, area, shape):
    """遠景の一部を細かい写真で作る。大きな色合いは遠景に合わせ、細かい模様だけを足す"""
    minX, maxX, minZ, maxZ = area
    img, _, box = mosaic("nendophoto2008", "png", z, bounds(*area))
    step = (maxX - minX) / (box[2] - box[0])
    a = resample(september(albedo(lift_shadows(LINEAR[img], step)), step, minX - box[0] * step, minZ - box[1] * step), box, *shape)
    H, W = far.shape[:2]
    kx, kz = W / (f["maxX"] - f["minX"]), H / (f["maxZ"] - f["minZ"])
    base = resample(far, ((minX - f["minX"]) * kx, (minZ - f["minZ"]) * kz, (maxX - f["minX"]) * kx, (maxZ - f["minZ"]) * kz), *shape)
    soft = lambda q: cv2.GaussianBlur(q, (0, 0), 26 / (maxX - minX) * shape[0])
    a = a * np.clip((soft(base) + 0.004) / (soft(a) + 0.004), 0.4, 2.5)
    a = np.clip(a + 0.5 * (a - cv2.GaussianBlur(a, (0, 0), 1.0)), 0.004, 0.8)
    size = ktx(cmd, to_srgb8(a), os.path.join(OUT, f"{name}.ktx2"), 190)
    print(f"{name}.ktx2 {size / 1e6:.1f} MB")


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--ktx", default="ktx")
    ap.add_argument("--only", choices=["near", "far"])
    args = ap.parse_args()
    cv2.setNumThreads(4)
    os.makedirs(OUT, exist_ok=True)
    # 遠景だけを作り直せるように、近景の縮小版を控えておく
    cache = os.path.join(ROOT, ".cache", "ground-near.npy")
    if args.only != "far":
        np.save(cache, np.stack(build_near(args.ktx)).astype(np.float16))
    if args.only != "near":
        build_far(args.ktx, list(np.load(cache).astype(np.float32)))
