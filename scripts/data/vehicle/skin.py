"""塗りの共通の道具。UV の 1 画素ごとに、機体のどこ（位置・法線・材質）かを求め、色・粗さ・金属・高さを描いて画像にする。"""
import math

import numba as nb
import numpy as np
from PIL import Image, ImageDraw, ImageFont
from scipy import ndimage

PI = math.pi


@nb.njit(cache=True)
def _raster(uv, size, tri, bary):
    for t in range(uv.shape[0]):
        x0, y0, x1, y1, x2, y2 = uv[t, 0, 0], uv[t, 0, 1], uv[t, 1, 0], uv[t, 1, 1], uv[t, 2, 0], uv[t, 2, 1]
        d = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2)
        if abs(d) < 1e-12:
            continue
        for y in range(max(0, int(min(y0, y1, y2) - 1)), min(size - 1, int(max(y0, y1, y2) + 1)) + 1):
            for x in range(max(0, int(min(x0, x1, x2) - 1)), min(size - 1, int(max(x0, x1, x2) + 1)) + 1):
                px, py = x + 0.5, y + 0.5
                a = ((y1 - y2) * (px - x2) + (x2 - x1) * (py - y2)) / d
                b = ((y2 - y0) * (px - x2) + (x0 - x2) * (py - y2)) / d
                c = 1 - a - b
                m = min(a, b, c)
                # 縁の画素も拾う。はみ出しの少ない三角形を優先する
                e = m * math.sqrt(abs(d)) * 0.5
                if e > -0.9 and (tri[y, x] < 0 or e > bary[y, x, 2]):
                    tri[y, x] = t
                    bary[y, x, 0], bary[y, x, 1], bary[y, x, 2] = a, b, e


@nb.njit(cache=True)
def _hash(x, y, z):
    h = (x * 374761393 + y * 668265263 + z * 2147483647) & 0xFFFFFFFF
    h = ((h ^ (h >> 13)) * 1274126177) & 0xFFFFFFFF
    return ((h ^ (h >> 16)) & 0xFFFFFF) / 0xFFFFFF


@nb.njit(cache=True, parallel=True)
def _fbm(p, octaves, gain):
    out = np.zeros(p.shape[0], np.float32)
    for i in nb.prange(p.shape[0]):
        a, s, tot = 1.0, 0.0, 0.0
        x, y, z = p[i, 0], p[i, 1], p[i, 2]
        for _ in range(octaves):
            xi, yi, zi = math.floor(x), math.floor(y), math.floor(z)
            u, v, w = x - xi, y - yi, z - zi
            u, v, w = u * u * (3 - 2 * u), v * v * (3 - 2 * v), w * w * (3 - 2 * w)
            n = 0.0
            for dx in range(2):
                for dy in range(2):
                    for dz in range(2):
                        n += _hash(int(xi) + dx, int(yi) + dy, int(zi) + dz) * (u if dx else 1 - u) * (v if dy else 1 - v) * (w if dz else 1 - w)
            s += a * (n * 2 - 1)
            tot += a
            a *= gain
            x, y, z = x * 2.03 + 17.1, y * 2.03 + 5.3, z * 2.03 + 9.7
        out[i] = s / tot
    return out


def lin(c):
    """'#rrggbb' を線形の色に"""
    if not isinstance(c, str):
        return np.asarray(c, np.float32)
    v = np.array([int(c[i:i + 2], 16) for i in (1, 3, 5)]) / 255
    return np.where(v <= 0.04045, v / 12.92, ((v + 0.055) / 1.055) ** 2.4).astype(np.float32)


def srgb(v):
    v = np.clip(v, 0, 1)
    return np.where(v <= 0.0031308, v * 12.92, 1.055 * np.power(np.maximum(v, 1e-9), 1 / 2.4) - 0.055)


def step(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


class Skin:
    def __init__(self, path, size):
        d = np.load(path)
        self.size, self.mats, self.flat = size, list(d['mats']), list(d['flat'])
        uv = d['uv'].copy()
        uv[..., 1] = 1 - uv[..., 1]
        uv *= size
        rich = ~np.isin(d['mat'], [self.mats.index(m) for m in self.flat])
        uv, pos, nor, mat = uv[rich], d['pos'][rich], d['nor'][rich], d['mat'][rich]
        tri = np.full((size, size), -1, np.int64)
        bary = np.zeros((size, size, 3), np.float32)
        _raster(uv, size, tri, bary)
        self.cover = tri >= 0
        t = tri[self.cover]
        b = np.clip(bary[self.cover][:, :2], -0.5, 1.5)
        w = np.stack([b[:, 0], b[:, 1], 1 - b[:, 0] - b[:, 1]], 1)
        self.P = np.einsum('nk,nkd->nd', w, pos[t]).astype(np.float32)
        n = np.einsum('nk,nkd->nd', w, nor[t])
        self.N = (n / np.maximum(np.linalg.norm(n, axis=1)[:, None], 1e-9)).astype(np.float32)
        self.M = mat[t]
        e1, e2 = pos[:, 1] - pos[:, 0], pos[:, 2] - pos[:, 0]
        a3 = np.linalg.norm(np.cross(e1, e2), axis=1)
        q1, q2 = uv[:, 1] - uv[:, 0], uv[:, 2] - uv[:, 0]
        a2 = np.abs(q1[:, 0] * q2[:, 1] - q1[:, 1] * q2[:, 0])
        self.mpt = np.median(np.sqrt(a3 / np.maximum(a2, 1e-9)))  # 1 画素の長さ [m]
        self.texel = np.sqrt(np.clip(a3 / np.maximum(a2, 1e-9), 1e-9, 1e-2))[t].astype(np.float32)
        # 粗い AO を、焼けた画素だけでならしてから広げる
        ao = d['ao'].astype(np.float32)
        c = np.asarray(Image.fromarray(self.cover.astype(np.float32)).resize(ao.shape, Image.BOX)) > 0.6
        ao = ndimage.gaussian_filter(ao * c, 0.9) / np.maximum(ndimage.gaussian_filter(c.astype(np.float32), 0.9), 1e-3)
        ao = ao[tuple(ndimage.distance_transform_edt(~c, return_distances=False, return_indices=True))]
        if ao.shape[0] != size:
            ao = np.asarray(Image.fromarray(ao).resize((size, size), Image.BICUBIC))
        self.ao = np.clip(ao[self.cover], 0, 1)
        k = len(self.P)
        self.col = np.full((k, 3), 0.5, np.float32)
        self.rough = np.full(k, 0.5, np.float32)
        self.metal = np.zeros(k, np.float32)
        self.mask = np.zeros(k, np.float32)
        self.h = np.zeros(k, np.float32)
        self.strip = {}

    @property
    def x(self):
        return self.P[:, 0]

    @property
    def y(self):
        return self.P[:, 1]

    @property
    def z(self):
        return self.P[:, 2]

    def on(self, *names):
        return np.isin(self.M, [self.mats.index(n) for n in names if n in self.mats])

    def noise(self, f, octaves=4, gain=0.5, seed=0.0, p=None):
        p = self.P if p is None else p
        return _fbm((p * np.asarray(f, np.float32) + seed).astype(np.float64), octaves, gain)

    def fill(self, sel, col, rough=0.5, metal=0.0, mask=0.0):
        """sel の所を塗る。mask は遊ぶ人の選んだ色を掛ける割合"""
        self.col[sel] = lin(col)
        self.rough[sel], self.metal[sel], self.mask[sel] = rough, metal, mask

    def over(self, w, col=None, rough=None, metal=None, mask=None):
        """w（0..1、全画素ぶん）の濃さで重ねる"""
        w = np.clip(w, 0, 1).astype(np.float32)
        if col is not None:
            # 選んだ色を掛ける割合は、明るさの重みで混ぜる（薄い汚れの下で、地の白が抜けて見えないように）
            new = lin(col)
            a, b = (1 - w) * self.col.mean(1), w * new.mean()
            self.mask[:] = (a * self.mask + b * (0 if mask is None else mask)) / np.maximum(a + b, 1e-6)
            self.col += (new - self.col) * w[:, None]
        for k, v in (('rough', rough), ('metal', metal)):
            if v is not None:
                a = getattr(self, k)
                a += (v - a) * w

    def shade(self, w):
        self.col *= np.clip(w, 0, 4)[:, None]

    def dirt(self, w, col, rough=None):
        """汚れ。地の色に掛けて暗くするので、選んだ色の上でも白く抜けない"""
        w = np.clip(w, 0, 1).astype(np.float32)
        self.col *= 1 + (lin(col) - 1) * w[:, None]
        if rough is not None:
            self.rough += (rough - self.rough) * w

    def edge(self, d, w):
        """境目からの距離 d が w より近い所を 1 にする。1 画素ぶんぼかす"""
        return np.clip((w - np.abs(d)) / self.texel + 0.5, 0, 1)

    def fill_to(self, d):
        """d < 0 の内側を 1 にする"""
        return np.clip(0.5 - d / self.texel, 0, 1)

    def groove(self, d, w=0.003, depth=0.0015, dark=0.55, where=None):
        """継ぎ目の溝。細い線は 1 画素より細くても、幅ぶんの薄さで残す"""
        k = np.clip(w / self.texel, 0, 1)
        e = np.clip((np.maximum(w, self.texel * 0.75) - np.abs(d)) / self.texel + 0.5, 0, 1) * k
        if where is not None:
            e = e * where
        self.h -= e * depth
        self.shade(1 - e * dark)
        return e

    def rivets(self, along, across, pitch=0.03, r=0.0035, where=None, depth=0.0006):
        """線に沿ったリベットの列。across = 列からの距離、along = 列に沿った位置"""
        a = (along / pitch - np.round(along / pitch)) * pitch
        d = np.hypot(a, across)
        k = np.clip((r / self.texel) ** 1.0, 0, 1)
        e = np.clip((np.maximum(r, self.texel * 0.7) - d) / self.texel + 0.5, 0, 1) * k
        if where is not None:
            e = e * where
        self.h += e * depth
        self.shade(1 - e * 0.22)

    def text(self, s, u, v, height, col, where, bold=True, rough=None, spacing=0.0):
        """文字を貼る。u（右向き）v（上向き）は文字の中心からの位置 [m]"""
        px = 96
        f = ImageFont.truetype('/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf' if bold else '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf', px)
        w = int(f.getlength(s)) + 40
        im = Image.new('L', (w, px + 40), 0)
        ImageDraw.Draw(im).text((w / 2, px / 2 + 20), s, 255, f, anchor='mm')
        a = np.asarray(im, np.float32) / 255
        k = px * 0.73 / height
        q = ndimage.map_coordinates(a, [im.size[1] / 2 - v * k, w / 2 + u * k], order=1, mode='constant') * where
        self.over(q, col, rough, 0.0, 0.0)
        return q

    def write(self, out, soft=False):
        """画像を書き出す。soft は細かい継ぎ目の無い物で、凹凸の画像を半分の大きさにする"""
        n = self.size
        # 余白は一番近い画素の値で埋める
        idx = ndimage.distance_transform_edt(~self.cover, return_distances=False, return_indices=True)
        def image(v):
            a = np.zeros((n, n) + v.shape[1:], np.float32)
            a[self.cover] = v
            return a[idx[0], idx[1]]
        ao = image(self.ao)
        base = image(self.col * (0.72 + 0.28 * self.ao[:, None]))
        rgb = srgb(base)
        mask, rough, metal = image(self.mask), image(np.clip(self.rough, 0.03, 1)), image(self.metal)
        h = image(self.h)
        s = image(self.texel)
        gx = np.where(np.roll(self.cover, -1, 1) & np.roll(self.cover, 1, 1) & self.cover, (np.roll(h, -1, 1) - np.roll(h, 1, 1)) / (2 * s), 0)
        gy = np.where(np.roll(self.cover, -1, 0) & np.roll(self.cover, 1, 0) & self.cover, (np.roll(h, -1, 0) - np.roll(h, 1, 0)) / (2 * s), 0)
        nn = np.stack([-gx, -gy, np.ones_like(gx)], -1)
        nn /= np.linalg.norm(nn, axis=-1, keepdims=True)
        # 1 色で塗る部品の色を下の帯に並べる
        b = n // 64
        for i, m in enumerate(self.flat):
            c, r, me, k = self.strip[m]
            y, x = slice(n - b, n), slice(i * b, (i + 1) * b)
            rgb[y, x], mask[y, x], rough[y, x], metal[y, x], ao[y, x], nn[y, x] = srgb(lin(c)), k, r, me, 0.8, (0, 0, 1)
        to8 = lambda a: np.round(np.clip(a, 0, 1) * 255).astype(np.uint8)
        full = Image.fromarray(to8(np.dstack([rgb, mask])), 'RGBA')
        full.save(f'{out}-base.webp', quality=76, method=6, alpha_quality=100, exact=True)
        half = lambda im, on: im.resize((n // 2, n // 2), Image.BOX) if on else im
        half(Image.fromarray(to8(np.dstack([ao, rough, metal])), 'RGB'), n > 1024).save(f'{out}-orm.webp', quality=74, method=6)
        half(Image.fromarray(to8(nn * 0.5 + 0.5), 'RGB'), soft).save(f'{out}-normal.jpg', quality=80, subsampling=0, optimize=True)
        # 低の設定用。陰影（AO）も色に焼き込んだ軽い 1 枚
        lite = to8(np.dstack([srgb(base * (0.45 + 0.55 * ao[..., None])), mask]))
        for i, m in enumerate(self.flat):
            lite[n - b:n, i * b:(i + 1) * b, :3] = to8(srgb(lin(self.strip[m][0])))
        # 色と割合は別々に縮める（一緒に縮めると、割合が 0 の所の色が黒くなる）
        small = [Image.fromarray(a).resize((512, 512), Image.BOX) for a in (lite[..., :3].copy(), lite[..., 3].copy())]
        Image.merge('RGBA', (*small[0].split(), small[1])).save(f'{out}-lite.webp', quality=74, method=6, alpha_quality=90, exact=True)
