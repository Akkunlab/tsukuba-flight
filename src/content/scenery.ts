import type { SceneryDef } from './types';

// 景色の要素。kind は world/scenery.ts のビルダー名。
export const SCENERY: SceneryDef[] = [
  { id: 'label-library', name: '中央図書館', kind: 'label', params: { x: -59, z: -347, y: 45, text: '中央図書館' } },
  { id: 'label-hall', name: '大学会館', kind: 'label', params: { x: -8, z: 61, y: 40, text: '大学会館' } },
  { id: 'label-hospital', name: '附属病院', kind: 'label', params: { x: -83, z: 1436, y: 75, text: '附属病院' } },
  { id: 'label-tdome', name: 'T-Dome', kind: 'label', params: { x: 321, z: 192, y: 40, text: 'T-Dome' } },
  { id: 'label-kasuga', name: '春日エリア', kind: 'label', params: { x: 400, z: 2200, y: 45, text: '春日エリア' } },
  { id: 'label-center', name: 'つくばセンター', kind: 'label', params: { x: 931, z: 2616, y: 60, text: 'つくばセンター' } },
  { id: 'label-gsi', name: '地図と測量の科学館', kind: 'label', params: { x: -1474, z: 225, y: 40, text: '地図と測量の科学館' } },
  { id: 'label-ichinoya', name: '一の矢', kind: 'label', params: { x: -380, z: -1420, y: 40, text: '一の矢学生宿舎' } },
  { id: 'label-tsukubasan', name: '筑波山', kind: 'label', params: { x: 420, z: -13250, y: 950, text: '筑波山', scale: 12 } },
  { id: 'windsock', name: '吹き流し', kind: 'windsock', params: { x: 100, z: -800 } },
  { id: 'beacons-north', name: '誘導灯', kind: 'beacons', params: { x: 50, z: -1400, dz: -120, count: 12 } },
  { id: 'windsock-center', name: '吹き流し（つくばセンター）', kind: 'windsock', params: { x: 880, z: 2560 } },
  { id: 'markers-runway', name: '距離標識', kind: 'markers', params: { x: -20, z: -800, dz: -250, count: 3 } },
  { id: 'birds-kasuga', name: '渡り鳥（春日）', kind: 'birds', params: { x: 300, z: 1900, radius: 450, alt: 95, count: 7, seed: 3 } },
  { id: 'birds-campus', name: '渡り鳥（キャンパス）', kind: 'birds', params: { x: -150, z: -700, radius: 600, alt: 120, count: 5, seed: 11, speed: 0.04 } },
  { id: 'balloons-tdome', name: '熱気球（T-Dome）', kind: 'balloons', params: { x: 500, z: 400, spread: 500, alt: 140, count: 3, seed: 5 } },
  { id: 'kites-campus', name: '凧（キャンパス）', kind: 'kites', params: { x: -300, z: -150, alt: 70, count: 3, seed: 9 } },
  { id: 'lanterns-center', name: '空の灯り（つくばセンター）', kind: 'lanterns', params: { x: 800, z: 2300, spread: 350, count: 18, rise: 130, seed: 21 } },
  { id: 'pennants-approach', name: '旗の列（滑走路の手前）', kind: 'pennants', params: { x: 160, z: -250, dz: -100, count: 8 } },
  { id: 'guidelights-approach', name: '道しるべの灯り', kind: 'guidelights', params: { x: 130, z: -300, dz: -60, count: 14 } },
  { id: 'clouds', name: '雲', kind: 'clouds', params: { count: 40, seed: 7 } },
];
