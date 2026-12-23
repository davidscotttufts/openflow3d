// Cube-grid storage: bins stacked in columns under a grid, robots driving on
// top. A robot fetches a bin by digging: it lifts the bins above it one by one
// onto neighbouring stacks, lifts the bin, and lowers it into a port at the
// grid's edge, where a person picks from it; a robot then puts the bin back on
// top of a stack. Bins used often end up near the top. Checked against the
// model in docs/equipment-extra.md (test/equipment-extra-cubegrid.test.ts).
import type { BusySource, FailableParts, FlowNode, Load, LoadInit } from '../core/load.js';
import { type Frame, type Pose, type Vec3, toWorld } from '../core/math.js';
import { BusyTracker } from '../core/metrics.js';
import type { Rng } from '../core/rng.js';
import type { Simulation } from '../core/simulation.js';
import { assertFinite, assertId, assertInteger, assertNonNegative, assertOneOf, assertPoint, assertPositive } from '../core/equipment/check.js';

/** A port at the edge of the grid, where bins are picked from. */
export interface CubePortOptions {
  /** The port's cell [column, row]: just outside the grid (column −1 or `columns`, or row −1 or `rows`). */
  at: [number, number];
  /** Seconds to pick from a bin, drawn each time. Default 20. */
  pickTime?: (rng: Rng) => number;
  /** Where each pick goes, as a load of kind "item". Without one, picks are only counted. */
  output?: FlowNode;
  /** Bins the port holds at once (one picked, the others waiting). Default 2. */
  capacity?: number;
}

export interface CubeGridOptions {
  id: string;
  /** The grid's corner at floor level; columns run along local +x, rows along +z. */
  position: Vec3;
  /** Heading in radians. Default 0. */
  yaw?: number;
  /** Cells along x. Default 10. */
  columns?: number;
  /** Cells along z. Default 8. */
  rows?: number;
  /** Bins a stack holds. Default 8. */
  depth?: number;
  /** Metres from one cell to the next. Default 0.7. */
  cellSize?: number;
  /** Metres per bin in a stack. Default 0.33. */
  binHeight?: number;
  /** Robots. Default 4. */
  robots?: number;
  /** Robot speed on the grid, m/s (along x, then along z). Default 3. */
  speed?: number;
  /** Seconds for a robot to lift a bin out of a stack or lower one onto a stack or into a port. Default 4. */
  handleTime?: number;
  /** Share of the grid's places filled with bins at the start. Default 0.85. */
  fill?: number;
  /** Zipf exponent of bin popularity: 0 asks for every bin alike, 1 is a long tail. Default 1. */
  zipf?: number;
  /** Where a picked bin goes back on top: a random stack with room (`"random"`, default) or the stack with room nearest its port (`"port"`). */
  placement?: 'port' | 'random';
  /** Seconds between requests for a bin, drawn each time; leave out for none (call `request`). */
  requestInterval?: (rng: Rng) => number;
  /** The ports. Default: one at [−1, 0]. */
  ports?: CubePortOptions[];
}

interface Robot {
  /** Where it is now, or where its move ends: a cell. */
  x: number;
  z: number;
  /** The move under way: from (fx, fz) at t0 for dur seconds, along x first. */
  fx: number;
  fz: number;
  t0: number;
  dur: number;
  /** The bin it holds, if any. */
  bin: Load | null;
  busy: BusyTracker;
  idle: boolean;
  down: boolean;
}

interface Port {
  id: string;
  x: number;
  z: number;
  pickTime: (rng: Rng) => number;
  output?: FlowNode;
  capacity: number;
  /** The bins in the port, first in first. */
  bins: Load[];
  /** Bins picked and waiting for a robot to take them back. */
  picked: Set<Load>;
  /** True while a person picks from a bin. */
  picking: boolean;
  /** Bins on their way to it: places held for them. */
  coming: number;
}

/**
 * Cube-grid storage (experimental, `openflow3d/equipment-extra`): `columns ×
 * rows` stacks of up to `depth` bins, robots on top, ports at the edge.
 *
 * Statistics: `<id>.dig` (bins lifted off to reach the one asked for),
 * `<id>.stack` (the height of its stack when the robot got there), `<id>.cycle`
 * (seconds from a robot setting off to the bin lowered into the port, waiting
 * at the port left out), `<id>.travel` (the driving in that), `<id>.wait`
 * (request to bin in the port). Counters: `<id>.delivered`, `<id>.returned`,
 * `<id>.picks`. Each robot is `<id>/robot/<i>`.
 */
export class CubeGrid implements FlowNode, BusySource, FailableParts {
  /** Its kind in the energy model (openflow3d/energy): "cubegrid". */
  readonly energyKind = 'cubegrid';
  readonly id: string;
  readonly frame: Frame;
  readonly columns: number;
  readonly rows: number;
  readonly depth: number;
  readonly cellSize: number;
  readonly binHeight: number;
  readonly speed: number;
  readonly handleTime: number;
  readonly placement: 'port' | 'random';
  /** The bins in each stack, bottom first; stack index = row × columns + column. */
  readonly stacks: Load[][];
  readonly robots: Robot[];
  readonly ports: Port[];
  /** Requests waiting for a robot, with the time each was made. */
  readonly requests: number[] = [];
  private readonly returns: [Port, Load][] = [];
  private readonly locked = new Set<number>();
  private readonly cdf: number[];
  private readonly bins: Load[] = [];
  /** The stack each bin in the grid is in. */
  private readonly at = new Map<Load, number>();
  private readonly rng: Rng;
  private readonly demandRng: Rng;
  private downFlag = false;

  constructor(
    readonly sim: Simulation,
    opts: CubeGridOptions,
  ) {
    this.id = assertId('CubeGrid', opts);
    assertPoint(opts.id, 'position', opts.position, true);
    assertFinite(opts.id, 'yaw', opts.yaw);
    for (const k of ['columns', 'rows', 'depth', 'robots'] as const) assertInteger(opts.id, k, opts[k]);
    for (const k of ['cellSize', 'binHeight', 'speed'] as const) assertPositive(opts.id, k, opts[k]);
    assertNonNegative(opts.id, 'handleTime', opts.handleTime);
    assertNonNegative(opts.id, 'zipf', opts.zipf);
    assertOneOf(opts.id, 'placement', opts.placement, ['port', 'random'] as const);
    this.frame = { origin: { ...opts.position }, yaw: opts.yaw ?? 0 };
    this.columns = opts.columns ?? 10;
    this.rows = opts.rows ?? 8;
    this.depth = opts.depth ?? 8;
    this.cellSize = opts.cellSize ?? 0.7;
    this.binHeight = opts.binHeight ?? 0.33;
    this.speed = opts.speed ?? 3;
    this.handleTime = opts.handleTime ?? 4;
    this.placement = opts.placement ?? 'random';
    const fill = opts.fill ?? 0.85;
    if (!(fill >= 0 && fill < 1)) throw new Error(`"${this.id}": fill must be at least 0 and below 1, to leave room to dig (got ${fill})`);
    this.rng = sim.rngFor(`storage:${this.id}`);
    this.demandRng = sim.rngFor(`demand:${this.id}`);
    const n = this.columns * this.rows;
    this.stacks = Array.from({ length: n }, () => []);
    // Bins dealt to stacks in turn, so the stacks start level; bin i is the i-th most popular.
    const count = Math.floor(fill * n * this.depth);
    for (let i = 0; i < count; i++) {
      const bin = sim.createLoad({ kind: 'bin', length: this.cellSize * 0.85, width: this.cellSize * 0.85, height: this.binHeight * 0.9, data: { bin: i } } as LoadInit, this.id);
      bin.holder = this;
      this.put((i * 7919) % n, bin);
      this.bins.push(bin);
    }
    // Shuffle each stack, so popularity and depth start unrelated.
    for (const s of this.stacks)
      for (let i = s.length - 1; i > 0; i--) {
        const j = this.rng.int(0, i);
        [s[i], s[j]] = [s[j]!, s[i]!];
      }
    const zipf = opts.zipf ?? 1;
    let acc = 0;
    this.cdf = this.bins.map((_, i) => (acc += 1 / (i + 1) ** zipf));
    const ports = opts.ports ?? [{ at: [-1, 0] }];
    this.ports = ports.map((p, k) => {
      const [x, z] = p.at;
      const outside = x === -1 || x === this.columns || z === -1 || z === this.rows;
      const along = (x >= 0 && x < this.columns) || (z >= 0 && z < this.rows);
      if (!outside || !along || !Number.isInteger(x) || !Number.isInteger(z)) throw new Error(`"${this.id}": ports[${k}].at must be a cell just outside the grid, next to it (got [${p.at.join(', ')}])`);
      return { id: `${this.id}.port${k}`, x, z, pickTime: p.pickTime ?? (() => 20), output: p.output, capacity: p.capacity ?? 2, bins: [], picked: new Set(), picking: false, coming: 0 };
    });
    const robots = opts.robots ?? 4;
    this.robots = Array.from({ length: robots }, (_, i) => {
      const c = Math.floor(((i + 0.5) * n) / robots);
      const x = c % this.columns;
      const z = Math.floor(c / this.columns);
      return { x, z, fx: x, fz: z, t0: 0, dur: 0, bin: null, busy: new BusyTracker(sim.time), idle: true, down: false };
    });
    sim.add(this);
    const iv = opts.requestInterval;
    if (iv) {
      const next = () => sim.schedule(Math.max(1e-6, iv(this.demandRng)), () => (this.request(), next()));
      next();
    }
  }

  // ------------------------------------------------------------ geometry

  /** Local [x, z] of a cell's centre (ports included). */
  cellXZ(x: number, z: number): [number, number] {
    return [(x + 0.5) * this.cellSize, (z + 0.5) * this.cellSize];
  }

  /** Height of the grid's top, where robots drive. */
  get top(): number {
    return this.depth * this.binHeight + 0.15;
  }

  /** Seconds to drive between two cells: along x, then along z. */
  drive(ax: number, az: number, bx: number, bz: number): number {
    return ((Math.abs(bx - ax) + Math.abs(bz - az)) * this.cellSize) / this.speed;
  }

  /** Where a robot is now, as a fractional cell [x, z]. */
  robotCell(i: number, now = this.sim.time): [number, number] {
    const r = this.robots[i]!;
    if (r.dur <= 0 || now >= r.t0 + r.dur) return [r.x, r.z];
    const dx = Math.abs(r.x - r.fx);
    const dz = Math.abs(r.z - r.fz);
    const d = ((now - r.t0) / r.dur) * (dx + dz);
    return d <= dx ? [r.fx + Math.sign(r.x - r.fx) * d, r.fz] : [r.x, r.fz + Math.sign(r.z - r.fz) * (d - dx)];
  }

  /** Bins in the grid. */
  get stored(): number {
    let n = 0;
    for (const s of this.stacks) n += s.length;
    return n;
  }

  // ------------------------------------------------------------ flow

  /** True while failed: robots finish what they are doing and then wait. */
  get down(): boolean {
    return this.downFlag;
  }
  set down(v: boolean) {
    if (v === this.downFlag) return;
    this.downFlag = v;
    this.sim.invalidateRoutes();
    if (!v) this.dispatch();
  }

  outlets(): readonly FlowNode[] {
    return this.ports.flatMap((p) => (p.output ? [p.output] : []));
  }

  /** The grid takes no loads from conveyors: its bins stay in it. */
  canAccept(): boolean {
    return false;
  }

  accept(): void {
    throw new Error(`"${this.id}": a cube grid takes no loads`);
  }

  /** Where port `k`'s picks go. */
  setPortOutput(k: number, output: FlowNode | undefined): void {
    this.ports[k]!.output = output;
    this.sim.invalidateRoutes();
  }

  /** Ask for a bin (drawn by popularity when a robot sets off for it). */
  request(): void {
    this.requests.push(this.sim.time);
    this.dispatch();
  }

  poseOf(load: Load, out: Pose): Pose {
    for (let i = 0; i < this.robots.length; i++)
      if (this.robots[i]!.bin === load) {
        const [x, z] = this.robotCell(i);
        const [lx, lz] = this.cellXZ(x, z);
        return toWorld(this.frame, lx, this.top - 0.05, lz, out);
      }
    for (const p of this.ports) {
      const k = p.bins.indexOf(load);
      if (k >= 0) {
        // Waiting bins further out from the grid.
        const ox = p.x < 0 ? -1 : p.x >= this.columns ? 1 : 0;
        const oz = p.z < 0 ? -1 : p.z >= this.rows ? 1 : 0;
        const [lx, lz] = this.cellXZ(p.x + ox * k, p.z + oz * k);
        return toWorld(this.frame, lx, 0.8, lz, out);
      }
    }
    const c = this.at.get(load);
    if (c !== undefined) {
      const k = this.stacks[c]!.indexOf(load);
      const [lx, lz] = this.cellXZ(c % this.columns, Math.floor(c / this.columns));
      return toWorld(this.frame, lx, k * this.binHeight, lz, out);
    }
    return toWorld(this.frame, 0, this.top, 0, out);
  }

  busyTimes(now: number): Iterable<[string, number]> {
    return this.robots.map((r, i) => [`${this.id}/robot/${i}`, r.busy.busyTime(now)] as [string, number]);
  }

  checkPart(part: string, index: number): string | null {
    return part === 'robot' && Number.isInteger(index) && index >= 0 && index < this.robots.length ? null : `"${this.id}" has robots 0–${this.robots.length - 1}`;
  }

  setPartDown(_part: string, index: number, down: boolean): void {
    this.robots[index]!.down = down;
    if (!down) this.dispatch();
  }

  /** Requests waiting, and bins delivered (for the "requests waiting" sanity check). */
  backlog(): { what: string; count: number; served: number } {
    return { what: 'bin requests', count: this.requests.length, served: this.sim.metrics.count(`${this.id}.delivered`) };
  }

  // ------------------------------------------------------------ robots

  private stackOf(bin: Load): number {
    return this.at.get(bin) ?? -1;
  }

  private put(c: number, bin: Load): void {
    this.stacks[c]!.push(bin);
    this.at.set(bin, c);
  }

  private take(c: number): Load {
    const bin = this.stacks[c]!.pop()!;
    this.at.delete(bin);
    return bin;
  }

  /** A bin to fetch: drawn by popularity among those in unlocked stacks, or null. */
  private drawBin(): Load | null {
    const total = this.cdf[this.cdf.length - 1] ?? 0;
    for (let tries = 0; tries < 200; tries++) {
      const u = this.rng.next() * total;
      let lo = 0;
      let hi = this.cdf.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (this.cdf[mid]! > u) hi = mid;
        else lo = mid + 1;
      }
      const bin = this.bins[lo]!;
      const c = this.stackOf(bin);
      if (c >= 0 && !this.locked.has(c)) return bin;
    }
    return null;
  }

  /** Where to put a bin lifted off stack `c`: the lowest neighbouring stack with room, nearest first. */
  private restackTo(c: number): number {
    const cx = c % this.columns;
    const cz = Math.floor(c / this.columns);
    for (let ring = 1; ring < this.columns + this.rows; ring++) {
      let best = -1;
      for (let i = 0; i < this.stacks.length; i++) {
        const x = i % this.columns;
        const z = Math.floor(i / this.columns);
        if (Math.abs(x - cx) + Math.abs(z - cz) !== ring || this.locked.has(i) || this.stacks[i]!.length >= this.depth) continue;
        if (best < 0 || this.stacks[i]!.length < this.stacks[best]!.length) best = i;
      }
      if (best >= 0) return best;
    }
    return -1;
  }

  /** Where a picked bin goes back. */
  private returnTo(p: Port): number {
    const open: number[] = [];
    for (let i = 0; i < this.stacks.length; i++) if (!this.locked.has(i) && this.stacks[i]!.length < this.depth) open.push(i);
    if (!open.length) return -1;
    if (this.placement === 'random') return this.rng.pick(open);
    let best = open[0]!;
    let bd = Infinity;
    for (const i of open) {
      const d = Math.abs((i % this.columns) - p.x) + Math.abs(Math.floor(i / this.columns) - p.z);
      if (d < bd) {
        bd = d;
        best = i;
      }
    }
    return best;
  }

  private freeRobot(near: [number, number]): number {
    let best = -1;
    let bd = Infinity;
    this.robots.forEach((r, i) => {
      if (!r.idle || r.down) return;
      const d = Math.abs(r.x - near[0]) + Math.abs(r.z - near[1]);
      if (d < bd) {
        bd = d;
        best = i;
      }
    });
    return best;
  }

  private dispatch(): void {
    if (this.downFlag) return;
    // Picked bins go back first: they hold their port.
    while (this.returns.length) {
      const [p, bin] = this.returns[0]!;
      const r = this.freeRobot([p.x, p.z]);
      if (r < 0) return;
      this.returns.shift();
      this.runReturn(r, p, bin);
    }
    while (this.requests.length) {
      if (!this.robots.some((r) => r.idle && !r.down)) return;
      // The port with the fewest bins in it or on their way, if one has room: a robot never waits at a port.
      let port: Port | undefined;
      for (const p of this.ports) if (p.bins.length + p.coming < p.capacity && (!port || p.bins.length + p.coming < port.bins.length + port.coming)) port = p;
      if (!port) return;
      const bin = this.drawBin();
      if (!bin) return;
      const c = this.stackOf(bin);
      const r = this.freeRobot([c % this.columns, Math.floor(c / this.columns)]);
      this.runFetch(r, bin, c, port, this.requests.shift()!);
    }
  }

  /** Run steps one after another, each returning its duration. */
  private steps(list: (() => number)[], done: () => void): void {
    const run = () => {
      const s = list.shift();
      if (!s) return done();
      this.sim.schedule(s(), run);
    };
    run();
  }

  private moveTo(i: number, x: number, z: number): number {
    const r = this.robots[i]!;
    const [cx, cz] = this.robotCell(i);
    r.fx = cx;
    r.fz = cz;
    r.x = x;
    r.z = z;
    r.t0 = this.sim.time;
    r.dur = this.drive(cx, cz, x, z);
    return r.dur;
  }

  private runFetch(i: number, bin: Load, c: number, port: Port, asked: number): void {
    const r = this.robots[i]!;
    const start = this.sim.time;
    let travel = 0;
    let above = 0;
    let height = 0;
    r.idle = false;
    r.busy.set(start, true);
    this.locked.add(c);
    port.coming++;
    const cx = c % this.columns;
    const cz = Math.floor(c / this.columns);
    const h = this.handleTime;
    const go = (x: number, z: number) => {
      const d = this.moveTo(i, x, z);
      travel += d;
      return d;
    };
    const list: (() => number)[] = [() => go(cx, cz)];
    list.push(() => {
      // At the stack: dig the bins above it onto neighbouring stacks.
      const stack = this.stacks[c]!;
      above = stack.length - 1 - stack.indexOf(bin);
      height = stack.length;
      const digs: (() => number)[] = [];
      for (let k = 0; k < above; k++) {
        let to = -1;
        digs.push(() => {
          r.bin = this.take(c);
          return h;
        });
        digs.push(() => {
          to = this.restackTo(c);
          if (to < 0) throw new Error(`"${this.id}": no room to dig; lower fill`);
          this.locked.add(to);
          return go(to % this.columns, Math.floor(to / this.columns));
        });
        digs.push(() => {
          this.put(to, r.bin!);
          r.bin = null;
          return h;
        });
        digs.push(() => {
          this.locked.delete(to);
          return go(cx, cz);
        });
      }
      list.unshift(...digs, () => {
        r.bin = this.take(c);
        return h;
      }, () => {
        this.locked.delete(c);
        return go(port.x, port.z);
      });
      return 0;
    });
    this.steps(list, () => {
      // At the port: lower the bin into its place.
      this.sim.schedule(h, () => {
        const b = r.bin!;
        r.bin = null;
        port.coming--;
        port.bins.push(b);
        this.sim.metrics.stat(`${this.id}.dig`).add(above);
        this.sim.metrics.stat(`${this.id}.stack`).add(height);
        this.sim.metrics.stat(`${this.id}.cycle`).add(this.sim.time - start);
        this.sim.metrics.stat(`${this.id}.travel`).add(travel);
        this.sim.metrics.stat(`${this.id}.wait`).add(this.sim.time - asked);
        this.sim.metrics.inc(`${this.id}.delivered`);
        this.pick(port);
        this.release(i);
      });
    });
  }

  /** The person at the port picks from the next bin not yet picked, if not busy. */
  private pick(p: Port): void {
    if (p.picking) return;
    const bin = p.bins.find((b) => !p.picked.has(b));
    if (!bin) return;
    p.picking = true;
    this.sim.schedule(Math.max(0, p.pickTime(this.rng)), () => {
      p.picking = false;
      p.picked.add(bin);
      this.sim.metrics.inc(`${this.id}.picks`);
      if (p.output) {
        const item = this.sim.createLoad({ kind: 'item', length: 0.3, width: 0.2, height: 0.15, data: { bin: bin.data.bin } }, this.id);
        if (p.output.canAccept(item)) p.output.accept(item);
        else this.sim.removeLoad(item);
      }
      this.returns.push([p, bin]);
      this.pick(p);
      this.dispatch();
    });
  }

  private runReturn(i: number, p: Port, bin: Load): void {
    const r = this.robots[i]!;
    r.idle = false;
    r.busy.set(this.sim.time, true);
    const h = this.handleTime;
    let to = -1;
    this.steps(
      [
        () => this.moveTo(i, p.x, p.z),
        () => h,
        () => {
          // Out of the port: its place is free.
          p.bins.splice(p.bins.indexOf(bin), 1);
          p.picked.delete(bin);
          r.bin = bin;
          to = this.returnTo(p);
          if (to < 0) throw new Error(`"${this.id}": no stack has room for a bin; lower fill`);
          this.locked.add(to);
          this.dispatch();
          return this.moveTo(i, to % this.columns, Math.floor(to / this.columns));
        },
        () => h,
      ],
      () => {
        this.put(to, r.bin!);
        this.locked.delete(to);
        r.bin = null;
        this.sim.metrics.inc(`${this.id}.returned`);
        this.release(i);
      },
    );
  }

  private release(i: number): void {
    const r = this.robots[i]!;
    r.idle = true;
    r.busy.set(this.sim.time, false);
    this.dispatch();
  }
}
