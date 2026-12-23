// openflow3d/equipment-extra/three (experimental): procedural 3D for the stacker
// crane, the cube grid and the tugger train, in the style of the built-in
// equipment. Importing it registers the renderers with every view.
import { Group, type Material, Mesh, type Object3D } from 'three';
import type { FlowNode } from '../core/load.js';
import { type BuildContext, type EquipmentRenderer, registerRenderer } from '../three/equipment.js';
import { applyYawPitch, boxMatrix, unitBox } from '../three/geometry.js';
import { instanced, shadow } from '../three/handling.js';
import { StackerCrane } from './stacker.js';

const BOX = unitBox();

/** A box from (x0, y0, z0) to (x1, y1, z1), in its parent's frame. */
function box(m: Material, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): Mesh {
  const mesh = new Mesh(BOX, m);
  mesh.applyMatrix4(boxMatrix(x0, y0, z0, x1, y1, z1));
  return mesh;
}

function root(kind: string, node: FlowNode & { frame: { origin: { x: number; y: number; z: number }; yaw: number } }): Group {
  const g = new Group();
  g.name = `${kind}:${node.id}`;
  g.position.set(node.frame.origin.x, node.frame.origin.y, node.frame.origin.z);
  applyYawPitch(g, node.frame.yaw);
  return g;
}

// ---------------------------------------------------------------- stacker crane

/** Racks either side of the aisle, the floor and top rails, the P/D conveyors, and the crane: a mast that travels and a carriage that lifts. */
export const stackerRenderer: EquipmentRenderer = (node, ctx: BuildContext) => {
  if (!(node instanceof StackerCrane)) return null;
  const c = node;
  const t = ctx.theme;
  const g = root('stacker', c);
  const L = c.bays * c.bayPitch;
  const top = c.levelY(c.levels - 1) + c.levelHeight * 0.6;
  const steel = ctx.material(t.upright, { metalness: 0.4, roughness: 0.5 });
  const uprights = [];
  const beams = [];
  for (const side of [-1, 1]) {
    for (const z of [0.75, 1.75]) {
      for (let b = 0; b <= c.bays; b++) uprights.push(boxMatrix(b * c.bayPitch - 0.04, 0, side * z - 0.04, b * c.bayPitch + 0.04, top, side * z + 0.04));
      for (let l = 0; l < c.levels; l++) {
        const y = c.levelY(l);
        beams.push(boxMatrix(0, y - 0.1, side * z - 0.03, L, y - 0.01, side * z + 0.03));
      }
    }
  }
  g.add(instanced(uprights, steel), instanced(beams, ctx.material(t.beam, { roughness: 0.6 })));
  const rail = ctx.material(t.frame, { metalness: 0.5 });
  g.add(box(rail, -0.6, 0, -0.08, L + 0.4, 0.12, 0.08), box(rail, -0.6, top + 0.3, -0.06, L + 0.4, top + 0.4, 0.06));
  const belt = ctx.material(t.belt, { roughness: 0.8 });
  for (const z of [-0.7, 0.7]) g.add(box(belt, -1.2 - (z < 0 ? c.inputCapacity : c.outputCapacity) * 1.4 + 0.6, c.pdHeight - 0.08, z - 0.45, -0.5, c.pdHeight, z + 0.45));
  // The crane: two masts on a travelling base, the carriage with its forks between them.
  const crane = new Group();
  crane.name = `stacker:${c.id}:crane`;
  const body = ctx.material(t.lift, { metalness: 0.4 });
  crane.add(box(body, -0.7, 0.12, -0.35, 0.7, 0.45, 0.35));
  for (const x of [-0.55, 0.45]) crane.add(box(body, x, 0.45, -0.12, x + 0.1, top + 0.3, 0.12));
  const carriage = new Group();
  carriage.name = 'carriage';
  carriage.add(box(ctx.material(t.shuttle, { metalness: 0.3, roughness: 0.4 }), -0.45, -0.12, -0.55, 0.45, -0.02, 0.55));
  crane.add(carriage);
  g.add(crane);
  const update = (n: FlowNode) => {
    const p = (n as StackerCrane).carriage();
    crane.position.x = p.x;
    carriage.position.y = p.y;
  };
  update(c);
  return { object: shadow(g as Object3D), update };
};

/** The renderers of openflow3d/equipment-extra, for a view's `renderers` option (importing this entry registers them anyway). */
export const equipmentExtraRenderers: EquipmentRenderer[] = [stackerRenderer];

for (const r of equipmentExtraRenderers) registerRenderer(r);
