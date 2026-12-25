// 3D都市モデル（Project PLATEAU）つくば市 2023 年度の建物のうち、近景とそのまわりの分を取得し、
// ゲームの座標の三角形（写真なし）にして .cache/plateau-outer に置く。
// 使い方: cd scripts/data && npm i && node plateau-outer.mjs   （続けて build-outskirts.py を実行する）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import draco3d from 'draco3dgltf';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const CACHE = path.join(ROOT, '.cache/plateau-outer');
const TILES = path.join(CACHE, 'lod2');
const BASE = 'https://assets.cms.plateau.reearth.io/assets/44/60c228-5d7c-426d-8cbd-13407ee83578/08220_tsukuba-shi_city_2023_citygml_2_op_bldg_3dtiles_lod2/';
const HEADERS = { 'User-Agent': 'tile-fetch/1.0' };
const ORIGIN = { lat: 36.106, lon: 140.102 };
const DEG = Math.PI / 180;
const M_LAT = 110950;
const M_LON = 111320 * Math.cos(ORIGIN.lat * DEG);
/** 取る範囲（原点から東西・南北へ [m]）。build-outskirts.py と同じ値 */
const HALF = { x: 5300, z: 6000 };
const AREA = { south: ORIGIN.lat - HALF.z / M_LAT, north: ORIGIN.lat + HALF.z / M_LAT, west: ORIGIN.lon - HALF.x / M_LON, east: ORIGIN.lon + HALF.x / M_LON };

const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'draco3d.decoder': await draco3d.createDecoderModule() });

/** ECEF → ゲームの座標（x = 東、y = 楕円体高、z = 南） */
function toGame(x, y, z) {
  const A = 6378137;
  const F = 1 / 298.257223563;
  const E2 = F * (2 - F);
  const lon = Math.atan2(y, x);
  const p = Math.hypot(x, y);
  let lat = Math.atan2(z, p * (1 - E2));
  let h = 0;
  for (let i = 0; i < 6; i++) {
    const n = A / Math.sqrt(1 - E2 * Math.sin(lat) ** 2);
    h = p / Math.cos(lat) - n;
    lat = Math.atan2(z, p * (1 - (E2 * n) / (n + h)));
  }
  return [(lon / DEG - ORIGIN.lon) * M_LON, h, -(lat / DEG - ORIGIN.lat) * M_LAT];
}

async function download() {
  fs.mkdirSync(TILES, { recursive: true });
  const tileset = await (await fetch(BASE + 'tileset.json', { headers: HEADERS })).json();
  const uris = new Set();
  const walk = (t) => {
    const uri = t.content?.uri ?? t.content?.url;
    const [w, s, e, n] = t.boundingVolume.region.map((v) => v / DEG);
    if (uri && !t.children?.length && e > AREA.west && w < AREA.east && n > AREA.south && s < AREA.north) uris.add(uri);
    t.children?.forEach(walk);
  };
  walk(tileset.root);
  const queue = [...uris];
  const files = queue.map((u) => path.join(TILES, path.basename(u)));
  await Promise.all(
    Array.from({ length: 8 }, async () => {
      for (let uri = queue.pop(); uri; uri = queue.pop()) {
        const file = path.join(TILES, path.basename(uri));
        if (fs.existsSync(file)) continue;
        const res = await fetch(BASE + uri, { headers: HEADERS });
        if (!res.ok) throw new Error(`${uri}: ${res.status}`);
        const body = Buffer.from(await res.arrayBuffer());
        fs.writeFileSync(`${file}.part`, body);
        fs.renameSync(`${file}.part`, file);
      }
    }),
  );
  return files.sort();
}

/** b3dm から glTF と属性表を取り出す。CESIUM_RTC（座標の中心）は読めない拡張なので、先に外しておく。写真は使わないので捨てる */
async function readB3dm(file) {
  const b = fs.readFileSync(file);
  const [ftJson, ftBin, btJson, btBin] = [12, 16, 20, 24].map((o) => b.readUInt32LE(o));
  const at = 28 + ftJson + ftBin;
  const table = JSON.parse(b.subarray(at, at + btJson).toString('utf8'));
  const glb = b.subarray(at + btJson + btBin);
  const jsonLength = glb.readUInt32LE(12);
  const json = JSON.parse(glb.subarray(20, 20 + jsonLength).toString('utf8'));
  const center = json.extensions?.CESIUM_RTC?.center ?? [0, 0, 0];
  delete json.extensions?.CESIUM_RTC;
  for (const k of ['extensionsUsed', 'extensionsRequired']) json[k] = (json[k] ?? []).filter((x) => x !== 'CESIUM_RTC');
  let text = Buffer.from(JSON.stringify(json));
  text = Buffer.concat([text, Buffer.alloc((4 - (text.length % 4)) % 4, ' ')]);
  const rest = glb.subarray(20 + jsonLength);
  const head = Buffer.alloc(20);
  [0x46546c67, 2, 20 + text.length + rest.length, text.length, 0x4e4f534a].forEach((v, i) => head.writeUInt32LE(v, i * 4));
  return { table, center, doc: await io.readBinary(new Uint8Array(Buffer.concat([head, text, rest]))) };
}

const buildings = [];
const chunks = [];
const seen = new Set();
let offset = 0;
for (const file of await download()) {
  const { table, center, doc } = await readB3dm(file);
  const parts = new Map();
  for (const mesh of doc.getRoot().listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      const pos = prim.getAttribute('POSITION').getArray();
      const batch = prim.getAttribute('_BATCHID').getArray();
      const index = prim.getIndices().getArray();
      const game = [];
      // 3D Tiles の glTF は Y が上。Z が上の ECEF に戻してから中心を足す
      for (let i = 0; i < pos.length; i += 3) game.push(toGame(pos[i] + center[0], -pos[i + 2] + center[1], pos[i + 1] + center[2]));
      for (let k = 0; k < index.length; k++) {
        const id = batch[index[k - (k % 3)]];
        if (!parts.has(id)) parts.set(id, []);
        parts.get(id).push(...game[index[k]]);
      }
    }
  }
  for (const [i, v] of parts) {
    const id = table.gml_id[i];
    if (seen.has(id)) continue;
    seen.add(id);
    const data = new Float32Array(v);
    chunks.push(Buffer.from(data.buffer));
    // 三角形 1 つ = 3 頂点 × (x, y, z)
    buildings.push({ cls: table['bldg:class']?.[i], use: table['bldg:usage']?.[i], tri: offset, n: data.length / 9 });
    offset += data.length / 9;
  }
}
fs.writeFileSync(path.join(CACHE, 'bldg.bin'), Buffer.concat(chunks));
fs.writeFileSync(path.join(CACHE, 'bldg.json'), JSON.stringify(buildings));
console.log(`建物 ${buildings.length} 棟、三角形 ${offset}`);
