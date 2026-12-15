// A rotary-arm stretch wrapper drawn over a scenario's station: posts, a beam
// and an arm that circles the pallet with a film roll while the station works.
// The arm's angle comes from the time, so it is the same however t was reached.
import { BoxGeometry, CylinderGeometry, Group, Mesh, MeshStandardMaterial } from 'three';
import { Station } from '../core/equipment/station.js';
import type { FlowView } from '../three/view.js';
import type { CinemaActor } from './director.js';

export interface StretchWrapperOptions {
  /** Turns a minute. Default 12. */
  rpm?: number;
  /** Clear height under the arm, m. Default 2.4. */
  height?: number;
  /** Reach of the arm from the pallet's middle, m. Default 1.15. */
  reach?: number;
  color?: number;
}

/** A stretch wrapper at a station: an actor for `attachCinema` (`update`), and its group. */
export interface StretchWrapper {
  group: Group;
  update: CinemaActor;
  dispose(): void;
}

/** Draw a rotary-arm stretch wrapper over station `id`; it turns while the station is working. */
export function stretchWrapper(view: FlowView, id: string, opts: StretchWrapperOptions = {}): StretchWrapper {
  const node = [...view.sim.nodes].find((n) => n.id === id);
  if (!(node instanceof Station)) throw new RangeError(`stretchWrapper: no station "${id}" in this scenario`);
  const H = opts.height ?? 2.4;
  const R = opts.reach ?? 1.15;
  const rpm = opts.rpm ?? 12;
  for (const [k, v] of [['height', H], ['reach', R], ['rpm', rpm]] as const) if (!(v > 0) || !Number.isFinite(v)) throw new RangeError(`stretchWrapper: ${k} must be > 0, got ${String(v)}`);
  const group = new Group();
  group.name = `wrapper:${id}`;
  const frame = new MeshStandardMaterial({ color: opts.color ?? 0xe0a526, roughness: 0.5, metalness: 0.3 });
  const steel = new MeshStandardMaterial({ color: 0x4a5058, roughness: 0.5, metalness: 0.5 });
  const film = new MeshStandardMaterial({ color: 0xe8f2f7, roughness: 0.15, transparent: true, opacity: 0.75 });
  const box = (m: MeshStandardMaterial, w: number, h: number, d: number, x: number, y: number, z: number, to: Group) => {
    const b = new Mesh(new BoxGeometry(w, h, d), m);
    b.position.set(x, y, z);
    b.castShadow = true;
    to.add(b);
  };
  // Posts stand across the flow, clear of the arm, with a beam over the middle.
  const side = R + 0.35;
  for (const s of [-1, 1]) {
    box(frame, 0.16, H + 0.35, 0.16, 0, (H + 0.35) / 2, s * side, group);
    box(steel, 0.5, 0.04, 0.36, 0, 0.02, s * side, group);
  }
  box(frame, 0.2, 0.2, side * 2 + 0.16, 0, H + 0.4, 0, group);
  const arm = new Group();
  arm.name = 'arm';
  box(steel, R, 0.1, 0.12, R / 2, H + 0.24, 0, arm);
  box(steel, 0.1, H - 0.1, 0.1, R, (H - 0.1) / 2 + 0.3, 0, arm);
  const roll = new Group();
  const reel = new Mesh(new CylinderGeometry(0.11, 0.11, 0.5, 20), film);
  reel.castShadow = true;
  reel.position.set(R - 0.17, 0, 0);
  roll.add(reel);
  arm.add(roll);
  group.add(arm);
  const f = node.frame;
  group.position.set(f.origin.x, f.origin.y, f.origin.z);
  group.rotation.y = -f.yaw;
  view.scene.add(group);
  return {
    group,
    update(t) {
      const s = [...view.sim.nodes].find((n) => n.id === id) as Station | undefined;
      const working = !!s && s.occupancy > 0;
      // Parked square to the flow between pallets; the film climbs and falls as it turns.
      const turns = (t * rpm) / 60;
      arm.rotation.y = working ? -turns * Math.PI * 2 : Math.PI / 2;
      roll.position.y = 0.45 + (working ? 0.5 - 0.5 * Math.cos((turns / 4) * Math.PI * 2) : 0) * 0.7;
    },
    dispose() {
      group.removeFromParent();
      group.traverse((o) => (o as Mesh).geometry?.dispose());
      for (const m of [frame, steel, film]) m.dispose();
    },
  };
}
