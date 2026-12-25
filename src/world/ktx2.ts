// 圧縮したまま GPU に置けるテクスチャ（KTX2）の読み込み。JPEG を広げて置くより、GPU のメモリが 1/4〜1/8 で済む。
import type * as THREE from 'three';
import { KTX2Loader } from 'three/examples/jsm/loaders/KTX2Loader.js';
import type { BuildContext } from './part';

let loader: KTX2Loader | null = null;
let ready: Promise<void> | null = null;
const loaded = new Map<string, Promise<THREE.CompressedTexture>>();

/** 配列テクスチャ（--layers で作ったもの）は CompressedArrayTexture で返る。同じ画像を 2 つの部品が読むと、1 枚を分け合う */
export function loadKTX2(url: string, renderer: THREE.WebGLRenderer): Promise<THREE.CompressedTexture> {
  const found = loaded.get(url);
  if (found) return found;
  const ktx = (loader ??= new KTX2Loader().setTranscoderPath('/basis/').detectSupport(renderer));
  // 電波の弱い所でも始められるよう、失敗したら 1 回だけ読み直す。変換器は、失敗した結果をローダーが覚えているので、捨ててからやり直す
  ready ??= ktx.init().catch(() => {
    ktx.transcoderPending = null;
    return ktx.init();
  });
  const read = () => ktx.loadAsync(url);
  const tex = ready.then(() => read().catch(read)).then((t) => {
    t.anisotropy = renderer.capabilities.getMaxAnisotropy();
    // 縦横 4096 までしか置けない端末（古い Android など）では、大きい段を捨てて、置ける大きさの段から使う
    const mips = t.mipmaps!;
    while (mips.length > 1 && Math.max(mips[0].width, mips[0].height) > renderer.capabilities.maxTextureSize) mips.shift();
    Object.assign(t.image, { width: mips[0].width, height: mips[0].height });
    // GPU へ送ったら、手元の控えは捨てる。残すと、スマホでも 200 MB ほどメモリを使い続ける
    t.onUpdate = () => {
      for (const m of mips) (m as { data: unknown }).data = null;
    };
    return t;
  });
  loaded.set(url, tex);
  tex.catch(() => loaded.delete(url));
  return tex;
}

/** 「中」では縦横が半分の画像（scripts/data/half.py で作る）を読み、スマホの通信量とメモリを抑える */
export const loadSized = (name: string, { q, renderer }: BuildContext) => loadKTX2(`/data/${name}${q.ground.photo === 'half' ? '-half' : ''}.ktx2`, renderer);
