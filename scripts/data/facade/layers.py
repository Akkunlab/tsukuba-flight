"""壁の種類。1 スパン × 1 階ぶんを描く関数の一覧（単位は m。y は奥がプラス）。並び順がテクスチャの層の番号になる。
i, j は 0〜3（4 スパン × 4 階で 1 枚）。w.r はその区画だけの乱数で、端が必ずつながる。
奥行きの地図は 1 か所に 1 つの深さしか持てないので、バルコニーの手すりと腰壁はここに作らず（FRONTS）、src/world/facade.ts が手前に重ねる。"""
import math


def uni_band(w, i, j, s, f):
    """大学の茶色いタイル＋横長の窓。階ごとにコンクリートの帯"""
    w.box("conc", 0, s, -0.10, 0.3, f - 0.30, f)
    w.fill("tile", 0, s, 0, f - 0.30, [(0.0, s, 0.95, 2.95)])
    w.box("tile", -0.28, 0.28, 0.03, 0.4, 0.95, 2.95)
    m = s / 2
    w.window(0.28, m, 0.95, 2.95, deep=0.20, panes=2, frame="bronze", transom=0.55)
    w.window(m, s - 0.28, 0.95, 2.95, deep=0.20, panes=2, frame="bronze", transom=0.55)
    if i == 2 and j == 1:
        w.box("alu", 1.1, 1.7, -0.05, 0.3, 2.5, 2.9)
    if i == 0:
        w.tube("concdark", 0.0, -0.07, 0.055, 0, f)


def uni_punch(w, i, j, s, f):
    """大学のタイル壁＋1 つずつの窓と庇"""
    a, b = s / 2 - 1.0, s / 2 + 1.0
    w.fill("tile", 0, s, 0, f, [(a, b, 0.95, 2.75)])
    w.window(a, b, 0.95, 2.75, deep=0.17, panes=2, frame="alu", transom=0.0)
    w.box("conc", a - 0.25, b + 0.25, -0.42, 0.1, 2.86, 2.98)
    w.box("conc", 0, s, -0.03, 0.1, f - 0.12, f)
    if w.r.random() < 0.3:
        w.ac(a + 0.2, -0.40, 0.05)
    if i == 3:
        w.tube("alu", s - 0.05, -0.08, 0.05, 0, f)


def uni_conc(w, i, j, s, f):
    """打ち放しコンクリートの柱と梁。窓は柱の奥"""
    w.box("conc", -0.35, 0.35, -0.28, 0.45, 0, f)
    w.box("conc", 0, s, -0.10, 0.45, f - 0.55, f)
    w.box("conc", 0, s, 0.12, 0.45, 0, 0.85)
    w.window(0.35, s / 2, 0.85, f - 0.55, y=0.18, deep=0.12, panes=2, frame="alu", transom=0.65)
    w.window(s / 2, s - 0.35, 0.85, f - 0.55, y=0.18, deep=0.12, panes=2, frame="alu", transom=0.65)
    if w.r.random() < 0.25:
        w.box("alu", s / 2 + 0.1, s - 0.5, 0.05, 0.3, f - 1.2, f - 0.6)
    if i == 1:
        w.tube("concdark", s - 0.42, 0.0, 0.05, 0, f)


def uni_balcony(w, i, j, s, f):
    """研究棟の設備バルコニー。奥まった壁・手すり・配管"""
    w.box("conc", 0, s, 0.0, 1.5, f - 0.32, f)
    w.box("conc", 0, s, 0.0, 0.14, 0, 0.18)
    w.box("floor", 0, s, 0.0, 1.5, -0.02, 0.02)
    door = w.r.random() < 0.4
    holes = [(0.5, 1.45, 0.05, 2.45), (1.75, s - 0.35, 0.85, 2.65)] if door else [(0.45, s - 0.45, 0.85, 2.65)]
    w.fill("tile", 0, s, 0, f - 0.32, holes, y=1.25)
    if door:
        w.box("doorgray", 0.5, 1.45, 1.35, 1.4, 0.05, 2.45)
        w.window(1.75, s - 0.35, 0.85, 2.65, y=1.25, frame="alu")
    else:
        w.window(0.45, s - 0.45, 0.85, 2.65, y=1.25, panes=3, frame="alu")
    if i % 2 == 0:
        w.box("conc", -0.3, 0.3, 0.06, 1.5, 0, f)
    if w.r.random() < 0.65:
        w.ac(0.9 + w.r.random(), 0.88, 0.0)
    for k in range(w.r.randint(0, 2)):
        w.tube("alu", 0.55 + k * 0.17, 1.17, 0.06, 0, f)


def lab_white(w, i, j, s, f):
    """白い金属パネルの研究棟。連窓とルーバー"""
    for k in range(3):
        a = k * s / 3
        w.box("wall", a + 0.008, a + s / 3 - 0.008, 0, 0.06, 0.008, 0.95)
        w.box("wall", a + 0.008, a + s / 3 - 0.008, 0, 0.06, 2.65, f - 0.55)
        w.box("wall", a + 0.008, a + s / 3 - 0.008, 0, 0.06, f - 0.535, f - 0.008)
    w.box("dark", 0, s, 0.05, 0.3, 0, 0.96)
    w.box("dark", 0, s, 0.05, 0.3, 2.64, f)
    if (i + j * 2) % 7 == 3:
        for k in range(17):
            w.box("alu", 0, s, 0.02, 0.10, 0.98 + k * 0.1, 1.045 + k * 0.1)
        w.box("dark", 0, s, 0.14, 0.2, 0.95, 2.65)
    else:
        w.window(0, s / 2, 0.95, 2.65, deep=0.09, panes=1, frame="bronze", sill=False)
        w.window(s / 2, s, 0.95, 2.65, deep=0.09, panes=1, frame="bronze", sill=False)
        w.box("alu", 0, s, -0.18, 0.05, 2.66, 2.70)


def hospital(w, i, j, s, f):
    """病院。白いタイルの壁、2 つ並びの窓と横の帯"""
    w.fill("tile", 0, s, 0, f, [(0.45, 1.75, 0.95, 2.65), (1.95, s - 0.35, 0.95, 2.65)])
    w.box("white", 0, s, -0.09, 0.1, 0.62, 0.88)
    w.box("white", 0, s, -0.09, 0.1, 2.72, 2.90)
    w.window(0.45, 1.75, 0.95, 2.65, deep=0.12, panes=2, frame="alu", sill=False)
    w.window(1.95, s - 0.35, 0.95, 2.65, deep=0.12, panes=2, frame="alu", sill=False)
    if i == 0:
        w.box("white", -0.22, 0.22, -0.16, 0.1, 0, f)


def office_grid(w, i, j, s, f):
    """石張り風のオフィス。大きな窓が深く引っ込む"""
    w.fill("wall", 0, s, 0, f, [(0.32, s - 0.32, 0.75, 2.95)])
    for z in (0.75, 2.95):
        w.box("dark", 0, s, -0.002, 0.02, z - 0.006, z + 0.006)
    for x in (0.0, 0.32, s - 0.32):
        w.box("dark", x - 0.006, x + 0.006, -0.002, 0.02, 0, f)
    w.window(0.32, s - 0.32, 0.75, 2.95, deep=0.32, panes=2, frame="bronze", slide=False, sill=False)
    w.box("alu", 0.3, s - 0.3, -0.03, 0.3, 0.71, 0.75)


def curtain(w, i, j, s, f):
    """ガラスのカーテンウォール"""
    w.box("dark", 0, s, 0.12, 0.2, 0, f)
    w.box("spandrel", 0, s, 0.03, 0.05, 0, 0.78)
    w.box("spandrel", 0, s, 0.03, 0.05, f - 0.42, f)
    w.box("glass", 0, s, 0.035, 0.05, 0.78, f - 0.42)
    for x in (0, s / 2):
        w.box("alu", x - 0.03, x + 0.03, -0.10, 0.06, 0, f)
    for z in (0.78, f - 0.42):
        w.box("alu", 0, s, -0.03, 0.06, z - 0.025, z + 0.025)
    if (i * 3 + j) % 5 == 2:
        w.box("alu", 0.05, s / 2 - 0.05, 0.0, 0.05, 1.9, 1.94)


def _unit(w, i, j, s, f, corridor=False):
    """マンションの 1 戸ぶんの、バルコニーの奥"""
    y = 1.35
    a = 0.55 + (0.2 if (i + j) % 2 else 0)
    holes = [(a, a + 1.75, 0.08, 2.12), (a + 2.6, a + 4.3, 0.08, 2.12)]
    w.fill("wall", 0, s, 0, f - 0.2, holes, y=y)
    for h in holes:
        w.window(h[0], h[1], h[2], h[3], y=y, deep=0.08, panes=2, frame="alu")
    w.box("white", 0, s, 0.0, 1.7, f - 0.2, f)
    w.box("floor", 0, s, 0.0, 1.5, -0.01, 0.03)
    # 隣の家との境の板
    w.box("wall", -0.09, 0.09, 0.10, 1.5, 0, f)
    if w.r.random() < 0.8:
        w.ac(a + 4.4 if a + 5.2 < s else a + 1.8, 0.98, 0.02)
    else:
        w.ac(a + 1.78, 0.98, 0.02)
    if w.r.random() < 0.35:
        # 干してある洗濯物とふとん
        z = 1.75
        w.box("alu", a, a + 2.2, 1.12, 1.14, z, z + 0.02)
        x = a + 0.1
        for _ in range(w.r.randint(3, 6)):
            d = 0.25 + w.r.random() * 0.25
            w.box(w.r.choice(["white", "white", "ac", "spandrel", "frost"]), x, x + d, 1.11, 1.15, z - 0.45 - w.r.random() * 0.4, z)
            x += d + 0.06
    w.tube("white", s - 0.25, 1.28, 0.05, 0, f)


def apt_solid(w, i, j, s, f):
    """マンション。腰壁のあるバルコニー"""
    _unit(w, i, j, s, f)
    w.box("wall", 0, s, -0.02, 0.14, -0.18, 0.10)
    w.box("dark", 0, s, -0.024, 0.02, -0.19, -0.175)


def apt_rail(w, i, j, s, f):
    """マンション。手すりのバルコニー"""
    _unit(w, i, j, s, f)
    w.box("wall", 0, s, -0.02, 0.16, -0.20, 0.16)


def apt_corridor(w, i, j, s, f):
    """マンションの裏の外廊下。玄関ドアと格子窓"""
    y = 1.35
    w.fill("wall", 0, s, 0, f - 0.2, [(0.7, 1.6, 0.02, 2.1), (3.0, 4.5, 0.95, 2.1)], y=y)
    w.box("door", 0.7, 1.6, y + 0.06, y + 0.12, 0.02, 2.1)
    w.box("alu", 1.42, 1.47, y + 0.02, y + 0.06, 0.8, 1.25)
    w.window(3.0, 4.5, 0.95, 2.1, y=y, deep=0.07, panes=2, frame="alu", glass="frost")
    for k in range(11):
        w.box("alu", 3.02 + k * 0.146, 3.045 + k * 0.146, y - 0.06, y - 0.04, 0.92, 2.13)
    w.box("doorgray", 1.95, 2.75, y - 0.02, y + 0.02, 0.05, 2.1)
    w.box("white", 0, s, 0.0, 1.7, f - 0.2, f)
    w.box("floor", 0, s, 0.0, 1.5, -0.01, 0.03)
    w.box("sign", 1.15, 1.4, y - 0.9, y - 0.86, f - 0.28, f - 0.2)
    if i % 2 == 0:
        w.box("wall", -0.2, 0.2, 0.05, 0.6, 0, f)
    w.box("wall", 0, s, -0.02, 0.14, -0.18, 0.10)
    w.box("dark", 0, s, -0.024, 0.02, -0.19, -0.175)


def dorm(w, i, j, s, f):
    """学生宿舎。塗りのコンクリートに小さな窓、室外機と手すり"""
    a, b = s / 2 - 0.85, s / 2 + 0.85
    w.fill("paintconc", 0, s, 0, f, [(a, b, 0.80, 2.15)])
    w.window(a, b, 0.80, 2.15, deep=0.13, panes=2, frame="alu")
    w.box("paintconc", 0, s, -0.28, 0.1, f - 0.13, f)
    if w.r.random() < 0.7:
        w.ac(a + 0.3, -0.36, 0.0)
    if i == 0:
        w.box("paintconc", -0.12, 0.12, -0.28, 0.1, 0, f)
        w.tube("alu", 0.25, -0.07, 0.05, 0, f)


def apato(w, i, j, s, f):
    """木造 2 階建てのアパート。0・2 段目が 1 階、1・3 段目が 2 階"""
    up = j % 2
    a = s / 2 - 0.88
    z0 = 0.35
    w.fill("siding", 0, s, 0, f, [(a, a + 1.75, z0, 2.28)])
    w.window(a, a + 1.75, z0, 2.28, deep=0.05, panes=2, frame="alu" if j < 2 else "bronze")
    if up:
        w.box("white", 0.25, s - 0.25, -0.30, 0.0, -0.05, 0.10)
        w.ac(a + 1.0, -0.24, 0.08)
    else:
        w.box("concdark", 0, s, 0.03, 0.2, 0, 0.32)
        w.ac(a + 1.95 if a + 2.8 < s else a - 0.85, -0.30, 0.0)
    w.box("white", 0, s, -0.02, 0.05, f - 0.16, f - 0.02)
    if i % 2 == 0:
        w.tube("white", 0.05, -0.06, 0.035, 0, f)
    w.box("alu", a + 1.95, a + 2.05, -0.02, 0.02, 2.2, 2.3)


def house_south(w, i, j, s, f):
    """戸建ての日当たりのよい側。1 スパン = 1.82 m。0・1 段目と 2・3 段目で別の家"""
    v, up = j // 2, j % 2
    fr = "bronze" if v else "alu"
    if not up:
        big = i in ((0, 2) if v else (0, 1))
        small = i == (3 if v else 3)
        holes = [(0.10, 1.72, 0.45, 2.25)] if big else [(0.45, 1.35, 1.05, 2.0)] if small else []
        w.fill("siding", 0, s, 0.42, f, holes)
        w.box("concdark", 0, s, 0.03, 0.25, 0, 0.42)
        for h in holes:
            w.window(*h, deep=0.04, panes=2, frame=fr, glass="glass" if big else "frost")
        if big:
            w.box("sign" if v else "alu", 0.02, 1.8, -0.10, 0.02, 2.28, 2.50)
        if i == 2 and not v:
            w.ac(0.4, -0.30, 0.0)
        if i == 1 and v:
            w.ac(0.6, -0.30, 0.0)
    else:
        bal = i in (0, 1)
        holes = [(0.10, 1.72, 0.55, 2.25)] if bal else [(0.18, 1.62, 1.0, 2.15)] if i == (2 if v else 3) else []
        w.fill("siding", 0, s, 0, f, holes)
        for h in holes:
            w.window(*h, deep=0.04, panes=2, frame=fr)
        if bal:
            m = "siding" if v else "white"
            w.box(m, 0, s, -0.30, -0.16, -0.22, 1.02)
            w.box(fr, 0, s, -0.30, -0.12, 1.02, 1.07)
            w.box("dark", 0, s, -0.16, 0.0, -0.05, 0.0)
        w.box("white", 0, s, -0.03, 0.03, f - 0.14, f)
    if i == 3:
        w.tube("white" if not v else "bronze", s - 0.1, -0.05, 0.03, 0, f)


def house_side(w, i, j, s, f):
    """戸建ての横と裏。小さな窓・換気口・給湯器"""
    v, up = j // 2, j % 2
    fr = "bronze" if v else "alu"
    holes = []
    if (i + v) % 2 == 0:
        holes = [(0.55, 1.28, 1.2 if up else 1.25, 2.1)] if (i + up) % 4 != 1 else [(0.35, 1.5, 1.05, 2.05)]
    z = 0 if up else 0.42
    w.fill("siding", 0, s, z, f, holes)
    if not up:
        w.box("concdark", 0, s, 0.03, 0.25, 0, 0.42)
    for h in holes:
        w.window(*h, deep=0.04, panes=2 if h[1] - h[0] > 0.9 else 1, frame=fr, glass="glass" if (i + j) % 3 else "frost")
        w.box(fr, h[0] - 0.05, h[1] + 0.05, -0.08, 0.02, h[3] + 0.04, h[3] + 0.08)
    if i == 1:
        w.box("alu", 0.85, 1.0, -0.06, 0.02, 2.2, 2.35)
        if not up:
            w.box("ac", 0.4, 0.85, -0.22, 0.02, 0.95, 1.6)
            w.tube("steel", 0.55, -0.1, 0.02, 0.0, 0.95)
    if i == 3 and not up:
        w.ac(0.7, -0.30, 0.0)
    if i == 2:
        w.tube("white" if not v else "bronze", 0.05, -0.05, 0.03, 0, f)
    if up:
        w.box("white", 0, s, -0.03, 0.03, f - 0.14, f)


def blank(w, i, j, s, f):
    """窓のほとんど無い塗り壁（マンションの妻側など）"""
    w.box("paintconc", 0, s, 0, 0.2, 0, f)
    w.box("concdark", 0, s, -0.002, 0.02, f - 0.018, f)
    if i == 1:
        w.tube("paintconc", 0.4, -0.06, 0.05, 0, f)
        w.box("steel", 0.33, 0.47, -0.03, 0.02, 1.4, 1.44)
    if i == 3 and j % 2:
        w.box("steel", 0.4, 0.55, -0.05, 0.02, 2.2, 2.35)
    if i == 2 and j == 2:
        w.box("steel", 1.3, 1.6, -0.03, 0.02, 0.5, 0.75)


def tile_blank(w, i, j, s, f):
    """窓の無いタイル壁（大学の妻側）。階ごとの目地と、ところどころの小窓"""
    holes = [(s / 2 - 0.4, s / 2 + 0.4, 1.0, 2.5)] if i == 1 else []
    w.fill("tile", 0, s, 0, f, holes)
    for h in holes:
        w.window(*h, deep=0.16, panes=1, frame="bronze")
    w.box("concdark", 0, s, -0.002, 0.2, f - 0.03, f - 0.005)
    if i % 2 == 0:
        w.box("concdark", -0.012, 0.012, -0.002, 0.2, 0, f)
    if i == 3:
        w.tube("bronze", s - 0.3, -0.07, 0.05, 0, f)


def metal(w, i, j, s, f):
    """倉庫・体育館の波板。3 段目に高窓"""
    n = 18
    p = s / n
    hi = j == 2
    for k in range(n):
        for a, b in ((0, 0.95), (2.35, f)) if hi else ((0, f),):
            w.box("metalwall", k * p, k * p + p * 0.55, -0.05, 0.05, a, b)
            w.box("metalwall", k * p + p * 0.55, (k + 1) * p, 0.0, 0.05, a, b)
    if hi:
        w.window(0, s, 0.95, 2.35, deep=0.08, panes=3, frame="alu", sill=True)
    if j == 0:
        w.box("concdark", 0, s, -0.02, 0.1, 0, 0.5)
    w.box("metalwall", 0, s, -0.06, 0.02, f - 0.03, f + 0.03)


def ground(w, i, j, s, f):
    """1 階だけの柄。0 段目 = 店先、1 段目 = シャッター、2 段目 = 大学の入口とピロティ、3 段目 = マンションの入口"""
    if j == 0:
        w.box("dark", 0, s, 0.9, 1.0, 0, f)
        w.box("sign", 0, s, -0.22, 0.2, f - 0.95, f - 0.12)
        w.box("alu", 0, s, -0.26, 0.2, f - 0.12, f)
        w.box("red" if i == 1 else "spandrel" if i == 2 else "sign", 0.15, s - 0.15, -0.235, -0.2, f - 0.85, f - 0.22)
        w.window(0.08, s - 0.08, 0.06, f - 0.95, deep=0.10, panes=3, frame="alu", slide=False, sill=False)
        w.box("conc", -0.1, 0.1, -0.02, 0.2, 0, f - 0.95)
    elif j == 1:
        w.box("wall", 0, s, 0, 0.2, 2.75, f)
        w.box("wall", -0.2, 0.2, 0, 0.3, 0, f)
        if i % 2 == 0:
            for k in range(27):
                w.box("shutter", 0.2, s - 0.2, 0.10 + (k % 2) * 0.012, 0.2, k * 0.1, k * 0.1 + 0.1)
        else:
            w.window(0.2, s - 0.2, 0.06, 2.75, deep=0.12, panes=3, frame="alu", slide=False, sill=False)
        w.box("alu", 0, s, -0.5 if i % 2 else -0.05, 0.1, 2.75, 2.87)
    elif j == 2:
        w.box("conc", 0, s, -0.10, 1.7, f - 0.55, f)
        w.box("conc", -0.35, 0.35, 0.0, 0.7, 0, f)
        w.box("floor", 0, s, 0.0, 1.7, -0.01, 0.03)
        if i in (1, 2):
            w.window(0.35, s - 0.35, 0.05, f - 0.55, y=1.2, deep=0.1, panes=3, frame="bronze", transom=0.7, slide=False, sill=False)
        else:
            w.fill("tile", 0, s, 0, f - 0.5, [(0.8, s - 0.8, 0.9, 2.5)], y=1.3)
            w.window(0.8, s - 0.8, 0.9, 2.5, y=1.3, frame="bronze")
    else:
        w.fill("wall", 0, s, 0, f, [(0.35, s - 0.35, 0.05, 2.5)] if i in (0, 2) else [(0.6, 1.5, 1.3, 2.2), (1.9, 2.8, 1.3, 2.2)])
        if i in (0, 2):
            w.box("dark", 0.35, s - 0.35, 1.5, 1.6, 0, 2.5)
            w.box("floor", 0.35, s - 0.35, 0, 1.6, -0.01, 0.05)
            w.window(0.35, s - 0.35, 0.05, 2.5, y=0.75, deep=0.1, panes=2, frame="bronze", slide=False, sill=False)
            w.box("conc", 0.1, s - 0.1, -0.28, 0.2, 2.55, 2.72)
        else:
            w.window(0.6, 1.5, 1.3, 2.2, panes=1, glass="frost")
            w.window(1.9, 2.8, 1.3, 2.2, panes=1, glass="frost")
        w.box("concdark", 0, s, -0.02, 0.1, 0, 0.12)


def parking(w, i, j, s, f):
    """立体駐車場。開いた床と腰壁"""
    w.box("dark", 0, s, 1.55, 1.65, 0, f)
    w.box("conc", 0, s, 0.0, 1.6, f - 0.35, f)
    w.box("concdark", 0, s, 0.0, 1.6, -0.02, 0.03)
    w.box("paintconc", 0, s, -0.02, 0.12, -0.2, 0.10)
    if i % 2 == 0:
        w.box("conc", -0.3, 0.3, 0.13, 0.8, 0, f)
    if w.r.random() < 0.7:
        x = 0.6 + w.r.random() * 1.6
        m = w.r.choice(["white", "bronze", "alu", "steel"])
        w.box(m, x, x + 1.7, 0.9, 1.5, 0.35, 0.95)
        w.box("spandrel", x + 0.15, x + 1.55, 1.0, 1.5, 0.95, 1.45)


def equip(w, i, j, s, f):
    """屋上の機械。1 マス = 1 台ぶんの面（室外機・ルーバー・水槽・塔屋の扉）"""
    if j == 0:
        w.box("ac", 0.0, s, 0.0, 0.1, 0.0, f)
        r = min(s, f) * 0.20
        for a in (0.27 * s, 0.73 * s):
            z = f * 0.62
            w.tube("steel", a, z, r, -0.03, 0.05, "y", 32)
            w.tube("dark", a, z, r * 0.93, -0.032, 0.05, "y", 32)
            # 羽根と、その前の金網
            for k in range(3):
                w.box("steel", a - r * 0.12 + (k - 1) * r * 0.45, a + r * 0.12 + (k - 1) * r * 0.45, -0.034, 0.0, z - r * (0.75 - 0.2 * abs(k - 1)), z + r * (0.75 - 0.2 * abs(k - 1)))
            for k in range(9):
                d = (k - 4) / 4.5 * r
                e = math.sqrt(max(0.0, r * r * 0.86 - d * d))
                w.box("ac", a - e, a + e, -0.05, -0.04, z + d - r * 0.022, z + d + r * 0.022)
            w.tube("ac", a, z, r * 0.22, -0.055, 0.05, "y", 20)
        for k in range(5):
            w.box("steel", 0.1 * s, 0.9 * s, -0.006, 0.05, f * (0.10 + k * 0.045), f * (0.12 + k * 0.045))
        w.box("steel", -0.02 * s, 0.02 * s, -0.01, 0.05, 0, f)
        w.box("steel", 0, s, -0.02, 0.05, 0, 0.05 * f)
    elif j == 1:
        w.box("dark", 0, s, 0.12, 0.2, 0, f)
        for k in range(20):
            w.box("alu", 0, s, 0.0, 0.08, (k + 0.15) * f / 20, (k + 0.75) * f / 20)
        w.box("alu", -0.04, 0.04, -0.02, 0.1, 0, f)
    elif j == 2:
        w.box("white", 0, s, 0.05, 0.1, 0, f)
        for a in range(2):
            for b in range(2):
                w.box("white", (a + 0.06) * s / 2, (a + 0.94) * s / 2, 0.0, 0.06, (b + 0.06) * f / 2, (b + 0.94) * f / 2)
                w.box("white", (a + 0.2) * s / 2, (a + 0.8) * s / 2, -0.05, 0.02, (b + 0.2) * f / 2, (b + 0.8) * f / 2)
    else:
        w.box("paintconc", 0, s, 0, 0.1, 0, f)
        if i == 1:
            w.box("doorgray", s * 0.3, s * 0.3 + 0.9, -0.03, 0.05, 0.05, 2.1)
            w.box("conc", s * 0.2, s * 0.3 + 1.2, -0.3, 0.1, 2.2, 2.32)
        if i == 3:
            for k in range(8):
                w.box("alu", 0.8, 2.0, -0.02, 0.05, 1.2 + k * 0.1, 1.26 + k * 0.1)


# 手すりと腰壁の下端・上端 [m] と、面をふさぐ割合（1 = 腰壁）。facade.ts の FRONTS と同じ。低設定の絵にだけ描き込む
FRONTS = {
    "uni_balcony": (0.18, 1.15, 0.25),
    "apt_rail": (0.16, 1.16, 0.25),
    "apato": (0.10, 1.15, 0.25),
    "apt_solid": (0.08, 1.15, 1.0),
    "apt_corridor": (0.08, 1.20, 1.0),
    "parking": (0.08, 0.95, 1.0),
}

LAYERS = [
    {"name": "uni_band", "span": 3.6, "floor": 3.8, "cell": uni_band},
    {"name": "uni_punch", "span": 3.4, "floor": 3.8, "cell": uni_punch},
    {"name": "uni_conc", "span": 3.6, "floor": 3.8, "cell": uni_conc},
    {"name": "uni_balcony", "span": 3.6, "floor": 3.8, "cell": uni_balcony},
    {"name": "lab_white", "span": 3.6, "floor": 4.0, "cell": lab_white},
    {"name": "hospital", "span": 3.6, "floor": 3.9, "cell": hospital},
    {"name": "office_grid", "span": 3.2, "floor": 3.7, "cell": office_grid},
    {"name": "curtain", "span": 3.0, "floor": 3.8, "cell": curtain},
    {"name": "apt_solid", "span": 6.0, "floor": 2.9, "cell": apt_solid},
    {"name": "apt_rail", "span": 6.0, "floor": 2.9, "cell": apt_rail},
    {"name": "apt_corridor", "span": 6.0, "floor": 2.9, "cell": apt_corridor},
    {"name": "dorm", "span": 2.8, "floor": 2.9, "cell": dorm},
    {"name": "apato", "span": 3.64, "floor": 2.8, "cell": apato},
    {"name": "house_south", "span": 1.82, "floor": 2.8, "cell": house_south},
    {"name": "house_side", "span": 1.82, "floor": 2.8, "cell": house_side},
    {"name": "blank", "span": 3.0, "floor": 2.9, "cell": blank},
    {"name": "tile_blank", "span": 3.6, "floor": 3.8, "cell": tile_blank},
    {"name": "metal", "span": 4.0, "floor": 3.2, "cell": metal},
    {"name": "ground", "span": 3.6, "floor": 3.8, "cell": ground},
    {"name": "parking", "span": 5.0, "floor": 3.0, "cell": parking},
    {"name": "equip", "span": 3.0, "floor": 3.0, "cell": equip},
]
