<div align="center">

# TSUKUBA FLIGHT ／ つくばフライト

**筑波大学の空を、好きな乗り物と好きな音で。遊ばれるほど変わっていくフライトゲーム。**

![タイトル画面。筑波大学のキャンパスと筑波山](docs/images/hero.jpg)

**[▶ ブラウザで遊ぶ](https://tsukuba-flight.akkunlab.workers.dev)**

WebGL（three.js） ・ パソコンとスマホ ・ インストール不要 ・ 筑波大学非公式

</div>

---

## どんなゲーム？

筑波大学のまわりを飛ぶゲームです。実際の地形・航空写真・3D 都市モデルをもとに、約 18,500 棟の建物と約 13 万本の木を再現しています。
小型プロペラ機から UFO まで、好きな機体に好きな燃料を積み、ハチやクラリネットを乗せて飛び立ちます。
乗せた搭乗者の音楽は、速さ・上昇・旋回に合わせてその場で変わります。

そしてこのゲームは**遊ばれるほど変わります。** 定期的に AI がみんなのプレイ記録（数値だけ）を読み、新しい乗り物や音、景色を足して次の世代へ進めます。

<table>
<tr>
<td width="50%"><img src="docs/images/flight.jpg" alt="キャンパスの上空を飛ぶ小型プロペラ機と計器"><br><sub>現在地・状態・方位・風、次のリングへの矢印を出す計器</sub></td>
<td width="50%"><img src="docs/images/crash.jpg" alt="建物に突っ込んで爆発するロケットママチャリ"><br><sub>建物・森・地面にぶつかると墜落。燃料が切れたら操縦不能で落ちる</sub></td>
</tr>
<tr>
<td width="50%"><img src="docs/images/hangar.jpg" alt="格納庫で UFO を選んでいるところ"><br><sub>格納庫。選んだ機体が目の前を旋回し、色や軌跡の変更がすぐ見える</sub></td>
<td width="50%"><img src="docs/images/replay.jpg" alt="飛んだ道すじとリプレイ"><br><sub>終わると、飛んだ道すじとリプレイ。墜落の瞬間はスローで</sub></td>
</tr>
</table>

## ミッション

| ミッション | 目的 |
| --- | --- |
| **筑波大一周ツアー** | 一の矢から春日まで、名所に浮かぶ 8 つのリングを順にくぐって着陸する |
| **風船割り** | 4 分以内に、キャンパスの上に浮かぶ赤い風船をできるだけ多く割る |

## 機体

| 機体 | 最高速度 | ひとこと |
| --- | ---: | --- |
| 小型プロペラ機 | 252 km/h | 素直で扱いやすい。滑走路から飛ぶ |
| ロケットママチャリ | 378 km/h | 荷台にロケット、段ボールの翼 |
| UFO | 432 km/h | 止まるも曲がるも一瞬 |
| 観測ロケット | 576 km/h | 真上に打ち上がる。燃費は最悪 |
| 空撮ドローン | 90 km/h | 小回りの王様 |
| 紙飛行機 | 115 km/h | 巨大な紙飛行機。ふわふわ |
| 空飛ぶこたつ | 108 km/h | みかん付き |

燃料は航空ガソリン・学食の天ぷら油・はちみつ・納豆・研究室のコーヒー・炭酸。パワーと持ちが変わります。
搭乗者はハチの群れ・シンセ・クラリネット・ラッパ・ねこ・カエル・鐘・風鈴など。自分で音色とメロディをつくることもできます。
飛行音は機体ごとに違い、スロットル・速さ・旋回に合わせて変わります。

## 操作

<img src="docs/images/mobile.jpg" alt="スマホの格納庫" width="220" align="right">

| 操作 | パソコン | スマホ |
| --- | --- | --- |
| 操縦 | ↑ ↓ ← → | 画面の左側をドラッグ |
| スロットル | W ／ S | 右のバー |
| カメラ | C | 右上のボタン |
| 一時停止 | P ／ Esc | 右上のボタン |

「よーい、スタート！」のあとは、何もしなくても飛び立ちます。ゲームパッドにも対応しています。

<br clear="right">

## グラフィック

格納庫の「設定」で 4 段階から選べます。初期設定は、パソコンなら「高」、スマホなら「中」です。

| 段階 | 見え方 | 向いている環境 |
| --- | --- | --- |
| **最高** | 「高」と同じ物を、より細かく、より遠くまで描く | ゲーム用の GPU があるパソコン |
| **高** | 立体的な雲、奥行きのある外壁、窓の奥の部屋、近くの木の葉、とまっている車まで描く | ふつうのパソコン |
| **中** | 雲・外壁・木の描き方を簡単にして、空気のかすみ・影・水面の映り込みは残す | スマホ、ノートパソコン |
| **低** | あらかじめ影を描き込んだ写真で立体感を出す | 古いパソコン |

はじめて遊ぶときの通信量は「最高」と「高」が約 100 MB、「中」が約 39 MB、「低」が約 12 MB です。

操縦の邪魔にならないよう、どの段階でも処理を軽くする工夫をしています。

- **影は先に計算しておく**：太陽の向きが変わらないので、建物と木の影や建物のきわの暗がりをあらかじめ計算して画像にしてある
- **遠い物は簡単に描く**：木は、近くでは葉の束を並べた立体にし、遠くではさまざまな角度から描いておいた絵に切り替える。建物や車も、離れるほど簡単な形にする
- **まとめて描く**：同じ形の物は、1 回の命令でまとめて描く
- **画像は圧縮したまま使う**：GPU がそのまま読める形式（KTX2）で保存し、カメラに近い所から順に、より細かい画像に差し替える
- **重いときは自動で軽くする**：描画の遅れが続いたら解像度を少しずつ下げ、余裕ができたら元に戻す

## 遊ばれるほど変わる仕組み

```mermaid
flowchart LR
  P[遊ぶ人] -- 匿名のプレイ記録 --> D[(Cloudflare D1)]
  D -- 数値だけの集計 --> A[AI（Claude Code の定期実行）]
  A -- 1 世代ぶん実装 --> B[evolve/* ブランチ]
  B -- テストが通れば --> M[main に取り込んで公開]
  M --> P
```

AI は 1 日 1 回、[docs/EVOLUTION.md](docs/EVOLUTION.md) に沿って 1 つ変更を加えます。AI に渡すのは数値の集計だけで、プレイヤーが入力した文字は渡しません。

## 技術

three.js（WebGL）・TypeScript・Web Audio・Cloudflare Workers ＋ D1・Vite・Vitest・Playwright

```sh
npm ci
npm run local      # http://localhost:8787 で起動
npm test           # 型チェック・ユニットテスト・ビルド
npm run test:e2e   # ブラウザでの通しテスト
```

## 集めるデータ

ゲームの改善のため、選んだ機体などの設定・飛び方・結果を数値で記録します。ブラウザごとのランダムな ID で記録し、個人情報は集めません。

## 出典・ライセンス

- コード：[MIT](LICENSE)
- 標高・航空写真：[国土地理院](https://maps.gsi.go.jp/development/ichiran.html)のタイルを加工して作成（[利用規約](https://www.gsi.go.jp/kikakuchousei/kikakuchousei40182.html)）
- 建物の形：[3D都市モデル（Project PLATEAU）つくば市（2023年度）](https://www.geospatial.jp/ckan/dataset/plateau-08220-tsukuba-shi-2023)（国土交通省）を加工して作成
- 建物の名前と一部の形・道・森・水域：© [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors（[ODbL](https://opendatacommons.org/licenses/odbl/1-0/)）
- 木・草・舗装の素材：[Poly Haven](https://polyhaven.com)・[ambientCG](https://ambientcg.com)（CC0。使った素材の一覧は [scripts/data/README.md](scripts/data/README.md)）
- 雲のテクスチャ：[three-geospatial](https://github.com/takram-design-engineering/three-geospatial)（MIT）
- 飛行音・風・効果音・楽器の音：AI（OpenAI の Sound）で作成。チェロは [VSCO 2 Community Edition](https://github.com/sgossner/VSCO-2-CE)（CC0）、掛け声は [VOICEVOX Nemo](https://voicevox.hiroshiba.jp/nemo/)
- 圧縮した画像（KTX2）の変換器：[Basis Universal](https://github.com/BinomialLLC/basis_universal) v1.50 © Binomial LLC（Apache License 2.0）。変換器に含まれる Zstandard は © Facebook, Inc.（BSD）。条文は [public/basis/](public/basis/)

筑波大学とは関係のない非公式のファンゲームです。滑走路と発射台は架空のものです。
