#!/usr/bin/env python3
"""録音を、ゲームで鳴らす音（public/audio/*.mp3）に加工する。

元の録音は .cache/sound/raw に置く（リポジトリには入れない）。頼んだ文は orders.json。
1 つの MP3 に、機体 1 つ・楽器 1 つぶんの音を並べ、区切りの位置を src/audio/sounds.json に書き出す。

  loops  鳴らし続ける音。落ち着いた区間から、つなぎ目が目立たない長さを探し、端を重ねて輪にする。
         前後に 0.15 秒ずつ余分に付けるので、ブラウザによって MP3 の頭がずれても、つなぎ目に無音が入らない
  hits   1 回ずつ鳴らす音。始まりから切り出して、大きさをそろえる
  どちらも [始まり（秒）, 長さ（秒）, 高さ（Hz。羽根の音は 1 秒の回数、高さの無い音は 1）]

使い方: python3 scripts/data/sound/build.py [--raw 元の録音の場所] [作る音の名前 …]（numpy・scipy・ffmpeg が要る）
"""
import argparse
import json
import os
import subprocess
from concurrent.futures import ProcessPoolExecutor

import numpy as np
from scipy import signal
from scipy.ndimage import maximum_filter1d

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
SR = 48000
PAD = 0.15
GAP = 0.2
FADE = 0.7

# 録音のファイル, 使う区間の始まり, 終わり, 高さ
LOOPS = {
    "engine-prop": [("eng-a/eng-prop", 0.5, 11.5, 64.8), ("eng-a/eng-prop", 16, 23.5, 77.3), ("eng-a/eng-prop", 25.5, 35.5, 78)],
    "engine-rotor": [("heli/heli-hover", 0.1, 8, 9.26), ("heli/heli-fast", 7.2, 19.8, 10.75)],
    "engine-airship": [("eng-a/eng-blimp", 2, 11.5, 137.3), ("eng-a/eng-blimp", 13, 23.5, 138.1)],
    "engine-jet": [("eng-a/eng-jet", 0.5, 7.5, 1), ("eng-a/eng-jet", 11, 21, 1), ("eng-a/eng-jet", 26.5, 33, 1)],
    "engine-rocketbike": [("eng-b/eng-rocketbike", 4.8, 9.6, 1), ("eng-b/eng-rocketbike", 12.8, 27.5, 1)],
    "engine-rocket": [("eng-b/eng-rocket", 0.5, 5, 1), ("eng-b/eng-rocket", 12, 28, 1)],
    "engine-burner": [("eng-b/eng-burner", 2, 11.8, 1), ("eng-b/eng-burner", 13, 25.5, 1)],
    "engine-hiss": [("eng-b/eng-steam", 3, 11.5, 1), ("eng-b/eng-steam", 12.5, 23, 1)],
    "engine-ufo": [("eng-c/eng-ufo", 0, 14, 1), ("eng-c/eng-ufo", 15, 26, 1)],
    "engine-multirotor": [("eng-c/eng-drone", 0, 11.5, 155.6), ("eng-c/eng-drone", 13, 20.5, 164.1)],
    "engine-fans": [("eng-c/eng-fans", 1.5, 11.5, 1), ("eng-c/eng-fans", 14, 23.5, 1)],
    "engine-pedal": [("eng-c/eng-pedal", 1, 12, 1), ("eng-c/eng-pedal", 12.5, 24, 1)],
    "engine-whoosh": [("eng-d/eng-broom", 0, 11.5, 1), ("eng-d/eng-broom", 12, 22.3, 1)],
    "engine-paper": [("eng-d/eng-paper", 5.5, 11.5, 1), ("eng-d/eng-paper", 12.6, 21, 1)],
    "engine-shimmer": [("eng-d/eng-carpet", 0.5, 12, 1), ("eng-d/eng-carpet", 12.2, 24, 1)],
    "engine-soar": [("eng-d/eng-glider", 1.5, 11.5, 1), ("eng-d/eng-glider", 13, 24, 1)],
    "wind": [("sfx-a/wind-flow", 1, 15.5, 1), ("sfx-a/wind-flow", 19, 32, 1), ("sfx-a/wind-extreme", 4, 15.5, 1)],
    "bees": [("ins-c/ins-bees", 1, 11, 320), ("ins-c/ins-bees", 12.5, 22.5, 320)],
    "frogs": [("ins-c/ins-frogs", 0.5, 13.5, 1)],
}

def notes(raw, length, *at):
    return [(raw, t, length, hz) for t, hz in at]

def cello(*names):
    return [(f"cello/susvib_{n}_v3_1", None, 4.5, hz) for n, hz in names]

# 録音のファイル, 始まり（None なら自動で探す）, 長さ, 高さ
HITS = {
    "engine-rocketbike": {"on": [("eng-b/eng-rocketbike", 9.95, 1.9, 1)]},
    "engine-rocket": {"on": [("eng-b/eng-rocket", 9.95, 2.3, 1)]},
    "engine-burner": {"on": [("eng-b/eng-burner", 11.95, 1.2, 1)], "off": [("eng-b/eng-burner", 25.85, 0.9, 1)]},
    "clarinet": {"note": notes("ins-a/ins-clarinet", 2.4, (0.125, 329.7), (7.301, 370.1), (3.764, 494.1), (10.91, 523.4), (14.555, 784.3))},
    "trumpet": {"note": notes("ins-a/ins-trumpet", 2.1, (0.024, 437.6), (3.387, 659.5), (9.943, 698.7))},
    "shakuhachi": {"note": notes("ins-a/ins-shakuhachi", 3.3, (0.129, 293.8), (4.562, 392.1), (9.058, 520.4), (13.546, 698.7))},
    "koto": {"note": notes("ins-a/ins-koto", 2.9, (0.0, 294), (6.405, 329.7), (3.205, 440.2), (9.6, 494.1), (12.805, 744.5))},
    "steelpan": {"note": notes("ins-a/ins-steelpan", 2.3, (0.023, 261.7), (5.003, 392.1), (10.001, 523.4))},
    "bell": {"note": notes("ins-b/ins-bell", 4.3, (0.035, 392), (4.5, 523.3))},
    "wind-chime": {"note": notes("ins-b/ins-furin", 1.9, (0.095, 3226), (2.07, 3226), (6.055, 3226), (10.045, 3226))},
    # 太鼓は、大きい太鼓・小さい太鼓・ふち。高さは、レシピの音程（0・+7・+12）が選ぶ音に合わせてある
    "taiko": {"note": notes("ins-b/ins-taiko", 1.4, (0.02, 82), (3.015, 82), (6.02, 82), (8.02, 123)) + notes("ins-b/ins-taiko", 0.35, (9.505, 164), (11.0, 164), (12.505, 164))},
    "music-box": {"note": notes("ins-b/ins-musicbox", 2.3, (0.105, 523.4), (2.626, 784.3), (5.274, 1048), (7.805, 1566), (10.4, 2107))},
    "cello": {"note": cello(("G1", 98), ("B1", 123.5), ("D2", 146.9), ("F2", 174.7), ("A2", 220.1), ("C3", 261.7), ("E3", 329.7), ("G3", 392.1))},
    "cat": {"note": [("ins-c/ins-cat", a, b - a + 0.08, 520) for a, b in ((0.315, 1.385), (2.3, 3.725), (4.74, 5.65), (6.855, 7.785), (9.1, 10.39), (13.79, 14.64), (15.935, 17.11))]},
    "frogs": {"note": [("ins-c/ins-frogs", a, b - a + 0.06, 140) for a, b in ((14.395, 14.66), (16.715, 17.0), (21.62, 22.405))]},
    "synth": {"note": notes("ins-d/ins-synth", 2.4, (0.0, 220.1), (3.2, 329.7), (6.404, 440.2), (9.604, 880.3))},
    "soft": {"note": notes("ins-d/ins-soft", 2.4, (0.03, 220), (3.001, 440), (6.003, 880))},
    "ocarina": {"note": notes("ins-e/ins-ocarina", 2.1, (0.1, 439.2), (3.07, 658.1)) + notes("ins-e/ins-ocarina", 1.75, (6.015, 878.5))},
    "saw": {"note": notes("ins-d/ins-saw", 2.27, (0.0, 110), (3.001, 220), (6.001, 440), (9.0, 880))},
    "noise": {"note": [("ins-d/ins-saw", 12.6, 4.8, 1)]},
    "event": {
        "click": [("sfx-b/sfx-click", 0.275, 0.12, 1), ("sfx-b/sfx-click", 1.97, 0.12, 1), ("sfx-b/sfx-click", 3.48, 0.12, 1)],
        "beep": [("sfx-b/sfx-count", 0.53, 0.5, 1)],
        "go": [("sfx-b/sfx-count", 3.525, 1.6, 1)],
        "ring": [("sfx-b/sfx-ring", 0.32, 2.4, 1), ("sfx-b/sfx-ring", 3.305, 2.4, 1), ("sfx-b/sfx-ring", 6.23, 2.7, 1)],
        "pop": [("sfx-b/sfx-pop", 0.215, 0.7, 1), ("sfx-b/sfx-pop", 2.565, 0.7, 1), ("sfx-b/sfx-pop", 4.605, 0.7, 1), ("sfx-b/sfx-pop", 6.585, 0.7, 1)],
        "warning": [("sfx-b/sfx-warning", 0.225, 1.6, 1)],
        "paved": [("sfx-b/sfx-touch", 0.315, 2.6, 1), ("sfx-b/sfx-touch", 4.305, 2.6, 1)],
        "grass": [("sfx-b/sfx-touch", 8.115, 2.4, 1)],
        "ready": [("voice/ready", None, 1, 1)],
        "start": [("voice/start", None, 1.05, 1)],
    },
    "crash": {"crash": [("sfx-a/sfx-crash-a", 0.19, 9.6, 1), ("sfx-a/sfx-crash-b", 0.245, 8.4, 1)]},
    "landed": {"landed": [("sfx-b/sfx-landed", 0.02, 5.9, 1)]},
}
# 左右に広がりのある録音。ほかは左右がほぼ同じなので、1 つにまとめて軽くする
STEREO = {"engine-rotor", "engine-rocketbike", "engine-rocket", "engine-ufo", "engine-fans", "engine-whoosh", "engine-paper", "wind", "frogs", "crash", "landed"}
# 「スタート」の合図は、カウントダウンの音と同じ高さで録れたので、完全 4 度（4/3 倍）高くする
SPEED = {("event", "go"): (4, 3)}


def read(path):
    out = subprocess.run(["ffmpeg", "-v", "error", "-i", path, "-f", "f32le", "-ac", "2", "-ar", str(SR), "-"], capture_output=True, check=True).stdout
    return np.frombuffer(out, np.float32).reshape(-1, 2).astype(np.float64)


def loudness(x, window=0.4):
    """耳の感じ方に合わせた大きさ（ITU-R BS.1770）。0.4 秒ごとの値を返す"""
    y = signal.lfilter([1.53512485958697, -2.69169618940638, 1.19839281085285], [1, -1.69065929318241, 0.73248077421585], x, axis=0)
    y = signal.lfilter([1, -2, 1], [1, -1.99004745483398, 0.99007225036621], y, axis=0) ** 2
    n = int(window * SR)
    if len(y) < n:
        y = np.vstack([y, np.zeros((n - len(y), y.shape[1]))])
    c = np.vstack([np.zeros((1, y.shape[1])), np.cumsum(y, 0)])
    i = np.arange(0, len(y) - n + 1, n // 4)
    return 10 * np.log10((c[i + n] - c[i]).sum(1) / n + 1e-12) - 0.691


def level(x, now, want, peak=0.84, most=8):
    """大きさを want にそろえる。飛び出す所は 8 dB まで抑え、それでも音割れするなら全体を小さくする"""
    top = np.abs(x).max()
    x = x * min(10 ** ((want - now) / 20), peak * 10 ** (most / 20) / (top + 1e-9))
    n = int(0.004 * SR)
    over = np.minimum(1, peak / np.maximum(maximum_filter1d(np.abs(x).max(1), 2 * n + 1, mode="wrap"), 1e-9))
    w = signal.windows.hann(2 * n + 1)
    return x * signal.fftconvolve(np.pad(over, n, mode="wrap"), w / w.sum(), "valid")[:, None]


def flatten(x, limit=12, window=1.2):
    """ゆっくりした大きさの揺れをならす"""
    w = signal.windows.hann(int(window * SR))
    e = signal.fftconvolve((x**2).sum(1), w, "same") / signal.fftconvolve(np.ones(len(x)), w, "same")
    db = 10 * np.log10(e + 1e-12)
    return x * 10 ** (np.clip(np.median(db) - db, -limit, limit) / 20)[:, None]


def similarity(seg, head):
    """head と、seg の中の同じ長さの区間が、どれだけ似ているか (-1..1)"""
    n = len(head)
    head = head - head.mean()
    c0 = np.concatenate([[0], np.cumsum(seg)])
    c1 = np.concatenate([[0], np.cumsum(seg**2)])
    var = np.maximum((c1[n:] - c1[:-n]) - (c0[n:] - c0[:-n]) ** 2 / n, 1e-12)
    return signal.fftconvolve(seg, head[::-1], "valid") / np.sqrt(var * (head**2).sum())


def loop(x, shortest=7.0, longest=10.0):
    """輪にしたとき、いちばんつなぎ目が目立たない区間を探して、端を重ねる"""
    m = x.mean(1)
    f = int(FADE * SR)
    lo = int(min(shortest, len(m) / SR * 0.68) * SR)
    e = signal.sosfiltfilt(signal.butter(2, 60, fs=SR, output="sos"), np.abs(m))[::48]
    up = np.linspace(0, 1, f)[:, None]
    best = (-9.0, x, 0.0)
    for s in np.linspace(0, max(0, len(m) - f - lo - 1), 25).astype(int) // 48 * 48:
        end = min(len(m), s + int(longest * SR) + f)
        if end - s - lo < f + 48:
            continue
        wave = similarity(m[s + lo : end], m[s : s + f])
        swell = similarity(e[(s + lo) // 48 : end // 48], e[s // 48 : (s + f) // 48])
        score = wave + np.interp(np.arange(len(wave)), np.arange(len(swell)) * 48, swell)
        k = int(np.argmax(score))
        n, r = lo + k, max(0.0, wave[k])
        y = x[s : s + n].copy()
        y[:f] = (x[s + n : s + n + f] * (1 - up) + x[s : s + f] * up) / np.sqrt(up**2 + (1 - up) ** 2 + 2 * r * up * (1 - up))
        # つなぎ目のあたりで音が小さくへこむ所は避ける
        around = np.concatenate([y[-f // 4 :], y[: f * 5 // 4]])
        w = int(0.05 * SR)
        dip = 10 * np.log10(np.add.reduceat((around**2).sum(1), np.arange(0, len(around) - w, w)).min() / w / (y**2).sum(1).mean() + 1e-9)
        total = score[k] + 0.4 * min(0, dip + 3)
        if total > best[0]:
            best = (total, y, r)
    return best[1], best[2]


def cut(x, at, length):
    """1 回ずつ鳴らす音を切り出す。余韻が急に切れないよう、終わりをゆっくり消す"""
    if at is None:
        at = np.argmax(np.abs(x).max(1) > np.abs(x).max() * 0.03) / SR
    a = max(0, int((at - 0.004) * SR))
    y = x[a : a + int(length * SR)]
    y = np.vstack([y, np.zeros((int(length * SR) - len(y), 2))])
    f = min(int(0.7 * SR), len(y) // 3)
    y[-f:] *= np.cos(np.linspace(0, np.pi / 2, f))[:, None] ** 2
    y[:96] *= np.linspace(0, 1, 96)[:, None]
    return y


def build(job):
    name, raw = job
    cache = {}

    def load(file):
        if file not in cache:
            cache[file] = read(os.path.join(raw, file + ".wav"))
        return cache[file]

    parts, info, log, t = [np.zeros((int(0.05 * SR), 2))], {}, [], 0.05

    def put(y):
        nonlocal t
        parts.extend([y, np.zeros((int(GAP * SR), 2))])
        t += len(y) / SR + GAP

    for file, a, b, hz in LOOPS.get(name, []):
        y, r = loop(flatten(load(file)[int(a * SR) : int(b * SR)]))
        y = level(y, np.mean(loudness(y)), -18)
        p = int(PAD * SR)
        info.setdefault("loops", []).append([round(t + PAD - 0.05, 4), round(len(y) / SR, 5), hz])
        log.append(f"輪 {len(y) / SR:.2f} 秒（端の似かた {r:.2f}、{np.mean(loudness(y)):.1f} LUFS）")
        put(np.concatenate([y[-p:], y, y[:p]]))
    for key, takes in HITS.get(name, {}).items():
        for file, at, length, hz in takes:
            y = cut(load(file), at, length)
            if (name, key) in SPEED:
                up, down = SPEED[name, key]
                y = signal.resample_poly(y, down, up, axis=0)
            y = level(y, loudness(y).max(), -15)
            info.setdefault("hits", {}).setdefault(key, []).append([round(t, 4), round(len(y) / SR, 4), hz])
            put(y)
    x = np.concatenate(parts)
    stereo = name in STEREO
    x = x if stereo else x.mean(1, keepdims=True)
    out = os.path.join(ROOT, "public/audio", name + ".mp3")
    enc = ["ffmpeg", "-v", "error", "-y", "-f", "f32le", "-ar", str(SR), "-ac", str(x.shape[1]), "-i", "-", "-map_metadata", "-1", "-c:a", "libmp3lame", "-b:a", "160k" if stereo else "96k", out]
    subprocess.run(enc, input=x.astype(np.float32).tobytes(), check=True)
    y = read(out)
    # 最初に音が出る時刻。読み込んだときに頭がずれていたら、これとの差で直す
    info["first"] = round(int(np.argmax(np.abs(y[:, 0]) > 0.01)) / SR, 4)
    return name, info, f"{name:18s} {t:5.1f} 秒 {os.path.getsize(out) // 1024:4d} KB  " + " / ".join(log)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--raw", default=os.path.join(ROOT, ".cache/sound/raw"))
    ap.add_argument("names", nargs="*")
    args = ap.parse_args()
    names = args.names or list(dict.fromkeys([*LOOPS, *HITS]))
    os.makedirs(os.path.join(ROOT, "public/audio"), exist_ok=True)
    index = os.path.join(ROOT, "src/audio/sounds.json")
    sounds = json.load(open(index, encoding="utf-8")) if args.names and os.path.exists(index) else {}
    with ProcessPoolExecutor() as ex:
        for name, info, log in ex.map(build, [(n, args.raw) for n in names]):
            sounds[name] = info
            print(log)
    with open(index, "w", encoding="utf-8") as f:
        f.write("{\n" + ",\n".join(f"  {json.dumps(k)}: {json.dumps(v)}" for k, v in sounds.items()) + "\n}\n")


if __name__ == "__main__":
    main()
