"""13 種類の乗り物の形。前が -z、上が +y、原点は機体の一番下（ロケットは尾部）。大きさはゲームの当たり判定に合わせる。"""
import math

import numpy as np

from models_data import CANOPY, GONDOLA_WINDOWS, HELI_WINDOWS, PROP_WINDOWS
from shapes import PI, apply, ball, body, boolean, box, copy, curve, lathe, loft, join, melt, move, pchip, person, prism, rot, rough_up, round_tip, section, spread, surface_of, tube, wing

# 小型プロペラ機の胴体の断面 [z, 上, 下, 半幅, 上の丸み, 下の丸み]。塗りの道具（paint.py）も同じ表を使う
PROP_BODY = [
    [-3.2, 1.86, 0.80, 0.545, 2.7, 3.0],
    [-3.0, 1.90, 0.77, 0.560, 2.7, 3.2],
    [-2.8, 2.07, 0.75, 0.570, 3.2, 3.4],
    [-2.55, 2.28, 0.73, 0.578, 4.2, 3.6],
    [-2.3, 2.43, 0.72, 0.580, 6.0, 3.8],
    [-1.9, 2.475, 0.715, 0.578, 7.5, 3.8],
    [-1.1, 2.46, 0.72, 0.568, 7.0, 3.8],
    [-0.5, 2.38, 0.745, 0.540, 5.0, 3.6],
    [0.0, 2.21, 0.80, 0.488, 3.6, 3.3],
    [0.5, 2.00, 0.88, 0.425, 2.6, 3.0],
    [1.2, 1.86, 1.00, 0.345, 2.4, 2.7],
    [2.2, 1.77, 1.17, 0.240, 2.2, 2.5],
    [3.2, 1.70, 1.33, 0.140, 2.1, 2.3],
    [3.85, 1.65, 1.43, 0.070, 2.0, 2.0],
    [4.02, 1.62, 1.47, 0.030, 2.0, 2.0],
]
PROP_COWL = [
    [-4.27, 1.60, 1.12, 0.30, 2.5, 2.5],
    [-4.25, 1.65, 1.06, 0.37, 2.5, 2.6],
    [-4.17, 1.71, 0.99, 0.435, 2.5, 2.7],
    [-4.0, 1.76, 0.92, 0.485, 2.6, 2.8],
    [-3.65, 1.82, 0.85, 0.525, 2.7, 2.9],
    [-3.212, 1.86, 0.80, 0.546, 2.7, 3.0],
]

def spat(kit, c, r, w, mat='paint', length=1.0, strut=None):
    """車輪とスパッツ（流線形の覆い）。c は車軸"""
    x, y, z = c
    kit.add(lathe([[r * 0.45, -w / 2], [r * 0.8, -w * 0.5], [r * 0.96, -w * 0.36], [r, -w * 0.12], [r, w * 0.12], [r * 0.96, w * 0.36], [r * 0.8, w * 0.5], [r * 0.45, w / 2]], 28, 'x', (x, y, z)), 'rubber', dens=0.7)
    L = length
    st = [[-0.44, 0.02, -0.03, 0.012], [-0.42, 0.08, -0.08, 0.05], [-0.34, 0.17, -0.15, 0.094], [-0.18, 0.25, -0.19, 0.12], [0.0, 0.265, -0.195, 0.124], [0.2, 0.225, -0.17, 0.106], [0.42, 0.125, -0.115, 0.06], [0.6, 0.045, -0.065, 0.02], [0.64, 0.01, -0.04, 0.004]]
    st = [[z + a * L, y + 0.1 * L + b * L, y + 0.1 * L + d * L, h * L, 2.2, 2.6] for a, b, d, h in st]
    shell = kit.mesh(*body(st, spread(st[0][0], st[-1][0], 26), 28, cx=x))
    boolean(shell, kit.mesh(*lathe([[0.001, -w * 0.6], [r * 1.03, -w * 0.6], [r * 1.03, w * 0.6], [0.001, w * 0.6]], 28, 'x', (x, y, z))))
    kit.add(shell, mat, smooth=50)


def blade(r0, r1, chord, twist, thick=0.1, n=14):
    """プロペラの羽根。+x へ伸び、回転面は xy"""
    st = []
    for u in np.linspace(0, 1, n):
        r = r0 + (r1 - r0) * u
        c = np.interp(u, [0, 0.12, 0.4, 0.8, 0.95, 1], np.array(chord) if not np.isscalar(chord) else chord * np.array([0.55, 0.75, 1.0, 0.86, 0.66, 0.2]))
        t = np.interp(u, [0, 0.15, 0.5, 1], [0.5, 0.22, 0.11, 0.07]) * thick / 0.1
        st.append([r, 0, -c * 0.42, c, t, np.interp(u, [0, 1], twist)])
    v, f = wing(st, 18, 'x', 0.03)
    return rot((v, f), 'x', 90)


def prop(kit):
    st = np.array(PROP_BODY)
    zs = np.r_[spread(-3.2, -2.2, 14, 0), spread(-2.2, 0.6, 24, 0)[1:], spread(0.6, 4.02, 18, 0.2)[1:]]
    hull = kit.mesh(*body(PROP_BODY, zs, 72))
    whole = copy(hull)
    # 室内をくり抜き、窓を開ける
    room = st.copy()
    room[:, 1] -= 0.03
    room[:, 2] += 0.16
    room[:, 3] -= 0.035
    boolean(hull, kit.mesh(*body(room, spread(-3.1, 0.75, 34, 0), 48)))
    glass = copy(whole)
    holes = None
    for k, poly in PROP_WINDOWS.items():
        p = kit.mesh(*prism(poly, -1.2, 1.2, 'x', 0.0 if k == 'windshield' else 0.075, 7))
        boolean(hull, p, keep=True)
        if holes is None:
            holes = p
        else:
            boolean(holes, p, 'UNION')
    boolean(glass, holes, 'INTERSECT')
    kit.add(surface_of(glass, whole), 'glass', smooth=60)
    kit.add(hull, 'paint', smooth=42)
    # エンジンカウル。前の空気取り入れ口と、下の排気の隙間
    cowl = kit.mesh(*body(PROP_COWL, spread(-4.27, -3.212, 26, 0.5), 72))
    for s in (-1, 1):
        boolean(cowl, kit.mesh(*ball((s * 0.235, 1.43, -4.27), (0.118, 0.085, 0.3), 24, 12, 0.8)))
    boolean(cowl, kit.mesh(*ball((0, 1.105, -4.24), (0.15, 0.045, 0.16), 24, 10, 0.7)))
    boolean(cowl, kit.mesh(*box((0, 0.8, -3.24), (0.5, 0.08, 0.16))))
    kit.add(cowl, 'paint', smooth=45)
    kit.add(ball((0, 1.11, -4.2), (0.12, 0.05, 0.05), 16, 8), 'lamp', dens=0)
    kit.add(tube([(0.2, 0.9, -3.45), (0.21, 0.76, -3.38), (0.22, 0.7, -3.26)], 0.028, 12, 8), 'exhaust', dens=0.6)
    # スピナー（回っても同じ形なので動かさない）
    kit.add(lathe([[0.002, -4.66], [0.05, -4.645], [0.1, -4.59], [0.14, -4.5], [0.163, -4.4], [0.168, -4.3], [0.15, -4.29], [0.02, -4.288]], 36, at=(0, 1.45, 0)), 'spinner')
    # 主翼（1 枚で左右をつなぐ）
    half = [[0.0, 2.455, -2.42, 1.63, 0.125, 0], [0.62, 2.47, -2.42, 1.63, 0.125, 0], [2.6, 2.53, -2.42, 1.63, 0.12, 0.6], [5.05, 2.605, -2.335, 1.18, 0.115, 2.6]]
    h = np.array(half)
    right = round_tip([[x, *(np.interp(x, h[:, 0], h[:, i]) for i in range(1, 6))] for x in (0, 0.62, 1.4, 2.0, 2.6, 3.2, 3.8, 4.4, 5.05)], 0.43, 8)
    left = [[-q[0], *q[1:]] for q in right[:0:-1]]
    kit.add(wing(left + right, 44), 'wing', smooth=50)
    # 支柱と、付け根の覆い
    a, b = np.array([0.56, 0.93, -1.93]), np.array([2.55, 2.44, -1.98])
    kit.add(tube([a, b], 0.062, 16, 2, 0.4, up=(0.6, -0.8, 0)), 'paint', dens=0.7, mirror=True)
    kit.add(ball(a + (0.03, 0.02, 0), (0.05, 0.06, 0.12), 14, 8), 'paint', dens=0.6, mirror=True)
    kit.add(ball(b + (0.0, 0.0, 0), (0.09, 0.035, 0.13), 14, 8), 'paint', dens=0.6, mirror=True)
    # 水平尾翼・昇降舵、垂直尾翼・方向舵
    h = round_tip([[0.0, 1.63, 2.82, 1.12, 0.09, 0], [0.12, 1.63, 2.82, 1.12, 0.09, 0], [0.8, 1.63, 2.92, 1.0, 0.09, 0], [1.6, 1.63, 3.04, 0.84, 0.085, 0]], 0.12, 5)
    kit.add(wing([[-q[0], *q[1:]] for q in h[:0:-1]] + h, 30, camber=0), 'tail', smooth=50)
    v = round_tip([[1.55, 0, 2.2, 1.86, 0.045, 0], [1.72, 0, 2.55, 1.54, 0.065, 0], [1.86, 0, 2.86, 1.25, 0.085, 0], [2.4, 0, 3.17, 1.03, 0.09, 0], [3.02, 0, 3.52, 0.78, 0.09, 0]], 0.1, 5)
    kit.add(wing(v, 30, 'y'), 'tail', smooth=50)
    # 脚
    leg = [(0.38, 0.8, -1.12), (0.78, 0.63, -1.14), (1.06, 0.45, -1.16), (1.2, 0.33, -1.17)]
    kit.add(tube(leg, [0.05, 0.045, 0.038, 0.034], 14, 14, 0.42, up=(0.45, 0.9, 0)), 'paint', dens=0.7, mirror=True)
    for s in (-1, 1):
        spat(kit, (s * 1.27, 0.3, -1.17), 0.3, 0.16, length=1.05)
    spat(kit, (0, 0.24, -3.42), 0.24, 0.13, length=0.86)
    kit.add(tube([(0, 0.95, -3.36), (0, 0.42, -3.42)], [0.04, 0.034], 14), 'steel', dens=0.6)
    kit.add(tube([(0, 0.82, -3.3), (0, 0.66, -3.27), (0, 0.5, -3.36)], 0.014, 8, 8), 'steel', dens=0)
    # 灯火・アンテナ・ピトー管・取っ手・乗降の足かけ
    for s, m in ((-1, 'navred'), (1, 'navgreen')):
        kit.add(ball((s * 5.42, 2.625, -2.17), (0.045, 0.025, 0.07), 12, 8), m, dens=0)
    kit.add(join(lathe([[0.03, 0], [0.034, 0.03], [0.026, 0.075], [0.001, 0.09]], 16, 'y', (0, 3.11, 3.86))), 'navred', dens=0)
    kit.add(ball((0, 1.55, 4.04), (0.025, 0.03, 0.03), 10, 8), 'lamp', dens=0)
    for x in (-0.16, 0.16):
        kit.add(tube([(x, 2.55, -1.35), (x * 1.05, 2.8, -1.23), (x * 1.1, 2.98, -1.1)], [0.009, 0.006, 0.003], 6, 5), 'black', dens=0)
    kit.add(join(tube([(0, 3.06, 3.62), (0.3, 3.09, 3.92)], 0.006, 5), tube([(0, 3.06, 3.62), (-0.3, 3.09, 3.92)], 0.006, 5)), 'steel', dens=0)
    kit.add(prism([(-0.62, 0.77), (-0.5, 0.77), (-0.46, 0.62), (-0.55, 0.62)], -0.008, 0.008), 'white', dens=0)
    kit.add(join(tube([(-3.3, 2.44, -1.95), (-3.3, 2.36, -2.0)], 0.014, 8), tube([(-3.3, 2.36, -1.93), (-3.3, 2.36, -2.24)], [0.013, 0.013, 0.008], 8, 5)), 'steel', dens=0)
    kit.add(box((0.585, 1.42, -1.72), (0.014, 0.022, 0.12)), 'steel', dens=0, bevel=0.005, mirror=True)
    kit.add(tube([(0.5, 0.78, -2.3), (0.6, 0.62, -2.3), (0.66, 0.62, -2.3)], 0.012, 8, 6), 'steel', dens=0, mirror=True)
    # 室内: 床・座席・計器盤・操縦桿・人
    kit.add(prism([(-3.05, 1.76), (-2.75, 1.77), (-2.74, 1.74), (-2.86, 1.72), (-2.9, 1.3), (-3.05, 1.28)], -0.43, 0.43), 'panel', dens=0.9)
    for s in (-1, 1):
        x = s * 0.27
        kit.add(join(tube([(x, 1.42, -2.88), (x, 1.42, -2.66)], 0.012, 8), tube([(x - 0.14, 1.5, -2.66), (x - 0.13, 1.42, -2.66), (x + 0.13, 1.42, -2.66), (x + 0.14, 1.5, -2.66)], 0.015, 8, 10)), 'black', dens=0)
        for z in (-2.0, -1.0):
            kit.add(box((x, 1.12, z), (0.44, 0.14, 0.48)), 'seat', dens=0.5, bevel=0.05, seg=3)
            kit.add(rot(box((x, 1.48, z + 0.25), (0.43, 0.66, 0.1)), 'x', 12, (x, 1.15, z + 0.25)), 'seat', dens=0.5, bevel=0.045, seg=3)
            kit.add(rot(box((x, 1.9, z + 0.27), (0.24, 0.16, 0.07)), 'x', 12, (x, 1.15, z + 0.25)), 'seat', dens=0.5, bevel=0.03, seg=3)
    sit(kit, (-0.27, 1.23, -2.02), 1.0, hands=[(-0.4, 1.46, -2.62), (-0.14, 1.46, -2.62)], head='cap')
    sit(kit, (0.27, 1.23, -2.0), 0.96, hands=[(0.17, 1.27, -2.3), (0.37, 1.27, -2.3)], top='shirt2')
    # ヘッドセット
    kit.add(tube([(-0.365, 1.94, -2.0), (-0.35, 2.05, -1.99), (-0.27, 2.095, -1.99), (-0.19, 2.05, -1.99), (-0.175, 1.94, -2.0)], 0.012, 8, 16), 'black', dens=0)
    for x in (-0.358, -0.182):
        kit.add(ball((x, 1.93, -2.01), (0.022, 0.045, 0.035), 12, 8), 'black', dens=0)
    # プロペラ
    kit.pivots['spin0'] = (0, 1.45, -4.42)
    for a in (0, 180):
        kit.add(move(rot(blade(0.1, 0.97, 0.165, (48, 17)), 'z', a + 78), (0, 1.45, -4.42)), 'blade', 'spin0', dens=0.8, smooth=60)
    return dict(size=2048, ao=1.0)


def sit(kit, seat, k=1.0, hands=None, top='shirt', head='hair', legs='pants', node='body', knee=None, foot=None, dens=0.55, detail=0.6, lean=0.0):
    """座った人。seat は腰の位置、hands は両手の位置"""
    p = np.array(seat, float)
    up = lambda a, b, c: p + np.array([a, b, c]) * k
    j = dict(pelvis=up(0, 0.06, 0.0), chest=up(0, 0.42, 0.03 - lean * 0.6), neck=up(0, 0.6, 0.02 - lean * 0.9), head=up(0, 0.74, -0.01 - lean))
    j['shoulderL'], j['shoulderR'] = up(-0.18, 0.5, 0.02 - lean * 0.75), up(0.18, 0.5, 0.02 - lean * 0.75)
    hl, hr = [np.array(h, float) for h in hands]
    j['handL'], j['handR'] = hl, hr
    for s, h in (('L', hl), ('R', hr)):
        a = j['shoulder' + s]
        j['elbow' + s] = (a + h) / 2 + np.array([-0.07 if s == 'L' else 0.07, -0.12, 0.03]) * k
        sx = -1 if s == 'L' else 1
        j['hip' + s] = up(sx * 0.09, 0.0, -0.02)
        kn = knee or (0.12, 0.05, -0.46)
        ft = foot or (0.12, -0.34, -0.62)
        j['knee' + s] = up(sx * kn[0], kn[1], kn[2])
        j['ankle' + s] = up(sx * ft[0], ft[1], ft[2])
    person(kit, j, node, top, legs, 'hair' if head != 'none' else 'none', dens, detail)
    if head == 'cap':
        h = j['head']
        kit.add(join(ball(h + (0, 0.05, 0.015), (0.092, 0.075, 0.105), 20, 10), rot(ball(h + (0, 0.055, -0.125), (0.075, 0.009, 0.07), 16, 6), 'x', -8, h)), 'cap', node, dens=dens)


def ring(kit, c, r, t, mat, axis='x', node='body', dens=0.6, seg=48, sec=8):
    """輪。r は中心までの半径、t は太さ"""
    a = np.linspace(0, 2 * PI, sec, endpoint=False)
    prof = [[r + t * math.cos(q), t * math.sin(q)] for q in a]
    v, f = lathe(prof, seg, axis, c)
    n = len(prof)
    f = [q for q in f if len(q) == 4] + [((n - 1) * seg + j, (n - 1) * seg + (j + 1) % seg, (j + 1) % seg, j) for j in range(seg)]
    return kit.add((v, f), mat, node, dens=dens)


def scale_all(kit, k):
    """部品をまとめて拡大する（ゲームでの大きさに合わせる）"""
    for p in kit.parts:
        co = np.empty(len(p['ob'].data.vertices) * 3)
        p['ob'].data.vertices.foreach_get('co', co)
        p['ob'].data.vertices.foreach_set('co', co * k)
    kit.pivots = {n: tuple(k * q for q in c) for n, c in kit.pivots.items()}


def mamachari(kit):
    fz, rz, hub = -0.55, 0.55, 0.33
    for i, z in enumerate((fz, rz)):
        ring(kit, (0, hub, z), 0.313, 0.0215, 'rubber', dens=0.8, seg=56)
        ring(kit, (0, hub, z), 0.287, 0.011, 'chrome', dens=0, seg=48, sec=6)
        kit.add(lathe([[0.004, -0.05], [0.02, -0.045], [0.026, -0.03], [0.014, -0.02], [0.014, 0.02], [0.026, 0.03], [0.02, 0.045], [0.004, 0.05]], 14, 'x', (0, hub, z)), 'chrome', dens=0)
        node = f'spin{i}'
        kit.pivots[node] = (0, hub, z)
        sp = []
        for k in range(28):
            a, b = 2 * PI * k / 28, 2 * PI * k / 28 + (0.5 if k % 2 else -0.5)
            x = 0.026 * (1 if k % 4 < 2 else -1)
            sp.append(tube([(x, hub + 0.022 * math.sin(b), z + 0.022 * math.cos(b)), (0, hub + 0.284 * math.sin(a), z + 0.284 * math.cos(a))], 0.0014, 4))
        kit.add(join(*sp), 'chrome', node, dens=0)
        # 泥よけ
        a = np.radians(np.linspace(-8 if i else 12, 172 if i == 0 else 200, 15))
        kit.add(tube([(0, hub + 0.352 * math.sin(q), z + 0.352 * math.cos(q)) for q in a], 0.031, 10, 40, 0.22, up=(0, 0, 1)), 'paint', dens=0.8)
        for s in (-1, 1):
            kit.add(tube([(s * 0.05, hub, z), (s * 0.03, hub + 0.34 * math.sin(0.5), z + 0.34 * math.cos(0.5))], 0.003, 5), 'chrome', dens=0)
    bb = (0, 0.29, 0.06)
    head = [(0, 0.62, -0.42), (0, 0.84, -0.37)]
    kit.add(tube(head, 0.024, 14), 'paint')
    kit.add(tube([(0, 0.76, -0.385), (0, 0.55, -0.27), (0, 0.38, -0.1), bb], 0.021, 12, 18), 'paint')
    kit.add(tube([(0, 0.66, -0.41), (0, 0.44, -0.29), (0, 0.32, -0.12), bb], 0.017, 12, 18), 'paint')
    kit.add(tube([bb, (0, 0.72, 0.2)], 0.019, 12), 'paint')
    kit.add(tube([(0, 0.72, 0.2), (0, 0.85, 0.235)], 0.013, 10), 'chrome', dens=0)
    for s in (-1, 1):
        kit.add(tube([bb, (s * 0.055, 0.31, 0.3), (s * 0.06, hub, rz)], 0.011, 8, 8), 'paint', dens=0.7)
        kit.add(tube([(0, 0.62, 0.17), (s * 0.05, 0.55, 0.32), (s * 0.06, hub, rz)], 0.009, 8, 8), 'paint', dens=0.7)
        kit.add(tube([(0, 0.6, -0.425), (s * 0.05, 0.56, -0.44), (s * 0.055, 0.45, -0.48), (s * 0.055, hub, fz)], [0.014, 0.013, 0.011, 0.008], 10, 12), 'chrome', dens=0)
    # ハンドル・握り・ブレーキ・ベル・ライト
    kit.add(tube([(0, 0.84, -0.37), (0, 0.98, -0.345)], 0.013, 10), 'chrome', dens=0)
    bar = [(-0.29, 0.99, -0.16), (-0.27, 1.0, -0.28), (-0.16, 1.02, -0.36), (0, 0.98, -0.36), (0.16, 1.02, -0.36), (0.27, 1.0, -0.28), (0.29, 0.99, -0.16)]
    kit.add(tube(bar, 0.0115, 10, 40), 'chrome', dens=0)
    for s in (-1, 1):
        kit.add(tube([(s * 0.291, 0.988, -0.135), (s * 0.282, 0.997, -0.25)], 0.018, 12, 4), 'grip', dens=0.7)
        kit.add(tube([(s * 0.25, 0.985, -0.29), (s * 0.29, 0.965, -0.25), (s * 0.31, 0.962, -0.17)], 0.0055, 7, 8), 'chrome', dens=0)
        kit.add(tube([(s * 0.25, 1.0, -0.3), (s * 0.18, 0.98, -0.44), (s * 0.05, 0.8, -0.43), (s * 0.02, 0.6, -0.43)], 0.0032, 5, 16), 'black', dens=0)
    kit.add(ball((-0.2, 1.035, -0.33), (0.026, 0.02, 0.026), 14, 8), 'chrome', dens=0)
    kit.add(lathe([[0.002, -0.05], [0.03, -0.045], [0.034, -0.03], [0.028, 0.0], [0.012, 0.03]], 18, at=(0.075, 0.62, -0.52)), 'black', dens=0)
    kit.add(lathe([[0.001, -0.052], [0.028, -0.05]], 16, at=(0.075, 0.62, -0.52)), 'lamp', dens=0)
    # 前かご（針金）
    wires = []
    x0, z0, y0, y1 = 0.17, -0.77, 0.72, 0.96
    def rim(y, g):
        w, a, b = x0 + g, z0 - g, -0.5
        return [(-w, y, b), (-w, y, a), (w, y, a), (w, y, b)]
    for i in range(7):
        t = i / 6
        r = rim(y0 + (y1 - y0) * t, 0.035 * t)
        for a, b in zip(r, r[1:] + r[:1]):
            wires.append(tube([a, b], 0.0038 if i == 6 else 0.0022, 5))
    lo, hi = rim(y0, 0), rim(y1, 0.035)
    for k in range(4):
        n = 13 if k in (1, 3) else 9
        for i in range(n):
            t = i / n
            p = [np.array(q[k]) * (1 - t) + np.array(q[(k + 1) % 4]) * t for q in (lo, hi)]
            wires.append(tube(p, 0.0021, 4))
    for i in range(1, 9):
        x = -x0 + 2 * x0 * i / 9
        wires.append(tube([(x, y0, z0), (x, y0, -0.5)], 0.0021, 4))
    kit.add(join(*wires), 'steel', dens=0)
    kit.add(box((0.02, 0.8, -0.63), (0.24, 0.13, 0.18)), 'bag', dens=0.8, bevel=0.03, seg=3)
    # サドル・荷台・チェーンケース・クランク・スタンド
    sd = [[0.05, 0.89, 0.86, 0.02, 2.2, 2.2], [0.1, 0.905, 0.855, 0.03, 2.2, 2.2], [0.2, 0.915, 0.845, 0.06, 2.4, 2.4], [0.29, 0.925, 0.84, 0.098, 2.6, 2.6], [0.34, 0.925, 0.845, 0.1, 2.6, 2.6], [0.38, 0.905, 0.86, 0.07, 2.4, 2.4]]
    kit.add(body(sd, spread(0.05, 0.38, 16), 24), 'saddle')
    for s in (-1, 1):
        kit.add(tube([(s * 0.02, 0.74, 0.24), (s * 0.075, 0.755, 0.34), (s * 0.075, 0.755, 0.86), (0, 0.755, 0.89)], 0.0065, 8, 16), 'steel', dens=0)
        kit.add(tube([(s * 0.07, 0.755, 0.72), (s * 0.062, hub, rz)], 0.0055, 7), 'steel', dens=0)
    for z in (0.4, 0.52, 0.64, 0.76):
        kit.add(tube([(-0.075, 0.755, z), (0.075, 0.755, z)], 0.005, 6), 'steel', dens=0)
    case = [(-0.05, 0.29), (-0.03, 0.375), (0.08, 0.4), (0.55, 0.385), (0.62, 0.33), (0.55, 0.275), (0.08, 0.185), (-0.02, 0.21)]
    kit.add(prism(case, 0.05, 0.075, 'x', 0.05), 'paint', bevel=0.008)
    kit.add(join(tube([(-0.1, 0.29, 0.06), (0.1, 0.29, 0.06)], 0.012, 10), tube([(0.095, 0.29, 0.06), (0.1, 0.2, 0.19)], 0.011, 8), tube([(-0.075, 0.29, 0.06), (-0.085, 0.38, -0.07)], 0.011, 8)), 'chrome', dens=0)
    kit.add(join(box((0.15, 0.19, 0.2), (0.1, 0.024, 0.075)), box((-0.135, 0.385, -0.075), (0.1, 0.024, 0.075))), 'black', dens=0)
    kit.add(tube([(-0.05, 0.3, 0.5), (-0.09, 0.14, 0.62), (-0.1, 0.06, 0.72)], 0.008, 8, 8), 'chrome', dens=0)
    # 荷台に縛ったロケット、翼の段ボール
    kit.add(lathe([[0.004, -0.36], [0.03, -0.345], [0.08, -0.26], [0.125, -0.13], [0.152, 0.0], [0.16, 0.12]], 36, at=(0, 0.925, 0.3), smooth=14), 'nose')
    kit.add(lathe([[0.16, 0.12], [0.16, 0.5], [0.16, 1.0], [0.158, 1.02], [0.1, 1.03], [0.02, 1.03]], 36, at=(0, 0.925, 0.3)), 'rocket')
    kit.add(lathe([[0.02, 1.0], [0.075, 1.02], [0.07, 1.05], [0.09, 1.11], [0.125, 1.2], [0.14, 1.26], [0.134, 1.262], [0.115, 1.19], [0.075, 1.1], [0.03, 1.08]], 30, at=(0, 0.925, 0.3)), 'nozzle')
    for a in (45, 135, 225, 315):
        fin = prism([(1.0, 0.15), (1.36, 0.15), (1.42, 0.3), (1.27, 0.3)], -0.006, 0.006)
        kit.add(move(rot(fin, 'z', a), (0, 0.925, 0)), 'nose', dens=0.8, bevel=0.003)
    for z in (0.6, 0.95):
        kit.add(lathe([[0.1605, -0.018], [0.1665, -0.016], [0.1665, 0.016], [0.1605, 0.018]], 30, at=(0, 0.925, z)), 'strap', dens=0.8)
        kit.add(tube([(-0.16, 0.9, z), (-0.1, 0.77, z), (0.1, 0.77, z), (0.16, 0.9, z)], 0.007, 6, 14), 'strap', dens=0)
    w = kit.mesh(*box((0, 0, 0), (2.4, 0.022, 0.45)))
    import bmesh as bm_
    b = bm_.new()
    b.from_mesh(w.data)
    bm_.ops.subdivide_edges(b, edges=[e for e in b.edges if e.calc_length() > 1], cuts=30)
    for v in b.verts:
        x = v.co.x
        v.co.z += 0.76 + 0.05 * abs(x) ** 1.6 + 0.006 * math.sin(x * 9)
        v.co.y += -0.62
    b.to_mesh(w.data)
    b.free()
    kit.add(w, 'cardboard', dens=0.8, smooth=30)
    P = dict(pelvis=(0, 0.99, 0.2), chest=(0, 1.34, 0.06), neck=(0, 1.52, 0.0), head=(0, 1.67, -0.045), shoulderL=(-0.18, 1.43, 0.03), shoulderR=(0.18, 1.43, 0.03), elbowL=(-0.29, 1.2, -0.05), elbowR=(0.29, 1.2, -0.05), handL=(-0.288, 1.03, -0.17), handR=(0.288, 1.03, -0.17),
             hipL=(-0.09, 0.94, 0.16), hipR=(0.09, 0.94, 0.16), kneeL=(-0.12, 0.85, -0.25), kneeR=(0.12, 0.64, -0.13), ankleL=(-0.13, 0.48, -0.06), ankleR=(0.14, 0.29, 0.22), toeL=(-0.14, 0.41, -0.2), toeR=(0.15, 0.21, 0.08))
    person(kit, P, top='shirt', legs='pants', head='none', dens=0.9)
    h = np.array(P['head'])
    dome = kit.mesh(*ball(h + (0, 0.035, 0.012), (0.115, 0.112, 0.132), 30, 18))
    boolean(dome, kit.mesh(*box(h + (0, -0.15, 0), (0.4, 0.3, 0.4))))
    kit.add(dome, 'helmet', smooth=45)
    kit.add(tube([h + (-0.1, 0.0, 0.0), h + (-0.07, -0.09, -0.03), h + (0, -0.125, -0.045), h + (0.07, -0.09, -0.03), h + (0.1, 0.0, 0.0)], 0.005, 6, 16), 'black', dens=0)
    scale_all(kit, 1.4)
    return dict(size=2048, ao=0.5)


def ufo(kit):
    prof = [[0.9, 0.62], [2.1, 0.72], [2.35, 0.8], [2.5, 0.98], [3.6, 1.2], [4.9, 1.42], [5.62, 1.55], [5.9, 1.63], [6.0, 1.72], [5.9, 1.82], [5.5, 1.92], [4.4, 2.12], [3.2, 2.36], [2.45, 2.52], [2.2, 2.56], [2.16, 2.62], [2.05, 2.62]]
    kit.add(lathe([[0.02, 0.6], *prof, [2.04, 2.45], [1.9, 2.4], [0.02, 2.4]], 96, 'y'), 'hull', smooth=24, dens=0.5)
    # 操縦席のドーム
    dome = [[2.02 * math.cos(a), 2.6 + 1.72 * math.sin(a)] for a in np.linspace(0.0, PI / 2, 18)]
    v, f = lathe(dome, 64, 'y')
    kit.add((v, [q for q in f if len(q) == 4]), 'glassufo', smooth=80)
    for a in np.arange(0, 180, 60):
        kit.add(rot(tube([(2.035 * math.cos(q), 2.6 + 1.735 * math.sin(q), 0) for q in np.linspace(0, PI, 13)], 0.035, 8, 40, 0.5, up=(0, 0, 1)), 'y', float(a)), 'trim', dens=0.4)
    ring(kit, (0, 2.62, 0), 2.08, 0.07, 'trim', 'y', seg=72, dens=0.4)
    kit.add(lathe([[0.02, 4.62], [0.05, 4.55], [0.03, 4.4], [0.14, 4.35], [0.16, 4.3], [0.02, 4.28]], 20, 'y'), 'trim', dens=0.4)
    # 室内: 計器台・椅子・宇宙人
    kit.add(lathe([[0.02, 2.4], [1.0, 2.4], [1.1, 2.62], [1.3, 2.98], [1.42, 3.0], [1.45, 2.95], [1.5, 2.4]], 48, 'y', (0, 0, -0.35)), 'console', dens=0.5)
    kit.add(lathe([[0.02, 2.41], [0.42, 2.41], [0.36, 2.5], [0.1, 2.55], [0.1, 2.7], [0.42, 2.74], [0.45, 2.82], [0.02, 2.86]], 28, 'y', (0, 0, 0.35)), 'seat', dens=0.5)
    alien = [ball((0, 3.12, 0.3), (0.2, 0.3, 0.16)), tube([(0, 3.3, 0.3), (0, 3.55, 0.27)], [0.09, 0.07], 12)]
    for s in (-1, 1):
        alien += [tube([(s * 0.16, 3.32, 0.28), (s * 0.36, 3.1, 0.05), (s * 0.3, 3.08, -0.4)], [0.06, 0.05, 0.035], 10, 12), ball((s * 0.3, 3.08, -0.46), (0.06, 0.025, 0.09))]
        for k in (-1, 0, 1):
            alien.append(tube([(s * 0.3 + k * 0.035, 3.08, -0.5), (s * 0.3 + k * 0.05, 3.06, -0.62)], [0.016, 0.01], 6))
    kit.add(melt(kit, join(*alien), 0.018, 4, 2600), 'alien')
    skull = [ball((0, 3.82, 0.2), (0.27, 0.27, 0.3)), ball((0, 3.64, 0.1), (0.15, 0.17, 0.17)), tube([(0, 3.5, 0.26), (0, 3.65, 0.2)], 0.075, 12)]
    kit.add(melt(kit, join(*skull), 0.018, 5, 2200), 'alien')
    for s in (-1, 1):
        kit.add(rot(ball((s * 0.125, 3.76, -0.055), (0.088, 0.06, 0.05), 18, 12), 'z', s * 28, (s * 0.125, 3.76, -0.055)), 'eye', dens=0)
    # 縁の灯り（回る）と受け皿
    kit.pivots['spin0'] = (0, 1.72, 0)
    n = 24
    for i in range(n):
        a = 2 * PI * i / n
        c = np.array([math.cos(a), 0, math.sin(a)])
        kit.add(rot(ball((5.68, 1.885, 0), (0.15, 0.06, 0.12), 14, 8), 'y', -math.degrees(a)), 'glasslight', 'spin0')
        if i % 3 == 0:
            kit.add(ball(c * 1.72 + (0, 0.66, 0), (0.17, 0.07, 0.17), 14, 8), 'glassengine')
    kit.add(lathe([[0.02, 0.5], [0.5, 0.48], [0.9, 0.52], [1.15, 0.6]], 48, 'y'), 'glassengine')
    for r in (0.95, 1.35):
        ring(kit, (0, 0.6, 0), r, 0.05, 'trim', 'y', seg=64, dens=0.4)
    # 着陸脚
    for x, z in ((2.0, 1.2), (-2.0, 1.2), (0, -2.33)):
        d = np.array([x, 0, z]) / math.hypot(x, z)
        kit.add(tube([(x - d[0] * 0.3, 0.85, z - d[2] * 0.3), (x, 0.12, z)], [0.09, 0.07], 14), 'steel', dens=0)
        kit.add(tube([(x + d[0] * 0.45, 0.95, z + d[2] * 0.45), (x, 0.3, z)], 0.04, 10), 'steel', dens=0)
        kit.add(lathe([[0.02, 0.0], [0.3, 0.0], [0.33, 0.04], [0.28, 0.08], [0.1, 0.13], [0.02, 0.15]], 28, 'y', (x, 0, z)), 'trim', dens=0.4)
    return dict(size=2048, ao=2.0)


def rocket(kit):
    R = 1.1
    kit.add(lathe([[R, -0.55], [R, -4.0], [R, -8.0], [R, -12.46]], 72), 'tank', smooth=20, dens=0.55)
    kit.add(lathe([[R, -12.5], [1.085, -13.1], [1.01, -14.0], [0.85, -14.9], [0.6, -15.7], [0.3, -16.22], [0.1, -16.38], [0.01, -16.42]], 72, smooth=26), 'nose', dens=0.55)
    kit.add(lathe([[R, -0.55], [1.12, -0.5], [1.12, -0.1], [1.06, 0.0], [0.95, 0.02], [0.6, 0.0]], 72), 'skirt', dens=0.55)
    kit.add(lathe([[0.4, -0.7], [0.36, -0.45], [0.42, -0.2], [0.62, 0.1], [0.82, 0.42], [0.86, 0.5], [0.83, 0.5], [0.6, 0.12], [0.36, -0.2], [0.02, -0.4]], 56), 'nozzle', dens=0.6)
    for z in (-12.48, -8.6, -4.4):
        ring(kit, (0, 0, z), R + 0.005, 0.03, 'band', 'z', seg=72, dens=0.5)
    for a in (40, 220):
        v, f = body([[-12.0, 0.055, -0.03, 0.01, 2.4, 2.4], [-11.6, 0.085, -0.03, 0.12, 3, 3], [-1.0, 0.085, -0.03, 0.12, 3, 3], [-0.6, 0.055, -0.03, 0.02, 2.4, 2.4]], np.r_[spread(-12, -11.6, 6), -8, -4, spread(-1.0, -0.6, 6)], 18)
        kit.add(rot((v + np.array([0, R, 0]), f), 'z', float(a)), 'tank', dens=0.5)
    for a in (0, 90, 180, 270):
        st = [[1.02, 0, -3.35, 3.65, 0.045, 0], [1.5, 0, -2.75, 3.2, 0.045, 0], [2.4, 0, -1.65, 2.35, 0.045, 0], [2.92, 0, -1.0, 1.85, 0.045, 0], [2.95, 0, -0.95, 1.78, 0.02, 0]]
        rings = []
        for y, _, z, c, t, _2 in st:
            pr = np.array([[0, 0], [0.16, 0.5], [0.8, 0.5], [1, 0.12], [1, -0.12], [0.8, -0.5], [0.16, -0.5]])
            rings.append(np.stack([pr[:, 1] * t * c * 0.8, np.full(7, y), z + pr[:, 0] * c], 1))
        kit.add(rot(loft(rings), 'z', float(a)), 'fin', dens=0.6, smooth=10, bevel=0.012)
        kit.add(rot(box((0, 1.13, -1.6), (0.3, 0.09, 3.3)), 'z', float(a)), 'skirt', dens=0.5, bevel=0.03)
    for a in (85, 265):
        kit.add(rot(box((0, 1.16, -7.2), (0.12, 0.14, 0.35)), 'z', float(a)), 'steel', dens=0, bevel=0.02)
    bolts = [ball((R * math.cos(q), R * math.sin(q), z), 0.024, 8, 5) for z in (-12.3, -8.42, -8.78, -4.22, -4.58, -0.75) for q in np.linspace(0, 2 * PI, 36, endpoint=False)]
    kit.add(join(*bolts), 'steel', dens=0)
    return dict(size=2048, ao=1.6)


def drone(kit):
    st = [[-0.38, 0.45, 0.41, 0.03, 2.4, 2.4], [-0.36, 0.49, 0.385, 0.085, 2.8, 2.6], [-0.3, 0.52, 0.365, 0.125, 3.2, 3.0], [-0.12, 0.555, 0.35, 0.15, 3.4, 3.4], [0.12, 0.56, 0.35, 0.155, 3.6, 3.6], [0.28, 0.53, 0.36, 0.14, 3.4, 3.4], [0.36, 0.49, 0.38, 0.11, 3, 3], [0.38, 0.46, 0.41, 0.07, 2.6, 2.6]]
    kit.add(body(st, spread(-0.38, 0.38, 34), 48), 'shell')
    kit.add(box((0, 0.553, 0.1), (0.17, 0.05, 0.36)), 'battery', bevel=0.022, seg=3)
    for s in (-1, 1):
        kit.add(ball((s * 0.06, 0.45, -0.375), (0.026, 0.022, 0.014), 16, 8), 'lens', dens=0)
        for z in (-0.02, 0.03, 0.08, 0.13):
            kit.add(box((s * 0.153, 0.45, z), (0.012, 0.045, 0.018)), 'black', dens=0)
    i = 0
    for sz in (-1, 1):
        for sx in (-1, 1):
            m = np.array([sx * 0.5, 0.5, sz * 0.56])
            kit.add(tube([(sx * 0.12, 0.46, sz * 0.2), (sx * 0.27, 0.475, sz * 0.34), m - (0, 0.03, 0)], [0.036, 0.027, 0.024], 14, 12, 0.75), 'shell')
            kit.add(lathe([[0.002, -0.055], [0.04, -0.05], [0.046, -0.03], [0.046, 0.012]], 24, 'y', m), 'shell', dens=0.8)
            kit.add(lathe([[0.05, 0.014], [0.053, 0.018], [0.053, 0.052], [0.046, 0.062], [0.016, 0.064], [0.012, 0.085], [0.002, 0.087]], 28, 'y', m), 'motor', dens=0.8)
            kit.add(tube([m - (0, 0.05, 0), m + (sx * 0.01, -0.28, sz * 0.02), m + (sx * 0.015, -0.485, sz * 0.03)], [0.018, 0.012, 0.012], 10, 8, 0.8), 'shell', dens=0.7)
            kit.add(ball(m + (sx * 0.015, -0.49, sz * 0.03), (0.017, 0.0095, 0.03), 12, 6), 'rubber', dens=0)
            kit.add(box(m + (0, -0.052, sz * 0.045), (0.03, 0.012, 0.012)), 'navred' if sz < 0 else 'navgreen', dens=0, bevel=0.004)
            node = f'spin{i}'
            i += 1
            c = m + (0, 0.075, 0)
            kit.pivots[node] = tuple(c)
            for a in (20, 200):
                b = blade(0.018, 0.255, 0.034, (22, 9), 0.09, 12)
                b = rot((b[0], b[1]), 'x', -90)
                if sx * sz < 0:
                    b = (b[0] * (1, 1, -1), b[1])
                kit.add(move(rot(b, 'y', a + 37 * i), c), 'blade', node, dens=0.9, smooth=60)
            kit.add(lathe([[0.002, 0.012], [0.02, 0.01], [0.022, -0.006], [0.002, -0.008]], 18, 'y', c), 'black', node, dens=0)
    # 雲台とカメラ
    kit.add(tube([(0, 0.36, -0.28), (0, 0.33, -0.285)], 0.045, 20), 'black', dens=0)
    kit.add(tube([(0.0, 0.325, -0.27), (0.06, 0.32, -0.27), (0.072, 0.27, -0.3), (0.05, 0.26, -0.32)], 0.014, 10, 14), 'motor', dens=0.8)
    kit.add(box((0, 0.262, -0.325), (0.088, 0.072, 0.075)), 'camera', bevel=0.014, seg=3)
    kit.add(lathe([[0.002, -0.044], [0.022, -0.044], [0.027, -0.05], [0.03, -0.045], [0.03, -0.01]], 28, at=(0, 0.262, -0.345)), 'black', dens=0)
    kit.add(ball((0, 0.262, -0.388), (0.022, 0.022, 0.008), 20, 10), 'lens', dens=0)
    kit.add(box((0, 0.585, 0.16), (0.06, 0.012, 0.02)), 'navgreen', dens=0)
    scale_all(kit, 1.6)
    return dict(size=1024, ao=0.4)


def paper(kit):
    # 折り重ねた紙。中心の折り目から、胴（下へ）と翼（外へ）が左右 1 枚ずつ出る
    t = 0.018
    def sheet(pts, mat='paper', layer=0.0, nu=26, nv=14, bend=0.0, sag=0.0):
        """4 隅 [前内, 前外, 後外, 後内] を結ぶ紙。bend = 外側の反り、sag = 前後のたわみ"""
        a, b, c, d = [np.array(p, float) for p in pts]
        n = np.cross(b - d, c - a)
        n = n / np.linalg.norm(n) * (1 if np.cross(b - d, c - a)[1] >= 0 else -1)
        g = []
        for i in range(nu):
            u = i / (nu - 1)
            row = []
            for j in range(nv):
                w = j / (nv - 1)
                p = (a * (1 - w) + b * w) * (1 - u) + (d * (1 - w) + c * w) * u
                row.append(p + n * (layer + bend * w * w * u + sag * math.sin(PI * u) * (0.3 + 0.7 * w)))
            g.append(row)
        top = np.array(g)
        v = np.vstack([(top + n * t / 2).reshape(-1, 3), (top - n * t / 2).reshape(-1, 3)])
        N = nu * nv
        f = []
        for i in range(nu - 1):
            for j in range(nv - 1):
                q = (i * nv + j, i * nv + j + 1, (i + 1) * nv + j + 1, (i + 1) * nv + j)
                f += [q, tuple(k + N for k in q[::-1])]
        rim = [j for j in range(nv)] + [i * nv + nv - 1 for i in range(1, nu)] + [(nu - 1) * nv + j for j in range(nv - 2, -1, -1)] + [i * nv for i in range(nu - 2, 0, -1)]
        f += [(rim[k], rim[(k + 1) % len(rim)], rim[(k + 1) % len(rim)] + N, rim[k] + N) for k in range(len(rim))]
        kit.add((v, f), mat, smooth=30)
    for s in (-1, 1):
        g = 0.028 * s
        # 翼（大きい 1 枚と、前縁の折り返しの重なり 2 枚）
        sheet([(g, 1.0, -4.0), (s * 0.12, 1.02, -3.98), (s * 3.2, 1.6, 3.0), (g, 1.0, 3.0)], bend=0.1, sag=-0.05)
        sheet([(g, 1.004, -3.9), (s * 0.1, 1.02, -3.9), (s * 1.75, 1.33, 0.6), (g, 1.0, 1.35)], layer=0.024, bend=0.03, sag=-0.035, nu=18)
        sheet([(g, 1.004, -3.8), (s * 0.08, 1.02, -3.8), (s * 0.95, 1.18, -0.95), (g, 1.0, -0.2)], layer=0.046, bend=0.012, sag=-0.02, nu=14)
        # 胴（下の折り目へ向かって閉じる）
        sheet([(g * 0.5, 0.97, -3.95), (g, 1.0, -4.0), (g * 1.6, 1.0, 3.0), (g * 0.2, 0.2, 3.0)], nv=10)
        sheet([(g * 1.4, 0.97, -3.9), (g * 1.9, 1.0, -3.95), (g * 2.4, 1.0, 1.4), (g * 1.2, 0.44, 0.9)], nv=8, nu=16)
    # 後付けの動力（炭素の軸・電池・モーター・羽根・守りの輪）
    kit.add(tube([(0, 0.86, -3.2), (0, 0.9, 3.3)], 0.035, 12), 'carbon', dens=0)
    kit.add(ball((0, 0.83, -3.3), (0.13, 0.13, 0.42), 24, 14, 0.8), 'module')
    kit.add(lathe([[0.02, 2.95], [0.085, 2.96], [0.1, 3.0], [0.1, 3.16], [0.06, 3.2], [0.03, 3.22], [0.03, 3.3], [0.01, 3.31]], 28, at=(0, 1.0, 0)), 'motor')
    ring(kit, (0, 1.0, 3.3), 0.47, 0.03, 'guard', 'z', seg=56, sec=10, dens=0.8)
    for a in (30, 150, 270):
        kit.add(rot(tube([(0, 1.09, 3.1), (0, 1.3, 3.2), (0, 1.46, 3.3)], 0.014, 8, 8), 'z', a, (0, 1.0, 0)), 'guard', dens=0.5)
    kit.pivots['spin0'] = (0, 1.0, 3.3)
    for a in (0, 90, 180, 270):
        kit.add(move(rot(blade(0.02, 0.42, 0.13, (40, 20), 0.08, 10), 'z', a + 20), (0, 1.0, 3.3)), 'blade', 'spin0', dens=0.8, smooth=60)
    kit.add(lathe([[0.002, 0.07], [0.04, 0.05], [0.055, 0.0], [0.05, -0.03], [0.002, -0.03]], 20, at=(0, 1.0, 3.3)), 'guard', 'spin0', dens=0.5)
    return dict(size=2048, ao=1.2)


GLIDER_BODY = [
    [-3.2, 0.93, 0.89, 0.02, 2.0, 2.0],
    [-3.12, 1.02, 0.80, 0.11, 2.0, 2.0],
    [-2.9, 1.14, 0.71, 0.20, 2.0, 2.1],
    [-2.5, 1.27, 0.62, 0.275, 2.1, 2.2],
    [-2.0, 1.38, 0.57, 0.315, 2.1, 2.3],
    [-1.4, 1.46, 0.55, 0.325, 2.2, 2.3],
    [-0.8, 1.48, 0.57, 0.305, 2.3, 2.3],
    [-0.2, 1.44, 0.66, 0.245, 2.2, 2.2],
    [0.5, 1.34, 0.82, 0.170, 2.0, 2.0],
    [1.5, 1.25, 0.95, 0.120, 2.0, 2.0],
    [3.5, 1.18, 1.01, 0.080, 2.0, 2.0],
    [5.2, 1.15, 1.04, 0.055, 2.0, 2.0],
    [5.55, 1.12, 1.07, 0.02, 2.0, 2.0],
]


def glider(kit):
    zs = np.r_[spread(-3.2, -2.4, 14, 0.3), spread(-2.4, 0.6, 28, 0)[1:], spread(0.6, 5.55, 18, 0.1)[1:]]
    hull = kit.mesh(*body(GLIDER_BODY, zs, 56))
    whole = copy(hull)
    room = np.array(GLIDER_BODY)
    room[:, 1] -= 0.02
    room[:, 2] += 0.05
    room[:, 3] -= 0.022
    boolean(hull, kit.mesh(*body(room, spread(-2.75, -0.62, 24, 0), 40)))
    hole = kit.mesh(*prism(CANOPY, -1, 1, 'x', 0.05, 8))
    boolean(hull, hole, keep=True)
    glass = copy(whole)
    boolean(glass, hole, 'INTERSECT')
    kit.add(surface_of(glass, whole), 'glass', smooth=70)
    kit.add(hull, 'paint', smooth=45)
    # 翼（細く長い。端は小さな翼を立てる）
    st = [[0, 1.42, -1.36, 0.96, 0.15, 0], [0.32, 1.43, -1.35, 0.95, 0.15, 0], [3.0, 1.52, -1.3, 0.84, 0.145, 0], [5.8, 1.64, -1.2, 0.64, 0.14, 0.4], [7.6, 1.75, -1.07, 0.44, 0.13, 0.8], [8.2, 1.80, -0.98, 0.34, 0.12, 1.0]]
    h = np.array(st)
    right = [[x, *pchip(h[:, 0], h[:, 1:], [x])[0]] for x in (0, 0.32, 1.2, 2.1, 3.0, 4.0, 5.0, 5.8, 6.7, 7.6, 8.2)]
    tip = [[8.36, 1.86, -0.93, 0.29, 0.11, 0], [8.45, 1.97, -0.87, 0.25, 0.1, 0], [8.5, 2.16, -0.79, 0.19, 0.1, 0], [8.52, 2.3, -0.73, 0.13, 0.09, 0]]
    rings = []
    f = foil_ring
    for q in right:
        rings.append(f(q, 0))
    for q, a in zip(tip, (28, 62, 82, 86)):
        rings.append(f(q, a))
    rings = np.array(rings)
    left = rings[:0:-1] * (-1, 1, 1)
    kit.add(loft(np.vstack([left, rings])), 'wing', smooth=50)
    # 付け根のなめらかな張り出し
    for s in (-1, 1):
        kit.add(melt(kit, join(ball((s * 0.24, 1.38, -0.9), (0.16, 0.09, 0.5)), ball((s * 0.2, 1.34, -0.55), (0.12, 0.09, 0.5))), 0.022, 8, 900), 'paint', dens=0.7)
    v = [[1.05, 0, 4.02, 1.45, 0.09, 0], [1.2, 0, 4.16, 1.26, 0.1, 0], [1.6, 0, 4.42, 0.98, 0.11, 0], [2.52, 0, 4.72, 0.68, 0.11, 0]]
    kit.add(wing(v, 28, 'y'), 'tail', smooth=50)
    t = round_tip([[0, 2.56, 4.58, 0.62, 0.11, 0], [0.1, 2.56, 4.58, 0.62, 0.11, 0], [1.0, 2.56, 4.68, 0.48, 0.1, 0], [1.72, 2.56, 4.8, 0.32, 0.1, 0]], 0.09, 5)
    kit.add(wing([[-q[0], *q[1:]] for q in t[:0:-1]] + t, 28, camber=0), 'tail', smooth=50)
    kit.add(ball((0, 2.56, 4.75), (0.05, 0.05, 0.26), 16, 10), 'tail', dens=0.8)
    # 車輪・尾輪・そり
    kit.add(lathe([[0.03, -0.05], [0.13, -0.055], [0.19, -0.045], [0.2, 0.0], [0.19, 0.045], [0.13, 0.055], [0.03, 0.05]], 28, 'x', (0, 0.2, -0.75)), 'rubber')
    for s in (-1, 1):
        kit.add(tube([(s * 0.075, 0.2, -0.75), (s * 0.085, 0.45, -0.6), (s * 0.09, 0.62, -0.5)], 0.02, 8, 8), 'steel', dens=0)
        kit.add(rot(box((s * 0.15, 0.47, -0.66), (0.008, 0.26, 0.62)), 'z', s * 14, (s * 0.1, 0.62, 0)), 'paint', dens=0.6, bevel=0.003)
    kit.add(lathe([[0.02, -0.02], [0.07, -0.02], [0.08, 0], [0.07, 0.02], [0.02, 0.02]], 18, 'x', (0, 0.99, 5.15)), 'rubber', dens=0.5)
    # 室内: 寝そべった操縦者、座席、計器
    kit.add(prism([(-2.62, 1.18), (-2.44, 1.2), (-2.42, 1.12), (-2.5, 0.72), (-2.62, 0.7)], -0.13, 0.13), 'panel', bevel=0.015)
    kit.add(rot(box((0, 1.0, -0.88), (0.44, 0.74, 0.08)), 'x', 32, (0, 0.72, -1.0)), 'seat', dens=0.6, bevel=0.03)
    P = dict(pelvis=(0, 0.78, -1.42), chest=(0, 1.0, -1.12), neck=(0, 1.14, -0.99), head=(0, 1.27, -1.0), shoulder=(0.17, 1.08, -1.06), elbow=(0.24, 0.86, -1.24), handL=(-0.17, 0.92, -1.55), handR=(0.04, 0.98, -1.68), hip=(0.09, 0.76, -1.5), knee=(0.12, 0.98, -1.92), ankle=(0.1, 0.78, -2.3), toe=(0.1, 0.86, -2.42))
    person(kit, P, dens=0.6, detail=0.6)
    h = np.array(P['head'])
    kit.add(join(ball(h + (0, 0.05, 0.012), (0.094, 0.075, 0.106), 20, 10), rot(lathe([[0.02, 0], [0.16, -0.012], [0.16, -0.004], [0.02, 0.012]], 22, 'y', h + np.array((0, 0.045, 0))), 'x', 0)), 'cap', dens=0.6)
    kit.add(join(tube([(0, 1.35, -2.72), (0, 1.38, -2.72)], 0.003, 5), box((0, 1.36, -2.7), (0.005, 0.06, 0.005))), 'navred', dens=0)
    kit.add(tube([(0, 1.86, 4.66), (0, 1.86, 4.36)], [0.012, 0.007], 8, 4), 'steel', dens=0)
    return dict(size=2048, ao=0.8)


def foil_ring(q, up):
    """翼の断面を 1 つ作り、up 度だけ立てる（端の小さな翼に使う）"""
    x, y, z, c, t, tw = q
    v, _ = wing([[0, 0, z, c, t, tw], [1, 0, z, c, t, tw]], 32)
    v = v[:32] if len(v) % 2 == 0 else v
    n = len(v)
    a = math.radians(up)
    out = np.zeros((n, 3))
    out[:, 0] = x - v[:, 1] * math.sin(a)
    out[:, 1] = y + v[:, 1] * math.cos(a)
    out[:, 2] = v[:, 2]
    return out


HELI_BODY = [
    [-2.2, 1.42, 1.30, 0.06, 2.0, 2.0],
    [-2.12, 1.66, 1.10, 0.26, 2.1, 2.1],
    [-1.9, 1.98, 0.92, 0.50, 2.3, 2.3],
    [-1.5, 2.36, 0.76, 0.72, 2.6, 2.6],
    [-1.0, 2.58, 0.68, 0.84, 2.9, 2.9],
    [-0.4, 2.66, 0.65, 0.88, 3.1, 3.1],
    [0.3, 2.64, 0.67, 0.86, 3.0, 3.0],
    [0.9, 2.55, 0.80, 0.74, 2.7, 2.7],
    [1.4, 2.42, 1.10, 0.52, 2.3, 2.4],
    [1.9, 2.30, 1.52, 0.29, 2.0, 2.0],
    [2.5, 2.24, 1.78, 0.20, 2.0, 2.0],
    [5.1, 2.20, 1.98, 0.105, 2.0, 2.0],
    [5.4, 2.16, 2.02, 0.05, 2.0, 2.0],
]


def heli(kit):
    zs = np.r_[spread(-2.2, -1.4, 14, 0.3), spread(-1.4, 1.6, 26, 0)[1:], spread(1.6, 5.4, 16, 0.1)[1:]]
    hull = kit.mesh(*body(HELI_BODY, zs, 64))
    whole = copy(hull)
    room = np.array(HELI_BODY)
    room[:, 1] -= 0.05
    room[:, 2] += 0.2
    room[:, 3] -= 0.04
    boolean(hull, kit.mesh(*body(room, spread(-2.05, 0.95, 32, 0), 44)))
    holes = None
    for k, poly in HELI_WINDOWS.items():
        p = kit.mesh(*prism(poly, -1.3, 1.3, 'x', 0.09, 7))
        boolean(hull, p, keep=True)
        holes = p if holes is None else boolean(holes, p, 'UNION')
    boolean(hull, kit.mesh(*prism([(-2.4, 0.98), (-1.62, 0.8), (-1.62, 1.12), (-2.4, 1.24)], -0.42, 0.42)))
    glass = copy(whole)
    boolean(holes, kit.mesh(*prism([(-2.4, 0.98), (-1.62, 0.8), (-1.62, 1.12), (-2.4, 1.24)], -0.42, 0.42)), 'UNION')
    boolean(glass, holes, 'INTERSECT')
    # 前の窓は中央の柱で左右に分かれる
    kit.add(surface_of(glass, whole), 'glass', smooth=70)
    kit.add(hull, 'paint', smooth=45)
    v = pchip([q[0] for q in HELI_BODY], [q[1:] for q in HELI_BODY], np.linspace(-2.1, -1.02, 14))
    kit.add(tube([(0, max(1.46, t[0]) + 0.004, z) for z, t in zip(np.linspace(-2.1, -1.02, 14), v)], 0.03, 8, 26, 0.35), 'paint', dens=0.6)
    # エンジンの覆い・排気・回転軸
    cowl = [[-0.95, 2.62, 2.5, 0.12, 2.2, 2.2], [-0.8, 2.86, 2.45, 0.3, 2.4, 2.4], [-0.4, 3.02, 2.4, 0.4, 2.7, 2.6], [0.3, 3.0, 2.35, 0.42, 2.7, 2.6], [1.0, 2.84, 2.25, 0.36, 2.5, 2.4], [1.6, 2.56, 2.15, 0.22, 2.2, 2.2], [1.95, 2.36, 2.2, 0.06, 2, 2]]
    c = kit.mesh(*body(cowl, spread(-0.95, 1.95, 30), 44))
    for s in (-1, 1):
        boolean(c, kit.mesh(*prism([(-0.55, 2.68), (-0.05, 2.68), (-0.05, 2.9), (-0.45, 2.9)], s * 0.34, s * 0.7, 'x', 0.04)))
        kit.add(box((s * 0.365, 2.79, -0.28), (0.02, 0.2, 0.44)), 'grille', dens=0.8)
        kit.add(tube([(s * 0.2, 2.8, 1.0), (s * 0.3, 2.96, 1.15), (s * 0.36, 3.02, 1.42)], [0.09, 0.095, 0.1], 18, 10), 'exhaust', dens=0.8)
        kit.add(ball((s * 0.363, 3.025, 1.43), (0.085, 0.085, 0.012), 16, 8), 'black', dens=0)
    kit.add(c, 'paint', smooth=45)
    kit.add(lathe([[0.22, 2.9], [0.16, 3.0], [0.085, 3.06], [0.06, 3.12], [0.06, 3.5], [0.02, 3.52]], 24, 'y', (0, 0, -0.2)), 'steel', dens=0)
    kit.add(lathe([[0.02, 3.06], [0.24, 3.07], [0.26, 3.1], [0.24, 3.13], [0.02, 3.14]], 28, 'y', (0, 0, -0.2)), 'black', dens=0)
    for a in (45, 135, 225, 315):
        x, z = 0.22 * math.cos(math.radians(a)), 0.22 * math.sin(math.radians(a))
        kit.add(tube([(x, 3.12, z - 0.2), (x * 1.05, 3.42, z - 0.2)], 0.013, 7), 'steel', dens=0)
    # 主回転翼
    kit.pivots['spin0'] = (0, 3.45, -0.2)
    kit.add(lathe([[0.02, -0.08], [0.15, -0.075], [0.17, -0.02], [0.17, 0.03], [0.1, 0.07], [0.04, 0.1], [0.02, 0.1]], 28, 'y', (0, 3.45, -0.2)), 'steel', 'spin0', dens=0)
    for i in range(4):
        st = [[0.95, 0, -0.11, 0.32, 0.13, 7], [1.1, 0, -0.11, 0.33, 0.12, 7], [2.5, 0.015, -0.11, 0.33, 0.11, 4], [4.5, 0.05, -0.11, 0.33, 0.1, 1.5], [4.68, 0.055, -0.09, 0.28, 0.08, 1.5]]
        b = join(wing(st, 24, 'x', 0.015))
        kit.add(move(rot(b, 'y', i * 90.0 + 12), (0, 3.45, -0.2)), 'rotor', 'spin0', dens=0.7, smooth=60)
        g = join(box((0.42, 0, 0), (0.62, 0.05, 0.11)), box((0.82, 0, 0), (0.36, 0.03, 0.2)))
        kit.add(move(rot(g, 'y', i * 90.0 + 12), (0, 3.45, -0.2)), 'steel', 'spin0', dens=0, bevel=0.012)
    # 尾部: 安定板・垂直尾翼・尾部回転翼・保護の輪
    kit.add(wing([[-0.78, 2.1, 3.62, 0.36, 0.13, 0], [-0.72, 2.1, 3.58, 0.44, 0.13, 0], [0.72, 2.1, 3.58, 0.44, 0.13, 0], [0.78, 2.1, 3.62, 0.36, 0.13, 0]], 26, camber=0), 'paint', smooth=50)
    fin = [[1.3, 0, 5.34, 0.4, 0.1, 0], [1.36, 0, 5.28, 0.5, 0.11, 0], [2.05, 0, 4.82, 0.86, 0.11, 0], [2.2, 0, 4.8, 0.88, 0.11, 0], [3.1, 0, 5.16, 0.56, 0.1, 0], [3.18, 0, 5.24, 0.44, 0.08, 0]]
    kit.add(wing(fin, 28, 'y'), 'paint', smooth=50)
    kit.add(tube([(0, 1.36, 5.5), (0, 1.22, 5.62), (0, 1.2, 5.9)], 0.014, 8, 8), 'steel', dens=0)
    kit.pivots['spin1'] = (0.22, 2.55, 5.2)
    kit.add(tube([(0.0, 2.55, 5.2), (0.2, 2.55, 5.2)], 0.045, 14), 'steel', dens=0)
    kit.add(lathe([[0.02, -0.04], [0.06, -0.035], [0.06, 0.03], [0.02, 0.05]], 18, 'x', (0.22, 2.55, 5.2)), 'steel', 'spin1', dens=0)
    for a in (0, 180):
        b = blade(0.05, 0.56, 0.115, (10, 6), 0.11, 10)
        kit.add(move(rot(rot((b[0], b[1]), 'y', 90), 'x', a + 30), (0.24, 2.55, 5.2)), 'rotor', 'spin1', dens=0.8, smooth=60)
    # そりと支え
    for s in (-1, 1):
        kit.add(tube([(s * 1.0, 0.46, -2.05), (s * 1.0, 0.24, -1.8), (s * 1.0, 0.17, -1.5), (s * 1.0, 0.17, 0.2), (s * 1.0, 0.17, 1.35)], 0.045, 12, 26), 'skid', dens=0.6)
        for z in (-1.02, 0.62):
            kit.add(tube([(0, 0.7, z), (s * 0.42, 0.66, z), (s * 0.82, 0.46, z), (s * 1.0, 0.18, z)], 0.04, 12, 20, up=(0, 0, 1)), 'skid', dens=0.6)
        kit.add(box((s * 0.95, 0.36, -0.7), (0.16, 0.02, 0.6)), 'black', dens=0)
        kit.add(ball((s * 0.79, 2.1, 3.8), (0.03, 0.03, 0.05), 10, 6), 'navred' if s < 0 else 'navgreen', dens=0)
        kit.add(box((s * 0.878, 1.36, -0.42), (0.014, 0.025, 0.13)), 'steel', dens=0, bevel=0.005)
    kit.add(ball((0, 0.7, -1.62), (0.1, 0.06, 0.1), 16, 10), 'lamp', dens=0)
    kit.add(lathe([[0.03, 0], [0.034, 0.03], [0.026, 0.07], [0.001, 0.085]], 16, 'y', (0, 2.2, 4.4)), 'navred', dens=0)
    kit.add(tube([(0.3, 0.66, 0.1), (0.3, 0.42, 0.2)], [0.008, 0.004], 6), 'black', dens=0)
    kit.add(tube([(0, 1.36, -2.18), (0, 1.36, -2.5)], [0.012, 0.008], 8), 'steel', dens=0)
    # 室内
    kit.add(prism([(-1.86, 1.42), (-1.5, 1.46), (-1.48, 1.38), (-1.56, 0.95), (-1.8, 0.92)], -0.3, 0.3), 'panel', bevel=0.02)
    for s in (-1, 1):
        for z in (-0.72, 0.22):
            kit.add(box((s * 0.34, 1.12, z), (0.5, 0.14, 0.5)), 'seat', dens=0.5, bevel=0.05, seg=3)
            kit.add(rot(box((s * 0.34, 1.52, z + 0.27), (0.48, 0.72, 0.1)), 'x', 10, (0, 1.15, z + 0.27)), 'seat', dens=0.5, bevel=0.045, seg=3)
    sit(kit, (0.34, 1.23, -0.74), 1.0, hands=[(0.22, 1.36, -1.22), (0.62, 1.2, -0.98)], head='helmet')
    sit(kit, (-0.34, 1.23, -0.72), 0.95, hands=[(-0.44, 1.27, -1.02), (-0.24, 1.27, -1.02)], top='shirt2')
    kit.add(tube([(0.3, 0.9, -1.24), (0.24, 1.1, -1.28), (0.22, 1.42, -1.22)], 0.014, 8, 10), 'black', dens=0)
    return dict(size=2048, ao=0.9)


def broom(kit):
    # 柄。まっすぐでない木の枝で、節がある
    n = 60
    t = np.linspace(0, 1, n)
    z = -2.72 + 4.75 * t
    path = np.stack([0.035 * np.sin(z * 1.9) + 0.02 * np.sin(z * 4.3 + 1), 1.2 + 0.05 * np.sin(z * 1.35 + 0.6) + 0.018 * np.sin(z * 5.1) - 0.05 * np.maximum(0, -z - 1.9) ** 1.5, z], 1)
    r = 0.062 + 0.012 * np.sin(z * 2.7) + 0.02 * np.exp(-((z + 1.55) / 0.07) ** 2) + 0.018 * np.exp(-((z - 0.75) / 0.06) ** 2) - 0.018 * np.maximum(0, -z - 2.3) / 0.42
    c = path
    rings = []
    a = np.linspace(0, 2 * PI, 18, endpoint=False)
    for i in range(n):
        w = r[i] * (1 + 0.05 * np.sin(3 * a + z[i] * 2) + 0.03 * np.sin(5 * a - z[i] * 5))
        rings.append(np.stack([c[i, 0] + w * np.cos(a), c[i, 1] + w * np.sin(a), np.full(18, z[i])], 1))
    kit.add(loft(rings), 'wood', smooth=60, dens=1.3)
    kit.add(tube([(0.05, 1.23, -1.55), (0.13, 1.3, -1.62), (0.2, 1.42, -1.6)], [0.026, 0.017, 0.006], 8, 8), 'wood', dens=0.8)
    # 穂。細い枝を束ねる
    rng = np.random.default_rng(4)
    twigs = [[], [], []]
    for i in range(520):
        q, rad = rng.uniform(0, 2 * PI), math.sqrt(rng.uniform(0.02, 1))
        s0, s1 = 0.085 * rad, 0.115 * rad
        mid, end = 0.4 * rad * rng.uniform(0.85, 1.1), 0.36 * rad * rng.uniform(0.6, 1.25)
        L = rng.uniform(1.25, 1.95) * (1.05 - 0.2 * rad)
        d = np.array([math.cos(q), math.sin(q) * 0.9, 0])
        p = [np.array([0, 1.2, 1.5]) + d * s0, np.array([0, 1.2, 1.86]) + d * s1, np.array([0, 1.18, 1.86 + L * 0.5]) + d * mid + rng.normal(0, 0.018, 3), np.array([0, 1.13 - 0.05 * rad, 1.86 + L]) + d * end + rng.normal(0, 0.05, 3)]
        w = rng.uniform(0.006, 0.0115)
        twigs[i % 3].append(tube(p, [w, w, w * 0.8, w * 0.25], 4, 7))
    for i, q in enumerate(twigs):
        kit.add(join(*q), f'straw{i}', dens=0, smooth=80)
    kit.add(lathe([[0.05, 1.45], [0.12, 1.55], [0.135, 1.86], [0.27, 2.3], [0.33, 2.75], [0.25, 3.1], [0.05, 3.2]], 24, at=(0, 1.19, 0), smooth=16), 'thatch')
    for z0, k in ((1.62, 7), (1.86, 5)):
        for i in range(k):
            ring(kit, (0, 1.2, z0 + i * 0.019), 0.132 if z0 < 1.7 else 0.146, 0.0105, 'rope', 'z', seg=32, sec=6, dens=0.9)
    # 魔女: 横ずわりでなく、またがって前かがみ
    P = dict(pelvis=(0, 1.45, -0.02), chest=(0, 1.8, -0.24), neck=(0, 1.98, -0.36), head=(0, 2.13, -0.45), shoulder=(0.17, 1.9, -0.27), elbow=(0.22, 1.62, -0.52), handL=(-0.045, 1.32, -0.86), handR=(0.045, 1.33, -0.7), hip=(0.1, 1.38, -0.04), knee=(0.2, 1.12, -0.36), ankle=(0.17, 0.82, 0.06), toe=(0.18, 0.72, -0.06))
    person(kit, P, top='robe', legs='tights', head='none', shoes='boot', dens=1.0, detail=1.0)
    # 衣とマント（後ろへなびく）
    skirt = [ball((0, 1.42, 0.0), (0.2, 0.17, 0.2)), ball((0, 1.36, 0.22), (0.22, 0.13, 0.26))]
    for s in (-1, 1):
        skirt += [tube([(s * 0.08, 1.45, 0.0), (s * 0.17, 1.28, -0.2), (s * 0.2, 1.16, -0.31)], [0.13, 0.125, 0.11], 14, 10), tube([(s * 0.12, 1.4, 0.05), (s * 0.22, 1.2, 0.2), (s * 0.24, 1.08, 0.55)], [0.12, 0.09, 0.03], 12, 12)]
    kit.add(melt(kit, join(*skirt), 0.018, 6, 3000, 0.014, 7, 2.0), 'robe')
    nu, nv = 34, 26
    g = []
    for i in range(nu):
        u = i / (nu - 1)
        for j in range(nv):
            w = j / (nv - 1) * 2 - 1
            half = 0.17 + 0.42 * u**0.8
            fold = 0.045 * u * math.sin(w * 9 + u * 3) + 0.05 * u * math.sin(u * 8 + w * 2)
            g.append((w * half * (1 - 0.12 * u * math.sin(u * 6)), 1.95 - 0.5 * u + 0.16 * u * u - 0.1 * abs(w) ** 2 * (1 - u * 0.5) + fold, -0.2 + 1.55 * u + 0.05 * abs(w) + 0.06 * math.sin(w * 7) * u))
    kit.add(cloth(kit, np.array(g).reshape(nu, nv, 3), 0.012), 'cape', smooth=70)
    h = np.array(P['head'])
    hair = [ball(h + (0, 0.02, 0.022), (0.092, 0.105, 0.104))] + [tube([h + (x, 0.0, 0.07), h + (x * 1.5, -0.12, 0.2), h + (x * 2.0 + 0.02, -0.16 + 0.03 * math.sin(x * 40), 0.42), h + (x * 2.4, -0.12, 0.62 + 0.08 * math.cos(x * 30))], [0.045, 0.045, 0.03, 0.006], 10, 14) for x in (-0.075, -0.04, 0.0, 0.04, 0.075)]
    kit.add(melt(kit, join(*hair), 0.012, 3, 2200, 0.006, 26, 1.0), 'hairred')
    brim = [[0.1, 0.0], [0.2, -0.006], [0.32, 0.012], [0.4, 0.03], [0.405, 0.036], [0.32, 0.024], [0.2, 0.008], [0.112, 0.02]]
    cone = [[0.112, 0.02], [0.108, 0.1], [0.085, 0.24], [0.058, 0.38], [0.034, 0.5], [0.006, 0.6]]
    v, f = lathe([*brim, *cone], 40, 'y', (0, 0, 0))
    k = np.clip(v[:, 1] / 0.6, 0, 1)
    v[:, 2] += 0.3 * k**2 + 0.02 * np.sin(k * 16) * k
    v[:, 0] += 0.05 * np.sin(k * 5) * k
    v[:, 1] += 0.05 * np.sin(np.arctan2(v[:, 2], v[:, 0]) * 2 + 0.6) * (np.hypot(v[:, 0], v[:, 2]) / 0.4) ** 2 * (k < 0.08) - 0.12 * k**3
    kit.add(move(rot((v, f), 'x', 10), h + (0, 0.055, 0.02)), 'hat', smooth=50)
    kit.add(lathe([[0.1125, 0.03], [0.119, 0.034], [0.1165, 0.075], [0.109, 0.078]], 32, 'y', h + np.array((0, 0.062, 0.027))), 'band', dens=0.7)
    kit.add(rot(box(h + (0, 0.115, -0.1), (0.055, 0.045, 0.012)), 'x', 10, h + np.array((0, 0.1, -0.1))), 'brass', dens=0, bevel=0.004)
    return dict(size=1024, ao=0.5, pack='fast')


def cloth(kit, grid, t):
    """格子の布に厚みを付ける"""
    n, m = grid.shape[:2]
    a = np.gradient(grid, axis=0)
    b = np.gradient(grid, axis=1)
    k = np.cross(b, a)
    k /= np.maximum(np.linalg.norm(k, axis=2, keepdims=True), 1e-9)
    v = np.vstack([(grid + k * t / 2).reshape(-1, 3), (grid - k * t / 2).reshape(-1, 3)])
    N = n * m
    f = []
    for i in range(n - 1):
        for j in range(m - 1):
            q = (i * m + j, i * m + j + 1, (i + 1) * m + j + 1, (i + 1) * m + j)
            f += [q, tuple(x + N for x in q[::-1])]
    rim = list(range(m)) + [i * m + m - 1 for i in range(1, n)] + [(n - 1) * m + j for j in range(m - 2, -1, -1)] + [i * m for i in range(n - 2, 0, -1)]
    f += [(rim[i], rim[(i + 1) % len(rim)], rim[(i + 1) % len(rim)] + N, rim[i] + N) for i in range(len(rim))]
    return kit.mesh(v, f)


def carpet(kit):
    nu, nv = 84, 52
    def wave(x, z):
        return 0.9 + 0.085 * np.sin(z * 1.75 + 0.4) + 0.03 * np.sin(z * 3.9 + x * 1.1) + 0.035 * np.sin(x * 2.3 + z * 0.8) * np.abs(x) + 0.05 * (np.abs(x) / 1.3) ** 3 * np.sin(z * 2.6 + np.sign(x)) + 0.05 * np.maximum(0, np.abs(z) - 1.4) * np.sign(-z)
    z, x = np.meshgrid(np.linspace(-2.1, 2.1, nu), np.linspace(-1.3, 1.3, nv), indexing='ij')
    dip = 0.05 * np.exp(-((x / 0.45) ** 2 + ((z - 0.2) / 0.5) ** 2))
    kit.add(cloth(kit, np.stack([x * (1 - 0.012 * np.sin(z * 3)), wave(x, z) - dip, z], 2), 0.03), 'rug', smooth=70)
    rng = np.random.default_rng(3)
    fr = []
    for s in (-1, 1):
        for i in range(74):
            x0 = -1.28 + 2.56 * i / 73
            y0 = float(wave(np.array(x0), np.array(s * 2.1)))
            d = rng.normal(0, 0.02, 2)
            fr.append(tube([(x0, y0, s * 2.095), (x0 + d[0], y0 + 0.012, s * 2.2), (x0 + d[0] * 2.2, y0 - 0.035 + d[1], s * 2.33), (x0 + d[0] * 3, y0 - 0.1 + d[1], s * 2.41)], [0.011, 0.014, 0.013, 0.009], 5, 7))
    kit.add(join(*fr), 'fringe', dens=0, smooth=80)
    # 座る人（あぐら）
    P = dict(pelvis=(0, 1.03, 0.24), chest=(0, 1.4, 0.2), neck=(0, 1.58, 0.18), head=(0, 1.73, 0.15), shoulder=(0.18, 1.49, 0.2), elbow=(0.3, 1.24, 0.1), hand=(0.27, 1.1, -0.18), hip=(0.1, 0.99, 0.2), kneeL=(-0.36, 1.04, -0.12), kneeR=(0.36, 1.04, -0.12), ankleL=(0.06, 0.98, -0.26), ankleR=(-0.08, 1.0, -0.14), toeL=(0.18, 0.97, -0.22), toeR=(-0.2, 1.0, -0.1))
    person(kit, P, top='vest', legs='sirwal', head='none', shoes='slipper', dens=1.0)
    baggy = [ball((0, 1.04, 0.2), (0.21, 0.12, 0.2))]
    for s in (-1, 1):
        baggy += [tube([(s * 0.1, 1.04, 0.18), (s * 0.28, 1.05, 0.0), (s * 0.33, 1.03, -0.12), (s * 0.1, 1.0, -0.22)], [0.125, 0.12, 0.1, 0.06], 14, 18)]
    kit.add(melt(kit, join(*baggy), 0.018, 6, 2600, 0.013, 8, 3.0), 'sirwal')
    h = np.array(P['head'])
    turban = []
    for i in range(6):
        a = np.linspace(0, 2 * PI, 15)
        tilt = [0.25, -0.22, 0.12, -0.3, 0.32, -0.05][i]
        rr = [0.1, 0.108, 0.108, 0.102, 0.09, 0.066][i]
        turban.append(tube([h + (rr * math.cos(q), 0.03 + i * 0.024 + rr * tilt * math.sin(q), 0.012 + rr * 1.08 * math.sin(q)) for q in a], 0.031, 10, 40))
    turban.append(ball(h + (0, 0.1, 0.012), (0.09, 0.085, 0.095)))
    kit.add(join(*turban), 'turban', smooth=60, dens=0.9)
    kit.add(ball(h + (0, 0.1, -0.125), (0.017, 0.023, 0.012), 12, 8), 'navred', dens=0)
    beard = join(ball(h + (0, -0.09, -0.05), (0.055, 0.055, 0.05)), ball(h + (0, -0.13, -0.06), (0.035, 0.05, 0.035)))
    kit.add(melt(kit, beard, 0.01, 2, 700, 0.004, 40, 2.0), 'hair', dens=0.8)
    # ランプと座布団、水差し
    kit.add(lathe([[0.02, 0.0], [0.09, 0.0], [0.1, 0.012], [0.04, 0.03], [0.05, 0.05], [0.13, 0.085], [0.14, 0.115], [0.1, 0.145], [0.045, 0.16], [0.03, 0.18], [0.012, 0.2], [0.002, 0.205]], 28, 'y', (0.72, 0.86, -0.75), smooth=26), 'brass', dens=0)
    kit.add(tube([(0.6, 0.965, -0.75), (0.5, 0.975, -0.78), (0.42, 1.01, -0.8)], [0.045, 0.026, 0.02], 12, 8), 'brass', dens=0)
    kit.add(tube([(0.84, 0.99, -0.74), (0.94, 1.02, -0.72), (0.95, 0.95, -0.72), (0.85, 0.93, -0.74)], 0.01, 8, 14), 'brass', dens=0)
    cu = kit.mesh(*ball((0, 0, 0), (0.42, 0.085, 0.42), 36, 14, 0.55))
    ob = kit.add(cu, 'cushion', smooth=60)
    ob.data.transform(__import__('mathutils').Matrix.Translation((0.0, -0.24, 0.93)))
    return dict(size=2048, ao=0.6)


BLIMP = [[0.02, -6.2], [0.55, -6.05], [1.1, -5.72], [1.7, -5.1], [2.2, -4.2], [2.52, -3.1], [2.68, -1.8], [2.7, -0.6], [2.66, 0.8], [2.5, 2.2], [2.2, 3.5], [1.72, 4.7], [1.1, 5.7], [0.5, 6.25], [0.02, 6.4]]


def blimp(kit):
    v, f = lathe(BLIMP, 96, at=(0, 3.6, 0), smooth=64)
    kit.add((v, f), 'envelope', dens=0.42, smooth=80)
    # 鼻先の骨と係留の金具
    r_at = lambda z: float(np.interp(z, [q[1] for q in BLIMP], [q[0] for q in BLIMP]))
    for a in range(0, 360, 20):
        pts = [(r_at(z) * 1.006 * math.cos(math.radians(a)), 3.6 + r_at(z) * 1.006 * math.sin(math.radians(a)), z) for z in (-6.05, -5.72, -5.4, -5.1, -4.7)]
        kit.add(tube(pts, 0.022, 6, 12), 'white', dens=0)
    kit.add(lathe([[0.02, -6.42], [0.06, -6.4], [0.07, -6.3], [0.22, -6.24], [0.42, -6.13], [0.4, -6.08], [0.02, -6.1]], 32, at=(0, 3.6, 0)), 'steel', dens=0)
    # 尾翼 4 枚
    for a in (45, 135, 225, 315):
        fin = [[1.15, 0, 3.55, 2.35, 0.05, 0], [1.6, 0, 3.75, 2.2, 0.055, 0], [2.6, 0, 4.25, 1.75, 0.055, 0], [3.35, 0, 4.65, 1.4, 0.05, 0], [3.5, 0, 4.85, 1.1, 0.035, 0]]
        kit.add(move(rot(wing(fin, 28, 'y'), 'z', float(a)), (0, 3.6, 0)), 'fin', dens=0.6, smooth=50)
        for s in (-1, 1):
            kit.add(move(rot(tube([(s * 0.05, 2.7, 4.9), (s * 1.0, 1.55, 4.95)], 0.008, 4), 'z', float(a)), (0, 3.6, 0)), 'steel', dens=0)
    # ゴンドラ
    g = [[-1.95, 0.86, 0.62, 0.1, 2.2, 2.2], [-1.85, 1.0, 0.48, 0.26, 2.4, 2.4], [-1.6, 1.12, 0.38, 0.38, 2.8, 2.8], [-1.1, 1.18, 0.33, 0.44, 3.2, 3.2], [0.2, 1.18, 0.33, 0.44, 3.2, 3.2], [0.6, 1.14, 0.4, 0.38, 2.8, 2.8], [0.85, 1.02, 0.55, 0.22, 2.4, 2.4], [0.92, 0.9, 0.68, 0.08, 2, 2]]
    hull = kit.mesh(*body(g, np.r_[spread(-1.95, -1.1, 14, 0.2), spread(-1.1, 0.2, 10, 0)[1:], spread(0.2, 0.92, 10, 0.2)[1:]], 48))
    whole = copy(hull)
    room = np.array(g)
    room[:, 1] -= 0.03
    room[:, 2] += 0.05
    room[:, 3] -= 0.025
    boolean(hull, kit.mesh(*body(room, spread(-1.8, 0.7, 22, 0), 36)))
    holes = None
    for poly in GONDOLA_WINDOWS:
        p = kit.mesh(*prism(poly, -0.7, 0.7, 'x', 0.05, 6))
        boolean(hull, p, keep=True)
        holes = p if holes is None else boolean(holes, p, 'UNION')
    glass = copy(whole)
    boolean(glass, holes, 'INTERSECT')
    kit.add(surface_of(glass, whole), 'glass', smooth=70)
    kit.add(hull, 'gondola', smooth=45)
    kit.add(melt(kit, join(box((0, 1.15, -0.45), (0.7, 0.16, 1.9)), ball((0, 1.3, -0.45), (0.8, 0.2, 1.3))), 0.035, 6, 1800), 'envelope', dens=0.6)
    sit(kit, (-0.17, 0.62, -1.02), 0.62, hands=[(-0.27, 0.78, -1.32), (-0.08, 0.78, -1.32)], head='cap', dens=0.6, detail=0.5)
    sit(kit, (0.17, 0.62, -1.02), 0.6, hands=[(0.1, 0.68, -1.2), (0.25, 0.68, -1.2)], top='shirt2', dens=0.6, detail=0.5)
    kit.add(box((0, 0.62, -1.48), (0.56, 0.24, 0.14)), 'panel', dens=0.8, bevel=0.03)
    for z in (-0.86, -0.3, 0.2):
        for s in (-1, 1):
            kit.add(join(box((s * 0.17, 0.56, z), (0.24, 0.06, 0.24)), rot(box((s * 0.17, 0.74, z + 0.12), (0.24, 0.36, 0.05)), 'x', 10, (0, 0.58, z + 0.12))), 'seat', dens=0.5, bevel=0.02)
    # 車輪・エンジンと羽根
    kit.add(lathe([[0.02, -0.05], [0.1, -0.055], [0.145, -0.04], [0.15, 0], [0.145, 0.04], [0.1, 0.055], [0.02, 0.05]], 24, 'x', (0, 0.15, -0.35)), 'rubber')
    for s in (-1, 1):
        kit.add(tube([(s * 0.07, 0.15, -0.35), (s * 0.07, 0.4, -0.35)], 0.016, 8), 'steel', dens=0)
        kit.add(tube([(s * 0.36, 0.82, 0.15), (s * 0.75, 0.75, 0.15)], 0.05, 12, 2, 0.45, up=(0, 1, 0)), 'gondola', dens=0.7)
        n = [[-0.18, 0.8, 0.7, 0.03, 2, 2], [-0.12, 0.88, 0.62, 0.11, 2.2, 2.2], [0.1, 0.92, 0.57, 0.155, 2.4, 2.4], [0.34, 0.88, 0.62, 0.12, 2.2, 2.2], [0.46, 0.81, 0.69, 0.05, 2, 2]]
        kit.add(body(n, spread(-0.18, 0.46, 18), 28, cx=s * 0.75), 'gondola')
        kit.add(tube([(s * 0.75, 0.62, 0.05), (s * 0.78, 0.55, 0.12), (s * 0.78, 0.52, 0.24)], 0.022, 10, 8), 'exhaust', dens=0.7)
        node = 'spin0' if s < 0 else 'spin1'
        kit.pivots[node] = (s * 0.75, 0.75, 0.5)
        kit.add(lathe([[0.05, -0.03], [0.055, 0.0], [0.045, 0.06], [0.002, 0.11]], 20, at=(s * 0.75, 0.75, 0.5)), 'steel', node, dens=0)
        for a in (0, 120, 240):
            kit.add(move(rot(blade(0.04, 0.56, 0.1, (44, 18), 0.1, 10), 'z', a + 15), (s * 0.75, 0.75, 0.5)), 'blade', node, dens=0.8, smooth=60)
    return dict(size=2048, ao=1.5)


# 熱気球の球皮の断面 [半径, 高さ]。口が下、てっぺんが上
BALLOON = [[1.42, 5.1], [1.62, 5.7], [2.35, 6.9], [3.5, 8.4], [4.75, 10.1], [5.75, 12.0], [6.3, 13.9], [6.36, 15.6], [5.85, 17.4], [4.8, 18.9], [3.3, 20.0], [1.7, 20.55], [0.02, 20.7]]


def balloon(kit):
    gores, per = 24, 8
    p = np.array(BALLOON)
    t = np.r_[0, np.cumsum(np.hypot(*np.diff(p, axis=0).T))]
    q = pchip(t, p, np.linspace(0, t[-1], 74))
    s = np.linspace(0, 1, len(q))
    a = np.arange(gores * per) * 2 * PI / (gores * per)
    puff = np.abs(np.sin(a * gores / 2)) ** 0.8
    rings = []
    for (r, y), u in zip(q, s):
        k = 0.045 * math.sin(PI * min(1, u * 1.05)) ** 0.7
        w = r * (1 - k + k * 1.35 * puff) + 0.01 * np.sin(y * 9 + a * 24) * min(1, u * 4) * (1 - u)
        rings.append(np.stack([w * np.cos(a), np.full(len(a), y), w * np.sin(a)], 1))
    v, f = loft(rings, cap=False)
    kit.add((v, f), 'envelope', dens=0.34, smooth=60)
    # 内側（口から見える）
    inner = np.array(rings[:26]) * (0.985, 1, 0.985)
    v, f = loft(inner, cap=False)
    kit.add((v, [x[::-1] for x in f]), 'lining', dens=0.14, smooth=60)
    # 口の布と、球皮を吊る線
    sk = [[1.42, 5.1], [1.36, 4.7], [1.3, 4.35], [1.28, 4.34], [1.34, 4.7], [1.4, 5.1]]
    kit.add(lathe(sk, 64, 'y'), 'scoop', dens=0.6)
    lines = []
    for i in range(24):
        b = i * 2 * PI / 24
        c = (math.copysign(0.6, math.cos(b)), math.copysign(0.6, math.sin(b)))
        lines.append(tube([(c[0], 3.02, c[1]), (1.42 * math.cos(b), 5.15, 1.42 * math.sin(b))], 0.0055, 4))
    kit.add(join(*lines), 'steel', dens=0)
    # バーナーと枠
    for x, z in ((-0.6, -0.6), (0.6, -0.6), (-0.6, 0.6), (0.6, 0.6)):
        kit.add(tube([(x * 1.08, 1.05, z * 1.08), (x, 2.98, z)], 0.036, 12), 'sleeve', dens=0.8)
        kit.add(tube([(x * 0.98, 3.0, z), (x * 0.2, 3.03, z * 0.3)], 0.018, 8), 'steel', dens=0)
    for q in (((-0.6, -0.6), (0.6, -0.6)), ((0.6, -0.6), (0.6, 0.6)), ((0.6, 0.6), (-0.6, 0.6)), ((-0.6, 0.6), (-0.6, -0.6))):
        kit.add(tube([(q[0][0], 3.0, q[0][1]), (q[1][0], 3.0, q[1][1])], 0.024, 10), 'steel', dens=0)
    for x in (-0.19, 0.19):
        kit.add(lathe([[0.05, 2.86], [0.09, 2.9], [0.1, 3.0], [0.165, 3.05], [0.17, 3.42], [0.16, 3.42], [0.155, 3.08], [0.02, 3.05]], 28, 'y', (x, 0, 0)), 'steel', dens=0)
        for i in range(5):
            ring(kit, (x, 3.12 + i * 0.05, 0), 0.142, 0.009, 'copper', 'y', dens=0, seg=24, sec=6)
        kit.add(tube([(x, 2.86, 0), (x * 1.6, 2.6, 0.12), (x * 3.4, 2.0, 0.5), (x * 3.3, 1.0, 0.55)], 0.014, 8, 22), 'black', dens=0)
    # かご
    w, d = 0.75, 0.75
    outer = kit.mesh(*prism([(-d, -w), (d, -w), (d, w), (-d, w)], 0.04, 1.04, 'y', 0.12, 6))
    boolean(outer, kit.mesh(*prism([(-d + 0.05, -w + 0.05), (d - 0.05, -w + 0.05), (d - 0.05, w - 0.05), (-d + 0.05, w - 0.05)], 0.1, 1.3, 'y', 0.09, 6)))
    kit.add(outer, 'wicker', dens=1.6, smooth=50)
    rail = [(-w, -d), (0, -d), (w, -d), (w, 0), (w, d), (0, d), (-w, d), (-w, 0)]
    k = [(x * 0.99, 1.07, z * 0.99) for x, z in rail]
    v, f = tube([np.array(p) * (0.97, 1, 0.97) if abs(p[0]) == abs(p[2]) else p for p in k + k[:1]], 0.062, 14, 72)
    kit.add((v, f), 'leather', dens=0.8)
    kit.add(prism([(-d - 0.012, -w - 0.012), (d + 0.012, -w - 0.012), (d + 0.012, w + 0.012), (-d - 0.012, w + 0.012)], 0.0, 0.14, 'y', 0.13, 6), 'leather', dens=0.8, bevel=0.012)
    for x, z in ((-0.5, -0.45), (0.5, 0.45)):
        kit.add(lathe([[0.02, 0.1], [0.13, 0.11], [0.145, 0.16], [0.145, 0.86], [0.12, 0.94], [0.05, 0.97], [0.05, 1.03], [0.02, 1.03]], 24, 'y', (x, 0, z)), 'steel', dens=0)
    for (x, z, tp, hd) in ((-0.28, 0.1, 'shirt', 'cap'), (0.3, -0.18, 'shirt2', 'hair')):
        q = np.array([x, 0, z])
        J = dict(pelvis=(0, 0.98, 0), chest=(0, 1.36, 0.01), neck=(0, 1.53, 0), head=(0, 1.68, -0.03), shoulder=(0.18, 1.45, 0.01), hip=(0.09, 0.92, 0), knee=(0.1, 0.52, -0.02), ankle=(0.1, 0.17, 0.02))
        if hd == 'cap':
            J |= dict(elbowL=(-0.26, 1.2, -0.1), handL=(-0.36, 1.12, -0.32), elbowR=(0.27, 1.62, -0.1), handR=(0.22, 1.98, -0.06))
        else:
            J |= dict(elbow=(0.27, 1.2, -0.08), hand=(0.24, 1.13, -0.36))
        person(kit, {a: np.array(b) + q for a, b in J.items()}, top=tp, dens=0.9, detail=0.8, head='hair')
    ob = [('leather', tube([(s * 0.77, 0.62, z - 0.12), (s * 0.82, 0.56, z), (s * 0.77, 0.62, z + 0.12)], 0.018, 8, 10)) for s in (-1, 1) for z in (-0.4, 0.4)]
    kit.add(join(*[o[1] for o in ob]), 'leather', dens=0.6)
    return dict(size=2048, ao=2.5)


def kotatsu(kit):
    # ふとん。天板の縁から外へふくらみながら垂れ、すそで波打つ
    ns, nv = 240, 30
    def square(s, half, r):
        """角の丸い正方形の周（s = 0..1）と、そこでの外向き"""
        L = half - r
        side, arc = 2 * L, r * PI / 2
        tot = 4 * (side + arc)
        q = (s % 1) * tot
        for k in range(4):
            a = k * PI / 2
            if q < side:
                p, n = np.array([half, -L + q]), np.array([1.0, 0])
            elif q < side + arc:
                b = (q - side) / r
                p, n = np.array([L + r * math.cos(b), L + r * math.sin(b)]), np.array([math.cos(b), math.sin(b)])
            else:
                q -= side + arc
                continue
            c, w = math.cos(a), math.sin(a)
            m = np.array([[c, -w], [w, c]])
            return m @ p, m @ n
        return np.array([half, -L]), np.array([1.0, 0])
    g = np.zeros((ns, nv, 3))
    for i in range(ns):
        s = i / ns
        p, n = square(s, 0.905, 0.07)
        c = abs(n[0] * n[1]) * 2
        for j in range(nv):
            v = j / (nv - 1)
            fold = math.sin(s * 2 * PI * 22 + 1.4 * math.sin(s * 2 * PI * 3)) * 0.5 + 0.5 * math.sin(s * 2 * PI * 37 + 2)
            out = 0.02 + 0.10 * math.sin(min(1, v * 2.2) * PI / 2) + 0.20 * v**1.5 + 0.06 * v**1.6 * fold - 0.05 * c * v
            y = 0.70 + 0.035 * math.sin(min(1, v * 3.2) * PI) - 0.52 * v**1.12 + 0.012 * v * math.sin(s * 2 * PI * 13)
            if v > 0.93:
                out -= 0.35 * (v - 0.93)
            g[i, j] = (p[0] + n[0] * out, y, p[1] + n[1] * out)
    v = g.reshape(-1, 3)
    f = [(i * nv + j, i * nv + j + 1, ((i + 1) % ns) * nv + j + 1, ((i + 1) % ns) * nv + j) for i in range(ns) for j in range(nv - 1)]
    kit.add(thick(kit, v, f, 0.035), 'futon', smooth=70, dens=1.0)
    kit.add(prism([(-0.9, -0.9), (0.9, -0.9), (0.9, 0.9), (-0.9, 0.9)], 0.55, 0.705, 'y', 0.05), 'under', dens=0.3)
    kit.add(prism([(-0.925, -0.925), (0.925, -0.925), (0.925, 0.925), (-0.925, 0.925)], 0.718, 0.762, 'y', 0.06, 6), 'wood', bevel=0.009, seg=3)
    # みかんの籠・湯のみ・急須・本・眼鏡
    c = np.array([0.26, 0.762, 0.16])
    kit.add(lathe([[0.02, 0.0], [0.16, 0.0], [0.2, 0.02], [0.265, 0.085], [0.28, 0.1], [0.268, 0.108], [0.25, 0.09], [0.19, 0.03], [0.02, 0.02]], 44, 'y', c), 'basket')
    rng = np.random.default_rng(2)
    spots = [(0, 0.072, 0), (0.125, 0.07, 0.02), (-0.09, 0.072, 0.095), (-0.1, 0.07, -0.08), (0.05, 0.07, -0.125), (0.06, 0.075, 0.13), (0.03, 0.16, 0.03), (-0.045, 0.158, -0.035), (0.075, 0.152, -0.05)]
    for i, q in enumerate(spots):
        o = kit.mesh(*ball((0, 0, 0), (0.066, 0.055, 0.066), 22, 14))
        ob = kit.add(o, 'mikan', dens=1.0, smooth=80)
        from mathutils import Euler, Matrix, Vector
        e = Euler(rng.uniform(-0.5, 0.5, 3))
        k = c + q
        ob.data.transform(Matrix.Translation(Vector((k[0], -k[2], k[1]))) @ e.to_matrix().to_4x4())
        w = Vector((k[0], -k[2], k[1])) + e.to_matrix() @ Vector((0, 0, 0.054))
        kit.add(ball((w.x, w.z, -w.y), (0.009, 0.004, 0.009), 7, 4), 'stem', dens=0)
    for x, z in ((-0.42, -0.34), (-0.5, 0.36)):
        kit.add(lathe([[0.02, 0.0], [0.03, 0.0], [0.031, 0.006], [0.037, 0.02], [0.04, 0.085], [0.0375, 0.0865], [0.034, 0.02], [0.002, 0.014]], 28, 'y', (x, 0.762, z), smooth=18), 'cup', dens=1.2)
        kit.add(lathe([[0.002, 0.066], [0.0365, 0.066]], 24, 'y', (x, 0.762, z)), 'tea', dens=0)
    pot = np.array([-0.12, 0.762, -0.5])
    kit.add(join(lathe([[0.02, 0], [0.05, 0], [0.075, 0.03], [0.08, 0.06], [0.06, 0.095], [0.035, 0.103], [0.03, 0.112], [0.012, 0.116], [0.012, 0.13], [0.002, 0.134]], 32, 'y', pot, smooth=24), tube([pot + (0.06, 0.05, 0), pot + (0.1, 0.07, 0), pot + (0.115, 0.1, 0)], [0.018, 0.012, 0.009], 10, 8), tube([pot + (0, 0.07, -0.07), pot + (0, 0.085, -0.17)], [0.013, 0.016], 10, 4)), 'pot', dens=1.0)
    kit.add(rot(join(box((-0.45, 0.768, 0.02), (0.18, 0.012, 0.256))), 'y', 14, (-0.45, 0, 0.02)), 'book', dens=1.2, bevel=0.002)
    kit.add(rot(box((0.5, 0.774, -0.45), (0.05, 0.022, 0.17)), 'y', -24, (0.5, 0, -0.45)), 'black', dens=0, bevel=0.006)
    # 送風機
    for i, (sx, sz) in enumerate(((-1, -1), (1, -1), (-1, 1), (1, 1))):
        m = np.array([sx * 0.75, 0.1, sz * 0.75])
        kit.add(lathe([[0.31, 0.02], [0.33, 0.05], [0.36, 0.055], [0.365, 0.0], [0.35, -0.09], [0.33, -0.1], [0.315, -0.07]], 44, 'y', m), 'duct', dens=0.7)
        kit.add(lathe([[0.002, -0.05], [0.05, -0.048], [0.055, 0.0], [0.05, 0.03], [0.002, 0.034]], 20, 'y', m), 'black', dens=0)
        for a in range(0, 180, 60):
            kit.add(rot(box(m + (0, -0.055, 0), (0.64, 0.02, 0.014)), 'y', a + 15.0, m), 'steel', dens=0)
        kit.add(tube([m + (0, 0.05, 0), m * (0.72, 0, 0.72) + (0, 0.4, 0)], 0.028, 10), 'steel', dens=0)
        node = f'spin{i}'
        kit.pivots[node] = tuple(m)
        for a in range(0, 360, 72):
            b = rot(blade(0.045, 0.305, 0.1, (38, 20), 0.07, 8), 'x', -90)
            if sx * sz < 0:
                b = (b[0] * (1, 1, -1), b[1])
            kit.add(move(rot(b, 'y', float(a)), m), 'fan', node, dens=0.7, smooth=60)
    return dict(size=2048, ao=0.6)


def thick(kit, v, f, t):
    ob = kit.mesh(v, f)
    m = ob.modifiers.new('t', 'SOLIDIFY')
    m.thickness, m.offset = t, 0
    return apply(ob)


MODELS = dict(prop=prop, mamachari=mamachari, ufo=ufo, rocket=rocket, drone=drone, paper=paper, glider=glider, heli=heli, broom=broom, carpet=carpet, blimp=blimp, balloon=balloon, kotatsu=kotatsu)
