"""bake.py の EXR に、タイルの目地・コンクリートの型枠・サイディング・雨だれを足し、ゲーム用の配列テクスチャにまとめる。

出力（public/data/buildings/）
  facade-color.ktx2  色（sRGB）。A = 建物ごとの色で塗り替える所
  facade-relief.ktx2 R,G = 法線の x,y / B = 奥行き（0 = 手前 0.3 m、1 = 奥 1.7 m） / A = ガラス
  facade-surface.ktx2 RGB = まわりの明るさ（AO） / A = 粗さ
  facade-low.webp    低設定用。陰まで焼き込んだ色を縦に並べた 1 枚。左 = 色、右 = 塗り替える所

使い方: python scripts/data/facade/pack.py <bake.py の出力> <ktx コマンド>   # numpy, opencv, OpenEXR
"""
import os
import subprocess
import sys
import tempfile

import cv2
import numpy as np
import OpenEXR

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from layers import FRONTS, LAYERS  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
OUT = os.path.join(ROOT, "public", "data", "buildings")
SRC, KTX = sys.argv[1], sys.argv[2]
N = 1024


def load(layer, k):
    p = list(OpenEXR.File(os.path.join(SRC, layer, f"{k}0001.exr")).channels().values())[0].pixels
    return p.astype(np.float32)


def noise(rng, sx, sz, n=N):
    """端がつながるノイズ（平均 0、ばらつき 1）。sx, sz はなめらかさ [px]"""
    fx, fz = np.fft.fftfreq(n)[None], np.fft.fftfreq(n)[:, None]
    f = np.fft.fft2(rng.standard_normal((n, n))) * np.exp(-2 * np.pi**2 * ((fx * sx) ** 2 + (fz * sz) ** 2))
    v = np.fft.ifft2(f).real
    return ((v - v.mean()) / v.std()).astype(np.float32)


def linear_to_srgb(x):
    x = np.clip(x, 0, 1)
    return np.where(x <= 0.0031308, x * 12.92, 1.055 * np.maximum(x, 1e-7) ** (1 / 2.4) - 0.055)


def bricks(x, z, w, h, gap, seed):
    """馬目地のタイル。(目地か, 1 枚ごとの乱数) を返す"""
    row = np.floor(z / h)
    u = x / w + 0.5 * (row % 2)
    col = np.floor(u)
    fx, fz = (u - col) * w, z - row * h
    joint = np.clip(1 - np.minimum(np.minimum(fx, w - fx), np.minimum(fz, h - fz)) / gap, 0, 1)
    r = np.sin(col * 127.1 + row * 311.7 + seed) * 43758.5453
    return joint, r - np.floor(r)


def finish(spec, index):
    name = spec["name"]
    alb, msk, pat, ao = (load(name, k) for k in ("alb", "msk", "pat", "ao"))
    y = load(name, "z") - 20.0
    tint, glass, rough = msk[..., 0], msk[..., 1], msk[..., 2]
    tile, conc, siding = pat[..., 0], pat[..., 1], pat[..., 2]
    ao = np.clip(ao.mean(2) * 2.0, 0, 1)
    rng = np.random.default_rng(index + 7)
    W, H = spec["span"] * 4, spec["floor"] * 4
    x = (np.arange(N) + 0.5)[None] / N * W
    z = (N - np.arange(N) - 0.5)[:, None] / N * H
    x, z = np.broadcast_to(x, (N, N)), np.broadcast_to(z, (N, N))
    height = -y.copy()

    # 小口タイル（幅は 1 枚にちょうど整数個入るようにそろえ、端をつなげる）
    tw, th = W / round(W / 0.235), H / (2 * round(H / 0.075 / 2))
    joint, r = bricks(x, z, tw, th, 0.012, index)
    lum = 1.0 + 0.20 * (r - 0.5) + 0.05 * noise(rng, 30, 30)
    alb *= (1 + tile * (lum * (1 - 0.30 * joint) - 1))[..., None]
    height -= tile * joint * 0.004
    rough = rough + tile * joint * 0.3

    # コンクリート: 型枠の継ぎ目・セパ穴・むら
    pw, ph = W / round(W / 1.8), H / round(H / 0.95)
    fx, fz = np.mod(x, pw), np.mod(z, ph)
    seam = np.clip(1 - np.minimum(np.minimum(fx, pw - fx), np.minimum(fz, ph - fz)) / 0.012, 0, 1)
    hole = np.zeros_like(x)
    for a in (0.25, 0.75):
        hole = np.maximum(hole, np.clip(1.6 - np.hypot(fx - a * pw, fz - 0.5 * ph) / 0.02, 0, 1))
    cloud = 0.05 * noise(rng, 45, 60) + 0.035 * noise(rng, 6, 9) + 0.012 * noise(rng, 1, 1)
    alb *= (1 + conc * (cloud - 0.16 * seam - 0.35 * hole))[..., None]
    height -= conc * (seam * 0.003 + hole * 0.012)

    # サイディング: 横の重ねと縦の継ぎ目
    lap = H / round(H / 0.152)
    t = np.mod(z, lap) / lap
    line = np.clip(1 - np.minimum(t, 1 - t) * lap / 0.010, 0, 1)
    vj = np.mod(x + 0.4, W / round(W / 3.03))
    alb *= (1 + siding * (0.03 * noise(rng, 20, 6) - 0.17 * line - 0.12 * np.clip(1 - np.abs(vj) / 0.012, 0, 1)))[..., None]
    height -= siding * ((1 - t) * 0.006 + line * 0.004)

    # ほかの面にも細かいむら
    other = (1 - glass) * (1 - np.clip(tile + conc + siding, 0, 1))
    alb *= (1 + other * (0.035 * noise(rng, 25, 40) + 0.018 * noise(rng, 1.2, 1.2)))[..., None]

    # 雨だれ: 出っ張りの下から下へ、消えながら流れる
    step = np.clip(np.roll(height, 1, 0) - height - 0.015, 0, 0.08) / 0.08
    run = np.zeros(N, np.float32)
    flow = np.zeros((N, N), np.float32)
    keep = np.exp(-1.0 / (0.55 / H * N))
    for turn in range(2):
        for k in range(N):
            run = np.maximum(run * keep, step[k])
            flow[k] = run
    streak = np.clip(0.45 + 0.45 * noise(rng, 2.2, 90) + 0.25 * noise(rng, 7, 160), 0, 1)
    solid = 1 - glass
    grime = solid * (0.26 * flow * streak + 0.14 * streak * np.clip(noise(rng, 60, 90), 0, 1) + 0.10 * (1 - ao))
    alb *= 1 - grime[..., None] * np.array([0.88, 0.95, 1.0])
    rough = np.clip(rough + solid * 0.05 * noise(rng, 8, 8) + grime * 0.2, 0.04, 1)

    # 奥行きから法線。段差の縁だけが強く出すぎないよう、傾きに上限を付ける
    px, pz = W / N, H / N
    hs = cv2.GaussianBlur(np.pad(height, 4, mode="wrap"), (0, 0), 0.7)[4:-4, 4:-4]
    gx = (np.roll(hs, -1, 1) - np.roll(hs, 1, 1)) / (2 * px)
    gz = (np.roll(hs, 1, 0) - np.roll(hs, -1, 0)) / (2 * pz)
    lim = 0.75
    gx, gz = lim * np.tanh(gx / lim) * solid, lim * np.tanh(gz / lim) * solid
    grain = 0.014 * solid * (conc + other * 0.4)
    nx, nz = -gx + grain * noise(rng, 1.5, 1.5), -gz + grain * noise(rng, 1.5, 1.5)
    k = 1 / np.sqrt(nx**2 + nz**2 + 1)
    # 樋や窓の桟のような細い出っ張りは、視差の計算がまたいで縞になるので、奥行きからは除く（色と法線には残る）
    flat = np.pad(y, 16, mode="wrap")
    for kernel in ((9, 1), (1, 5)):
        flat = cv2.morphologyEx(flat, cv2.MORPH_CLOSE, np.ones(kernel[::-1], np.uint8))
    flat = flat[16:-16, 16:-16]
    # 引き違い窓の 2 枚と中央の桟は、同じ深さにそろえる
    count, group = cv2.connectedComponents(cv2.dilate((glass > 0.5).astype(np.uint8), np.ones((1, 9), np.uint8)))
    for pane in range(1, count):
        flat[group == pane] = y[(group == pane) & (glass > 0.5)].max()
    depth = np.clip((flat + 0.3) / 2.0, 0, 1)
    print(f"{name}: 奥行き {np.quantile(y, 0.002):.2f} 〜 {np.quantile(y, 0.998):.2f} m", flush=True)
    return alb, tint, np.stack([nx * k * 0.5 + 0.5, nz * k * 0.5 + 0.5, depth, glass], -1), ao, rough


def save(path, img):
    b = np.round(np.clip(img, 0, 1) * 255).astype(np.uint8)
    cv2.imwrite(path, cv2.cvtColor(b, cv2.COLOR_RGBA2BGRA))


def shrink(img, n):
    return cv2.resize(img.astype(np.float32), (n, n), interpolation=cv2.INTER_AREA)


def main():
    os.makedirs(OUT, exist_ok=True)
    low = []
    with tempfile.TemporaryDirectory() as tmp:
        for i, spec in enumerate(LAYERS):
            alb, tint, relief, ao, rough = finish(spec, i)
            save(f"{tmp}/c{i:02}.png", np.dstack([linear_to_srgb(alb), tint]))
            save(f"{tmp}/r{i:02}.png", shrink(relief, 512))
            s = shrink(np.dstack([ao, ao, ao, rough]), 512)
            save(f"{tmp}/s{i:02}.png", s)
            # 低設定: 陰と空の映り込みまで色に入れてしまう
            glass = relief[..., 3:]
            sky = np.linspace(1, 0.5, N)[:, None, None] * np.array([0.085, 0.10, 0.112])
            lit = alb * (0.35 + 0.65 * ao[..., None] ** 1.3) * (1 - glass) + (alb * 0.6 + sky) * glass
            flat = np.dstack([lit, tint])
            if spec["name"] in FRONTS:
                lo, hi, cover = FRONTS[spec["name"]]
                z = (N - np.arange(N) - 0.5) / N * 4
                on = cover * ((np.mod(z, 1) * spec["floor"] > lo) & (np.mod(z, 1) * spec["floor"] < hi) & ((spec["name"] != "apato") | (np.floor(z) % 2 == 1)))
                paint = np.array([0.76, 0.76, 0.76, 1.0] if cover == 1 else [0.36, 0.36, 0.36, 0.0])
                flat += (paint - flat) * on[:, None, None]
            low.append(shrink(flat, 256))
        n = str(len(LAYERS))
        files = lambda k: [f"{tmp}/{k}{i:02}.png" for i in range(len(LAYERS))]
        jobs = [
            [KTX, "create", "--format", "R8G8B8A8_SRGB", "--assign-tf", "srgb", "--encode", "basis-lz", "--clevel", "2", "--qlevel", "160", "--generate-mipmap", "--layers", n, *files("c"), f"{OUT}/facade-color.ktx2"],
            [KTX, "create", "--format", "R8G8B8A8_UNORM", "--assign-tf", "linear", "--encode", "uastc", "--uastc-quality", "2", "--zstd", "18", "--generate-mipmap", "--layers", n, *files("r"), f"{OUT}/facade-relief.ktx2"],
            [KTX, "create", "--format", "R8G8B8A8_UNORM", "--assign-tf", "linear", "--encode", "basis-lz", "--clevel", "2", "--qlevel", "160", "--generate-mipmap", "--layers", n, *files("s"), f"{OUT}/facade-surface.ktx2"],
        ]
        for p in [subprocess.Popen(j) for j in jobs]:
            if p.wait():
                raise SystemExit("ktx の変換に失敗しました")
    strip = np.concatenate(low)
    strip = np.hstack([linear_to_srgb(strip[..., 2::-1]), np.repeat(strip[..., 3:], 3, 2)])
    cv2.imwrite(f"{OUT}/facade-low.webp", np.round(np.clip(strip, 0, 1) * 255).astype(np.uint8), [cv2.IMWRITE_WEBP_QUALITY, 80])
    for f in sorted(os.listdir(OUT)):
        print(f, round(os.path.getsize(f"{OUT}/{f}") / 1e6, 2), "MB")


if __name__ == "__main__":
    main()
