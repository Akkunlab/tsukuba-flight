#!/usr/bin/env python3
"""3D都市モデル（Project PLATEAU、つくば市 2023 年度）の建物に OpenStreetMap の名前・種類・色を重ね、
public/data/world.json の buildings を作り直す。

  - 形と高さ: PLATEAU。屋根の形まである建物（LOD2）は高さの違う部分ごとに分け、当たり判定が実物の段差に合うようにする
  - 名前・種類・色: OpenStreetMap。PLATEAU に無い建物（2023 年より後のものなど）も OpenStreetMap から足す

使い方:
  python3 scripts/fetch-data.py           # world.json と OpenStreetMap のキャッシュ
  (cd scripts/data && npm i && node plateau.mjs)
  python3 scripts/data/build-buildings.py # numpy と shapely が要る
"""
import importlib.util
import json
import os

import numpy as np
import shapely
from shapely.geometry import MultiPolygon, Polygon

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
CACHE = os.path.join(ROOT, ".cache", "plateau")
WORLD = os.path.join(ROOT, "public", "data", "world.json")

spec = importlib.util.spec_from_file_location("fetch_data", os.path.join(ROOT, "scripts", "fetch-data.py"))
fetch_data = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fetch_data)

# PLATEAU の用途 → ゲームの種類（OpenStreetMap の building タグにそろえる）
USE = {
    "住宅": "house", "共同住宅": "apartments", "店舗等併用住宅": "house", "店舗等併用共同住宅": "apartments",
    "作業所併用住宅": "house", "業務施設": "office", "商業施設": "commercial", "商業系複合施設": "commercial",
    "文教厚生施設": "university", "官公庁施設": "public", "宿泊施設": "hotel", "工場": "industrial",
    "運輸倉庫施設": "warehouse", "供給処理施設": "service", "農林漁業用施設": "shed",
}


def rings(geom, min_area=5.0):
    """多角形を [(外側の輪, 穴の一覧)] にする。小さすぎるものは捨てる"""
    geom = shapely.make_valid(geom).buffer(0.05, join_style="mitre").buffer(-0.05, join_style="mitre").simplify(0.2)
    parts = geom.geoms if isinstance(geom, MultiPolygon) else [geom]
    ring = lambda r: [[round(float(x), 1), round(float(z), 1)] for x, z in list(r.coords)[:-1]]
    return [(ring(p.exterior), [ring(h) for h in p.interiors if Polygon(h).area > 4]) for p in parts if isinstance(p, Polygon) and p.area >= min_area]


def footprint(tri):
    """三角形の集まり (n, 3, 3) を真上から見た輪郭"""
    flat = shapely.polygons(tri[:, :, [0, 2]])
    return shapely.union_all(flat[shapely.area(flat) > 1e-4])


def roof_levels(tri, up, base):
    """上を向いた面を高さの段ごとにまとめ、[(輪郭, 高さ)] を低い順に返す"""
    y = tri[up][:, :, 1]
    mean = y.mean(1)
    order = np.argsort(mean)
    groups, cur = [], [order[0]]
    for i in order[1:]:
        if mean[i] - mean[cur[-1]] > 1.2 or mean[i] - mean[cur[0]] > 3.5:
            groups.append(cur)
            cur = []
        cur.append(i)
    groups.append(cur)
    return [(footprint(tri[up][g]), float(y[g].max()) - base) for g in groups]


def main():
    with open(os.path.join(CACHE, "bldg.json")) as f:
        meta = json.load(f)["buildings"]
    tris = np.fromfile(os.path.join(CACHE, "bldg.bin"), np.float32).reshape(-1, 3, 5)
    near = fetch_data.bbox_meters(fetch_data.NEAR)
    osm = fetch_data.build_osm()
    osm_geom = [shapely.make_valid(Polygon(b["p"])) for b in osm["buildings"]]
    tree = shapely.STRtree(osm_geom)

    out, shapes, lod2 = [], [], 0
    used = set()
    for b in meta:
        t = tris[b["tri"]:b["tri"] + b["n"], :, :3].astype(np.float64)
        lo, hi = t.reshape(-1, 3).min(0), t.reshape(-1, 3).max(0)
        cx, cz = (lo[0] + hi[0]) / 2, (lo[2] + hi[2]) / 2
        if not (near["minX"] < cx < near["maxX"] and near["minZ"] < cz < near["maxZ"]):
            continue
        n = np.cross(t[:, 1] - t[:, 0], t[:, 2] - t[:, 0])
        n /= np.linalg.norm(n, axis=1, keepdims=True) + 1e-12
        whole = footprint(t[np.abs(n[:, 1]) > 0.05])
        if whole.area < 5:
            continue
        shapes.append(whole)
        item = {"h": round(max(2.4, float(hi[1] - lo[1])), 1)}
        kind = USE.get(b.get("use"))
        if "無壁舎" in (b.get("cls") or ""):
            kind = "roof"
        if kind:
            item["t"] = kind
        if "堅ろう" in (b.get("cls") or ""):
            item["s"] = 1
        if b.get("storeys") and int(b["storeys"]) > 0:
            item["lv"] = int(b["storeys"])
        # 一番大きく重なる OpenStreetMap の建物から、名前・種類・色をもらう
        best, area = None, 0
        for i in tree.query(whole):
            a = osm_geom[i].intersection(whole).area
            if a > 0.1 * osm_geom[i].area:
                used.add(int(i))
            if a > area:
                best, area = osm["buildings"][i], a
        if best and area > 0.4 * whole.area:
            for k in ("n", "t", "lv", "c", "rc", "rs"):
                if k in best and not (k == "lv" and "lv" in item):
                    item[k] = best[k]
        up = n[:, 1] > 0.15
        sloped = (n[:, 1] > 0.15) & (n[:, 1] < 0.97) & (np.linalg.norm(np.cross(t[:, 1] - t[:, 0], t[:, 2] - t[:, 0]), axis=1) > 1)
        if up.any() and (b["tex"] >= 0 or sloped.any()):
            # 屋根の形まである建物。m は元の三角形の先頭の番号（同じ建物の部分は同じ番号になる）
            lod2 += 1
            for geom, h in roof_levels(t, up, float(lo[1])):
                for p, hl in rings(geom, 2.0):
                    out.append({"p": p, **item, "h": round(max(2.4, h), 1), "m": b["tri"], **({"hl": hl} if hl else {})})
        else:
            for p, hl in rings(whole):
                out.append({"p": p, **item, **({"hl": hl} if hl else {})})
    plateau = shapely.STRtree(shapes)
    added = 0
    for i, b in enumerate(osm["buildings"]):
        g = osm_geom[i]
        if i in used or g.area < 30:
            continue
        if sum(shapes[j].intersection(g).area for j in plateau.query(g)) < 0.1 * g.area:
            out.append(b)
            added += 1
    with open(WORLD) as f:
        world = json.load(f)
    world["buildings"] = out
    world["attribution"] = (
        "標高: 国土地理院の標高タイル（ゲームの中でその場で読み込む） / 航空写真: 国土地理院の地理院タイルを加工して作成 / "
        "建物の形: 3D都市モデル（Project PLATEAU）つくば市（2023年度）（国土交通省）を加工して作成 / "
        "建物の名前と種類・一部の形・森・水域: © OpenStreetMap contributors (ODbL 1.0)"
    )
    with open(WORLD, "w") as f:
        json.dump(world, f, ensure_ascii=False, separators=(",", ":"))
    print(f"建物 {len(shapes)} 棟（うち屋根の形あり {lod2}）、OpenStreetMap から {added} 棟、当たり判定 {len(out)} 個、{os.path.getsize(WORLD) / 1e6:.1f} MB")


if __name__ == "__main__":
    main()
