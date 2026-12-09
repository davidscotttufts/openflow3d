// The renderer for live vehicles (LiveFleet), apart from the other handling
// renderers so the page scripts, which can never have a LiveFleet, leave it
// out (see scripts/build-standalone.mjs). Part of handlingRenderers.
import { Group } from 'three';
import type { FlowNode } from '../core/load.js';
import { LiveFleet } from '../core/live.js';
import type { EquipmentRenderer } from './equipment.js';
import { Movers, shadow } from './handling.js';

/**
 * Live vehicles: bodies at their reported positions, a tote on loaded ones, a
 * red beacon on faulted ones; stale vehicles (not heard from lately) are drawn
 * low and grey. The `vehicle:<kind>` / `vehicle` model slot replaces the body.
 */
export const liveFleetRenderer: EquipmentRenderer = (node, ctx) => {
  if (!(node instanceof LiveFleet)) return null;
  const f = node;
  const g = new Group();
  g.name = `live:${f.id}`;
  const n = f.max;
  const body = f.kind === 'forklift' ? 0xe0882f : f.kind === 'agv' ? 0x4f6d8f : 0x2f3640;
  const bodies = new Movers(n, ctx.material(body, { roughness: 0.5, metalness: 0.2 }), `live:${f.id}:bodies`);
  const stale = new Movers(n, ctx.material(0x9aa0a6, { roughness: 0.8 }), `live:${f.id}:stale`);
  const totes = new Movers(n, ctx.material(ctx.theme.load, { roughness: 0.6 }), `live:${f.id}:loads`);
  const beacons = new Movers(n, ctx.material(0xd93025, { roughness: 0.3 }), `live:${f.id}:faults`);
  g.add(bodies.mesh, stale.mesh, totes.mesh, beacons.mesh);
  const L = f.kind === 'forklift' ? 1.6 : 1.0;
  const W = f.kind === 'forklift' ? 1.0 : 0.7;
  const update = (nd: FlowNode) => {
    let b = 0;
    let s = 0;
    let t = 0;
    let e = 0;
    for (const v of (nd as LiveFleet).vehicles) {
      const { x, y, z } = v.pos;
      if (v.stale) stale.set(s++, x, y, z, v.yaw, L, 0.2, W);
      else bodies.set(b++, x, y, z, v.yaw, L, 0.3, W);
      if (v.loaded) totes.set(t++, x, y + 0.3, z, v.yaw, 0.6, 0.35, 0.4);
      if (v.error) beacons.set(e++, x, y + (v.loaded ? 0.7 : 0.35), z, v.yaw, 0.12, 0.12, 0.12);
    }
    bodies.done(b);
    stale.done(s);
    totes.done(t);
    beacons.done(e);
  };
  update(f);
  return { object: shadow(g), update };
};
