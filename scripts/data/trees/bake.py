"""木を組み立てて、いろいろな向きから見た絵を Cycles で焼く（Blender 4.2）。

使い方: blender -b -P bake.py -- views|look <素材のフォルダ> <出力フォルダ> [木の番号,...]

太陽の向きは固定なので、日なた・日かげ・葉の透けまで焼き込む。1 枚の木について
  sun = 太陽だけで照らした色、sky = 空だけで照らした色、alpha、depth（中心からの奥行き）
を別々に書き出し、atlas.py が 1 枚の大きな絵に並べる。

手順は bake.py（views）と mesh.py → atlas.py。素材のフォルダには Poly Haven（CC0）の tree_small_02・island_tree_01・
fir_tree_01・pine_tree_01 を、<名前>/<名前>.blend と <名前>/textures/*_1k.png の形で置く（使うのは葉と小枝だけ。幹と枝ぶりはここで作る）。

木は「単位の球」に収まるよう縦横に縮めて焼く（平行投影と、まっすぐな光の影は、縮めても正しいまま）。
ゲーム側は高さと樹冠の半径に合わせて引き伸ばす。
"""
import json
import math
import os
import sys

import bpy
import numpy as np
from mathutils import Matrix, Vector

ARGS = sys.argv[sys.argv.index('--') + 1:]
SRC = ARGS[1] if __name__ == '__main__' else ARGS[0]
GRID = 8  # 半球の向きを 8 × 8 に分ける
SIZE = 256
FIT = 1.04  # 絵の端の余白
# 2026-09-23 14:45（日本時間）の太陽。Blender は x = 東、y = 北、z = 上
ALT, AZ = math.radians(32.5), math.radians(242.1)
SUN = np.array([math.sin(AZ) * math.cos(ALT), math.cos(AZ) * math.cos(ALT), math.sin(ALT)])

# h = 高さ [m]、r = 樹冠の半径 [m]、base = 葉の始まる高さの割合。kind で組み立て方が変わる
# fine = 葉の小枝の大きさの倍率、tall = 単位の球の中で縦に使う割合（平たい木や箱形は小さくして、球に収める）
TREES = [
    dict(name='kusu', kind='dome', seed=11, h=15, r=4.6, base=0.15, leaf='island', color=(0.96, 1.0, 0.95)),
    dict(name='kashi', kind='oval', seed=23, h=15, r=3.5, base=0.1, leaf='island', color=(0.9, 1.0, 0.95)),
    dict(name='konara', kind='open', seed=37, h=15.5, r=4.1, base=0.24, leaf='small', color=(1.05, 1.0, 0.9)),
    dict(name='keyaki', kind='fan', seed=41, h=15.5, r=4.7, base=0.24, leaf='small', color=(1.0, 1.0, 0.95), fine=0.85),
    dict(name='sakura', kind='umbrella', seed=59, h=9, r=4.6, base=0.2, leaf='small', color=(1.08, 1.0, 0.95), tall=0.8),
    dict(name='icho', kind='leader', seed=61, h=13, r=2.9, base=0.16, leaf='small', color=(1.0, 1.0, 0.9), fine=0.85),
    dict(name='matsu', kind='pine', seed=67, h=15, r=3.4, base=0.42, leaf='pine', color=(1, 1, 1)),
    dict(name='sugi', kind='cedar', seed=71, h=18, r=2.9, base=0.12, leaf='fir', color=(1, 1, 1)),
    dict(name='hinoki', kind='cypress', seed=73, h=16, r=3.0, base=0.06, leaf='fir', color=(1, 1, 1), fine=0.7),
    dict(name='take', kind='bamboo', seed=79, h=12, r=3.4, base=0.2, leaf='small', color=(1.05, 1.0, 0.85), fine=0.75),
    dict(name='yabu', kind='mantle', seed=89, h=12, r=3.7, base=0.0, leaf='island', color=(0.98, 1.0, 0.92)),
    dict(name='kabu', kind='stems', seed=83, h=3.4, r=1.75, base=0.04, leaf='island', color=(0.95, 1.0, 0.95), fine=0.6),
    dict(name='karikomi', kind='box', seed=97, h=1.7, r=1.45, base=0.0, leaf='island', color=(0.95, 1.0, 0.95), fine=0.42, tall=0.62),
    dict(name='mori', kind='grove', seed=101, h=17, r=12, base=0.1, leaf='small', color=(1, 1, 1), fine=1.35, tall=0.66),
    dict(name='mori-sugi', kind='grove', seed=103, h=19, r=11, base=0.1, leaf='fir', color=(1, 1, 1), fine=1.2, tall=0.66),
]
LEAF = {
    'small': ('tree_small_02', ['tree_small_02_leaves_a_LOD0', 'tree_small_02_leaves_b_LOD0', 'tree_small_02_leaves_c_LOD0'], 'tree_small_02_leaves', 0.34),
    'island': ('island_tree_01', ['island_tree_01_leaves_a_LOD0', 'island_tree_01_leaves_b_LOD0', 'island_tree_01_leaves_c_LOD0'], 'island_tree_01_leaves', 0.24),
    'fir': ('fir_tree_01', ['fir_tree_01_twig_main_a_LOD1', 'fir_tree_01_twig_main_b_LOD1', 'fir_tree_01_twig_main_c_LOD1', 'fir_tree_01_twig_tip_d_LOD1'], 'fir_tree_01_twig', 2.0),
    'pine': ('pine_tree_01', ['pine_tree_01_twig_a_LOD1', 'pine_tree_01_twig_b_LOD1', 'pine_tree_01_twig_c_LOD1', 'pine_tree_01_twig_e_LOD1'], 'pine_tree_01_twig', 1.0),
}
# 葉の色（線形）。写真の葉の色を、日本の夏の終わりの木に合わせる
TINT = {'small': (0.066, 0.102, 0.024), 'island': (0.050, 0.084, 0.020), 'fir': (0.032, 0.052, 0.020), 'pine': (0.046, 0.066, 0.024)}


def fib(n, rng, jitter=0.25):
    i = np.arange(n) + 0.5
    z = 1 - 2 * i / n
    a = math.pi * (1 + 5 ** 0.5) * i + rng.random() * 6.28
    d = np.stack([np.cos(a) * np.sqrt(1 - z * z), np.sin(a) * np.sqrt(1 - z * z), z], 1) + rng.normal(0, jitter, (n, 3))
    return d / np.linalg.norm(d, axis=1, keepdims=True)


def wobble(rng, f, n=7):
    """向きや場所で、なめらかに変わるむら（およそ -1..1）"""
    w, p = rng.normal(0, f, (n, 3)), rng.random(n) * 6.28
    return lambda d: float(np.cos(w @ np.asarray(d, float) + p).mean() * 1.8)


def plume(out, limbs, p0, p1, r0, r1, rng, sag=0.0, flat=0.8, dense=1.0):
    """枝先へ向かって細くなる葉の房。大きさのそろわない小さなかたまりを、枝に沿って並べる"""
    p0, p1 = np.array(p0, float), np.array(p1, float)
    span = np.linalg.norm(p1 - p0)
    n = max(2, int(span / (0.8 * (r0 + r1) / 2)) + 1)
    bend = rng.normal(0, 0.07 * span, 3)
    at = lambda u: p0 + (p1 - p0) * u + bend * math.sin(u * math.pi) - np.array([0, 0, sag * span * u * u])
    for u in np.linspace(0, 1, n):
        r = (r0 + (r1 - r0) * u) * math.exp(rng.normal(0, 0.24))
        out.append((*(at(u) + rng.normal(0, 0.28 * r, 3)), *(r * rng.uniform(0.75, 1.35, 2)), r * flat * rng.uniform(0.75, 1.25), dense))
    limbs.append([(*at(0), 0.012 + 0.011 * span), (*at(0.5), 0.01 + 0.006 * span), (*at(1), 0.006)])


def broadleaf(t, rng, out, limbs, foot=(0, 0, 0)):
    """広葉樹。枝の出方と、枝先の房の細さ・垂れ方・すき間で、種類ごとの姿を作る"""
    H, R, base, kind = t['h'], t['r'], t['base'], t['kind']
    foot = np.array(foot, float)
    mid = foot + [0, 0, H * (1 + base) / 2]
    half = np.array([R, R, H * (1 - base) / 2])
    lean = rng.normal(0, 0.05 * R, 2)
    fork = foot + [*lean, H * (base + (0.12 if kind != 'mantle' else 0.3))]
    limbs.append([(*foot, 0.03 * R + 0.08), (*((foot + fork) / 2 + rng.normal(0, 0.06, 3)), 0.028 * R + 0.05), (*fork, 0.024 * R + 0.04)])
    rough = wobble(rng, 2.4)
    if kind == 'leader':
        # イチョウ・ユリノキ：1 本の幹から、斜め上へ短い枝が何段も出る縦長の形
        top = foot + [*(lean * 0.6), H * 0.97]
        limbs.append([(*fork, 0.022 * R + 0.04), (*((fork + top) / 2), 0.05), (*top, 0.012)])
        a = rng.random() * 6.28
        for z in np.linspace(base, 0.95, 46):
            k = (z - base) / (1 - base)
            a += 2.4 + rng.normal(0, 0.3)
            d = np.array([math.cos(a), math.sin(a), 0])
            l = R * (0.55 + 1.5 * k) ** 0.8 * (1 - k ** 2.6) * (1 + 0.22 * rough(d + [0, 0, k * 2])) * rng.uniform(0.72, 1.08)
            p = foot + [*(lean * 0.6), z * H]
            plume(out, limbs, p + d * l * 0.25, p + d * max(l - 0.25, 0.3) + [0, 0, l * 0.42], 0.17 * R, 0.1 * R, rng, 0.05, 0.85, 0.85)
        out.append((*(top - [0, 0, 0.4]), 0.3, 0.3, 0.6, 0.9))
        return
    if kind == 'umbrella':
        # サクラ：低い所で分かれた太い枝が横へ張り、平たい房が段になる。段のあいだはすいている
        for i in range(11):
            a = i * 2.4 + rng.normal(0, 0.25)
            up = rng.uniform(0.12, 0.95)
            l = R * math.sqrt(1 - (0.75 * up) ** 2) * (1 + 0.2 * rough([math.cos(a), math.sin(a), up])) * rng.uniform(0.85, 1.05)
            tip = foot + [math.cos(a) * l, math.sin(a) * l, H * (base + 0.2 + (0.74 - base) * up)]
            mid_ = fork + (tip - fork) * 0.5 + [0, 0, 0.09 * H]
            limbs.append([(*fork, 0.02 * R + 0.03), (*mid_, 0.014 * R + 0.02), (*tip, 0.02)])
            for _ in range(9):
                u = rng.uniform(0.35, 1.0)
                q = (mid_ + (tip - mid_) * (u * 2 - 1)) if u > 0.5 else fork + (mid_ - fork) * u * 2
                b = a + rng.normal(0, 0.85)
                w = R * rng.uniform(0.16, 0.36)
                plume(out, limbs, q, q + [math.cos(b) * w, math.sin(b) * w, rng.uniform(0.0, 0.16) * R], 0.15 * R, 0.085 * R, rng, 0.2, 0.5, 0.8)
        return
    # 枝先の数、房の太さ（根もと、先）、房が始まる場所、垂れ、平たさ、葉の濃さ、輪郭の乱れ
    n, r0, r1, start, sag, flat, dense, uneven = dict(
        dome=(64, 0.23, 0.13, 0.62, 0.1, 0.85, 1.0, 0.2),
        oval=(78, 0.2, 0.13, 0.55, 0.0, 1.1, 1.0, 0.14),
        open=(58, 0.2, 0.1, 0.62, 0.08, 0.8, 0.8, 0.26),
        fan=(120, 0.13, 0.07, 0.42, 0.1, 0.9, 0.8, 0.16),
        mantle=(84, 0.24, 0.13, 0.6, 0.3, 1.0, 1.0, 0.24),
    )[kind]
    # 太い枝の先を中心に、枝先をいくつかのまとまりに分ける（まとまりのあいだに影とすき間ができる）
    boughs = fib(dict(dome=11, oval=12, open=8, fan=15, mantle=12)[kind], rng, 0.22)
    for d in fib(n, rng, 0.12):
        if kind == 'fan':
            d = d * [1, 1, 0.8] + [0, 0, 0.3]
            d /= np.linalg.norm(d)
        near = boughs[np.argmax(boughs @ d)]
        pull = dict(dome=0.32, oval=0.2, open=0.62, fan=0.25, mantle=0.25)[kind]
        d = d * (1 - pull) + near * pull
        d /= np.linalg.norm(d)
        gap = 1 - (near @ d)
        e = (1 + uneven * rough(d) - dict(dome=0.9, oval=0.5, open=1.3, fan=0.5, mantle=0.4)[kind] * gap) * rng.uniform(0.86, 1.04)
        wide = np.array([1.0, 1.0, 1.0])
        if kind == 'fan':
            # ケヤキ：下がすぼまり、上へいくほど広い扇の形
            wide[:2] = 0.36 + 0.64 * np.clip(d[2] + 0.62, 0, 1)
        elif kind != 'mantle':
            wide[:2] = 0.82 + 0.18 * np.clip(d[2] + 0.9, 0, 1)
        tip = mid + [*lean, 0] + d * wide * (half - r1 * R) * e
        root = fork + (tip - fork) * start + [0, 0, 0.04 * H * (1 - abs(d[2]))]
        if kind == 'mantle':
            root = np.array([*(foot[:2] + (tip - foot)[:2] * 0.55), max(tip[2] + 0.12 * H, 0.1 * H)])
            tip[2] = max(tip[2], 0.25)
        f = R * math.exp(rng.normal(0, 0.18))
        plume(out, limbs, root, tip, r0 * f, r1 * f, rng, sag, flat, dense)
    for d in boughs:
        tip = mid + d * half * 0.6
        limbs.append([(*fork, 0.02 * R + 0.03), (*(fork * 0.5 + tip * 0.5 + [0, 0, 0.03 * H]), 0.013 * R + 0.02), (*tip, 0.02)])


def conifer(t, rng, out, limbs, foot=(0, 0), coarse=1.0):
    """杉は細長い円すいで、枝先のかたまりが段々になる。ヒノキは丸みのある円すいで、枝先が細かく垂れる"""
    H, R, base, fluffy = t['h'], t['r'], t['base'], t['kind'] == 'cypress'
    foot = np.array([*foot, 0.0])
    tilt = np.array([*rng.normal(0, 0.012, 2), 1.0])
    limbs.append([(*(foot + tilt * z), 0.2 * (1 - 0.92 * z / H) + 0.01) for z in np.linspace(0, H * 0.985, 10)])
    rough = wobble(rng, 2.0)
    z, a = H * base, rng.random() * 6.28
    while z < H * 0.97:
        k = (z / H - base) / (1 - base)
        if fluffy:
            ring = R * min(1.0, 0.7 + 1.6 * k) * (1 - k ** 1.9) ** 0.95
            s = 0.24 * R * (1.05 - 0.55 * k) * rng.uniform(0.8, 1.2) * coarse
        else:
            ring = R * min(1.0, 0.55 + 2.2 * k) * (1 - k) ** 0.72
            s = 0.27 * R * (1.12 - 0.7 * k) * rng.uniform(0.75, 1.25) * coarse
        for _ in range(max(3, int((9.5 if fluffy else 8.0) / coarse * (1 - k) + 2))):
            a += 2.4 + rng.normal(0, 0.3)
            d = np.array([math.cos(a), math.sin(a), 0])
            l = max(0.02, ring - s * 0.6) * (1 + 0.2 * rough(d * 1.2 + [0, 0, k * 5])) * rng.uniform(0.6, 1.16)
            p = foot + tilt * z + d * l + [0, 0, (-0.22 if fluffy else 0.05) * l + rng.normal(0, 0.12)]
            out.append((*p, s * rng.uniform(0.8, 1.25), s * rng.uniform(0.8, 1.25), s * (0.95 if fluffy else 0.7), 1.0))
            limbs.append([(*(foot + tilt * z), 0.03 * (1.1 - k)), (*((foot + tilt * z + p) / 2 + [0, 0, 0.04 * l]), 0.02 * (1.1 - k)), (*p, 0.008)])
        z += s * (0.75 if fluffy else 0.95)
    out.append((*(foot + tilt * H * 0.965), 0.13 * coarse, 0.13 * coarse, 0.5, 1.0))


def lumps(t, rng):
    """樹冠を作る葉のかたまり（中心 x, y, z、半径 x, y, z、葉の濃さ）と、枝の骨組み"""
    H, R, base = t['h'], t['r'], t['base']
    out, limbs = [], []
    if t['kind'] in ('dome', 'oval', 'open', 'fan', 'umbrella', 'leader', 'mantle'):
        broadleaf(t, rng, out, limbs)
    elif t['kind'] == 'grove':
        # 遠くで使う、数本をまとめた林。高さも太さもそろえない
        spots = [(0.0, 0.0)]
        for _ in range(4000):
            p = rng.uniform(-1, 1, 2) * R * 0.74
            if np.hypot(*p) < R * 0.74 and min(np.hypot(p[0] - q[0], p[1] - q[1]) for q in spots) > (4.1 if t['leaf'] == 'fir' else 5.3):
                spots.append(tuple(p))
        for i, p in enumerate(spots):
            edge = np.hypot(*p) / R
            h = H * rng.uniform(0.72, 1.0) * (1 - 0.18 * edge)
            if t['leaf'] == 'fir':
                conifer(dict(h=h, r=rng.uniform(2.5, 3.3), base=0.15, kind='cedar' if rng.random() < 0.7 else 'cypress'), rng, out, limbs, p, 1.6)
            else:
                kind = ('dome', 'open', 'oval', 'dome', 'fan')[i % 5]
                broadleaf(dict(h=h, r=rng.uniform(3.6, 4.9), base=0.12, kind=kind), rng, out, limbs, (*p, 0))
    elif t['kind'] == 'bamboo':
        # 竹やぶ：何本もの稈の先が、羽のようにしなって垂れる
        for i in range(24):
            a, w = i * 2.4 + rng.normal(0, 0.3), R * 0.72 * math.sqrt((i + 0.5) / 24)
            foot = np.array([math.cos(a) * w, math.sin(a) * w, 0])
            h = H * rng.uniform(0.72, 0.98) * (1 - 0.12 * (w / R) ** 2)
            b = a + rng.normal(0, 0.9)
            out_ = np.array([math.cos(b), math.sin(b), 0])
            bow = foot + [0, 0, h * 0.82] + out_ * R * 0.08
            tip = foot + [0, 0, h * rng.uniform(0.9, 1.0)] + out_ * R * rng.uniform(0.22, 0.4)
            limbs.append([(*foot, 0.05), (*bow, 0.035), (*tip, 0.01)])
            plume(out, limbs, bow, tip, 0.15 * R, 0.06 * R, rng, 0.25, 0.9, 0.75)
            for z in np.linspace(base + 0.12, 0.85, 7):
                c = rng.random() * 6.28
                q = foot + (bow - foot) * (z / 0.82 if z < 0.82 else 1)
                plume(out, limbs, q, q + [math.cos(c) * R * 0.2, math.sin(c) * R * 0.2, -0.02 * H], 0.13 * R, 0.07 * R, rng, 0.35, 0.8, 0.7)
    elif t['kind'] == 'stems':
        # 株立ち：地面から何本も立ち上がり、高さがそろわない
        for i in range(13):
            a, w = i * 2.4 + rng.normal(0, 0.4), R * math.sqrt((i + 0.3) / 13)
            h = H * rng.uniform(0.55, 1.0) * (1 - 0.35 * (w / R) ** 2)
            tip = np.array([math.cos(a) * w, math.sin(a) * w, h - 0.12 * R])
            foot = np.array([math.cos(a) * w * 0.25, math.sin(a) * w * 0.25, 0])
            for u in (0.3, 0.55, 0.8):
                b = a + rng.normal(0, 1.2)
                q = foot + (tip - foot) * u
                plume(out, limbs, q, q + np.array([math.cos(b), math.sin(b), 0.35]) * R * rng.uniform(0.15, 0.36), 0.2 * R, 0.1 * R, rng, 0.1, 0.8, 0.9)
            plume(out, limbs, foot + (tip - foot) * 0.6, tip, 0.2 * R, 0.09 * R, rng, 0.05, 1.0, 0.9)
            limbs.append([(*foot, 0.022), (*tip, 0.008)])
    elif t['kind'] == 'box':
        # 刈り込み：角の丸い箱。面はおおむね平らで、伸びた枝が少しだけはみ出す
        w = R * 0.74
        for x in np.arange(-w, w + 0.01, 0.27):
            for y in np.arange(-w * 0.86, w * 0.86 + 0.01, 0.27):
                for z in np.arange(0.18, H - 0.1, 0.27):
                    if max(abs(x) / w, abs(y) / (w * 0.86), z / H * 1.12) < 0.72:
                        continue
                    s = 0.24 * rng.uniform(0.8, 1.25)
                    out.append((x + rng.normal(0, 0.035), y + rng.normal(0, 0.035), min(z, H - 0.22) + rng.normal(0, 0.03), s, s, s, 1.0))
        for _ in range(26):
            x, y = rng.uniform(-w, w), rng.uniform(-w, w) * 0.86
            out.append((x, y, H - 0.1 + rng.uniform(0, 0.12), 0.07, 0.07, 0.12, 0.7))
        limbs.append([(0, 0, 0, 0.04), (0, 0, H * 0.7, 0.02)])
    elif t['kind'] in ('cedar', 'cypress'):
        conifer(t, rng, out, limbs)
    elif t['kind'] == 'pine':
        # 赤松：幹が少し曲がり、上のほうに雲のような葉のかたまりが段になる
        bend = rng.normal(0, 0.35, (5, 2)).cumsum(0) * 0.6
        zs = np.linspace(0, H * 0.94, 6)
        stem = np.concatenate([[[0, 0]], bend])
        at = lambda z: np.array([np.interp(z, zs, stem[:, 0]), np.interp(z, zs, stem[:, 1]), z])
        limbs.append([(*at(z), 0.21 * (1 - 0.75 * z / H)) for z in np.linspace(0, H * 0.95, 14)])
        z = H * base
        a = rng.random() * 6.28
        while z < H * 0.985:
            k = (z / H - base) / (1 - base)
            reach = R * (0.75 + 0.5 * k) * (1 - k ** 2.4) + 0.25
            for _ in range(3 if k < 0.85 else 2):
                a += 2.4 + rng.normal(0, 0.35)
                l = reach * rng.uniform(0.55, 1.0)
                p0 = at(z)
                p1 = p0 + np.array([math.cos(a) * l, math.sin(a) * l, 0.22 * l + rng.normal(0, 0.15)])
                limbs.append([(*p0, 0.055 * (1.2 - k)), (*((p0 + p1) / 2 + np.array([0, 0, 0.12 * l])), 0.035 * (1.2 - k)), (*p1, 0.015)])
                s = rng.uniform(0.75, 1.15) * (1.05 - 0.35 * k)
                out.append((*(p1 + np.array([0, 0, 0.12])), s, s, s * 0.52, 1.0))
                if l > 1.3:
                    q = p0 + (p1 - p0) * 0.55 + rng.normal(0, 0.25, 3)
                    out.append((*q, s * 0.75, s * 0.75, s * 0.42, 1.0))
            z += H * 0.052 * rng.uniform(0.8, 1.2)
        out.append((*at(H * 0.94), 0.7, 0.7, 0.75, 1.0))
    return np.array(out), limbs


def sprays(t, L, rng):
    """葉の小枝の場所・向き・大きさ・種類"""
    kind = t['leaf']
    unit = LEAF[kind][3]
    size = dict(small=0.62, island=0.5, fir=0.95, pine=0.62)[kind]
    size *= t.get('fine', 1)
    P, Q, S, I = [], [], [], []
    center = np.array([0, 0, t['h'] * (1 + t['base']) / 2])
    for l in L:
        c, r = l[:3], l[3:6]
        area = 4 * math.pi * np.mean(r) ** 2
        n = int(area / size ** 2 * dict(small=5.6, island=6.0, fir=4.4, pine=5.4)[kind] * l[6])
        d = rng.normal(size=(n, 3))
        d /= np.linalg.norm(d, axis=1, keepdims=True)
        p = c + d * r * rng.uniform(0.55, 1.0, (n, 1)) ** 0.6
        if kind in ('small', 'island'):
            # 広葉樹は表面をでこぼこにし、一部の枝先を外へ飛び出させて、丸いかたまりに見えないようにする
            bump = np.sin(p * 2.3 + 1.7) @ [1, 1, 1] + np.sin(p[:, [1, 2, 0]] * 4.1) @ [0.7, 0.7, 0.7]
            p += d * r * (0.11 * bump + (rng.random(n) < 0.14) * rng.uniform(0.1, 0.5, n))[:, None]
        # ほかのかたまりの奥深くに隠れる葉は省く
        q = np.linalg.norm((p[:, None] - L[None, :, :3]) / L[None, :, 3:6], axis=2)
        keep = (q < 0.62).sum(1) == 0
        p, d = p[keep], d[keep]
        out = d + 0.35 * (p - center) / np.linalg.norm(p - center, axis=1, keepdims=True)
        up = np.array([0, 0, 1.0])
        if kind == 'fir':
            axial = p - np.array([0, 0, 1]) * p[:, 2:]
            axial /= np.linalg.norm(axial, axis=1, keepdims=True) + 1e-6
            grow = axial + 0.5 * d + up * 0.25 + rng.normal(0, 0.3, p.shape)
            face = up * 0.9 + out * 0.4 + rng.normal(0, 0.35, p.shape)
        elif kind == 'pine':
            grow = up * 0.9 + out * 0.9 + rng.normal(0, 0.4, p.shape)
            face = out + rng.normal(0, 0.6, p.shape)
        else:
            grow = out + rng.normal(0, 0.55, p.shape) - up * 0.15
            face = out * 0.55 + up * 0.75 + rng.normal(0, 0.45, p.shape)
        y = grow / np.linalg.norm(grow, axis=1, keepdims=True)
        x = np.cross(y, face)
        x /= np.linalg.norm(x, axis=1, keepdims=True) + 1e-9
        z = np.cross(x, y)
        s = size / unit * rng.uniform(0.75, 1.25, len(p))
        P.append(p - y * size * 0.45)
        S.append(s)
        I.append(rng.integers(0, len(LEAF[kind][1]), len(p)))
        Q += [Matrix(np.stack([a, b, e], 1).tolist()).to_quaternion() for a, b, e in zip(x, y, z)]
    return np.concatenate(P), np.array([(q.w, q.x, q.y, q.z) for q in Q]), np.concatenate(S), np.concatenate(I)


def leaf_material(kind, gain):
    folder, _, tex, _ = LEAF[kind]
    m = bpy.data.materials.new('leaf')
    m.use_nodes = True
    N, K = m.node_tree.nodes, m.node_tree.links
    N.clear()
    img = lambda s, space: (lambda n: (setattr(n, 'image', bpy.data.images.load(f'{SRC}/{folder}/textures/{tex}_{s}_1k.png')), setattr(n.image.colorspace_settings, 'name', space), n)[2])(N.new('ShaderNodeTexImage'))
    col, alpha = img('diff', 'sRGB'), img('alpha', 'Non-Color')
    # 葉の色の平均を狙いの色にそろえる
    px = np.array(col.image.pixels[:]).reshape(-1, 4)[:, :3]
    ax = np.array(alpha.image.pixels[:]).reshape(-1, 4)[:, 0] > 0.5
    lin = np.where(px <= 0.04045, px / 12.92, ((px + 0.055) / 1.055) ** 2.4)
    if ax.shape[0] == lin.shape[0] and ax.any():
        lin = lin[ax]
    k = np.array(TINT[kind]) * np.array(gain) / lin.mean(0)
    mul = N.new('ShaderNodeMix')
    mul.data_type, mul.blend_type = 'RGBA', 'MULTIPLY'
    mul.inputs[0].default_value = 1
    mul.clamp_result = False
    mul.inputs[7].default_value = (*k, 1)
    K.new(col.outputs[0], mul.inputs[6])
    # 枝ごとに明るさと色みを少し変える
    info = N.new('ShaderNodeObjectInfo')
    hue = N.new('ShaderNodeHueSaturation')
    ramp = N.new('ShaderNodeMapRange')
    ramp.inputs[3].default_value, ramp.inputs[4].default_value = 0.72, 1.32
    K.new(info.outputs['Random'], ramp.inputs[0])
    K.new(ramp.outputs[0], hue.inputs['Value'])
    ramp2 = N.new('ShaderNodeMapRange')
    ramp2.inputs[3].default_value, ramp2.inputs[4].default_value = 0.488, 0.512
    K.new(info.outputs['Random'], ramp2.inputs[0])
    K.new(ramp2.outputs[0], hue.inputs['Hue'])
    K.new(mul.outputs[2], hue.inputs['Color'])
    dif, tra, glo, tr = (N.new(f'ShaderNodeBsdf{n}') for n in ('Diffuse', 'Translucent', 'Glossy', 'Transparent'))
    glo.inputs['Roughness'].default_value = 0.5
    warm = N.new('ShaderNodeMix')
    warm.data_type, warm.blend_type = 'RGBA', 'MULTIPLY'
    warm.inputs[0].default_value = 1
    warm.inputs[7].default_value = (1.25, 1.2, 0.6, 1)
    K.new(hue.outputs[0], dif.inputs[0])
    K.new(hue.outputs[0], warm.inputs[6])
    K.new(warm.outputs[2], tra.inputs[0])
    a, b, c = (N.new('ShaderNodeMixShader') for _ in range(3))
    a.inputs[0].default_value = 0.36 if kind in ('small', 'island') else 0.12
    fr = N.new('ShaderNodeFresnel')
    fr.inputs[0].default_value = 1.38
    damp = N.new('ShaderNodeMath')
    damp.operation = 'MULTIPLY'
    damp.inputs[1].default_value = 0.3
    K.new(fr.outputs[0], damp.inputs[0])
    K.new(dif.outputs[0], a.inputs[1]); K.new(tra.outputs[0], a.inputs[2])
    K.new(damp.outputs[0], b.inputs[0]); K.new(a.outputs[0], b.inputs[1]); K.new(glo.outputs[0], b.inputs[2])
    K.new(alpha.outputs[0], c.inputs[0]); K.new(tr.outputs[0], c.inputs[1]); K.new(b.outputs[0], c.inputs[2])
    out = N.new('ShaderNodeOutputMaterial')
    # 広葉樹の葉は形まで切り抜いた立体なので、透明にしない（3 倍ほど速く焼ける）
    K.new((b if kind in ('small', 'island') else c).outputs[0], out.inputs[0])
    return m


def bark_material(kind):
    m = bpy.data.materials.new('bark')
    m.use_nodes = True
    N, K = m.node_tree.nodes, m.node_tree.links
    b = N['Principled BSDF']
    b.inputs['Roughness'].default_value = 0.95
    noise = N.new('ShaderNodeTexNoise')
    noise.inputs['Scale'].default_value = 9
    ramp = N.new('ShaderNodeValToRGB')
    lo, hi = {'pine': ((0.10, 0.05, 0.03), (0.30, 0.15, 0.09)), 'cedar': ((0.06, 0.04, 0.03), (0.17, 0.11, 0.08))}.get(kind, ((0.05, 0.045, 0.038), (0.17, 0.15, 0.125)))
    ramp.color_ramp.elements[0].color, ramp.color_ramp.elements[1].color = (*lo, 1), (*hi, 1)
    ramp.color_ramp.elements[0].position, ramp.color_ramp.elements[1].position = 0.3, 0.7
    K.new(noise.outputs[0], ramp.inputs[0])
    K.new(ramp.outputs[0], b.inputs['Base Color'])
    return m


def fit(t, P, S):
    """単位の球に収める縮尺。縦は -tall..tall、横は球からはみ出さないところまで。(横の縮尺, 高さ [m], 樹冠の半径)"""
    size = np.percentile(S, 95) * LEAF[t['leaf']][3] * 0.5
    top = max(t['h'], P[:, 2].max() + size)
    y = np.clip((P[:, 2] / top * 2 - 1) * t.get('tall', 1), -0.985, 0.985)
    rad = np.hypot(P[:, 0], P[:, 1]) + size * 0.8
    sx = max((np.sqrt(1 - y * y) / np.maximum(rad, 1e-3)).min(), 0.80 / np.percentile(rad, 98))
    return sx, top, np.percentile(np.hypot(P[:, 0], P[:, 1]) + size * 0.5, 97)


def build(t):
    """木を 1 本組み立て、単位の球に収める行列を返す"""
    rng = np.random.default_rng(t['seed'])
    sc = bpy.context.scene
    L, limbs = lumps(t, rng)
    P, Q, S, I = sprays(t, L, rng)
    folder, names, _, _ = LEAF[t['leaf']]
    with bpy.data.libraries.load(f'{SRC}/{folder}/{folder}.blend', link=False) as (_, b):
        b.objects = list(names)
    coll = bpy.data.collections.new('leaves')
    mat = leaf_material(t['leaf'], t['color'])
    for i, o in enumerate(b.objects):
        o.name = f'leaf{i}'
        o.parent = None
        o.matrix_world = Matrix()
        for s in range(len(o.data.materials)):
            o.data.materials[s] = mat
        coll.objects.link(o)
    me = bpy.data.meshes.new('points')
    me.from_pydata(P.tolist(), [], [])
    for name, typ, data in (('rot', 'QUATERNION', Q), ('scl', 'FLOAT', S), ('idx', 'INT', I)):
        me.attributes.new(name, typ, 'POINT').data.foreach_set('value', data.ravel())
    ob = bpy.data.objects.new('crown', me)
    sc.collection.objects.link(ob)
    g = bpy.data.node_groups.new('scatter', 'GeometryNodeTree')
    g.interface.new_socket('Geometry', in_out='INPUT', socket_type='NodeSocketGeometry')
    g.interface.new_socket('Geometry', in_out='OUTPUT', socket_type='NodeSocketGeometry')
    n = g.nodes
    gi, go, inst, ci = n.new('NodeGroupInput'), n.new('NodeGroupOutput'), n.new('GeometryNodeInstanceOnPoints'), n.new('GeometryNodeCollectionInfo')
    ci.inputs[0].default_value = coll
    ci.inputs[1].default_value = ci.inputs[2].default_value = True
    inst.inputs['Pick Instance'].default_value = True
    attr = {}
    for name, typ in (('rot', 'QUATERNION'), ('scl', 'FLOAT'), ('idx', 'INT')):
        attr[name] = n.new('GeometryNodeInputNamedAttribute')
        attr[name].data_type = typ
        attr[name].inputs[0].default_value = name
    link = g.links.new
    link(gi.outputs[0], inst.inputs['Points']); link(ci.outputs[0], inst.inputs['Instance'])
    link(attr['idx'].outputs[0], inst.inputs['Instance Index']); link(attr['rot'].outputs[0], inst.inputs['Rotation']); link(attr['scl'].outputs[0], inst.inputs['Scale'])
    link(inst.outputs[0], go.inputs[0])
    ob.modifiers.new('scatter', 'NODES').node_group = g
    cu = bpy.data.curves.new('wood', 'CURVE')
    cu.dimensions, cu.bevel_depth, cu.bevel_resolution, cu.resolution_u = '3D', 1, 2, 4
    for l in limbs:
        s = cu.splines.new('NURBS')
        s.points.add(len(l) - 1)
        for a, q in zip(s.points, l):
            a.co, a.radius = (*q[:3], 1), q[3]
        s.use_endpoint_u, s.order_u = True, min(3, len(l))
    wood = bpy.data.objects.new('wood', cu)
    cu.materials.append(bark_material(t['kind']))
    sc.collection.objects.link(wood)
    tall = t.get('tall', 1)
    sx, top, crown = fit(t, P, S)
    M = Matrix.Diagonal((sx, sx, 2 * tall / top, 1))
    M.translation = (0, 0, -tall)
    root = bpy.data.objects.new('root', None)
    sc.collection.objects.link(root)
    root.matrix_world = M
    ob.parent = wood.parent = root
    return dict(name=t['name'], sx=float(sx), top=float(top), crown=float(crown * sx), aspect=float(top / crown), tall=tall, sprays=len(P)), M


def oct_dir(i, j):
    """8 × 8 の升目の番号から、見る向き（単位の球の上半分）。ゲーム側の式と同じにする"""
    x, y = (i + 0.5) / GRID * 2 - 1, (j + 0.5) / GRID * 2 - 1
    a, b = (x + y) / 2, (x - y) / 2
    d = np.array([a, 1 - abs(a) - abs(b), b])  # ゲームの座標（y が上、z が南）
    return d / np.linalg.norm(d)


def setup(t, M):
    sc = bpy.context.scene
    sc.render.engine = 'CYCLES'
    p = bpy.context.preferences.addons['cycles'].preferences
    p.compute_device_type = 'OPTIX'
    p.get_devices()
    c = sc.cycles
    c.device, c.use_denoising, c.use_adaptive_sampling = 'GPU', False, False
    c.max_bounces, c.diffuse_bounces, c.transmission_bounces, c.transparent_max_bounces, c.glossy_bounces = 4, 3, 3, 16, 1
    c.sample_clamp_indirect, c.filter_width, c.pixel_filter_type = 4, 1.2, 'BLACKMAN_HARRIS'
    sc.render.use_persistent_data = True
    sc.render.film_transparent = True
    sc.view_settings.view_transform = 'Standard'
    w = bpy.data.worlds.new('sky')
    sc.world = w
    w.use_nodes = True
    N, K = w.node_tree.nodes, w.node_tree.links
    # 空は白い半球。下からは地面の照り返しの分だけ弱く入る
    geo, sep, ramp = N.new('ShaderNodeTexCoord'), N.new('ShaderNodeSeparateXYZ'), N.new('ShaderNodeMapRange')
    ramp.inputs[1].default_value, ramp.inputs[2].default_value, ramp.inputs[3].default_value, ramp.inputs[4].default_value = -0.12, 0.12, 0.22, 1
    K.new(geo.outputs['Generated'], sep.inputs[0]); K.new(sep.outputs[2], ramp.inputs[0]); K.new(ramp.outputs[0], N['Background'].inputs[1])
    N['Background'].inputs[0].default_value = (1, 1, 1, 1)
    l = bpy.data.lights.new('sun', 'SUN')
    l.energy, l.angle = math.pi, math.radians(0.6)
    lo = bpy.data.objects.new('sun', l)
    sc.collection.objects.link(lo)
    # 縮めた空間での太陽の向き（影のつながりが元の形と同じになる）
    v = np.array([SUN[0] * M[0][0], SUN[1] * M[1][1], SUN[2] * M[2][2]])
    v /= np.linalg.norm(v)
    lo.rotation_mode = 'QUATERNION'
    lo.rotation_quaternion = Vector(v).to_track_quat('Z', 'Y')
    cam = bpy.data.cameras.new('cam')
    cam.type, cam.ortho_scale, cam.clip_end = 'ORTHO', 2 * FIT, 20
    co = bpy.data.objects.new('cam', cam)
    sc.collection.objects.link(co)
    sc.camera = co
    vl = sc.view_layers[0]
    vl.use_pass_z = True
    for g in ('sun', 'sky'):
        vl.lightgroups.add(name=g)
    lo.lightgroup = 'sun'
    w.lightgroup = 'sky'
    return co


def aim(co, d):
    """ゲームの座標の向き d から中心を見る。上向きは y 軸"""
    r = np.cross([0, 1, 0], d)
    r /= np.linalg.norm(r)
    u = np.cross(d, r)
    b = lambda v: (v[0], -v[2], v[1])
    m = Matrix(np.stack([b(r), b(u), b(d)], 1).tolist()).to_4x4()
    m.translation = [k * 4 for k in b(d)]
    co.matrix_world = m


def main():
    mode, OUT = ARGS[0], ARGS[2]
    chosen = [int(v) for v in ARGS[3].split(',')] if len(ARGS) > 3 else range(len(TREES))
    for k in chosen:
        t = TREES[k]
        bpy.ops.wm.read_factory_settings(use_empty=True)
        meta, M = build(t)
        co = setup(t, M)
        sc = bpy.context.scene
        sc.render.image_settings.file_format = 'OPEN_EXR'
        if mode == 'look':
            # 見た目の確認用：縮めない形で 4 方向から描く
            bpy.data.objects['root'].matrix_world = Matrix.Translation((0, 0, -t['h'] / 2))
            v = SUN
            bpy.data.objects['sun'].rotation_quaternion = Vector(v).to_track_quat('Z', 'Y')
            bpy.data.objects['sun'].data.energy = 14
            bpy.data.objects['sun'].data.color = (1, 0.9, 0.76)
            sc.world.node_tree.nodes['Background'].inputs[0].default_value = (0.75, 0.88, 1.2, 1)
            sc.render.film_transparent = False
            sc.render.image_settings.file_format = 'PNG'
            co.data.ortho_scale = t['h'] * 1.12
            sc.render.resolution_x = sc.render.resolution_y = 640
            sc.cycles.samples = 64
            for i, d in enumerate(((0.3, 0.15, 1), (-1, 0.9, 0.25), (1, 0.55, -0.6), (0.1, 3, 0.05))):
                aim(co, np.array(d) / np.linalg.norm(d))
                co.matrix_world.translation = co.matrix_world.translation * 12
                co.data.clip_end = 200
                sc.render.filepath = f'{OUT}/look-{t["name"]}-{i}.png'
                bpy.ops.render.render(write_still=True)
            print('META', json.dumps(meta), flush=True)
            continue
        sc.render.resolution_x = sc.render.resolution_y = SIZE
        sc.cycles.samples = 48
        sc.use_nodes = True
        N, K = sc.node_tree.nodes, sc.node_tree.links
        N.clear()
        rl = N.new('CompositorNodeRLayers')
        fo = N.new('CompositorNodeOutputFile')
        d = f'{OUT}/{t["name"]}'
        os.makedirs(d, exist_ok=True)
        fo.base_path = d
        fo.format.file_format, fo.format.color_depth, fo.format.color_mode = 'OPEN_EXR', '16', 'RGBA'
        fo.file_slots.clear()
        for name, src in (('sun', 'Combined_sun'), ('sky', 'Combined_sky'), ('all', 'Image'), ('depth', 'Depth')):
            fo.file_slots.new(name)
            K.new(rl.outputs[src], fo.inputs[name])
        for j in range(GRID):
            for i in range(GRID):
                aim(co, oct_dir(i, j))
                sc.frame_set(j * GRID + i)
                sc.render.filepath = f'{d}/_'
                bpy.ops.render.render()
        json.dump(meta, open(f'{d}/meta.json', 'w'))
        print('META', json.dumps(meta), flush=True)


if __name__ == '__main__':
    main()
