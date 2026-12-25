// 太陽の影。太陽は動かないので、影を 3 枚の地図に分けて、描き直す回数を減らす。
// 全体：近景の動かない物すべて。世界ができたときに 1 回だけ描く
// 近く：カメラのまわりの動かない物を細かく。カメラが動いた分だけ描き直す
// 動く物：乗り物など。いま見ている乗り物のまわりだけを毎フレーム描く
import * as THREE from 'three';
import type { QualitySpec } from './quality';

export interface SunShadow {
  /** 太陽の光。1 つ目だけが明るさを持ち、残りは影の地図を描くためだけにある */
  sun: THREE.DirectionalLight;
  worldReady(): void;
  update(camera: THREE.PerspectiveCamera, focus: THREE.Vector3, radius: number): void;
}

/** 影の地図を作る範囲（近景）。この外の動かない物は影を落とさない */
const NEAR_AREA = new THREE.Box3(new THREE.Vector3(-2050, -20, -2750), new THREE.Vector3(2050, 260, 2750));
/** 地面のおよその高さ [m]。近くの影の範囲を決めるときに使う */
const GROUND = 26;
/** 太陽の見かけの半径 [rad]。遠くへ落ちる影ほど、この割合で縁がぼける */
const SUN_RADIUS = 0.00465;

/** 影の地図を読む関数。TF_BAKED_SUN のある材質（地面）では、全体の影の代わりに焼き込みの影を使う */
const SHADOW_READ = /* glsl */ `
#if defined( USE_SHADOWMAP ) && defined( SHADOWMAP_TYPE_PCF ) && NUM_DIR_LIGHT_SHADOWS > 1

  // 3 × 3 と 5 × 5 のなめらかな縁。画素のあいだを読むことで、4 回と 9 回の参照で済ませる
  float tfShadow3( sampler2DShadow map, vec2 size, vec3 c ) {
    vec2 uv = c.xy * size;
    vec2 base = floor( uv + 0.5 );
    vec2 t = uv + 0.5 - base;
    vec2 w0 = 3.0 - 2.0 * t;
    vec2 w1 = 1.0 + 2.0 * t;
    vec2 a = ( base - 1.5 + ( 2.0 - t ) / w0 ) / size;
    vec2 b = ( base + 0.5 + t / w1 ) / size;
    return ( w0.x * w0.y * textureLod( map, vec3( a, c.z ), 0.0 ) + w1.x * w0.y * textureLod( map, vec3( b.x, a.y, c.z ), 0.0 )
      + w0.x * w1.y * textureLod( map, vec3( a.x, b.y, c.z ), 0.0 ) + w1.x * w1.y * textureLod( map, vec3( b, c.z ), 0.0 ) ) / 16.0;
  }

  float tfShadow5( sampler2DShadow map, vec2 size, vec3 c ) {
    vec2 uv = c.xy * size;
    vec2 base = floor( uv + 0.5 );
    vec2 t = uv + 0.5 - base;
    vec2 w0 = 4.0 - 3.0 * t;
    vec2 w2 = 1.0 + 3.0 * t;
    vec2 a = ( base - 2.5 + ( 3.0 - 2.0 * t ) / w0 ) / size;
    vec2 b = ( base - 0.5 + ( 3.0 + t ) / 7.0 ) / size;
    vec2 d = ( base + 1.5 + t / w2 ) / size;
    float s = w0.y * ( w0.x * textureLod( map, vec3( a, c.z ), 0.0 ) + 7.0 * textureLod( map, vec3( b.x, a.y, c.z ), 0.0 ) + w2.x * textureLod( map, vec3( d.x, a.y, c.z ), 0.0 ) );
    s += 7.0 * ( w0.x * textureLod( map, vec3( a.x, b.y, c.z ), 0.0 ) + 7.0 * textureLod( map, vec3( b, c.z ), 0.0 ) + w2.x * textureLod( map, vec3( d.x, b.y, c.z ), 0.0 ) );
    s += w2.y * ( w0.x * textureLod( map, vec3( a.x, d.y, c.z ), 0.0 ) + 7.0 * textureLod( map, vec3( b.x, d.y, c.z ), 0.0 ) + w2.x * textureLod( map, vec3( d, c.z ), 0.0 ) );
    return s / 144.0;
  }

  // 影の地図の中での位置。奥行きは地図の範囲に切りそろえ、範囲より奥の地面にも影が届くようにする
  vec3 tfShadowCoord( vec4 c, float bias ) {
    return vec3( c.xy, clamp( c.z + bias, 0.0, 1.0 ) );
  }

  /** 太陽の光が届く割合（0 = 影、1 = 日なた）。baked は焼き込みの影（無ければ負の数） */
  float tfSunlight( float baked ) {
    float still = baked;
    float near = 0.0;
    #if NUM_DIR_LIGHT_SHADOWS > 2
      vec3 c1 = tfShadowCoord( vDirectionalShadowCoord[ 1 ], directionalLightShadows[ 1 ].shadowBias );
      vec2 e1 = abs( c1.xy * 2.0 - 1.0 );
      near = directionalLightShadows[ 1 ].shadowIntensity * ( 1.0 - smoothstep( 0.8, 0.98, max( e1.x, e1.y ) ) );
    #endif
    if ( baked < 0.0 ) {
      still = 1.0;
      vec3 c0 = tfShadowCoord( vDirectionalShadowCoord[ 0 ], directionalLightShadows[ 0 ].shadowBias );
      vec2 e0 = abs( c0.xy * 2.0 - 1.0 );
      if ( near < 1.0 && max( e0.x, e0.y ) < directionalLightShadows[ 0 ].shadowIntensity ) still = tfShadow3( directionalShadowMap[ 0 ], directionalLightShadows[ 0 ].shadowMapSize, c0 );
    }
    #if NUM_DIR_LIGHT_SHADOWS > 2
      if ( near > 0.0 ) still = mix( still, tfShadow5( directionalShadowMap[ 1 ], directionalLightShadows[ 1 ].shadowMapSize, c1 ), near );
    #endif
    #define TF_MOVING ( NUM_DIR_LIGHT_SHADOWS - 1 )
    vec4 raw = vDirectionalShadowCoord[ TF_MOVING ];
    vec2 e2 = abs( raw.xy * 2.0 - 1.0 );
    if ( directionalLightShadows[ TF_MOVING ].shadowIntensity > 0.0 && max( e2.x, e2.y ) < 1.0 ) {
      vec3 c2 = tfShadowCoord( raw, directionalLightShadows[ TF_MOVING ].shadowBias );
      // 乗り物から離れた地面ほど、影の縁を広くぼかす
      float blur = ( raw.z - 0.5 ) * directionalLightShadows[ TF_MOVING ].shadowRadius;
      float moving = 0.0;
      if ( blur * directionalLightShadows[ TF_MOVING ].shadowMapSize.x < 2.5 ) {
        moving = tfShadow5( directionalShadowMap[ TF_MOVING ], directionalLightShadows[ TF_MOVING ].shadowMapSize, c2 );
      } else {
        float phi = interleavedGradientNoise( gl_FragCoord.xy ) * PI2;
        for ( int i = 0; i < 16; i ++ ) moving += textureLod( directionalShadowMap[ TF_MOVING ], vec3( c2.xy + vogelDiskSample( i, 16, phi ) * blur, c2.z ), 0.0 );
        moving /= 16.0;
      }
      still = min( still, moving );
    }
    return still;
  }

#endif
`;

/** 平行光の計算。3 枚の影を別々の光として足さず、太陽を 1 回だけ計算する */
const SUN_LIGHT = /* glsl */ `
#if ( NUM_DIR_LIGHTS > 0 ) && defined( RE_Direct )

  getDirectionalLightInfo( directionalLights[ 0 ], directLight );
  float tfSun = 1.0;
  #ifdef TF_BAKED_SUN
    tfSun = tfBakedSun;
  #endif
  #if defined( USE_SHADOWMAP ) && defined( SHADOWMAP_TYPE_PCF ) && NUM_DIR_LIGHT_SHADOWS > 1
    if ( receiveShadow ) {
      #ifdef TF_BAKED_SUN
        tfSun = tfSunlight( tfBakedSun );
      #else
        tfSun = tfSunlight( - 1.0 );
      #endif
    }
  #endif
  #ifdef TF_DRIFTING_CLOUDS
  {
    // 流れる雲の影。太陽の向きに沿って雲の高さまでさかのぼった所の、雲の濃さを読む
    vec3 at = cameraPosition + geometryPosition * mat3( viewMatrix );
    vec3 toSun = directionalLights[ 0 ].direction * mat3( viewMatrix );
    tfSun *= 1.0 - texture2D( tfCloudMap, ( at.xz - toSun.xz * ( at.y / toSun.y ) + tfCloudDrift ) / TF_DRIFTING_CLOUDS ).r;
  }
  #endif
  directLight.color *= tfSun;
  RE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );
  #define TF_SUNLIT

#endif
`;

/** 不透明な材質は、色のうち太陽が直接照らした分の割合（0〜1 → 0.95〜0.05）を透明度の欄に書く。雲の影を落とすとき（air.ts）に使う */
const SUN_SHARE = /* glsl */ `
#ifdef OPAQUE
diffuseColor.a = 1.0;
#ifdef TF_SUNLIT
diffuseColor.a = 0.95 - 0.9 * clamp( dot( reflectedLight.directDiffuse + reflectedLight.directSpecular, vec3( 0.2126, 0.7152, 0.0722 ) ) / max( dot( outgoingLight, vec3( 0.2126, 0.7152, 0.0722 ) ), 0.0001 ), 0.0, 1.0 );
#endif
#endif
`;

/** 流れる雲の影の模様が繰り返す広さ [m] と、いちばん濃い所で遮る割合 */
const DRIFT_SIZE = 5200;
const DRIFT_SHADE = 0.64;

/** 継ぎ目なく並ぶ、ぼけた雲の濃さの絵 */
function driftingClouds(): THREE.DataTexture {
  const N = 128;
  const data = new Uint8Array(N * N);
  const hash = (x: number, y: number) => {
    const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
    return s - Math.floor(s);
  };
  const noise = (x: number, y: number, n: number) => {
    const i = Math.floor(x);
    const j = Math.floor(y);
    const u = THREE.MathUtils.smoothstep(x - i, 0, 1);
    const v = THREE.MathUtils.smoothstep(y - j, 0, 1);
    const at = (a: number, b: number) => hash((i + a) % n, ((j + b) % n) + n * 7);
    return THREE.MathUtils.lerp(THREE.MathUtils.lerp(at(0, 0), at(1, 0), u), THREE.MathUtils.lerp(at(0, 1), at(1, 1), u), v);
  };
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      let v = 0;
      for (const [n, w] of [[5, 0.55], [10, 0.27], [20, 0.12], [40, 0.06]]) v += noise((x / N) * n, (y / N) * n, n) * w;
      data[y * N + x] = 255 * DRIFT_SHADE * THREE.MathUtils.smoothstep(v, 0.54, 0.68);
    }
  }
  const tex = new THREE.DataTexture(data, N, N, THREE.RedFormat);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

let patched = false;
/**
 * three.js の光の計算を差し替える（材質が作られる前に 1 回だけ）。
 * sunShare は、太陽が照らした割合を透明度の欄に書くか。drift を渡すと、その分だけずらした雲の影を太陽の光に掛ける
 */
export function patchSunLight(sunShare: boolean, drift: THREE.Vector2 | null) {
  if (patched) return;
  patched = true;
  const chunk = THREE.ShaderChunk as Record<string, string>;
  if (drift) {
    chunk.lights_pars_begin = `#define TF_DRIFTING_CLOUDS ${DRIFT_SIZE.toFixed(1)}\nuniform sampler2D tfCloudMap;\nuniform vec2 tfCloudDrift;\n${chunk.lights_pars_begin}`;
    const map = driftingClouds();
    // 材質が自分の値を作るときの複製で、同じ物を返すようにして、すべての材質で 1 つを分け合う
    map.clone = () => map;
    drift.clone = () => drift;
    for (const { uniforms } of Object.values(THREE.ShaderLib)) if (uniforms.directionalLights) Object.assign(uniforms, { tfCloudMap: { value: map }, tfCloudDrift: { value: drift } });
  }
  chunk.shadowmap_pars_fragment += SHADOW_READ;
  chunk.lights_fragment_begin = chunk.lights_fragment_begin.replace(/#if \( NUM_DIR_LIGHTS > 0 \) && defined\( RE_Direct \)[\s\S]*?#pragma unroll_loop_end\s*#endif/, SUN_LIGHT);
  if (sunShare) chunk.opaque_fragment = chunk.opaque_fragment.replace(/#ifdef OPAQUE[\s\S]*?#endif/, SUN_SHARE);
}

/** 光から見た向き。横は水平、縦は太陽の方へ倒れる */
function lightAxes(dir: THREE.Vector3) {
  const right = new THREE.Vector3(0, 1, 0).cross(dir).normalize();
  return { right, up: dir.clone().cross(right) };
}

export function createSunShadow(renderer: THREE.WebGLRenderer, scene: THREE.Scene, staticRoot: THREE.Object3D, dynamicRoot: THREE.Object3D, dir: THREE.Vector3, q: QualitySpec): SunShadow {
  const { right, up } = lightAxes(dir);
  const make = (size: number, bias: number, normalBias: number, depthType: THREE.TextureDataType = THREE.UnsignedIntType) => {
    const light = new THREE.DirectionalLight(0xffffff, 0);
    light.castShadow = true;
    const s = light.shadow;
    s.mapSize.set(size, size);
    s.bias = bias;
    s.normalBias = normalBias;
    s.intensity = 0;
    // 色は使わないので、1 画素 1 バイトで済ませる
    const map = new THREE.WebGLRenderTarget(size, size, { format: THREE.RedFormat, generateMipmaps: false });
    const d = new THREE.DepthTexture(size, size, depthType);
    d.format = THREE.DepthFormat;
    d.compareFunction = THREE.LessEqualCompare;
    d.minFilter = d.magFilter = THREE.LinearFilter;
    map.depthTexture = d;
    s.map = map;
    // まだ描いていない地図も材質から参照されるので、先に GPU に用意しておく
    renderer.initRenderTarget(map);
    scene.add(light, light.target);
    return light;
  };
  /** 光の向きにそろえた箱に合わせる。x, y, z は光から見た座標 [m]（z は太陽に近いほど大きい） */
  const aim = (light: THREE.DirectionalLight, x: number, y: number, z: number, halfW: number, halfH: number, halfD: number) => {
    const c = light.shadow.camera;
    c.left = -halfW;
    c.right = halfW;
    c.top = halfH;
    c.bottom = -halfH;
    c.near = 1;
    c.far = 1 + halfD * 2;
    c.updateProjectionMatrix();
    light.target.position.set(0, 0, 0).addScaledVector(right, x).addScaledVector(up, y).addScaledVector(dir, z);
    light.position.copy(light.target.position).addScaledVector(dir, 1 + halfD);
  };

  // 全体の地図は大きいので、奥行きを 16 ビットにして容量を半分にする（奥行き約 5 km でも 1 目盛り 8 cm）
  const whole = make(q.shadow.staticMap, -0.0001, 0.3, THREE.UnsignedShortType);
  const close = q.shadow.closeMap ? make(q.shadow.closeMap, -0.00005, 0.08) : null;
  const moving = make(q.shadow.dynamicMap, -0.0006, 0.02);

  /** 影の地図を描く間だけ、影のためだけの物を見えるようにする（あとから足された物も含む） */
  const withShadowOnly = (run: () => void) => {
    const hidden: THREE.Object3D[] = [];
    staticRoot.traverse((o) => {
      if (o.userData.shadowOnly) hidden.push(o);
    });
    for (const o of hidden) o.visible = true;
    run();
    for (const o of hidden) o.visible = false;
  };
  let wholeDirty = false;
  let closeDirty = false;
  /** 近くの影をいま描いてある場所（光から見た座標）と広さ */
  const drawn = { x: 0, y: 0, half: 0 };
  let ready = false;

  const draw = renderer.shadowMap.render;
  const pass = (light: THREE.DirectionalLight, root: THREE.Object3D, camera: THREE.Camera) => draw.call(renderer.shadowMap, [light], root as THREE.Scene, camera);
  // 影の地図は renderer.render の内側でしか描けないので、three.js の呼び出しを差し替えて、要る地図だけを描く
  renderer.shadowMap.render = (_lights, target, camera) => {
    if (target !== scene || !renderer.shadowMap.enabled || !ready) return;
    if (wholeDirty || closeDirty) {
      withShadowOnly(() => {
        if (wholeDirty) pass(whole, staticRoot, camera);
        if (closeDirty && close) pass(close, staticRoot, camera);
      });
      wholeDirty = closeDirty = false;
    }
    if (moving.shadow.intensity > 0) pass(moving, dynamicRoot, camera);
  };

  const corner = new THREE.Vector3();
  const fitWhole = () => {
    const box = new THREE.Box3();
    const one = new THREE.Box3();
    staticRoot.updateMatrixWorld(true);
    staticRoot.traverse((o) => {
      if (o.castShadow && (o as THREE.Mesh).isMesh) box.union(one.setFromObject(o));
    });
    box.intersect(NEAR_AREA);
    if (box.isEmpty()) return false;
    const min = new THREE.Vector3(Infinity, Infinity, Infinity);
    const max = min.clone().negate();
    for (let i = 0; i < 8; i++) {
      corner.set(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z);
      corner.set(corner.dot(right), corner.dot(up), corner.dot(dir));
      min.min(corner);
      max.max(corner);
    }
    aim(whole, (min.x + max.x) / 2, (min.y + max.y) / 2, (min.z + max.z) / 2, (max.x - min.x) / 2 + 2, (max.y - min.y) / 2 + 2, (max.z - min.z) / 2 + 2);
    return true;
  };

  /** 近くの影の範囲。高く飛ぶほど広くとり、見ている先へ寄せる */
  const HALF = [180, 300, 520];
  const RISE = [45, 130];
  let level = 0;
  const look = new THREE.Vector3();
  const fitClose = (light: THREE.DirectionalLight, camera: THREE.PerspectiveCamera) => {
    const h = Math.max(2, camera.position.y - GROUND);
    // 上るときと下りるときの境目をずらして、広さが行ったり来たりしないようにする
    while (level < 2 && h > RISE[level] * 1.1) level++;
    while (level > 0 && h < RISE[level - 1] * 0.85) level--;
    const half = HALF[level];
    camera.getWorldDirection(look);
    const flat = Math.hypot(look.x, look.z);
    const reach = Math.min(half * 0.62, (h * flat) / Math.max(0.02, -look.y || 0.02));
    const px = camera.position.x + (flat > 0.001 ? (look.x / flat) * reach : 0);
    const pz = camera.position.z + (flat > 0.001 ? (look.z / flat) * reach : 0);
    corner.set(px, GROUND, pz);
    const x = corner.dot(right);
    const y = corner.dot(up);
    // 地面は光から見て縦に縮むので、縦の範囲も同じだけ縮めて、画素の細かさを使い切る（建物の高さの分は足す）
    const halfH = half * dir.y + 45;
    if (half === drawn.half && Math.abs(x - drawn.x) < half * 0.16 && Math.abs(y - drawn.y) < halfH * 0.16) return;
    // 影の画素の単位でそろえて、描き直しても縁が動かないようにする
    const tx = (half * 2) / light.shadow.mapSize.x;
    const ty = (halfH * 2) / light.shadow.mapSize.y;
    drawn.x = Math.round(x / tx) * tx;
    drawn.y = Math.round(y / ty) * ty;
    drawn.half = half;
    const slope = Math.sqrt(1 - dir.y * dir.y) / dir.y;
    aim(light, drawn.x, drawn.y, GROUND / dir.y - drawn.y * slope, half, halfH, halfH * slope + 420);
    closeDirty = true;
  };

  // 建物や木のデータは、画面が出た後にも届く。はじめの 1 分だけ 1 秒ごとに見て、影を落とす物が変わっていたら描き直す
  let watchUntil = 0;
  let nextWatch = 0;
  let seen = 0;
  const casters = () => {
    let sum = 0;
    staticRoot.traverse((o) => {
      // 並べる数は見ない（街灯や電柱の数は、カメラが動くたびに変わる）
      if (o.castShadow && (o as THREE.Mesh).isMesh) sum += (o as THREE.Mesh).geometry.id * 7 + 1;
    });
    return sum;
  };
  const redraw = () => {
    withShadowOnly(() => (wholeDirty = fitWhole()));
    whole.shadow.intensity = wholeDirty ? 1 : 0;
    closeDirty = true;
    seen = casters();
  };

  return {
    sun: whole,
    worldReady() {
      ready = true;
      redraw();
      nextWatch = performance.now() + 1000;
      watchUntil = nextWatch + 60000;
    },
    update(camera, focus, radius) {
      if (!ready) return;
      if (close) {
        fitClose(close, camera);
        close.shadow.intensity = 1;
      }
      const now = performance.now();
      if (now > nextWatch && now < watchUntil) {
        nextWatch = now + 1000;
        // 4 秒後と最後には、遅れて届く葉の写真のために、物が同じでも描き直す
        const last = watchUntil - now < 1500;
        if (casters() !== seen || last || Math.abs(watchUntil - now - 56000) < 500) redraw();
      }
      moving.shadow.intensity = radius > 0 ? 1 : 0;
      if (radius > 0) {
        const depth = radius * 1.5;
        aim(moving, focus.dot(right), focus.dot(up), focus.dot(dir), radius, radius, depth);
        // 乗り物からの距離 [m] を、影の地図の上でのぼけの半径に直す係数
        moving.shadow.radius = (depth * 2 * SUN_RADIUS) / (radius * 2);
      }
    },
  };
}
