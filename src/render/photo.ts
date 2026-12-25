// 写真らしい仕上げ。露出・色温度・明暗の曲線（AgX にコントラストと彩度を足したもの）・ごく弱い周辺減光。
// 軽い設定（low）でも同じ式を使い、どの段でも似た色の印象にする。ただし low は、白の伸びと緑の色合わせをしない。
import * as THREE from 'three';
import { Effect } from 'postprocessing';

/** 露出と、昼の光に合わせた色温度の補正（太陽の光がわずかに暖かい白に見える） */
const EXPOSURE = 1.2;
const WHITE_BALANCE = [0.93, 1, 1.1] as const;

interface Grade {
  /** 明暗の強さと彩度。AgX のままだと眠いので強める */
  contrast: number;
  saturation: number;
  /** 暗い側だけコントラストを弱めて、日陰の中の形を残す強さ */
  toe: number;
  /** 明るい側だけの伸び。日なたの白い壁と雲の太陽側が、写真と同じくらい白くなる（中間は変えず、白の手前でなだらかに止める） */
  white: number;
  /** 緑だけを黄みに寄せて落ち着かせる強さ */
  leaf: number;
}
const LOW: Grade = { contrast: 1.55, saturation: 1.14, toe: 0, white: 0, leaf: 0 };
const FULL: Grade = { contrast: 1.6, saturation: 1.12, toe: 0.45, white: 0.45, leaf: 0.3 };

const f = (v: number) => v.toFixed(4);

/** 明るさをそのままの値（線形）で受け取り、画面に出す色（線形）を返す */
const photoTone = (g: Grade) => /* glsl */ `
vec3 tfPhotoTone( vec3 color ) {
  color *= vec3( ${WHITE_BALANCE.map((v) => f(v * EXPOSURE)).join(', ')} );
  ${g.leaf ? `color += max( 0.0, color.g - max( color.r, color.b ) ) * vec3( ${f(g.leaf)}, ${f(-g.leaf * 0.25)}, ${f(g.leaf * 0.1)} );` : ''}
  const mat3 toRec2020 = mat3( 0.6274, 0.0691, 0.0164, 0.3293, 0.9195, 0.0880, 0.0433, 0.0113, 0.8956 );
  const mat3 fromRec2020 = mat3( 1.6605, - 0.1246, - 0.0182, - 0.5876, 1.1329, - 0.1006, - 0.0728, - 0.0083, 1.1187 );
  const mat3 inset = mat3( 0.856627153315983, 0.137318972929847, 0.11189821299995, 0.0951212405381588, 0.761241990602591, 0.0767994186031903, 0.0482516061458583, 0.101439036467562, 0.811302368396859 );
  const mat3 outset = mat3( 1.1271005818144368, - 0.1413297634984383, - 0.14132976349843826, - 0.11060664309660323, 1.157823702216272, - 0.11060664309660294, - 0.016493938717834573, - 0.016493938717834257, 1.2519364065950405 );
  color = inset * ( toRec2020 * max( color, vec3( 0.0 ) ) );
  vec3 x = clamp( ( log2( max( color, vec3( 1e-10 ) ) ) + 12.47393 ) / 16.5, 0.0, 1.0 );
  vec3 x2 = x * x;
  vec3 x4 = x2 * x2;
  x = 15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4 - 6.868 * x2 * x + 0.4298 * x2 + 0.1191 * x - 0.00232;
  x = max( x, vec3( 0.0 ) );
  x = pow( x, ${g.toe ? `vec3( ${f(g.contrast - g.toe)} ) + ${f(g.toe)} * smoothstep( 0.0, 0.6, x )` : `vec3( ${f(g.contrast)} )`} )${g.white ? ` * ( 1.0 + ${f(g.white)} * ( x * x - 0.25 ) );\n  x = min( x, 0.88 + 0.12 * ( 1.0 - exp( - max( x - 0.88, vec3( 0.0 ) ) / 0.12 ) ) )` : ''};
  float luma = dot( x, vec3( 0.2126, 0.7152, 0.0722 ) );
  x = luma + ( x - luma ) * ${f(g.saturation)};
  x = pow( max( outset * x, vec3( 0.0 ) ), vec3( 2.2 ) );
  return clamp( fromRec2020 * x, 0.0, 1.0 );
}
`;

/** low 用。材質のシェーダーの最後で同じ仕上げをする */
export function usePhotoToneInMaterials(renderer: THREE.WebGLRenderer) {
  const chunk = THREE.ShaderChunk as Record<string, string>;
  if (!chunk.tonemapping_pars_fragment.includes('tfPhotoTone')) {
    chunk.tonemapping_pars_fragment = chunk.tonemapping_pars_fragment.replace('vec3 CustomToneMapping( vec3 color ) { return color; }', `${photoTone(LOW)}\nvec3 CustomToneMapping( vec3 color ) { return tfPhotoTone( color * toneMappingExposure ); }`);
  }
  renderer.toneMapping = THREE.CustomToneMapping;
}

export class PhotoEffect extends Effect {
  constructor() {
    super(
      'PhotoEffect',
      /* glsl */ `
      ${photoTone(FULL)}
      void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
        vec2 d = (uv - 0.5) * vec2(aspect, 1.0);
        float falloff = 1.0 + 0.16 * dot(d, d);
        outputColor = vec4(tfPhotoTone(inputColor.rgb / (falloff * falloff)), 1.0);
      }`,
    );
  }
}
