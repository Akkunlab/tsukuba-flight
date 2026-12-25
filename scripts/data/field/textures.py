"""飛行場と水面のテクスチャを作る。
使い方: python textures.py <作業フォルダ> <ktx の実行ファイル>
素材は Poly Haven の CC0（asphalt_04, aerial_asphalt_01, grass_ground, aerial_grass_rock）。無ければ落とす。
1 枚の RGBA に「明るさのむら・法線・粗さ」を詰め、シェーダーで読む回数を減らす。大きなむらは抜いておき（繰り返しが見えないように）、別の大きな模様で足す。
"""
import subprocess
import sys
import urllib.request
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw
from scipy.ndimage import gaussian_filter

WORK = Path(sys.argv[1])
KTX = sys.argv[2]
OUT = Path(__file__).resolve().parents[3] / 'public/data/field'
OUT.mkdir(parents=True, exist_ok=True)
WORK.mkdir(parents=True, exist_ok=True)
rng = np.random.default_rng(36)

# 飛行場の寸法 [m]。src/world/airfieldSurface.ts と合わせる
LEN, WID = 1000, 45


def fetch(asset, kind):
    p = WORK / f'{asset}_{kind}.jpg'
    if not p.exists():
        req = urllib.request.Request(f'https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/{asset}/{asset}_{kind}_1k.jpg', headers={'User-Agent': 'tile-fetch/1.0'})
        p.write_bytes(urllib.request.urlopen(req, timeout=60).read())
    return np.asarray(Image.open(p).convert('RGB'), np.float32) / 255


def linear(c):
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def srgb(c):
    c = np.clip(c, 0, 1)
    return np.where(c <= 0.0031308, c * 12.92, 1.055 * c ** (1 / 2.4) - 0.055)


def blur(a, s):
    return gaussian_filter(a, s, mode='wrap')


def flat(lum, s):
    """大きなむらを抜いた明るさ（平均 0.5）"""
    return np.clip(lum / np.maximum(blur(lum, s), 1e-3) * 0.5, 0, 1)


def save(name, chans, uastc=True):
    img = np.clip(np.stack(chans, -1), 0, 1)
    png = WORK / f'{name}.png'
    Image.fromarray((img * 255 + 0.5).astype(np.uint8)).save(png)
    enc = ['--encode', 'uastc', '--uastc-quality', '2', '--uastc-rdo', '--uastc-rdo-l', '1.5', '--zstd', '18'] if uastc else ['--encode', 'basis-lz', '--clevel', '2', '--qlevel', '200']
    fmt = 'R8G8B8A8_UNORM' if img.shape[-1] == 4 else 'R8G8B8_UNORM'
    subprocess.run([KTX, 'create', '--format', fmt, '--assign-tf', 'linear', *enc, '--generate-mipmap', str(png), str(OUT / f'{name}.ktx2')], check=True)


def fbm(h, w, base, octaves, seed):
    """継ぎ目なく繰り返せる値ノイズの重ね合わせ（0..1）"""
    r = np.random.default_rng(seed)
    acc = np.zeros((h, w), np.float32)
    amp = 1.0
    for o in range(octaves):
        n = base * 2 ** o
        g = r.random((n, max(1, round(n * w / h))), np.float32)
        g = np.pad(g, 2, mode='wrap')
        y = (np.arange(h) + 0.5) / h * n + 1.5
        x = (np.arange(w) + 0.5) / w * (g.shape[1] - 4) + 1.5
        acc += cv2.remap(g, *np.meshgrid(x.astype(np.float32), y.astype(np.float32)), cv2.INTER_CUBIC) * amp
        amp *= 0.5
    lo, hi = np.percentile(acc, (0.5, 99.5))
    return np.clip((acc - lo) / (hi - lo), 0, 1)


def detail():
    lum = linear(fetch('asphalt_04', 'diff')).mean(-1)
    nor = fetch('asphalt_04', 'nor_gl')
    rough = fetch('asphalt_04', 'rough')[..., 0]
    save('asphalt', [flat(lum, 90), nor[..., 0], nor[..., 1], flat(rough, 90)])
    c = linear(fetch('grass_ground', 'diff'))
    nor = fetch('grass_ground', 'nor_gl')
    lum = c.mean(-1)
    green = c[..., 1] / np.maximum(c[..., 0], 1e-3)
    green = np.clip((green - blur(green, 160) + 0.35) / 0.7, 0, 1)
    save('grass', [flat(lum, 60), green, nor[..., 0], nor[..., 1]])
    a = linear(fetch('aerial_asphalt_01', 'diff')).mean(-1)
    b = linear(fetch('aerial_grass_rock', 'diff'))
    veg = np.clip((b[..., 1] - b[..., 2]) / np.maximum(b.sum(-1), 1e-3) * 2.2, 0, 1)
    save('macro', [flat(a, 200), fbm(1024, 1024, 4, 7, 1), veg, fbm(1024, 1024, 8, 6, 2)])


def runway():
    """滑走路の上塗り。R = タイヤのゴム、G = 舗装の色むら（0.5 が普通）、B = ひびと継ぎ目のタール"""
    H, W = 4096, 512
    my, mx = H / LEN, W / WID
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    rubber = np.zeros((H, W), np.float32)

    def streak(x0, y0, length, width, power, angle, fade_in=1.5):
        """x0 は中心線からの距離 [m]、y0 は北端からの距離 [m]、length は向きつき"""
        n = int(abs(length) * my)
        if n < 2:
            return
        t = np.linspace(0, 1, n)
        rows = ((y0 + length * t) * my).astype(int)
        cx = (x0 + WID / 2 + angle * length * t + 0.05 * np.sin(t * 9 + x0)) * mx
        a = power * np.clip(t * abs(length) / fade_in, 0, 1) * (1 - t) ** 0.7
        a *= 0.75 + 0.25 * np.interp(np.arange(n), np.arange(0, n + 12, 12), rng.random(len(np.arange(0, n + 12, 12))))
        hw = width * mx / 2
        for r, c, p in zip(rows, cx, a):
            if 0 <= r < H:
                lo, hi = int(max(0, c - hw - 2)), int(min(W, c + hw + 3))
                seg = np.arange(lo, hi)
                k = np.clip(hw + 0.5 - np.abs(seg - c), 0, 1) * p
                rubber[r, lo:hi] = 1 - (1 - rubber[r, lo:hi]) * (1 - k)

    for south in (True, False):
        for _ in range(420):
            s = np.clip(rng.normal(235, 75), 70, 480)
            track = rng.choice([rng.uniform(2.1, 3.0), rng.uniform(4.2, 6.2)], p=[0.55, 0.45])
            off = rng.normal(0, 1.5)
            ang = rng.normal(0, 0.004)
            length = rng.uniform(6, 30) if rng.random() < 0.75 else rng.uniform(40, 130)
            power = rng.uniform(0.05, 0.42) * (1 if length < 35 else 0.4)
            width = rng.uniform(0.18, 0.42)
            y0, dirn = (LEN - s, -1) if south else (s, 1)
            for side in (-1, 1):
                streak(off + side * track / 2, y0 + rng.normal(0, 1.2), dirn * length, width, power, ang)
    # 走り抜けたあとに残る、うすい筋
    for _ in range(160):
        streak(rng.normal(0, 3.2), rng.uniform(60, 940), rng.choice([-1, 1]) * rng.uniform(60, 220), rng.uniform(0.2, 0.5), rng.uniform(0.02, 0.08), rng.normal(0, 0.003), 20)
    # 接地帯は、細かい筋が重なって全体に黒ずむ
    for south in (True, False):
        s = (LEN - yy / my) if south else yy / my
        u = np.abs(xx / mx - WID / 2)
        rubber += 0.2 * np.exp(-((s - 260) / 120) ** 2) * np.exp(-((u - 2.4) / 2.2) ** 2) * (0.5 + 0.5 * cv2.resize(rng.random((24, W), np.float32), (W, H), interpolation=cv2.INTER_CUBIC))

    # 舗装の帯（幅 5 m × 9 本）。継いだ場所ごとに少しずつ色が違う
    tone = np.full((H, W), 0.5, np.float32)
    crack = np.zeros((H, W), np.float32)
    lanes = 9
    for i in range(lanes):
        x0, x1 = int(i * W / lanes), int((i + 1) * W / lanes)
        y = 0
        while y < H:
            y2 = min(H, y + int(rng.uniform(55, 190) * my))
            tone[y:y2, x0:x1] += rng.normal(0, 0.035)
            if rng.random() < 0.8:
                crack[max(0, y - 1):y + 1, x0:x1] = np.maximum(crack[max(0, y - 1):y + 1, x0:x1], rng.uniform(0.25, 0.7))
            y = y2
    seams = Image.new('L', (W * 4, H * 4), 0)
    d = ImageDraw.Draw(seams)
    for i in range(1, lanes):
        x = i * W / lanes * 4
        d.line([(x, 0), (x, H * 4)], fill=70, width=2)
        y = 0
        # 継ぎ目に沿ったひびを、黒いタールで埋めた跡
        while y < H * 4:
            y2 = y + int(rng.uniform(10, 90) * my * 4)
            if rng.random() < 0.55:
                pts = [(x + rng.normal(0, 2.2), yy_) for yy_ in range(y, min(H * 4, y2), 20)]
                d.line(pts, fill=int(rng.uniform(120, 235)), width=int(rng.integers(3, 7)))
            y = y2
    for _ in range(95):
        # 横に走るひび
        y = rng.uniform(0, H * 4)
        x = rng.uniform(0, W * 4 * 0.7)
        pts = [(x, y)]
        for _ in range(int(rng.integers(6, 46))):
            x += rng.uniform(10, 40)
            y += rng.normal(0, 3)
            pts.append((x, y))
        d.line(pts, fill=int(rng.uniform(110, 255)), width=int(rng.integers(2, 5)))
    crack = np.maximum(crack, np.asarray(seams.resize((W, H), Image.BOX), np.float32) / 255)
    # 四角い補修の跡。まわりをタールで縁取る
    for _ in range(26):
        w, h = int(rng.choice([1.2, 2.5, 5.0]) * mx), int(rng.uniform(2, 26) * my)
        x0, y0 = int(rng.integers(0, W - w)), int(rng.integers(0, H - h))
        tone[y0:y0 + h, x0:x0 + w] += rng.choice([-0.13, -0.09, -0.06, 0.05])
        for s in (np.s_[y0:y0 + h, x0:x0 + 1], np.s_[y0:y0 + h, x0 + w - 1:x0 + w], np.s_[y0:y0 + 1, x0:x0 + w], np.s_[y0 + h - 1:y0 + h, x0:x0 + w]):
            crack[s] = np.maximum(crack[s], 0.5)
    tone += (cv2.resize(fbm(1024, 128, 8, 6, 5), (W, H), interpolation=cv2.INTER_CUBIC) - 0.5) * 0.16
    save('runway', [np.clip(rubber, 0, 1), tone, crack])
    low(np.clip(rubber, 0, 1), tone, crack)


def marks(scale):
    """標識を描いた 1 枚（低い段で使う）。寸法は src/world/airfieldSurface.ts と同じ"""
    H, W = 4096, 512
    im = Image.new('L', (W * 2, H * scale), 0)
    d = ImageDraw.Draw(im)
    mx, my = W * 2 / WID, H * scale / LEN

    def box(u0, u1, s0, s1):
        for y0, y1 in ((LEN - s1, LEN - s0), (s0, s1)):
            d.rectangle([(u0 + WID / 2) * mx, y0 * my, (u1 + WID / 2) * mx, y1 * my], fill=255)

    for sg in (-1, 1):
        for i in range(6):
            a = 1.8 + 3.6 * i
            box(min(sg * a, sg * (a + 1.8)), max(sg * a, sg * (a + 1.8)), 6, 36)
        for a, b, s0, s1 in ((9, 12, 150, 172.5), (9, 15, 250, 295), (21.3, 22.2, 0, 500)):
            box(min(sg * a, sg * b), max(sg * a, sg * b), s0, s1)
    for i in range(17):
        s = 72 + i * 51.625
        d.rectangle([(WID / 2 - 0.45) * mx, s * my, (WID / 2 + 0.45) * mx, (s + 30) * my], fill=255)
    return im, mx, my


def low(rubber, tone, crack):
    im, mx, my = marks(1)
    digits = Image.open(OUT / 'digits.png').convert('L')
    w, h = round(12 * mx), round(12 * my)
    for k, y, rot in ((0, LEN - 60, 0), (1, 48, 180)):
        g = digits.crop((k * 256, 0, k * 256 + 256, 256)).resize((w, h), Image.LANCZOS).rotate(rot)
        im.paste(255, (round(WID / 2 * mx - w / 2), round(y * my)), g)
    paint = np.asarray(im.resize((512, 4096), Image.BOX), np.float32) / 255
    grain = rng.normal(0, 0.05, paint.shape)
    c = np.stack([0.118 * (tone * 2) * (1 + grain) * k for k in (1.02, 1.0, 0.97)], -1)
    c = c * (1 - 0.6 * crack[..., None])
    c = c * (1 - paint[..., None] * 0.86) + paint[..., None] * 0.86 * 0.62
    c = c * (1 - 0.72 * rubber[..., None])
    Image.fromarray((srgb(c) * 255 + 0.5).astype(np.uint8)).save(OUT / 'runway-low.webp', quality=82, method=6)


def digits():
    """滑走路番号「36」「18」。角の丸い、塗装用の数字"""
    S = 1024
    im = Image.new('L', (S * 2, S), 0)
    d = ImageDraw.Draw(im)
    lw = 86

    def loop(cx, cy, rx, ry, a0=0, a1=360):
        d.arc([cx - rx, cy - ry, cx + rx, cy + ry], a0, a1, fill=255, width=lw)

    L, R = 268, 756
    w = 190
    # 3
    loop(L, 270, w, 246, 205, 90)
    loop(L, 730, w, 270, 270, 155)
    d.rectangle([L - 70, 470, L + 60, 470 + lw * 0.62], fill=255)
    # 6
    loop(R, 700, w, 300)
    d.rectangle([R - w, 262, R - w + lw, 720], fill=255)
    loop(R, 270, w, 246, 180, 335)
    # 1
    d.rectangle([S + L - 20, 24, S + L + 66, 1000], fill=255)
    d.polygon([(S + L - 20, 24), (S + L - 20, 150), (S + L - 140, 230), (S + L - 140, 120)], fill=255)
    # 8
    loop(S + R, 262, w * 0.92, 238)
    loop(S + R, 720, w, 280)
    im.resize((512, 256), Image.LANCZOS).save(OUT / 'digits.png', optimize=True)


digits()
detail()
runway()
