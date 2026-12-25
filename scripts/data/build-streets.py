#!/usr/bin/env python3
"""OpenStreetMap の道と送電線から、走る車・街灯・電柱・鉄塔を置くための public/data/streets.json を作る。
続けて build-roads.py を呼び、道の舗装と白線・駐車場の public/data/roads.json も作る（信号の停止位置を白線に合わせるため）。

  python3 scripts/data/build-streets.py      # shapely と numpy が要る

同じ道が細かく分かれているので、まっすぐ続く所をつないで長い道にする（車が途中で消えないように）。
架空の飛行場のまわりは道を切り、離陸の先を横切る送電線は置かない。
出典: © OpenStreetMap contributors (ODbL 1.0)
"""
import collections
import importlib.util
import json
import math
import os
import random
import sys
import time
import urllib.parse
import urllib.request

from shapely.geometry import LineString, Point, Polygon
from shapely.strtree import STRtree

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
CACHE = os.path.join(ROOT, ".cache", "osm-streets.json")
OUT = os.path.join(ROOT, "public", "data", "streets.json")
WORLD = json.load(open(os.path.join(ROOT, "public", "data", "world.json")))
NEAR, ORIGIN = WORLD["near"], WORLD["origin"]
# 道の種類（車の速さと多さは src/world/streets.ts が番号ごとに決める）
CLASSES = {"motorway": 0, "trunk": 0, "primary": 1, "secondary": 2, "tertiary": 3, "unclassified": 4, "residential": 5, "living_street": 5}
# 架空の飛行場（src/sim/world.ts の RUNWAY）のまわり。ここに道・電柱・街灯は置かない
AIRFIELD = (-100, -1960, 200, -640)
# 離陸して最初に通る空。送電線は置かない
TAKEOFF = (-260, -2420, 330, -1800)
# 道の種類ごとの、1 車線の幅と、外側の車線から舗装の端まで [m]（src/world/traffic.ts と同じ値）
LANE = [3.5, 3.4, 3.25, 3.2, 2.8, 2.6]
SHOULDER = [1.1, 1.0, 1.0, 1.0, 0.45, 0.4]
KX = (NEAR["maxX"] - NEAR["minX"]) / (NEAR["east"] - NEAR["west"])
KZ = (NEAR["maxZ"] - NEAR["minZ"]) / (NEAR["north"] - NEAR["south"])


QUERY = """way["highway"~"^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street|service|motorway_link|trunk_link|primary_link|secondary_link|tertiary_link)$"]
node["highway"~"^(street_lamp|traffic_signals)$"]
node["power"~"^(pole|tower)$"]
way["power"~"^(line|minor_line)$"]"""


def fetch(cache=CACHE, query=QUERY):
    """近景の範囲で、query の各行に当てはまる物を取り寄せる。1 度取ったら cache を使う"""
    if os.path.exists(cache):
        return json.load(open(cache))
    b = f"({NEAR['south']},{NEAR['west']},{NEAR['north']},{NEAR['east']})"
    lines = "\n".join(f"  {line}{b};" for line in query.split("\n"))
    q = f"[out:json][timeout:90];\n(\n{lines}\n);\nout geom;"
    body = urllib.parse.urlencode({"data": q}).encode()
    for url in ("https://overpass-api.de/api/interpreter", "https://overpass.private.coffee/api/interpreter", "https://maps.mail.ru/osm/tools/overpass/api/interpreter"):
        try:
            req = urllib.request.Request(url, data=body, headers={"User-Agent": "tile-fetch/1.0"})
            with urllib.request.urlopen(req, timeout=100) as r:
                data = json.load(r)
            json.dump(data, open(cache, "w"))
            return data
        except Exception as e:
            print(f"取り直す（{url}）: {e}", file=sys.stderr)
            time.sleep(3)
    raise SystemExit("道を取得できなかった")


def xz(g):
    return ((g["lon"] - ORIGIN["lon"]) * KX, (ORIGIN["lat"] - g["lat"]) * KZ)


def inside(p, box):
    return box[0] < p[0] < box[2] and box[1] < p[1] < box[3]


def heading(a, b):
    return math.atan2(b[1] - a[1], b[0] - a[0])


def turn(a, b):
    return abs((a - b + math.pi) % (2 * math.pi) - math.pi)


def usual(lanes):
    """長さで重みを付けた、車線の数のまん中の値（交差点の手前だけ増える車線に引っぱられないように）"""
    lanes = sorted(lanes)
    left = sum(m for _, m in lanes) / 2
    for n, m in lanes:
        left -= m
        if left <= 0:
            return n
    return lanes[-1][0]


def half_width(cls, oneway, lanes):
    """道の中心から舗装の端まで [m]"""
    return LANE[cls] * (lanes / 2 if oneway else lanes) + SHOULDER[cls]


def rounded(pts):
    """曲がり道の折れ線を、元の点を残したままなめらかにする（急な角と、長い直線の端はそのまま）"""
    if len(pts) < 3:
        return pts
    out = [pts[0]]
    for i in range(len(pts) - 1):
        a, b = pts[i], pts[i + 1]
        d = math.dist(a, b)
        bends = [turn(heading(pts[k - 1], pts[k]), heading(pts[k], pts[k + 1])) if 0 < k < len(pts) - 1 else 0 for k in (i, i + 1)]
        if 6 < d < 90 and max(bends) > 0.03 and max(bends) < 0.7:
            p, q = pts[i - 1] if i and bends[0] else a, pts[i + 2] if i + 2 < len(pts) and bends[1] else b
            tan = lambda u, v, w: [(w[k] - u[k]) / max(1e-6, math.dist(u, v) + math.dist(v, w)) * d for k in (0, 1)]
            ta, tb = tan(p, a, b), tan(a, b, q)
            n = min(6, math.ceil(d / 6))
            for j in range(1, n):
                t = j / n
                h = (2 * t**3 - 3 * t**2 + 1, t**3 - 2 * t**2 + t, -2 * t**3 + 3 * t**2, t**3 - t**2)
                out.append(tuple(h[0] * a[k] + h[1] * ta[k] + h[2] * b[k] + h[3] * tb[k] for k in (0, 1)))
        out.append(b)
    return out


def chains(ways):
    """端どうしがまっすぐ続く道をつなぐ。ways: [cls, oneway, lanes, [ノード番号], [座標], {ノード番号: 信号の向き}]"""
    ends = collections.defaultdict(list)
    for i, w in enumerate(ways):
        ends[w[3][0]].append((i, 0))
        ends[w[3][-1]].append((i, 1))
    out_dir = lambda i, e: heading(*(ways[i][4][:2] if e == 0 else ways[i][4][:-3:-1]))  # 端から道の中へ向かう向き
    link = {}
    for node, es in ends.items():
        pairs = []
        for a in range(len(es)):
            for b in range(a + 1, len(es)):
                (i, ei), (j, ej) = es[a], es[b]
                if i == j or ways[i][0] != ways[j][0] or ways[i][1] != ways[j][1] or (ways[i][1] and ei == ej):
                    continue
                bend = turn(out_dir(i, ei), out_dir(j, ej) + math.pi)
                if bend < 0.6:
                    pairs.append((bend, es[a], es[b]))
        for _, a, b in sorted(pairs):
            if a not in link and b not in link:
                link[a], link[b] = b, a
    seen, out = set(), []
    for i in range(len(ways)):
        if i in seen:
            continue
        # つながりの端までさかのぼる
        cur, e, guard = i, 0, 0
        while (cur, e) in link and guard < 500:
            cur, e = link[(cur, e)][0], 1 - link[(cur, e)][1]
            guard += 1
            if cur == i:
                break
        ids, pts, sig, lanes = [], [], {}, []
        while cur not in seen:
            seen.add(cur)
            w = ways[cur]
            fwd = e == 0
            wi, wp = (w[3], w[4]) if fwd else (w[3][::-1], w[4][::-1])
            sig.update({k: (v if fwd else -v) for k, v in w[5].items()})
            ids += wi[1:] if ids else wi
            pts += wp[1:] if pts else wp
            lanes.append((w[2], sum(math.dist(a, b) for a, b in zip(wp, wp[1:]))))
            nxt = link.get((cur, 1 if fwd else 0))
            if not nxt:
                break
            cur, e = nxt
        if ids:
            w = ways[i]
            out.append([w[0], w[1], usual(lanes), ids, pts, sig])
    return out


def main():
    random.seed(7)
    data = fetch()["elements"]
    signal_dir = {}
    for e in data:
        t = e.get("tags", {})
        if e["type"] == "node" and t.get("highway") == "traffic_signals":
            signal_dir[e["id"]] = {"forward": 1, "backward": -1}.get(t.get("traffic_signals:direction"), 0)
    ways = []
    for e in data:
        t = e.get("tags", {})
        k = t.get("highway", "").replace("_link", "")
        if e["type"] != "way" or k not in CLASSES:
            continue
        ids, pts = list(e["nodes"]), [xz(g) for g in e["geometry"]]
        oneway = t.get("oneway") in ("yes", "-1", "1")
        if t.get("oneway") == "-1":
            ids.reverse()
            pts.reverse()
        n = int(t["lanes"]) if t.get("lanes", "").isdigit() else (1 if CLASSES[k] > 3 or oneway else 2)
        per = max(1, n if oneway else n // 2)
        ways.append([CLASSES[k], int(oneway), min(3, per), ids, pts, {i: signal_dir[i] for i in ids if i in signal_dir}])
    roads = chains(ways)

    # 信号の交差点: 近い信号どうしを 1 つにまとめ、向きで 2 組に分ける
    sig = []
    for ri, r in enumerate(roads):
        s = 0
        for a in range(len(r[3])):
            if a:
                s += math.dist(r[4][a - 1], r[4][a])
            if r[3][a] in r[5] and not inside(r[4][a], AIRFIELD):
                p, q = r[4][max(0, a - 1)], r[4][min(len(r[4]) - 1, a + 1)]
                sig.append([ri, s, r[5][r[3][a]], r[4][a], heading(p, q)])
    cross = []
    for x in sig:
        for c in cross:
            if math.dist(c[0], x[3]) < 45:
                break
        else:
            cross.append(c := (x[3], x[4]))
        x += [cross.index(c), 0 if abs(math.cos(x[4] - c[1])) > 0.7 else 1]

    foot = [Polygon(b["p"]).buffer(0) for b in WORLD["buildings"] if b.get("t") != "tower"]
    tree = STRtree(foot)
    small = [Point(f.centroid.x, f.centroid.y) for f in foot if f.area < 220]
    small_tree = STRtree(small)
    osm = json.load(open(os.path.join(ROOT, ".cache", "osm.json")))["elements"]
    campus = [Polygon([xz(g) for g in e["geometry"]]).buffer(0) for e in osm if e["type"] == "way" and e.get("tags", {}).get("amenity") == "university" and len(e.get("geometry", [])) > 3]
    bound = (NEAR["minX"] + 15, NEAR["minZ"] + 15, NEAR["maxX"] - 15, NEAR["maxZ"] - 15)
    free = lambda p: inside(p, bound) and not inside(p, AIRFIELD) and not any(foot[i].distance(Point(p)) < 0.6 for i in tree.query(Point(p).buffer(1)))

    def along(pts, step, start):
        """道に沿って step m ごとの点と向き"""
        line = LineString(pts)
        s = start
        while s < line.length:
            a, b = line.interpolate(max(0, s - 1)), line.interpolate(min(line.length, s + 1))
            yield s, line.interpolate(s), heading((a.x, a.y), (b.x, b.y))
            s += step

    half = lambda r: half_width(*r[:3])
    lamps, poles, placed = [], [], collections.defaultdict(list)

    def crowded(p, d):
        cx, cz = int(p[0] // 20), int(p[1] // 20)
        if any(math.dist(p, o) < d for i in (-1, 0, 1) for j in (-1, 0, 1) for o in placed[(cx + i, cz + j)]):
            return True
        placed[(cx, cz)].append(p)
        return False

    for r in roads:
        if r[0] <= 3:
            for k, (s, p, h) in enumerate(along(r[4], 34 if r[1] else 26, 12)):
                side = -1 if r[1] or k % 2 else 1  # 左（進む向きの歩道側）。上下線が分かれていない道は互い違い
                q = (p.x - math.sin(h) * side * (half(r) + 0.7) * -1, p.y + math.cos(h) * side * (half(r) + 0.7) * -1)
                if free(q) and not crowded(q, 14):
                    lamps.append([round(q[0], 1), round(q[1], 1), round(math.degrees(math.atan2(p.y - q[1], p.x - q[0]))) % 360])
        elif LineString(r[4]).length > 45:
            run, side = [], random.choice((-1, 1))
            for s, p, h in along(r[4], 32, 8):
                near_house = len(small_tree.query(p.buffer(48), predicate="contains")) >= 4
                q = None
                if near_house and not any(c.contains(p) for c in campus):
                    for sd in (side, -side):
                        c = (p.x - math.sin(h) * sd * (half(r) + 0.3), p.y + math.cos(h) * sd * (half(r) + 0.3))
                        if free(c) and not crowded(c, 15):
                            q = c
                            break
                if q:
                    run.append([round(q[0], 1), round(q[1], 1)])
                elif run:
                    poles.append(run)
                    run = []
            if run:
                poles.append(run)

    # 飛行場の中で道を切る。両端は「途中で切れた端」なので、車はそこで消える
    out_roads, remap = [], {}
    for ri, r in enumerate(roads):
        run, s0, s = [], 0, 0
        for a, p in enumerate(r[4]):
            if a:
                s += math.dist(r[4][a - 1], p)
            if inside(p, AIRFIELD) or not inside(p, (NEAR["minX"], NEAR["minZ"], NEAR["maxX"], NEAR["maxZ"])):
                if len(run) > 1:
                    remap.setdefault(ri, []).append((s0, len(out_roads)))
                    out_roads.append([*r[:3], run])
                run = []
            else:
                if not run:
                    s0 = s
                run.append(p)
        if len(run) > 1:
            remap.setdefault(ri, []).append((s0, len(out_roads)))
            out_roads.append([*r[:3], run])
    out_roads = [[c, o, n, rounded(p)] for c, o, n, p in out_roads]
    signals = []
    for ri, s, d, p, h, c, axis in sig:
        for s0, oi in remap.get(ri, []):
            length = LineString(out_roads[oi][3]).length
            if s0 - 0.1 <= s <= s0 + length + 0.1:
                signals.append([oi, round(s - s0, 1), d, c, axis])
    spec = importlib.util.spec_from_file_location("build_roads", os.path.join(os.path.dirname(os.path.abspath(__file__)), "build-roads.py"))
    surface = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(surface)
    signals = surface.build(sys.modules[__name__], data, out_roads, signals)

    tower_at, lines = {}, []
    for e in data:
        t = e.get("tags", {})
        if e["type"] == "node" and t.get("power") == "tower":
            p = xz(e)
            if inside(p, bound) and not inside(p, TAKEOFF):
                tower_at[e["id"]] = [round(p[0], 1), round(p[1], 1), 30]
    ids = list(tower_at)
    for e in data:
        t = e.get("tags", {})
        if e["type"] != "way" or t.get("power") != "line":
            continue
        tall = int(t.get("voltage", "66000").split(";")[0]) > 100000
        run = []
        for i in e["nodes"] + [None]:
            if i in tower_at:
                run.append(ids.index(i))
                if tall:
                    tower_at[i][2] = 46
            else:
                if len(run) > 1:
                    lines.append(run)
                run = []
    dm = lambda pts: [round(v * 10) for p in pts for v in p]
    out = {
        "attribution": "© OpenStreetMap contributors (ODbL 1.0)",
        "roads": [[c, o, n, dm(p)] for c, o, n, p in out_roads],
        "signals": signals,
        "lamps": lamps,
        "poles": poles,
        "towers": list(tower_at.values()),
        "lines": lines,
    }
    json.dump(out, open(OUT, "w"), ensure_ascii=False, separators=(",", ":"))
    km = sum(LineString(r[3]).length for r in out_roads) / 1000
    print(f"道 {len(out_roads)} 本 {km:.0f} km、信号 {len(signals)}、街灯 {len(lamps)}、電柱 {sum(map(len, poles))}、鉄塔 {len(tower_at)}、{os.path.getsize(OUT) / 1e3:.0f} KB")


if __name__ == "__main__":
    main()
