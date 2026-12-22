// openflow3d/operations/three (experimental): draws what openflow3d/operations adds.
import { Group, type Matrix4 } from 'three';
import { StorageAisle } from '../core/equipment/storage.js';
import type { Load } from '../core/load.js';
import type { EquipmentRenderer } from '../three/equipment.js';
import { applyYawPitch, boxMatrix } from '../three/geometry.js';
import { instanced } from '../three/handling.js';
import type { FlowView, ViewMarker } from '../three/view.js';
import type { BuiltOperations } from './build.js';
import { DOOR_COLORS, DOOR_STATUS, LATE_COLOR } from './door-look.js';
import type { Problem } from './find-problems.js';
import { PickArea } from './pick-area.js';
import { STOCK_COLORS } from './stock-look.js';
import { type DoorStatus, doorStates } from './site-state.js';

/** As in `PickArea.height`. */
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
  const top = a.height;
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

/**
 * Take a view to a problem from `findProblems`: to the moment it began to be at
 * its worst, looking at where that was. The view must show the same site with
 * the same seed, from a timeline (`operationsTimeline`) so that it can go back.
 * A problem without a place keeps the camera where it is.
 */
export function showProblem(view: FlowView, problem: Problem, opts: { /** Metres from the place. Default 14. */ distance?: number } = {}): void {
  const d = opts.distance ?? 14;
  if (!(typeof d === 'number' && Number.isFinite(d) && d > 0)) throw new RangeError(`showProblem: distance must be a number of metres above 0, not ${String(d)}`);
  view.seek(problem.from);
  if (!problem.position) return;
  const [x, y, z] = problem.position;
  // From above and the side: for a door that isn't turned, from inside the hall.
  view.setCamera({ x: x + d * 0.6, y: y + d * 0.6, z: z + d * 0.55 }, { x, y: y + 1, z });
}

/**
 * The colours of `<StockView>` for the loads in the racks, for the `colorOf`
 * option of a view: held stock apart, and with an item chosen, that item
 * standing out from the rest. `item` is asked for each frame. Other loads keep
 * their own colour.
 */
export function stockColors(item: () => string | undefined = () => undefined): (load: Load) => number | undefined {
  return (load) => {
    const aisle = load.holder;
    if (!(aisle instanceof StorageAisle) || aisle.locate(load)?.at !== 'slot') return undefined;
    const want = item();
    if (want !== undefined) return load.data.sku === want ? (aisle.heldFor(load) === undefined ? STOCK_COLORS.item : STOCK_COLORS.held) : STOCK_COLORS.faded;
    return aisle.heldFor(load) === undefined ? STOCK_COLORS.stock : STOCK_COLORS.held;
  };
}

/**
 * A label over every dock door with the state `<DoorBoard>` shows, for
 * `view.setMarkers(doorMarkers(site))`. With a timeline give a function,
 * `() => timeline.context`. Late doors are red and say so.
 */
export function doorMarkers(site: BuiltOperations | (() => BuiltOperations), opts: { /** Names in another language. */ status?: Partial<Record<DoorStatus, string>>; late?: string } = {}): () => ViewMarker[] {
  return () => {
    const s = typeof site === 'function' ? site() : site;
    return doorStates(s).map((d, i) => {
      const at = s.doors[i]!.frame.origin;
      const name = opts.status?.[d.status] ?? DOOR_STATUS[d.status];
      const work = d.total ? ` ${d.done}/${d.total}` : '';
      return { at: { x: at.x, y: at.y + 4.6, z: at.z }, text: `${d.id}: ${name}${d.truck === undefined ? '' : ` ${d.truck}`}${work}${d.late ? ` (${opts.late ?? 'late'})` : ''}`, color: d.late ? LATE_COLOR : DOOR_COLORS[d.status] };
    });
  };
}

/**
 * Keep a second view at the time of the first: the same moment, playing or
 * paused alike, at the same speed and, unless `camera` is false, from the same
 * place. For the site as it is beside the same day with a truck late
 * (`delayTimelines`). Drive the first; the second follows it. Returns a
 * function that ends it.
 */
export function linkViews(lead: FlowView, other: FlowView, opts: { /** Follow the camera too. Default true. */ camera?: boolean; /** Seconds the second may drift while both play. Default 1. */ drift?: number } = {}): () => void {
  if (!lead || typeof lead.on !== 'function' || !other || typeof other.on !== 'function') throw new TypeError('linkViews: give two FlowViews');
  if (lead === other) throw new Error('linkViews: give two different views');
  const drift = opts.drift ?? 1;
  if (!(typeof drift === 'number' && Number.isFinite(drift) && drift >= 0)) throw new RangeError(`linkViews: drift must be a number of seconds, 0 or more, not ${String(drift)}`);
  const follow = () => {
    if (other.speed !== lead.speed) other.speed = lead.speed;
    if (lead.playing && !other.playing) other.play();
    else if (!lead.playing && other.playing) other.pause();
    if (Math.abs(other.time - lead.time) > (lead.playing ? drift : 1e-6)) other.seek(lead.time);
    const cam = lead.camera;
    if (opts.camera === false || !('isPerspectiveCamera' in cam)) return;
    const p = cam.position;
    const target = lead.controls.target;
    const o = other.camera.position;
    const ot = other.controls.target;
    if (o.distanceToSquared(p) > 1e-8 || ot.distanceToSquared(target) > 1e-8) other.setCamera({ x: p.x, y: p.y, z: p.z }, { x: target.x, y: target.y, z: target.z });
  };
  follow();
  return lead.on('frame', follow);
}

export { FLOOR_HEAT_KINDS, floorHeat, type FloorHeat, type FloorHeatKind } from './floor-heat.js';
export { EquipmentViewer, POINT_COLORS, equipmentModel, type EquipmentModelOptions, type EquipmentPoint, type EquipmentViewerOptions, type PointMark } from './equipment-viewer.js';
export { follow, labelText, seeThrough, showPaths, taskLabels, type FollowOptions, type LabelText } from './follow.js';
export { zoneNames, zonesOf, type Zone, type ZoneNamesOptions } from './zones.js';
export { scanColors, scanMarkers, type ScanMarkers } from './scan-three.js';
