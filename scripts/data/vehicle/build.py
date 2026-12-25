"""乗り物の形を作り、UV を開き、AO を焼いて書き出す（Blender の中で動く）。
使い方: blender -b -P build.py -- <作業フォルダ> <名前,名前|all>"""
import os
import sys
import time

import bpy
import numpy as np
from mathutils import Matrix, Vector

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import models  # noqa: E402
from shapes import Kit, apply  # noqa: E402

out, names = sys.argv[sys.argv.index('--') + 1:][:2]
names = list(models.MODELS) if names == 'all' else names.split(',')

STRIP = 1 / 64  # アトラスの下の帯。1 色で塗る部品の色を並べる


def select(obs):
    bpy.ops.object.select_all(action='DESELECT')
    for o in obs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = obs[0]


def join(obs, name):
    select(obs)
    if len(obs) > 1:
        bpy.ops.object.join()
    o = bpy.context.view_layer.objects.active
    o.name = o.data.name = name
    return o


def uv_area(me, uv):
    """面積の比から、UV を実寸（1 = 1 m）にそろえる倍率を出す"""
    a3 = sum(p.area for p in me.polygons)
    q = np.empty(len(me.loops) * 2)
    uv.data.foreach_get('uv', q)
    q = q.reshape(-1, 2)
    a2 = 0.0
    for p in me.polygons:
        c = q[p.loop_start:p.loop_start + p.loop_total]
        x, y = c[:, 0], c[:, 1]
        a2 += abs(np.dot(x, np.roll(y, -1)) - np.dot(y, np.roll(x, -1))) / 2
    return q, np.sqrt(a3 / max(a2, 1e-12))


def unwrap(part):
    ob = part['ob']
    me = ob.data
    while me.uv_layers:
        me.uv_layers.remove(me.uv_layers[0])
    uv = me.uv_layers.new(name='UVMap')
    if part['dens'] <= 0:
        return
    select([ob])
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.uv.smart_project(angle_limit=np.radians(62), island_margin=0.0)
    bpy.ops.object.mode_set(mode='OBJECT')
    uv = me.uv_layers[0]
    q, k = uv_area(me, uv)
    uv.data.foreach_set('uv', (q * k * part['dens']).ravel())


def triangles(ob, mats):
    """塗りの道具に渡す三角形（位置・法線・UV・材質の番号）"""
    me = ob.data
    me.calc_loop_triangles()
    n = len(me.loop_triangles)
    lo = np.empty(n * 3, int)
    me.loop_triangles.foreach_get('loops', lo)
    vi = np.empty(n * 3, int)
    me.loop_triangles.foreach_get('vertices', vi)
    mi = np.empty(n, int)
    me.loop_triangles.foreach_get('material_index', mi)
    co = np.empty(len(me.vertices) * 3)
    me.vertices.foreach_get('co', co)
    no = np.empty(len(me.loops) * 3)
    me.corner_normals.foreach_get('vector', no)
    uv = np.empty(len(me.loops) * 2)
    me.uv_layers[0].data.foreach_get('uv', uv)
    game = lambda v: np.stack([v[:, 0], v[:, 2], -v[:, 1]], 1)
    slot = np.array([mats.index(m.name) for m in me.materials])
    return dict(pos=game(co.reshape(-1, 3))[vi].reshape(-1, 3, 3), nor=game(no.reshape(-1, 3))[lo].reshape(-1, 3, 3), uv=uv.reshape(-1, 2)[lo].reshape(-1, 3, 2), mat=slot[mi])


for name in names:
    began = time.time()
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    kit = Kit()
    spec = models.MODELS[name](kit) or {}
    size = spec.get('size', 1024)
    glassy = [p for p in kit.parts if p['mat'].startswith('glass')]
    solid = [p for p in kit.parts if not p['mat'].startswith('glass')]
    # 同じ材質に、描き込む部品と 1 色の部品が混ざるときは、描き込むほうにそろえる
    drawn = {p['mat'] for p in solid if p['dens'] > 0}
    for p in solid:
        if p['mat'] in drawn:
            p['dens'] = p['dens'] or 0.4
    mats = sorted({p['mat'] for p in solid})
    flat = [m for m in mats if any(p['mat'] == m and p['dens'] <= 0 for p in solid)]
    fine = min(size, 1024)  # AO はなだらかなので、塗りより粗くてよい
    img = bpy.data.images.new('ao', fine, fine, float_buffer=True)
    bake = {}
    for m in mats:
        b = bpy.data.materials.new(m)
        b.use_nodes = True
        t = b.node_tree.nodes.new('ShaderNodeTexImage')
        t.image = img
        b.node_tree.nodes.active = t
        bake[m] = b
    for p in kit.parts:
        ob = p['ob']
        ob.data.materials.clear()
        ob.data.materials.append(bake.get(p['mat']) or bpy.data.materials.get(p['mat']) or bpy.data.materials.new(p['mat']))
        ob.data.polygons.foreach_set('material_index', np.zeros(len(ob.data.polygons), int))
        select([ob])
        bpy.ops.object.shade_smooth_by_angle(angle=np.radians(p['smooth']), keep_sharp_edges=False)
        if p['smooth'] and p['mat'] not in flat:
            m = ob.modifiers.new('w', 'WEIGHTED_NORMAL')
            m.keep_sharp = True
            apply(ob)
        unwrap(p)
    # 面積に合わせて詰め、下の帯を空ける
    rich = [p['ob'] for p in solid if p['dens'] > 0]
    select(rich)
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.uv.select_all(action='SELECT')
    bpy.ops.uv.pack_islands(rotate=True, scale=True, margin=3.0 / size, margin_method='FRACTION', shape_method='CONVEX' if spec.get('pack') != 'fast' else 'AABB')
    bpy.ops.object.mode_set(mode='OBJECT')
    for o in rich:
        uv = o.data.uv_layers[0]
        q = np.empty(len(o.data.loops) * 2)
        uv.data.foreach_get('uv', q)
        q = q.reshape(-1, 2) * (1 - STRIP)
        q[:, 1] += STRIP
        q = np.round(q * 8192) / 8192  # 端数を落とすと、GLB がよく縮む
        uv.data.foreach_set('uv', q.ravel())
    for p in solid:
        if p['dens'] <= 0:
            me = p['ob'].data
            q = np.empty((len(me.loops), 2))
            q[:] = ((flat.index(p['mat']) + 0.5) * STRIP, STRIP / 2)
            me.uv_layers[0].data.foreach_set('uv', q.ravel())
    nodes = {}
    for p in solid:
        nodes.setdefault(p['node'], []).append(p['ob'])
    nodes = {k: join(v, k) for k, v in nodes.items()}
    tri = [triangles(o, mats) for o in nodes.values()]
    # AO
    scene.render.engine = 'CYCLES'
    scene.cycles.device = 'CPU'
    scene.cycles.samples = 40
    scene.world = bpy.data.worlds.new('w')
    scene.world.light_settings.distance = spec.get('ao', 1.2)
    # ガラスと、形を作る途中の下書きは、陰りに入れない
    keep = set(nodes.values())
    for o in scene.objects:
        o.hide_render = o not in keep
    select(list(nodes.values()))
    bpy.ops.object.bake(type='AO', margin=0, use_clear=True)
    ao = np.empty(fine * fine * 4, np.float32)
    img.pixels.foreach_get(ao)
    ao = ao.reshape(fine, fine, 4)[::-1, :, 0]
    np.savez_compressed(f'{out}/{name}.npz', ao=ao, mats=np.array(mats), flat=np.array(flat, dtype='U40'), strip=STRIP, **{k: np.concatenate([t[k] for t in tri]) for k in tri[0]})
    # 書き出し。塗った面は 1 つの材質、ガラスは名前ごとに分ける
    paint = bpy.data.materials.new('paint')
    for o in nodes.values():
        o.data.materials.clear()
        o.data.materials.append(paint)
        o.data.polygons.foreach_set('material_index', np.zeros(len(o.data.polygons), int))
    panes = {}
    for p in glassy:
        panes.setdefault((p['node'], p['mat']), []).append(p['ob'])
    panes = {k: join(v, k[0] + '_' + k[1]) for k, v in panes.items()}
    for k, o in list(nodes.items()) + [(k[0], o) for k, o in panes.items()]:
        if k in kit.pivots:
            x, y, z = kit.pivots[k]
            c = Vector((x, -z, y))
            o.data.transform(Matrix.Translation(-c))
            o.location = c
    count = {o.name: sum(len(p.vertices) - 2 for p in o.data.polygons) for o in list(nodes.values()) + list(panes.values())}
    select(list(nodes.values()) + list(panes.values()))
    bpy.ops.export_scene.gltf(filepath=f'{out}/{name}.raw.glb', export_format='GLB', use_selection=True, export_apply=False, export_yup=True, export_materials='EXPORT', export_animations=False, export_image_format='NONE')
    print('BUILT', name, f'{time.time() - began:.0f}s', sum(count.values()), count)
