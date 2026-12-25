// 架空の滑走路と、そのまわりの施設。
import * as THREE from 'three';
import { buildAirfieldProps } from './airfieldProps';
import { buildAirfieldSurface } from './airfieldSurface';
import type { BuildContext, WorldPart } from './part';

export async function buildAirfield(ctx: BuildContext): Promise<WorldPart> {
  const group = new THREE.Group();
  group.name = 'airfield';
  const props = buildAirfieldProps(ctx);
  const surface = await buildAirfieldSurface(ctx);
  group.add(surface.object, props.object);
  return { object: group, update: surface.update };
}
