// openflow3d/operations/three (experimental): draws what openflow3d/operations adds.
import { Group, type Matrix4 } from 'three';
import type { EquipmentRenderer } from '../three/equipment.js';
import { applyYawPitch, boxMatrix } from '../three/geometry.js';
import { instanced } from '../three/handling.js';
import { PickArea } from './pick-area.js';

const PICK_LEVEL = 0.55;

/** A pick area: racks with a box in every place either side of each aisle, and the desk. */
export const pickAreaRenderer: EquipmentRenderer = (node, ctx) => {
  if (!(node instanceof PickArea)) return null;
  const a = node;
  const t = ctx.theme;
  const g = new Group();
  g.name = `picks:${a.id}`;
  g.position.set(a.frame.origin.x, a.frame.origin.y, a.frame.origin.z);
  applyYawPitch(g, a.frame.yaw);
  const x0 = a.crossAisle;
  const x1 = x0 + a.bays * a.bayPitch;
  const depth = a.rackDepth;
  const half = a.aislePitch / 2;
  const top = a.levels * PICK_LEVEL + 0.15;
  const posts: Matrix4[] = [];
  const shelves: Matrix4[] = [];
  const boxes: Matrix4[] = [];
  for (let i = 0; i < a.aisles; i++)
    for (const s of [-1, 1]) {
      // From the line midway to the next aisle, back to back with its rack, in towards this aisle.
      const c = i * a.aislePitch;
      const z0 = Math.min(c + s * (half - 0.02), c + s * (half - depth));
      const z1 = Math.max(c + s * (half - 0.02), c + s * (half - depth));
      for (let b = 0; b <= a.bays; b++) for (const z of [z0 + 0.03, z1 - 0.03]) posts.push(boxMatrix(x0 + b * a.bayPitch - 0.03, 0, z - 0.03, x0 + b * a.bayPitch + 0.03, top, z + 0.03));
      for (let l = 0; l < a.levels; l++) {
        const y = 0.15 + l * PICK_LEVEL;
        shelves.push(boxMatrix(x0, y - 0.05, z0, x1, y, z1));
        for (let b = 0; b < a.bays; b++) boxes.push(boxMatrix(x0 + b * a.bayPitch + 0.12, y, z0 + 0.08, x0 + (b + 1) * a.bayPitch - 0.12, y + PICK_LEVEL * 0.65, z1 - 0.08));
      }
    }
  g.add(instanced(posts, ctx.material(t.upright, { metalness: 0.4, roughness: 0.5 })));
  g.add(instanced(shelves, ctx.material(t.beam, { roughness: 0.6 })));
  g.add(instanced(boxes, ctx.material(0xc9a77a, { roughness: 0.9 })));
  // The desk stands behind the place people walk to.
  const [dx, dz] = a.desk;
  g.add(instanced([boxMatrix(dx - 1.2, 0, dz - 0.8, dx - 0.6, 0.9, dz + 0.8)], ctx.material(t.station)));
  return { object: g };
};
