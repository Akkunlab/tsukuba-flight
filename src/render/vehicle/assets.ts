// 乗り物の形（GLB）と塗り（画像）の読み込みと、材質。形は scripts/data/vehicle で作り、選んだ物だけ読む。
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';

export type Detail = 'simple' | 'full';

export interface VehicleAsset {
  scene: THREE.Group;
  /** 遊ぶ人が選んだ色。塗りの画像の「色を掛ける所」に入る */
  paint: { value: THREE.Color };
}

/** ガラスの種類（部品の名前の最後の語）ごとの色と透け具合 */
const GLASS: Record<string, { color: number; opacity: number; roughness?: number }> = {
  glass: { color: 0x0c1214, opacity: 0.3 },
  glassufo: { color: 0x1c3a3a, opacity: 0.34 },
};

/** 自分で光る部品の色と強さ */
const LIGHT: Record<string, { color: number; power: number }> = {
  glasslight: { color: 0x7fffe0, power: 9 },
  glassengine: { color: 0x4fe8d0, power: 6 },
};

const cache = new Map<string, Promise<VehicleAsset>>();
const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);

function texture(url: string, color: boolean): Promise<THREE.Texture> {
  return new THREE.TextureLoader().loadAsync(url).then((t) => {
    t.flipY = false;
    t.colorSpace = color ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    t.anisotropy = 8;
    return t;
  });
}

/** 塗りの画像の透明度は「選んだ色を掛ける割合」に使う */
const PAINT_MAP = /* glsl */ `
#ifdef USE_MAP
  vec4 tfPaint = texture2D(map, vMapUv);
  diffuseColor.rgb *= tfPaint.rgb * mix(vec3(1.0), uPaint, tfPaint.a);
#endif`;

function paintHook(material: THREE.Material, paint: { value: THREE.Color }, coat: boolean) {
  material.onBeforeCompile = (sh) => {
    sh.uniforms.uPaint = paint;
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nuniform vec3 uPaint;').replace('#include <map_fragment>', PAINT_MAP);
    // 上塗りのつやは、塗装のように滑らかで金属でない所だけに乗せる
    if (coat) sh.fragmentShader = sh.fragmentShader.replace('#include <lights_physical_fragment>', '#include <lights_physical_fragment>\nmaterial.clearcoat *= (1.0 - smoothstep(0.4, 0.56, roughnessFactor)) * (1.0 - metalnessFactor);');
  };
  material.customProgramCacheKey = () => `tf-vehicle|${coat}`;
}

/** ガラスと、自分で光る部品 */
function glassMaterial(kind: string, detail: Detail): THREE.Material {
  const l = LIGHT[kind];
  if (l) return new THREE.MeshLambertMaterial({ color: 0x20302e, emissive: l.color, emissiveIntensity: detail === 'simple' ? 1 : l.power });
  const g = GLASS[kind] ?? GLASS.glass;
  if (detail === 'simple') return new THREE.MeshLambertMaterial({ color: g.color, transparent: true, opacity: Math.min(0.85, g.opacity + 0.2), side: THREE.DoubleSide, depthWrite: false });
  const m = new THREE.MeshPhysicalMaterial({ color: g.color, roughness: g.roughness ?? 0.03, metalness: 0, transparent: true, opacity: g.opacity, side: THREE.DoubleSide, depthWrite: false, specularIntensity: 1 });
  // 映り込みは透けた面でも弱まらない。反射の分だけ不透明にして、薄まった分を戻す
  m.onBeforeCompile = (sh) => {
    sh.fragmentShader = sh.fragmentShader.replace(
      '#include <opaque_fragment>',
      `float tfF = 0.04 + 0.96 * pow(1.0 - saturate(abs(dot(normal, normalize(vViewPosition)))), 5.0);
      float tfA = mix(diffuseColor.a, 1.0, tfF);
      outgoingLight = (totalDiffuse * diffuseColor.a + totalSpecular) / max(tfA, 0.05);
      diffuseColor.a = tfA;
      #include <opaque_fragment>`,
    );
  };
  m.customProgramCacheKey = () => 'tf-vehicle-glass';
  return m;
}

async function load(shape: string, detail: Detail): Promise<VehicleAsset> {
  const url = `/data/vehicle/${shape}`;
  const paint = { value: new THREE.Color(1, 1, 1) };
  let material: THREE.Material;
  const model = loader.loadAsync(`${url}-${detail === 'simple' ? 'lite' : 'full'}.glb`);
  if (detail === 'simple') {
    material = new THREE.MeshLambertMaterial({ map: await texture(`${url}-lite.webp`, true) });
    paintHook(material, paint, false);
  } else {
    const [map, orm, normalMap] = await Promise.all([texture(`${url}-base.webp`, true), texture(`${url}-orm.webp`, false), texture(`${url}-normal.jpg`, false)]);
    material = new THREE.MeshPhysicalMaterial({ map, aoMap: orm, roughnessMap: orm, metalnessMap: orm, normalMap, roughness: 1, metalness: 1, clearcoat: 1, clearcoatRoughness: 0.06 });
    paintHook(material, paint, true);
  }
  const scene = (await model).scene;
  const glass = new Map<string, THREE.Material>();
  scene.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return;
    const kind = (o.material as THREE.Material).name;
    if (kind.startsWith('glass')) {
      if (!glass.has(kind)) glass.set(kind, glassMaterial(kind, detail));
      o.material = glass.get(kind)!;
      o.renderOrder = 2;
    } else {
      o.material = material;
      o.castShadow = o.receiveShadow = true;
    }
  });
  return { scene, paint };
}

/** GPU に載せた画像と形を片付ける（まだ画面にあれば、次に描くときに載せ直される） */
function release({ scene }: VehicleAsset) {
  scene.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return;
    o.geometry.dispose();
    for (const t of Object.values(o.material)) if (t instanceof THREE.Texture) t.dispose();
    (o.material as THREE.Material).dispose();
  });
}

/** 1 機で 50 MB ほど GPU を使うので、最近の 2 機だけ残す */
const KEEP = 2;

/** 同じ形は使い回す。失敗したら次に選んだときに読み直す */
export function loadVehicle(shape: string, detail: Detail): Promise<VehicleAsset> {
  const key = `${shape}|${detail}`;
  const p = cache.get(key) ?? load(shape, detail);
  cache.delete(key);
  cache.set(key, p);
  p.catch(() => cache.delete(key));
  for (const old of [...cache.keys()].slice(0, -KEEP)) {
    cache.get(old)!.then(release, () => undefined);
    cache.delete(old);
  }
  return p;
}
