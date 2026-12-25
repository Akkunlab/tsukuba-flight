// 世界を組み立てる部品（地面・建物・木・水・飛行場）に共通の形。
import type * as THREE from 'three';
import type { QualitySpec } from '../render/quality';
import type { World } from '../sim/world';
import type { PhotoTiles } from './photoTiles';
import type { PhotoSampler } from './textures';

export interface BuildContext {
  renderer: THREE.WebGLRenderer;
  world: World;
  q: QualitySpec;
  /** 地面から太陽へ向かう向き（ワールド座標） */
  sunDir: THREE.Vector3;
  /** 地面の写真の色を場所から引く（CPU で使う） */
  photo: PhotoSampler;
  /** 地面の写真そのもの（シェーダーで使う） */
  tiles: PhotoTiles;
}

export interface WorldPart {
  object: THREE.Object3D;
  /** 毎フレーム呼ぶ。カメラに合わせた細かさの切り替えや、水面の動きなど */
  update?(camera: THREE.PerspectiveCamera, time: number): void;
}
