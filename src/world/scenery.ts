// 景色の要素のビルダー。content/scenery.ts の kind がここのキーに対応する。
import * as THREE from 'three';
import type { SceneryDef } from '../content/types';
import type { Vec3 } from '../sim/physics';
import type { World } from '../sim/world';

export interface SceneryContext {
  world: World;
  /** 今の風（m/s） */
  wind: () => Vec3;
  /** 雲の明るさの倍率 */
  cloudBrightness?: number;
}

export interface SceneryObject {
  object: THREE.Object3D;
  update?: (dt: number, time: number) => void;
}

type Builder = (def: SceneryDef, ctx: SceneryContext) => SceneryObject;

const num = (v: unknown, d: number) => (typeof v === 'number' ? v : d);
const text = (v: unknown, d: string) => (typeof v === 'string' ? v : d);

export function textSprite(label: string, opts: { color?: string; scale?: number } = {}): THREE.Sprite {
  const c = document.createElement('canvas');
  const g = c.getContext('2d')!;
  const font = '600 52px "Hiragino Sans", "Noto Sans JP", sans-serif';
  g.font = font;
  const w = Math.ceil(g.measureText(label).width) + 40;
  c.width = w;
  c.height = 80;
  g.font = font;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.lineWidth = 8;
  g.strokeStyle = 'rgba(8,14,22,0.75)';
  g.strokeText(label, w / 2, 42);
  g.fillStyle = opts.color ?? '#f4f7fa';
  g.fillText(label, w / 2, 42);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthWrite: false, transparent: true }));
  const scale = opts.scale ?? 1;
  s.scale.set((w / 80) * 7 * scale, 7 * scale, 1);
  return s;
}

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

let cloudTexture: THREE.Texture | null = null;
function getCloudTexture() {
  if (cloudTexture) return cloudTexture;
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  for (let i = 0; i < 9; i++) {
    const x = 30 + Math.random() * 68;
    const y = 40 + Math.random() * 48;
    const r = 22 + Math.random() * 20;
    const grad = g.createRadialGradient(x, y, 0, x, y, r);
    grad.addColorStop(0, 'rgba(255,255,255,0.9)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, 128, 128);
  }
  cloudTexture = new THREE.CanvasTexture(c);
  cloudTexture.colorSpace = THREE.SRGBColorSpace;
  return cloudTexture;
}

export const SCENERY_BUILDERS: Record<string, Builder> = {
  label(def, ctx) {
    const g = new THREE.Group();
    const x = num(def.params.x, 0);
    const z = num(def.params.z, 0);
    const y = num(def.params.y, 40);
    const s = textSprite(text(def.params.text, def.name), { scale: num(def.params.scale, 1.4) });
    s.position.set(x, y + 4, z);
    g.add(s);
    const ground = ctx.world.terrainHeight(x, z);
    const line = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(x, ground + 2, z), new THREE.Vector3(x, y, z)]),
      new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.45 }),
    );
    g.add(line);
    return { object: g };
  },

  windsock(def, ctx) {
    const g = new THREE.Group();
    const x = num(def.params.x, 0);
    const z = num(def.params.z, 0);
    g.position.set(x, ctx.world.terrainHeight(x, z), z);
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.2, 8, 6), new THREE.MeshStandardMaterial({ color: 0xdddddd, roughness: 0.4, metalness: 0.6 }));
    pole.position.y = 4;
    g.add(pole);
    const sock = new THREE.Group();
    sock.position.y = 7.6;
    const cone = new THREE.Mesh(
      new THREE.CylinderGeometry(0.7, 0.3, 4, 10, 4, true).rotateX(Math.PI / 2).translate(0, 0, 2),
      new THREE.MeshStandardMaterial({ color: 0xff5a1f, roughness: 0.8, side: THREE.DoubleSide }),
    );
    sock.add(cone);
    g.add(sock);
    return {
      object: g,
      update: (_dt, t) => {
        const w = ctx.wind();
        sock.rotation.y = Math.atan2(w.x, w.z);
        sock.rotation.x = -Math.max(0, 0.9 - Math.hypot(w.x, w.z) / 8) + Math.sin(t * 3) * 0.04;
      },
    };
  },

  clouds(def, ctx) {
    const g = new THREE.Group();
    const r = rng(num(def.params.seed, 1));
    const count = num(def.params.count, 30);
    const mat = new THREE.SpriteMaterial({ map: getCloudTexture(), color: 0xf6f8fa, transparent: true, opacity: 0.8, depthWrite: false, fog: true, toneMapped: false });
    mat.color.multiplyScalar(ctx.cloudBrightness ?? 1);
    for (let i = 0; i < count; i++) {
      const cl = new THREE.Group();
      const puffs = 3 + Math.floor(r() * 4);
      for (let j = 0; j < puffs; j++) {
        const s = new THREE.Sprite(mat);
        const size = 250 + r() * 350;
        s.scale.set(size, size * 0.6, 1);
        s.position.set((r() - 0.5) * 400, (r() - 0.5) * 60, (r() - 0.5) * 250);
        cl.add(s);
      }
      cl.position.set((r() - 0.5) * 16000, 650 + r() * 700, (r() - 0.5) * 16000);
      g.add(cl);
    }
    return {
      object: g,
      update: (dt) => {
        const w = ctx.wind();
        for (const c of g.children) {
          c.position.x += w.x * dt * 0.5;
          c.position.z += w.z * dt * 0.5;
          if (c.position.x > 9000) c.position.x -= 18000;
          if (c.position.x < -9000) c.position.x += 18000;
          if (c.position.z > 9000) c.position.z -= 18000;
          if (c.position.z < -9000) c.position.z += 18000;
        }
      },
    };
  },

  birds(def, ctx) {
    const g = new THREE.Group();
    const r = rng(num(def.params.seed, 1));
    const count = num(def.params.count, 7);
    const cx = num(def.params.x, 0);
    const cz = num(def.params.z, 0);
    const radius = num(def.params.radius, 400);
    const alt = num(def.params.alt, 90);
    const speed = num(def.params.speed, 0.05);
    const mat = new THREE.MeshBasicMaterial({ color: 0xf4f4f0, side: THREE.DoubleSide });
    const wingGeo = new THREE.BufferGeometry();
    wingGeo.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0.5, 0, 0, -0.4, 2.6, 0, -0.1], 3));
    const birds: { root: THREE.Group; l: THREE.Mesh; r: THREE.Mesh; off: number; slot: number }[] = [];
    for (let i = 0; i < count; i++) {
      const root = new THREE.Group();
      const l = new THREE.Mesh(wingGeo, mat);
      const rt = new THREE.Mesh(wingGeo, mat);
      l.scale.x = -1;
      root.add(l, rt);
      root.scale.setScalar(2.2);
      g.add(root);
      // V 字の隊列：先頭から左右に交互に並ぶ
      birds.push({ root, l, r: rt, off: r() * 6, slot: i });
    }
    return {
      object: g,
      update: (_dt, t) => {
        const a = t * speed;
        for (const b of birds) {
          const side = b.slot % 2 === 0 ? 1 : -1;
          const rank = Math.ceil(b.slot / 2);
          const ang = a - (rank * 9) / radius;
          const rr = radius + side * rank * 7;
          const x = cx + Math.cos(ang) * rr;
          const z = cz + Math.sin(ang) * rr;
          const y = ctx.world.terrainHeight(cx, cz) + alt + Math.sin(t * 0.3 + b.off) * 4;
          b.root.position.set(x, y, z);
          b.root.rotation.y = -ang;
          const flap = Math.sin(t * 5 + b.off) * 0.55;
          b.l.rotation.z = flap;
          b.r.rotation.z = -flap;
        }
      },
    };
  },

  // 滑走路から北へ延びる、順に光る誘導灯の列（光が先へ流れて進む向きを示す）
  beacons(def, ctx) {
    const g = new THREE.Group();
    const x0 = num(def.params.x, 0);
    const z0 = num(def.params.z, 0);
    const dz = num(def.params.dz, -120);
    const count = num(def.params.count, 12);
    const lamps: THREE.Mesh[] = [];
    for (let i = 0; i < count; i++) {
      const x = x0;
      const z = z0 + dz * i;
      const ground = ctx.world.terrainHeight(x, z);
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.4, 0.6, 12, 6), new THREE.MeshStandardMaterial({ color: 0xcfd6dc, roughness: 0.5, metalness: 0.5 }));
      post.position.set(x, ground + 6, z);
      const lamp = new THREE.Mesh(new THREE.SphereGeometry(2.2, 10, 8), new THREE.MeshBasicMaterial({ color: 0xffd25a, transparent: true, opacity: 0.3, toneMapped: false }));
      lamp.position.set(x, ground + 13, z);
      g.add(post, lamp);
      lamps.push(lamp);
    }
    return {
      object: g,
      update: (_dt, t) => {
        const head = (t * 2.5) % (count + 3);
        lamps.forEach((l, i) => {
          const d = head - i;
          const on = d >= 0 && d < 3 ? 1 - d / 3 : 0;
          (l.material as THREE.MeshBasicMaterial).opacity = 0.25 + 0.75 * on;
          l.scale.setScalar(1 + 0.5 * on);
        });
      },
    };
  },

  // ゆっくり昇っていく空の灯り。高く昇ると消えて、地上近くからまた昇りはじめる
  lanterns(def, ctx) {
    const g = new THREE.Group();
    const x0 = num(def.params.x, 0);
    const z0 = num(def.params.z, 0);
    const spread = num(def.params.spread, 300);
    const count = num(def.params.count, 18);
    const rise = num(def.params.rise, 120);
    const r = rng(num(def.params.seed, 1));
    const ground = ctx.world.terrainHeight(x0, z0);
    const items: { m: THREE.Mesh; x: number; z: number; phase: number; speed: number }[] = [];
    for (let i = 0; i < count; i++) {
      const m = new THREE.Mesh(
        new THREE.CylinderGeometry(1.6, 1.1, 2.6, 8, 1, true),
        new THREE.MeshBasicMaterial({ color: 0xffb347, transparent: true, opacity: 0, side: THREE.DoubleSide, toneMapped: false, depthWrite: false }),
      );
      g.add(m);
      items.push({ m, x: x0 + (r() - 0.5) * spread, z: z0 + (r() - 0.5) * spread, phase: r(), speed: 0.012 + r() * 0.01 });
    }
    return {
      object: g,
      update: (_dt, t) => {
        const w = ctx.wind();
        for (const it of items) {
          const u = (it.phase + t * it.speed) % 1;
          it.m.position.set(it.x + w.x * u * 40, ground + 15 + u * rise, it.z + w.z * u * 40);
          it.m.scale.setScalar(1 + Math.sin(t * 5 + it.phase * 20) * 0.06);
          (it.m.material as THREE.MeshBasicMaterial).opacity = Math.min(1, u * 8) * Math.min(1, (1 - u) * 4) * 0.9;
        }
      },
    };
  },

  // 道ぞいに立つ旗の列。風になびき、風上から風下へ向きが変わる。南から滑走路へ向かう目印になる
  pennants(def, ctx) {
    const g = new THREE.Group();
    const x0 = num(def.params.x, 0);
    const z0 = num(def.params.z, 0);
    const dz = num(def.params.dz, -100);
    const count = num(def.params.count, 6);
    const colors = [0xe8503a, 0xf2f2f2, 0x3a8fd9];
    const flags: { pivot: THREE.Group; phase: number }[] = [];
    for (let i = 0; i < count; i++) {
      const x = x0;
      const z = z0 + dz * i;
      const ground = ctx.world.terrainHeight(x, z);
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.18, 12, 6), new THREE.MeshStandardMaterial({ color: 0xe6e6e6, roughness: 0.4, metalness: 0.5 }));
      pole.position.set(x, ground + 6, z);
      const pivot = new THREE.Group();
      pivot.position.set(x, ground + 11, z);
      const tri = new THREE.Mesh(
        new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0.9, 0), new THREE.Vector3(0, -0.9, 0), new THREE.Vector3(5, 0, 0)]),
        new THREE.MeshStandardMaterial({ color: colors[i % colors.length], roughness: 0.8, side: THREE.DoubleSide }),
      );
      pivot.add(tri);
      g.add(pole, pivot);
      flags.push({ pivot, phase: i * 0.7 });
    }
    return {
      object: g,
      update: (_dt, t) => {
        const w = ctx.wind();
        const yaw = Math.atan2(-w.z, w.x);
        for (const f of flags) {
          f.pivot.rotation.y = yaw + Math.sin(t * 3 + f.phase) * 0.18;
          f.pivot.rotation.z = Math.sin(t * 4.3 + f.phase * 2) * 0.08;
        }
      },
    };
  },

  // 地面に並ぶ道しるべの灯り。光が滑走路のほうへ順に走り、低く飛んでもコースが見える
  guidelights(def, ctx) {
    const g = new THREE.Group();
    const x0 = num(def.params.x, 0);
    const z0 = num(def.params.z, 0);
    const dz = num(def.params.dz, -60);
    const count = num(def.params.count, 12);
    const lamps: THREE.Mesh[] = [];
    for (let i = 0; i < count; i++) {
      const z = z0 + dz * i;
      const ground = ctx.world.terrainHeight(x0, z);
      const m = new THREE.Mesh(new THREE.SphereGeometry(1.2, 8, 6), new THREE.MeshBasicMaterial({ color: 0x7fe8ff, transparent: true, opacity: 0.3 }));
      m.position.set(x0, ground + 1.4, z);
      g.add(m);
      lamps.push(m);
    }
    return {
      object: g,
      update: (_dt, t) => {
        const head = (t * 3) % (count + 4);
        lamps.forEach((m, i) => {
          const d = head - i;
          const k = d >= 0 && d < 4 ? 1 - d / 4 : 0;
          (m.material as THREE.MeshBasicMaterial).opacity = 0.25 + 0.7 * k;
          m.scale.setScalar(1 + 0.8 * k);
        });
      },
    };
  },

  // 滑走路の脇に立つ距離標識。南端からの距離（m）が読めて、離陸の走り出しの目安になる
  markers(def, ctx) {
    const g = new THREE.Group();
    const x = num(def.params.x, 0);
    const z0 = num(def.params.z, 0);
    const dz = num(def.params.dz, -250);
    const count = num(def.params.count, 5);
    for (let i = 1; i <= count; i++) {
      const z = z0 + dz * i;
      const ground = ctx.world.terrainHeight(x, z);
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.3, 6, 6), new THREE.MeshStandardMaterial({ color: 0xf2f2f2, roughness: 0.5 }));
      post.position.set(x, ground + 3, z);
      const label = textSprite(`${Math.abs(dz) * i}m`, { scale: 0.8 });
      label.position.set(x, ground + 9, z);
      g.add(post, label);
    }
    return { object: g };
  },
  // ゆっくり漂う熱気球。風のままに流れ、行き過ぎたら元の位置の反対側から戻ってくる
  balloons(def, ctx) {
    const g = new THREE.Group();
    const r = rng(num(def.params.seed, 1));
    const cx = num(def.params.x, 0);
    const cz = num(def.params.z, 0);
    const spread = num(def.params.spread, 500);
    const alt = num(def.params.alt, 140);
    const count = num(def.params.count, 3);
    const colors = [0xe8503a, 0xf2b630, 0x3a8fd9, 0x58b368, 0xb860c8];
    const items: { root: THREE.Group; off: number }[] = [];
    for (let i = 0; i < count; i++) {
      const root = new THREE.Group();
      const env = new THREE.Mesh(
        new THREE.SphereGeometry(12, 16, 12).scale(1, 1.15, 1),
        new THREE.MeshStandardMaterial({ color: colors[i % colors.length], roughness: 0.8 }),
      );
      env.position.y = 22;
      const band = new THREE.Mesh(
        new THREE.CylinderGeometry(12.1, 12.1, 3, 16, 1, true),
        new THREE.MeshStandardMaterial({ color: 0xfaf6ea, roughness: 0.8, side: THREE.DoubleSide }),
      );
      band.position.y = 22;
      const basket = new THREE.Mesh(new THREE.BoxGeometry(3, 2.4, 3), new THREE.MeshStandardMaterial({ color: 0x8a5a32, roughness: 0.9 }));
      basket.position.y = 2;
      g.add(root);
      root.add(env, band, basket);
      root.position.set(cx + (r() - 0.5) * spread, 0, cz + (r() - 0.5) * spread);
      items.push({ root, off: r() * 10 });
    }
    return {
      object: g,
      update: (dt, t) => {
        const w = ctx.wind();
        for (const it of items) {
          const p = it.root.position;
          p.x += w.x * dt * 0.3 + 0.8 * dt;
          p.z += w.z * dt * 0.3;
          if (p.x > cx + spread) p.x -= spread * 2;
          if (p.x < cx - spread) p.x += spread * 2;
          if (p.z > cz + spread) p.z -= spread * 2;
          if (p.z < cz - spread) p.z += spread * 2;
          p.y = ctx.world.terrainHeight(p.x, p.z) + alt + Math.sin(t * 0.25 + it.off) * 6;
          it.root.rotation.y = t * 0.05 + it.off;
        }
      },
    };
  },
  // 風にたなびく凧。地面の一点から糸でつながり、風上へ流れて揺れる
  kites(def, ctx) {
    const g = new THREE.Group();
    const r = rng(num(def.params.seed, 1));
    const cx = num(def.params.x, 0);
    const cz = num(def.params.z, 0);
    const alt = num(def.params.alt, 60);
    const count = num(def.params.count, 3);
    const colors = [0xe8503a, 0xf2b630, 0x3a8fd9, 0x58b368];
    const items: { root: THREE.Group; off: number; bx: number; bz: number; line: THREE.Mesh }[] = [];
    for (let i = 0; i < count; i++) {
      const root = new THREE.Group();
      const body = new THREE.Mesh(
        new THREE.CircleGeometry(4, 4),
        new THREE.MeshStandardMaterial({ color: colors[i % colors.length], roughness: 0.8, side: THREE.DoubleSide }),
      );
      body.scale.set(0.8, 1.2, 1);
      const tail = new THREE.Mesh(new THREE.PlaneGeometry(0.8, 9), new THREE.MeshStandardMaterial({ color: 0xfaf6ea, side: THREE.DoubleSide }));
      tail.position.y = -9;
      const line = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 1, 3), new THREE.MeshBasicMaterial({ color: 0xffffff }));
      root.add(body, tail);
      g.add(root, line);
      const bx = cx + (r() - 0.5) * 120;
      const bz = cz + (r() - 0.5) * 120;
      items.push({ root, off: r() * 10, bx, bz, line });
    }
    const up = new THREE.Vector3(0, 1, 0);
    return {
      object: g,
      update: (_dt, t) => {
        const w = ctx.wind();
        for (const it of items) {
          const ground = ctx.world.terrainHeight(it.bx, it.bz);
          const sway = Math.sin(t * 0.8 + it.off);
          const p = new THREE.Vector3(it.bx + w.x * 4 + sway * 6, ground + alt + Math.sin(t * 0.5 + it.off) * 4, it.bz + w.z * 4);
          it.root.position.copy(p);
          it.root.rotation.z = sway * 0.25;
          it.root.rotation.y = Math.atan2(w.x, w.z) + 0.2;
          const a = new THREE.Vector3(it.bx, ground + 1, it.bz);
          const d = p.clone().sub(a);
          it.line.position.copy(a).addScaledVector(d, 0.5);
          it.line.scale.set(1, Math.max(0.01, d.length()), 1);
          it.line.quaternion.setFromUnitVectors(up, d.normalize());
        }
      },
    };
  },
};

export const SCENERY_KINDS = Object.keys(SCENERY_BUILDERS);

export function buildScenery(defs: SceneryDef[], ctx: SceneryContext): SceneryObject[] {
  const out: SceneryObject[] = [];
  for (const d of defs) {
    const b = SCENERY_BUILDERS[d.kind];
    if (!b) continue;
    try {
      out.push(b(d, ctx));
    } catch (e) {
      console.warn('scenery failed', d.id, e);
    }
  }
  return out;
}
