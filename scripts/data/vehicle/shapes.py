"""乗り物の形を作る共通の部品（Blender の中で動く）。座標はゲームと同じ: x = 右、y = 上、z = 後ろ [m]。"""
import math

import bmesh
import bpy
import numpy as np
from mathutils import Vector, noise
from mathutils.bvhtree import BVHTree

PI = math.pi


def to_blender(v):
    v = np.asarray(v, float).reshape(-1, 3)
    return np.stack([v[:, 0], -v[:, 2], v[:, 1]], 1)


def pchip(x, y, xs):
    """行き過ぎない 3 次の補間。y は列ごとに補間する"""
    x = np.asarray(x, float)
    y = np.asarray(y, float).reshape(len(x), -1)
    xs = np.atleast_1d(np.asarray(xs, float))
    h = np.diff(x)
    d = np.diff(y, axis=0) / h[:, None]
    m = np.zeros_like(y)
    m[0], m[-1] = d[0], d[-1]
    for i in range(1, len(x) - 1):
        w1, w2 = 2 * h[i] + h[i - 1], h[i] + 2 * h[i - 1]
        with np.errstate(all='ignore'):
            m[i] = np.where(d[i - 1] * d[i] > 0, (w1 + w2) / (w1 / d[i - 1] + w2 / d[i]), 0)
    k = np.clip(np.searchsorted(x, xs, side='right') - 1, 0, len(h) - 1)
    t = ((xs - x[k]) / h[k])[:, None]
    hk = h[k][:, None]
    return (2 * t**3 - 3 * t**2 + 1) * y[k] + (t**3 - 2 * t**2 + t) * hk * m[k] + (3 * t**2 - 2 * t**3) * y[k + 1] + (t**3 - t**2) * hk * m[k + 1]


def spread(a, b, n, k=0.6):
    """a..b を n 点に分ける。k が大きいほど両端を細かくする"""
    t = np.linspace(0, 1, n)
    return a + (b - a) * ((1 - k) * t + k * (0.5 - 0.5 * np.cos(PI * t)))


# ---- 部品の登録 ----


class Kit:
    """1 機ぶんの部品。mat は塗り分けの名前、node はゲームで動かす単位（body = 動かない）"""

    def __init__(self):
        self.parts = []
        self.pivots = {}

    def mesh(self, verts, faces, name='tmp'):
        me = bpy.data.meshes.new(name)
        me.from_pydata(to_blender(verts).tolist(), [], [tuple(int(i) for i in f) for f in faces])
        me.validate()
        ob = bpy.data.objects.new(name, me)
        bpy.context.scene.collection.objects.link(ob)
        bm = bmesh.new()
        bm.from_mesh(me)
        bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-6)
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        bm.to_mesh(me)
        bm.free()
        return ob

    def add(self, shape, mat, node='body', dens=1.0, smooth=38, sub=0, bevel=0.0, mirror=False, seg=2):
        """dens は塗りの細かさの倍率（0 = 1 色で塗る）。mirror = 左右対称にもう 1 つ"""
        ob = shape if isinstance(shape, bpy.types.Object) else self.mesh(*shape, name=mat)
        if bevel:
            m = ob.modifiers.new('b', 'BEVEL')
            m.width, m.segments, m.limit_method, m.angle_limit = bevel, seg, 'ANGLE', math.radians(40)
        if sub:
            m = ob.modifiers.new('s', 'SUBSURF')
            m.levels = m.render_levels = sub
        apply(ob)
        self.parts.append(dict(ob=ob, mat=mat, node=node, dens=dens, smooth=smooth))
        if mirror:
            me = ob.data.copy()
            co = np.empty(len(me.vertices) * 3)
            me.vertices.foreach_get('co', co)
            co[0::3] *= -1
            me.vertices.foreach_set('co', co)
            me.flip_normals()
            twin = bpy.data.objects.new(mat, me)
            bpy.context.scene.collection.objects.link(twin)
            self.parts.append(dict(ob=twin, mat=mat, node=node, dens=dens, smooth=smooth))
        return ob


def apply(ob):
    """付けた変形（モディファイア）を確定する"""
    if not ob.modifiers:
        return ob
    dg = bpy.context.evaluated_depsgraph_get()
    dg.update()
    me = bpy.data.meshes.new_from_object(ob.evaluated_get(dg))
    ob.modifiers.clear()
    ob.data = me
    return ob


def boolean(ob, other, op='DIFFERENCE', keep=False):
    m = ob.modifiers.new('bool', 'BOOLEAN')
    m.operation, m.object, m.solver = op, other, 'EXACT'
    apply(ob)
    if not keep:
        bpy.data.objects.remove(other)
    return ob


def copy(ob):
    c = ob.copy()
    c.data = ob.data.copy()
    bpy.context.scene.collection.objects.link(c)
    return c


def surface_of(ob, original, dist=0.004):
    """くり抜いた形から、元の表面に乗っている面だけを残す（窓ガラスに使う）"""
    bm = bmesh.new()
    bm.from_mesh(original.data)
    tree = BVHTree.FromBMesh(bm)
    bm.free()
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    drop = []
    for f in bm.faces:
        pts = [f.calc_center_median()] + [v.co for v in f.verts]
        hits = [tree.find_nearest(p) for p in pts]
        if any(h[3] is None or h[3] > dist for h in hits) or abs(hits[0][1].dot(f.normal)) < 0.6:
            drop.append(f)
    bmesh.ops.delete(bm, geom=drop, context='FACES')
    bm.to_mesh(ob.data)
    bm.free()
    return ob


# ---- 形 ----


def loft(rings, cap=True):
    r = np.asarray(rings, float)
    n, s = r.shape[:2]
    faces = [(i * s + j, i * s + (j + 1) % s, (i + 1) * s + (j + 1) % s, (i + 1) * s + j) for i in range(n - 1) for j in range(s)]
    if cap:
        faces += [tuple(range(s)), tuple(range((n - 1) * s, n * s))]
    return r.reshape(-1, 3), faces


def section(z, top, bot, hw, nt=2.4, nb=2.4, cx=0.0, seg=48, mid=0.5):
    """胴体の断面。角の丸みを n で変える（2 = 楕円、4 = 角ばる）"""
    a = np.linspace(0, 2 * PI, seg, endpoint=False) + PI / seg
    c, s = np.cos(a), np.sin(a)
    cy = bot + (top - bot) * mid
    n = np.where(s >= 0, nt, nb)
    h = np.where(s >= 0, top - cy, cy - bot)
    return np.stack([cx + hw * np.sign(c) * np.abs(c) ** (2 / n), cy + h * np.sign(s) * np.abs(s) ** (2 / n), np.full(seg, z)], 1)


def body(stations, zs, seg=48, cx=0.0, mid=0.5):
    """断面の表 [z, 上, 下, 半幅, 上の丸み, 下の丸み] をなめらかにつなぐ"""
    st = np.asarray(stations, float)
    v = pchip(st[:, 0], st[:, 1:], zs)
    return loft([section(z, *p, cx=cx, seg=seg, mid=mid) for z, p in zip(zs, v)])


def lathe(profile, seg=32, axis='z', at=(0, 0, 0), smooth=0):
    """回転体。profile は [半径, 軸方向の位置]"""
    p = np.asarray(profile, float)
    if smooth:
        t = np.r_[0, np.cumsum(np.hypot(*np.diff(p, axis=0).T))]
        p = pchip(t, p, spread(0, t[-1], smooth, 0.3))
    a = np.linspace(0, 2 * PI, seg, endpoint=False)
    rings = []
    for r, h in p:
        r = max(r, 1e-4)
        x, y, z = r * np.cos(a), r * np.sin(a), np.full(seg, h)
        rings.append(np.stack({'z': (x, y, z), 'y': (x, z, -y), 'x': (z, x, y)}[axis], 1))
    v, f = loft(rings)
    return v + np.asarray(at, float), f


def curve(points, n):
    """点をなめらかに通る線"""
    p = np.asarray(points, float)
    if len(p) == 2:
        return p[0] + (p[1] - p[0]) * np.linspace(0, 1, n)[:, None]
    q = np.vstack([2 * p[0] - p[1], p, 2 * p[-1] - p[-2]])
    out = []
    for t in np.linspace(0, len(p) - 1, n):
        i = min(int(t), len(p) - 2)
        u = t - i
        a, b, c, d = q[i], q[i + 1], q[i + 2], q[i + 3]
        out.append(0.5 * (2 * b + (c - a) * u + (2 * a - 5 * b + 4 * c - d) * u * u + (3 * b - a - 3 * c + d) * u**3))
    return np.array(out)


def tube(points, r, seg=12, n=None, flat=1.0, up=(0, 1, 0)):
    """線に沿った管。r は数か、点ごとの太さ。flat は up 向きのつぶし"""
    n = n or (2 if len(points) == 2 else len(points) * 5)
    c = curve(points, n)
    rr = np.full(n, float(r)) if np.isscalar(r) else np.interp(np.linspace(0, 1, n), np.linspace(0, 1, len(r)), r)
    t = np.gradient(c, axis=0)
    t /= np.linalg.norm(t, axis=1)[:, None]
    ref = np.asarray(up, float)
    a = np.linspace(0, 2 * PI, seg, endpoint=False)
    rings = []
    u = None
    for i in range(n):
        base = ref if u is None else u
        w = np.cross(t[i], base)
        if np.linalg.norm(w) < 1e-3:
            w = np.cross(t[i], (1, 0, 0) if abs(t[i][0]) < 0.9 else (0, 0, 1))
        w /= np.linalg.norm(w)
        u = np.cross(w, t[i])
        rings.append(c[i] + rr[i] * (np.cos(a)[:, None] * w + flat * np.sin(a)[:, None] * u))
    return loft(rings)


def foil(n=36, t=0.12, camber=0.02, pos=0.4):
    """翼型（NACA 4 桁）。(前縁からの距離, 厚み方向) を 1 周ぶん返す"""
    x = 0.5 - 0.5 * np.cos(np.linspace(0, PI, n // 2 + 1))
    yt = 5 * t * (0.2969 * np.sqrt(x) - 0.126 * x - 0.3516 * x**2 + 0.2843 * x**3 - 0.1015 * x**4) + 0.0012 * x
    yc = np.where(x < pos, camber / pos**2 * (2 * pos * x - x * x), camber / (1 - pos) ** 2 * (1 - 2 * pos + 2 * pos * x - x * x))
    up = np.stack([x, yc + yt], 1)
    lo = np.stack([x, yc - yt], 1)
    return np.vstack([up[::-1], lo[1:]])


def wing(stations, n=36, axis='x', camber=0.02):
    """翼。stations は [翼幅方向, 前縁の位置 a, 前縁の z, 翼弦, 厚み比, ねじり度]。axis = 'x' は主翼（a は y）、'y' は垂直尾翼（a は x）"""
    rings = []
    for s, a, z, c, t, tw in stations:
        f = foil(n, t, camber if axis == 'x' else 0)
        w = math.radians(tw)
        dz, dt = f[:, 0] * c, f[:, 1] * c
        dz, dt = dz * math.cos(w) + dt * math.sin(w), dt * math.cos(w) - dz * math.sin(w)
        rings.append(np.stack([np.full(len(f), s), a + dt, z + dz], 1) if axis == 'x' else np.stack([a + dt, np.full(len(f), s), z + dz], 1))
    return loft(rings)


def round_tip(stations, length, n=6, side=1):
    """翼の端を丸める。最後の断面から length だけ伸ばして細くする"""
    s, a, z, c, t, tw = stations[-1]
    out = [list(q) for q in stations]
    for u in np.linspace(0, 1, n + 1)[1:]:
        k = math.sqrt(max(0.0, 1 - u * u))
        out.append([s + side * length * u, a + 0.25 * t * c * (1 - k), z + c * 0.32 * (1 - k), max(c * (0.45 + 0.55 * k), 1e-3), max(t * k, 0.004) * c / (c * (0.45 + 0.55 * k)), tw])
    return out


def box(c, s, bevel=0.0):
    x, y, z = np.asarray(s, float) / 2
    v = np.array([(-x, -y, -z), (x, -y, -z), (x, y, -z), (-x, y, -z), (-x, -y, z), (x, -y, z), (x, y, z), (-x, y, z)]) + np.asarray(c, float)
    return v, [(0, 3, 2, 1), (4, 5, 6, 7), (0, 1, 5, 4), (2, 3, 7, 6), (1, 2, 6, 5), (0, 4, 7, 3)]


def ball(c, r, seg=24, rings=14, power=1.0):
    r = np.broadcast_to(np.asarray(r, float), 3)
    out = []
    for i in range(rings + 1):
        p = PI * i / rings
        a = np.linspace(0, 2 * PI, seg, endpoint=False)
        k = max(math.sin(p), 1e-4)
        out.append(np.stack([np.cos(a) * k, np.full(seg, math.cos(p)), np.sin(a) * k], 1))
    v, f = loft(out)
    if power != 1.0:
        v = np.sign(v) * np.abs(v) ** power
    return v * r + np.asarray(c, float), f


def prism(poly, x0, x1, axis='x', r=0.0, n=5):
    """多角形（z, y）を x0..x1 に押し出す。r は角の丸み"""
    p = np.asarray(poly, float)
    if r:
        out = []
        for i in range(len(p)):
            a, b, c = p[i - 1], p[i], p[(i + 1) % len(p)]
            u, w = (a - b) / np.linalg.norm(a - b), (c - b) / np.linalg.norm(c - b)
            k = min(r, 0.45 * np.linalg.norm(a - b), 0.45 * np.linalg.norm(c - b))
            for t in np.linspace(0, 1, n):
                out.append((1 - t) ** 2 * (b + u * k) + 2 * t * (1 - t) * b + t * t * (b + w * k))
        p = np.array(out)
    def at(x):
        col = np.full(len(p), float(x))
        return np.stack({'x': (col, p[:, 1], p[:, 0]), 'y': (p[:, 0], col, p[:, 1]), 'z': (p[:, 0], p[:, 1], col)}[axis], 1)
    return loft([at(x0), at(x1)])


def rot(shape, axis, deg, about=(0, 0, 0)):
    v, f = shape
    o = np.asarray(about, float)
    c, s = math.cos(math.radians(deg)), math.sin(math.radians(deg))
    m = {'x': [[1, 0, 0], [0, c, -s], [0, s, c]], 'y': [[c, 0, s], [0, 1, 0], [-s, 0, c]], 'z': [[c, -s, 0], [s, c, 0], [0, 0, 1]]}[axis]
    return (np.asarray(v, float) - o) @ np.array(m).T + o, f


def move(shape, d, s=1.0):
    return np.asarray(shape[0], float) * np.asarray(s, float) + np.asarray(d, float), shape[1]


def join(*shapes):
    vs, fs, o = [], [], 0
    for v, f in shapes:
        vs.append(np.asarray(v, float))
        fs += [tuple(i + o for i in q) for q in f]
        o += len(v)
    return np.vstack(vs), fs


def rough_up(ob, amp, freq, seed=0.0, octaves=3):
    """布のしわなど、表面を法線の向きに少し波打たせる"""
    me = ob.data
    for v in me.vertices:
        p = v.co * freq + Vector((seed, seed * 1.7, seed * 0.3))
        v.co += v.normal * (amp * noise.fractal(p, 1.0, 2.0, octaves))
    me.update()
    return ob


def melt(kit, shape, voxel=0.018, smooth=6, faces=1500, amp=0.0, freq=9.0, seed=0.0):
    """重ねた形をひとつながりの肉にする（人の体や布のかたまり）"""
    ob = kit.mesh(*shape)
    m = ob.modifiers.new('r', 'REMESH')
    m.mode, m.voxel_size = 'VOXEL', voxel
    m = ob.modifiers.new('m', 'SMOOTH')
    m.factor, m.iterations = 0.5, smooth
    apply(ob)
    if amp:
        rough_up(ob, amp, freq, seed)
    n = len(ob.data.polygons)
    if n * 2 > faces:
        m = ob.modifiers.new('d', 'DECIMATE')
        m.ratio = faces / (n * 2)
        apply(ob)
    return ob


def person(kit, j, node='body', top='shirt', legs='pants', head='hair', dens=1.0, detail=1.0, shoes='shoe', gloves=None):
    """人。j は関節の位置（pelvis, chest, neck, head, shoulder, elbow, hand, hip, knee, ankle, toe。左右は x の符号）"""
    P = {k: np.asarray(v, float) for k, v in j.items()}
    m = np.array([-1.0, 1, 1])
    def side(k, s):
        q = P.get(k + ('L' if s < 0 else 'R'))
        return q if q is not None else P[k] * (m if s < 0 else 1)
    mid = (P['pelvis'] + P['chest']) / 2
    fwd = np.array([0, 0, -1.0])
    torso = [ball(P['pelvis'], (0.165, 0.13, 0.13)), ball(mid, (0.15, 0.17, 0.115)), ball(P['chest'], (0.185, 0.17, 0.13)), tube([P['pelvis'], mid, P['chest'], P['neck']], [0.14, 0.135, 0.14, 0.062], 16, 12)]
    for s in (-1, 1):
        a, b, c = side('shoulder', s), side('elbow', s), side('hand', s)
        torso += [ball(a, 0.072), tube([P['chest'] * 0.6 + a * 0.4, a], [0.11, 0.07], 12), tube([a, b, c], [0.068, 0.052, 0.036], 12, 14)]
    kit.add(melt(kit, join(*torso), 0.016, 5, int(3000 * detail), 0.007, 9, 1.0), top, node, dens)
    pants = [ball(P['pelvis'] - (0, 0.03, 0), (0.168, 0.12, 0.135))]
    for s in (-1, 1):
        a, b, c = side('hip', s), side('knee', s), side('ankle', s)
        pants += [ball(a, 0.095), tube([P['pelvis'], a], 0.1, 12), tube([a, b, c], [0.092, 0.066, 0.048], 12, 16)]
        t = side('toe', s) if 'toe' in P else c + (0, -0.05, -0.17)
        kit.add(melt(kit, join(tube([c + (0, -0.03, 0.05), (c + t) / 2 + (0, 0.005, 0), t], [0.045, 0.05, 0.036], 12, 8), ball(c, 0.05)), 0.014, 3, int(300 * detail)), shoes, node, dens)
        h = side('hand', s)
        d = h - side('elbow', s)
        d /= np.linalg.norm(d)
        kit.add(melt(kit, join(ball(h + d * 0.05, (0.04, 0.034, 0.045)), tube([h + d * 0.05, h + d * 0.1 + fwd * 0.015, h + d * 0.115 + (0, -0.03, 0)], [0.032, 0.03, 0.018], 10), tube([h + d * 0.03, h + d * 0.07 + (-s * 0.035, 0.012, 0)], [0.017, 0.013], 8)), 0.009, 2, int(260 * detail)), gloves or 'skin', node, dens)
    kit.add(melt(kit, join(*pants), 0.018, 5, int(2200 * detail), 0.006, 8, 5.0), legs, node, dens)
    h = P['head']
    face = [ball(h, (0.078, 0.105, 0.096)), ball(h + (0, -0.05, -0.028), (0.056, 0.062, 0.064)), ball(h + (0, -0.012, -0.097), (0.013, 0.024, 0.019)), ball(h + (0, -0.088, -0.066), (0.026, 0.02, 0.024)), tube([P['neck'] - (0, 0.05, 0), h - (0, 0.05, -0.02)], [0.062, 0.052], 14)]
    for s in (-1, 1):
        face.append(ball(h + (s * 0.08, -0.008, 0.012), (0.011, 0.032, 0.02)))
    kit.add(melt(kit, join(*face), 0.008, 3, int(1800 * detail)), 'skin', node, dens * 1.4)
    if head == 'hair':
        hair = kit.mesh(*join(ball(h + (0, 0.022, 0.022), (0.088, 0.103, 0.1)), ball(h + (0, -0.03, 0.05), (0.079, 0.085, 0.062))))
        m = hair.modifiers.new('r', 'REMESH')
        m.mode, m.voxel_size = 'VOXEL', 0.008
        apply(hair)
        rough_up(hair, 0.006, 24, 3.0)
        kit.add(hair, 'hair', node, dens)
