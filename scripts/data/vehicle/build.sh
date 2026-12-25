#!/bin/bash
# 乗り物の形と塗りを作り直す。使い方: build.sh <作業フォルダ> <名前,名前|all> [paint|pack]（paint = 塗りから、pack = 書き出しだけ）
# BLENDER（Blender 4.2 の入口）、PYTHON（numpy・numba・pillow・scipy の入った Python）、GLTFPACK（gltfpack 1.x）を環境変数で渡せる
set -e
H=$(cd "$(dirname "$0")" && pwd); W=$1; N=$2; O=$H/../../../public/data/vehicle
mkdir -p "$W" "$O"
if [ -z "$3" ]; then "${BLENDER:-blender}" -b -P "$H/build.py" -- "$W" "$N" 2>&1 | grep -E "^BUILT|Error|error|Traceback|File " || true; fi
[ "$3" = pack ] || "${PYTHON:-python3}" "$H/paint.py" "$W" "$O" "$N"
[ "$N" = all ] && N=$(cd "$W" && ls *.raw.glb | sed 's/.raw.glb//' | paste -sd,)
for n in ${N//,/ }; do
  # 塗りの画像は別に読むので、材質から参照されない UV も残し（-kv）、倍率の要らない小数のまま置く（-vtf）
  t=$(python3 -c "import json,struct;b=open('$W/$n.raw.glb','rb').read();n=struct.unpack('<I',b[12:16])[0];g=json.loads(b[20:20+n]);print(sum(g['accessors'][p['indices']]['count']//3 for m in g['meshes'] for p in m['primitives']))")
  [ "$n" = prop ] && k=1 || k=0.7  # 一番近くで見るプロペラ機のほかは、見た目に出ない範囲（大きさの 0.08 %）で減らす
  ${GLTFPACK:-npx gltfpack} -i "$W/$n.raw.glb" -o "$O/$n-full.glb" -cc -kn -km -kv -vtf -vp 14 -vn 10 -si $k -se 0.0008
  # 低の設定は 6 千三角形ほどに減らす
  ${GLTFPACK:-npx gltfpack} -i "$W/$n.raw.glb" -o "$O/$n-lite.glb" -cc -kn -km -kv -vtf -vp 12 -vn 8 -si "$(python3 -c "print(min(1, 6000/$t))")" -se 0.03
done
