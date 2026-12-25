// 池と川。地形に沿わせた格子に張り、岸までの距離と、岸の木や建物が映る高さを頂点に焼き込んでおく。
// 空の映り込みは環境光、木立の映り込みは焼き込んだ高さから計算するので、もう一度世界を描かずに済む。
import * as THREE from 'three';
import { distToPolygonEdge, pointInPolygon, type World } from '../sim/world';
import { pixelSize, tuftGeometry, tuftMaterial } from './kit';
import type { BuildContext, WorldPart } from './part';
import { rng } from './textures';
import { treesFile } from './trees';

/** 岸の外まで張り出す幅 [m]。ここで地面になじませて消す */
const MARGIN = 2.5;

/** さざ波の法線。向きも長さも違う波をたくさん重ねた高さから作るので、継ぎ目なく繰り返せる */
function rippleTexture(size: number): THREE.DataTexture {
  const r = rng(21);
  const waves = Array.from({ length: 46 }, () => {
    const a = (r() - 0.5) * 2.2;
    const k = 3 + Math.floor(r() ** 1.7 * 38);
    return { kx: Math.round(Math.cos(a) * k), ky: Math.round(Math.sin(a) * k), ph: r() * Math.PI * 2, a: 1 / k ** 1.15 };
  });
  const data = new Uint8Array(size * size * 4);
  const sin = new Float32Array(size);
  for (let i = 0; i < size; i++) sin[i] = Math.sin((i / size) * Math.PI * 2);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let dx = 0;
      let dy = 0;
      let h = 0;
      for (const w of waves) {
        const t = w.kx * x + w.ky * y + (w.ph / (Math.PI * 2)) * size;
        const s = sin[((Math.floor(t) % size) + size) % size];
        const c = sin[((Math.floor(t + size / 4) % size) + size) % size];
        dx += w.a * w.kx * c;
        dy += w.a * w.ky * c;
        h += w.a * s;
      }
      const i = (y * size + x) * 4;
      data[i] = Math.min(255, Math.max(0, 128 + dx * 20));
      data[i + 1] = Math.min(255, Math.max(0, 128 + dy * 20));
      data[i + 2] = Math.min(255, Math.max(0, 128 + h * 70));
      data[i + 3] = 255;
    }
  }
  const t = new THREE.DataTexture(data, size, size);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.anisotropy = 8;
  t.needsUpdate = true;
  return t;
}

type HeightAt = (x: number, z: number) => number;

/** 1 本ずつの木の頭まで入れた高さ。池に映る木立の形に使う（木の並びは trees.ts と同じデータ） */
async function canopyHeight(world: World): Promise<HeightAt> {
  const buf = await treesFile().catch(() => new ArrayBuffer(4));
  const n = new DataView(buf).getUint32(0, true);
  const [px, pz] = [0, 2].map((k) => new Uint16Array(buf, 4 + n * k, n));
  const [ph, pr] = [4, 5].map((k) => new Uint8Array(buf, 4 + n * k, n));
  const b = world.data.near;
  const S = 4;
  const w = Math.ceil((b.maxX - b.minX) / S);
  const top = new Float32Array(w * Math.ceil((b.maxZ - b.minZ) / S)).fill(-1e3);
  for (let i = 0; i < n; i++) {
    const [x, z, r] = [(px[i] / 65535) * (b.maxX - b.minX), (pz[i] / 65535) * (b.maxZ - b.minZ), pr[i] * 0.05];
    const head = world.terrainHeight(x + b.minX, z + b.minZ) + ph[i] / 10;
    for (let v = Math.floor((z - r * 0.7) / S); v <= (z + r * 0.7) / S; v++) for (let u = Math.floor((x - r * 0.7) / S); u <= (x + r * 0.7) / S; u++) top[v * w + u] = Math.max(top[v * w + u], head);
  }
  return (x, z) => Math.max(world.surfaceHeight(x, z).height, top[Math.floor((z - b.minZ) / S) * w + Math.floor((x - b.minX) / S)] ?? -1e3);
}

/** 水面から見た、まわりの木や建物の高さ（仰角の正接）を 8 方向ぶん */
function skyline(heightAt: HeightAt, x: number, y: number, z: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    let best = 0;
    for (const d of [5, 9, 14, 20, 28, 38, 52, 75, 110]) best = Math.max(best, (heightAt(x + Math.cos(a) * d, z + Math.sin(a) * d) - y) / d);
    out.push(Math.min(2.5, best));
  }
  return out;
}

function waterGeometry(world: World, heightAt: HeightAt | null): THREE.BufferGeometry {
  const pos: number[] = [];
  const shore: number[] = [];
  const sky: number[][] = [[], []];
  const index: number[] = [];
  for (const poly of world.data.water) {
    const xs = poly.map((p) => p[0]);
    const zs = poly.map((p) => p[1]);
    const minX = Math.min(...xs) - MARGIN;
    const maxX = Math.max(...xs) + MARGIN;
    const minZ = Math.min(...zs) - MARGIN;
    const maxZ = Math.max(...zs) + MARGIN;
    const step = Math.min(6, Math.max(2.5, Math.sqrt((maxX - minX) * (maxZ - minZ)) / 45)) * (heightAt ? 1 : 1.6);
    const nx = Math.ceil((maxX - minX) / step);
    const nz = Math.ceil((maxZ - minZ) / step);
    const id = new Int32Array((nx + 1) * (nz + 1)).fill(-1);
    const dist = new Float32Array(id.length);
    for (let j = 0; j <= nz; j++) {
      for (let i = 0; i <= nx; i++) {
        const x = minX + i * step;
        const z = minZ + j * step;
        dist[j * (nx + 1) + i] = distToPolygonEdge(x, z, poly) * (pointInPolygon(x, z, poly) ? 1 : -1);
      }
    }
    // 岸のうしろの木立は、粗い格子で調べて補間する
    const coarse = new Map<string, number[]>();
    const lineAt = (heightAt: HeightAt, x: number, z: number) => {
      const S = 14;
      const gx = x / S;
      const gz = z / S;
      const ix = Math.floor(gx);
      const iz = Math.floor(gz);
      const at = (a: number, b: number) => {
        const key = `${a},${b}`;
        let v = coarse.get(key);
        if (!v) coarse.set(key, (v = skyline(heightAt, a * S, world.terrainHeight(a * S, b * S), b * S)));
        return v;
      };
      const [a, b, c, d] = [at(ix, iz), at(ix + 1, iz), at(ix, iz + 1), at(ix + 1, iz + 1)];
      const fx = gx - ix;
      const fz = gz - iz;
      return a.map((v, k) => (v * (1 - fx) + b[k] * fx) * (1 - fz) + (c[k] * (1 - fx) + d[k] * fx) * fz);
    };
    const vertex = (k: number) => {
      if (id[k] >= 0) return id[k];
      const x = minX + (k % (nx + 1)) * step;
      const z = minZ + Math.floor(k / (nx + 1)) * step;
      pos.push(x, world.terrainHeight(x, z) + 0.22, z);
      shore.push(dist[k]);
      if (heightAt) {
        const s = lineAt(heightAt, x, z);
        sky[0].push(...s.slice(0, 4));
        sky[1].push(...s.slice(4));
      }
      return (id[k] = pos.length / 3 - 1);
    };
    const reach = step * 1.5 + MARGIN;
    for (let j = 0; j < nz; j++) {
      for (let i = 0; i < nx; i++) {
        const a = j * (nx + 1) + i;
        const q = [a, a + 1, a + nx + 1, a + nx + 2];
        if (Math.max(...q.map((k) => dist[k])) < -reach + step) continue;
        const [p0, p1, p2, p3] = q.map(vertex);
        index.push(p0, p2, p1, p1, p2, p3);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(pos.map((_, i) => (i % 3 === 1 ? 1 : 0)), 3));
  g.setAttribute('shore', new THREE.Float32BufferAttribute(shore, 1));
  if (heightAt) sky.forEach((s, i) => g.setAttribute(`sky${i}`, new THREE.Float32BufferAttribute(s, 4)));
  g.setIndex(index);
  return g;
}

const COMMON_FRAGMENT = `
varying float vShore;
varying vec3 vWater;
uniform sampler2D tRipple;
uniform float uTime;
`;

/** 色と岸のなじみ。岸の近くは底の泥が透け、外側は地面の写真に溶ける */
const COLOR_FRAGMENT = `
  vec4 calm = texture2D(tRipple, vWater.xz / 37.0 + uTime * vec2(0.0021, 0.0013));
  vec4 rough1 = texture2D(tRipple, vWater.xz / 9.3 + uTime * vec2(0.021, 0.012));
  vec4 rough2 = texture2D(tRipple, mat2(0.8, 0.6, -0.6, 0.8) * vWater.xz / 5.1 - uTime * vec2(0.017, 0.029));
  float reach = vShore + (calm.b - 0.5) * 2.2 + (texture2D(tRipple, vWater.zx / 6.1).b - 0.5) * 1.3;
  float deep = 1.0 - exp(-max(reach, 0.0) * 0.22);
  vec3 body = mix(vec3(0.085, 0.078, 0.042), vec3(0.0125, 0.024, 0.0165), deep);
  body *= 0.85 + 0.5 * calm.b;
  diffuseColor.rgb = body;
  diffuseColor.a = smoothstep(-0.7, 0.8, reach) * mix(0.72, 1.0, deep);
`;

/** 岸。水ぎわのぬれた土と、そこに生える草や藻のまだらで、水の縁をくずす。濁った池なので、深い所も真っ黒にはしない */
const SHORE_FRAGMENT = `
  float weed = texture2D(tRipple, vWater.xz / 2.7).b * 0.55 + calm.g * 0.6;
  float bank = smoothstep(-2.2, -0.9, reach) * (1.0 - smoothstep(-0.1, 1.1 + 2.6 * smoothstep(0.5, 0.72, weed), reach));
  vec3 soil = mix(vec3(0.060, 0.049, 0.030), vec3(0.052, 0.070, 0.022), smoothstep(0.46, 0.66, weed)) * (0.7 + 0.6 * rough1.b);
  body = mix(vec3(0.062, 0.062, 0.034), vec3(0.021, 0.034, 0.020), 1.0 - exp(-max(reach, 0.0) * 0.45)) * (0.85 + 0.5 * calm.b);
  diffuseColor.rgb = mix(body, soil, bank);
  diffuseColor.a = max(diffuseColor.a, bank * 0.9);
`;

/** 岸に生える葦。ところどころ途切れる茂みにして、池ごとにまとめる。遠い池の分は描かない */
function reeds({ world, renderer }: BuildContext): WorldPart {
  const group = new THREE.Group();
  group.name = 'reeds';
  const r = rng(33);
  const uniforms = { uPixel: { value: 0 } };
  const mat = tuftMaterial(
    'reeds',
    '',
    `vec3 dice = fract(iTuft.w * vec3(7.0, 17.0, 29.0));
  foot = iTuft.xyz;
  tall = (0.55 + 1.15 * dice.x) * (1.0 - smoothstep(260.0, 330.0, distance(foot, cameraPosition)));
  spread = 0.28;
  bend = 0.28;
  spin = iTuft.w;
  tone = mix(vec3(0.075, 0.105, 0.030), vec3(0.215, 0.175, 0.085), step(0.72, dice.z) * 0.8) * (0.75 + 0.6 * dice.y);`,
    uniforms,
  );
  for (const poly of world.data.water) {
    const tufts: number[] = [];
    const phase = r() * 9;
    let at = 0;
    poly.forEach(([x0, z0], i) => {
      const [x1, z1] = poly[(i + 1) % poly.length];
      const len = Math.hypot(x1 - x0, z1 - z0);
      for (let d = 0; d < len; d += 0.35, at += 0.35) {
        if (Math.sin(at / 9 + phase) + Math.sin(at / 3.7 + phase * 2) + r() * 1.4 < 0.9) continue;
        const t = d / len;
        const [x, z] = [x0 + (x1 - x0) * t + (r() - 0.5) * 2.2, z0 + (z1 - z0) * t + (r() - 0.5) * 2.2];
        tufts.push(x, world.terrainHeight(x, z) + 0.08, z, r());
      }
    });
    if (!tufts.length) continue;
    const mesh = new THREE.Mesh(tuftGeometry(5, tufts), mat);
    mesh.geometry.boundingSphere = new THREE.Sphere().setFromPoints(poly.map(([x, z]) => new THREE.Vector3(x, world.terrainHeight(x, z), z)));
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    group.add(mesh);
  }
  return {
    object: group,
    update: (camera) => {
      uniforms.uPixel.value = pixelSize(camera, renderer);
      for (const m of group.children as THREE.Mesh[]) m.visible = m.geometry.boundingSphere!.distanceToPoint(camera.position) < 330;
    },
  };
}

export async function buildWater(ctx: BuildContext): Promise<WorldPart> {
  const { world, q } = ctx;
  const detailed = q.look !== 'basic';
  const geo = waterGeometry(world, detailed ? await canopyHeight(world) : null);
  const uniforms = { tRipple: { value: rippleTexture(detailed ? 512 : 256) }, uTime: { value: 0 } };
  const opts = { transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 } as const;
  const mat = detailed ? new THREE.MeshStandardMaterial({ ...opts, roughness: 0.06, metalness: 0 }) : new THREE.MeshLambertMaterial(opts);
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, uniforms);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>\nattribute float shore;\nvarying float vShore;\nvarying vec3 vWater;\n${detailed ? 'attribute vec4 sky0, sky1;\nvarying vec4 vSky0, vSky1;' : ''}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>\nvShore = shore;\nvWater = position;\n${detailed ? 'vSky0 = sky0;\nvSky1 = sky1;' : ''}`);
    sh.fragmentShader = sh.fragmentShader.replace('#include <map_fragment>', COLOR_FRAGMENT + (detailed ? SHORE_FRAGMENT : ''));
    if (!detailed) {
      // 低い段は、見下ろす角度に合わせて空の色を足すだけ
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', `#include <common>\n${COMMON_FRAGMENT}`)
        .replace(
          '#include <opaque_fragment>',
          `vec3 eye = normalize(cameraPosition - vWater);
  float fres = 0.02 + 0.98 * pow(1.0 - clamp(eye.y, 0.0, 1.0), 5.0);
  outgoingLight += vec3(0.36, 0.47, 0.60) * (fres + 0.04) * (0.8 + 0.4 * rough1.b);
  #include <opaque_fragment>`,
        );
      return;
    }
    sh.fragmentShader = sh.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
${COMMON_FRAGMENT}
varying vec4 vSky0, vSky1;
/** 水平の向き d にある岸の木や建物の高さ（仰角の正接） */
float tfSkyline(vec2 d) {
  float a = fract(atan(d.y, d.x + (abs(d.x) < 1e-5 ? 1e-5 : 0.0)) / 6.2831853 + 1.0) * 8.0;
  float h = 0.0, sum = 0.0;
  for (int i = 0; i < 8; i++) {
    float e = abs(a - float(i));
    float w = max(0.0, 1.0 - min(e, 8.0 - e));
    h += w * (i < 4 ? vSky0[i] : vSky1[i - 4]);
    sum += w;
  }
  return h / max(sum, 1e-3);
}`,
      )
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = roughness;')
      .replace(
        '#include <normal_fragment_maps>',
        `float far = length(vViewPosition);
  // 遠くでは波をならし、そのぶん光をにじませる（ちらつき防止）
  float wind = 0.35 + 0.9 * smoothstep(0.35, 0.75, calm.b) * smoothstep(0.0, 14.0, vShore);
  vec2 slope = ((rough1.xy - 0.5) * 0.42 + (rough2.xy - 0.5) * 0.36 + (calm.xy - 0.5) * 0.16) * wind;
  slope *= 1.0 / (1.0 + far / 260.0);
  vec3 waterN = normalize(vec3(slope.x, 1.0, slope.y));
  normal = normalize((viewMatrix * vec4(waterN, 0.0)).xyz);
  roughnessFactor = clamp(0.05 + 0.10 * wind * (1.0 - 1.0 / (1.0 + far / 260.0)), 0.04, 0.3);`,
      )
      .replace(
        '#include <lights_fragment_end>',
        `#include <lights_fragment_end>
  // 岸の木立の映り込み。映る向きの仰角が木の高さより低ければ、空の代わりに暗い緑を映す
  vec3 eye = normalize(vWater - cameraPosition);
  vec3 bounce = reflect(eye, waterN);
  float rise = max(bounce.y, 0.0) / max(length(bounce.xz), 1e-3);
  float line = tfSkyline(bounce.xz) * (0.75 + 0.5 * texture2D(tRipple, vec2(atan(bounce.z, bounce.x + 1e-4) * 1.9, 0.3)).b);
  float shade = 1.0 - smoothstep(line * 0.82, line * 1.12 + 0.02, rise);
  vec3 grove = vec3(0.03, 0.043, 0.017) * reflectedLight.indirectDiffuse / max(diffuseColor.rgb, vec3(0.004)) * 1.5;
  float fres = 0.02 + 0.98 * pow(1.0 - clamp(-eye.y, 0.0, 1.0), 5.0);
  // 波立つ水面は、すれすれの角度でも鏡にはならず、空の青と雲の白が混ざって映る
  vec3 mirror = reflectedLight.indirectSpecular * mix(1.0, 0.6, smoothstep(30.0, 350.0, far));
  mirror = mix(vec3(dot(mirror, vec3(0.25, 0.6, 0.15))), mirror, 0.62);
  reflectedLight.indirectSpecular = mix(mirror, grove * fres, shade * 0.92) * (1.0 - bank);
  reflectedLight.directSpecular *= 1.0 - bank;`,
      );
  };
  mat.customProgramCacheKey = () => `water-${detailed}`;
  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  mesh.name = 'water';
  mesh.renderOrder = -1.5;
  const plants = q.look === 'full' ? reeds(ctx) : null;
  return {
    object: plants ? new THREE.Group().add(mesh, plants.object) : mesh,
    update: (camera, t) => {
      uniforms.uTime.value = t;
      plants?.update!(camera, t);
    },
  };
}
