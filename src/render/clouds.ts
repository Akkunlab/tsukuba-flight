// 立体の雲。高さ約 1.1 km から上に積雲、7.5 km にうすい巻雲。
import * as THREE from 'three';
import type { AtmosphereParameters } from '@takram/three-atmosphere';
import { CLOUD_SHAPE_DETAIL_TEXTURE_SIZE, CLOUD_SHAPE_TEXTURE_SIZE, CloudsEffect } from '@takram/three-clouds';
import { DEFAULT_STBN_URL, DataTextureLoader, STBNLoader, parseUint8Array } from '@takram/three-geospatial';
import { airGLSL } from './air';

/** atmosphere は、太陽も空も同じ倍率にした大気（片方だけ明るくすると、雲だけが暗い青灰色になる） */
export function createClouds(camera: THREE.Camera, sunDir: THREE.Vector3, sunECEF: THREE.Vector3, toECEF: THREE.Matrix4, atmosphere: AtmosphereParameters, fine: boolean): CloudsEffect {
  const clouds = new CloudsEffect(camera, undefined, atmosphere);
  clouds.qualityPreset = fine ? 'high' : 'medium';
  // 最高の段だけ、雲の中を細かく刻んで計算し、近くで見ても輪郭のもこもこが残るようにする
  if (fine) clouds.clouds.minStepSize = 15;
  else clouds.resolutionScale = 0.75;
  // これより遠い雲は、もやに溶けて見えない
  clouds.clouds.maxRayDistance = fine ? 8e4 : 5e4;
  clouds.lightShafts = false;
  clouds.haze = false;
  clouds.coverage = 0.3;
  clouds.sunDirection.copy(sunECEF);
  clouds.worldToECEFMatrix.copy(toECEF);
  const [low, high] = clouds.cloudLayers;
  low.altitude = 1100;
  low.height = 500;
  high.altitude = 1100;
  high.height = 1000;
  const tex2d = (url: string) =>
    new THREE.TextureLoader().load(url, (t) => {
      t.minFilter = THREE.LinearMipMapLinearFilter;
      t.magFilter = THREE.LinearFilter;
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.colorSpace = THREE.NoColorSpace;
      t.needsUpdate = true;
    });
  const tex3d = (url: string, size: number) =>
    new DataTextureLoader(THREE.Data3DTexture, parseUint8Array, {
      width: size,
      height: size,
      depth: size,
      format: THREE.RedFormat,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      wrapS: THREE.RepeatWrapping,
      wrapT: THREE.RepeatWrapping,
      wrapR: THREE.RepeatWrapping,
      colorSpace: THREE.NoColorSpace,
    }).load(url);
  clouds.localWeatherTexture = tex2d('/clouds/local_weather.png');
  clouds.turbulenceTexture = tex2d('/clouds/turbulence.png');
  clouds.shapeTexture = tex3d('/clouds/shape.bin', CLOUD_SHAPE_TEXTURE_SIZE);
  clouds.shapeDetailTexture = tex3d('/clouds/shape_detail.bin', CLOUD_SHAPE_DETAIL_TEXTURE_SIZE);
  clouds.stbnTexture = new STBNLoader().load(DEFAULT_STBN_URL);
  // 元の計算のままだと、日の当たる側が白い壁より暗い灰色になる。実際の積雲に合わせて、太陽の光の分だけ強める
  const march = clouds.cloudsPass.currentMaterial;
  march.fragmentShader = march.fragmentShader
    .replace('vec3 radiance = sunIrradiance *', 'vec3 radiance = 1.7 * sunIrradiance *')
    // 積雲の中で何度もはね返る光は、色が混ざって灰色に近づく。空の青のままだと、逆光の雲の芯が水色に抜けて穴に見える（うすい巻雲は空の色のまま）
    .replace('radiance += skyIrradiance * RECIPROCAL_PI4 * skyGradient * skyLightScale;', `vec3 tfDome = mix(skyIrradiance, vec3(dot(skyIrradiance, vec3(0.2126, 0.7152, 0.0722))), 0.75 * (media.weight.x + media.weight.y));
      radiance += tfDome * RECIPROCAL_PI4 * skyGradient * skyLightScale;`)
    // 遠い雲と雲の底は、地面や空と同じもやに溶かす
    .replace('void applyAerialPerspective(', `${airGLSL(sunDir)}\nvoid tfUnusedAerialPerspective(`)
    .replace('applyAerialPerspective(cameraPosition, frontPosition, shadowLength, color);', `vec3 airOffset = (ecefToWorldMatrix * vec4(rayDirection, 0.0)).xyz * frontDepth;
      color.rgb = mix(tfAirLight(airOffset / max(frontDepth, 0.01)) * color.a, color.rgb, tfAirThrough(airOffset, frontDepth, max(cameraHeight, 0.0)));`);
  // 晴れた日の積雲は底が平らで、高さもそろう。元の計算は底も丸くすぼめるので、積雲の 2 層は上側だけにする
  for (const m of [march, clouds.shadowPass.currentMaterial]) m.fragmentShader = m.fragmentShader.replace('vec4 x = clamp(biased * 2.0 - 1.0, -1.0, 1.0);', 'vec4 x = clamp(biased * 2.0 - 1.0, vec4(0.0, 0.0, -1.0, -1.0), vec4(1.0));');
  clouds.turbulenceDisplacement = 120;
  // 雲は 16 枚に 1 回ずつ画素を描き足す作り。描いた画素をそのまま出すとざらつくので、前の絵と混ぜる。前の絵が無い画面の端は、四角く見えないよう、なめらかに拡大する
  const resolve = clouds.cloudsPass.resolveMaterial;
  resolve.fragmentShader = resolve.fragmentShader
    .replace('if (currentFrame) {', 'if (false) {')
    .replace(/(prevUv\.y > 1\.0\) \{\s*)outputColor = currentColor;/, '$1outputColor = texture(colorBuffer, vUv);')
    .replace('outputColor = clippedColor;', 'outputColor = currentFrame ? mix(clippedColor, currentColor, 0.2) : clippedColor;');
  return clouds;
}
