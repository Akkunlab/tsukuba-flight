"""道の舗装・歩道・横断歩道・停止線・駐車場の形 public/data/roads.json を作る。build-streets.py から呼ばれる。

車が走る道の中心線は streets.json の roads をそのまま使うので、ここには白線を消す区間と、右折レーンで広がる区間だけを書く。
数字はすべて 0.1 m 単位の整数。面を敷くのは src/world/roads.ts。
出典: © OpenStreetMap contributors (ODbL 1.0)
"""
import collections
import json
import math
import os

import numpy as np
import shapely
from shapely import affinity
from shapely.geometry import LineString, Point, Polygon, box
from shapely.ops import unary_union
from shapely.strtree import STRtree

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
CACHE = os.path.join(ROOT, ".cache", "osm-parking.json")
OUT = os.path.join(ROOT, "public", "data", "roads.json")
QUERY = """way["highway"~"^(footway|path|pedestrian|cycleway|steps|track)$"]
node["highway"~"^(crossing|stop|give_way|mini_roundabout|turning_circle|bus_stop)$"]
way["amenity"="parking"]
relation["amenity"="parking"]
way["amenity"="parking_space"]
way["area:highway"]
way["amenity"~"^(fuel|bus_station)$"]"""

# 駐車枠 1 台分の幅と奥行き、通路の幅 [m]
STALL_W, STALL_D, AISLE = 2.5, 5.0, 6.0
# 路面の記号（src/world/roads.ts の MARK と同じ並び）
ZEBRA, STOP, ARROW, TOMARE = 0, 1, 2, 10
TURNS = {"through": 0, "left": 1, "right": 2, "left;through": 3, "through;right": 4}

key = lambda p: (round(p[0] * 10), round(p[1] * 10))
dm = lambda pts: [round(v * 10) for p in pts for v in p]


def merge(spans, gap):
    """重なる区間と、すき間が gap 以下の区間をつなぐ"""
    out = []
    for a, b in sorted(spans):
        if out and a <= out[-1][1] + gap:
            out[-1][1] = max(out[-1][1], b)
        else:
            out.append([a, b])
    return out


def pieces(g, kind):
    return [p for p in getattr(g, "geoms", [g]) if p.geom_type == kind and not p.is_empty]


class Road:
    def __init__(self, S, cls, oneway, lanes, pts):
        self.cls, self.oneway, self.lanes, self.pts = cls, oneway, lanes, pts
        self.line = LineString(pts)
        self.length = self.line.length
        self.half = S.half_width(cls, oneway, lanes)
        self.poly = self.line.buffer(self.half, cap_style="flat", join_style="mitre", mitre_limit=2)
        self.nodes = {key(p) for p in pts}
        self.ends = {key(pts[0]), key(pts[-1])}
        # 進む向きの左は、x = 東・z = 南の座標では shapely の右にあたる
        self.edge = {"l": self.line.offset_curve(-(self.half - 0.5)), "r": self.line.offset_curve(self.half - 0.5)}
        self.cuts = {"c": [], "l": [], "r": []}
        self.wide = []

    def at(self, s):
        """道に沿った位置と、進む向き"""
        s = min(max(s, 0), self.length)
        a, b = self.line.interpolate(max(0, s - 0.6)), self.line.interpolate(min(self.length, s + 0.6))
        d = math.dist((a.x, a.y), (b.x, b.y)) or 1
        p = self.line.interpolate(s)
        return (p.x, p.y), ((b.x - a.x) / d, (b.y - a.y) / d)

    def spans(self, line, region):
        """line が region の中を通る区間を、中心線に沿った距離で返す"""
        out = []
        for g in pieces(line.intersection(region), "LineString"):
            s = [self.line.project(Point(p)) for p in g.coords]
            if max(s) - min(s) > 0.3:
                out.append((min(s), max(s)))
        return out


def junctions(roads, minor, signal_nodes):
    """ほかの道とつながる所で、中心線と両側の線を消す区間を決める"""
    everyone = roads + minor
    where = collections.defaultdict(list)
    for i, r in enumerate(everyone):
        for k in r.nodes:
            where[k].append(i)
    for k, ids in where.items():
        if len(ids) < 2:
            continue
        p = Point(k[0] / 10, k[1] / 10)
        arms = sum(1 if k in everyone[i].ends else 2 for i in ids)
        near = p.buffer(45)
        signaled = any(math.dist(k, s) < 350 for s in signal_nodes)
        for i in ids:
            r = everyone[i]
            if i >= len(roads) or arms == 2:
                continue
            here = r.line.project(p)
            for j in ids:
                o = everyone[j]
                if j == i:
                    continue
                region = o.poly.intersection(near).buffer(1.6 if o.cls <= 5 else 0.7)
                big = o.cls <= 4
                close = lambda spans: [s for s in spans if s[0] - 32 < here < s[1] + 32]
                for side in "lr":
                    r.cuts[side] += [(*s, big) for s in close(r.spans(r.edge[side], region))]
                if o.cls <= 5 and (o.cls <= min(4, r.cls + 1) or signaled):
                    r.cuts["c"] += [(*s, big) for s in close(r.spans(r.line, region))]
    for r in roads:
        for side, spans in r.cuts.items():
            # 上下線が分かれた道どうしの大きな交差点では、中心線の側を端から端まで消す
            joined = merge([s[:2] for s in spans if s[2]], 32 if side == "c" else 16)
            r.cuts[side] = merge(joined + [list(s[:2]) for s in spans if not s[2]], 1.5)


def crossings(S, roads, data, tree):
    """横断歩道。線で描かれた物を先に使い、無ければ点から道に直角に置く。[道, 道に沿った位置, 中心, 横の半分, 縦の半分]"""
    found = []
    marked = {}
    for e in data:
        t = e.get("tags", {})
        if e["type"] == "node" and t.get("highway") == "crossing":
            marked[key(S.xz(e))] = t
    paint = lambda t, r: t.get("crossing:markings") != "no" and t.get("crossing") != "unmarked" and (t.get("crossing") in ("traffic_signals", "uncontrolled", "marked", "zebra") or r.cls <= 3)

    def add(i, s, a, b, t):
        r = roads[i]
        if not paint(t, r) or any(q[0] == i and abs(q[1] - s) < 7 for q in found):
            return
        c, u = r.at(s)
        deep = 2.0 if r.cls <= 3 else 1.5
        found.append((i, s, ((a[0] + b[0]) / 2, (a[1] + b[1]) / 2), ((b[0] - a[0]) / 2, (b[1] - a[1]) / 2), (u[0] * deep, u[1] * deep), deep))

    for e in data:
        t = e.get("tags", {})
        if e["type"] != "way" or t.get("footway") != "crossing":
            continue
        pts = [S.xz(g) for g in e["geometry"]]
        for g in e["geometry"]:
            t = {**marked.get(key(S.xz(g)), {}), **t}
        line = LineString(pts)
        for i in tree.query(line):
            r = roads[i]
            hit = line.intersection(r.line)
            if hit.is_empty or hit.geom_type != "Point":
                continue
            inside = [g for g in pieces(line.intersection(r.poly.buffer(-0.5)), "LineString") if g.distance(hit) < 0.1]
            if inside and inside[0].length > 2.4:
                q = list(inside[0].coords)
                u = r.at(r.line.project(hit))[1]
                d = math.dist(q[0], q[-1])
                if abs((q[-1][0] - q[0][0]) * u[0] + (q[-1][1] - q[0][1]) * u[1]) < d * 0.6:
                    add(i, r.line.project(hit), q[0], q[-1], t)
    for k, t in marked.items():
        p = Point(k[0] / 10, k[1] / 10)
        for i in tree.query(p):
            r = roads[i]
            if r.line.distance(p) < 0.3:
                s = r.line.project(p)
                c, u = r.at(s)
                w = r.half - 0.5
                add(i, s, (c[0] + u[1] * w, c[1] - u[0] * w), (c[0] - u[1] * w, c[1] + u[0] * w), t)
    return found


def stop_lines(roads, zebras):
    """横断歩道の 2 m 手前の停止線（交差点から出る側には無い）。[道 → [(位置, 向き)]]"""
    out = collections.defaultdict(list)
    for i, s, _, _, _, deep in zebras:
        r = roads[i]
        reach = {1: deep, -1: deep}
        for d in (1,) if r.oneway else (1, -1):
            at = s - d * (deep + 2.2)
            if 3 < at < r.length - 3 and not any(a - 2 < at < b + 2 for a, b in r.cuts["c"]):
                out[i].append((at, d))
                reach[d] = deep + 2.4
        for side in r.cuts:
            r.cuts[side].append([max(0, s - reach[1]), min(r.length, s + reach[-1])])
    for r in roads:
        for side in r.cuts:
            r.cuts[side] = merge(r.cuts[side], 8 if side == "c" else 5)
    return out


def widen(S, roads, ways, stops, marks, tree):
    """交差点の手前で増える車線（左は左折、右は右折）と、車線ごとの矢印"""
    for i, r in enumerate(roads):
        if not r.oneway:
            continue
        w = S.LANE[r.cls]
        for t, ids in ways:
            if ids[0] not in r.nodes or ids[-1] not in r.nodes or not t.get("lanes", "").isdigit():
                continue
            s0, s1 = (r.line.project(Point(k[0] / 10, k[1] / 10)) for k in (ids[0], ids[-1]))
            if s1 - s0 < 12:
                continue
            turns = t.get("turn:lanes", "").split("|")
            n = int(t["lanes"])
            extra = n - r.lanes
            left = 1 if extra > 1 and turns[0] == "left" else 0
            right = max(0, extra - left)
            if right:
                # 中央分離帯を越えて、向かいの車線に重ならない幅に抑える
                p, u = r.at((s0 + s1) / 2)
                ray = LineString([p, (p[0] - u[1] * 30, p[1] + u[0] * 30)])
                room = min([Point(p).distance(ray.intersection(roads[j].poly)) for j in tree.query(ray) if j != i and roads[j].cls <= 3 and ray.intersects(roads[j].poly)] or [30])
                right = min(right * w, room - r.half - 0.8) / w
                right = round(right) if right > 0.8 else 0
            if left or right:
                r.wide.append((s0, s1, left * w, right * w))
            if len(turns) != r.lanes + left + right:
                continue
            line = min([s for s, d in stops[i] if d == 1 and s0 < s < s1 + 40] or [s1 - 6])
            for back in (8, 38):
                s = line - back
                if s < s0 + 4:
                    continue
                p, u = r.at(s)
                for k, turn in enumerate(turns):
                    if turn not in TURNS:
                        continue
                    off = (k + 0.5 - left - r.lanes / 2) * w
                    c = (p[0] - u[1] * off, p[1] + u[0] * off)
                    marks.append((ARROW + TURNS[turn], c, (-u[1] * 0.9, u[0] * 0.9), (u[0] * 2.5, u[1] * 2.5)))


def stalls(poly, guide, blocked):
    """駐車場の輪郭に、枠を並べる。向きと寄せ方をいくつか試し、一番多く置ける並べ方を選ぶ。[(角の x, z, 並ぶ向き, 台数)]"""
    ring = np.array(poly.minimum_rotated_rectangle.exterior.coords) if poly.area > 1 else None
    if ring is None:
        return []
    angles = {round(math.degrees(math.atan2(*(ring[k + 1] - ring[k])[::-1])) % 180, 1) for k in (0, 1)}
    outline = np.array(poly.exterior.coords)
    long = max(range(len(outline) - 1), key=lambda k: math.dist(outline[k], outline[k + 1]))
    angles |= {round(math.degrees(math.atan2(*(outline[long + 1] - outline[long])[::-1])) % 180, 1)}
    for g in guide:
        a, b = g.coords[0], g.coords[-1]
        angles.add(round(math.degrees(math.atan2(b[1] - a[1], b[0] - a[0])) % 180, 1))
    c = poly.centroid
    inner = poly.buffer(-0.2)
    if blocked is not None:
        inner = inner.difference(blocked)
    best, most = [], 0
    for angle in angles:
        turned = affinity.rotate(inner, -angle, origin=c)
        lanes = [affinity.rotate(g, -angle, origin=c) for g in guide]
        x0, y0, x1, y1 = turned.bounds
        # 通路の線がこの向きに走っていれば、それを通路のまん中にする
        along = [(g.bounds[1] + g.bounds[3]) / 2 for g in lanes if g.bounds[3] - g.bounds[1] < 0.12 * g.length]
        module = 2 * STALL_D + AISLE
        starts = {y0 + 0.1, y1 - 0.1 - module, y0 + 0.1 - STALL_D} | {y - STALL_D - AISLE / 2 for y in along[:3]}
        road = unary_union([g.buffer(AISLE / 2 - 0.2, cap_style="flat") for g in lanes]) if lanes else None
        area = turned.difference(road) if road is not None else turned
        shapely.prepare(area)
        for start in starts:
            y = start - module * math.ceil((start - y0) / module)
            rows, total = [], 0
            while y < y1:
                for base, flip in ((y, False), (y + STALL_D + AISLE, True)):
                    if base + STALL_D > y1 + 0.2 or base < y0 - 0.2:
                        continue
                    n = int((x1 - x0) / STALL_W)
                    xs = x0 + 0.1 + np.arange(n) * STALL_W
                    ok = shapely.contains_properly(area, shapely.box(xs, base, xs + STALL_W, base + STALL_D)) if n else []
                    k = 0
                    while k < n:
                        if not ok[k]:
                            k += 1
                            continue
                        e = k
                        while e < n and ok[e]:
                            e += 1
                        if e - k >= 2:
                            total += e - k
                            rows.append((xs[k], base, e - k) if not flip else (xs[e - 1] + STALL_W, base + STALL_D, -(e - k)))
                        k = e
                y += module
            if total > most:
                most, best = total, [(angle, rows)]
    out = []
    for angle, rows in best:
        for x, y, n in rows:
            p = affinity.rotate(Point(x, y), angle, origin=c)
            out.append((p.x, p.y, (angle + (180 if n < 0 else 0)) % 360, abs(n)))
    return out


def build(S, streets, out_roads, signals):
    """streets = build-streets.py が読んだ OSM、out_roads = 車が走る道、signals = [道, 位置, 向き, 交差点, 組]。停止線に合わせた signals を返す"""
    data = S.fetch(CACHE, QUERY)["elements"]
    near = box(S.NEAR["minX"] + 1, S.NEAR["minZ"] + 1, S.NEAR["maxX"] - 1, S.NEAR["maxZ"] - 1)
    land = near.difference(box(*S.AIRFIELD))
    roads = [Road(S, c, o, n, p) for c, o, n, p in out_roads]
    tree = STRtree([r.poly for r in roads])

    # 敷地の中の道
    service, aisles = [], []
    for e in streets:
        t = e.get("tags", {})
        if e["type"] != "way" or t.get("highway") != "service" or t.get("tunnel") == "yes":
            continue
        pts = [S.xz(g) for g in e["geometry"]]
        if t.get("service") == "parking_aisle":
            aisles.append(LineString(pts))
        half = {"driveway": 1.9, "parking_aisle": 2.7, "alley": 1.9, "drive-through": 1.7}.get(t.get("service"), 2.4)
        for g in pieces(LineString(S.rounded(pts)).intersection(land), "LineString"):
            r = Road.__new__(Road)
            r.cls, r.oneway, r.pts, r.line, r.half = 6, 0, list(g.coords), g, half
            r.poly = g.buffer(half, cap_style="flat", join_style="mitre", mitre_limit=2)
            r.nodes = {key(p) for p in r.pts}
            r.ends = {key(r.pts[0]), key(r.pts[-1])}
            service.append(r)

    lights = {key(S.xz(e)) for e in streets if e["type"] == "node" and e.get("tags", {}).get("highway") == "traffic_signals"}
    junctions(roads, service, lights)
    zebras = crossings(S, roads, data, tree)
    stops = stop_lines(roads, zebras)
    marks = [(ZEBRA, c, a, b) for _, _, c, a, b, _ in zebras]

    # 信号で止まる位置を、停止線に合わせる。横断歩道の無い信号交差点には、手前に横断歩道と停止線を足す
    placed, out_signals = set(), []
    for i, s, d, cross, axis in signals:
        r = roads[i]
        for way in (d,) if d else (1,) if r.oneway else (1, -1):
            ahead = [q for q, e in stops[i] if e == way and -45 < (q - s) * way < 5]
            if ahead:
                at = max(ahead, key=lambda q: q * way)
            else:
                hit = [c for c in r.cuts["c"] if c[0] - 12 < s < c[1] + 12]
                deep = 2.0 if r.cls <= 3 else 1.5
                walk = (hit[0][0] - deep - 0.8 if way == 1 else hit[0][1] + deep + 0.8) if hit else s - way * 4
                at = walk - way * (deep + 2.2)
                if not 4 < at < r.length - 4:
                    continue
                stops[i].append((at, way))
                c, u = r.at(walk)
                marks.append((ZEBRA, c, (-u[1] * (r.half - 0.5), u[0] * (r.half - 0.5)), (u[0] * deep, u[1] * deep)))
                for side in r.cuts:
                    r.cuts[side] = merge(r.cuts[side] + [sorted((at, walk + way * deep))], 6)
            if (i, way, round(at)) not in placed:
                placed.add((i, way, round(at)))
                out_signals.append([i, round(at, 1), way, cross, axis])

    # 「止まれ」の所
    for e in data:
        if e["type"] != "node" or e.get("tags", {}).get("highway") != "stop":
            continue
        p = Point(S.xz(e))
        for i in tree.query(p):
            r = roads[i]
            if r.line.distance(p) > 0.4 or r.cls < 3 or r.oneway:
                continue
            s = r.line.project(p)
            ends = [c for side in "lr" for c in r.cuts[side] if abs(c[0] - s) < 25 or abs(c[1] - s) < 25 or c[0] < s < c[1]] or [[s, s]]
            c = min(ends, key=lambda c: abs((c[0] + c[1]) / 2 - s))
            say = e["tags"].get("direction")
            d = 1 if say == "forward" else -1 if say == "backward" else 1 if s <= (c[0] + c[1]) / 2 else -1
            at = (c[0] - 0.8 if d == 1 else c[1] + 0.8) if c[1] > c[0] else s
            if not 6 < at < r.length - 6 or any(e2 == d and abs(q - at) < 9 for q, e2 in stops[i]):
                continue
            stops[i].append((at, d))
            q, u = r.at(at - d * 4.2)
            off = r.half * 0.46 * d
            marks.append((TOMARE, (q[0] + u[1] * off, q[1] - u[0] * off), (-u[1] * d * 0.85, u[0] * d * 0.85), (u[0] * d * 2.3, u[1] * d * 2.3)))

    for i, items in stops.items():
        r = roads[i]
        for s, d in items:
            p, u = r.at(s)
            lane = r.half - S.SHOULDER[r.cls] + 0.2
            mid, wide = (0, lane) if r.oneway else (lane / 2 * d, lane / 2 - 0.15)
            marks.append((STOP, (p[0] + u[1] * mid, p[1] - u[0] * mid), (-u[1] * wide, u[0] * wide), (u[0] * 0.2, u[1] * 0.2)))
    ways = [(e["tags"], [key(S.xz(g)) for g in e["geometry"]]) for e in streets if e["type"] == "way" and e.get("tags", {}).get("oneway") == "yes"]
    widen(S, roads, ways, stops, marks, tree)

    # 歩道と歩行者の道。橋・階段・土の道は写真のまま
    walks, areas = [], []
    for e in data:
        t = e.get("tags", {})
        k = t.get("highway")
        if e["type"] != "way" or t.get("bridge") or t.get("tunnel") or t.get("indoor") == "yes" or t.get("layer", "0") not in ("0",):
            continue
        pts = [S.xz(g) for g in e["geometry"]]
        if k == "pedestrian" and len(pts) > 3 and pts[0] == pts[-1]:
            areas += [(1, p) for p in pieces(Polygon(pts).buffer(0).intersection(land), "Polygon")]
        elif k in ("footway", "pedestrian", "cycleway") and t.get("footway") not in ("crossing", "access_aisle") and t.get("surface") not in ("dirt", "ground", "unpaved", "gravel"):
            half = 1.45 if t.get("footway") == "sidewalk" else 2.6 if k == "pedestrian" else 1.1
            for g in pieces(LineString(S.rounded(pts)).intersection(land), "LineString"):
                if g.length > 4:
                    walks.append((half, g.simplify(0.12)))

    # 駐車場
    foot = [Polygon(b["p"]).buffer(0.4) for b in S.WORLD["buildings"] if b.get("t") != "tower"]
    houses = STRtree(foot)
    drives = STRtree([r.poly for r in service])
    guides = STRtree(aisles)
    trunks = []
    path = os.path.join(ROOT, "public", "data", "trees.bin")
    if os.path.exists(path):
        raw = open(path, "rb").read()
        n = int(np.frombuffer(raw, "<u4", 1)[0])
        x = np.frombuffer(raw, "<u2", n, 4) / 65535 * (S.NEAR["maxX"] - S.NEAR["minX"]) + S.NEAR["minX"]
        z = np.frombuffer(raw, "<u2", n, 4 + 2 * n) / 65535 * (S.NEAR["maxZ"] - S.NEAR["minZ"]) + S.NEAR["minZ"]
        trunks = shapely.points(x, z)
    trees = STRtree(trunks)
    rows, lots = [], []
    for e in data:
        t = e.get("tags", {})
        if t.get("amenity") != "parking" or t.get("parking") in ("multi-storey", "underground", "rooftop", "sheds") or t.get("covered") == "yes":
            continue
        rings = [e["geometry"]] if e["type"] == "way" else [m["geometry"] for m in e.get("members", []) if m.get("role") == "outer" and "geometry" in m]
        for ring in rings:
            pts = [S.xz(g) for g in ring]
            if len(pts) < 4:
                continue
            for poly in pieces(Polygon(pts).buffer(0).intersection(land).simplify(0.15), "Polygon"):
                inside = unary_union([foot[i] for i in houses.query(poly)])
                if poly.area < 40 or inside.intersection(poly).area > poly.area * 0.55:
                    continue
                lots.append(poly)
                areas.append((0, poly))
                stem = [trunks[i].buffer(0.7) for i in trees.query(poly)]
                lane = [g for i in guides.query(poly) for g in pieces(aisles[i].intersection(poly), "LineString") if g.length > 6]
                cross = [roads[i].poly.buffer(0.3) for i in tree.query(poly)]
                through = [service[i].poly for i in drives.query(poly)]
                rows += stalls(poly, lane, unary_union([inside, *stem, *cross, *through]))

    # 駐車場の中の通路は、駐車場の面に任せる
    paved = unary_union([p.buffer(-0.4) for p in lots])
    drives = [(r.half, g) for r in service for g in pieces(r.line.difference(paved), "LineString") if g.length > 1]

    flat = lambda spans: [round(v * 10) for s in spans for v in s]
    out = {
        "attribution": "© OpenStreetMap contributors (ODbL 1.0)",
        "roads": [[flat(r.cuts["c"]) if r.cls <= 3 else [], flat(r.cuts["l"]), flat(r.cuts["r"]), flat(sorted(r.wide))] for r in roads],
        "service": [[round(h * 10), dm(g.coords)] for h, g in drives],
        "walks": [[round(h * 10), dm(g.coords)] for h, g in walks],
        "areas": [[k, dm(list(p.exterior.coords)[:-1])] for k, p in areas],
        "rows": [v for x, z, a, n in rows for v in (round(x * 10), round(z * 10), round(a * 10), n)],
        "marks": [v for k, c, a, b in marks for v in (k, *dm([c, a, b]))],
    }
    with open(OUT, "w") as f:
        json.dump(out, f, ensure_ascii=False, separators=(",", ":"))
    print(f"横断歩道 {len(zebras)}、停止線 {sum(map(len, stops.values()))}、路面の記号 {len(marks)}、右折レーン {sum(len(r.wide) for r in roads)}、敷地の道 {len(drives)}、歩道 {len(walks)}、駐車場 {len(lots)}（{sum(r[3] for r in rows)} 台分）、roads.json {os.path.getsize(OUT) / 1e3:.0f} KB")
    return out_signals
