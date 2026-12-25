// グラフィック設定の 4 段階。重さに関わる数字は、ここだけに書く。

export const QUALITIES = ['low', 'medium', 'high', 'ultra'] as const;
export type Quality = (typeof QUALITIES)[number];
export const isQuality = (q: unknown): q is Quality => (QUALITIES as readonly unknown[]).includes(q);
export const QUALITY_LABEL: Record<Quality, string> = { low: '低', medium: '中', high: '高', ultra: '最高' };

export interface QualitySpec {
  /** 仕上げ。basic = 空と霧だけ、atmosphere = 大気の散乱、full = 立体の雲と AO まで */
  look: 'basic' | 'atmosphere' | 'full';
  /** 画面の画素に対する描画の細かさ（文字や計器は HTML なので常にくっきり） */
  renderScale: number;
  maxRatio: number;
  /** 輪郭をなめらかにする重ね描きの数（0 は使わない） */
  msaa: 0 | 2 | 4;
  /** 影の地図の画素数（0 は使わない）。staticMap = 動かない物（最初に 1 回だけ描く）、closeMap = 近くの細かい影（カメラが動いた分だけ描き直す）、dynamicMap = 乗り物など（毎フレーム） */
  shadow: { staticMap: number; closeMap: number; dynamicMap: number };
  /** 地面の写真。lite = 1 枚の軽い写真、tiles = 分割した細かい写真を順に読む */
  ground: { photo: 'lite' | 'half' | 'tiles'; detail: boolean };
  /** relief = 壁の凹凸をたどる歩数（0 は平らで、窓の中の部屋も描かない）、fittings = 屋上の機械・軒先などの細かい部品を描く範囲 [m] */
  buildings: { facade: 'flat' | 'pbr'; relief: number; fittings: number };
  /** 木。meshRadius = 立体の木を置く範囲 [m]（0 は板の絵だけ）、clumpAt = これより遠い林は数本をまとめた絵にする [m] */
  trees: { max: number; meshRadius: number; clumpAt: number };
  /** 走る車・街灯・電柱。radius は描く範囲 [m]（0 は鉄塔だけ）、cars は車の多さ */
  streets: { radius: number; cars: number };
  /** 道。reach は舗装と白線、parked はとまっている車を描く範囲 [m]（0 は描かない） */
  roads: { reach: number; parked: number };
  /** 近景の外に並べる建物と木の割合（0 は描かない） */
  outskirts: { buildings: number; trees: number };
  vehicle: 'simple' | 'full';
  /** 板の雲の数（立体の雲を使うときは 0） */
  clouds: number;
}

export const QUALITY: Record<Quality, QualitySpec> = {
  low: {
    look: 'basic', renderScale: 0.8, maxRatio: 1, msaa: 0,
    shadow: { staticMap: 0, closeMap: 0, dynamicMap: 0 },
    ground: { photo: 'lite', detail: false },
    buildings: { facade: 'flat', relief: 0, fittings: 0 },
    trees: { max: 12000, meshRadius: 0, clumpAt: 0 },
    streets: { radius: 0, cars: 0 },
    roads: { reach: 0, parked: 0 },
    outskirts: { buildings: 0, trees: 0 },
    vehicle: 'simple', clouds: 15,
  },
  medium: {
    look: 'atmosphere', renderScale: 1, maxRatio: 1, msaa: 0,
    shadow: { staticMap: 4096, closeMap: 0, dynamicMap: 512 },
    ground: { photo: 'half', detail: true },
    buildings: { facade: 'pbr', relief: 0, fittings: 280 },
    trees: { max: 200000, meshRadius: 35, clumpAt: 700 },
    streets: { radius: 900, cars: 0.35 },
    roads: { reach: 1400, parked: 0 },
    outskirts: { buildings: 0.2, trees: 0.18 },
    vehicle: 'full', clouds: 30,
  },
  high: {
    look: 'full', renderScale: 1, maxRatio: 1.25, msaa: 0,
    shadow: { staticMap: 4096, closeMap: 2048, dynamicMap: 1024 },
    ground: { photo: 'tiles', detail: true },
    buildings: { facade: 'pbr', relief: 10, fittings: 420 },
    trees: { max: 200000, meshRadius: 88, clumpAt: 900 },
    streets: { radius: 1300, cars: 0.7 },
    roads: { reach: 1700, parked: 500 },
    outskirts: { buildings: 0.9, trees: 0.6 },
    vehicle: 'full', clouds: 0,
  },
  ultra: {
    look: 'full', renderScale: 1, maxRatio: 1.5, msaa: 4,
    shadow: { staticMap: 8192, closeMap: 4096, dynamicMap: 2048 },
    ground: { photo: 'tiles', detail: true },
    buildings: { facade: 'pbr', relief: 22, fittings: 650 },
    trees: { max: 200000, meshRadius: 160, clumpAt: 1300 },
    streets: { radius: 1800, cars: 1 },
    roads: { reach: 2400, parked: 900 },
    outskirts: { buildings: 1, trees: 1 },
    vehicle: 'full', clouds: 0,
  },
};
