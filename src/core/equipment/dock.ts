import { type Dist, sample } from '../dist.js';
import type { BusySource, FlowNode, Load, LoadInit, LoadSize } from '../load.js';
import { type Frame, type Pose, type Vec3, toWorld } from '../math.js';
import { BusyTracker } from '../metrics.js';
import type { Simulation } from '../simulation.js';

export interface TruckDockOptions {
  id: string;
  /** The dock door, at floor level; trucks back up to it along −x in the dock's frame. */
  position: Vec3;
  /** Heading in radians. Default 0. */
  yaw?: number;
  /** "inbound": trucks arrive full and are unloaded; "outbound": trucks arrive empty and are loaded. */
  mode: 'inbound' | 'outbound';
  /** Seconds between truck arrivals. */
  interval: Dist;
  /** Time of the first arrival. Default 0. */
  firstAt?: number;
  /**
   * Loads per truck. Default 26 (pallets in a 13.6 m trailer). A truck never
   * takes more than fit in its trailer, packed by the loads' own size.
   */
  capacity?: number;
  /** Inside of the trailer in metres. Default 13.6 × 2.45 × 2.6. */
  trailer?: { length?: number; width?: number; height?: number };
  /** Inbound: seconds to unload one load. Default 30. */
  handlingTime?: number;
  /** Inbound: the loads to create. Default: a pallet, 1.2 × 0.8 × 1.2 m. */
  load?: LoadInit;
  /** Inbound: describe each load (overrides `load`). */
  make?: (sim: Simulation) => LoadInit;
  /** Inbound: where unloaded loads go. */
  output?: FlowNode;
  /** Outbound: seconds a truck waits at the door before it leaves part-full. Default: until full. */
  maxDwell?: number;
  /** Seconds to dock or pull away. Default 60. */
  maneuverTime?: number;
}

/**
 * A truck dock door. Trucks arrive at `interval`; if the door is busy they
 * queue in the yard (`<id>.yardMax`). Inbound trucks are unloaded one load
 * every `handlingTime` seconds onto `output`; outbound trucks take loads
 * until full (or until `maxDwell`), then leave with them.
 *
 * Counters: `<id>.trucks`, `<id>.loads`; statistics `<id>.fill` (share of
 * capacity used, outbound) and `<id>.dwell` (seconds at the door).
 * Utilisation is the share of time a truck is at the door.
 */
export class TruckDock implements FlowNode, BusySource {
  readonly id: string;
  readonly frame: Frame;
  readonly mode: 'inbound' | 'outbound';
  readonly capacity: number;
  readonly busy: BusyTracker;
  down = false;
  /** Loads in the truck at the door. */
  readonly loads: Load[] = [];
  /** Trucks waiting in the yard. */
  yard = 0;
  /** True while a truck is at the door (docked, not maneuvering). */
  docked = false;
  /** Inside of the trailer in metres. */
  readonly trailer: { readonly length: number; readonly width: number; readonly height: number };
  /** 0 = no truck, 1 = truck at the door; in between while docking or pulling away. */
  truckPosition = 0;
  private phase: 'empty' | 'arriving' | 'docked' | 'leaving' = 'empty';
  private phaseUntil = 0;
  private dockedAt = 0;
  private nextHandle = 0;
  private toUnload = 0;

  constructor(
    readonly sim: Simulation,
    private readonly opts: TruckDockOptions,
  ) {
    this.id = opts.id;
    this.frame = { origin: { ...opts.position }, yaw: opts.yaw ?? 0 };
    this.mode = opts.mode;
    this.capacity = opts.capacity ?? 26;
    this.trailer = { length: opts.trailer?.length ?? 13.6, width: opts.trailer?.width ?? 2.45, height: opts.trailer?.height ?? 2.6 };
    this.busy = new BusyTracker(sim.time);
    sim.add(this);
    const arrive = () => {
      this.yard++;
      sim.metrics.mark(`${this.id}.arrivals`, sim.time);
      sim.metrics.stat(`${this.id}.yardMax`).add(this.yard);
      sim.schedule(Math.max(1, sample(opts.interval, sim.rng)), arrive);
    };
    sim.at(opts.firstAt ?? 0, arrive);
  }

  get output(): FlowNode | undefined {
    return this.opts.output;
  }

  set output(n: FlowNode | undefined) {
    this.opts.output = n;
    this.sim.invalidateRoutes();
  }

  outlets(): readonly FlowNode[] {
    return this.opts.output ? [this.opts.output] : [];
  }

  canAccept(load: LoadSize): boolean {
    return this.mode === 'outbound' && this.docked && !this.down && this.loads.length < Math.min(this.capacity, this.fits(load));
  }

  /** How loads of this size are packed: across the trailer, then up in layers, then deeper. */
  packing(load: LoadSize): { across: number; up: number; deep: number; turned: boolean; pitchAcross: number; pitchDeep: number; height: number } {
    const L = load.length;
    const W = (load as Partial<Load>).width ?? L;
    const H = (load as Partial<Load>).height ?? 1;
    const T = this.trailer;
    const count = (a: number, n: number) => Math.max(0, Math.floor((n + 1e-6) / a));
    // Lengthwise along the trailer, or turned across it: whichever gets more on the floor.
    const along = count(W, T.width) * count(L, T.length);
    const turned = count(L, T.width) * count(W, T.length) > along;
    const wide = turned ? L : W;
    const deepDim = turned ? W : L;
    return {
      across: Math.max(1, count(wide, T.width)),
      up: Math.max(1, count(H, T.height)),
      deep: Math.max(1, count(deepDim, T.length)),
      turned,
      pitchAcross: wide,
      pitchDeep: deepDim,
      height: H,
    };
  }

  /** How many loads of this size fit in the trailer. */
  fits(load: LoadSize): number {
    const p = this.packing(load);
    return p.across * p.up * p.deep;
  }

  accept(load: Load): void {
    load.holder = this;
    load.log(this.sim.time, this.id, 'loaded');
    this.loads.push(load);
    this.sim.metrics.mark(`${this.id}.loads`, this.sim.time);
  }

  step(): void {
    const sim = this.sim;
    const t = sim.time;
    const man = this.opts.maneuverTime ?? 60;
    switch (this.phase) {
      case 'empty':
        if (this.yard > 0 && !this.down) {
          this.yard--;
          this.phase = 'arriving';
          this.phaseUntil = t + man;
          this.busy.set(t, true);
          if (this.mode === 'inbound') {
            // As many as the truck carries and the trailer holds.
            let room = this.capacity;
            for (let i = 0; i < room; i++) {
              const l = sim.createLoad({ kind: 'pallet', length: 1.2, width: 0.8, height: 1.2, ...(this.opts.make ? this.opts.make(sim) : this.opts.load) }, this.id);
              l.holder = this;
              this.loads.push(l);
              if (i === 0) room = Math.min(room, this.fits(l));
            }
            this.toUnload = this.loads.length;
          }
        }
        this.truckPosition = 0;
        return;
      case 'arriving':
        this.truckPosition = man > 0 ? Math.min(1, 1 - (this.phaseUntil - t) / man) : 1;
        if (t + 1e-9 < this.phaseUntil) return;
        this.phase = 'docked';
        this.docked = true;
        this.dockedAt = t;
        this.nextHandle = t + (this.opts.handlingTime ?? 30);
        this.truckPosition = 1;
        return;
      case 'docked':
        if (this.mode === 'inbound') {
          const out = this.opts.output;
          const next = this.loads[this.loads.length - 1];
          if (next && t + 1e-9 >= this.nextHandle && !this.down && (!out || out.canAccept(next))) {
            this.loads.pop();
            this.toUnload--;
            sim.metrics.mark(`${this.id}.loads`, sim.time);
            next.log(t, this.id, 'unloaded');
            if (out) out.accept(next);
            else sim.removeLoad(next);
            this.nextHandle = t + (this.opts.handlingTime ?? 30);
          }
          if (this.loads.length === 0) this.depart();
        } else {
          const full = this.loads.length >= this.capacity;
          const late = this.opts.maxDwell !== undefined && t - this.dockedAt >= this.opts.maxDwell;
          if (full || late) this.depart();
        }
        return;
      case 'leaving':
        this.truckPosition = man > 0 ? Math.max(0, (this.phaseUntil - t) / man) : 0;
        if (t + 1e-9 < this.phaseUntil) return;
        for (const l of this.loads.splice(0)) sim.removeLoad(l);
        this.phase = 'empty';
        this.truckPosition = 0;
        this.busy.set(t, false);
        return;
    }
  }

  private depart(): void {
    const sim = this.sim;
    const t = sim.time;
    this.docked = false;
    this.phase = 'leaving';
    this.phaseUntil = t + (this.opts.maneuverTime ?? 60);
    sim.metrics.mark(`${this.id}.trucks`, sim.time);
    sim.metrics.stat(`${this.id}.dwell`).add(t - this.dockedAt);
    if (this.mode === 'outbound') {
      sim.metrics.stat(`${this.id}.fill`).add(this.loads.length / this.capacity);
      for (const l of this.loads) l.log(t, this.id, 'shipped');
    }
  }

  *busyTimes(now: number): Iterable<[string, number]> {
    yield [this.id, this.busy.busyTime(now)];
  }

  utilisation(): number {
    return this.busy.utilisation(this.sim.time);
  }

  /**
   * Loads are packed inside the trailer by their own size: across it, then up
   * in layers, then deeper toward the door, starting at the front (far end).
   */
  poseOf(load: Load, out: Pose): Pose {
    const i = Math.max(0, this.loads.indexOf(load));
    const p = this.packing(load);
    const a = i % p.across;
    const u = Math.floor(i / p.across) % p.up;
    const d = Math.min(p.deep - 1, Math.floor(i / (p.across * p.up)));
    const T = this.trailer;
    const away = (1 - this.truckPosition) * (T.length + 4);
    const x = -(T.length - (d + 0.5) * p.pitchDeep) - away;
    const z = (a - (p.across - 1) / 2) * p.pitchAcross;
    return toWorld(this.frame, x, 1.2 + u * p.height, z, out, p.turned ? Math.PI / 2 : 0);
  }
}
