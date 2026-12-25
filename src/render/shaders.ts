// シェーダーを先に用意しておく。描くときに初めて作ると 1 つずつ順番に待つことになり、最初の 1 枚で画面が何秒も止まる。
import * as THREE from 'three';
import type { PrecomputedTexturesGenerator } from '@takram/three-atmosphere';
import type { EffectComposer } from 'postprocessing';

const camera = new THREE.Camera();
// 後処理の三角形と同じく、法線を持たない形にする（持つと別のシェーダーになる）
const plane = new THREE.PlaneGeometry(2, 2).deleteAttribute('normal');
const holder = (materials: THREE.Material[]) => new THREE.Group().add(...materials.map((m) => new THREE.Mesh(plane, m)));

/** 描く先（target。画面なら null）が違うと別のシェーダーになるので、本番と同じ物を選んでから作り始める */
function compile(renderer: THREE.WebGLRenderer, target: THREE.WebGLRenderTarget | null, object: THREE.Object3D, view: THREE.Camera, scene?: THREE.Scene): Promise<unknown> {
  renderer.setRenderTarget(target);
  const done = renderer.compileAsync(object, view, scene);
  renderer.setRenderTarget(null);
  return done;
}

/** 部品の中で使っている材質をすべて集める */
function materialsIn(root: object): Set<THREE.Material> {
  const seen = new Set<object>();
  const found = new Set<THREE.Material>();
  const walk = (o: unknown) => {
    if (typeof o !== 'object' || o === null || seen.has(o)) return;
    seen.add(o);
    if (o instanceof THREE.Material) found.add(o);
    else if (o instanceof THREE.Mesh) walk(o.material);
    else if (Array.isArray(o)) o.forEach(walk);
    else if (!(o instanceof THREE.Object3D || o instanceof THREE.Texture || o instanceof THREE.RenderTarget || o instanceof THREE.BufferGeometry || o instanceof THREE.WebGLRenderer || ArrayBuffer.isView(o) || o instanceof Node)) Object.values(o).forEach(walk);
  };
  walk(root);
  return found;
}

/** composer を通して描く物のシェーダーを作る */
export const compileForComposer = (composer: EffectComposer, object: THREE.Object3D, view: THREE.Camera, scene: THREE.Scene) => compile(composer.getRenderer(), composer.inputBuffer, object, view, scene);

/** 後処理のシェーダーを作る */
export async function compilePasses(composer: EffectComposer, view: THREE.Camera, scene: THREE.Scene): Promise<void> {
  const renderer = composer.getRenderer();
  const last = composer.passes[composer.passes.length - 1].fullscreenMaterial;
  const inside = holder([...materialsIn(composer.passes)].filter((m) => m !== last));
  for (const mesh of inside.children as THREE.Mesh<THREE.BufferGeometry, THREE.Material>[]) {
    // 描く直前に決まる設定にも、シェーダーの中身を変える物がある
    (mesh.material as { copyCameraSettings?(c: THREE.Camera): void }).copyCameraSettings?.(view);
    mesh.material.onBeforeRender(renderer, scene, view, plane, mesh, null as never);
  }
  await Promise.all([compile(renderer, composer.inputBuffer, inside, camera), compile(renderer, null, holder([last]), camera)]);
}

/** 大気の事前計算のシェーダーを作る。計算は 6 つの材質を、書き出す物（OUTPUT）を変えながら使い回す */
export async function compileAtmosphere(renderer: THREE.WebGLRenderer, g: PrecomputedTexturesGenerator): Promise<void> {
  // 小数の細かさが足りない環境では、透過率を対数で持つ
  const log: Record<string, string> = g.transmittanceRenderTarget.texture.type === THREE.HalfFloatType ? { TRANSMITTANCE_PRECISION_LOG: '1' } : {};
  const out = (...names: string[]) => names.map((OUTPUT) => ({ OUTPUT }));
  const uses: [THREE.RawShaderMaterial, Record<string, string>[]][] = [
    [g.transmittanceMaterial, [{}, log]],
    [g.directIrradianceMaterial, out('deltaIrradiance', 'irradiance').map((d) => ({ ...d, ...log }))],
    [g.singleScatteringMaterial, out('deltaRayleigh', 'deltaMie', 'scattering').map((d) => ({ ...d, ...log }))],
    [g.scatteringDensityMaterial, [log]],
    [g.indirectIrradianceMaterial, out('deltaIrradiance', 'irradiance')],
    [g.multipleScatteringMaterial, out('deltaMultipleScattering', 'scattering').map((d) => ({ ...d, ...log }))],
  ];
  const variants = uses.flatMap(([m, defines]) =>
    defines.map((d) => new THREE.RawShaderMaterial({ glslVersion: m.glslVersion, vertexShader: m.vertexShader, fragmentShader: m.fragmentShader, defines: { ...m.defines, ...d } })),
  );
  await compile(renderer, g.transmittanceRenderTarget, holder(variants), camera);
}
