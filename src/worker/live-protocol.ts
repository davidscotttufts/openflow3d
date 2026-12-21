// The messages and the pose layout shared by WorkerTimeline (main thread) and
// serveLive (the worker). Internal: not part of the API.
import type { Load } from '../core/load.js';
import type { Pose } from '../core/math.js';
import type { Simulation } from '../core/simulation.js';

/** 4-byte words per load in a pose snapshot. */
export const STRIDE = 10;
/** Word offsets within a load's record. id, style, holder and flags are read as Int32; the rest as Float32. */
export const ID = 0;
export const X = 1;
export const Y = 2;
export const Z = 3;
export const YAW = 4;
export const PITCH = 5;
export const STYLE = 6;
export const HOLDER = 7;
export const CREATED = 8;
export const FLAGS = 9;
/** FLAGS bit: the slot holds a load. */
export const ALIVE = 1;

/** Slots in a shared ring: the main thread holds at most HOLD, so the worker always has one to write. */
export const RING = 8;
export const HOLD = 6;
/** Words of the ring's control block (one Int32 per slot: 0 free, 1 being written, 2 published). */
export const CONTROL_WORDS = 8;
/** Float64s of metadata per ring slot (see SnapMeta, in this order). */
export const META_WORDS = 8;
export const SLOT_FREE = 0;
export const SLOT_WRITING = 1;
export const SLOT_PUBLISHED = 2;

/** What a snapshot says about itself. */
export interface SnapMeta {
  /** Simulation time of the snapshot, seconds (exact: a whole number of steps). */
  time: number;
  step: number;
  /** Seek generation it belongs to: snapshots of an older epoch are ignored. */
  epoch: number;
  /** Slots written (records 0 … slots − 1). */
  slots: number;
  /** Loads alive in it. */
  count: number;
  /** Styles and names the worker had defined when it wrote it. */
  styles: number;
  names: number;
  /** 1 when the worker had reached its target and stopped there (what `ready()` waits for). */
  settled: number;
}

export const META_KEYS = ['time', 'step', 'epoch', 'slots', 'count', 'styles', 'names', 'settled'] as const;

/** How a kind of load looks. */
export interface LoadStyle {
  kind: string;
  length: number;
  width: number;
  height: number;
  color?: number;
  dest: string | null;
}

/** Everything but poses, sent a few times a second (and after each seek). */
export interface LiveInfo {
  /** Seek generation. */
  epoch: number;
  /** Simulation time these figures are for, seconds. */
  time: number;
  step: number;
  /** The scenario's KPIs at `time`, in order. */
  kpis: { name: string; value: number }[];
  /** Every counter (`sim.metrics.snapshot()`). */
  counters: Record<string, number>;
  /** Loads in the system, created and removed so far. */
  loadCount: number;
  loadsCreated: number;
  loadsRemoved: number;
  /** Failure targets down now. */
  down: string[];
  /** Heat-map values (the worker's `monitor`), by key. */
  heat: { congestion: [string, number][]; utilisation: [string, number][] };
  /** Warnings raised since the last info. */
  warnings: string[];
  /** True when the worker had reached its target and stopped there. */
  settled: boolean;
}

/** Main thread → worker. */
export type LiveCommand =
  | { of3dLive: 1; type: 'init'; scenario: unknown; seed?: number; transport: 'shared' | 'transfer'; publishEvery: number; infoEvery: number; checkpoints?: { every: number; keep?: number; horizon?: number } }
  | { of3dLive: 1; type: 'to'; epoch: number; t: number }
  | { of3dLive: 1; type: 'play'; epoch: number; speed: number }
  | { of3dLive: 1; type: 'pause'; epoch: number }
  | { of3dLive: 1; type: 'speed'; epoch: number; speed: number }
  | { of3dLive: 1; type: 'seek'; epoch: number; t: number }
  | { of3dLive: 1; type: 'reset'; epoch: number }
  | { of3dLive: 1; type: 'give'; buffer: ArrayBuffer }
  | { of3dLive: 1; type: 'freed' }
  | { of3dLive: 1; type: 'close' };

/** Worker → main thread. */
export type LiveMessage =
  | { of3dLive: 1; type: 'ring'; buffer: SharedArrayBuffer; capacity: number; equip: number }
  | { of3dLive: 1; type: 'snap'; meta: SnapMeta; buffer: ArrayBuffer; equip: number; styles: LoadStyle[]; names: string[] }
  | { of3dLive: 1; type: 'pub'; styles: LoadStyle[]; names: string[] }
  | { of3dLive: 1; type: 'info'; info: LiveInfo }
  | { of3dLive: 1; type: 'error'; message: string };

/**
 * A snapshot's bytes: first the equipment section (`equip` Float64 words,
 * see live-equipment.ts), then the load records (STRIDE words each).
 */
export function snapBytes(capacity: number, equip: number): number {
  return equip * 8 + capacity * STRIDE * 4;
}

/** Bytes of a ring with `capacity` load slots and `equip` equipment words in each of its RING snapshots. */
export function ringBytes(capacity: number, equip = 0): number {
  return CONTROL_WORDS * 4 + RING * META_WORDS * 8 + RING * snapBytes(capacity, equip);
}

/** Views of one snapshot: its load records as Float32 and as Int32 (the same bytes), and its equipment section. */
export interface SnapViews {
  f32: Float32Array;
  i32: Int32Array;
  eq: Float64Array;
}

/** The views of a snapshot at byte `at` of `buffer`. */
export function snapViews(buffer: SharedArrayBuffer | ArrayBuffer, capacity: number, equip: number, at = 0): SnapViews {
  const records = at + equip * 8;
  return { f32: new Float32Array(buffer, records, capacity * STRIDE), i32: new Int32Array(buffer, records, capacity * STRIDE), eq: new Float64Array(buffer, at, equip) };
}

/** The views of ring slot `slot`. */
export function ringViews(buffer: SharedArrayBuffer | ArrayBuffer, capacity: number, slot: number, equip = 0): SnapViews {
  return snapViews(buffer, capacity, equip, CONTROL_WORDS * 4 + RING * META_WORDS * 8 + slot * snapBytes(capacity, equip));
}

/**
 * Writes a simulation's placed loads into snapshot records (worker side).
 * Each load keeps its slot while it is in the system, so the main thread can
 * pair it across two snapshots to interpolate. Kinds, sizes, colours and
 * destinations go in a style table, and holder ids in a name table; a record
 * holds indexes into them, and only new entries are sent.
 */
export class PosePacker {
  private readonly slotOf = new Map<number, number>();
  private readonly free: number[] = [];
  private slotLoad: (Load | undefined)[] = [];
  private slotStamp = new Uint32Array(0);
  private slotStyle = new Int32Array(0);
  private slotColor: (number | undefined)[] = [];
  private slotDest: (string | null)[] = [];
  private slotHolder: unknown[] = [];
  private slotName = new Int32Array(0);
  private stamp = 0;
  /** Slots in use or freed (the high-water mark). */
  slots = 0;
  /** Loads written by the last pack. */
  count = 0;
  readonly styles: LoadStyle[] = [];
  readonly names: string[] = [];
  private readonly styleIndex = new Map<string, number>();
  private readonly nameIndex = new Map<string, number>();
  private sentStyles = 0;
  private sentNames = 0;

  /** Forget every slot (after a seek back or a reset rebuilt the run: load ids start again). Tables are kept. */
  clear(): void {
    this.slotOf.clear();
    this.free.length = 0;
    this.slotLoad = [];
    this.slotHolder = [];
    this.slots = 0;
    this.count = 0;
  }

  /**
   * Assign slots for this step's loads and say how many records a snapshot
   * needs. Call `write` with a buffer at least that large next, before the
   * simulation moves.
   */
  assign(sim: Simulation): number {
    const stamp = ++this.stamp;
    for (const load of sim.loads) {
      if (!load.holder) continue;
      let s = this.slotOf.get(load.id);
      if (s === undefined) {
        s = this.free.length ? this.free.pop()! : this.slots++;
        this.slotOf.set(load.id, s);
        this.grow(this.slots);
        this.slotLoad[s] = load;
        this.slotStyle[s] = -1;
        this.slotHolder[s] = undefined;
      }
      this.slotStamp[s] = stamp;
    }
    // Slots of loads that have left (or lost their holder) are freed for new ones.
    for (let s = 0; s < this.slots; s++) {
      const l = this.slotLoad[s];
      if (l && this.slotStamp[s] !== stamp) {
        this.slotOf.delete(l.id);
        this.slotLoad[s] = undefined;
        this.free.push(s);
      }
    }
    return this.slots;
  }

  /** Write every slot's record (dead slots get flags 0). `f32` and `i32` view the same bytes; at least `slots` records. */
  write(sim: Simulation, f32: Float32Array, i32: Int32Array): void {
    let n = 0;
    const p = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 };
    for (let s = 0; s < this.slots; s++) {
      const load = this.slotLoad[s];
      const o = s * STRIDE;
      if (!load || !load.holder) {
        i32[o + FLAGS] = 0;
        i32[o + ID] = 0;
        continue;
      }
      load.holder.poseOf(load, p);
      i32[o + ID] = load.id;
      f32[o + X] = p.x;
      f32[o + Y] = p.y;
      f32[o + Z] = p.z;
      f32[o + YAW] = p.yaw;
      f32[o + PITCH] = p.pitch;
      if (this.slotStyle[s]! < 0 || this.slotColor[s] !== load.color || this.slotDest[s] !== load.dest) {
        this.slotStyle[s] = this.styleOf(load);
        this.slotColor[s] = load.color;
        this.slotDest[s] = load.dest;
      }
      i32[o + STYLE] = this.slotStyle[s]!;
      if (this.slotHolder[s] !== load.holder) {
        this.slotHolder[s] = load.holder;
        this.slotName[s] = this.nameOf(load.holder.id);
      }
      i32[o + HOLDER] = this.slotName[s]!;
      f32[o + CREATED] = load.createdAt;
      i32[o + FLAGS] = ALIVE;
      n++;
    }
    this.count = n;
  }

  /** Styles and names added since the last call. */
  takeTables(): { styles: LoadStyle[]; names: string[] } {
    const out = { styles: this.styles.slice(this.sentStyles), names: this.names.slice(this.sentNames) };
    this.sentStyles = this.styles.length;
    this.sentNames = this.names.length;
    return out;
  }

  private styleOf(load: Load): number {
    const key = `${load.kind}\u0000${load.length}\u0000${load.width}\u0000${load.height}\u0000${load.color ?? ''}\u0000${load.dest ?? ''}`;
    let i = this.styleIndex.get(key);
    if (i === undefined) {
      i = this.styles.length;
      const style: LoadStyle = { kind: load.kind, length: load.length, width: load.width, height: load.height, dest: load.dest };
      if (load.color !== undefined) style.color = load.color;
      this.styles.push(style);
      this.styleIndex.set(key, i);
    }
    return i;
  }

  private nameOf(id: string): number {
    let i = this.nameIndex.get(id);
    if (i === undefined) {
      i = this.names.length;
      this.names.push(id);
      this.nameIndex.set(id, i);
    }
    return i;
  }

  private grow(n: number): void {
    if (n <= this.slotStamp.length) return;
    const size = Math.max(n, this.slotStamp.length * 2, 256);
    const stamp = new Uint32Array(size);
    stamp.set(this.slotStamp);
    this.slotStamp = stamp;
    const style = new Int32Array(size);
    style.set(this.slotStyle);
    this.slotStyle = style;
    const name = new Int32Array(size);
    name.set(this.slotName);
    this.slotName = name;
  }
}

/** The shortest turn from angle `a` to `b`, radians. */
function turn(a: number, b: number): number {
  const d = b - a;
  return d - 2 * Math.PI * Math.round(d / (2 * Math.PI));
}

/**
 * The pose of record `slot` at `alpha` (0: snapshot `a`, 1: snapshot `b`),
 * into `out`. Positions are interpolated in straight lines and headings the
 * short way round, when `a` has the same load in that slot; otherwise `b`'s
 * pose. Returns `out`.
 */
export function interpolate(a: SnapViews | null, aSlots: number, b: SnapViews, slot: number, alpha: number, out: Pose): Pose {
  const o = slot * STRIDE;
  const bf = b.f32;
  if (a && alpha < 1 && slot < aSlots && (a.i32[o + FLAGS]! & ALIVE) !== 0 && a.i32[o + ID] === b.i32[o + ID]) {
    const af = a.f32;
    if (alpha <= 0) {
      out.x = af[o + X]!;
      out.y = af[o + Y]!;
      out.z = af[o + Z]!;
      out.yaw = af[o + YAW]!;
      out.pitch = af[o + PITCH]!;
      return out;
    }
    out.x = af[o + X]! + (bf[o + X]! - af[o + X]!) * alpha;
    out.y = af[o + Y]! + (bf[o + Y]! - af[o + Y]!) * alpha;
    out.z = af[o + Z]! + (bf[o + Z]! - af[o + Z]!) * alpha;
    out.yaw = af[o + YAW]! + turn(af[o + YAW]!, bf[o + YAW]!) * alpha;
    out.pitch = af[o + PITCH]! + (bf[o + PITCH]! - af[o + PITCH]!) * alpha;
    return out;
  }
  out.x = bf[o + X]!;
  out.y = bf[o + Y]!;
  out.z = bf[o + Z]!;
  out.yaw = bf[o + YAW]!;
  out.pitch = bf[o + PITCH]!;
  return out;
}
