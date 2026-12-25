// 光と空気の表現。
// low：空と霧だけ（影は地面の焼き込みだけ）
// medium：大気の計算で焼いた空と、影の地図。空気の遠近は材質の中で計算し、仕上げは 2 回だけ
// high・ultra：さらに立体の雲と AO
import * as THREE from 'three';
import { BloomEffect, EffectComposer, EffectPass, FXAAEffect, RenderPass, SMAAEffect, SMAAPreset } from 'postprocessing';
import { N8AOPostPass } from 'n8ao';
import { AtmosphereParameters, PrecomputedTexturesGenerator, SkyMaterial, getSunDirectionECEF, getSunLightColor } from '@takram/three-atmosphere';
import { Ellipsoid, Geodetic, radians } from '@takram/three-geospatial';
import type { QualitySpec } from './quality';
import { AirEffect, createSky, patchFog } from './air';
import { createClouds } from './clouds';
import { withDynamicResolution } from './dynamicResolution';
import { PhotoEffect, usePhotoToneInMaterials } from './photo';
import { compileAtmosphere, compileForComposer, compilePasses } from './shaders';
import { createSunShadow, patchSunLight } from './sunShadow';

export interface LookOptions {
  q: QualitySpec;
  /** 動かない物（影は最初に 1 回だけ描く）と、動く物（影を毎フレーム描く） */
  staticRoot: THREE.Object3D;
  dynamicRoot: THREE.Object3D;
  origin: { lat: number; lon: number; height: number };
  date: Date;
}

export interface Look {
  /** 地面から太陽へ向かう向き（ワールド座標） */
  sunDir: THREE.Vector3;
  ready: Promise<void>;
  /** 立体の雲を描くか（描くなら板の雲は要らない） */
  volumetricClouds: boolean;
  /** 世界を組み立て終えたら 1 回呼ぶ（動かない物の影を描く合図） */
  worldReady(): void;
  /** 描くときに待たないよう、シェーダーを先に用意する */
  compile(object: THREE.Object3D): Promise<unknown>;
  /** 毎フレーム、描く前に呼ぶ。focus は動く物の影の中心、radius はその広さ [m]（0 なら動く物の影は要らない） */
  update(focus: THREE.Vector3, radius: number): void;
  render(): void;
  setSize(w: number, h: number): void;
}

/** 草・舗装・屋根をならした地面の色。太陽に照らされた地面の照り返しを、環境光に入れる */
const GROUND_ALBEDO = new THREE.Color(0.13, 0.13, 0.09);

function worldToECEF(origin: LookOptions['origin']): THREE.Matrix4 {
  const pos = new Geodetic(radians(origin.lon), radians(origin.lat), origin.height).toECEF();
  const east = new THREE.Vector3();
  const north = new THREE.Vector3();
  const up = new THREE.Vector3();
  Ellipsoid.WGS84.getEastNorthUpVectors(pos, east, north, up);
  // ワールドは x = 東、y = 上、z = 南
  return new THREE.Matrix4().makeBasis(east, up, north.negate()).setPosition(pos);
}

/** 日時と場所から太陽の向きを決める */
function sunDirection(o: LookOptions) {
  const toECEF = worldToECEF(o.origin);
  const toWorld = new THREE.Matrix3().setFromMatrix4(toECEF).transpose();
  const sunECEF = getSunDirectionECEF(o.date, new THREE.Vector3());
  return { toECEF, sunECEF, sunDir: sunECEF.clone().applyMatrix3(toWorld).normalize() };
}

export function createLook(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera, o: LookOptions): Look {
  return o.q.look === 'basic' ? basicLook(renderer, scene, camera, o) : atmosphereLook(renderer, scene, camera, o);
}

/** 映り込みと環境光のための、おおまかな雲（空の 3 割ほど）。白い光が混ざり、日陰が青くなりすぎない。窓や機体にも雲が映る */
function cloudDome() {
  const material = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    transparent: true,
    depthWrite: false,
    vertexShader: 'varying vec3 vDir; void main() { vDir = position; gl_Position = projectionMatrix * viewMatrix * vec4( position, 1.0 ); }',
    fragmentShader: /* glsl */ `
      varying vec3 vDir;
      float hash( vec2 p ) { return fract( sin( dot( p, vec2( 127.1, 311.7 ) ) ) * 43758.5453 ); }
      float noise( vec2 p ) {
        vec2 i = floor( p );
        vec2 f = fract( p );
        f = f * f * ( 3.0 - 2.0 * f );
        return mix( mix( hash( i ), hash( i + vec2( 1.0, 0.0 ) ), f.x ), mix( hash( i + vec2( 0.0, 1.0 ) ), hash( i + 1.0 ), f.x ), f.y );
      }
      void main() {
        vec3 d = normalize( vDir );
        vec2 p = d.xz / ( max( d.y, 0.0 ) + 0.14 ) * 1.3 + 7.0;
        float n = noise( p ) * 0.52 + noise( p * 2.1 ) * 0.26 + noise( p * 4.3 ) * 0.14 + noise( p * 8.7 ) * 0.08;
        float cover = smoothstep( 0.52, 0.66, n ) * smoothstep( 0.01, 0.08, d.y );
        gl_FragColor = vec4( mix( vec3( 2.4, 2.35, 2.3 ), vec3( 0.95, 1.0, 1.1 ), smoothstep( 0.58, 0.8, n ) ), cover * 0.9 );
      }`,
  });
  return new THREE.Mesh(new THREE.SphereGeometry(1000, 32, 16), material);
}

/** 6 面の画像を環境光にする */
function environment(renderer: THREE.WebGLRenderer, env: THREE.Scene, size: number) {
  const cube = new THREE.WebGLCubeRenderTarget(size, { type: THREE.HalfFloatType, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter });
  const cam = new THREE.CubeCamera(1, 100000, cube);
  cam.position.set(0, 60, 0);
  cam.update(renderer, env);
  return cube;
}

function basicLook(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera, o: LookOptions): Look {
  patchSunLight(false, null);
  usePhotoToneInMaterials(renderer);
  // 明るさの物差しは「白い物が 1」。ほかの段の約 5 分の 1 なので、その分を露出で戻す
  renderer.toneMappingExposure = 5;
  renderer.shadowMap.enabled = false;
  // 遠くの地面が地平線の空に溶けるよう、同じ明るさの色にする
  scene.fog = new THREE.FogExp2(new THREE.Color(0.46, 0.57, 0.65).getHex(), 0.00008);
  const { sunDir } = sunDirection(o);
  // 空は 1 回だけ 6 面の画像に描いて貼る（毎フレーム計算しない）。式の数字は、medium の空（大気の計算）の色に当てはめたもの
  const env = new THREE.Scene();
  env.add(
    new THREE.Mesh(
      new THREE.SphereGeometry(1000, 32, 16),
      new THREE.ShaderMaterial({
        side: THREE.BackSide,
        uniforms: { sunDir: { value: sunDir } },
        vertexShader: 'varying vec3 vDir; void main() { vDir = position; gl_Position = projectionMatrix * mat4( mat3( viewMatrix ) ) * vec4( position, 1.0 ); }',
        fragmentShader: /* glsl */ `
          uniform vec3 sunDir;
          varying vec3 vDir;
          void main() {
            vec3 d = normalize( vDir );
            float h = max( d.y, 0.0 );
            float s = dot( d, sunDir ) - 1.0;
            vec3 c = vec3( 0.0067, 0.0138, 0.0397 ) + vec3( 0.0693, 0.1429, 0.3273 ) * exp( - 2.94 * h ) + vec3( 0.1536, 0.1628, 0.0 ) * exp( - 10.72 * h );
            c += vec3( 0.0382, 0.0543, 0.0934 ) * exp( 4.42 * s ) + vec3( 0.26, 0.25, 0.22 ) * exp( 57.6 * s ) + vec3( 1.0, 0.95, 0.85 ) * exp( 500.0 * s ) + 6.0 * exp( 4000.0 * s );
            gl_FragColor = vec4( c, 1.0 );
          }`,
      }),
    ),
  );
  scene.background = environment(renderer, env, 256).texture;
  const sun = new THREE.DirectionalLight(new THREE.Color(1.3, 1, 0.77), 2.6);
  sun.position.copy(sunDir);
  scene.add(sun, new THREE.HemisphereLight(new THREE.Color(0.5, 0.75, 1.15), new THREE.Color(0.42, 0.4, 0.3), 0.75));
  const ratio = renderer.getPixelRatio();
  return {
    sunDir,
    ready: Promise.resolve(),
    volumetricClouds: false,
    worldReady() {},
    compile: (object) => renderer.compileAsync(object, camera, scene),
    update() {},
    render: withDynamicResolution(renderer.getContext() as WebGL2RenderingContext, (scale) => renderer.setPixelRatio(ratio * scale), () => renderer.render(scene, camera)),
    setSize: (w, h) => renderer.setSize(w, h),
  };
}

/** 大気の明るさは「太陽を 1」とした小さな値なので、10 倍にして扱う。赤は、3 色だけの計算で強く出る分を抑える（抑えないと、もやが藤色になる） */
const GAIN = new THREE.Vector3(8.5, 10, 10.8);
/** 空の白み。ライブラリの既定値は山の上のように澄みきった空気なので、平野の空に近づける（低い所にたまるもやは air.ts で重ねる） */
const HAZE = 4;

/** 雲と照り返しの計算に使う、太陽の光も 10 倍にした大気。空の計算に使う既定の大気も、ここで 1 回だけ調整する */
let lit: AtmosphereParameters | null = null;
function litAtmosphere() {
  if (lit) return lit;
  const base = AtmosphereParameters.DEFAULT;
  base.mieScattering.multiplyScalar(HAZE);
  base.mieExtinction.multiplyScalar(HAZE);
  lit = new AtmosphereParameters({ mieScattering: base.mieScattering, mieExtinction: base.mieExtinction });
  base.skyRadianceToRelativeLuminance.multiply(GAIN);
  lit.skyRadianceToRelativeLuminance.multiply(GAIN);
  lit.sunRadianceToRelativeLuminance.multiply(GAIN);
  return lit;
}

/** にじみ。明るさを拾う所から半分の細かさで計算する（仕上がりは変わらず、重さは 3 分の 1） */
function softBloom() {
  const bloom = new BloomEffect({ intensity: 0.35, luminanceThreshold: 3, luminanceSmoothing: 1, mipmapBlur: true, levels: 6 });
  const setSize = bloom.setSize.bind(bloom);
  bloom.setSize = (w, h) => setSize(Math.ceil(w / 2), Math.ceil(h / 2));
  return bloom;
}

/** 半径 3 m の AO は、これより遠いと数画素に縮んで見えないので計算しない [m] */
const AO_FAR = 480;

/** AO とそのぼかしを、近くの画素だけに絞る。境目が見えないよう、手前から少しずつ薄くする */
function nearOnly(ao: N8AOPostPass) {
  const { effectShaderQuad, poissonBlurQuad } = ao as unknown as Record<'effectShaderQuad' | 'poissonBlurQuad', { material: THREE.ShaderMaterial }>;
  const patch = (material: THREE.ShaderMaterial, from: string, to: string) => {
    if (!material.fragmentShader.includes(from)) throw new Error('n8ao のシェーダーが変わったので、AO の範囲を絞れない');
    material.fragmentShader = material.fragmentShader.replace(from, to);
  };
  const at = 'vec3 worldPos = getWorldPos(depth, vUv);';
  patch(effectShaderQuad.material, at, `${at}\n      if ( worldPos.z < - ${AO_FAR.toFixed(1)} ) { gl_FragColor = vec4( 1.0 ); return; }`);
  patch(effectShaderQuad.material, 'gl_FragColor = vec4(occ,', `occ = mix( occ, 1.0, smoothstep( ${(AO_FAR * 0.6).toFixed(1)}, ${AO_FAR.toFixed(1)}, - worldPos.z ) );\n      gl_FragColor = vec4(occ,`);
  const blurAt = 'vec3 worldPos = getWorldPos(d, vUv);';
  patch(poissonBlurQuad.material, blurAt, `${blurAt}\n        if ( worldPos.z < - ${AO_FAR.toFixed(1)} ) { gl_FragColor = data; return; }`);
}

function atmosphereLook(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera, o: LookOptions): Look {
  const full = o.q.look === 'full';
  const fine = o.q.msaa > 0;
  const atmosphere = litAtmosphere();
  renderer.toneMapping = THREE.NoToneMapping;
  renderer.shadowMap.enabled = true;
  const { toECEF, sunECEF, sunDir } = sunDirection(o);
  const drift = full ? null : new THREE.Vector2();
  patchSunLight(full, drift);
  if (!full) patchFog(sunDir);
  // 色と濃さは air.ts の式が決めるので、ここでは材質の霧を有効にするだけ
  scene.fog = full ? null : new THREE.FogExp2(0xffffff, 1);
  const makeSky = (params: ConstructorParameters<typeof SkyMaterial>[0]) => {
    const material = new SkyMaterial({ moon: false, sun: false, ...params });
    material.sunDirection.copy(sunECEF);
    material.uniforms.worldToECEFMatrix.value.copy(toECEF);
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
    mesh.frustumCulled = false;
    mesh.renderOrder = -1;
    return { mesh, material };
  };
  const sky = createSky(camera, sunDir);
  scene.add(sky.mesh);
  const shadow = createSunShadow(renderer, scene, o.staticRoot, o.dynamicRoot, sunDir, o.q);
  const clouds = full ? createClouds(camera, sunDir, sunECEF, toECEF, atmosphere, fine) : null;

  const composer = new EffectComposer(renderer, { frameBufferType: THREE.HalfFloatType, multisampling: o.q.msaa });
  composer.addPass(new RenderPass(scene, camera));
  if (clouds) {
    const ao = new N8AOPostPass(scene, camera, window.innerWidth, window.innerHeight);
    ao.configuration.aoRadius = 3;
    ao.configuration.distanceFalloff = 1;
    ao.configuration.intensity = 1.6;
    ao.configuration.gammaCorrection = false;
    ao.setQualityMode('Low');
    ao.configuration.halfRes = true;
    nearOnly(ao);
    composer.addPass(ao);
    composer.addPass(new EffectPass(camera, clouds, new AirEffect(camera, clouds, sunDir)));
  }
  composer.addPass(new EffectPass(camera, softBloom(), new PhotoEffect()));
  const last = new EffectPass(camera, full ? new SMAAEffect({ preset: SMAAPreset.HIGH }) : new FXAAEffect());
  // 空のなめらかな変化に縞が出ないよう、画面に出す直前にごく細かく散らす
  last.dithering = true;
  composer.addPass(last);

  const generator = new PrecomputedTexturesGenerator(renderer);
  const ready = compileAtmosphere(renderer, generator).then(() => generator.update()).then((textures) => {
    if (clouds) Object.assign(clouds, textures);
    // 太陽の色は、斜めの空気を通ってきた光から計算する
    getSunLightColor(textures.transmittanceTexture, new THREE.Vector3(0, 60, 0).applyMatrix4(toECEF), sunECEF, shadow.sun.color, {}, atmosphere);
    shadow.sun.intensity = 1;
    // 空は動かないので、1 回だけ 6 面の画像に焼いて使う
    const seen = makeSky({ ground: false });
    Object.assign(seen.material, textures);
    const seenScene = new THREE.Scene();
    seenScene.add(seen.mesh);
    sky.setImage(environment(renderer, seenScene, 256).texture);
    // 空と、太陽に照らされた地面を映して、環境光と映り込みにする（太陽そのものは光として別に計算する）
    const env = makeSky({ groundAlbedo: GROUND_ALBEDO });
    Object.assign(env.material, textures);
    env.material.uniforms.SUN_SPECTRAL_RADIANCE_TO_LUMINANCE.value = atmosphere.sunRadianceToRelativeLuminance;
    const envScene = new THREE.Scene();
    envScene.add(env.mesh, cloudDome());
    const cube = environment(renderer, envScene, full ? 256 : 128);
    scene.environment = new THREE.PMREMGenerator(renderer).fromCubemap(cube.texture).texture;
    cube.dispose();
    return compilePasses(composer, camera, scene);
  });

  const ratio = renderer.getPixelRatio();
  const size = renderer.getSize(new THREE.Vector2());
  return {
    sunDir,
    ready,
    volumetricClouds: !!clouds,
    worldReady: () => shadow.worldReady(),
    compile: (object) => compileForComposer(composer, object, camera, scene),
    update(focus, radius) {
      shadow.update(camera, focus, radius);
      // 雲は南西の風に乗って、秒速 6 m で流れる
      const t = performance.now() / 1000;
      drift?.set(-t * 5, t * 3.3);
    },
    render: withDynamicResolution(
      renderer.getContext() as WebGL2RenderingContext,
      (scale) => {
        renderer.setPixelRatio(ratio * scale);
        composer.setSize(size.x, size.y);
      },
      () => composer.render(),
    ),
    setSize(w, h) {
      size.set(w, h);
      renderer.setSize(w, h);
      composer.setSize(w, h);
    },
  };
}
