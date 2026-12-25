"""乗り物の塗り。使い方: python paint.py <作業フォルダ> <出力フォルダ> <名前,名前|all>"""
import os
import sys

import numpy as np

from skin import PI, Skin, lin, step

WHITE = '#dedcd5'
STRIP = {
    'black': ('#17181a', 0.55, 0.0, 0), 'steel': ('#b9bcc0', 0.32, 1.0, 0), 'white': (WHITE, 0.35, 0.0, 0), 'lamp': ('#f4f4ee', 0.12, 0.0, 0),
    'navred': ('#b3121a', 0.12, 0.0, 0), 'navgreen': ('#0a8a4c', 0.12, 0.0, 0), 'chrome': ('#d9dbde', 0.14, 1.0, 0), 'brass': ('#b98a45', 0.28, 1.0, 0),
    'copper': ('#a8623c', 0.35, 1.0, 0), 'rubber': ('#1a1a19', 0.88, 0.0, 0), 'lens': ('#0a0c14', 0.05, 0.0, 0), 'carbon': ('#1b1c1f', 0.35, 0.0, 0), 'eye': ('#060608', 0.06, 0.0, 0),
    'straw0': ('#b08a48', 0.85, 0.0, 0), 'straw1': ('#94703a', 0.85, 0.0, 0), 'straw2': ('#c7a45e', 0.85, 0.0, 0), 'fringe': ('#cdbb90', 0.92, 0.0, 0), 'stem': ('#4f6a2c', 0.7, 0.0, 0), 'tea': ('#8a8f2e', 0.08, 0.0, 0),
}
SKINS = {
    'skin': ('#c99a7c', 0.55), 'hair': ('#17130f', 0.6), 'shirt': ('#c9ced3', 0.85), 'shirt2': ('#43566e', 0.88), 'pants': ('#262b36', 0.9), 'shoe': ('#1c1a19', 0.5),
    'cap': ('#1f2c44', 0.85), 'rubber': ('#1a1a19', 0.88), 'exhaust': ('#4a3b31', 0.6), 'seat': ('#5d4c3f', 0.62), 'glove': ('#2a2623', 0.75),
}


def poly_dist(px, py, poly):
    """点から多角形の縁までの距離（内側が負）"""
    p = np.asarray(poly, np.float32)
    d = np.full(len(px), 1e9, np.float32)
    inside = np.zeros(len(px), bool)
    for i in range(len(p)):
        a, b = p[i - 1], p[i]
        e = b - a
        t = np.clip(((px - a[0]) * e[0] + (py - a[1]) * e[1]) / (e @ e), 0, 1)
        d = np.minimum(d, np.hypot(px - a[0] - t * e[0], py - a[1] - t * e[1]))
        cross = (a[1] > py) != (b[1] > py)
        with np.errstate(all='ignore'):
            inside ^= cross & (px < (b[0] - a[0]) * (py - a[1]) / (b[1] - a[1]) + a[0])
    return np.where(inside, -d, d)


def rrect(px, py, x0, x1, y0, y1, r):
    cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
    qx, qy = np.abs(px - cx) - (x1 - x0) / 2 + r, np.abs(py - cy) - (y1 - y0) / 2 + r
    return np.hypot(np.maximum(qx, 0), np.maximum(qy, 0)) + np.minimum(np.maximum(qx, qy), 0) - r


def common(s):
    """どの機体にも出てくる材質（人・ゴム・金属など）"""
    s.strip.update(STRIP)
    n1, n2 = s.noise(40, 3), s.noise(9, 4, seed=3)
    for m, (c, r) in SKINS.items():
        if m in s.mats and m not in s.flat:
            q = s.on(m)
            s.fill(q, c, r)
            if m in ('shirt', 'shirt2', 'pants', 'cap'):
                s.col[q] *= (1 + 0.04 * n2[q] + 0.05 * n1[q])[:, None]
                s.h[q] += 0.0008 * n1[q]
            elif m == 'rubber':
                s.col[q] *= (1.05 + 0.35 * n2[q])[:, None]
            elif m == 'skin':
                s.col[q] *= (1 + 0.06 * n2[q])[:, None] * np.array([1.03, 0.98, 0.95], np.float32)
            elif m == 'hair':
                s.h[q] += 0.002 * s.noise((70, 14, 70), 3)[q]
            elif m == 'seat':
                s.h[q] += 0.0006 * n1[q]
                s.col[q] *= (1 + 0.12 * n2[q])[:, None]
            elif m == 'exhaust':
                s.metal[q] = 0.7
                s.col[q] *= (1 + 0.4 * n2[q])[:, None]


def aged(s, sel, amount=1.0):
    """塗装の古び。日焼けのむら、くぼみにたまった汚れ、水の流れた筋"""
    w = sel.astype(np.float32) * amount
    big, fine = s.noise(1.3, 4, seed=11), s.noise(14, 4, seed=5)
    s.shade(1 + w * (0.035 * big + 0.02 * fine))
    grime = np.clip((1 - s.ao) * 1.1 + 0.22 * fine - 0.12, 0, 1)
    s.dirt(w * grime * 0.42, '#5d564a', 0.7)
    s.rough += w * (0.05 * big + 0.05 * fine)


def prop(s):
    x, y, z = s.x, s.y, s.z
    ax = np.abs(x)
    body, wing, tail, spin = s.on('paint'), s.on('wing'), s.on('tail'), s.on('spinner')
    s.fill(body | wing | tail | spin, WHITE, 0.3)
    side = np.where(x < 0, 1.0, -1.0)
    # 胴体の帯。機首で太く、尾へ向かって細く上がる
    fuse = (body & (y > 0.7) & (ax < 0.62)).astype(np.float32)
    c = np.interp(z, [-4.3, -3.6, -2.6, -1.0, 0.6, 2.2, 4.1], [1.36, 1.31, 1.245, 1.22, 1.29, 1.45, 1.6])
    w = np.interp(z, [-4.3, -3.2, -1.0, 1.0, 3.0, 4.1], [0.15, 0.125, 0.105, 0.085, 0.05, 0.02])
    out = (x * s.N[:, 0] + (y - c) * s.N[:, 1]) > -0.05
    inner = body & (z > -3.12) & (z < 0.8) & ~out & (y > 0.86) & (ax < 0.585)
    fuse[inner] = 0
    d = y - c
    s.over(s.fill_to(np.abs(d) - w) * fuse, '#ffffff', 0.26, 0, 1)
    s.over(s.edge(d - w - 0.05, 0.014) * fuse, '#4b4f55', 0.3, 0, 0)
    s.over(s.edge(d + w + 0.045, 0.010) * fuse, '#ffffff', 0.28, 0, 1)
    # 垂直尾翼と翼端の色
    fin = tail & (np.abs(s.N[:, 1]) < 0.75) & (ax < 0.12)
    f = fin.astype(np.float32)
    k = y - 0.62 * (z - 3.0) - 2.02
    s.over(s.fill_to(-k) * f, '#ffffff', 0.28, 0, 1)
    s.over(s.edge(k + 0.06, 0.018) * f, '#4b4f55', 0.3)
    s.over(s.fill_to(-(ax - 5.06)) * wing, '#ffffff', 0.28, 0, 1)
    s.over(s.edge(ax - 4.99, 0.018) * wing, '#4b4f55', 0.3)
    s.over(s.fill_to(-(np.abs(x) - 1.55)) * (tail & ~fin), '#ffffff', 0.28, 0, 1)
    # 文字
    s.text('JA4TF', (z - 1.72) * side, y - 1.60 + 0.055 * (z - 1.72), 0.2, '#20242b', fuse * (z > 0.7) * (s.N[:, 1] < 0.9), rough=0.3)
    s.text('JA4TF', x - 3.75, -(z + 1.72), 0.52, '#20242b', (wing & (s.N[:, 1] > 0) & (x > 0)).astype(np.float32), rough=0.3)
    s.text('JA4TF', x + 3.75, z + 1.72, 0.52, '#20242b', (wing & (s.N[:, 1] < 0) & (x < 0)).astype(np.float32), rough=0.3)
    # 胴体の継ぎ目とリベット
    hull = fuse * (z > -3.2)
    s.groove(z + 3.206, 0.007, 0.003, 0.8, fuse)
    ys = (y - np.interp(z, [-3.2, -1.1, 0, 1.2, 2.2, 3.2, 4], [0.8, 0.72, 0.8, 1.0, 1.17, 1.33, 1.47])) / np.interp(z, [-3.2, -1.9, -0.5, 0.5, 1.2, 2.2, 3.2, 4], [1.06, 1.735, 1.615, 1.12, 0.86, 0.6, 0.37, 0.15])
    for q in (-0.42, 0.55, 1.25, 1.95, 2.65, 3.3):
        s.groove(z - q, 0.0028, 0.001, 0.4, hull)
        for o in (-0.014, 0.014):
            s.rivets(y * 1.0, z - q - o, 0.034, 0.003, hull)
    h = np.interp(z, [-3.2, -1.9, -0.5, 0.5, 1.2, 2.2, 3.2, 4], [1.06, 1.735, 1.615, 1.12, 0.86, 0.6, 0.37, 0.15])
    for q in (0.12, 0.8):
        s.groove((ys - q) * h, 0.0025, 0.001, 0.35, hull * (z > -0.42))
        s.rivets(z, (ys - q) * h - 0.012, 0.034, 0.003, hull * (z > -0.42))
    # 扉
    door = poly_dist(z, y, [(-2.52, 0.95), (-2.42, 0.86), (-1.62, 0.86), (-1.52, 0.95), (-1.53, 2.2), (-1.62, 2.27), (-2.1, 2.27), (-2.44, 1.62)])
    s.groove(door, 0.0045, 0.002, 0.72, hull * (s.N[:, 1] < 0.8))
    s.groove(rrect(z, y, 0.62, 1.08, 1.2, 1.62, 0.05), 0.004, 0.0015, 0.6, hull * (x < 0))
    # 窓のゴムの縁
    from models_data import PROP_WINDOWS
    for name, poly in PROP_WINDOWS.items():
        dd = poly_dist(z, y, poly)
        s.over(s.fill_to(dd - 0.02) * fuse * (y < 2.44), '#26282b', 0.7, 0, 0)
        s.rivets(z + y, dd - 0.034, 0.045, 0.003, fuse * (y < 2.4))
    # カウルの留め具と合わせ目
    cowl = fuse * (z < -3.21)
    s.groove(y - 1.445 - 0.02 * (z + 3.2), 0.004, 0.002, 0.65, cowl * (z > -4.22))
    s.rivets(z, y - 1.47, 0.12, 0.007, cowl, 0.001)
    s.rivets(y, z + 3.24, 0.11, 0.007, cowl, 0.001)
    s.groove(rrect(x, z, 0.06, 0.24, -3.75, -3.55, 0.03), 0.004, 0.0015, 0.6, cowl * (s.N[:, 1] > 0.5))
    for hx, hy, hw, hh in ((0.235, 1.43, 0.118, 0.085), (0.0, 1.105, 0.15, 0.045)):
        hole = ((ax - hx) / hw) ** 2 + ((y - hy) / hh) ** 2 < 1.04
        s.over(cowl * hole * (z > -4.262) * (z < -3.9) * (s.N[:, 2] < 0.98), '#0c0c0c', 0.9, 0, 0)
    # 主翼：フラップと補助翼の隙間、波形の外板、桁とリブのリベット
    W = wing.astype(np.float32)
    zl = np.interp(ax, [0, 2.6, 5.05, 5.5], [-2.42, -2.42, -2.335, -2.2])
    ch = np.interp(ax, [0, 2.6, 5.05, 5.5], [1.63, 1.63, 1.18, 0.7])
    u = (z - zl) / ch
    aft = W * (ax < 4.96) * (ax > 0.6)
    s.groove((u - 0.715) * ch, 0.011, 0.006, 0.88, aft)
    for q in (0.6, 2.62, 4.96):
        s.groove(ax - q, 0.008, 0.005, 0.85, W * (u > 0.71))
    rib = 0.5 + 0.5 * np.cos(ax * 2 * PI / 0.082)
    move = aft * step(0.74, 0.77, u) * step(0.985, 0.95, u)
    s.h += move * rib**3 * 0.0035
    s.shade(1 - move * (1 - rib) * 0.035)
    for q in np.arange(0.62, 5.0, 0.4):
        s.rivets(z, ax - q, 0.036, 0.003, W * (u < 0.7))
    for q in (0.1, 0.32, 0.66):
        s.rivets(ax, (u - q) * ch, 0.036, 0.003, W)
        s.groove((u - q) * ch - 0.012, 0.002, 0.0008, 0.3, W)
    for q in (1.42, 2.62, 3.82):
        s.groove(ax - q, 0.0028, 0.001, 0.4, W * (u < 0.71))
    cap = np.hypot(ax - 1.0, z + 1.85)
    up = W * (s.N[:, 1] > 0)
    s.over(s.fill_to(cap - 0.05) * up, '#a9acb0', 0.35, 1, 0)
    s.groove(cap - 0.05, 0.004, 0.002, 0.7, up)
    s.over(s.fill_to(cap - 0.16) * (cap > 0.056) * up * 0.35, '#9aa39a', 0.45)
    # 尾翼
    T = (tail & ~fin).astype(np.float32)
    s.groove(z - 3.47, 0.010, 0.005, 0.86, T)
    s.h += T * step(3.5, 3.53, z) * rib**3 * 0.003
    s.shade(1 - T * step(3.5, 3.53, z) * (1 - rib) * 0.035)
    s.groove(ax - 0.1, 0.006, 0.003, 0.7, T * (z > 3.47))
    hinge = z - (3.42 + 0.34 * (y - 1.7))
    s.groove(hinge, 0.010, 0.005, 0.86, f)
    r2 = 0.5 + 0.5 * np.cos(y * 2 * PI / 0.09)
    s.h += f * step(0.03, 0.06, hinge) * r2**3 * 0.003
    for q in (2.05, 2.45, 2.8):
        s.rivets(z, y - q, 0.036, 0.003, f * (hinge < 0))
    # 滑り止め・排気のすす・汚れ
    aged(s, body | wing | tail, 0.55)
    s.fill(spin, '#d2d4d6', 0.13, 1.0)
    soot = fuse * step(0.12, -0.02, y - np.interp(z, [-3.2, -0.5, 1.2], [0.8, 0.75, 1.0])) * step(-3.4, -2.9, z) * step(1.8, -1.6, z)
    s.dirt(soot * np.clip(0.5 + 0.5 * s.noise((14, 14, 1.2), 4, seed=9), 0, 1) * 0.55, '#3a352e', 0.75)
    # 室内の内張り
    s.fill(inner, '#a39b8e', 0.92)
    s.over(inner * (s.N[:, 1] > 0.6), '#3b3733', 0.95)
    # 羽根：黒、先に黄色と白の帯
    b = s.on('blade')
    r = np.hypot(x, y - 1.45)
    s.fill(b, '#1b1c1e', 0.42)
    s.over(s.fill_to(np.abs(r - 0.93) - 0.045) * b, '#d8a915', 0.42)
    s.over(b * step(0.35, 0.9, r) * np.clip(0.4 + s.noise(30, 3), 0, 1) * 0.3, '#8b8d8f', 0.5, 0.4)
    # 計器盤
    p = s.on('panel')
    s.fill(p, '#26282a', 0.8)
    face = p & (s.N[:, 2] > 0.5)
    for gx in np.arange(-0.42, 0.43, 0.105):
        for gy in (1.42, 1.53, 1.64):
            g = np.hypot(x - gx, y - gy)
            s.over(s.fill_to(g - 0.043) * face, '#08090a', 0.15)
            s.over(s.edge(g - 0.043, 0.003) * face, '#8f9296', 0.4)
            a = np.arctan2(y - gy, x - gx)
            s.over(s.edge(g - 0.032, 0.004) * (np.cos(a * 12) > 0.4) * face, '#e8e8e0', 0.5)


def wood(s, sel, axis, ring=26.0, seed=0.0, dark=0.45):
    """木目。axis の向きに長く伸びる。明るさの倍率を返す"""
    f = np.full(3, ring, np.float32)
    f[axis] = ring * 0.045
    w = s.noise(f * 0.35, 3, seed=seed) * 2.2
    q = [i for i in range(3) if i != axis]
    r = np.hypot(s.P[:, q[0]] * ring * 0.5 + 3, s.P[:, q[1]] * ring * 0.5 + 1.3) + w
    g = 0.5 + 0.5 * np.sin(r * 2 * PI)
    fine = s.noise(f * 7, 3, seed=seed + 4)
    k = 1 - dark * (0.55 * g**2 + 0.3 * np.clip(fine, 0, 1) + 0.15 * np.clip(-w, 0, 1))
    s.h += sel * (fine * 0.0004 - g**4 * 0.0003)
    return k


def weave(s, sel, u, v, a, b, depth):
    """編んだ面。u = 横の位置、v = 縦の位置、a = 縦材の間隔、b = 横材の幅。明るさの倍率を返す"""
    row = np.floor(v / b)
    across = np.abs(np.sin(PI * v / b))
    over = 0.5 + 0.5 * np.cos(PI * u / a + PI * row)
    h = across**0.6 * (0.35 + 0.65 * over)
    s.h += sel * h * depth
    tone = np.sin(row * 12.9898 + np.floor(u / a / 2) * 4.1) * 0.5 + 0.5
    return (0.35 + 0.65 * h) * (0.82 + 0.3 * tone)


def fabric(s, sel, scale=260.0, depth=0.0002):
    q = s.P * scale
    s.h += sel * depth * (np.sin(q[:, 0] + q[:, 1]) + np.sin(q[:, 2] - q[:, 1]))


def mamachari(s):
    s.P /= 1.4
    s.texel /= 1.4
    x, y, z = s.x, s.y, s.z
    p = s.on('paint')
    s.fill(p, '#ffffff', 0.3, 0.0, 1)
    s.over(s.fill_to(poly_dist(z, y, [(0.05, 0.27), (0.05, 0.31), (0.5, 0.345), (0.5, 0.315)])) * p * (x > 0.06), '#f4f4f0', 0.35, 0, 0)
    s.text('PASTORAL', -(z - 0.27), y - 0.355, 0.028, '#20242b', p * (x > 0.06) * 1.0)
    s.fill(s.on('grip'), '#4c3a2c', 0.75)
    s.h -= s.on('grip') * 0.0012 * (np.sin(z * 2 * PI / 0.008) > 0.3)
    s.fill(s.on('bag'), '#1d2538', 0.8)
    fabric(s, s.on('bag'))
    s.over(s.edge(y - 0.83, 0.004) * s.on('bag'), '#c9ced6', 0.5)
    s.fill(s.on('saddle'), '#2a211c', 0.5)
    s.h -= s.on('saddle') * s.edge(np.abs(x) - 0.03, 0.002) * 0.001
    s.fill(s.on('nose'), '#b51f26', 0.28)
    r = s.on('rocket')
    a = np.arctan2(y - 0.925, x)
    s.fill(r, '#dddcd6', 0.32)
    s.over(r * ((np.floor(a / (PI / 6)) + np.floor((z - 0.42) / 0.075)) % 2 == 0) * (z > 0.42) * (z < 0.57), '#17181a', 0.35)
    s.over(r * s.edge(z - 1.24, 0.045), '#17181a', 0.35)
    side = np.where(x < 0, 1.0, -1.0)
    s.text('TF-1', (z - 0.775) * side, y - 0.945, 0.085, '#b51f26', r * 1.0, rough=0.3)
    for q in (0.425, 0.68, 1.19, 1.3):
        s.groove(z - q, 0.002, 0.001, 0.6, r * 1.0)
        s.rivets(a * 0.16, z - q - 0.012, 0.022, 0.002, r * 1.0, 0.0008)
    n = s.on('nozzle')
    s.fill(n, '#6d6a67', 0.38, 1.0)
    s.over(n * step(1.36, 1.55, z) * 0.75, '#4a3a4f', 0.45)
    s.over(n * step(1.48, 1.56, z) * 0.7, '#1a1715', 0.8, 0.3)
    st = s.on('strap')
    s.fill(st, '#c8871a', 0.8)
    s.h += st * 0.0006 * np.sin(z * 2 * PI / 0.004)
    c = s.on('cardboard')
    s.fill(c, '#a9814f', 0.9)
    s.col[c] *= (1 + 0.10 * s.noise((3, 3, 60), 3)[c] + 0.08 * s.noise(12, 4)[c])[:, None]
    s.h += c * 0.0005 * np.sin(x * 2 * PI / 0.011) * (np.abs(s.N[:, 1]) > 0.5)
    edge = c & (np.abs(s.N[:, 1]) < 0.5)
    s.shade(1 - edge * 0.55 * (0.5 + 0.5 * np.sin((x + z) * 2 * PI / 0.011)))
    up = c & (s.N[:, 1] > 0.5)
    for q in (0.42, 0.86):
        t = np.abs(np.abs(x) - q) - 0.03
        s.over(s.fill_to(t) * up * 0.85, '#b99a63', 0.28)
    s.groove(np.abs(x) - 0.62, 0.004, 0.002, 0.45, up * 1.0)
    s.text('THIS SIDE UP', x - 0.78, -(z - 0.62) - 0.09, 0.05, '#3a2a1b', up * (x > 0.3))
    s.text('FRAGILE', x + 0.75, -(z - 0.62), 0.085, '#9c2a22', up * (x < -0.3))
    h = s.on('helmet')
    s.fill(h, '#dfdfda', 0.28)
    s.over(s.fill_to(np.abs(x) - 0.018) * h, '#b51f26', 0.28)
    aged(s, p | r | s.on('nose'), 0.9)
    s.P *= 1.4
    s.texel *= 1.4


def ufo(s):
    x, y, z = s.x, s.y, s.z
    r, a = np.hypot(x, z), np.arctan2(z, x)
    h = s.on('hull')
    s.fill(h, '#ffffff', 0.3, 1.0, 1)
    brush = s.noise(1, 3, p=np.stack([r * 160, a * 2, y * 160], 1).astype(np.float32))
    s.shade(1 + h * 0.10 * brush)
    s.rough += h * (0.07 * brush + 0.08 * s.noise(1.1, 4))
    H = h.astype(np.float32)
    for i, q in enumerate((2.5, 3.35, 4.4, 5.5)):
        s.groove(r - q, 0.012, 0.004, 0.75, H)
        n = int(round(2 * PI * q / 0.14))
        s.rivets(a * q, r - q - 0.05, 2 * PI * q / n, 0.012, H, 0.003)
    for r0, r1, n, o in ((2.5, 3.35, 12, 0.0), (3.35, 4.4, 24, 0.5), (4.4, 5.5, 24, 0.0)):
        k = (a / (2 * PI) * n + o)
        d = (k - np.round(k)) / n * 2 * PI * r
        w = H * (r > r0) * (r < r1)
        s.groove(d, 0.010, 0.004, 0.75, w)
        s.rivets(r, np.abs(d) - 0.045, 0.14, 0.012, w, 0.003)
        # 板ごとに少しずつ色と粗さが違う
        t = np.sin((np.floor(k + 0.5) % n) * 78.233 + r0 * 31) * 0.5 + 0.5
        s.shade(1 - w * 0.13 * t)
        s.rough += w * 0.10 * t
    s.groove(y - 1.72, 0.02, 0.006, 0.8, H * (r > 5.6))
    under = H * (s.N[:, 1] < -0.2)
    s.dirt(under * step(3.0, 1.0, r) * (0.55 + 0.45 * s.noise(3, 4)), '#2b2724', 0.7)
    s.dirt(H * np.clip(0.75 - s.ao, 0, 1) * 1.1, '#3a3733', 0.7)
    streak = np.clip(s.noise(1, 4, p=np.stack([a * 26, r * 0.5, y * 0.2], 1).astype(np.float32)) - 0.15, 0, 1)
    s.dirt(H * streak * 0.5 * (r > 2.6), '#5d5850', 0.6)
    t = s.on('trim')
    s.fill(t, '#7d8287', 0.32, 1.0)
    s.shade(1 + t * 0.2 * s.noise(12, 3))
    c = s.on('console')
    s.fill(c, '#24282b', 0.5, 0.3)
    face = c & (r < 1.6) & (y > 2.6)
    g = np.stack([np.round(a * 14), np.round((y - 2.6) * 18)], 1)
    q = np.hypot(a * 14 - g[:, 0], (y - 2.6) * 18 - g[:, 1])
    lamp = np.sin(g[:, 0] * 12.9 + g[:, 1] * 78.2) * 0.5 + 0.5
    for lo, hi, col in ((0.0, 0.3, '#58e0c0'), (0.3, 0.55, '#ffb13b'), (0.55, 0.7, '#ff4d3d')):
        s.over(s.fill_to((q - 0.3) * 0.05) * face * (lamp >= lo) * (lamp < hi), col, 0.3, 0)
    s.fill(s.on('seat'), '#4b3a34', 0.6)
    al = s.on('alien')
    s.fill(al, '#7f8a78', 0.42)
    s.col[al] *= (1 + 0.16 * s.noise(9, 4)[al] + 0.08 * s.noise(40, 3)[al])[:, None]
    s.h[al] += 0.004 * s.noise(28, 3)[al]


def rocket(s):
    x, y, z = s.x, s.y, s.z
    a = np.arctan2(y, x)
    arc = a * 1.1
    t, nose, sk, fin = s.on('tank'), s.on('nose'), s.on('skirt'), s.on('fin')
    s.fill(t, '#f2f1ec', 0.34, 0, 1)
    s.fill(nose, '#b01e25', 0.3)
    s.fill(sk, '#2a2c2f', 0.5)
    s.fill(fin, '#b01e25', 0.36)
    s.over(fin * (np.abs(y) > np.abs(x)) * (y > 0), '#17181a', 0.4)
    T = t.astype(np.float32)
    quarter = np.floor((a + PI) / (PI / 2)) % 2
    s.over(T * (z > -12.46) * (z < -11.5) * quarter, '#17181a', 0.4, 0, 0)
    s.over(T * (z > -4.3) * (z < -3.4) * (1 - quarter), '#17181a', 0.4, 0, 0)
    s.over(T * s.edge(z + 8.0, 0.22), '#b01e25', 0.34, 0, 0)
    s.over(T * s.edge(z + 7.62, 0.05), '#17181a', 0.34, 0, 0)
    # 文字は胴に沿って縦に読む（機首が上）
    for c in (PI / 2, -PI / 2, 0.0, PI):
        d = (np.mod(a - c + PI, 2 * PI) - PI) * 1.1
        w = T * (np.abs(d) < 0.7)
        s.text('TSUKUBA', -(z + 6.0), d, 0.62, '#20242b', w, rough=0.35)
        s.text('TF-520', -(z + 10.0), d, 0.5, '#b01e25', w, rough=0.35)
    for q in (-12.46, -10.95, -8.6, -7.0, -5.5, -4.4, -2.6, -0.95):
        s.groove(z - q, 0.007, 0.003, 0.6, T)
        s.rivets(arc, z - q - 0.05, 0.07, 0.008, T, 0.002)
        s.rivets(arc, z - q + 0.05, 0.07, 0.008, T, 0.002)
    for q in np.arange(-PI, PI, PI / 4):
        d = (np.mod(a - q - 0.3 + PI, 2 * PI) - PI) * 1.1
        s.groove(d, 0.003, 0.0012, 0.35, T)
    s.groove(rrect(z, (np.mod(a - 0.9 + PI, 2 * PI) - PI) * 1.1, -10.6, -10.1, -0.2, 0.2, 0.06), 0.006, 0.002, 0.7, T)
    s.groove(z + 13.6, 0.006, 0.002, 0.6, nose * 1.0)
    s.fill(s.on('band'), '#a7abb0', 0.3, 1.0)
    n = s.on('nozzle')
    s.fill(n, '#5d5853', 0.42, 1.0)
    s.over(n * step(-0.1, 0.35, z) * 0.7, '#3a2f3c', 0.5)
    s.over(n * (np.sum(s.N[:, :2] * s.P[:, :2], 1) < 0), '#141210', 0.85, 0.2)
    F = fin.astype(np.float32)
    rad = np.hypot(x, y)
    s.rivets(z, rad - 1.32, 0.09, 0.008, F, 0.002)
    s.rivets(rad, z + 0.25 - 0.2 * rad, 0.09, 0.008, F, 0.002)
    s.over(sk * step(-0.4, 0.0, z) * 0.6, '#0e0d0c', 0.85)
    aged(s, t | nose | fin | sk, 1.0)
    s.dirt(T * step(-2.4, -0.6, z) * np.clip(0.4 + s.noise((7, 7, 0.8), 4), 0, 1) * 0.35, '#3a332c', 0.7)


def drone(s):
    s.P /= 1.6
    s.texel /= 1.6
    x, y, z = s.x, s.y, s.z
    b = s.on('shell')
    s.fill(b, '#ffffff', 0.46, 0.0, 1)
    s.h += b * 0.00012 * s.noise(900, 2)
    s.shade(1 + b * 0.05 * s.noise(18, 3))
    B = b.astype(np.float32) * (np.abs(x) < 0.16) * (np.abs(z) < 0.39)
    s.groove(y - 0.463 - 0.02 * z, 0.0022, 0.0015, 0.7, B)
    s.groove(rrect(x, z, -0.092, 0.092, -0.1, 0.29, 0.03), 0.0022, 0.0015, 0.75, B * (s.N[:, 1] > 0.5))
    s.text('TF-Z', x, -(z + 0.2), 0.034, '#c9ccd0', B * (s.N[:, 1] > 0.6), rough=0.35)
    s.over(s.edge(z + 0.262, 0.0025) * (np.abs(x) < 0.06) * B * (s.N[:, 1] > 0.6), '#e0862a', 0.4, 0, 0)
    for q in (0.0, 0.03, 0.06, 0.09):
        s.over(s.edge(z - 0.18 - q, 0.006) * (np.abs(np.abs(x) - 0.118) < 0.016) * B * (s.N[:, 1] > 0.5), '#08090a', 0.8, 0, 0)
    t = s.on('battery')
    s.fill(t, '#2f3338', 0.42)
    for i in range(4):
        s.over(s.fill_to(np.hypot(x + 0.03 - 0.02 * i, z - 0.03) - 0.0045) * t, '#5ff08a', 0.3)
    s.text('INTELLIGENT BATTERY', x, -(z - 0.12), 0.01, '#9aa0a6', t * (s.N[:, 1] > 0.6))
    m = s.on('motor')
    s.fill(m, '#8d9196', 0.3, 1.0)
    rr = np.hypot(np.abs(x) - 0.5, np.abs(z) - 0.56)
    s.over(m * (rr > 0.03) * (np.abs(y - 0.535) < 0.016) * (0.5 + 0.5 * np.sin(np.arctan2(np.abs(z) - 0.56, np.abs(x) - 0.5) * 18) > 0.35), '#7a4620', 0.4, 0.9)
    s.over(s.edge(y - 0.558, 0.003) * m, '#e0862a', 0.35, 0.4)
    k = s.on('blade')
    s.fill(k, '#1e2023', 0.42)
    tip = np.hypot(np.abs(x) - 0.5, np.abs(z) - 0.56)
    s.over(s.edge(tip - 0.238, 0.013) * k, '#e0862a', 0.4)
    c = s.on('camera')
    s.fill(c, '#3a3d41', 0.35, 0.6)
    s.P *= 1.6
    s.texel *= 1.6


def paper(s):
    x, y, z = s.x, s.y, s.z
    p = s.on('paper')
    s.fill(p, '#f1efe8', 0.86, 0, 1)
    P = p.astype(np.float32)
    ax = np.abs(x)
    # 折る前の紙の罫線。翼では前縁に対して斜めに走る
    u = z * 0.914 - ax * 0.406
    line = np.abs(np.mod(u, 0.24) - 0.12)
    s.over(s.edge(line, 0.006) * P * (s.N[:, 1] > 0.2) * 0.55, '#7f9fc8', 0.86, 0, 0)
    s.over(s.edge(ax * 0.914 + z * 0.406 - 1.62, 0.007) * P * (s.N[:, 1] > 0.2) * 0.6, '#d98a8a', 0.86, 0, 0)
    fib = s.noise(60, 4)
    s.shade(1 + P * (0.02 * fib + 0.03 * s.noise(2.2, 4)))
    s.h += P * (0.0012 * s.noise(7, 4) + 0.0004 * fib)
    # 折り目と、折り直した跡
    crease = np.abs(ax - 0.03)
    s.shade(1 - P * 0.16 * np.exp(-crease / 0.035) * (y > 0.9))
    for k in (0.457, 0.36):
        d = (z + 4.0) * k - ax
        s.shade(1 - P * 0.10 * np.exp(-np.abs(d) / 0.012))
    d = (z + 4) * 0.23 - ax
    s.h -= P * 0.004 * np.exp(-(d / 0.02) ** 2)
    s.shade(1 - P * 0.12 * np.exp(-np.abs(d) / 0.015))
    s.dirt(P * np.clip(0.8 - s.ao, 0, 1) * 0.5, '#8d897f')
    s.text('KIAI', (x - 1.55) * 0.93 - (z - 2.2) * 0.2, -(z - 2.2) * 0.93 - (x - 1.55) * 0.2, 0.42, '#c23b3b', P * (x > 0.3) * (s.N[:, 1] > 0.2), rough=0.8)
    m = s.on('module')
    s.fill(m, '#26292d', 0.45)
    s.over(s.edge(y - 0.86, 0.012) * m, '#e0862a', 0.4)
    s.fill(s.on('motor'), '#9a9ea3', 0.3, 1.0)
    s.fill(s.on('guard'), '#2f63a6', 0.42)
    s.fill(s.on('blade'), '#a9c8e4', 0.35)


def glider(s):
    x, y, z = s.x, s.y, s.z
    ax = np.abs(x)
    body, wing, tail = s.on('paint'), s.on('wing'), s.on('tail')
    s.fill(body | wing | tail, '#fbfaf5', 0.26, 0, 1)
    W, T, B = wing.astype(np.float32), tail.astype(np.float32), body.astype(np.float32)
    from models_data import CANOPY
    c = poly_dist(z, y, CANOPY)
    out = (x * s.N[:, 0] + (y - 1.0) * s.N[:, 1]) > -0.02
    inner = body & ~out & (z > -2.8) & (z < -0.55) & (y > 0.58)
    s.over(s.fill_to(c - 0.018) * B * (y < 1.5), '#e8e6df', 0.35, 0, 0)
    s.groove(c - 0.02, 0.004, 0.002, 0.7, B)
    # 赤い帯と文字
    s.over(s.fill_to(-(ax - 7.55)) * W, '#b8242b', 0.28, 0, 0)
    fin = tail & (np.abs(s.N[:, 1]) < 0.7) & (ax < 0.1) & (y < 2.5)
    F = fin.astype(np.float32)
    s.over(s.fill_to(-(y - 0.55 * (z - 4.6) - 1.95)) * F, '#b8242b', 0.28, 0, 0)
    side = np.where(x < 0, 1.0, -1.0)
    s.text('TF', (z - 4.95) * side, y - 1.62, 0.34, '#20242b', F, rough=0.3)
    s.text('JA23TF', (z - 1.75) * side, y - 1.12, 0.15, '#20242b', B * (np.abs(s.N[:, 0]) > 0.3) * (z > 0.9), rough=0.3)
    s.over(s.edge(y - 0.93 - 0.02 * z, 0.016) * B * out * (z < 4.6) * (y < 1.1) * (z > -2.9), '#b8242b', 0.28, 0, 0)
    # 舵の隙間・ダイブブレーキ・翼の継ぎ目
    st = np.array([[0, -1.36, 0.96], [0.32, -1.35, 0.95], [3.0, -1.3, 0.84], [5.8, -1.2, 0.64], [7.6, -1.07, 0.44], [8.2, -0.98, 0.34]])
    zl, ch = np.interp(ax, st[:, 0], st[:, 1]), np.interp(ax, st[:, 0], st[:, 2])
    u = (z - zl) / ch
    s.groove((u - 0.8) * ch, 0.007, 0.003, 0.8, W * (ax > 0.4) * (ax < 7.9))
    for q in (0.4, 4.6, 7.9):
        s.groove(ax - q, 0.006, 0.003, 0.8, W * (u > 0.8))
    s.groove(rrect(ax, (u - 0.52) * ch, 2.6, 3.9, -0.035, 0.035, 0.006), 0.005, 0.003, 0.8, W * (s.N[:, 1] > 0))
    s.groove(ax - 0.42, 0.003, 0.001, 0.5, W)
    s.groove(ax - 6.0, 0.003, 0.001, 0.5, W)
    H = (tail & ~fin).astype(np.float32) * (y > 2.4)
    s.groove(z - 5.0, 0.007, 0.003, 0.8, H)
    s.groove(z - (4.72 + 0.12 * (y - 1.2)) - 0.28, 0.007, 0.003, 0.8, F)
    s.groove(z - 0.42, 0.003, 0.001, 0.5, B * out)
    s.groove(ax, 0.0025, 0.0008, 0.35, B * out)
    aged(s, body | wing | tail, 0.7)
    s.fill(inner, '#8e8b85', 0.9)
    p = s.on('panel')
    s.fill(p, '#232527', 0.7)
    for gx, gy, gr in ((-0.06, 1.1, 0.036), (0.05, 1.1, 0.036), (-0.06, 1.0, 0.036), (0.05, 1.0, 0.036), (0, 0.89, 0.044)):
        g = np.hypot(x - gx, y - gy)
        s.over(s.fill_to(g - gr) * p * (s.N[:, 2] > 0.4), '#08090a', 0.15)
        s.over(s.edge(g - gr * 0.8, 0.003) * p * (s.N[:, 2] > 0.4), '#dcdcd4', 0.5)


def heli(s):
    x, y, z = s.x, s.y, s.z
    ax = np.abs(x)
    b = s.on('paint')
    s.fill(b, '#ffffff', 0.27, 0, 1)
    out = (x * s.N[:, 0] + (y - 1.7) * s.N[:, 1] + z * s.N[:, 2] * 0.3) > -0.02
    inner = b & ~out & (z > -2.1) & (z < 1.0) & (y > 0.84) & (y < 2.6) & (ax < 0.86)
    B = (b & ~inner).astype(np.float32)
    # 白い下腹と、尾へ抜ける帯
    c = np.interp(z, [-2.2, -1.2, 0.4, 1.4, 2.4, 5.3], [1.12, 1.1, 1.16, 1.5, 1.88, 2.06])
    hull = B * (y < 2.62) * (z < 5.4)
    main = hull * ((ax > 0.02) | (y < 1.6))
    s.over(s.fill_to(y - c) * main * (z < 5.35) * (y < 2.2), WHITE, 0.28, 0, 0)
    s.over(s.edge(y - c - 0.045, 0.014) * main * (z < 5.2), WHITE, 0.28, 0, 0)
    fin = B * (z > 4.7) * (ax < 0.09) * (np.abs(s.N[:, 1]) < 0.8)
    s.over(s.fill_to(-(y - 2.72 - 0.5 * (z - 5.2))) * fin, WHITE, 0.28, 0, 0)
    side = np.where(x < 0, 1.0, -1.0)
    s.text('JA7TF', (z - 3.2) * side, y - 2.1, 0.17, '#f1efe8', B * (np.abs(s.N[:, 0]) > 0.4) * (z > 2.2), rough=0.3)
    # 扉・継ぎ目・リベット
    from models_data import HELI_WINDOWS
    for k, poly in HELI_WINDOWS.items():
        d = poly_dist(z, y, poly)
        s.over(s.fill_to(d - 0.02) * B * (z < 0.8) * (y < 2.5), '#1d1f22', 0.7, 0, 0)
    for poly in ([(-1.24, 0.98), (-1.14, 0.88), (-0.34, 0.86), (-0.24, 0.94), (-0.24, 2.36), (-0.36, 2.42), (-0.88, 2.4), (-1.24, 1.42)], [(-0.24, 0.94), (-0.12, 0.86), (0.6, 0.9), (0.72, 1.0), (0.6, 2.3), (0.46, 2.38), (-0.12, 2.42), (-0.24, 2.36)]):
        s.groove(poly_dist(z, y, poly), 0.006, 0.003, 0.72, hull * (ax > 0.3))
    for q in (0.86, 1.42, 1.98, 2.9, 3.8, 4.7):
        s.groove(z - q, 0.003, 0.001, 0.4, B * (y < 2.6))
        s.rivets(y + x, z - q - 0.014, 0.036, 0.0032, B * (y < 2.6))
    cowl = B * (y > 2.62) * (z < 2)
    for q in (-0.6, 0.5, 1.15):
        s.groove(z - q, 0.005, 0.002, 0.6, cowl)
        s.rivets(y + x, z - q - 0.03, 0.08, 0.006, cowl, 0.0012)
    aged(s, b & ~inner, 1.0)
    soot = B * step(1.2, 2.4, z) * step(2.0, 2.3, y) * step(4.4, 2.6, z)
    s.dirt(soot * np.clip(0.5 + s.noise((6, 6, 0.8), 4), 0, 1) * 0.4, '#2c2723', 0.75)
    s.fill(inner, '#8f8a81', 0.92)
    g = s.on('grille')
    s.fill(g, '#1a1b1d', 0.6, 0.5)
    s.h += g * 0.004 * np.sin((y + z) * 2 * PI / 0.022) * np.sin((y - z) * 2 * PI / 0.022)
    s.shade(1 + g * 1.4 * np.clip(np.sin((y + z) * 2 * PI / 0.022) * np.sin((y - z) * 2 * PI / 0.022), 0, 1))
    r = s.on('rotor')
    s.fill(r, '#34373b', 0.5)
    main_r = np.hypot(x, z + 0.2)
    isr = r & (z < 4.9) & (y > 3.2)
    s.over(s.edge(main_r - 4.35, 0.12) * isr, '#d8a915', 0.45)
    s.over(s.edge(main_r - 4.62, 0.09) * isr, '#c9c8c2', 0.45)
    tr = np.hypot(y - 2.55, z - 5.2)
    s.over(s.edge(np.mod(tr, 0.2) - 0.1, 0.05) * (r & ~isr) * (tr > 0.25), '#c9c8c2', 0.45)
    s.shade(1 + r * 0.25 * s.noise((3, 20, 3), 4))
    s.fill(s.on('skid'), '#c4c6c8', 0.4)
    aged(s, s.on('skid'), 1.4)
    p = s.on('panel')
    s.fill(p, '#26282b', 0.75)
    for gx in (-0.2, -0.07, 0.07, 0.2):
        for gy in (1.12, 1.25, 1.36):
            q = np.hypot(x - gx, y - gy)
            s.over(s.fill_to(q - 0.045) * p * (s.N[:, 2] > 0.4), '#07080a', 0.15)
            s.over(s.edge(q - 0.036, 0.004) * p * (s.N[:, 2] > 0.4), '#dcdcd4', 0.5)


def broom(s):
    x, y, z = s.x, s.y, s.z
    w = s.on('wood')
    k = wood(s, w, 2, 34, 1.0, 0.6)
    s.fill(w, '#ffffff', 0.62, 0, 1)
    s.shade(np.where(w, k * 1.15, 1))
    for q in (-1.55, 0.75):
        s.shade(1 - w * 0.6 * np.exp(-((z - q) / 0.05) ** 2))
    s.rough -= w * 0.14 * step(-1.1, -0.8, z) * step(-0.5, -0.7, z)
    t = s.on('thatch')
    s.fill(t, '#4a3517', 0.95)
    s.shade(1 + t * 1.3 * s.noise((70, 70, 2.2), 3))
    s.h += t * 0.006 * s.noise((70, 70, 2.2), 3)
    r = s.on('rope')
    s.fill(r, '#8a7148', 0.95)
    a = np.arctan2(y - 1.2, x)
    s.shade(np.where(r, 0.65 + 0.5 * (0.5 + 0.5 * np.sin(a * 46 + z * 900)), 1))
    s.h += r * 0.0015 * np.sin(a * 46 + z * 900)
    n, f = s.noise(7, 4), s.noise(60, 3)
    for m, c, ro in (('robe', '#23222b', 0.9), ('cape', '#1f1b2b', 0.88), ('hat', '#201e27', 0.9), ('band', '#6b3f7c', 0.6), ('boot', '#2b1c14', 0.45), ('hairred', '#6e2f16', 0.5)):
        q = s.on(m)
        s.fill(q, c, ro)
        s.shade(1 + q * (0.18 * n + 0.10 * f))
        if m in ('robe', 'cape', 'hat'):
            fabric(s, q, 700, 0.00025)
    cape = s.on('cape')
    s.over(cape * (s.N[:, 1] < -0.05), '#54306b', 0.7)
    s.h += s.on('hairred') * 0.002 * s.noise((90, 90, 10), 3)
    s.shade(1 + s.on('hairred') * 0.4 * s.noise((90, 90, 10), 3))
    q = s.on('tights')
    s.fill(q, '#1d1a22', 0.85)
    s.over(q * s.fill_to((np.abs(np.mod(y + z * 0.4, 0.11) - 0.055) - 0.0275)), '#7a4a92', 0.85)


def carpet(s):
    x, y, z = s.x, s.y, s.z
    r = s.on('rug')
    s.fill(r, '#ffffff', 0.95, 0, 1)
    R = r.astype(np.float32) * (s.N[:, 1] > -0.2)
    navy, gold, cream, dark, teal = '#1c2a4a', '#b98f3e', '#d9c9a0', '#2a1414', '#2f5f5a'
    ax, az = np.abs(x), np.abs(z)
    d = np.minimum(1.3 - ax, 2.1 - az)
    par = np.where(1.3 - ax < 2.1 - az, z, x)

    def flower(u, v, rad, col, core, w, n=8):
        q, t = np.hypot(u, v), np.arctan2(v, u + 1e-9)
        s.over(s.fill_to(q - rad * (0.78 + 0.22 * np.cos(t * n))) * w, col, None, None, 0)
        s.over(s.fill_to(q - rad * 0.62 * (0.8 + 0.2 * np.cos(t * n + PI))) * w, core, None, None, 0)
        s.over(s.fill_to(q - rad * 0.24) * w, gold, None, None, 0)

    def cell(v, p):
        return v - np.round(v / p) * p

    # 中の地: 蔓草と小花
    f = R * (d > 0.42)
    sx, sz = np.abs(x), np.abs(z)
    vine = np.sin(sz * 11 + 1.8 * np.sin(sx * 9)) * np.cos(sx * 13 - 1.2 * np.sin(sz * 6))
    s.over(s.edge(vine * 0.07, 0.007) * f * 0.9, gold, None, None, 0)
    odd = np.floor(sz / 0.21 + 0.5) % 2
    flower(cell(sx - 0.13 * odd, 0.26), cell(sz, 0.21), 0.052, cream, navy, f, 6)
    flower(cell(sx - 0.13 * (1 - odd), 0.26), cell(sz, 0.21), 0.034, teal, cream, f, 5)
    # 四すみの飾りと中央のメダリオン
    for cx, cz, k in ((0.0, 0.0, 1.0), (0.9, 1.7, 0.92)):
        u, v = (sx - cx) / 0.6 / k, (sz - cz) / 0.92 / k
        q, t = np.hypot(u, v), np.arctan2(v, u + 1e-9)
        q = q * (1 + 0.075 * np.cos(t * 16) + 0.05 * np.cos(t * 8))
        m = 0.7 * k
        for e, col in ((1.0, gold), (0.965, navy), (0.72, gold), (0.69, cream), (0.45, gold), (0.42, None), (0.2, gold), (0.16, navy)):
            w = s.fill_to((q - e) * m) * f
            s.over(w, col or '#ffffff', None, None, 0 if col else 1)
        ring = f * (q > 0.74) * (q < 0.95)
        flower(cell(t * 0.84, 0.33), (q - 0.845) * m, 0.05, cream, '#8a2a30', ring, 6)
        ring = f * (q > 0.46) * (q < 0.68)
        flower(cell(t * 0.57, 0.225), (q - 0.57) * m, 0.045, navy, gold, ring, 6)
    # 縁の帯
    b = R * (d < 0.42)
    s.over(b, navy, None, None, 0)
    for lo, hi, col in ((0.0, 0.03, dark), (0.03, 0.05, gold), (0.05, 0.1, cream), (0.1, 0.115, gold), (0.315, 0.33, gold), (0.33, 0.395, cream), (0.395, 0.42, gold)):
        s.over(s.fill_to(np.abs(d - (lo + hi) / 2) - (hi - lo) / 2) * R, col, None, None, 0)
    w = R * (d > 0.115) * (d < 0.315)
    s.over(s.edge(d - 0.215 - 0.06 * np.sin(par * 2 * PI / 0.42), 0.008) * w, gold, None, None, 0)
    flower(cell(par, 0.42), d - 0.215, 0.078, '#8a2a30', cream, w, 8)
    flower(cell(par - 0.21, 0.42), d - 0.215, 0.055, teal, cream, w, 6)
    for lo, col, p in ((0.075, navy, 0.09), (0.3625, '#8a2a30', 0.1)):
        s.over(s.fill_to(np.abs(cell(par, p)) + np.abs(d - lo) - 0.022) * R, col, None, None, 0)
    # 毛足・織りむら・すり切れ
    s.shade(1 + r * (0.10 * s.noise((1.5, 1.5, 22), 3) + 0.10 * s.noise(110, 2) + 0.08 * s.noise(3, 3)))
    s.h += r * (0.0011 * s.noise(90, 2) + 0.0005 * np.sin(z * 2 * PI / 0.022))
    s.over(r * (s.N[:, 1] < -0.2), '#6b5238', 0.95, None, 0)
    n, f2 = s.noise(9, 4), s.noise(70, 3)
    for m, c, ro in (('vest', '#2f5d4d', 0.85), ('sirwal', '#d2c6ab', 0.92), ('slipper', '#8e2426', 0.6), ('turban', '#d9d3c4', 0.92), ('cushion', '#7a2f52', 0.75)):
        q = s.on(m)
        s.fill(q, c, ro)
        s.shade(1 + q * (0.13 * n + 0.07 * f2))
        fabric(s, q, 600, 0.0003)
    v = s.on('vest')
    s.over(s.edge(np.abs(x) - 0.035, 0.012) * v * (s.N[:, 2] < -0.2) * (y > 1.1), gold, 0.4, 0.6)
    c = s.on('cushion')
    s.over(s.edge(np.abs(x) - np.abs(z - 0.93), 0.008) * c * (s.N[:, 1] > 0.3), gold, 0.5, 0.4)
    s.over(s.edge(y - 0.96, 0.012) * c, gold, 0.5, 0.4)


def blimp(s):
    x, y, z = s.x, s.y, s.z
    e, fin, g = s.on('envelope'), s.on('fin'), s.on('gondola')
    s.fill(e, '#f6f5f0', 0.44, 0, 1)
    s.fill(fin, '#f6f5f0', 0.4, 0, 1)
    s.fill(g, '#cfd2d4', 0.3)
    E = e.astype(np.float32)
    a = np.arctan2(y - 3.6, x)
    r = np.hypot(x, y - 3.6)
    navy = '#1b2f55'
    c = np.interp(z, [-6.2, -4, 0, 4, 6.4], [-0.9, -0.95, -0.82, -0.62, -0.4])
    d = (np.abs(np.arctan2(y - 3.6, np.abs(x))) * np.sign(y - 3.6) - c) * r
    s.over(s.fill_to(np.abs(d) - np.interp(z, [-6.2, -3, 3, 6.4], [0.12, 0.34, 0.26, 0.06])) * E, navy, 0.42, 0, 0)
    s.over(s.edge(d - np.interp(z, [-6.2, -3, 3, 6.4], [0.12, 0.34, 0.26, 0.06]) - 0.13, 0.035) * E, '#b8242b', 0.42, 0, 0)
    side = np.where(x < 0, 1.0, -1.0)
    s.text('TSUKUBA FLIGHT', (z + 0.35) * side, (np.arctan2(y - 3.6, np.abs(x)) - 0.13) * r, 0.66, navy, E, rough=0.42)
    # 布の継ぎ目。縦 24 枚、輪切りは 1.1 m ごと
    k = a / (2 * PI) * 24
    s.groove((k - np.round(k)) / 24 * 2 * PI * r, 0.014, 0.004, 0.28, E)
    s.groove(z - np.round(z / 1.1) * 1.1, 0.012, 0.004, 0.24, E)
    s.h += E * 0.012 * s.noise(1.6, 3)
    s.shade(1 + E * (0.03 * s.noise(0.7, 4) + 0.02 * s.noise(6, 3)))
    streak = np.clip(s.noise(1, 4, p=np.stack([a * 14, y * 0.25, z * 4], 1).astype(np.float32)), 0, 1)
    s.dirt(E * streak * step(0.4, -0.9, (y - 3.6) / 2.7) * 0.28, '#6d675c', 0.6)
    F = fin.astype(np.float32)
    rad = np.hypot(x, y - 3.6)
    hinge = z - (5.05 + 0.12 * (rad - 1.2))
    s.groove(hinge, 0.02, 0.006, 0.8, F)
    s.over(s.fill_to(-hinge) * F, navy, 0.4, 0, 0)
    q = np.mod(rad, 0.42) - 0.21
    s.h += F * 0.006 * np.exp(-(q / 0.03) ** 2)
    s.shade(1 - F * 0.05 * np.exp(-(q / 0.03) ** 2))
    from models_data import GONDOLA_WINDOWS
    G = g.astype(np.float32)
    for poly in GONDOLA_WINDOWS:
        s.over(s.fill_to(poly_dist(z, y, poly) - 0.014) * G * (np.abs(x) < 0.5), '#1d1f22', 0.6)
    s.over(s.edge(y - 0.6, 0.035) * G * (np.abs(x) < 0.5), navy, 0.3)
    s.groove(rrect(z, y, -0.8, -0.28, 0.42, 1.1, 0.05), 0.005, 0.002, 0.7, G * (x < 0) * (x > -0.5))
    s.rivets(z, y - 0.52, 0.04, 0.0035, G)
    aged(s, g | fin, 1.0)
    s.fill(s.on('blade'), '#1b1c1e', 0.42)
    b = s.on('blade')
    s.over(s.edge(np.hypot(np.abs(x) - 0.75, y - 0.75) - 0.5, 0.035) * b, '#d8a915', 0.42)
    s.fill(s.on('panel'), '#26282a', 0.75)


def balloon(s):
    x, y, z = s.x, s.y, s.z
    a, r = np.arctan2(z, x), np.hypot(x, z)
    e = s.on('envelope')
    s.fill(e, '#ffffff', 0.55, 0, 1)
    E = e.astype(np.float32)
    k = a / (2 * PI) * 24
    cream, navy = '#ded3b8', '#25355c'
    v = (y - 5.1) / 15.6
    # 帯ごとに段々にずれる、熱気球らしい模様。1 画素の中の 4 点で平均して、境目をなめらかにする
    pale, deep = np.zeros_like(y), np.zeros_like(y)
    for i, j in ((-1, -1), (1, -1), (-1, 1), (1, 1)):
        y1 = y + i * 0.25 * s.texel
        n = np.floor(k + j * 0.25 * s.texel / np.maximum(r, 0.2) / (2 * PI) * 24) % 24
        t = np.mod(n + np.floor(y1 / 0.78), 6)
        v1 = (y1 - 5.1) / 15.6
        mid = (v1 > 0.2) & (v1 < 0.86)
        pale += 0.25 * ((mid & (t < 2)) | ((v1 >= 0.86) & (n % 2 == 0)))
        deep += 0.25 * (mid & (t == 2))
    s.over(E * pale, cream, 0.55, 0, 0)
    s.over(E * deep / np.maximum(1 - pale, 0.25), navy, 0.55, 0, 0)
    s.over(E * s.edge(v * 15.6 - 0.2 * 15.6, 0.16), navy, 0.55, 0, 0)
    s.over(E * s.edge(v * 15.6 - 0.86 * 15.6, 0.16), navy, 0.55, 0, 0)
    s.over(E * (v < 0.09), '#3a3a3a', 0.8, 0, 0)
    # 縫い目の帯、横の縫い目、布のしわ
    d = (k - np.round(k)) / 24 * 2 * PI * r
    s.dirt(s.edge(d, 0.018) * E * 0.65, '#3b352c', 0.7)
    s.groove(y - np.round(y / 0.78) * 0.78, 0.012, 0.004, 0.22, E)
    wr = s.noise(1, 4, p=np.stack([a * 40, y * 0.9, r * 0.9], 1).astype(np.float32))
    s.h += E * (0.028 * wr * np.exp(-np.abs(d) / 0.3) + 0.012 * s.noise(2.2, 4))
    s.shade(1 + E * (0.07 * wr + 0.05 * s.noise(0.5, 3)))
    li = s.on('lining')
    s.fill(li, '#ffffff', 0.7, 0, 0.8)
    s.shade(np.where(li, 0.5, 1))
    c = s.on('scoop')
    s.fill(c, '#2f3134', 0.8)
    s.shade(1 + c * 0.3 * s.noise((8, 2, 8), 3))
    sl = s.on('sleeve')
    s.fill(sl, '#23406e', 0.85)
    s.h += sl * 0.004 * np.abs(np.sin(y * PI / 0.16))
    s.shade(1 - sl * 0.35 * np.exp(-np.abs(np.sin(y * PI / 0.16)) * 6))
    w = s.on('wicker')
    s.fill(w, '#8a5d33', 0.75)
    u = np.where(np.abs(s.N[:, 0]) > np.abs(s.N[:, 2]), z, x)
    m = weave(s, w, u, y, 0.05, 0.024, 0.007)
    s.shade(np.where(w, m * 1.15, 1))
    s.shade(1 + w * 0.2 * s.noise(5, 3))
    le = s.on('leather')
    s.fill(le, '#3f2616', 0.5)
    s.shade(1 + le * (0.25 * s.noise(10, 4)))
    s.h += le * 0.0006 * s.noise(90, 3)
    s.rivets(x + z, y - 1.02, 0.03, 0.003, le * 1.0, 0.001)


def kotatsu(s):
    x, y, z = s.x, s.y, s.z
    f = s.on('futon')
    s.fill(f, '#ffffff', 0.95, 0, 1)
    F = f.astype(np.float32)
    # 布の面に沿った座標。側面では、縁からの距離を下へ延ばす
    ax, az = np.abs(x), np.abs(z)
    onx = ax > az
    u = np.where(onx, z, x)
    v = np.where(onx, ax, az) - y * 0.9
    # 麻の葉ふうの模様と、縫い目のふくらみ
    p = 0.3
    gu, gv = u / p, v / p
    cu, cv = np.abs(gu - np.round(gu)), np.abs(gv - np.round(gv))
    q = np.hypot(cu, cv)
    star = s.edge((cu - cv) * p, 0.006) + s.edge(cu * p, 0.005) + s.edge(cv * p, 0.005) + s.edge((q - 0.36) * p, 0.007)
    s.over(np.clip(star, 0, 1) * F * 0.85, '#dcc9a0', 0.95, 0, 0)
    t = np.hypot(cu - 0.5, cv - 0.5)
    s.over(s.fill_to((t - 0.13) * p) * F * 0.9, '#c99a3c', 0.95, 0, 0)
    s.over(s.fill_to((t - 0.07) * p) * F, '#2c3f63', 0.95, 0, 0)
    puff = np.abs(np.sin(PI * (gu + gv))) * np.abs(np.sin(PI * (gu - gv)))
    s.h += F * (0.012 * puff**0.5 + 0.0006 * s.noise(160, 2))
    s.shade(1 - F * 0.16 * (1 - puff**0.4))
    hem = F * step(0.27, 0.235, y)
    s.over(hem, '#33241f', 0.9, 0, 0)
    s.over(F * (s.N[:, 1] < -0.35) * (y > 0.2), '#b9ab90', 0.95, 0, 0)
    s.shade(1 + F * (0.06 * s.noise(4, 4) + 0.05 * s.noise(120, 2)))
    w = s.on('wood')
    s.fill(w, '#a8713f', 0.34)
    s.shade(np.where(w, wood(s, w, 0, 13, 2.0, 0.55) * 1.12, 1))
    s.over(w * (np.abs(s.N[:, 1]) < 0.5) * 0.4, '#5a371b', 0.45)
    s.over(w * s.fill_to(np.abs(np.hypot(x + 0.1, z - 0.42) - 0.045) - 0.003) * 0.4, '#5b3a1f', 0.4)
    s.fill(s.on('under'), '#3b2a1e', 0.8)
    b = s.on('basket')
    s.fill(b, '#b08a4c', 0.7)
    a, r = np.arctan2(z - 0.16, x - 0.26), np.hypot(z - 0.16, x - 0.26)
    s.shade(np.where(b, weave(s, b, a * 0.2, r + y, 0.022, 0.0125, 0.003) * 1.2, 1))
    m = s.on('mikan')
    s.fill(m, '#e0761a', 0.38)
    pit = s.noise(170, 2)
    s.h += m * 0.0009 * np.minimum(pit, 0.1)
    s.shade(1 + m * (0.10 * s.noise(16, 3) + 0.10 * np.minimum(pit, 0)))
    c = s.on('cup')
    s.fill(c, '#c9d3cf', 0.18)
    s.over(s.edge(np.mod(y - 0.762, 0.03) - 0.02, 0.0022) * c * (y > 0.785), '#2a4a7c', 0.18)
    s.over(s.edge(y - 0.846, 0.003) * c, '#6b4a2a', 0.25)
    q = s.on('pot')
    s.fill(q, '#5a2f22', 0.35)
    s.shade(1 + q * 0.2 * s.noise(30, 3))
    k = s.on('book')
    s.fill(k, '#e8e2d2', 0.4)
    up = k & (s.N[:, 1] > 0.5)
    s.over(up * 1.0, '#2c6e8c', 0.3)
    c14, s14 = np.cos(np.radians(-14)), np.sin(np.radians(-14))
    bx, bz = (x + 0.45) * c14 + (z - 0.02) * s14, -(x + 0.45) * s14 + (z - 0.02) * c14
    s.over(s.fill_to(np.hypot(bx, bz - 0.02) - 0.055) * up, '#e9b93a', 0.3)
    s.text('SORA', bx, -(bz + 0.085), 0.034, '#f4f1e8', up * 1.0, rough=0.3)
    s.fill(s.on('duct'), '#3a3d41', 0.42, 0.6)
    aged(s, s.on('duct'), 1.0)
    s.fill(s.on('fan'), '#22262b', 0.45)


PAINTERS = dict(
    prop=(prop, 2048), mamachari=(mamachari, 2048), ufo=(ufo, 2048), rocket=(rocket, 2048), drone=(drone, 1024), paper=(paper, 2048), glider=(glider, 2048),
    heli=(heli, 2048), broom=(broom, 1024), carpet=(carpet, 2048), blimp=(blimp, 2048), balloon=(balloon, 2048), kotatsu=(kotatsu, 2048),
)

if __name__ == '__main__':
    work, out, names = sys.argv[1:4]
    os.makedirs(out, exist_ok=True)
    for name in PAINTERS if names == 'all' else names.split(','):
        fn, size = PAINTERS[name]
        s = Skin(f'{work}/{name}.npz', size)
        common(s)
        fn(s)
        s.write(f'{out}/{name}', soft=name in ('balloon', 'blimp', 'kotatsu', 'carpet', 'ufo', 'paper'))
        print('PAINTED', name, f'{s.mpt * 1000:.1f} mm/px', s.mats)
