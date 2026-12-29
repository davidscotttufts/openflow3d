// What the cameras see, with no DOM and no three.js: the floor each camera
// sees (racks, walls and other equipment hide what is behind them), the share
// of each zone that at least one camera sees, blind spots, and which cameras
// see which equipment.
//
// Method: rays. Each floor cell's centre (and each sample point on a piece of
// equipment) is projected into every camera's lens; when it lands inside the
// picture, within the camera's range, the straight line from the camera to
// it is tested against the occluders (boxes). A uniform grid over the floor
// keeps each test to the boxes near the line. This runs in Node (the MCP
// server, the CLI) as well as a page, needs no GPU and gives the same answer
// everywhere; a depth render would be faster for huge grids but depends on
// the GPU's precision and needs a page.
import type { Simulation } from '../core/simulation.js';
import { type Obb, box, obbOf, pointInObb, segmentHitsObb } from '../core/collide/shapes.js';
import { pose } from '../core/math.js';
import { Fleet } from '../core/equipment/fleet.js';
import { Depalletizer, Palletizer } from '../core/equipment/palletizer.js';
import { LoopSorter } from '../core/equipment/sorter.js';
import { Station } from '../core/equipment/station.js';
import { StorageAisle } from '../core/equipment/storage.js';
import { Workstation, WorkstationPort } from '../core/equipment/workstation.js';
import { TruckDock } from '../core/equipment/dock.js';
import { Track } from '../core/track.js';
import { DEFAULT_RANGE, type CameraAxes, type CameraLens, type CameraPose, cameraName, cameraPose, inPicture, isSensitive, lensOf, poseAxes, projectCamera } from './model.js';
import type { CameraKind, CameraPoint, CameraSpec, CamerasFile, FloorPoint } from './spec.js';

const DEG = Math.PI / 180;

/** Something that blocks the view: a box, with the id of what it belongs to. */
export interface Occluder {
  /** The equipment's node id, or the occluder's id from the cameras file. */
  id: string;
  obb: Obb;
}

/** A piece of equipment to check camera visibility of, as sample points. */
export interface EquipmentTarget {
  /** A node id, or `<aisle>/lift/<n>`, `<aisle>/shuttle/<level>`, `<fleet>/<vehicle>`. */
  id: string;
  /** What it is: 'node', 'lift', 'shuttle' or 'vehicle'. */
  group: 'node' | 'lift' | 'shuttle' | 'vehicle';
  points: CameraPoint[];
}

const occ = (id: string, length: number, width: number, height: number, x: number, y: number, z: number, yaw = 0, pitch = 0): Occluder => ({ id, obb: obbOf(box(length, width, height), { x, y, z, yaw, pitch }) });

/**
 * The boxes that block the view: storage racks (each side of an aisle, solid
 * from the floor to the top level, since stored loads fill them), conveyor and
 * sorter beds, station and workstation tables, palletizer frame posts, plus
 * the walls and boxes of the cameras file. Loads, people and vehicles are not
 * included: they move.
 */
export function sceneOccluders(sim: Simulation | null, file?: Pick<CamerasFile, 'occluders'> | null): Occluder[] {
  const out: Occluder[] = [];
  const p = pose();
  const q = pose();
  if (sim)
    for (const n of sim.nodes) {
      if (n instanceof StorageAisle) {
        const f = n.frame;
        const top = n.firstLevel + n.levels * n.levelHeight;
        const deep = n.depth * n.slotDepth;
        const len = n.rackLength;
        for (const side of [-1, 1]) {
          const lx = n.frontLength + len / 2;
          const lz = side * (0.5 + deep / 2);
          out.push(occ(n.id, len, deep, top, f.origin.x + lx * Math.cos(f.yaw) - lz * Math.sin(f.yaw), f.origin.y, f.origin.z + lx * Math.sin(f.yaw) + lz * Math.cos(f.yaw), f.yaw));
        }
      } else if (n instanceof Track || n instanceof LoopSorter) {
        const width = n instanceof Track ? n.width : 1.4;
        const len = n.length;
        const k = Math.max(1, Math.ceil(len / 1));
        for (let i = 0; i < k; i++) {
          n.path.pointAt((i / k) * len, p);
          n.path.pointAt(((i + 1) / k) * len, q);
          const dx = q.x - p.x;
          const dz = q.z - p.z;
          const run = Math.hypot(dx, dz);
          const yaw = run > 1e-9 ? Math.atan2(dz, dx) : p.yaw;
          const pitch = Math.atan2(q.y - p.y, Math.max(run, 1e-9));
          out.push(occ(n.id, Math.hypot(run, q.y - p.y) + 0.02, width + 0.08, 0.14, (p.x + q.x) / 2, (p.y + q.y) / 2 - 0.14, (p.z + q.z) / 2, yaw, pitch));
        }
      } else if (n instanceof Station) {
        const f = n.frame;
        const half = Math.max(0.45, (n.columns * n.slotPitch) / 2 + 0.1);
        if (f.origin.y >= 0.1) out.push(occ(n.id, half * 2, n.rows * n.slotPitch + 0.3, f.origin.y, f.origin.x, 0, f.origin.z, f.yaw));
      } else if (n instanceof WorkstationPort && n.role === 'source') {
        const ws: Workstation = n.station;
        const f = ws.frame;
        out.push(occ(ws.id, 0.9, 2.6, Math.max(0.05, f.origin.y - 0.02), f.origin.x, 0, f.origin.z, f.yaw));
      } else if (n instanceof Palletizer || n instanceof Depalletizer) {
        const f = n.frame;
        for (const x of [-0.95, 0.95])
          for (const z of [-0.75, 0.75]) out.push(occ(n.id, 0.1, 0.1, 2.7, f.origin.x + x * Math.cos(f.yaw) - z * Math.sin(f.yaw), f.origin.y, f.origin.z + x * Math.sin(f.yaw) + z * Math.cos(f.yaw), f.yaw));
      }
    }
  (file?.occluders ?? []).forEach((o, i) => {
    const id = o.id ?? `occluders[${i}]`;
    if (o.type === 'wall') {
      const dx = o.to[0] - o.from[0];
      const dz = o.to[1] - o.from[1];
      out.push(occ(id, Math.hypot(dx, dz), o.thickness ?? 0.2, o.height, (o.from[0] + o.to[0]) / 2, 0, (o.from[1] + o.to[1]) / 2, Math.atan2(dz, dx)));
    } else out.push(occ(id, o.size[0], o.size[1], o.size[2], o.centre[0], o.base ?? 0, o.centre[1], (o.yaw ?? 0) * DEG));
  });
  return out;
}

/**
 * Sample points on each piece of equipment, for the visibility matrix: along
 * conveyors and sorters, round stations, workstations, palletizers and docks,
 * along both faces of each aisle's racks, up each aisle lift and at each
 * shuttle, and at each fleet vehicle where it is now.
 */
export function equipmentTargets(sim: Simulation): EquipmentTarget[] {
  const out: EquipmentTarget[] = [];
  const p = pose();
  const seen = new Set<string>();
  const around = (id: string, f: { origin: { x: number; y: number; z: number }; yaw: number }, r: number, h: number) => {
    if (seen.has(id)) return;
    seen.add(id);
    const pts: CameraPoint[] = [[f.origin.x, Math.max(f.origin.y, 0) + h, f.origin.z]];
    for (let k = 0; k < 4; k++) {
      const a = f.yaw + (k * Math.PI) / 2;
      pts.push([f.origin.x + r * Math.cos(a), Math.max(f.origin.y, 0) + h, f.origin.z + r * Math.sin(a)]);
    }
    out.push({ id, group: 'node', points: pts });
  };
  for (const n of sim.nodes) {
    if (n instanceof Track || n instanceof LoopSorter) {
      const len = n.length;
      const k = Math.max(2, Math.min(24, Math.ceil(len / 2)));
      const pts: CameraPoint[] = [];
      for (let i = 0; i <= k; i++) {
        n.path.pointAt((i / k) * len, p);
        pts.push([p.x, p.y + 0.25, p.z]);
      }
      out.push({ id: n.id, group: 'node', points: pts });
    } else if (n instanceof StorageAisle) {
      const f = n.frame;
      const c = Math.cos(f.yaw);
      const s = Math.sin(f.yaw);
      const at = (lx: number, ly: number, lz: number): CameraPoint => [f.origin.x + lx * c - lz * s, f.origin.y + ly, f.origin.z + lx * s + lz * c];
      const top = n.firstLevel + n.levels * n.levelHeight;
      const deep = n.depth * n.slotDepth;
      const pts: CameraPoint[] = [];
      // The outer faces of the racks (what is seen from the floor beside the aisle) and the aisle's open ends.
      for (let i = 0; i <= 6; i++)
        for (const side of [-1, 1]) for (const h of [0.25, 0.5, 0.75]) pts.push(at(n.frontLength + (i / 6) * n.rackLength, top * h, side * (0.5 + deep + 0.05)));
      for (const h of [0.25, 0.5, 0.75]) pts.push(at(n.frontLength + n.rackLength + 0.05, top * h, 0));
      out.push({ id: n.id, group: 'node', points: pts });
      n.liftStates().forEach((l, i) => {
        const lp: CameraPoint[] = [];
        for (const h of [0.15, 0.35, 0.55, 0.75, 0.95]) for (const dx of [-0.45, 0.45]) lp.push(at(n.liftX + dx, top * h, l.z));
        out.push({ id: `${n.id}/lift/${i}`, group: 'lift', points: lp });
      });
      n.shuttlePositions().forEach((x, i) => out.push({ id: `${n.id}/shuttle/${i}`, group: 'shuttle', points: [at(x, n.levelY(i) + 0.15, 0), at(x - 0.4, n.levelY(i) + 0.15, 0), at(x + 0.4, n.levelY(i) + 0.15, 0)] }));
    } else if (n instanceof Fleet) {
      for (const v of n.vehicles) out.push({ id: `${n.id}/${v.index}`, group: 'vehicle', points: [[v.pos.x, v.pos.y + 0.8, v.pos.z], [v.pos.x + 0.5 * Math.cos(v.yaw), v.pos.y + 0.8, v.pos.z + 0.5 * Math.sin(v.yaw)], [v.pos.x - 0.5 * Math.cos(v.yaw), v.pos.y + 0.8, v.pos.z - 0.5 * Math.sin(v.yaw)]] });
    } else if (n instanceof Station) around(n.id, n.frame, 0.7, 1.1);
    else if (n instanceof WorkstationPort) around(n.station.id, n.station.frame, 0.9, 1.1);
    else if (n instanceof Palletizer || n instanceof Depalletizer) around(n.id, n.frame, 1.0, 1.4);
    else if (n instanceof TruckDock) around(n.id, n.frame, 1.2, 1.5);
  }
  return out;
}

// ------------------------------------------------------------ line of sight

/** The occluders on a floor grid, so a line is tested only against the boxes near it. */
export class SightGrid {
  private readonly cells = new Map<number, number[]>();
  private readonly stamp: Uint32Array;
  private tick = 0;
  private readonly size: number;

  constructor(readonly occluders: readonly Occluder[], cell = 2) {
    this.size = cell;
    this.stamp = new Uint32Array(occluders.length);
    occluders.forEach((o, i) => {
      const [x0, z0, x1, z1] = obbFloorBounds(o.obb);
      for (let gx = Math.floor(x0 / cell); gx <= Math.floor(x1 / cell); gx++)
        for (let gz = Math.floor(z0 / cell); gz <= Math.floor(z1 / cell); gz++) {
          const k = key(gx, gz);
          let list = this.cells.get(k);
          if (!list) this.cells.set(k, (list = []));
          list.push(i);
        }
    });
  }

  /** Index of the first occluder (in list order) that contains the point, or -1. */
  inside(x: number, y: number, z: number): number {
    const list = this.cells.get(key(Math.floor(x / this.size), Math.floor(z / this.size)));
    if (list) for (const i of list) if (pointInObb(this.occluders[i]!.obb, x, y, z)) return i;
    return -1;
  }

  /** True when the straight line from a to b is clear: it passes through no occluder except those that contain a or b. */
  clear(a: CameraPoint, b: CameraPoint): boolean {
    if (++this.tick === 0xffffffff) {
      this.stamp.fill(0);
      this.tick = 1;
    }
    const s = this.size;
    // Walk the grid cells the line crosses in plan (a 2D DDA).
    let gx = Math.floor(a[0] / s);
    let gz = Math.floor(a[2] / s);
    const ex = Math.floor(b[0] / s);
    const ez = Math.floor(b[2] / s);
    const dx = b[0] - a[0];
    const dz = b[2] - a[2];
    const stepX = dx > 0 ? 1 : -1;
    const stepZ = dz > 0 ? 1 : -1;
    const tdx = dx !== 0 ? Math.abs(s / dx) : Infinity;
    const tdz = dz !== 0 ? Math.abs(s / dz) : Infinity;
    let tx = dx !== 0 ? ((dx > 0 ? (gx + 1) * s - a[0] : a[0] - gx * s) / Math.abs(dx)) : Infinity;
    let tz = dz !== 0 ? ((dz > 0 ? (gz + 1) * s - a[2] : a[2] - gz * s) / Math.abs(dz)) : Infinity;
    for (let guard = 0; guard < 100_000; guard++) {
      const list = this.cells.get(key(gx, gz));
      if (list)
        for (const i of list) {
          if (this.stamp[i] === this.tick) continue;
          this.stamp[i] = this.tick;
          const o = this.occluders[i]!.obb;
          if (pointInObb(o, a[0], a[1], a[2]) || pointInObb(o, b[0], b[1], b[2])) continue;
          if (segmentHitsObb(o, a[0], a[1], a[2], b[0], b[1], b[2])) return false;
        }
      if (gx === ex && gz === ez) break;
      if (tx < tz) {
        if (tx > 1) break;
        tx += tdx;
        gx += stepX;
      } else {
        if (tz > 1) break;
        tz += tdz;
        gz += stepZ;
      }
    }
    return true;
  }
}

const key = (gx: number, gz: number) => (gx + 32768) * 65536 + (gz + 32768);

function obbFloorBounds(b: Obb): [number, number, number, number] {
  let x0 = Infinity;
  let z0 = Infinity;
  let x1 = -Infinity;
  let z1 = -Infinity;
  for (const su of [-1, 1])
    for (const sv of [-1, 1])
      for (const sw of [-1, 1]) {
        const x = b.c[0] + su * b.u[0] * b.h[0] + sv * b.v[0] * b.h[1] + sw * b.w[0] * b.h[2];
        const z = b.c[2] + su * b.u[2] * b.h[0] + sv * b.v[2] * b.h[1] + sw * b.w[2] * b.h[2];
        x0 = Math.min(x0, x);
        x1 = Math.max(x1, x);
        z0 = Math.min(z0, z);
        z1 = Math.max(z1, z);
      }
  return [x0, z0, x1, z1];
}

// ------------------------------------------------------------ one camera

/** A camera ready for visibility tests: its pose and lens now. */
export interface PlacedCamera {
  spec: CameraSpec;
  pose: CameraPose;
  lens: CameraLens;
  axes: CameraAxes;
  range: number;
}

/** Each camera's pose and lens now (attached cameras ride their equipment in `sim`). */
export function placeCameras(cameras: readonly CameraSpec[], sim: Simulation | null, ptz?: ReadonlyMap<string, { pan?: number; tilt?: number; zoom?: number }>): PlacedCamera[] {
  return cameras.map((spec) => {
    const head = ptz?.get(spec.id);
    const p = cameraPose(spec, sim, head);
    return { spec, pose: p, lens: lensOf(spec, head?.zoom ?? 1), axes: poseAxes(p), range: spec.range ?? DEFAULT_RANGE };
  });
}

/** True when the camera sees the point: in its picture, within range and nothing in the way. */
export function cameraSees(cam: PlacedCamera, sight: SightGrid, pt: CameraPoint): boolean {
  const pos = cam.pose.position;
  if (Math.hypot(pt[0] - pos[0], pt[1] - pos[1], pt[2] - pos[2]) > cam.range) return false;
  const px = projectCamera(cam.pose, cam.lens, pt, cam.axes);
  if (!px || !inPicture(cam.lens, px.u, px.v)) return false;
  return sight.clear(pos, pt);
}

// ------------------------------------------------------------ coverage

export interface CoverageOptions {
  /** The simulation the cameras' equipment is in (racks, conveyors, …, and attached cameras' carriers). Without it only the file's occluders block the view. */
  sim?: Simulation | null;
  /** Size of a floor cell, metres. Default 0.5. `'auto'` (with `AutoCellCoverageOptions`): see there. */
  cell?: number;
  /** Height above the floor that counts as seen, metres. Default 0 (the floor). */
  height?: number;
  /** The floor area to check, [minX, minZ, maxX, maxZ]. Default: the zones, else the equipment and cameras with 2 m round them. */
  bounds?: [number, number, number, number];
  /** Count sensitive cameras too. Default true: a page's own analysis. The assistant tools pass false unless the host allows them. */
  includeSensitive?: boolean;
  /** Only these cameras (ids). */
  only?: readonly string[];
  /** PTZ heads: pan, tilt and zoom by camera id. */
  ptz?: ReadonlyMap<string, { pan?: number; tilt?: number; zoom?: number }>;
  /** Most floor cells, a whole number 1 or more. Default 400,000. */
  maxCells?: number;
  /** Smallest blind spot reported, square metres. Default 1. */
  minBlindSpot?: number;
}

/** Coverage of one zone. */
export interface ZoneCoverage {
  id: string;
  name: string;
  /** Floor area that could be seen (not under racks or other boxes), m². */
  area: number;
  /** Area at least one camera sees, m². */
  covered: number;
  /** covered / area (0 to 1); 1 for a zone with no open floor. */
  share: number;
  /** Share seen by two cameras or more. */
  twice: number;
}

/** A patch of open floor in a zone that no camera sees. */
export interface BlindSpot {
  zone: string;
  /** m². */
  area: number;
  /** Middle of its cells, [x, z]. */
  centre: FloorPoint;
  /** [minX, minZ, maxX, maxZ]. */
  bounds: [number, number, number, number];
}

/** The result of `cameraCoverage`. */
export interface CoverageResult {
  cell: number;
  height: number;
  /** [minX, minZ, maxX, maxZ] of the grid. */
  bounds: [number, number, number, number];
  cols: number;
  rows: number;
  /** For each cell (row by row, x fastest): how many cameras see it, or 255 where a box stands (no open floor). */
  counts: Uint8Array;
  /** For each camera (by id): 1 for each cell it sees, else 0. */
  footprints: Map<string, Uint8Array>;
  /** The cameras counted, in file order. */
  cameras: { id: string; name: string; kind: CameraKind; sensitive: boolean; area: number }[];
  /** Sensitive cameras left out (0 unless `includeSensitive` is false). */
  sensitiveLeftOut: number;
  zones: ZoneCoverage[];
  /** Largest first. */
  blindSpots: BlindSpot[];
}

/** Cameras to count: sensitive ones only when allowed, and only the listed ones. */
export function camerasCounted(file: Pick<CamerasFile, 'list'>, includeSensitive: boolean, only?: readonly string[]): { list: CameraSpec[]; leftOut: number } {
  let leftOut = 0;
  const list = file.list.filter((c) => {
    if (only && !only.includes(c.id)) return false;
    if (!includeSensitive && isSensitive(c)) {
      leftOut++;
      return false;
    }
    return true;
  });
  return { list, leftOut };
}

/** True when floor point (x, z) is inside the polygon (even-odd rule). */
export function inPolygon(x: number, z: number, poly: readonly FloorPoint[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, zi] = poly[i]!;
    const [xj, zj] = poly[j]!;
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

/**
 * `cameraCoverage`'s options with `cell: 'auto'`: 0.5 m, or the smallest
 * larger cell (in whole centimetres) that keeps the floor under `maxCells`,
 * for bounds not known beforehand. The result's `cell` says which was used.
 * The cell is at most 100 m: a floor too big for that is a RangeError.
 */
export interface AutoCellCoverageOptions extends Omit<CoverageOptions, 'cell'> {
  cell: 'auto';
}

/** For `cell: 'auto'`: 0.5 m, or the smallest larger whole-centimetre cell with at most `max` cells over w × h metres (at most 100 m; a RangeError when even that is too many). */
function autoCell(w: number, h: number, max: number): number {
  const fits = (c: number) => Math.max(1, Math.ceil(w / c)) * Math.max(1, Math.ceil(h / c)) <= max;
  if (fits(0.5)) return 0.5;
  let cm = Math.min(10_000, Math.max(50, Math.ceil(Math.sqrt((w * h) / max) * 100)));
  while (cm < 10_000 && !fits(cm / 100)) cm++;
  if (!fits(cm / 100)) throw new RangeError(`cameraCoverage: with cell 'auto', even the largest cell (100 m) gives more than maxCells (${max}) over ${w} × ${h} m; give smaller bounds or a larger maxCells`);
  return cm / 100;
}

/**
 * The floor the cameras see: per cell, how many cameras see it; per camera,
 * its footprint; per zone, the share covered once and twice; and the blind
 * spots (connected patches of open floor no camera sees), largest first.
 * Cells under a box (a rack, a wall, a table) are not open floor and count
 * in no zone's area. The file is not validated here: use `validateCameras`.
 */
export function cameraCoverage(file: CamerasFile, opts?: CoverageOptions): CoverageResult;
export function cameraCoverage(file: CamerasFile, opts: AutoCellCoverageOptions): CoverageResult;
export function cameraCoverage(file: CamerasFile, opts: CoverageOptions | AutoCellCoverageOptions = {}): CoverageResult {
  const sim = opts.sim ?? null;
  const auto = opts.cell === 'auto';
  let cell = auto ? 0.5 : ((opts.cell as number | undefined) ?? 0.5);
  if (!(cell > 0 && cell <= 100)) throw new RangeError(`cameraCoverage: cell must be metres above 0 (at most 100) or 'auto', got ${opts.cell}`);
  const height = opts.height ?? 0;
  if (!(height >= 0 && height <= 100)) throw new RangeError(`cameraCoverage: height must be metres from 0 to 100, got ${opts.height}`);
  const { list, leftOut } = camerasCounted(file, opts.includeSensitive ?? true, opts.only);
  const cams = placeCameras(list, sim, opts.ptz);
  const occluders = sceneOccluders(sim, file);
  const sight = new SightGrid(occluders);
  const bounds = opts.bounds ?? defaultBounds(file, occluders, cams);
  const [x0, z0, x1, z1] = bounds;
  if (!(x1 > x0 && z1 > z0)) throw new RangeError(`cameraCoverage: bounds must be [minX, minZ, maxX, maxZ] with max above min, got ${JSON.stringify(bounds)}`);
  const max = opts.maxCells ?? 400_000;
  if (!(Number.isInteger(max) && max >= 1)) throw new RangeError(`cameraCoverage: maxCells must be a whole number, 1 or more, got ${opts.maxCells}`);
  if (auto) cell = autoCell(x1 - x0, z1 - z0, max);
  const cols = Math.max(1, Math.ceil((x1 - x0) / cell));
  const rows = Math.max(1, Math.ceil((z1 - z0) / cell));
  if (cols * rows > max) throw new RangeError(`cameraCoverage: ${cols} × ${rows} cells is over the limit of ${max}; use a larger cell (now ${cell} m) or smaller bounds`);
  const counts = new Uint8Array(cols * rows);
  const footprints = new Map<string, Uint8Array>(cams.map((c) => [c.spec.id, new Uint8Array(cols * rows)]));
  const y = height + 0.02;
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      const pt: CameraPoint = [x0 + (c + 0.5) * cell, y, z0 + (r + 0.5) * cell];
      if (sight.inside(pt[0], pt[1], pt[2]) >= 0) {
        counts[i] = 255;
        continue;
      }
      let n = 0;
      for (const cam of cams)
        if (cameraSees(cam, sight, pt)) {
          footprints.get(cam.spec.id)![i] = 1;
          n++;
        }
      counts[i] = Math.min(254, n);
    }
  const zones = file.zones?.length ? file.zones.map((z) => ({ id: z.id, name: z.name ?? z.id, polygon: z.polygon })) : [{ id: 'site', name: 'Site', polygon: [[x0, z0], [x1, z0], [x1, z1], [x0, z1]] as FloorPoint[] }];
  const cellArea = cell * cell;
  const zoneOut: ZoneCoverage[] = [];
  const blind: BlindSpot[] = [];
  const minBlind = opts.minBlindSpot ?? 1;
  for (const z of zones) {
    const inZone = new Uint8Array(cols * rows);
    let open = 0;
    let seen = 0;
    let twice = 0;
    for (let r = 0; r < rows; r++)
      for (let c = 0; c < cols; c++) {
        const i = r * cols + c;
        if (counts[i] === 255 || !inPolygon(x0 + (c + 0.5) * cell, z0 + (r + 0.5) * cell, z.polygon)) continue;
        inZone[i] = 1;
        open++;
        if (counts[i]! >= 1) seen++;
        if (counts[i]! >= 2) twice++;
      }
    zoneOut.push({ id: z.id, name: z.name, area: tidy(open * cellArea), covered: tidy(seen * cellArea), share: open ? tidy(seen / open) : 1, twice: open ? tidy(twice / open) : 1 });
    // Blind spots: 4-connected patches of open, unseen cells in this zone.
    const done = new Uint8Array(cols * rows);
    const stack: number[] = [];
    for (let i = 0; i < cols * rows; i++) {
      if (!inZone[i] || counts[i] !== 0 || done[i]) continue;
      let n = 0;
      let sx = 0;
      let sz = 0;
      let bx0 = Infinity;
      let bz0 = Infinity;
      let bx1 = -Infinity;
      let bz1 = -Infinity;
      stack.push(i);
      done[i] = 1;
      while (stack.length) {
        const k = stack.pop()!;
        const c = k % cols;
        const r = (k - c) / cols;
        n++;
        sx += c;
        sz += r;
        bx0 = Math.min(bx0, c);
        bx1 = Math.max(bx1, c);
        bz0 = Math.min(bz0, r);
        bz1 = Math.max(bz1, r);
        for (const [dc, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
          const cc = c + dc;
          const rr = r + dr;
          if (cc < 0 || rr < 0 || cc >= cols || rr >= rows) continue;
          const kk = rr * cols + cc;
          if (inZone[kk] && counts[kk] === 0 && !done[kk]) {
            done[kk] = 1;
            stack.push(kk);
          }
        }
      }
      const area = n * cellArea;
      if (area + 1e-9 < minBlind) continue;
      blind.push({ zone: z.id, area: tidy(area), centre: [tidy(x0 + (sx / n + 0.5) * cell), tidy(z0 + (sz / n + 0.5) * cell)], bounds: [tidy(x0 + bx0 * cell), tidy(z0 + bz0 * cell), tidy(x0 + (bx1 + 1) * cell), tidy(z0 + (bz1 + 1) * cell)] });
    }
  }
  blind.sort((a, b) => b.area - a.area || a.zone.localeCompare(b.zone) || a.centre[0] - b.centre[0] || a.centre[1] - b.centre[1]);
  return {
    cell,
    height,
    bounds: [x0, z0, x1, z1],
    cols,
    rows,
    counts,
    footprints,
    cameras: cams.map((c) => {
      const f = footprints.get(c.spec.id)!;
      let n = 0;
      for (let i = 0; i < f.length; i++) n += f[i]!;
      return { id: c.spec.id, name: cameraName(c.spec), kind: c.spec.kind, sensitive: isSensitive(c.spec), area: tidy(n * cellArea) };
    }),
    sensitiveLeftOut: leftOut,
    zones: zoneOut,
    blindSpots: blind,
  };
}

const tidy = (v: number) => Math.round(v * 1e6) / 1e6;

function defaultBounds(file: CamerasFile, occluders: readonly Occluder[], cams: readonly PlacedCamera[]): [number, number, number, number] {
  let x0 = Infinity;
  let z0 = Infinity;
  let x1 = -Infinity;
  let z1 = -Infinity;
  const add = (x: number, z: number) => {
    x0 = Math.min(x0, x);
    x1 = Math.max(x1, x);
    z0 = Math.min(z0, z);
    z1 = Math.max(z1, z);
  };
  if (file.zones?.length) {
    for (const z of file.zones) for (const [x, zz] of z.polygon) add(x, zz);
    return [x0, z0, x1, z1];
  }
  for (const o of occluders) {
    const b = obbFloorBounds(o.obb);
    add(b[0], b[1]);
    add(b[2], b[3]);
  }
  for (const c of cams) add(c.pose.position[0], c.pose.position[2]);
  if (!Number.isFinite(x0)) return [-10, -10, 10, 10];
  const m = 2;
  return [Math.floor(x0 - m), Math.floor(z0 - m), Math.ceil(x1 + m), Math.ceil(z1 + m)];
}

// ------------------------------------------------------------ equipment visibility

/** Which cameras see one piece of equipment. */
export interface EquipmentVisibility {
  id: string;
  group: EquipmentTarget['group'];
  /** The cameras that see at least `minShare` of its sample points, with the share each sees, most first. */
  cameras: { id: string; share: number }[];
}

export interface VisibilityOptions {
  /** Share of a target's sample points a camera must see to count. Default 0.2. */
  minShare?: number;
  includeSensitive?: boolean;
  only?: readonly string[];
  ptz?: CoverageOptions['ptz'];
}

/** The result of `visibilityMatrix`. */
export interface VisibilityMatrix {
  /** One row per piece of equipment, in the simulation's order. */
  equipment: EquipmentVisibility[];
  /** For each camera (file order): the equipment it sees. */
  cameras: { id: string; name: string; kind: CameraKind; sees: string[] }[];
  sensitiveLeftOut: number;
}

/**
 * Which cameras see which equipment: each piece's sample points (see
 * `equipmentTargets`) are tested against each camera; a camera sees the
 * piece when it sees at least `minShare` of them.
 */
export function visibilityMatrix(file: CamerasFile, sim: Simulation, opts: VisibilityOptions = {}): VisibilityMatrix {
  const minShare = opts.minShare ?? 0.2;
  if (!(minShare > 0 && minShare <= 1)) throw new RangeError(`visibilityMatrix: minShare must be above 0 and at most 1, got ${opts.minShare}`);
  const { list, leftOut } = camerasCounted(file, opts.includeSensitive ?? true, opts.only);
  const cams = placeCameras(list, sim, opts.ptz);
  const sight = new SightGrid(sceneOccluders(sim, file));
  const targets = equipmentTargets(sim);
  const bySees = new Map<string, string[]>(cams.map((c) => [c.spec.id, []]));
  const equipment = targets.map((t) => {
    const row: { id: string; share: number }[] = [];
    for (const cam of cams) {
      let n = 0;
      for (const pt of t.points) if (cameraSees(cam, sight, pt)) n++;
      const share = n / t.points.length;
      if (share + 1e-12 >= minShare) {
        row.push({ id: cam.spec.id, share: tidy(share) });
        bySees.get(cam.spec.id)!.push(t.id);
      }
    }
    row.sort((a, b) => b.share - a.share);
    return { id: t.id, group: t.group, cameras: row };
  });
  return { equipment, cameras: cams.map((c) => ({ id: c.spec.id, name: cameraName(c.spec), kind: c.spec.kind, sees: bySees.get(c.spec.id)! })), sensitiveLeftOut: leftOut };
}

/** The cameras that see a piece of equipment ("which cameras see lift L1"), from a matrix; empty if it is not in the matrix. */
export function camerasSeeing(m: VisibilityMatrix, equipment: string): { id: string; share: number }[] {
  return m.equipment.find((e) => e.id === equipment)?.cameras ?? [];
}

/**
 * Whether every piece of equipment in a group is seen by at least `n`
 * cameras ("is every lift seen by two cameras?"), and those that are not.
 * `group` is 'lift', 'shuttle', 'vehicle', 'node', or a test on the id.
 */
export function everySeenBy(m: VisibilityMatrix, n: number, group: EquipmentTarget['group'] | ((id: string) => boolean)): { ok: boolean; checked: number; short: { id: string; cameras: number }[] } {
  if (!(Number.isInteger(n) && n >= 1)) throw new RangeError(`everySeenBy: n must be a whole number of cameras, 1 or more, got ${n}`);
  const pick = typeof group === 'function' ? (e: EquipmentVisibility) => group(e.id) : (e: EquipmentVisibility) => e.group === group;
  const rows = m.equipment.filter(pick);
  const short = rows.filter((e) => e.cameras.length < n).map((e) => ({ id: e.id, cameras: e.cameras.length }));
  return { ok: short.length === 0, checked: rows.length, short };
}
