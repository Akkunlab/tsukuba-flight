"""「中」の段で読む、縦横が半分の画像を作る。

使い方: python3 half.py

KTX2 には、縮めた画像が何段も入っている。いちばん大きい段を抜くだけなので、画質は変わらず、通信量は 1/3 ほどになる。
元の画像を作り直したら、このスクリプトも実行する。
"""
import os
import struct

DATA = os.path.join(os.path.dirname(os.path.abspath(__file__)), "../../public/data")
FILES = ["trees/sky", "ground/light", "ground/mid", "ground/mountain", "field/grass", "field/macro", "field/asphalt"]


def drop_top(src: bytes) -> bytes:
    head = list(struct.unpack_from("<9I", src, 12))
    vk, type_size, width, height, depth, layers, faces, levels, scheme = head
    dfd_at, dfd_len, kvd_at, kvd_len, sgd_at, sgd_len = struct.unpack_from("<4I2Q", src, 48)
    index = [struct.unpack_from("<3Q", src, 80 + 24 * i) for i in range(levels)][1:]
    dfd, kvd, sgd = src[dfd_at:dfd_at + dfd_len], src[kvd_at:kvd_at + kvd_len], src[sgd_at:sgd_at + sgd_len]
    if scheme == 1:  # Basis LZ は、画像 1 枚ごとの説明（20 バイト）が大きい段から順に並ぶ
        sgd = sgd[:20] + sgd[20 + 20 * max(1, layers) * faces:]
    out = bytearray(80 + 24 * len(index))

    def put(data: bytes, align: int) -> int:
        out.extend(b"\0" * (-len(out) % align))
        at = len(out)
        out.extend(data)
        return at

    dfd_at, kvd_at = put(dfd, 4), put(kvd, 4)
    sgd_at = put(sgd, 8) if sgd else 0
    moved = [None] * len(index)
    for i in reversed(range(len(index))):
        at, size, raw = index[i]
        moved[i] = (put(src[at:at + size], 1), size, raw)
    out[:12] = src[:12]
    struct.pack_into("<9I", out, 12, vk, type_size, width // 2, height // 2, depth, layers, faces, len(index), scheme)
    struct.pack_into("<4I2Q", out, 48, dfd_at, dfd_len, kvd_at, kvd_len, sgd_at, len(sgd))
    for i, level in enumerate(moved):
        struct.pack_into("<3Q", out, 80 + 24 * i, *level)
    return bytes(out)


if __name__ == "__main__":
    for name in FILES:
        with open(f"{DATA}/{name}.ktx2", "rb") as f:
            src = f.read()
        half = drop_top(src)
        with open(f"{DATA}/{name}-half.ktx2", "wb") as f:
            f.write(half)
        print(f"{name}: {len(src) / 1e6:.2f} → {len(half) / 1e6:.2f} MB")
