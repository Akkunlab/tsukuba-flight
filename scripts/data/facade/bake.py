"""壁の素材を Blender（Cycles）で焼く。1 枚 = 横 4 スパン × 縦 4 階の、本物の奥行きのある壁。
色・印（塗り替える壁 / ガラス / 粗さ）・模様の印・奥行き・まわりの明るさ（AO）を EXR で書き出し、pack.py が KTX2 にまとめる。

使い方: blender -b -P scripts/data/facade/bake.py -- <出力フォルダ> [壁の名前,...]
座標: x = 右、z = 上、y = 奥（0 が建物の輪郭の面、マイナスが手前へ出っ張る側）。単位は m
"""
import math
import os
import random
import sys

import bpy

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from layers import LAYERS  # noqa: E402

OUT = sys.argv[sys.argv.index("--") + 1]
ONLY = sys.argv[sys.argv.index("--") + 2].split(",") if len(sys.argv) > sys.argv.index("--") + 2 else None
SIZE = 1024

# 名前: (色（線形の反射率）, 建物ごとの色で塗り替えるか, ガラスか, 粗さ, 模様 0=なし 1=タイル 2=コンクリート 3=サイディング)
MATS = {
    "wall": ((0.80, 0.80, 0.80), 1, 0, 0.85, 0),
    "tile": ((0.80, 0.80, 0.80), 1, 0, 0.55, 1),
    "siding": ((0.80, 0.80, 0.80), 1, 0, 0.7, 3),
    "paintconc": ((0.78, 0.78, 0.78), 1, 0, 0.8, 2),
    "conc": ((0.40, 0.385, 0.36), 0, 0, 0.85, 2),
    "concdark": ((0.24, 0.23, 0.215), 0, 0, 0.9, 2),
    "white": ((0.68, 0.67, 0.65), 0, 0, 0.7, 0),
    "alu": ((0.48, 0.48, 0.48), 0, 0, 0.38, 0),
    "bronze": ((0.075, 0.065, 0.055), 0, 0, 0.42, 0),
    "steel": ((0.30, 0.31, 0.32), 0, 0, 0.45, 0),
    "dark": ((0.022, 0.022, 0.024), 0, 0, 0.8, 0),
    "floor": ((0.20, 0.20, 0.19), 0, 0, 0.85, 0),
    "ac": ((0.60, 0.59, 0.56), 0, 0, 0.55, 0),
    "door": ((0.13, 0.085, 0.055), 0, 0, 0.5, 0),
    "doorgray": ((0.30, 0.31, 0.32), 0, 0, 0.5, 0),
    "frost": ((0.42, 0.45, 0.46), 0, 0, 0.35, 0),
    "glass": ((0.045, 0.052, 0.055), 0, 1, 0.06, 0),
    "spandrel": ((0.07, 0.10, 0.11), 0, 0, 0.12, 0),
    "shutter": ((0.42, 0.42, 0.41), 0, 0, 0.5, 0),
    "sign": ((0.62, 0.61, 0.58), 0, 0, 0.45, 0),
    "red": ((0.36, 0.05, 0.035), 0, 0, 0.5, 0),
    "metalwall": ((0.78, 0.78, 0.78), 1, 0, 0.5, 0),
}


class Wall:
    """材質ごとに箱と筒を集めて、最後にまとめてメッシュにする"""

    def __init__(self, r):
        self.v = {}
        self.f = {}
        self.ox = self.oz = 0.0
        self.r = r

    def box(self, m, x0, x1, y0, y1, z0, z1):
        v, f = self.v.setdefault(m, []), self.f.setdefault(m, [])
        n = len(v)
        for x, y, z in ((x0, y0, z0), (x1, y0, z0), (x1, y1, z0), (x0, y1, z0), (x0, y0, z1), (x1, y0, z1), (x1, y1, z1), (x0, y1, z1)):
            v.append((x + self.ox, y, z + self.oz))
        for q in ((0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7), (4, 5, 6, 7), (3, 2, 1, 0)):
            f.append(tuple(n + i for i in q))

    def tube(self, m, x, y, r, a, b, axis="z", seg=12):
        """z 方向の縦樋・手すり、x 方向の横棒、y 方向の円板（室外機のファン）"""
        v, f = self.v.setdefault(m, []), self.f.setdefault(m, [])
        n = len(v)
        for k in (a, b):
            for i in range(seg):
                c, s = math.cos(2 * math.pi * i / seg) * r, math.sin(2 * math.pi * i / seg) * r
                p = (x + c, y + s, k) if axis == "z" else (k, y + c, x + s) if axis == "x" else (x + c, k, y + s)
                v.append((p[0] + self.ox, p[1], p[2] + self.oz))
        for i in range(seg):
            j = (i + 1) % seg
            f.append((n + i, n + j, n + seg + j, n + seg + i))
        f.append(tuple(n + i for i in range(seg)))

    def fill(self, m, x0, x1, z0, z1, holes=(), y=0.0, t=0.3):
        """長方形の壁から、窓などの穴 (x0, x1, z0, z1) を抜く"""
        xs = sorted({x0, x1, *[min(max(h[i], x0), x1) for h in holes for i in (0, 1)]})
        zs = sorted({z0, z1, *[min(max(h[i], z0), z1) for h in holes for i in (2, 3)]})
        for a, b in zip(zs, zs[1:]):
            run = None
            for c, d in zip(xs, xs[1:]):
                cx, cz = (c + d) / 2, (a + b) / 2
                solid = not any(h[0] < cx < h[1] and h[2] < cz < h[3] for h in holes)
                if solid and run is None:
                    run = c
                if run is not None and (not solid or d == xs[-1]):
                    self.box(m, run, d if solid else c, y, y + t, a, b)
                    run = None

    def window(self, x0, x1, z0, z1, y=0.0, panes=2, frame="alu", deep=0.10, transom=0.0, sill=True, slide=True, fw=0.045, glass="glass"):
        """サッシとガラス。y は壁の面、deep はそこからガラスまでの引っ込み"""
        g = y + deep
        self.box("dark", x0 - 0.02, x1 + 0.02, g + 0.09, g + 0.12, z0 - 0.02, z1 + 0.02)
        for a, b, c, d in ((x0, x1, z0, z0 + fw), (x0, x1, z1 - fw, z1), (x0, x0 + fw, z0, z1), (x1 - fw, x1, z0, z1)):
            self.box(frame, a, b, g - 0.05, g + 0.08, c, d)
        zt = z1 - transom if transom else z1
        if transom:
            self.box(frame, x0, x1, g - 0.04, g + 0.08, zt - fw / 2, zt + fw / 2)
            self.box(glass, x0, x1, g + 0.02, g + 0.03, zt, z1)
        w = (x1 - x0) / panes
        for i in range(panes):
            yy = g + (0.035 if slide and i % 2 else 0.0)
            a, b = x0 + i * w, x0 + (i + 1) * w
            self.box(glass, a, b, yy + 0.012, yy + 0.02, z0, zt)
            if i:
                self.box(frame, a - fw * 0.6, a + fw * 0.6, g - 0.025, yy + 0.03, z0, zt)
        if sill:
            self.box(frame, x0 - 0.04, x1 + 0.04, y - 0.045, g, z0 - 0.035, z0)

    def ac(self, x, y, z):
        """エアコンの室外機"""
        self.box("ac", x, x + 0.80, y, y + 0.30, z + 0.06, z + 0.62)
        self.tube("steel", x + 0.31, z + 0.34, 0.235, y - 0.012, y + 0.01, "y", 20)
        self.tube("dark", x + 0.31, z + 0.34, 0.20, y - 0.014, y + 0.01, "y", 20)
        for k in range(3):
            self.box("ac", x + 0.10, x + 0.52, y - 0.02, y - 0.012, z + 0.22 + k * 0.12, z + 0.232 + k * 0.12)


def make_materials():
    out = {}
    for name, (col, tint, glass, rough, pat) in MATS.items():
        m = bpy.data.materials.new(name)
        m.use_nodes = True
        t = m.node_tree
        t.nodes.clear()
        bsdf = t.nodes.new("ShaderNodeBsdfDiffuse")
        bsdf.inputs["Color"].default_value = (*col, 1)
        o = t.nodes.new("ShaderNodeOutputMaterial")
        t.links.new(bsdf.outputs[0], o.inputs["Surface"])
        for aov, val in (("alb", col), ("msk", (tint, glass, rough)), ("pat", (pat == 1, pat == 2, pat == 3))):
            a = t.nodes.new("ShaderNodeOutputAOV")
            a.aov_name = aov
            a.inputs["Color"].default_value = (*[float(c) for c in val], 1)
        out[name] = m
    return out


def setup():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    s = bpy.context.scene
    s.render.engine = "CYCLES"
    p = bpy.context.preferences.addons["cycles"].preferences
    p.compute_device_type = "OPTIX"
    p.get_devices()
    for d in p.devices:
        d.use = d.type == "OPTIX"
    s.cycles.device = "GPU"
    s.cycles.max_bounces = 3
    s.cycles.diffuse_bounces = 3
    s.cycles.use_adaptive_sampling = False
    s.cycles.filter_width = 1.2
    s.render.resolution_x = s.render.resolution_y = SIZE
    s.render.use_persistent_data = False
    s.view_settings.view_transform = "Raw"
    w = bpy.data.worlds.new("w")
    w.use_nodes = True
    w.node_tree.nodes["Background"].inputs[0].default_value = (1, 1, 1, 1)
    s.world = w
    main = s.view_layers[0]
    main.name = "main"
    main.samples = 24
    main.use_pass_z = True
    main.cycles.use_denoising = False
    for n in ("alb", "msk", "pat"):
        a = main.aovs.add()
        a.name = n
        a.type = "COLOR"
    ao = s.view_layers.new("ao")
    ao.samples = 96
    ao.cycles.use_denoising = True
    white = bpy.data.materials.new("override")
    white.use_nodes = True
    white.node_tree.nodes.clear()
    d = white.node_tree.nodes.new("ShaderNodeBsdfDiffuse")
    d.inputs["Color"].default_value = (0.5, 0.5, 0.5, 1)
    o = white.node_tree.nodes.new("ShaderNodeOutputMaterial")
    white.node_tree.links.new(d.outputs[0], o.inputs["Surface"])
    ao.material_override = white
    s.cycles.use_denoising = True
    s.cycles.denoiser = "OPENIMAGEDENOISE"
    s.cycles.denoising_use_gpu = True
    # 出力
    s.use_nodes = True
    t = s.node_tree
    t.nodes.clear()
    rl = t.nodes.new("CompositorNodeRLayers")
    rl.layer = "main"
    ra = t.nodes.new("CompositorNodeRLayers")
    ra.layer = "ao"
    f = t.nodes.new("CompositorNodeOutputFile")
    f.format.file_format = "OPEN_EXR"
    f.format.color_depth = "32"
    f.format.color_mode = "RGB"
    f.file_slots.clear()
    for n, sock in (("alb", rl.outputs["alb"]), ("msk", rl.outputs["msk"]), ("pat", rl.outputs["pat"]), ("z", rl.outputs["Depth"]), ("ao", ra.outputs["Image"])):
        f.file_slots.new(n)
        t.links.new(sock, f.inputs[n])
    cam = bpy.data.objects.new("cam", bpy.data.cameras.new("cam"))
    cam.data.type = "ORTHO"
    cam.data.sensor_fit = "HORIZONTAL"
    cam.rotation_euler = (math.pi / 2, 0, 0)
    s.collection.objects.link(cam)
    s.camera = cam
    return s, f, cam


def main():
    os.makedirs(OUT, exist_ok=True)
    s, f, cam = setup()
    mats = make_materials()
    for spec in LAYERS:
        name = spec["name"]
        if ONLY and name not in ONLY:
            continue
        sw, fh = spec["span"], spec["floor"]
        for o in [o for o in s.collection.objects if o.type == "MESH"]:
            bpy.data.meshes.remove(o.data)
        w = Wall(random.Random(name))
        for j in range(-1, 5):
            for i in range(-1, 5):
                # 端で柄がつながるよう、4 つごとに同じ乱数にする
                w.r = random.Random(f"{name}/{i % 4}/{j % 4}")
                w.ox, w.oz = i * sw, j * fh
                spec["cell"](w, i % 4, j % 4, sw, fh)
        for m, v in w.v.items():
            me = bpy.data.meshes.new(m)
            me.from_pydata(v, [], w.f[m])
            me.materials.append(mats[m])
            s.collection.objects.link(bpy.data.objects.new(m, me))
        W, H = sw * 4, fh * 4
        cam.location = (W / 2, -20, H / 2)
        cam.data.ortho_scale = W
        s.render.pixel_aspect_x = max(1.0, W / H)
        s.render.pixel_aspect_y = max(1.0, H / W)
        f.base_path = os.path.join(OUT, name)
        bpy.ops.render.render()
        print("baked", name, sum(len(v) for v in w.v.values()), flush=True)


main()
