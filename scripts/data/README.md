# 地図・見た目・音のデータの作り直し方

`public/data` の画像や立体モデルと `public/audio` の音はここにある道具で作った。ゲームを動かすだけなら、作り直す必要はない。

- 使い方と出力の形式は、それぞれのファイルの先頭に書いてある
- 取ってきた元のデータは `.cache/`（リポジトリには入れない）に置き、2 回目からはそれを使う
- **標高データと、それをもとに計算したデータ（傾き・陰影など）は、リポジトリに入れない。** 標高データは測量法の基本測量成果なので、加工したデータは配らない。遊ぶときに、ブラウザが国土地理院から直接読み込む（`src/world/dem.ts`）
- 2026 年 9 月 23 日 14 時 45 分の太陽の向きを、地面の影と木の絵にあらかじめ反映してある。向きを変えるときは `src/main.ts` を直し、地面の影と木の絵も作り直す

## 要る物

- Python 3.12 と numpy・scipy・opencv-python・pillow・numba・shapely・OpenEXR
- Node.js（はじめに `cd scripts/data && npm i`）
- [KTX-Software](https://github.com/KhronosGroup/KTX-Software) の `ktx` コマンド（画像を GPU 用に圧縮する）
- ffmpeg（音を作り直すときだけ）
- Blender 4.2 と [gltfpack](https://github.com/zeux/meshoptimizer)（外壁・木・乗り物を作り直すときだけ）

## 地図のデータ

表の下の行にあるデータは、上の行にあるデータを使って作る。作り直したら、右の欄にあるデータも順に作り直す。

| 作る物（`public/data` の中） | 道具 | 続けて作り直す物 |
| --- | --- | --- |
| `world.json` の範囲・森・水域・建物の名前 | `../fetch-data.py` | 建物、木、影、道 |
| `world.json` の建物の形と高さ | `plateau.mjs` → `build-buildings.py` | 地面の写真、屋根、木、影、道、まわりの街 |
| `ground/` の写真 | `build-ground.py` | 屋根、木 |
| `buildings/roofs.bin`・`shapes.bin`（屋根） | `facade/roofs.py` | （なし。`world.json` の建物と同じ順に並んでいるので、建物を作り直したら屋根も必ず作り直す） |
| `trees.bin`（木の位置と大きさ） | `build-trees.py` | 影、道、まわりの街 |
| `ground/light.ktx2`・`light-low.jpg`（影とすき間の暗さ） | `bake-light.py` | （なし） |
| `streets.json`・`roads.json`（車・街灯・電柱・道の白線・駐車場） | `build-streets.py`（`build-roads.py` も続けて動く） | （なし） |
| `outskirts.bin`（まわりの街と木立） | `plateau-outer.mjs` → `build-outskirts.py` | （なし） |

## 見た目の素材

| 作る物（`public/data` の中） | 道具 |
| --- | --- |
| `buildings/facade-*`（外壁） | `facade/bake.py` → `facade/pack.py`。壁の種類は `facade/layers.py` |
| `trees/`（木の絵と、近くで使う木の立体モデル） | `trees/bake.py` と `trees/mesh.py` → `trees/atlas.py` |
| `outskirts-trees.ktx2`（遠くの木立の絵） | `build-outskirts-trees.py`（`trees/atlas.py` の処理の途中でできる絵を使う） |
| `ground/detail.ktx2`（草・土・舗装の細かい模様） | `build-ground-detail.py` |
| `field/`（飛行場・水面・煙・爆発・平面に描いた雲） | `field/textures.py`、`field/puff.py` |
| `vehicle/`（乗り物） | `vehicle/build.sh`。形は `vehicle/models.py`、塗りは `vehicle/paint.py` |
| `trees/sky-half.ktx2`、`ground/` の `light-half`・`mid-half`・`mountain-half`、`field/*-half.ktx2`（「中」で読み込む、縦と横の長さが半分の画像） | `half.py`。元の画像を作り直したら、`half.py` も実行する |

「低」でだけ使う `near.jpg`・`far.jpg`・`trees/lite.webp` には、前の版の道具で作った物を使い続けている。今の道具では作り直せない。

乗り物は、データを作らずコードだけでも足せる（`src/render/vehicleMesh.ts` の `make`）。

## 音

`public/audio/*.mp3` は、元の録音から使う所だけを `sound/build.py` で切り出したもの。区切りの位置は `src/audio/sounds.json` に書き出される。元の録音は `.cache/sound/raw` に置く。

| 音 | 元の録音 |
| --- | --- |
| 飛行音・風・効果音・楽器・動物の声 | AI（OpenAI の Sound）で作った。AI に渡した注文は `sound/orders.json` |
| チェロ | [VSCO 2 Community Edition](https://github.com/sgossner/VSCO-2-CE) の Cello Section（CC0） |
| 「よーい」「スタート！」 | [VOICEVOX Nemo](https://voicevox.hiroshiba.jp/nemo/) の女声6 |

同じ注文でも、同じ音にはならない。録音を替えたら、`sound/build.py` に書いてある区間（秒）も直す。

音を足す手順：

1. 録音を `.cache/sound/raw` に置き、`sound/build.py` の `LOOPS`（鳴らし続ける音）か `HITS`（1 回ずつ鳴らす音）に使う区間を書いてから、`sound/build.py` を実行する
2. 飛行音は `src/audio/engines.ts` の `ENGINES`、楽器は `src/audio/player.ts` の `INSTRUMENTS`、効果音は `src/audio/sound.ts` の `EFFECTS` に足す

## 出典

- 航空写真: 国土地理院の年度別空中写真（2008 年度）と全国最新写真（シームレス）。もや・影・継ぎ目を取り除き、色を直して使っている
- 建物の形: [3D都市モデル（Project PLATEAU）つくば市（2023年度）](https://www.geospatial.jp/ckan/dataset/plateau-08220-tsukuba-shi-2023)（国土交通省）
- 建物の名前と種類・一部の形・道・森・水域・送電線: © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors（ODbL 1.0）

次の素材は、どれも CC0（出典を書かなくても使える）。

| 使った所 | 素材 |
| --- | --- |
| 地面の細かい模様 | ambientCG [Grass004](https://ambientcg.com/view?id=Grass004)・[Ground037](https://ambientcg.com/view?id=Ground037)・[Asphalt012](https://ambientcg.com/view?id=Asphalt012) |
| 木の葉と小枝 | Poly Haven [tree_small_02](https://polyhaven.com/a/tree_small_02)・[island_tree_01](https://polyhaven.com/a/island_tree_01)・[fir_tree_01](https://polyhaven.com/a/fir_tree_01)・[pine_tree_01](https://polyhaven.com/a/pine_tree_01) |
| 滑走路と草地 | Poly Haven [asphalt_04](https://polyhaven.com/a/asphalt_04)・[aerial_asphalt_01](https://polyhaven.com/a/aerial_asphalt_01)・[grass_ground](https://polyhaven.com/a/grass_ground)・[aerial_grass_rock](https://polyhaven.com/a/aerial_grass_rock) |
