"""カメラのすぐ近くで使う、葉の付いた立体の木と、その葉の束の絵を作る（Blender 4.2）。

使い方: blender -b -P mesh.py -- <素材のフォルダ> <出力フォルダ>
  leaves-<葉の種類>-<番号>.exr  葉の束を正面から見た絵（色と透明度）
  near.bin / near.json          木ごとの葉の板と幹・枝の頂点

木の組み立ては bake.py と同じ物を使うので、遠くの絵と同じ形になる。日なた・日かげは、ゲームの中で遠くの絵から借りる。
"""
import importlib.util
import json
import math
import os
import sys

import bpy
import numpy as np
from mathutils import Matrix, Quaternion

SRC, OUT = sys.argv[sys.argv.index('--') + 1:][:2]
spec = importlib.util.spec_from_file_location('bake', os.path.join(os.path.dirname(os.path.abspath(__file__)), 'bake.py'))
bake = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bake)
KINDS = ['small', 'island', 'fir', 'pine']
CARDS = dict(small=1050, island=1050, fir=900, pine=620)  # 1 本の葉の板の数
CARD = dict(small=1.6, island=1.5, fir=1.65, pine=1.4)  # 板の一辺 [m]


def cluster(kind, seed):
    """葉の束を正面から描く"""
    bpy.ops.wm.read_factory_settings(use_empty=True)
    rng = np.random.default_rng(seed)
    folder, names, _, unit = bake.LEAF[kind]
    sc = bpy.context.scene
    with bpy.data.libraries.load(f'{SRC}/{folder}/{folder}.blend', link=False) as (_, b):
        b.objects = list(names)
    mat = bake.leaf_material(kind, (1, 1, 1))
    for o in b.objects:
        for s in range(len(o.data.materials)):
            o.data.materials[s] = mat
    size = dict(small=0.62, island=0.5, fir=0.95, pine=0.62)[kind] / CARD[kind] * 2
    n = dict(small=26, island=30, fir=11, pine=17)[kind]
    # 丸い束だと、並べたときに円い模様に見える。長さのちがう数本の小枝に沿って葉を付け、縁をぎざぎざにする
    twigs = [(i * 6.28 / 5 + rng.normal(0, 0.3), rng.uniform(0.5, 0.92)) for i in range(5)]
    for i in range(n):
        o = b.objects[rng.integers(0, len(b.objects))].copy()
        a, r = twigs[i % 5]
        r *= rng.random() ** 0.6
        p = np.array([math.cos(a) * r, math.sin(a) * r]) + rng.normal(0, 0.09, 2)
        out = math.atan2(p[1], p[0]) - math.pi / 2 + rng.normal(0, 0.6)
        s = size / unit * rng.uniform(0.8, 1.2)
        o.matrix_world = Matrix.Translation((p[0] * 0.9 - math.cos(out + math.pi / 2) * size * 0.4, p[1] * 0.9 - math.sin(out + math.pi / 2) * size * 0.4, rng.uniform(-0.2, 0.2))) @ Matrix.Rotation(out, 4, 'Z') @ Matrix.Rotation(rng.normal(0, 0.4), 4, 'X') @ Matrix.Rotation(rng.normal(0, 0.4), 4, 'Y') @ Matrix.Scale(s, 4)
        sc.collection.objects.link(o)
    sc.render.engine = 'CYCLES'
    p = bpy.context.preferences.addons['cycles'].preferences
    p.compute_device_type = 'OPTIX'
    p.get_devices()
    sc.cycles.device, sc.cycles.samples, sc.cycles.use_denoising = 'GPU', 64, False
    sc.render.film_transparent = True
    sc.view_settings.view_transform = 'Standard'
    w = bpy.data.worlds.new('sky')
    sc.world = w
    w.use_nodes = True
    cam = bpy.data.cameras.new('cam')
    cam.type, cam.ortho_scale = 'ORTHO', 2.0
    co = bpy.data.objects.new('cam', cam)
    co.location = (0, 0, 4)
    sc.collection.objects.link(co)
    sc.camera = co
    sc.render.resolution_x = sc.render.resolution_y = 512
    sc.render.image_settings.file_format, sc.render.image_settings.color_mode = 'OPEN_EXR', 'RGBA'
    sc.render.filepath = f'{OUT}/leaves-{kind}-{seed}.exr'
    bpy.ops.render.render(write_still=True)


def tube(points, sides):
    """中心線と太さから、枝の筒を作る"""
    P = np.array([p[:3] for p in points], float)
    R = np.array([p[3] for p in points])
    T = np.gradient(P, axis=0)
    T /= np.linalg.norm(T, axis=1, keepdims=True) + 1e-9
    a = np.cross(T, [0.3, 0.9, 0.1])
    a /= np.linalg.norm(a, axis=1, keepdims=True) + 1e-9
    b = np.cross(T, a)
    ang = np.arange(sides) / sides * 2 * math.pi
    v = (P[:, None] + (a[:, None] * np.cos(ang)[None, :, None] + b[:, None] * np.sin(ang)[None, :, None]) * R[:, None, None]).reshape(-1, 3)
    f = [(i * sides + j, i * sides + (j + 1) % sides, (i + 1) * sides + (j + 1) % sides, (i + 1) * sides + j) for i in range(len(P) - 1) for j in range(sides)]
    return v, f


def trim(points, keep):
    """枝を根もとから keep の割合の長さで切り、先を細める。葉の板は間引いてあるので、先まで描くと葉の外へ突き出る"""
    P = np.array(points, float)
    s = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(P[:, :3], axis=0), axis=1))])
    out = np.stack([np.interp(np.linspace(0, keep, len(P)) * s[-1], s, P[:, k]) for k in range(4)], 1)
    out[:, 3] *= np.linspace(1, 0.35, len(P))
    return out


def model(t):
    """葉の板と枝を、単位の球の座標（ゲームの向き）で返す。葉の板は 4 つの角とも中心の位置を入れ、ゲーム側でカメラの方へ広げる"""
    rng = np.random.default_rng(t['seed'])
    L, limbs = bake.lumps(t, rng)
    P, Q, S, I = bake.sprays(t, L, rng)
    sx, top, _ = bake.fit(t, P, S)
    kind, tall = t['leaf'], t.get('tall', 1)
    unit = bake.LEAF[kind][3]
    card = CARD[kind] * t.get('fine', 1) / top * tall
    # 杉のてっぺんは板が足りないと幹が突き出るので、必ず入れる
    crest = np.flatnonzero((P[:, 2] > t['h'] * 0.93) & (kind == 'fir'))
    pick = np.concatenate([crest, rng.permutation(len(P))])[:CARDS[kind]]
    pos, uv = [], []
    for k in pick:
        c = P[k] + np.array(Quaternion(Q[k]).to_matrix())[:, 1] * S[k] * unit * 0.45
        cell = rng.integers(0, 4)
        for u, v in ((0, 0), (1, 0), (1, 1), (0, 1)):
            pos.append(c)
            uv.append((cell + u, KINDS.index(kind) + v))
    quads = [(i, i + 1, i + 2, i + 3) for i in range(0, len(pos), 4)]
    pos, uv = np.array(pos), np.array(uv, float)
    big = sorted(limbs, key=lambda l: -l[0][3])
    keep = big[:27 if t['kind'] in ('pine', 'cedar', 'cypress', 'bamboo') else 16]
    for i, l in enumerate(keep):
        if i == 0:
            l = [(*p[:3], p[3] * min(1, (t['h'] - p[2]) / t['h'] * 5)) for p in l if p[2] < t['h'] * 0.9]
        else:
            l = trim(l, 0.6)
        v, f = tube(l, 7 if i == 0 else 4)
        quads += [tuple(len(pos) + k for k in q) for q in f]
        pos = np.concatenate([pos, v])
        uv = np.concatenate([uv, np.full((len(v), 2), -1.0)])
    unitp = np.stack([pos[:, 0] * sx, (pos[:, 2] / top * 2 - 1) * tall, -pos[:, 1] * sx], 1)
    return unitp, uv, np.array(quads), card


def main():
    os.makedirs(OUT, exist_ok=True)
    blob, table = b'', []
    for t in (t for t in bake.TREES if t['kind'] != 'grove'):
        p, uv, q, card = model(t)
        idx = np.concatenate([q[:, [0, 1, 2]], q[:, [0, 2, 3]]], 1).reshape(-1, 3)
        table.append(dict(name=t['name'], vertices=len(p), triangles=len(idx), card=card))
        blob += np.clip(np.round(p / 1.25 * 32767), -32767, 32767).astype('<i2').tobytes()
        blob += np.round((uv + 1) / 5 * 255).astype(np.uint8).tobytes()
        blob += idx.astype('<u2').tobytes()
        blob += b'\0' * (-len(blob) % 4)
    open(f'{OUT}/near.bin', 'wb').write(blob)
    json.dump(table, open(f'{OUT}/near.json', 'w'))
    print('NEAR', len(blob), json.dumps(table), flush=True)
    for kind in KINDS:
        for seed in range(4):
            cluster(kind, seed)


main()
