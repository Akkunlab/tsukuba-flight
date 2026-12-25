// 建物の壁と屋根の材質。壁は Blender で焼いた 21 種の配列テクスチャを 1 つの材質で描き、屋根は地面と同じ航空写真を貼る。
import * as THREE from 'three';
import type { BuildContext } from './part';
import type { PhotoTile } from './photoTiles';
import { loadKTX2 } from './ktx2';

/** 壁の種類。並び順は scripts/data/facade/layers.py と同じ（テクスチャの層の番号）。span × floor [m] が 1 区画、
 * split = 1 区画の窓の数、home = 住まい（カーテン）、depth = 凹凸のいちばん手前と奥 [m]（pack.py が表示する値。BOXES で解く段は除く） */
export const FACADES = {
  uniBand: { layer: 0, span: 3.6, floor: 3.8, split: 2, home: 0, depth: [-0.12, 0.26] },
  uniPunch: { layer: 1, span: 3.4, floor: 3.8, split: 1, home: 0, depth: [-0.42, 0.22] },
  uniConc: { layer: 2, span: 3.6, floor: 3.8, split: 2, home: 0, depth: [-0.28, 0.36] },
  uniBalcony: { layer: 3, span: 3.6, floor: 3.8, split: 1, home: 0, depth: [-0.02, 1.41] },
  labWhite: { layer: 4, span: 3.6, floor: 4, split: 2, home: 0, depth: [-0.18, 0.2] },
  hospital: { layer: 5, span: 3.6, floor: 3.9, split: 2, home: 0, depth: [-0.16, 0.18] },
  officeGrid: { layer: 6, span: 3.2, floor: 3.7, split: 1, home: 0, depth: [-0.03, 0.36] },
  curtain: { layer: 7, span: 3, floor: 3.8, split: 2, home: 0, depth: [-0.1, 0.06] },
  aptSolid: { layer: 8, span: 6, floor: 2.9, split: 2, home: 1, depth: [-0.04, 1.48] },
  aptRail: { layer: 9, span: 6, floor: 2.9, split: 2, home: 1, depth: [-0.02, 1.48] },
  aptCorridor: { layer: 10, span: 6, floor: 2.9, split: 1, home: 1, depth: [-0.04, 1.48] },
  dorm: { layer: 11, span: 2.8, floor: 2.9, split: 1, home: 1, depth: [-0.37, 0.19] },
  apato: { layer: 12, span: 3.64, floor: 2.8, split: 1, home: 1, depth: [-0.31, 0.11] },
  houseSouth: { layer: 13, span: 1.82, floor: 2.8, split: 1, home: 1, depth: [-0.31, 0.1] },
  houseSide: { layer: 14, span: 1.82, floor: 2.8, split: 1, home: 1, depth: [-0.31, 0.1] },
  blank: { layer: 15, span: 3, floor: 2.9, split: 1, home: 0, depth: [-0.11, 0.02] },
  tileBlank: { layer: 16, span: 3.6, floor: 3.8, split: 1, home: 0, depth: [-0.12, 0.18] },
  metal: { layer: 17, span: 4, floor: 3.2, split: 1, home: 0, depth: [-0.06, 0.13] },
  ground: { layer: 18, span: 3.6, floor: 3.8, split: 1, home: 0, depth: [-0.5, 0.2] },
  parking: { layer: 19, span: 5, floor: 3, split: 1, home: 0, depth: [-0.03, 1.6] },
  equip: { layer: 20, span: 3, floor: 3, split: 1, home: 0, depth: [-0.06, 0.14] },
} as const;
export type FacadeName = keyof typeof FACADES;
const LAYERS = Object.values(FACADES);
/** バルコニーの手すりと腰壁: 床からの下端・上端・壁の面からの奥行き [m]、1 = 手すり、2 = 手すり（上の階だけ）、3 = 腰壁 */
const FRONTS: Partial<Record<FacadeName, [number, number, number, number]>> = {
  uniBalcony: [0.18, 1.15, 0.03, 1],
  aptRail: [0.16, 1.16, 0.05, 1],
  apato: [0.1, 1.15, -0.28, 2],
  aptSolid: [0.08, 1.15, -0.02, 3],
  aptCorridor: [0.08, 1.2, -0.02, 3],
  parking: [0.08, 0.95, -0.02, 3],
};
/** 腰壁の厚み [m] */
const FRONT_THICK = 0.15;

/** 深く引っ込む壁: 奥の壁までの奥行き・上の梁の厚み・仕切り（柱）の半分の幅・仕切りの間隔 [m]。
 * 奥行きの地図をたどると細い柱や縁が破れて見えるので、箱の内側として計算で解く。ground は 3 段目（ピロティ）だけ */
const BOXES: Partial<Record<FacadeName, [number, number, number, number]>> = {
  uniBalcony: [1.25, 0.32, 0.3, 7.2],
  aptSolid: [1.35, 0.2, 0.09, 6],
  aptRail: [1.35, 0.2, 0.09, 6],
  aptCorridor: [1.35, 0.2, 0.2, 12],
  parking: [1.55, 0.35, 0.3, 10],
  ground: [1.25, 0.55, 0.35, 3.6],
};

/** 屋根の種類。頂点の roofInfo.w に入れる。6 以上は陸屋根（押さえコンクリート・防水シート・折板） */
export const ROOF = { photo: 0, plain: 1, kawara: 2, slate: 3, metal: 4, solar: 5, concrete: 6, sheet: 7, deck: 8 } as const;

const NOISE = /* glsl */ `
float tfHash(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
float tfNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = p - i;
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(tfHash(i), tfHash(i + vec2(1.0, 0.0)), f.x), mix(tfHash(i + vec2(0.0, 1.0)), tfHash(i + vec2(1.0, 1.0)), f.x), f.y);
}`;

/**
 * 頂点の値の渡し方。近景は頂点ごとに持ち（既定）、近景の外（outskirts.ts）は 1 棟ごとの値から、同じ varying を計算する。
 * normal と begin は、#include <beginnormal_vertex> と #include <begin_vertex> の代わり。roof は、屋根の色を決めたあとと、光を当てたあとに足す計算
 */
export interface Feed {
  key: string;
  pars: string;
  normal: string;
  begin: string;
  roof?: { pars: string; color: string; light: string };
  uniforms?: Record<string, THREE.IUniform>;
}
/** 近景の外には影の地図が届かないので、影の計算（頂点ごとの 3 枚分の座標）を外す */
export const NO_SHADOW = '#undef USE_SHADOWMAP\n';
const fed = (sh: THREE.WebGLProgramParametersWithUniforms, feed: Feed, varyings: string) => {
  sh.vertexShader = NO_SHADOW + sh.vertexShader.replace('#include <common>', `#include <common>\n${feed.pars}\n${varyings}`).replace('#include <beginnormal_vertex>', feed.normal).replace('#include <begin_vertex>', feed.begin);
  sh.fragmentShader = NO_SHADOW + sh.fragmentShader;
  Object.assign(sh.uniforms, feed.uniforms);
};

const WALL_VARYINGS = /* glsl */ `
varying vec2 vFacade;
varying vec4 vFacadeTint;
varying vec3 vFacadePos;
varying vec3 vFacadeN;
varying float vFacadeTop;
flat varying vec4 vFacadeInfo;`;
const WALL_VERTEX_PARS = /* glsl */ `#include <common>
attribute vec2 facadeUv;
attribute vec4 facadeInfo;
attribute vec4 facadeTint;
attribute float facadeTop;${WALL_VARYINGS}`;
const WALL_VERTEX = /* glsl */ `#include <begin_vertex>
vFacade = facadeUv;
vFacadeInfo = facadeInfo;
vFacadeTint = facadeTint;
vFacadeTop = facadeTop;
vFacadePos = position;
vFacadeN = normal;`;

const WALL_FRAGMENT_PARS = /* glsl */ `#include <common>
precision highp sampler2DArray;
uniform sampler2DArray facadeColor;
uniform sampler2DArray facadeRelief;
uniform sampler2DArray facadeSurface;
uniform vec4 facadeCell[${LAYERS.length}];
uniform vec2 facadeRange[${LAYERS.length}];
uniform vec4 facadeRail[${LAYERS.length}];
uniform vec4 facadeBox[${LAYERS.length}];
uniform vec3 facadeSun;
varying vec2 vFacade;
varying vec4 vFacadeTint;
varying vec3 vFacadePos;
varying vec3 vFacadeN;
varying float vFacadeTop;
flat varying vec4 vFacadeInfo;
${NOISE}
/** 壁の奥行き [m]。0 = 輪郭の面、プラスが奥。目地などの浅い凹凸は平らとみなす（圧縮の誤差で線が波打つため） */
float tfDepth(vec2 uv, float layer, float lod) {
  float d = textureLod(facadeRelief, vec3(uv, layer), lod).b * 2.0 - 0.3;
  return d - clamp(d, -0.035, 0.035);
}
/** 幅 px の画素が、a〜b の帯にかかる割合 */
float tfBand(float x, float a, float b, float px) {
  return max(0.0, min(x + px * 0.5, b) - max(x - px * 0.5, a)) / px;
}
/** 手すりと腰壁が画素をふさぐ割合。p = 壁の上の位置 [m]、panel = 縦格子でなく、すりガラスの板 */
float tfRailing(vec2 p, vec4 rail, float floorH, vec2 px, float panel) {
  float row = floor(p.y / floorH);
  float z = p.y - row * floorH;
  if (rail.w > 2.5) return tfBand(z, rail.x, rail.y, px.y) * step(0.0, p.y);
  float pitch = mix(0.12, 1.2, panel);
  float bar = tfBand((fract(p.x / pitch) - 0.5) * pitch, mix(-0.011, -0.57, panel), mix(0.011, 0.57, panel), min(px.x, pitch));
  float post = tfBand((fract(p.x / 1.2 + 0.5) - 0.5) * 1.2, -0.022, 0.022, min(px.x, 1.2));
  float cover = max(max(bar, post) * tfBand(z, rail.x, rail.y, px.y), max(tfBand(z, rail.y - 0.05, rail.y, px.y), tfBand(z, rail.x, rail.x + 0.035, px.y)));
  return min(cover, 1.0) * (rail.w > 1.5 ? step(0.5, mod(row, 2.0)) : 1.0) * step(0.0, p.y);
}`;

/** 壁の色。バルコニーなどは箱の内側を解き、近くの窓まわりは奥行きをたどって（視差）、窓の中はカーテンや部屋を 1 枚ずつ変える */
const WALL_MAP = /* glsl */ `
float tfLayer = floor(vFacadeInfo.x + 0.5);
float tfSeed = vFacadeInfo.y;
vec4 tfCell = facadeCell[int(tfLayer)];
vec2 tfSize = tfCell.xy * 0.25;
vec3 tfN = normalize(vFacadeN);
vec3 tfT = abs(tfN.y) > 0.9 ? vec3(1.0, 0.0, 0.0) : normalize(vec3(tfN.z, 0.0, -tfN.x));
vec3 tfB = cross(tfN, tfT);
vec3 tfV = normalize(cameraPosition - vFacadePos);
float tfFacing = dot(tfV, tfN);
vec3 tfVt = vec3(dot(tfV, tfT), dot(tfV, tfB), max(tfFacing, 0.05));
vec2 tfDx = dFdx(vFacade) * vec2(0.25, -0.25);
vec2 tfDy = dFdy(vFacade) * vec2(0.25, -0.25);
vec2 tfUv = vec2(vFacade.x, -max(vFacade.y, 0.004)) * 0.25;
vec2 tfPx = max(fwidth(vFacade) * tfSize, vec2(1e-3));
float tfLod = 0.5 * log2(max(dot(tfDx, tfDx), dot(tfDy, tfDy)) * 262144.0 + 1e-8);
vec2 tfRange = facadeRange[int(tfLayer)];
vec4 tfRail = facadeRail[int(tfLayer)];
// 見えている所の、壁の面からの奥行き [m] と、向きの違う面（仕切り・床・天井・段差の側面）の割合
float tfHit = -10.0;
float tfSide = 0.0;
vec3 tfSideN = vec3(0.0, 0.0, 1.0);
vec4 tfBox = facadeBox[int(tfLayer)];
float tfRow = floor(vFacade.y);
if (tfLayer == ${FACADES.ground.layer}.0) tfBox.x *= step(abs(mod(tfRow, 4.0) - 2.0), 0.5);
float tfDeep = vFacade.y > 0.0 ? tfBox.x * (1.0 - smoothstep(3.2, 4.8, tfLod)) : 0.0;
// 引っ込みの左・右・下・上の端と、その中で見えている所 [m]
vec4 tfHole = vec4(0.0);
vec2 tfAt = vFacade * tfSize;
bool tfInside = false;
// 1 画素の幅が、奥で見えている面の上でどれだけ広がるか
float tfSpread = 0.0;
if (tfDeep > 0.04) {
  float first = mod(tfSeed, 4.0) * tfSize.x;
  float last = first + floor(vFacadeTint.a * 255.0 + 0.5) * tfSize.x;
  float bay = floor(tfAt.x / tfBox.w) * tfBox.w;
  tfHole = vec4(max(bay, first) + tfBox.z, min(bay + tfBox.w, last) - tfBox.z, tfRow * tfSize.y + tfRail.x, (tfRow + 1.0) * tfSize.y - tfBox.y);
  tfInside = tfAt.x > tfHole.x && tfAt.x < tfHole.y && tfAt.y > tfHole.z && tfAt.y < tfHole.w;
  if (tfInside) {
    vec2 d = -tfVt.xy / tfVt.z;
    float x = (d.x > 0.0 ? tfHole.y - tfAt.x : tfAt.x - tfHole.x) / max(abs(d.x), 1e-4);
    float y = (d.y > 0.0 ? tfHole.w - tfAt.y : tfAt.y - tfRow * tfSize.y) / max(abs(d.y), 1e-4);
    tfHit = min(tfDeep, min(x, y));
    tfAt += d * tfHit;
    vec2 at = tfAt;
    if (tfHit < tfDeep) {
      // 仕切り・床・天井の色は、手前に見えている小口の色を借りる
      tfSide = 1.0;
      tfSpread = x < y ? tfPx.x / max(abs(d.x), 0.05) : tfPx.y / max(abs(d.y), 0.05);
      if (x < y) {
        tfSideN = vec3(d.x > 0.0 ? -1.0 : 1.0, 0.0, 0.0);
        at.x = d.x > 0.0 ? tfHole.y + tfBox.z * 0.5 : tfHole.x - tfBox.z * 0.5;
      } else {
        tfSideN = vec3(0.0, d.y > 0.0 ? -1.0 : 1.0, 0.0);
        at.y = d.y > 0.0 ? tfHole.w + tfBox.y * 0.5 : tfHole.z - tfRail.x * 0.4;
      }
    } else {
      // 絵の中の仕切りや梁の色がにじまないよう、縁から離して読む
      vec2 edge = min(tfPx * 1.5 + 0.03, 0.4);
      at = clamp(at, tfHole.xz + edge * vec2(1.0, 0.3), tfHole.yw - edge);
    }
    tfUv = vec2(at.x, -at.y) / tfCell.xy;
  }
}
#ifdef FACADE_PARALLAX
else if (tfBox.x == 0.0) {
  // 斜めから見た所と画素の粗い所では浅くし、縁がぎざぎざに破れないようにする
  float amount = (1.0 - smoothstep(1.2, 2.8, tfLod)) * smoothstep(0.06, 0.34, tfFacing);
  if (amount > 0.0) {
    vec2 per = vec2(tfVt.x / tfCell.x, -tfVt.y / tfCell.y) / max(tfFacing, 0.24) * amount;
    float lod = max(tfLod, 0.0);
    float near = tfRange.x;
    float far = near;
    for (int i = 1; i <= FACADE_PARALLAX; i++) {
      if (far >= tfDepth(tfUv - per * far, tfLayer, lod)) break;
      near = far;
      far = mix(tfRange.x, tfRange.y, float(i) / float(FACADE_PARALLAX));
    }
    for (int i = 0; i < 4; i++) {
      float mid = (near + far) * 0.5;
      if (mid >= tfDepth(tfUv - per * mid, tfLayer, lod)) far = mid;
      else near = mid;
    }
    tfUv -= per * far;
    tfHit = far;
    // 段差の側面。奥行きの傾きから向きを決める
    vec2 e = vec2(exp2(lod) / 512.0, 0.0);
    vec2 slope = vec2(tfDepth(tfUv + e.xy, tfLayer, lod) - tfDepth(tfUv - e.xy, tfLayer, lod), tfDepth(tfUv - e.yx, tfLayer, lod) - tfDepth(tfUv + e.yx, tfLayer, lod));
    tfSide = smoothstep(0.14, 0.40, length(slope)) * amount;
    tfSideN = normalize(vec3(slope / (2.0 * e.x * tfCell.xy), 1.0));
  }
}
#endif
// 側面は手前と奥の色のあいだなので、ぼかした色を使って縞を消す
float tfSoft = 1.0 + tfSide * 7.0;
vec4 tfColor = textureGrad(facadeColor, vec3(tfUv, tfLayer), tfDx * tfSoft, tfDy * tfSoft);
vec4 tfRelief = textureGrad(facadeRelief, vec3(tfUv, tfLayer), tfDx, tfDy);
// 遠くの壁では、まわりの暗さと粗さを平均の値で済ませる
vec4 tfSurface = vec4(0.82, 0.82, 0.82, 0.85);
if (tfLod < 4.4) tfSurface = mix(textureGrad(facadeSurface, vec3(tfUv, tfLayer), tfDx * tfSoft, tfDy * tfSoft), tfSurface, smoothstep(3.2, 4.4, tfLod));
tfRelief.a *= 1.0 - tfSide;
if (tfInside && tfSide > 0.5) {
  tfSurface = vec4(vec3(1.0 - 0.42 * tfHit / tfBox.x), 0.85);
  tfColor.rgb *= tfSideN.y > 0.5 ? 0.55 : 0.94;
} else if (tfInside) {
  // 奥の隅は仕切りや天井と同じ暗さへそろえ、境目の段々を目立たせない
  vec2 gap = min(tfAt - tfHole.xz, tfHole.yw - tfAt);
  tfSurface.r = min(tfSurface.r, 0.58 + 0.42 * smoothstep(0.0, 0.7, min(gap.x, gap.y)));
}
float tfHere = tfHit > -5.0 ? tfHit : tfRelief.b * 2.0 - 0.3;
float tfUp = max(vFacade.y - floor(vFacadeInfo.z * 0.5), 0.0) * tfSize.y;
vec3 tfWall = tfColor.rgb * mix(vec3(1.0), vFacadeTint.rgb * 1.25, tfColor.a);
// 建物の大きさの汚れ: 日に焼けた色あせ、広いむら、階ごとの塗りの差、上端や水切りからの黒い雨だれ、根元の泥はね
float tfAge = vFacadeInfo.w / 255.0;
float tfFade = (0.10 + 0.16 * max(dot(tfN, facadeSun), 0.0)) * (0.4 + 0.6 * tfAge);
tfWall = mix(tfWall, vec3(dot(tfWall, vec3(0.25, 0.6, 0.15))) * 1.06, tfFade * tfColor.a);
vec2 tfM = vec2(tfAt.x + tfSide * max(tfHit, 0.0) + tfSeed * 7.3, tfUp);
float tfWide = tfNoise(tfM * vec2(0.11, 0.17));
tfWall *= (0.90 + 0.17 * tfWide) * (0.975 + 0.05 * tfHash(vec2(tfRow, tfSeed)));
float tfStain = 0.5;
if (tfLod < 4.2) {
  tfStain = tfNoise(vec2(tfM.x * 1.7, tfM.y * 0.11)) * 0.65 + tfNoise(tfM * vec2(5.1, 0.35)) * 0.35;
  float run = (0.30 + 0.70 * (1.0 - smoothstep(0.0, 4.5, vFacadeTop))) * smoothstep(0.40, 0.85, tfStain + 0.22 * (tfWide - 0.5));
  tfWall *= 1.0 - 0.34 * run * tfAge * (1.0 - smoothstep(3.0, 4.2, tfLod));
}
tfWall *= mix(vec3(0.70, 0.67, 0.61), vec3(1.0), smoothstep(0.0, 1.2, tfUp + 0.5 * tfStain));
if (mod(vFacadeInfo.z, 2.0) > 0.5 && tfLod < 3.6) {
  // 家の壁の端を下りる雨どいと、その影
  float x = vFacade.x * tfSize.x - mod(tfSeed, 4.0) * tfSize.x - 0.16;
  float pipe = tfBand(x, -0.035, 0.035, tfPx.x);
  tfWall *= 1.0 - 0.35 * tfBand(x, 0.035, 0.10, tfPx.x);
  tfWall = mix(tfWall, mix(vec3(0.46, 0.44, 0.40), vec3(0.10, 0.085, 0.075), step(0.5, tfHash(vec2(tfSeed, 31.0)))) * (1.0 - 9.0 * abs(x)), pipe * step(1.9, floor(vFacadeTint.a * 255.0 + 0.5)));
}
float tfGlass = tfRelief.a;
vec2 tfRoomUv = vec2(tfUv.x, -tfUv.y) * 4.0 * vec2(tfCell.z, 1.0);
vec2 tfRoom = floor(tfRoomUv);
vec2 tfIn = tfRoomUv - tfRoom;
float tfH1 = tfHash(tfRoom + tfSeed * 17.0 + tfLayer);
float tfH2 = tfHash(tfRoom * 1.7 + tfSeed * 5.0 + 3.1);
float tfH3 = tfHash(tfRoom * 2.3 + tfSeed * 11.0 + 7.7);
float tfFar = smoothstep(3.6, 5.4, tfLod);
if (tfGlass > 0.02) {
  // 窓の中: 暗い部屋、レースや色のカーテン、途中まで下ろしたブラインド
  vec3 room = vec3(0.040, 0.043, 0.044) * (0.4 + 1.3 * tfH3);
  #ifdef FACADE_PARALLAX
  if (tfLod < 1.5) {
    // 1 部屋ぶんの箱の中を見る（奥の壁・天井・床・横の壁）
    vec3 size = vec3(tfCell.x * 0.25 / tfCell.z, tfCell.y * 0.25, 4.2 + 2.0 * tfH2);
    vec3 p = vec3(tfIn * size.xy, 0.0);
    vec3 d = vec3(-tfVt.xy, tfVt.z);
    vec3 inv = 1.0 / (abs(d) + 1e-4);
    vec3 t = vec3((d.x > 0.0 ? size.x - p.x : p.x) * inv.x, (d.y > 0.0 ? size.y - p.y : p.y) * inv.y, size.z * inv.z);
    float hit = min(t.x, min(t.y, t.z));
    vec3 q = p + d * hit;
    vec3 paint = mix(vec3(0.50, 0.505, 0.50), vec3(0.38, 0.41, 0.43), tfH3);
    vec3 c = paint;
    if (hit == t.y) c = d.y > 0.0 ? vec3(0.62) + 1.6 * step(0.82, tfH1) * step(abs(fract(q.z * 0.6) - 0.5), 0.09) : mix(vec3(0.16, 0.125, 0.095), vec3(0.17, 0.175, 0.18), 1.0 - tfCell.w);
    else c *= 0.55 + 0.45 * step(0.5, tfNoise(vec2(q.x + q.z, floor(q.y * 2.2)) * 1.9 + tfH1 * 40.0) + step(1.25, q.y));
    room = mix(c * (0.17 * exp(-q.z * 0.48) + 0.020), room, smoothstep(0.8, 1.5, tfLod));
  }
  #endif
  vec3 cloth = tfCell.w > 0.5
    ? (tfH1 < 0.56 ? vec3(0.31, 0.30, 0.28) * (0.75 + 0.5 * tfH3) : tfH1 < 0.65 ? vec3(0.27, 0.20, 0.135) : tfH1 < 0.71 ? vec3(0.10, 0.135, 0.17) : vec3(0.0))
    : (tfH1 < 0.58 ? vec3(0.31, 0.31, 0.295) * (0.7 + 0.6 * tfH3) : vec3(0.0));
  float on = step(0.001, cloth.r);
  float cover = tfCell.w > 0.5
    ? max(step(tfIn.x, 0.25 + 1.2 * tfH2), step(1.02 - 0.35 * tfH3, tfIn.x))
    : step(0.80 - 0.62 * tfH2, tfIn.y);
  float fold = tfCell.w > 0.5 ? 0.86 + 0.14 * sin(tfIn.x * 58.0 + 5.0 * sin(tfIn.x * 9.0 + tfH3 * 6.0)) : 0.90 + 0.10 * sin(tfIn.y * tfCell.y * 0.25 * 52.0);
  // ひだや羽根が画素より細かくなったら平均の色にする
  cloth *= mix(fold, 0.88, smoothstep(0.02, 0.05, tfCell.w > 0.5 ? tfPx.x : tfPx.y)) * (tfLayer == ${FACADES.curtain.layer}.0 ? 0.45 : 1.0);
  vec3 inside = mix(room, cloth, on * cover);
  tfWall = mix(tfWall, mix(inside, tfCell.w > 0.5 ? vec3(0.15) : vec3(0.11), tfFar), tfGlass);
}
// 手すりと腰壁は壁の手前の面に重ねる。画素より細い棒は、割合で薄める
float tfPanel = step(tfHash(vec2(tfSeed, 4.0)), 0.35) * step(abs(tfLayer - ${FACADES.aptRail.layer}.0), 0.5);
float tfBar = 0.0;
float tfCap = 0.0;
if (tfRail.w > 0.5) {
  vec2 p = vFacade * tfSize - tfVt.xy / max(tfFacing, 0.16) * tfRail.z;
  tfBar = tfRailing(p, tfRail, tfSize.y, tfPx, tfPanel) * step(tfRail.z - 0.06, tfHere) * (1.0 - 0.25 * tfPanel);
  vec3 paint = tfPanel > 0.5 ? vec3(0.40, 0.43, 0.44) : mix(vec3(0.42), vec3(0.085, 0.075, 0.065), step(0.62, tfHash(vec2(tfSeed, 9.0))));
  if (tfRail.w > 2.5) {
    // 腰壁は建物の色。笠木から雨だれが落ち、上から見れば厚みの分だけ天端が見える
    float z = mod(p.y, tfSize.y);
    tfCap = tfVt.y > 0.0 ? tfBand(z, tfRail.y, tfRail.y + tfVt.y / max(tfFacing, 0.16) * ${FRONT_THICK}, tfPx.y) * step(0.0, p.y) : 0.0;
    vec2 q = vec2(p.x + tfSeed * 7.3, p.y);
    float run = tfNoise(vec2(q.x * 6.0, floor(p.y / tfSize.y) * 3.7)) * tfNoise(vec2(q.x * 1.1, q.y * 0.4));
    paint = vFacadeTint.rgb * (0.88 + 0.16 * tfWide) * (1.0 - 0.5 * run * smoothstep(tfRail.x - 0.4, tfRail.y, z) * tfAge);
    paint *= 1.0 - 0.25 * tfBand((fract(p.x / tfSize.x + 0.5) - 0.5) * tfSize.x, -0.012, 0.012, tfPx.x);
    paint = mix(paint, vec3(0.44), max(tfCap, tfBand(z, tfRail.y - 0.045, tfRail.y, tfPx.y)));
    tfBar = min(1.0, tfBar + tfCap);
  }
  tfWall = mix(tfWall, paint, tfBar);
  tfSurface = mix(tfSurface, vec4(0.9, 0.9, 0.9, 0.85), tfBar);
  tfGlass *= 1.0 - tfBar;
}
diffuseColor.rgb = tfWall;`;

/** 光を当てた後に、壁の凹凸が落とす影（太陽）と、まわりの明るさ（AO）を掛ける */
const WALL_AFTER_LIGHTS = /* glsl */ `#include <lights_fragment_end>
{
  float ao = tfSurface.r;
  vec3 toSun = vec3(dot(facadeSun, tfT), dot(facadeSun, tfB), dot(facadeSun, tfN));
  vec2 slant = toSun.xy / max(toSun.z, 0.12);
  float lit = mix(1.0, ao, 0.75);
  // 太陽の側から見て、引っ込みの口のどこを通ってきた光か
  vec2 exit = tfAt + slant * max(tfHere, 0.0);
  vec2 blur = min(tfPx + 0.012 * (1.0 + max(tfHere, 0.0)) + tfSpread * abs(slant - tfVt.xy / tfVt.z), 0.8);
  if (tfInside) {
    vec4 edge = smoothstep(vec4(-blur.x, -blur.x, -blur.y, -blur.y), vec4(blur.x, blur.x, blur.y, blur.y), vec4(exit.x - tfHole.x, tfHole.y - exit.x, exit.y - tfHole.z, tfHole.w - exit.y));
    lit = toSun.z > 0.01 ? edge.x * edge.y * edge.z * edge.w : 0.0;
  }
  #ifdef FACADE_PARALLAX
  else if (toSun.z > 0.02 && tfLod < 3.4 && tfBox.x == 0.0) {
    float lod = clamp(tfLod, 0.0, 4.0);
    float range = tfHere - tfRange.x + 0.02;
    float shade = 0.0;
    for (int i = 1; i <= FACADE_SUN_STEPS; i++) {
      float s = range * pow2(float(i) / float(FACADE_SUN_STEPS));
      float y = tfDepth(tfUv + vec2(slant.x / tfCell.x, -slant.y / tfCell.y) * s, tfLayer, lod);
      shade = max(shade, clamp((tfHere - s - y - 0.012) / (0.012 + s * 0.10), 0.0, 1.0));
    }
    lit = mix(1.0 - shade, lit, smoothstep(2.2, 3.4, tfLod));
  }
  #endif
  if (tfRail.w > 0.5) {
    // 手すりが後ろの壁と床に落とす影。手すりそのものは影の外にある
    if (tfHere > tfRail.z + 0.02 && toSun.z > 0.02) lit *= 1.0 - 0.9 * tfRailing(exit, tfRail, tfSize.y, blur, tfPanel);
    lit = mix(lit, 1.0, tfBar);
  }
  reflectedLight.directDiffuse *= lit;
  reflectedLight.directSpecular *= lit;
  // 地面ぎわと軒の下は、空が見えない分だけ暗い
  float open = (0.62 + 0.38 * smoothstep(0.0, 5.0, tfUp)) * mix(1.0, 0.55 + 0.45 * smoothstep(0.0, 1.1, vFacadeTop), mod(vFacadeInfo.z, 2.0));
  // 引っ込みの中には、空の青より床や地面の照り返しがよく届く
  reflectedLight.indirectDiffuse *= ao * open * (tfInside ? vec3(1.12, 1.02, 0.88) : vec3(1.0));
  reflectedLight.indirectSpecular *= mix(ao * open, mix(ao, 1.0, 0.6), tfGlass);
  // 窓に映る町は、舗装や向かいの壁が混ざった灰色のむら
  vec3 mirror = reflectedLight.indirectSpecular;
  vec3 gray = vec3(0.96, 1.0, 1.02) * dot(mirror, vec3(0.25, 0.6, 0.15));
  reflectedLight.indirectSpecular = mix(mirror, gray * (0.75 + 0.5 * tfNoise(tfRoomUv * vec2(1.7, 2.3) + tfSeed)), 0.55 * tfGlass);
}`;

/** 環境光。ざらついた面の映り込みは、拡散の環境光で代える（空の画像を読む回数を減らす） */
const SOFT_AMBIENT = /* glsl */ `
#if defined(USE_ENVMAP) && defined(ENVMAP_TYPE_CUBE_UV)
iblIrradiance += getIBLIrradiance(geometryNormal);
if (material.roughness > 0.5) radiance += iblIrradiance * RECIPROCAL_PI;
else radiance += getIBLRadiance(geometryViewDir, geometryNormal, material.roughness);
#endif`;

const ROOF_VARYINGS = /* glsl */ `
varying vec2 vRoofUv;
varying vec4 vRoofColor;
varying vec3 vRoofPos;
varying vec3 vRoofN;
flat varying vec4 vRoofInfo;`;
const ROOF_VERTEX_PARS = /* glsl */ `#include <common>
attribute vec2 roofUv;
attribute vec4 roofInfo;
attribute vec4 roofColor;${ROOF_VARYINGS}`;
const ROOF_VERTEX = /* glsl */ `#include <begin_vertex>
vRoofUv = roofUv;
vRoofInfo = roofInfo;
vRoofColor = roofColor;
vRoofPos = position;
vRoofN = normal;`;
const ROOF_FRAGMENT_PARS = /* glsl */ `#include <common>
uniform sampler2D roofPhoto;
uniform vec4 roofPhotoUv;
varying vec2 vRoofUv;
varying vec4 vRoofColor;
varying vec3 vRoofPos;
varying vec3 vRoofN;
flat varying vec4 vRoofInfo;
${NOISE}
vec2 tfSlope = vec2(0.0);
float tfRough = 0.88;
/** 細い線。画素より細くなったら薄める */
float tfLine(float x, float width, float px) {
  float d = abs(fract(x + 0.5) - 0.5);
  px = max(px, 1e-4);
  return (1.0 - smoothstep(width, width + px, d)) * min(1.0, width * 2.0 / px + 0.15);
}
/** 屋外で古びた屋根の色。白く塗った屋根も 0.35 ほどまで沈む */
vec3 tfAged(vec3 c) {
  float lum = dot(c, vec3(0.25, 0.6, 0.15));
  return lum > 0.24 ? c * (0.24 + 0.30 * (lum - 0.24)) / lum : c;
}`;

/** 低設定の屋根の色。0 = 航空写真、1 = 無地、2 = 瓦、3 = スレート、4 = 金属、5 = 太陽光パネル、6 = コンクリート */
const ROOF_MAP = /* glsl */ `
{
  int kind = int(vRoofInfo.w + 0.5);
  vec3 c = vRoofColor.rgb;
  vec2 px = fwidth(vRoofUv);
  float near = 1.0 - smoothstep(0.02, 0.16, max(px.x, px.y));
  float grain = tfNoise(vRoofPos.xz * 0.9) * 0.5 + tfNoise(vRoofPos.xz * 4.3 + 7.0) * 0.5;
  float seed = vRoofInfo.z;
  if (kind == 0) {
    // 写真の中の屋根のずれ（0.2 m 単位、符号つきの 8 ビット）
    vec2 shift = (vRoofInfo.xy - 256.0 * step(127.5, vRoofInfo.xy)) * 0.2;
    vec2 uv = (vRoofPos.xz + shift) * roofPhotoUv.zw + roofPhotoUv.xy;
    c = mix(texture2D(roofPhoto, uv).rgb, c, 0.75);
    c *= 0.86 + 0.28 * grain;
  } else if (kind == 6) {
    c *= 0.80 + 0.22 * tfNoise(vRoofPos.xz * 0.19 + seed) + 0.16 * (grain - 0.5);
    c *= 0.92 + 0.16 * tfNoise(vec2(vRoofUv.x * 0.06 + seed, vRoofUv.y * 0.9));
    c *= 1.0 - 0.14 * smoothstep(0.45, 0.95, tfNoise(vRoofPos.xz * 0.31 + 31.0 + seed));
  } else if (kind == 2) {
    // 和瓦: 横 26.5 cm の波と、23.5 cm ごとの段
    vec2 q = vRoofUv / vec2(0.265, 0.235);
    float step1 = fract(q.y);
    c *= 0.86 + 0.28 * tfHash(floor(q) + seed) * near + 0.14 * (1.0 - near);
    c *= 1.0 - 0.45 * near * smoothstep(0.80, 1.0, step1) - 0.30 * near * smoothstep(0.35, 0.5, abs(fract(q.x) - 0.5));
    tfSlope = vec2(cos(q.x * 6.2832) * 0.42, -0.10) * near;
    tfRough = 0.52;
    c *= 0.82 + 0.36 * grain;
  } else if (kind == 3) {
    // スレート: 18 cm ごとの段と、細かい縦の割り
    vec2 q = vRoofUv / vec2(0.30, 0.182);
    float row = floor(q.y);
    float col = floor(q.x + 0.5 * mod(row, 2.0) + 0.3 * tfHash(vec2(row, seed)));
    c *= 0.90 + 0.20 * mix(0.5, tfHash(vec2(col, row) + seed), near);
    c *= 1.0 - 0.32 * near * (1.0 - smoothstep(0.0, 0.10, fract(q.y)));
    c *= 0.80 + 0.40 * grain;
    c *= 0.88 + 0.24 * tfNoise(vRoofUv * vec2(1.3, 0.22) + seed);
    tfRough = 0.78;
  } else if (kind == 4) {
    // 縦はぜの金属屋根
    float seam = tfLine(vRoofUv.x / 0.42, 0.035, px.x / 0.42);
    c *= 1.0 - 0.22 * seam;
    c *= 0.88 + 0.24 * tfNoise(vRoofUv * vec2(0.8, 0.16) + seed);
    tfSlope.x = (smoothstep(0.02, 0.08, fract(vRoofUv.x / 0.42)) - smoothstep(0.08, 0.14, fract(vRoofUv.x / 0.42))) * 0.5 * near;
    tfRough = 0.42;
  } else if (kind == 5) {
    vec2 q = vRoofUv / vec2(1.0, 1.65);
    float frame = max(tfLine(q.x, 0.022, px.x), tfLine(q.y, 0.014, px.y / 1.65));
    float cell = max(tfLine(q.x * 6.0, 0.03, px.x * 6.0), tfLine(q.y * 10.0, 0.03, px.y * 6.0)) * near;
    c = mix(mix(vec3(0.012, 0.018, 0.045), vec3(0.06, 0.07, 0.10), cell * 0.6), vec3(0.42), frame);
    tfRough = 0.12;
  } else {
    c *= 0.86 + 0.28 * grain;
    tfRough = 0.6;
  }
  diffuseColor.rgb = c;
}`;

/** 屋根の色と凹凸（中以上）。陸屋根は、写真の平均の色に素材の継ぎ目と汚れを重ね、写真は濃淡だけを使う。近くでは写真の濃淡を弱めて、粗い画素を見せない */
const ROOF_SURFACE = /* glsl */ `
{
  int kind = int(vRoofInfo.w + 0.5);
  vec3 c = vRoofColor.rgb;
  vec2 px = max(fwidth(vRoofUv), vec2(1e-4));
  float size = max(px.x, px.y);
  float seed = vRoofInfo.z;
  vec2 pos = vRoofPos.xz;
  vec2 posX = dFdx(pos);
  vec2 posY = dFdy(pos);
  if (kind >= ${ROOF.concrete}) {
    float near = 1.0 - smoothstep(0.09, 0.42, size);
    float wide = tfNoise(pos * 0.21 + seed * 3.7);
    if (vRoofColor.a > 0.002) {
      // 写真の中の屋根のずれ（0.2 m 単位、符号つきの 8 ビット）
      vec2 at = pos + (vRoofInfo.xy - 256.0 * step(127.5, vRoofInfo.xy)) * 0.2;
      // 近くでは 3 m ほどにぼかし、少し揺らして読む
      if (near > 0.0) at += (vec2(tfNoise(pos * 0.8), tfNoise(pos.yx * 0.8 + 17.0)) - 0.5) * 1.8 * near;
      float soft = max(1.0, 3.0 * near / size);
      vec3 ratio = textureGrad(roofPhoto, at * roofPhotoUv.zw + roofPhotoUv.xy, posX * roofPhotoUv.zw * soft, posY * roofPhotoUv.zw * soft).rgb / max(c, vec3(0.02));
      c *= mix(vec3(1.0), clamp(ratio, 0.5, 1.6), mix(0.30 + 0.60 * vRoofColor.a, 0.55 * vRoofColor.a, near));
    }
    c = tfAged(c);
    float stain = size < 0.8 ? mix(tfNoise(pos * 0.9 + seed) * 0.6 + tfNoise(pos * 4.3 + 7.0) * 0.4, 0.5, smoothstep(0.35, 0.8, size)) : 0.5;
    c *= 0.78 + 0.28 * wide + 0.16 * stain;
    if (kind == ${ROOF.deck}) {
      // 折板: 0.5 m ごとの山と谷。谷を流れた汚れが筋になり、ところどころに明かり取りの板が入る
      float ridge = 1.0 - smoothstep(0.05, 0.17, px.x);
      float f = fract(vRoofUv.x / 0.5);
      c *= 1.0 - ridge * 0.24 * smoothstep(0.42, 0.56, f) * (1.0 - smoothstep(0.86, 0.98, f)) - 0.09 * (1.0 - ridge);
      tfSlope.x = ridge * 0.42 * ((smoothstep(0.80, 0.86, f) - smoothstep(0.94, 1.0, f)) - (smoothstep(0.36, 0.42, f) - smoothstep(0.50, 0.56, f)));
      c *= 0.80 + 0.34 * tfNoise(vec2(vRoofUv.x * 1.3 + seed, vRoofUv.y * 0.05));
      c *= 1.0 - 0.25 * tfLine(vRoofUv.y / 12.0 + seed * 0.19, 0.006, px.y / 12.0);
      vec2 g = vRoofUv / vec2(8.0, 12.0) + seed * vec2(0.37, 0.19);
      vec2 e = abs(fract(g) - 0.5) * vec2(8.0, 12.0);
      float lite = (1.0 - smoothstep(0.5, 0.5 + px.x, e.x)) * (1.0 - smoothstep(2.4, 2.4 + px.y, e.y)) * step(0.5, fract(seed * 0.31)) * step(0.3, tfHash(floor(g) + seed));
      c = mix(c, vec3(0.26, 0.31, 0.32), lite * 0.75);
      tfRough = 0.72;
    } else if (kind == ${ROOF.sheet}) {
      // 防水シート: 1.2 m 幅の重ね目、巻きごとの色の差、水のたまった跡
      float roll = floor(vRoofUv.y / 1.2);
      float lap = tfLine(vRoofUv.y / 1.2, 0.012, px.y / 1.2);
      float butt = tfLine(vRoofUv.x / 9.0 + tfHash(vec2(roll, seed)), 0.002, px.x / 9.0);
      c *= 1.0 - 0.24 * near * max(lap, butt);
      c *= 1.0 + near * 0.09 * (tfHash(vec2(roll, seed + 3.0)) - 0.5);
      float pool = wide + 0.22 * (stain - 0.5);
      c *= 1.0 - 0.12 * smoothstep(0.42, 0.82, pool);
      c *= 1.0 - 0.20 * near * smoothstep(0.50, 0.85, tfNoise(vec2(vRoofUv.x * 0.16 + seed, vRoofUv.y * 0.8)));
      tfRough = 0.85;
    } else {
      // 押さえコンクリート: 3 m ごとの伸縮目地と、目地に沿って広がる黒かび
      vec2 g = vRoofUv / 3.0;
      vec2 e = abs(fract(g + 0.5) - 0.5) * 3.0;
      float mold = (1.0 - smoothstep(0.05, 0.9, min(e.x, e.y))) * tfNoise(pos * 1.7 + 3.0);
      float joint = max(tfLine(g.x, 0.007, px.x / 3.0), tfLine(g.y, 0.007, px.y / 3.0));
      c *= 1.0 - near * (0.10 + 0.24 * stain) * joint - 0.34 * near * mold;
      c *= 1.0 + near * 0.05 * (tfHash(floor(g + 0.5) + seed) - 0.5);
      // 水のたまった跡と、まだらな黒ずみ
      float pool = wide + 0.22 * (stain - 0.5);
      c *= 1.0 - 0.20 * smoothstep(0.45, 0.85, pool);
      c *= 1.0 - 0.22 * near * smoothstep(0.55, 0.85, tfNoise(pos * 0.55 + 11.0 + seed));
      tfRough = 0.9;
    }
    if (size < 0.08) c *= 0.92 + 0.16 * tfNoise(pos * 17.0);
  } else {
    float near = 1.0 - smoothstep(0.02, 0.16, size);
    float grain = tfNoise(pos * 0.9) * 0.5 + tfNoise(pos * 4.3 + 7.0) * 0.5;
    c = tfAged(c);
    if (kind == ${ROOF.kawara}) {
      // 和瓦: 横 26.5 cm の波と、23.5 cm ごとの段
      vec2 q = vRoofUv / vec2(0.265, 0.235);
      float step1 = fract(q.y);
      c *= 0.86 + 0.28 * tfHash(floor(q) + seed) * near + 0.14 * (1.0 - near);
      c *= 1.0 - 0.45 * near * smoothstep(0.80, 1.0, step1) - 0.30 * near * smoothstep(0.35, 0.5, abs(fract(q.x) - 0.5));
      tfSlope = vec2(cos(q.x * 6.2832) * 0.42, -0.10) * near;
      tfRough = 0.52;
      c *= 0.82 + 0.36 * grain;
    } else if (kind == ${ROOF.slate}) {
      // スレート: 18 cm ごとの段と、細かい縦の割り。雨の通り道が縦に色あせる
      vec2 q = vRoofUv / vec2(0.30, 0.182);
      float row = floor(q.y);
      float col = floor(q.x + 0.5 * mod(row, 2.0) + 0.3 * tfHash(vec2(row, seed)));
      c *= 0.90 + 0.20 * mix(0.5, tfHash(vec2(col, row) + seed), near);
      c *= 1.0 - 0.32 * near * (1.0 - smoothstep(0.0, 0.10, fract(q.y)));
      c *= 0.80 + 0.40 * grain;
      c *= 0.84 + 0.32 * tfNoise(vRoofUv * vec2(1.3, 0.22) + seed);
      tfRough = 0.78;
    } else if (kind == ${ROOF.metal}) {
      // 縦はぜの金属屋根
      float seam = tfLine(vRoofUv.x / 0.42, 0.035, px.x / 0.42);
      c *= 1.0 - 0.22 * seam;
      c *= 0.84 + 0.32 * tfNoise(vRoofUv * vec2(0.8, 0.16) + seed);
      tfSlope.x = (smoothstep(0.02, 0.08, fract(vRoofUv.x / 0.42)) - smoothstep(0.08, 0.14, fract(vRoofUv.x / 0.42))) * 0.5 * near;
      tfRough = 0.6;
    } else if (kind == ${ROOF.solar}) {
      vec2 q = vRoofUv / vec2(1.0, 1.65);
      float frame = max(tfLine(q.x, 0.022, px.x), tfLine(q.y, 0.014, px.y / 1.65));
      float cell = max(tfLine(q.x * 6.0, 0.03, px.x * 6.0), tfLine(q.y * 10.0, 0.03, px.y * 6.0)) * near;
      c = mix(mix(vec3(0.012, 0.018, 0.045), vec3(0.06, 0.07, 0.10), cell * 0.6), vec3(0.42), frame);
      tfRough = 0.12;
    } else {
      c *= 0.86 + 0.28 * grain;
      tfRough = 0.6;
    }
  }
  diffuseColor.rgb = c;
}`;

const hook = (mat: THREE.Material, key: string, compile: (sh: THREE.WebGLProgramParametersWithUniforms) => void) => {
  mat.onBeforeCompile = compile;
  mat.customProgramCacheKey = () => key;
  return mat;
};

/** 低設定用の軽い壁の絵（左半分 = 色、右半分 = 塗り替える所）を、配列テクスチャにする */
async function loadFlatFacades(): Promise<THREE.DataArrayTexture> {
  const img = await new THREE.ImageLoader().loadAsync('/data/buildings/facade-low.webp');
  const size = img.width / 2;
  const depth = img.height / size;
  const canvas = document.createElement('canvas');
  canvas.width = img.width;
  canvas.height = img.height;
  const g = canvas.getContext('2d', { willReadFrequently: true })!;
  g.drawImage(img, 0, 0);
  const src = g.getImageData(0, 0, img.width, img.height).data;
  const data = new Uint8Array(size * size * depth * 4);
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < size; x++) {
      const a = (y * img.width + x) * 4;
      const o = (y * size + x) * 4;
      data[o] = src[a];
      data[o + 1] = src[a + 1];
      data[o + 2] = src[a + 2];
      data[o + 3] = src[a + size * 4];
    }
  }
  const tex = new THREE.DataArrayTexture(data, size, size, depth);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

export async function wallMaterial({ renderer, q, sunDir }: BuildContext, feed?: Feed): Promise<THREE.Material> {
  if (q.buildings.facade === 'flat') {
    const color = await loadFlatFacades();
    return hook(new THREE.MeshLambertMaterial(), 'facade-flat', (sh) => {
      sh.uniforms.facadeColor = { value: color };
      sh.vertexShader = sh.vertexShader.replace('#include <common>', WALL_VERTEX_PARS).replace('#include <begin_vertex>', WALL_VERTEX);
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', '#include <common>\nprecision highp sampler2DArray;\nuniform sampler2DArray facadeColor;\nvarying vec2 vFacade;\nvarying vec4 vFacadeTint;\nflat varying vec4 vFacadeInfo;')
        .replace(
          '#include <map_fragment>',
          `vec4 tfColor = texture(facadeColor, vec3(vFacade.x * 0.25, -max(vFacade.y, 0.004) * 0.25, floor(vFacadeInfo.x + 0.5)));
          diffuseColor.rgb = tfColor.rgb * mix(vec3(1.0), vFacadeTint.rgb * 1.25, tfColor.a) * (0.72 + 0.28 * smoothstep(0.0, 0.8, vFacade.y));`,
        );
    });
  }
  const load = async (name: string) => {
    const tex = await loadKTX2(`/data/buildings/${name}.ktx2`, renderer);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.anisotropy = Math.min(8, tex.anisotropy);
    return tex;
  };
  const [color, relief, surface] = await Promise.all(['facade-color', 'facade-relief', 'facade-surface'].map(load));
  const mat = new THREE.MeshStandardMaterial({ roughness: 1, metalness: 0 });
  const steps = feed ? 0 : q.buildings.relief;
  if (steps) mat.defines = { ...mat.defines, FACADE_PARALLAX: steps, FACADE_SUN_STEPS: Math.round(steps * 0.55) };
  const cells = LAYERS.map((f) => new THREE.Vector4(f.span * 4, f.floor * 4, f.split, f.home));
  const ranges = LAYERS.map((f) => new THREE.Vector2(f.depth[0], f.depth[1]));
  const table = (t: Partial<Record<FacadeName, [number, number, number, number]>>) => (Object.keys(FACADES) as FacadeName[]).map((k) => new THREE.Vector4(...(t[k] ?? [0, 0, 0, 0])));
  const rails = table(FRONTS);
  const boxes = table(BOXES);
  return hook(mat, `facade-${steps}-${feed?.key}`, (sh) => {
    Object.assign(sh.uniforms, { facadeColor: { value: color }, facadeRelief: { value: relief }, facadeSurface: { value: surface }, facadeCell: { value: cells }, facadeRange: { value: ranges }, facadeRail: { value: rails }, facadeBox: { value: boxes }, facadeSun: { value: sunDir } });
    if (feed) fed(sh, feed, WALL_VARYINGS);
    else sh.vertexShader = sh.vertexShader.replace('#include <common>', WALL_VERTEX_PARS).replace('#include <begin_vertex>', WALL_VERTEX);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', WALL_FRAGMENT_PARS)
      .replace('#include <map_fragment>', WALL_MAP)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = mix(tfSurface.a, 0.055, tfGlass);')
      .replace(
        '#include <normal_fragment_maps>',
        `{
          // ガラスは 1 枚ごとに少し傾き、わずかに波打つ
          vec3 nt = vec3(tfRelief.rg * 2.0 - 1.0, 0.0);
          vec2 pane = (vec2(tfH2, tfH3) - 0.5) * 0.045 + 0.006 * vec2(sin(tfIn.y * 7.0 + tfH1 * 9.0), sin(tfIn.x * 5.0 + tfH2 * 9.0));
          // 少し上を向いた窓は、見下ろしても空を映して明るく光る
          pane.y += 0.13 * smoothstep(0.52, 0.9, tfHash(tfRoom * 3.1 + tfSeed * 2.0));
          nt.xy = mix(nt.xy, pane * (1.0 - tfFar), tfGlass);
          nt.xy *= 1.0 - tfBar;
          nt.z = sqrt(max(0.05, 1.0 - dot(nt.xy, nt.xy)));
          nt = normalize(mix(nt, tfSideN, tfSide * (1.0 - tfBar)));
          nt = normalize(mix(nt, vec3(0.0, 1.0, 0.08), tfCap));
          normal = normalize((viewMatrix * vec4(tfT * nt.x + tfB * nt.y + tfN * nt.z, 0.0)).xyz);
        }`,
      )
      .replace(
        '#include <lights_physical_fragment>',
        `#include <lights_physical_fragment>
        // 熱線を反射するガラスの建物は、空をよく映す
        material.specularColor = mix(material.specularColor, tfLayer == ${FACADES.curtain.layer}.0 ? vec3(0.22, 0.26, 0.285) : vec3(0.125, 0.145, 0.158) * (1.0 + 0.8 * step(0.6, tfHash(vec2(tfSeed, 21.0))) * (1.0 - tfCell.w)), tfGlass);
        material.specularColorBlended = material.specularColor;`,
      )
      .replace('#include <lights_fragment_maps>', SOFT_AMBIENT)
      .replace('#include <lights_fragment_end>', WALL_AFTER_LIGHTS);
  });
}

/** tile は、屋根に重ねる航空写真（近景の外では使わない） */
export function roofMaterial({ q }: BuildContext, tile: Pick<PhotoTile, 'map' | 'uv'>, feed?: Feed): THREE.Material {
  const flat = q.buildings.facade === 'flat';
  const mat = flat ? new THREE.MeshLambertMaterial() : new THREE.MeshStandardMaterial({ roughness: 1, metalness: 0 });
  return hook(mat, `roof-${flat}-${feed?.key}`, (sh) => {
    // tile.map と tile.uv は参照のまま渡す（細かい写真が届くと中身が差し替わる）
    sh.uniforms.roofPhoto = tile.map;
    sh.uniforms.roofPhotoUv = tile.uv;
    if (feed) fed(sh, feed, ROOF_VARYINGS);
    else sh.vertexShader = sh.vertexShader.replace('#include <common>', ROOF_VERTEX_PARS).replace('#include <begin_vertex>', ROOF_VERTEX);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `${ROOF_FRAGMENT_PARS}\n${feed?.roof?.pars ?? ''}`)
      .replace('#include <map_fragment>', (flat ? ROOF_MAP : ROOF_SURFACE) + (feed?.roof?.color ?? ''))
      .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>\n${feed?.roof?.light ?? ''}`);
    if (flat) return;
    sh.fragmentShader = sh.fragmentShader.replace('#include <roughnessmap_fragment>', 'float roughnessFactor = tfRough;').replace('#include <lights_fragment_maps>', SOFT_AMBIENT).replace(
      '#include <normal_fragment_maps>',
      `{
        vec3 n = normalize(vRoofN);
        vec3 t = abs(n.y) > 0.999 ? vec3(1.0, 0.0, 0.0) : normalize(vec3(n.z, 0.0, -n.x));
        vec3 b = cross(n, t);
        normal = normalize((viewMatrix * vec4(n + t * tfSlope.x + b * tfSlope.y, 0.0)).xyz);
      }`,
    );
  });
}
