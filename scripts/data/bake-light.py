#!/usr/bin/env python3
"""近景の地面に落ちる影と、空の見え具合（AO）を焼き込む。

太陽は固定（2026-09-23 14:45、src/main.ts と同じ）。建物は public/data/world.json、木は public/data/trees.bin
（無ければ建物だけ）から読む。標高は使わず、平らな地面として計算する。建物か木を作り直したら、これも焼き直す。

出力（public/data/ground）:
  light.ktx2      約 1 m/画素。RGB = 日なた（0 = 影、1 = 日なた）、A = 空の見え具合
  light-low.jpg   約 3 m/画素（low 用）。白黒 1 枚の上半分が日なた、下半分が空の見え具合

使い方: python3 scripts/data/bake-light.py [--ktx ktx コマンドの場所] [--trees 木のファイル]   numpy・numba・opencv・pillow が要る
"""
import argparse
import json
import math
import os
import subprocess
import tempfile

import cv2
import numba as nb
import numpy as np
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
DATA = os.path.join(ROOT, "public", "data")

# 地面から太陽へ向かう向き（x = 東、y = 上、z = 南）。高さ 32.5 度・方位 242.2 度
SUN = (-0.74597, 0.53716, 0.39369)
SUN_RADIUS = math.radians(0.2665)
W, H = 4096, 5120
SS = 2  # 影を計算する細かさ（書き出しの何倍か）


def rasterize(world, w, h):
    """建物の高さ [m] を真上から見た画像にする"""
    n = world["near"]
    sx, sz = w / (n["maxX"] - n["minX"]), h / (n["maxZ"] - n["minZ"])
    out = np.zeros((h, w), np.float32)
    px = lambda p: np.round(np.stack([(np.array(p)[:, 0] - n["minX"]) * sx - 0.5, (np.array(p)[:, 1] - n["minZ"]) * sz - 0.5], -1) * 16).astype(np.int32)
    # 低い順に塗り、高い部分を上に残す
    for b in sorted(world["buildings"], key=lambda b: b["h"]):
        rings = [px(b["p"])] + [px(q) for q in b.get("hl", [])]
        cv2.fillPoly(out, rings, float(b["h"]), shift=4)
    return out


def load_trees(path, near):
    """木の位置と大きさ。並びは scripts/data/build-trees.py が書いたもの"""
    if not os.path.exists(path):
        return np.zeros((0, 4), np.float32)
    with open(path, "rb") as f:
        raw = f.read()
    n = int(np.frombuffer(raw, "<u4", 1)[0])
    x = np.frombuffer(raw, "<u2", n, 4) / 65535 * (near["maxX"] - near["minX"]) + near["minX"]
    z = np.frombuffer(raw, "<u2", n, 4 + 2 * n) / 65535 * (near["maxZ"] - near["minZ"]) + near["minZ"]
    height = np.frombuffer(raw, "u1", n, 4 + 4 * n) * 0.1
    radius = np.frombuffer(raw, "u1", n, 4 + 5 * n) * 0.05
    return np.stack([x, z, height, radius], -1).astype(np.float32)


@nb.njit(parallel=True, fastmath=True, cache=True)
def sun_pass(hgt, mx, mz, sun, spread, top):
    """建物の影。太陽へ向かって進み、光の筋が建物の上をどれだけ離れて通るかで、縁のやわらかさも出す"""
    h, w = hgt.shape
    out = np.ones((h, w), np.float32)
    flat = math.hypot(sun[0], sun[2])
    ux, uz, rise = sun[0] / flat, sun[2] / flat, sun[1] / flat
    step = min(mx, mz)
    for j in nb.prange(h):
        for i in range(w):
            vis = 1.0
            t = step * 0.75
            while True:
                y = t * rise
                if y > top:
                    break
                a, b = i + ux * t / mx, j + uz * t / mz
                ia, ib = int(math.floor(a + 0.5)), int(math.floor(b + 0.5))
                if ia < 0 or ib < 0 or ia >= w or ib >= h:
                    break
                q = hgt[ib, ia]
                if q > 0:
                    v = 0.5 + (y - q) / (2 * spread * t / sun[1] + 0.15)
                    if v < vis:
                        vis = v
                        if vis <= 0:
                            vis = 0.0
                            break
                t += step
            out[j, i] = vis
    return out


@nb.njit(parallel=True, fastmath=True, cache=True)
def tree_pass(sun_map, trees, minx, minz, mx, mz, sun, order, start):
    """木の影。樹冠を楕円体とみなし、地面に落ちる楕円を葉のすき間のむらつきで塗る。帯ごとに分けて並列にする"""
    h, w = sun_map.shape
    flat = math.hypot(sun[0], sun[2])
    ux, uz, slope = -sun[0] / flat, -sun[2] / flat, flat / sun[1]
    bands = len(start) - 1
    for parity in range(2):
        for k in nb.prange((bands + 1) // 2):
            band = 2 * k + parity
            if band >= bands:
                continue
            for n in range(start[band], start[band + 1]):
                x, z, height, radius = trees[order[n]]
                ry = height * 0.36
                cy = height - ry
                cx, cz = x + ux * cy * slope, z + uz * cy * slope
                long = math.sqrt(radius * radius + (ry * slope) ** 2)
                reach = long + 1.5
                i0, i1 = max(0, int((cx - reach - minx) / mx)), min(w - 1, int((cx + reach - minx) / mx))
                j0, j1 = max(0, int((cz - reach - minz) / mz)), min(h - 1, int((cz + reach - minz) / mz))
                for j in range(j0, j1 + 1):
                    for i in range(i0, i1 + 1):
                        dx, dz = minx + (i + 0.5) * mx - cx, minz + (j + 0.5) * mz - cz
                        a, b = dx * ux + dz * uz, -dx * uz + dz * ux
                        r = math.sqrt((a / long) ** 2 + (b / radius) ** 2)
                        # 葉のかたまりで縁をゆがませる
                        seed = (i * 73856093) ^ (j * 19349663)
                        r += 0.07 * math.sin(a * 2.1 + x) + 0.07 * math.sin(b * 2.7 + z) + 0.05 * (((seed * 1103515245 + 12345) & 0xFFFF) / 65535 - 0.5)
                        v = (r - 0.86) / 0.28
                        if v < 1:
                            shade = 0.10 if v < 0 else 0.10 + 0.90 * v * v * (3 - 2 * v)
                            if shade < sun_map[j, i]:
                                sun_map[j, i] = shade


@nb.njit(parallel=True, fastmath=True, cache=True)
def sky_pass(hgt, leaf, mx, mz, dirs, reach):
    """空の見え具合。16 方向に、まわりの物がどこまで空を隠すかを調べる。葉は光を少し通す"""
    h, w = hgt.shape
    out = np.empty((h, w), np.float32)
    for j in nb.prange(h):
        for i in range(w):
            total = 0.0
            for k in range(dirs):
                ang = (k + 0.5) / dirs * 2 * math.pi
                ux, uz = math.cos(ang), math.sin(ang)
                hard, soft = 0.0, 0.0
                t = 1.2 * mx
                while t < reach:
                    a, b = int(i + ux * t / mx + 0.5), int(j + uz * t / mz + 0.5)
                    if a < 0 or b < 0 or a >= w or b >= h:
                        break
                    hard = max(hard, hgt[b, a] / t)
                    soft = max(soft, leaf[b, a] / t)
                    t = t * 1.22 + 0.4 * mx
                c = 1 / (1 + hard * hard)
                total += min(c, 0.35 * c + 0.65 / (1 + soft * soft))
            out[j, i] = total / dirs
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--ktx", default="ktx")
    ap.add_argument("--trees", default=os.path.join(DATA, "trees.bin"))
    args = ap.parse_args()
    nb.set_num_threads(min(4, nb.config.NUMBA_NUM_THREADS))
    with open(os.path.join(DATA, "world.json")) as f:
        world = json.load(f)
    n = world["near"]
    dx, dz = n["maxX"] - n["minX"], n["maxZ"] - n["minZ"]
    trees = load_trees(args.trees, n)

    # 影は細かく計算してから縮め、縁のぎざぎざを消す
    w, h = W * SS, H * SS
    fine = rasterize(world, w, h)
    sun = sun_pass(fine, dx / w, dz / h, SUN, math.tan(SUN_RADIUS), float(fine.max()))
    # 樹冠の内側に写っているのは日の当たった葉なので、木の影は樹冠の外の地面だけに落とす
    # （木を描いた所の足元は、ゲーム側の影の地図が暗くする）
    crown = np.zeros((h, w), np.float32)
    leaf = np.zeros((H // 2, W // 2), np.float32)
    for x, z, height, radius in trees:
        u, v = (x - n["minX"]) / dx, (z - n["minZ"]) / dz
        cv2.circle(crown, (int(u * w * 16), int(v * h * 16)), max(16, int(radius * 0.92 / dx * w * 16)), 1.0, -1, shift=4)
        cv2.circle(leaf, (int(u * W * 8), int(v * H * 8)), max(8, int(radius * 0.85 / dx * W * 8)), float(height) * 0.8, -1, shift=4)
    if len(trees):
        lit = sun.copy()
        band = np.clip((trees[:, 1] - n["minZ"]) / 80, 0, None).astype(np.int64)
        order = np.argsort(band, kind="stable")
        start = np.searchsorted(band[order], np.arange(band.max() + 2))
        tree_pass(sun, trees, n["minX"], n["minZ"], dx / w, dz / h, SUN, order, start)
        crown = cv2.GaussianBlur(crown, (0, 0), 1.0)
        sun = sun * (1 - crown) + np.maximum(lit, 0.25) * crown
    # 屋根の下は見えない。暗いまま縮めると壁ぎわに黒い線が出るので、建物の中はまわりの値で埋める
    inside = (fine > 0).astype(np.float32)
    sun = cv2.resize(sun, (W, H), interpolation=cv2.INTER_AREA)

    qw, qh = W // 2, H // 2
    hgt = cv2.resize(fine, (qw, qh), interpolation=cv2.INTER_AREA)
    sky = sky_pass(hgt, leaf, dx / qw, dz / qh, 16, 70.0)
    under = cv2.resize(crown, (qw, qh), interpolation=cv2.INTER_AREA)
    sky = sky * (1 - under) + np.maximum(sky, 0.82) * under
    sky = cv2.resize(cv2.GaussianBlur(sky, (0, 0), 0.7), (W, H), interpolation=cv2.INTER_LINEAR)
    cover = cv2.resize(inside, (W, H), interpolation=cv2.INTER_AREA)
    out_w = np.clip(1 - cover, 0, 1) + 1e-3
    fill = lambda a, s: cv2.GaussianBlur(a * out_w, (0, 0), s) / cv2.GaussianBlur(out_w, (0, 0), s)
    k = np.clip(cover * 1.5, 0, 1)
    sun = sun * (1 - k) + fill(sun, 1.6) * k
    sky = sky * (1 - k) + fill(sky, 1.6) * k

    pack = lambda a: (np.clip(a, 0, 1) * 255 + 0.5).astype(np.uint8)
    os.makedirs(os.path.join(DATA, "ground"), exist_ok=True)
    out = os.path.join(DATA, "ground", "light.ktx2")
    with tempfile.TemporaryDirectory() as d:
        png = os.path.join(d, "a.png")
        s, g = pack(sun), pack(sky)
        Image.fromarray(np.dstack([s, s, s, g]), "RGBA").save(png, compress_level=1)
        subprocess.run([args.ktx, "create", "--format", "R8G8B8A8_UNORM", "--assign-tf", "linear", "--encode", "basis-lz", "--clevel", "2", "--qlevel", "140", "--threads", "4", "--generate-mipmap", png, out], check=True)
    low = (1312, 1640)
    s, g = (pack(cv2.resize(a, low, interpolation=cv2.INTER_AREA)) for a in (sun, sky))
    small = os.path.join(DATA, "ground", "light-low.jpg")
    Image.fromarray(np.vstack([s, g])).save(small, quality=60, optimize=True, progressive=True)
    print(f"建物 {len(world['buildings'])}、木 {len(trees)} 本。light.ktx2 {os.path.getsize(out) / 1e6:.1f} MB、light-low.jpg {os.path.getsize(small) / 1e6:.2f} MB")


if __name__ == "__main__":
    main()
