// 空気の遠近。近くは澄み、5 km で青くかすみ、10〜15 km の山は青い影になって、地平線はもやに溶ける。
// 空・雲・地面・材質のどれにも同じ式を使うので、段ごとの違いや境目の色ずれが出ない。
// medium は材質の霧（three.js の fog）として、high・ultra は仕上げの中で計算する。
import * as THREE from 'three';
import { Effect, EffectAttribute } from 'postprocessing';
import type { CloudsEffect } from '@takram/three-clouds';

/** 地面の近くで、1 m 進むごとに薄れる割合（赤・緑・青）。青い光ほど散るので、中くらいの遠さは青く見える。視程は約 25 km */
const DENSITY = [0.000135, 0.0002, 0.000275] as const;
/** もやの厚さ [m]。この高さで濃さが 1/e になる */
const THICKNESS = 1200;
/** 手前の景色はくっきり見せる。もやが目に付き始める、およその距離 [m]。大きいほど、近くは澄み、遠くで急に濃くなる */
const CLEAR = 2500;

const f = (v: number) => (Number.isInteger(v) ? v.toFixed(1) : String(v));

/** もやの式。色の数字は、大気の計算で出した地平線の色（太陽からの角度ごと）に当てはめたもの */
export const airGLSL = (sunDir: THREE.Vector3) => /* glsl */ `
const vec3 TF_SUN_DIR = vec3( ${sunDir.toArray().map((v) => v.toFixed(6)).join(', ')} );
const vec3 TF_DENSITY = vec3( ${DENSITY.map(f).join(', ')} );

/** その向きの、いちばん濃いもやの色 */
vec3 tfAirLight( vec3 dir ) {
  float mu = dot( dir, TF_SUN_DIR );
  return vec3( 0.62, 0.88, 1.2 ) + vec3( 0.4, 0.5, 0.55 ) * mu * mu + vec3( 1.5, 1.3, 1.05 ) * exp( 4.4 * ( mu - 1.0 ) );
}

/** カメラから offset [m] だけ離れた物の光が届く割合。eye はカメラの高さ [m] */
vec3 tfAirThrough( vec3 offset, float dist, float eye ) {
  float rise = offset.y * ${f(0.5 / THICKNESS)};
  float thick = exp( - eye * ${f(1 / THICKNESS)} - rise ) * ( 1.0 + rise * rise * 0.1667 );
  return exp( - TF_DENSITY * ( thick * dist * dist / ( dist + ${f(CLEAR)} ) ) );
}

vec3 tfAir( vec3 color, vec3 offset, float eye ) {
  float dist = max( length( offset ), 0.01 );
  vec3 through = tfAirThrough( offset, dist, eye );
  vec3 lost = 1.0 - through;
  // 遠い山が地平の空と同じ明るさになって消えないよう、もやに沈む物の色は少し早めに失わせて、青い影として残す
  return color * through * ( 1.0 - 0.8 * lost * lost ) + tfAirLight( offset / dist ) * lost;
}

/** 空の低い所にも同じもやを重ねる（空の画像にも薄いもやは入っているので、上の方では控えめにする） */
vec3 tfAirSky( vec3 color, vec3 dir, float eye ) {
  float up = max( dir.y, 0.012 );
  return mix( tfAirLight( dir ), color, exp( - TF_DENSITY * ( ${f(THICKNESS * 0.7)} * exp( - eye * ${f(1 / THICKNESS)} ) / ( up + up * up * 5.0 ) ) ) );
}
`;

/** three.js の霧を、上の式に差し替える（材質が作られる前に 1 回だけ）。scene.fog を入れておけば、fog が有効な材質すべてに効く */
export function patchFog(sunDir: THREE.Vector3) {
  const chunk = THREE.ShaderChunk as Record<string, string>;
  chunk.fog_pars_vertex = '#ifdef USE_FOG\n  varying vec3 vTfAir;\n#endif';
  chunk.fog_vertex = '#ifdef USE_FOG\n  vTfAir = mvPosition.xyz * mat3( viewMatrix );\n#endif';
  chunk.fog_pars_fragment = `#ifdef USE_FOG\n  varying vec3 vTfAir;\n${airGLSL(sunDir)}\n#endif`;
  chunk.fog_fragment = '#ifdef USE_FOG\n  gl_FragColor.rgb = tfAir( gl_FragColor.rgb, vTfAir, cameraPosition.y );\n#endif';
}

/** 空。大気の計算で焼いた 6 面の画像に、もやと、太陽とそのまわりのまぶしさを重ねる。最後に描き、物に隠れない所だけを塗る */
export function createSky(camera: THREE.PerspectiveCamera, sunDir: THREE.Vector3) {
  const toWorld = new THREE.Matrix4();
  const material = new THREE.ShaderMaterial({
    depthWrite: false,
    uniforms: { sky: { value: null as THREE.Texture | null }, toWorld: { value: toWorld } },
    vertexShader: 'uniform mat4 toWorld; varying vec3 vDir; void main() { vec4 p = toWorld * vec4( position.xy, 1.0, 1.0 ); vDir = p.xyz / p.w - cameraPosition; gl_Position = vec4( position.xy, 1.0, 1.0 ); }',
    fragmentShader: /* glsl */ `
      uniform samplerCube sky;
      varying vec3 vDir;
      ${airGLSL(sunDir)}
      void main() {
        vec3 dir = normalize( vDir );
        vec3 color = tfAirSky( textureCube( sky, vec3( dir.x, max( dir.y, 0.004 ), dir.z ) ).rgb, dir, max( cameraPosition.y, 0.0 ) );
        float s = dot( dir, TF_SUN_DIR ) - 1.0;
        color += vec3( 5.0, 4.75, 4.25 ) * exp( 500.0 * s ) + vec3( 1.2, 1.15, 1.05 ) * exp( 120.0 * s );
        // 太陽の円盤は、写真で白く飛ぶだけの明るさにとどめる
        color += vec3( 4000.0, 3800.0, 3400.0 ) * smoothstep( - 0.0000135, - 0.0000088, s );
        gl_FragColor = vec4( color, 1.0 );
      }`,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  mesh.frustumCulled = false;
  mesh.renderOrder = 1000;
  mesh.visible = false;
  mesh.onBeforeRender = () => {
    toWorld.multiplyMatrices(camera.matrixWorld, camera.projectionMatrixInverse);
  };
  return {
    mesh,
    setImage(image: THREE.Texture) {
      material.uniforms.sky.value = image;
      mesh.visible = true;
    },
  };
}

const CASCADES = 3;

const SHADER = (sunDir: THREE.Vector3) => /* glsl */ `
uniform sampler2D cloudColor;
uniform highp sampler2DArray cloudMap;
uniform mat4 cloudMatrices[ ${CASCADES} ];
uniform float cloudTop;
uniform mat4 toWorld;
uniform vec3 eyeAt;
${airGLSL(sunDir)}

/** 太陽の光が雲を通り抜ける割合。depth は、雲の上から見た奥行き [m] */
float throughClouds( vec2 uv, float layer, float depth ) {
  vec4 s = textureLod( cloudMap, vec3( uv, layer ), 0.0 );
  return exp( - min( s.b, s.g * max( 0.0, depth - s.r ) ) );
}

float cloudShade( vec3 p ) {
  // 地球の丸みの分だけ、遠くの地面は雲から見て低くなる
  float depth = ( cloudTop - p.y - dot( p.xz, p.xz ) * 7.85e-8 ) / TF_SUN_DIR.y;
  if ( depth <= 0.0 ) return 1.0;
  for ( int i = 0; i < ${CASCADES}; i ++ ) {
    vec4 c = cloudMatrices[ i ] * vec4( p, 1.0 );
    vec2 m = c.xy / c.w * 0.5 + 0.5;
    if ( max( abs( m.x - 0.5 ), abs( m.y - 0.5 ) ) > 0.49 ) continue;
    vec2 px = 1.0 / vec2( textureSize( cloudMap, 0 ).xy );
    float layer = float( i );
    return 0.2 * ( throughClouds( m, layer, depth )
      + throughClouds( m + px * vec2( 1.0, 0.4 ), layer, depth ) + throughClouds( m + px * vec2( - 0.4, 1.0 ), layer, depth )
      + throughClouds( m + px * vec2( - 1.0, - 0.4 ), layer, depth ) + throughClouds( m + px * vec2( 0.4, - 1.0 ), layer, depth ) );
  }
  return 1.0;
}

void mainImage( const in vec4 inputColor, const in vec2 uv, const in float depth, out vec4 outputColor ) {
  vec4 cloud = texture2D( cloudColor, uv );
  vec3 color = inputColor.rgb;
  if ( depth < 1.0 - 1e-8 ) {
    vec4 h = toWorld * vec4( vec3( uv, depth ) * 2.0 - 1.0, 1.0 );
    vec3 p = h.xyz / h.w;
    // 透明度の欄には、太陽が直接照らした分の割合が入っている（sunShadow.ts）。書いていない材質（1 のまま）は、およその値で扱う
    float sun = inputColor.a > 0.97 ? 0.6 : clamp( ( 0.95 - inputColor.a ) / 0.9, 0.0, 1.0 );
    color *= 1.0 - sun * 0.85 * ( 1.0 - cloudShade( p ) );
    color = tfAir( color, p - eyeAt, max( eyeAt.y, 0.0 ) );
  }
  outputColor = vec4( color * ( 1.0 - cloud.a ) + cloud.rgb, inputColor.a );
}`;

/** high・ultra の空気。雲の影（太陽が直接照らした分だけを暗くする）、もや、雲の絵を 1 回で重ねる */
export class AirEffect extends Effect {
  constructor(private readonly view: THREE.PerspectiveCamera, private readonly clouds: CloudsEffect, sunDir: THREE.Vector3) {
    super('AirEffect', SHADER(sunDir), {
      attributes: EffectAttribute.DEPTH,
      uniforms: new Map<string, THREE.Uniform>([
        ['cloudColor', new THREE.Uniform(null)],
        ['cloudMap', new THREE.Uniform(null)],
        ['cloudMatrices', new THREE.Uniform(Array.from({ length: CASCADES }, () => new THREE.Matrix4()))],
        ['cloudTop', new THREE.Uniform(0)],
        ['toWorld', new THREE.Uniform(new THREE.Matrix4())],
        ['eyeAt', new THREE.Uniform(new THREE.Vector3())],
      ]),
    });
  }

  override update() {
    const u = this.uniforms;
    const s = this.clouds.atmosphereShadow;
    u.get('cloudColor')!.value = this.clouds.atmosphereOverlay?.map ?? null;
    if (s) {
      u.get('cloudMap')!.value = s.map;
      u.get('cloudMatrices')!.value = s.matrices;
      u.get('cloudTop')!.value = s.topHeight;
    }
    (u.get('toWorld')!.value as THREE.Matrix4).multiplyMatrices(this.view.matrixWorld, this.view.projectionMatrixInverse);
    (u.get('eyeAt')!.value as THREE.Vector3).setFromMatrixPosition(this.view.matrixWorld);
  }
}
