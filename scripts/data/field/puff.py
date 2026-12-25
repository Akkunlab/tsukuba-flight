"""爆発・煙・土ぼこりの連番と、軌跡の煙・板の雲の絵を、流体の計算から作る。
使い方: python puff.py <fire|dust|smoke|cloud> <作業フォルダ>
光を 6 方向（右・左・上 / 下・奥・手前）に分けて焼いておき、ゲームでは太陽の向きに合わせて混ぜる。どこから見ても陰影の向きが合う。
  <名前>-a.webp: R 右からの光、G 左から、B 上から、A 濃さ
  <名前>-b.webp: R 下から、G 奥から、B 手前から、A 炎の強さ
"""
import os
import sys
from pathlib import Path

os.environ.setdefault('NUMBA_NUM_THREADS', '4')
import numpy as np
from numba import njit, prange
from PIL import Image
from scipy import fft
from scipy.ndimage import gaussian_filter, map_coordinates, zoom

KIND = sys.argv[1]
WORK = Path(sys.argv[2])
WORK.mkdir(parents=True, exist_ok=True)
OUT = Path(__file__).resolve().parents[3] / 'public/data/field'


@njit(parallel=True, fastmath=True)
def advect(q, u, v, w, dt):
    """速度をさかのぼって値を運ぶ（端は 0）"""
    X, Y, Z = q.shape
    out = np.zeros_like(q)
    for i in prange(X):
        for j in range(Y):
            for k in range(Z):
                x = i - dt * u[i, j, k]
                y = j - dt * v[i, j, k]
                z = k - dt * w[i, j, k]
                if x < 0 or y < 0 or z < 0 or x >= X - 1 or y >= Y - 1 or z >= Z - 1:
                    continue
                a, b, c = int(x), int(y), int(z)
                fx, fy, fz = x - a, y - b, z - c
                out[i, j, k] = (
                    ((q[a, b, c] * (1 - fx) + q[a + 1, b, c] * fx) * (1 - fy) + (q[a, b + 1, c] * (1 - fx) + q[a + 1, b + 1, c] * fx) * fy) * (1 - fz)
                    + ((q[a, b, c + 1] * (1 - fx) + q[a + 1, b, c + 1] * fx) * (1 - fy) + (q[a, b + 1, c + 1] * (1 - fx) + q[a + 1, b + 1, c + 1] * fx) * fy) * fz
                )
    return out


def sharp(q, u, v, w, dt):
    """行って戻した誤差で補正し、細かい渦がぼけないようにする"""
    f = advect(q, u, v, w, dt)
    b = advect(f, u, v, w, -dt)
    return np.clip(f + 0.5 * (q - b), 0, q.max())


class Fluid:
    def __init__(self, n):
        self.n = n
        self.u, self.v, self.w = (np.zeros((n, n, n), np.float32) for _ in range(3))
        k = [fft.fftfreq(n).astype(np.float32) * 2 * np.pi] * 2 + [fft.rfftfreq(n).astype(np.float32) * 2 * np.pi]
        self.k = np.meshgrid(*k, indexing='ij', sparse=True)
        self.k2 = self.k[0] ** 2 + self.k[1] ** 2 + self.k[2] ** 2
        self.k2[0, 0, 0] = 1

    def project(self, swell=None):
        """流れの発散を swell だけ残して抜く（周波数の世界で計算）。swell はガスがふくらむ速さ"""
        a = [fft.rfftn(c, workers=4) for c in (self.u, self.v, self.w)]
        d = sum(k * c for k, c in zip(self.k, a))
        if swell is not None:
            d = d + 1j * fft.rfftn(swell, workers=4)
        d /= self.k2
        self.u, self.v, self.w = (fft.irfftn(c - k * d, s=(self.n,) * 3, workers=4).astype(np.float32) for k, c in zip(self.k, a))

    def curl(self, eps):
        """渦を強めて、もくもくした輪郭を保つ"""
        g = lambda f, ax: (np.roll(f, -1, ax) - np.roll(f, 1, ax)) * 0.5
        wx, wy, wz = g(self.w, 1) - g(self.v, 2), g(self.u, 2) - g(self.w, 0), g(self.v, 0) - g(self.u, 1)
        m = np.sqrt(wx * wx + wy * wy + wz * wz)
        nx, ny, nz = g(m, 0), g(m, 1), g(m, 2)
        L = np.sqrt(nx * nx + ny * ny + nz * nz) + 1e-5
        nx, ny, nz = nx / L, ny / L, nz / L
        self.u += eps * (ny * wz - nz * wy)
        self.v += eps * (nz * wx - nx * wz)
        self.w += eps * (nx * wy - ny * wx)

    def move(self, dt):
        u, v, w = self.u, self.v, self.w
        self.u, self.v, self.w = (advect(c, u, v, w, dt) for c in (u, v, w))


def light(d, sigma):
    """6 方向それぞれの、光の届きぐあい。何度も散った光は、弱く深くまで届く"""
    out = []
    for ax, rev in ((0, True), (0, False), (2, True), (2, False), (1, True), (1, False)):
        q = np.flip(d, ax) if rev else d
        t = np.cumsum(q, ax) * sigma
        t = np.flip(t, ax) if rev else t
        out.append(0.56 * np.exp(-t) + 0.28 * np.exp(-0.4 * t) + 0.16 * np.exp(-0.13 * t))
    return out


def render(d, heat, size, sigma, depth=0.55):
    """手前（y の小さい側）から見た絵。縦は上が z の大きい側。depth は光の弱まりやすさ"""
    a = 1 - np.exp(-d * sigma)
    seen = np.exp(-(np.cumsum(d, 1) - d) * sigma)
    k = a * seen
    alpha = k.sum(1)
    ch = [(k * L).sum(1) / np.maximum(alpha, 1e-3) for L in light(d, sigma * depth)]
    e = (heat * seen).sum(1) if heat is not None else np.zeros_like(alpha)
    img = np.stack([*ch, np.clip(alpha, 0, 1), 1 - np.exp(-e)], -1)
    img = np.flip(img.transpose(1, 0, 2), 0)
    f = size / img.shape[0]
    return np.clip(np.stack([zoom(img[..., c], f, order=1) for c in range(8)], -1), 0, 1)


def pack(frames, cols, name, quality=86):
    rows = len(frames) // cols
    s = frames[0].shape
    sheet = np.zeros((rows * s[0], cols * s[1], 8), np.float32)
    for i, f in enumerate(frames):
        # となりのコマがにじまないよう、縁は透明にする
        m = np.minimum(np.minimum(np.arange(s[0]), np.arange(s[0])[::-1])[:, None], np.minimum(np.arange(s[1]), np.arange(s[1])[::-1])[None])
        f = f.copy()
        # 透明な所にも、まわりの明るさを広げておく（縮めて描くときに縁が黒ずまないように）
        w = f[..., 6] + 1e-4
        for c in range(6):
            f[..., c] += (gaussian_filter(f[..., c] * w, 5) / gaussian_filter(w, 5) - f[..., c]) * np.clip(1 - f[..., 6] * 8, 0, 1)
        f[..., 6:] *= np.clip((m - 1) / 6, 0, 1)[..., None]
        sheet[(i // cols) * s[0]:(i // cols + 1) * s[0], (i % cols) * s[1]:(i % cols + 1) * s[1]] = f
    # 暗い所の段差を減らすため、光は平方根で入れる
    sheet[..., :6] = np.sqrt(sheet[..., :6])
    to8 = lambda a: (np.clip(a, 0, 1) * 255 + 0.5).astype(np.uint8)
    for tag, idx in (('a', [0, 1, 2, 6]), ('b', [3, 4, 5, 7])):
        Image.fromarray(to8(sheet[..., idx])).save(OUT / f'{name}-{tag}.webp', quality=quality, alpha_quality=90, method=6, exact=True)


def puff(seed, n=120, count=64):
    """1 つの塊がほどけていくようすを計算し、コマごとの（濃さ, 炎）を返す"""
    fire = KIND == 'fire'
    r = np.random.default_rng(seed)
    f = Fluid(n)
    d, heat = np.zeros((n, n, n), np.float32), np.zeros((n, n, n), np.float32)
    x, y, z = np.meshgrid(*[np.arange(n, dtype=np.float32)] * 3, indexing='ij')
    # 大きさの違う玉を寄せ集めて、輪郭がきれいな丸にならないようにする
    blob = np.zeros((n, n, n), np.float32)
    c0 = np.array([n / 2, n / 2, n * 0.42])
    for _ in range(16):
        o = np.clip(r.normal(0, 1, 3), -1.5, 1.5) * n * np.array([0.034, 0.034, 0.028])
        rad = n * r.uniform(0.032, 0.062)
        q = np.sqrt((x - c0[0] - o[0]) ** 2 + (y - c0[1] - o[1]) ** 2 + (z - c0[2] - o[2]) ** 2)
        blob = np.maximum(blob, np.clip((rad - q) / 2 + 0.5, 0, 1))
    noise = sum(gaussian_filter(r.normal(0, 1, (n, n, n)).astype(np.float32), s, mode='wrap') * s ** 1.5 for s in (1.5, 3, 6))
    noise = noise / noise.std()
    # 土ぼこりをほどけさせる、わき出しの無い乱れ。2 つを少しずつ入れ替えて使う
    def swirl():
        a = [sum(gaussian_filter(r.normal(0, 1, (n, n, n)).astype(np.float32), s, mode='wrap') * s ** 2.2 for s in (3.5, 8)) for _ in range(3)]
        g = lambda q, ax: np.roll(q, -1, ax) - np.roll(q, 1, ax)
        q = np.stack([g(a[2], 1) - g(a[1], 2), g(a[0], 2) - g(a[2], 0), g(a[1], 0) - g(a[0], 1)])
        return q / q.std()
    stir = None if fire else (swirl(), swirl())
    dx, dy, dz = x - c0[0], y - c0[1], z - c0[2]
    dist = np.sqrt(dx * dx + dy * dy + dz * dz) + 1
    for i in range(count):
        if i < (4 if fire else 3):
            k = blob * np.clip(0.75 + 0.35 * noise, 0, 1.6)
            d = np.maximum(d, k * (1.0 if fire else 0.75))
            heat = np.maximum(heat, k * (1.35 if fire else 0.12))
            push = (2.0 if fire else 1.5) * np.clip(1 + 0.5 * noise, 0.15, 2.6) * blob
            f.u += push * dx / dist
            f.v += push * dy / dist
            f.w += push * (dz / dist + (0.3 if fire else 0.2))
        for _ in range(2):
            f.w += 0.5 * heat * 0.24
            # 全体が昇るぶんは引いて、枠の中に置いたまま形だけ変える（昇る動きはゲームで付ける）
            f.w -= (f.w * d).sum() / max(d.sum(), 1) * 0.6
            f.curl(0.34 if i < 40 else 0.24)
            # 熱いガスは、はじめに一気にふくらむ。ところどころ強くして、こぶを作る
            rate = (0.44 if fire else 0.36) * np.exp(-i / 8)
            f.project(np.clip(d * 1.6, 0, 1) * rate * np.clip(1 + 0.5 * noise, 0.1, 2.5) if rate > 0.004 else None)
            f.move(0.5)
            flow = (f.u, f.v, f.w)
            if stir:
                q = (stir[0] * np.cos(i * 0.09) + stir[1] * np.sin(i * 0.09)) * 0.42 * min(1, i / 8)
                flow = tuple((c + e).astype(np.float32) for c, e in zip(flow, q))
            d = sharp(d, *flow, 0.5)
            heat = sharp(heat, *flow, 0.5)
            heat *= 0.972 if fire else 0.9
            slow = 0.99 if i < 8 else 0.968
            f.u *= slow
            f.v *= slow
            f.w *= slow
        d *= {'fire': 0.994, 'dust': 0.974, 'smoke': 0.986}[KIND]
        # 格子 1 目ぶんの細かい縞は計算のくせなので、描く前にならす
        yield gaussian_filter(d, 0.6), gaussian_filter(np.clip(heat - 0.22, 0, None) ** 1.6 * 0.5, 0.75) if fire else None


def sequence():
    """8 × 8 コマの連番"""
    fire = KIND == 'fire'
    pack([render(d, heat, 128, 0.16 if fire else 0.085) for d, heat in puff(4 if fire else 9)], 8, KIND)


def smoke():
    """軌跡の煙。横に形の違う 4 個、縦にほどけていく 4 段。1 段ごとに枠いっぱいの大きさにそろえる"""
    stages = {7: 0.13, 20: 0.12, 38: 0.12, 63: 0.13}
    frames = [[] for _ in stages]
    for seed in (21, 22, 23, 24):
        for i, (d, _) in enumerate(puff(seed, 144)):
            if i not in stages:
                continue
            img = render(d, None, 432, stages[i])
            a = img[..., 6]
            y, x = np.mgrid[0:432, 0:432]
            cy, cx = (a * y).sum() / a.sum(), (a * x).sum() / a.sum()
            far = np.hypot(y - cy, x - cx)
            # 濃さの 98.5% が入る円を、枠の 9 割に合わせる
            order = np.argsort(far, axis=None)
            reach = far.flat[order[np.searchsorted(np.cumsum(a.flat[order]), a.sum() * 0.985)]] / 0.9
            v, u = np.mgrid[0:256, 0:256] / 255 * 2 - 1
            f = np.stack([map_coordinates(img[..., c], [cy + v * reach, cx + u * reach], order=1, mode='constant') for c in range(8)], -1)
            # 重ねたときに切り絵に見えないよう、外側へ向けてうすく溶かす
            k = np.clip((np.hypot(u, v) - 0.42) / 0.55, 0, 1)
            f[..., 6] *= 1 - k * k * (3 - 2 * k)
            frames[list(stages).index(i)].append(f)
            print(seed, i, round(reach), flush=True)
    pack([f for row in frames for f in row], 4, 'smoke', 88)


def cloud():
    """積雲。平らな底と、もくもくした頭。形の違う 8 個"""
    frames = []
    for seed in range(8):
        r = np.random.default_rng(100 + seed)
        X, Y, Z = 256, 128, 128
        x, y, z = np.meshgrid(np.arange(X, dtype=np.float32), np.arange(Y, dtype=np.float32), np.arange(Z, dtype=np.float32), indexing='ij')
        base = 22
        f = np.full((X, Y, Z), -99, np.float32)
        towers = [(X * r.uniform(0.28, 0.72), Y * r.uniform(0.4, 0.6), r.uniform(20, 34)) for _ in range(int(r.integers(2, 5)))]
        for tx, ty, tr in towers:
            for _ in range(34):
                h = r.uniform(0, 1) ** 1.4
                spread = 1.7 - 1.1 * h
                bx, by = tx + r.normal(0, tr * 0.75 * spread), ty + r.normal(0, tr * 0.5 * spread)
                bz = base + 4 + h * tr * 1.75
                br = tr * r.uniform(0.26, 0.6) * (1.1 - 0.45 * h)
                if bx - br < 14 or bx + br > X - 14 or by - br < 6 or by + br > Y - 6:
                    continue
                f = np.maximum(f, br - np.sqrt((x - bx) ** 2 + (y - by) ** 2 + ((z - bz) * 1.12) ** 2))
        # 大小のこぶで輪郭を崩す（小さいほど弱く）
        for s, a in ((9, 7.0), (4.5, 4.2), (2.2, 2.4), (1.1, 1.3)):
            g = gaussian_filter(r.normal(0, 1, (X, Y, Z)).astype(np.float32), s, mode='wrap')
            f += (np.abs(g / g.std()) * -1 + 0.8) * a * 0.75
        # 底は平らだが、まっすぐな線に見えないようにゆるく波打たせ、うすくほどけさせる
        sag = sum(a * g / g.std() for s, a in ((20, 3.4), (7, 2.6), (3, 1.2)) for g in [gaussian_filter(r.normal(0, 1, (X, Y)), s)])
        d = np.clip(f / 5, 0, 1) * np.clip((z - base - sag[..., None]) / 11 + 0.3, 0, 1) * np.clip((Z - 4 - z) / 8, 0, 1)
        d = gaussian_filter(d, 0.6).astype(np.float32)
        img = render(d, None, 128, 0.14, 0.9)
        frames.append(np.stack([zoom(img[..., c], 2, order=1) for c in range(8)], -1))
    # 2 列 × 4 行、1 個 512 × 256
    pack(frames, 2, 'cloud', 90)


{'cloud': cloud, 'smoke': smoke}.get(KIND, sequence)()
