// A rotary-arm stretch wrapper drawn over a scenario's station: posts, a beam
// and an arm that circles the pallet with a film roll while the station works.
// The arm's angle comes from the time, so it is the same however t was reached.
import { BoxGeometry, CylinderGeometry, Euler, Group, InstancedMesh, Matrix4, Mesh, MeshStandardMaterial, Quaternion, Vector3 } from 'three';
import type { FlowNode, Load } from '../core/load.js';
import type { PalletStack } from '../core/equipment/palletizer.js';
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
  /** Draw film on each pallet as it is wrapped, and after. Default false. */
  film?: boolean;
  /** With `film`: how far a load is drawn from where the simulation has it (a forklift or a moving truck has it), or null. */
  offsetOf?: (id: number) => Matrix4 | null;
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

  // Film: a clear sleeve on the pallet here, as high as the roll has been, and on every one that has left.
  const sleeve = new MeshStandardMaterial({ color: 0xf4fafc, roughness: 0.08, metalness: 0.1, transparent: true, opacity: 0.3, depthWrite: false });
  const sleeves = opts.film ? new InstancedMesh(new BoxGeometry(1, 1, 1), sleeve, 64) : null;
  if (sleeves) {
    sleeves.name = `film:${id}`;
    sleeves.frustumCulled = false;
    sleeves.receiveShadow = true;
    view.scene.add(sleeves);
  }
  /** When a load came to the wrapper, from its own history; null if it never did or keeps none. */
  const came = (l: Load) => l.history.find((e) => e.at === id && e.event === 'enter')?.t ?? null;
  const wrap = (t: number) => {
    if (!sleeves) return;
    let k = 0;
    const put = (l: Load, share: number) => {
      const p = k < 64 && share > 0.02 ? view.sim.poseOf(l) : null;
      if (!p) return;
      // As high as what is on it, where that is known.
      const on = (l.data as { stack?: PalletStack } | undefined)?.stack;
      const full = on ? on.deck + Math.ceil(on.cases / Math.max(1, on.cols * on.rows)) * on.size[2] : l.height;
      const h = full * share;
      // Round the cases, which may stand in from the pallet's edges.
      const [cl, cw] = on ? (on.turned ? [on.size[1], on.size[0]] : [on.size[0], on.size[1]]) : [l.length, l.width];
      const wide = on ? { l: ((on.cols - 1) / on.cols) * l.length + cl, w: ((on.rows - 1) / on.rows) * l.width + cw } : { l: l.length, w: l.width };
      const m = new Matrix4().compose(new Vector3(p.x, p.y + 0.02 + h / 2, p.z), new Quaternion().setFromEuler(new Euler(0, -p.yaw, 0)), new Vector3(wide.l + 0.01, h - 0.01, wide.w + 0.01));
      const off = opts.offsetOf?.(l.id);
      sleeves.setMatrixAt(k++, off ? m.premultiply(off) : m);
    };
    for (const l of view.sim.loads) {
      const at = came(l);
      // The roll climbs in two turns.
      if (at !== null) put(l, l.holder?.id === id ? Math.min(1, ((t - at) * rpm) / 120) : 1);
    }
    sleeves.count = k;
    sleeves.visible = k > 0;
    sleeves.instanceMatrix.needsUpdate = true;
  };
  return {
    group,
    update(t) {
      const s = [...view.sim.nodes].find((n) => n.id === id) as Station | undefined;
      const working = !!s && s.occupancy > 0;
      // Parked square to the flow between pallets; the film climbs and falls as it turns.
      const on = working ? [...view.sim.loads].find((l) => l.holder === s) : undefined;
      const turns = ((t - ((on && came(on)) ?? 0)) * rpm) / 60;
      arm.rotation.y = Math.PI / 2 - (working ? turns * Math.PI * 2 : 0);
      roll.position.y = 0.45 + (working ? 0.5 - 0.5 * Math.cos((turns / 4) * Math.PI * 2) : 0) * 0.7;
      wrap(t);
    },
    dispose() {
      group.removeFromParent();
      group.traverse((o) => (o as Mesh).geometry?.dispose());
      sleeves?.removeFromParent();
      sleeves?.geometry.dispose();
      sleeves?.dispose();
      for (const m of [frame, steel, film, sleeve]) m.dispose();
    },
  };
}
