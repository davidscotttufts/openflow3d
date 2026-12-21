import type { BusySource, FlowNode, Load, LoadInit, LoadSize } from '../load.js';
import { type Frame, type Pose, type Vec3, pose, toWorld } from '../math.js';
import { BusyTracker } from '../metrics.js';
import type { Activity, Simulation } from '../simulation.js';
import { assertFinite, assertId, assertInteger, assertNode, assertNonNegative, assertOneOf, assertPoint, assertSizes, LOAD_KEYS, warnUnknownKeys } from './check.js';

/**
 * What is on a pallet, in `pallet.data.stack`, so views can draw it as it is: `cases`
 * cases of `size` [length, width, height] metres, `cols` × `rows` to a layer (turned a
 * quarter turn when `turned`), on a deck `deck` metres high. The palletizer writes it when it
 * closes a pallet; the depalletizer writes it for a pallet that lacks one and counts `cases`
 * down as it takes them off.
 */
export interface PalletStack {
  cases: number;
  size: [number, number, number];
  cols: number;
  rows: number;
  turned: boolean;
  deck: number;
}

/** Pallet deck height, in metres. */
const DECK = 0.15;

/** How cases of a size go on a pallet: more per layer wins, straight or turned. */
export function palletPattern(palletLength: number, palletWidth: number, c: { length: number; width: number }): { cols: number; rows: number; turned: boolean } {
  const n = (a: number, b: number) => Math.max(0, Math.floor((b + 1e-6) / a));
  const straight = n(c.length, palletLength) * n(c.width, palletWidth);
  const turned = n(c.width, palletLength) * n(c.length, palletWidth) > straight;
  return { cols: Math.max(1, turned ? n(c.width, palletLength) : n(c.length, palletLength)), rows: Math.max(1, turned ? n(c.length, palletWidth) : n(c.width, palletWidth)), turned };
}

export interface PalletizerOptions {
  id: string;
  position: Vec3;
  /** Heading in radians. Default 0. */
  yaw?: number;
  /**
   * Cases per layer: a whole number, 1 or more. Default 4. The layer pattern
   * follows the cases' own size on the pallet; if fewer fit on one layer, the
   * stack gets more layers.
   */
  perLayer?: number;
  /** Layers per pallet: a whole number, 1 or more. Default 3. */
  layers?: number;
  /** Seconds to place one case. Default 6. */
  cycleTime?: number;
  /** Where finished pallets go. Without one, they are removed. */
  output?: FlowNode;
  /** The pallet load to create. Default: kind "pallet", 1.2 × 0.8 m, height of the stack. */
  pallet?: LoadInit;
  /**
   * A case whose footprint is bigger than the pallet's (either way round):
   * `'warn'` (default) stacks it anyway, overhanging, with a warning;
   * `'refuse'` doesn't take it, so it waits where it is, counted once per
   * size in `<id>.oversize`, with a warning (as a storage aisle does with a
   * load too big for its slots).
   */
  overhang?: 'warn' | 'refuse';
}

/**
 * Stacks incoming cases onto a pallet, `perLayer` × `layers` of them; then
 * sends the pallet on as one load (its `data.cases` lists the case ids and
 * its destination is the first case's). The cases leave the simulation.
 * Counters: `<id>.cases`, `<id>.pallets`.
 */
export class Palletizer implements FlowNode, BusySource {
  readonly id: string;
  readonly frame: Frame;
  readonly perLayer: number;
  readonly layers: number;
  readonly busy: BusyTracker;
  private downFlag = false;
  /**
   * True while failed; routing avoids it. Setting it directly works like
   * `failures(sim).set(id, ...)` for routing: cached routes are re-planned.
   */
  get down(): boolean {
    return this.downFlag;
  }
  set down(v: boolean) {
    if (v === this.downFlag) return;
    this.downFlag = v;
    this.sim.invalidateRoutes();
  }
  /** Cases on the pallet being built, bottom layer first. */
  readonly stack: Load[] = [];
  private placing = false;
  private finished: Load | null = null;
  /**
   * The case being placed: since when, for how long (seconds), and where it was when the
   * palletizer took it (the end of the infeed). Null between cases. Views use it to move the
   * case from there to its place on the stack (`poseOf`).
   */
  placement: { load: Load; since: number; duration: number; from: Pose } | null = null;

  constructor(
    readonly sim: Simulation,
    private readonly opts: PalletizerOptions,
  ) {
    this.id = assertId('Palletizer', opts);
    warnUnknownKeys((m) => sim.warn(m), `Palletizer "${opts.id}"`, opts, ['id', 'position', 'yaw', 'perLayer', 'layers', 'cycleTime', 'output', 'pallet', 'overhang']);
    warnUnknownKeys((m) => sim.warn(m), `Palletizer "${opts.id}" pallet`, opts.pallet, LOAD_KEYS);
    assertPoint(opts.id, 'position', opts.position, true);
    assertFinite(opts.id, 'yaw', opts.yaw);
    assertInteger(opts.id, 'perLayer', opts.perLayer);
    assertInteger(opts.id, 'layers', opts.layers);
    assertNonNegative(opts.id, 'cycleTime', opts.cycleTime);
    assertNode(opts.id, 'output', opts.output, false);
    assertSizes(opts.id, 'pallet', opts.pallet);
    assertOneOf(opts.id, 'overhang', opts.overhang, ['warn', 'refuse'] as const);
    this.frame = { origin: { ...opts.position }, yaw: opts.yaw ?? 0 };
    this.perLayer = opts.perLayer ?? 4;
    this.layers = opts.layers ?? 3;
    this.busy = new BusyTracker(sim.time);
    sim.add(this);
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

  get size(): number {
    return this.perLayer * this.layers;
  }

  /** True if a case of this size fits on the pallet's footprint, either way round (a size the asker doesn't know counts as fitting). */
  fitsPallet(c: LoadSize): boolean {
    const PL = this.opts.pallet?.length ?? 1.2;
    const PW = this.opts.pallet?.width ?? 0.8;
    const L = c.length;
    const W = c.width ?? 0;
    const fit = (a: number, b: number) => a <= b + 1e-6;
    return (fit(L, PL) && fit(W, PW)) || (fit(W, PL) && fit(L, PW));
  }

  /** Case sizes already warned about as bigger than the pallet. */
  private readonly overhung = new Set<string>();

  private overhangWarn(c: LoadSize): void {
    const key = `${c.length} × ${c.width ?? '?'}`;
    if (this.overhung.has(key)) return;
    this.overhung.add(key);
    const refuse = this.opts.overhang === 'refuse';
    if (refuse) this.sim.metrics.inc(`${this.id}.oversize`);
    this.sim.warn(`"${this.id}": a ${key} m case overhangs the ${this.opts.pallet?.length ?? 1.2} × ${this.opts.pallet?.width ?? 0.8} m pallet${refuse ? '; it is refused and waits where it is' : ''}`);
  }

  canAccept(_load: LoadSize): boolean {
    if (this.opts.overhang === 'refuse' && !this.fitsPallet(_load)) {
      this.overhangWarn(_load);
      return false;
    }
    return !this.down && !this.placing && !this.finished && this.stack.length < this.size;
  }

  accept(load: Load): void {
    const sim = this.sim;
    const from = sim.poseOf(load) ?? toWorld(this.frame, 0, 0, 0, pose());
    load.holder = this;
    load.log(sim.time, this.id, 'enter');
    this.stack.push(load);
    if (!this.fitsPallet(load)) this.overhangWarn(load);
    this.placing = true;
    this.busy.set(sim.time, true);
    const duration = this.opts.cycleTime ?? 6;
    this.placement = { load, since: sim.time, duration, from: { ...from } };
    const act = sim.begin(() => ({ kind: 'process', work: 'stack', actor: this.id, place: this.id, load: load.id, began: sim.time }));
    sim.schedule(duration, () => {
      if (act) act.ended = sim.time;
      this.placing = false;
      this.placement = null;
      this.busy.set(sim.time, false);
      sim.metrics.mark(`${this.id}.cases`, sim.time);
      if (this.stack.length >= this.size) this.close();
    });
  }

  private close(): void {
    const sim = this.sim;
    const cases = this.stack.splice(0);
    const first = cases[0];
    const layers = first ? Math.ceil(cases.length / this.pattern(first).count) : this.layers;
    const top = cases.reduce((h, c) => Math.max(h, c.height), 0) * layers;
    const init: LoadInit = { kind: 'pallet', length: 1.2, width: 0.8, height: 0.15 + top, dest: cases[0]?.dest ?? null, ...this.opts.pallet };
    init.data = { ...(this.opts.pallet?.data ?? {}), cases: cases.map((c) => c.id) };
    if (first) {
      const p = this.pattern(first);
      const stack: PalletStack = { cases: cases.length, size: [first.length, first.width, first.height], cols: p.cols, rows: p.rows, turned: p.turned, deck: DECK };
      // A layer that holds fewer than the grid (perLayer) still spreads over it.
      if (p.count < p.cols * p.rows) stack.rows = Math.ceil(p.count / p.cols);
      init.data.stack = stack;
    }
    for (const c of cases) {
      c.log(sim.time, this.id, 'palletized');
      sim.removeLoad(c);
    }
    const pallet = sim.createLoad(init, this.id);
    pallet.holder = this;
    this.finished = pallet;
    sim.metrics.mark(`${this.id}.pallets`, sim.time);
    this.release();
  }

  private release(): void {
    const p = this.finished;
    if (!p) return;
    const out = this.opts.output;
    if (!out) {
      this.finished = null;
      this.sim.removeLoad(p);
    } else if (out.canAccept(p)) {
      this.finished = null;
      out.accept(p);
    }
  }

  step(): void {
    if (this.finished) this.release();
  }

  *busyTimes(now: number): Iterable<[string, number]> {
    yield [this.id, this.busy.busyTime(now)];
  }

  utilisation(): number {
    return this.busy.utilisation(this.sim.time);
  }

  /**
   * The layer pattern for cases of this size on the pallet: a grid of
   * `cols` × `rows`, lengthwise or turned, whichever fits more (at most `perLayer`).
   */
  pattern(c: { length: number; width: number }): { cols: number; rows: number; turned: boolean; count: number } {
    const PL = this.opts.pallet?.length ?? 1.2;
    const PW = this.opts.pallet?.width ?? 0.8;
    const { cols, rows, turned } = palletPattern(PL, PW, c);
    return { cols, rows, turned, count: Math.max(1, Math.min(this.perLayer, cols * rows)) };
  }

  poseOf(load: Load, out: Pose): Pose {
    if (load === this.finished) return toWorld(this.frame, 0, 0, 0, out);
    const i = Math.max(0, this.stack.indexOf(load));
    const first = this.stack[0] ?? load;
    const p = this.pattern(first);
    const layer = Math.floor(i / p.count);
    const k = i % p.count;
    // Each case in its own cell of the grid, centred on the pallet.
    const PL = this.opts.pallet?.length ?? 1.2;
    const PW = this.opts.pallet?.width ?? 0.8;
    const lx = ((k % p.cols) - (p.cols - 1) / 2) * (PL / p.cols);
    const lz = ((Math.floor(k / p.cols) % p.rows) - (p.rows - 1) / 2) * (PW / p.rows);
    return toWorld(this.frame, lx, DECK + layer * first.height, lz, out, p.turned ? Math.PI / 2 : 0);
  }
}

export interface DepalletizerOptions {
  id: string;
  position: Vec3;
  yaw?: number;
  /** Seconds to take off one case. Default 5. */
  cycleTime?: number;
  /**
   * Cases per pallet when the pallet doesn't say: a whole number, 1 or more.
   * Default 12. A pallet's own `data.cases` wins: a list (one entry per case,
   * as a palletizer writes it) or a whole number of cases; anything else
   * there throws when the pallet arrives.
   */
  cases?: number;
  /** The case loads to create. Default: kind "case", 0.4 × 0.3 × 0.25 m. */
  case?: LoadInit;
  /** Describe each case (overrides `case`), e.g. to draw a destination at random. Called once per case. */
  make?: (sim: Simulation, pallet: Load) => LoadInit;
  /** Where cases go. Without one, cases are removed as they are taken off (still counted in `<id>.cases`). */
  output?: FlowNode;
  /** Where empty pallets go. Without one, they are removed. */
  palletOutput?: FlowNode;
}

/**
 * Takes a pallet and sends its cases on one by one, every `cycleTime`
 * seconds as the output has room; then the empty pallet leaves.
 * Counters: `<id>.cases`, `<id>.pallets`.
 */
export class Depalletizer implements FlowNode, BusySource {
  readonly id: string;
  readonly frame: Frame;
  readonly busy: BusyTracker;
  private downFlag = false;
  /**
   * True while failed; routing avoids it. Setting it directly works like
   * `failures(sim).set(id, ...)` for routing: cached routes are re-planned.
   */
  get down(): boolean {
    return this.downFlag;
  }
  set down(v: boolean) {
    if (v === this.downFlag) return;
    this.downFlag = v;
    this.sim.invalidateRoutes();
  }
  private pallet: Load | null = null;
  /** The record of emptying it. */
  private act: Activity | undefined;
  private left = 0;
  private readyAt = 0;
  /** The next case, made and waiting for room at the output. */
  private next: LoadInit | null = null;
  private empty: Load | null = null;

  constructor(
    readonly sim: Simulation,
    private readonly opts: DepalletizerOptions,
  ) {
    this.id = assertId('Depalletizer', opts);
    warnUnknownKeys((m) => sim.warn(m), `Depalletizer "${opts.id}"`, opts, ['id', 'position', 'yaw', 'cycleTime', 'cases', 'case', 'make', 'output', 'palletOutput']);
    warnUnknownKeys((m) => sim.warn(m), `Depalletizer "${opts.id}" case`, opts.case, LOAD_KEYS);
    assertPoint(opts.id, 'position', opts.position, true);
    assertFinite(opts.id, 'yaw', opts.yaw);
    assertNonNegative(opts.id, 'cycleTime', opts.cycleTime);
    assertInteger(opts.id, 'cases', opts.cases);
    assertNode(opts.id, 'output', opts.output, false);
    assertNode(opts.id, 'palletOutput', opts.palletOutput, false);
    if (opts.make !== undefined && typeof opts.make !== 'function') throw new TypeError(`"${opts.id}": make must be a function`);
    assertSizes(opts.id, 'case', opts.case);
    this.frame = { origin: { ...opts.position }, yaw: opts.yaw ?? 0 };
    this.busy = new BusyTracker(sim.time);
    sim.add(this);
  }

  get output(): FlowNode | undefined {
    return this.opts.output;
  }

  set output(n: FlowNode | undefined) {
    this.opts.output = n;
    this.sim.invalidateRoutes();
  }

  get palletOutput(): FlowNode | undefined {
    return this.opts.palletOutput;
  }

  set palletOutput(n: FlowNode | undefined) {
    this.opts.palletOutput = n;
    this.sim.invalidateRoutes();
  }

  outlets(): readonly FlowNode[] {
    return [this.opts.output, this.opts.palletOutput].filter((n): n is FlowNode => !!n);
  }

  canAccept(_load: LoadSize): boolean {
    return !this.down && !this.pallet && !this.empty;
  }

  accept(load: Load): void {
    const sim = this.sim;
    const listed = load.data.cases;
    if (listed !== undefined && !Array.isArray(listed) && !(Number.isInteger(listed) && (listed as number) >= 0))
      throw new Error(`"${this.id}": pallet load ${load.id} has data.cases ${JSON.stringify(listed)}; it must be a list of cases or a whole number of them`);
    load.holder = this;
    load.log(sim.time, this.id, 'enter');
    this.pallet = load;
    this.left = Array.isArray(listed) ? listed.length : typeof listed === 'number' ? listed : (this.opts.cases ?? 12);
    if (!load.data.stack) {
      const c = { length: this.opts.case?.length ?? 0.4, width: this.opts.case?.width ?? 0.3, height: this.opts.case?.height ?? 0.25 };
      const p = palletPattern(load.length, load.width, c);
      // A copy: a dock's pallets may share one data object.
      load.data = { ...load.data, stack: { cases: this.left, size: [c.length, c.width, c.height], cols: p.cols, rows: p.rows, turned: p.turned, deck: DECK } satisfies PalletStack };
    }
    this.readyAt = sim.time + (this.opts.cycleTime ?? 5);
    this.busy.set(sim.time, true);
    this.act = sim.begin(() => ({ kind: 'process', work: 'unstack', actor: this.id, place: this.id, load: load.id, began: sim.time }));
  }

  step(): void {
    const sim = this.sim;
    if (this.empty) {
      const out = this.opts.palletOutput;
      if (!out) {
        sim.removeLoad(this.empty);
        this.empty = null;
      } else if (out.canAccept(this.empty)) {
        out.accept(this.empty);
        this.empty = null;
      }
    }
    const p = this.pallet;
    // Every case due by now leaves, so a cycle that isn't a whole number of steps keeps its rate.
    while (p && p === this.pallet && !this.down && sim.time + 1e-9 >= this.readyAt) {
      // A pallet with no cases (left) on it is simply emptied.
      if (this.left <= 0) return this.emptied(p);
      const out = this.opts.output;
      // make() runs once per case: the case waits here, made, while the output is full.
      const init: LoadInit = (this.next ??= { kind: 'case', length: 0.4, width: 0.3, height: 0.25, dest: p.dest, ...(this.opts.make ? this.opts.make(sim, p) : this.opts.case) });
      if (out && !out.canAccept({ length: init.length ?? 0.4, width: init.width ?? 0.3, height: init.height ?? 0.25 })) return;
      this.next = null;
      const c = sim.createLoad(init, this.id);
      sim.metrics.mark(`${this.id}.cases`, sim.time);
      if (out) out.accept(c);
      else sim.removeLoad(c);
      this.left--;
      const stack = p.data.stack as PalletStack | undefined;
      if (stack) stack.cases = this.left;
      // Count the next cycle from when this case was due, unless it was held back longer than a step.
      this.readyAt = (sim.time - this.readyAt < sim.dt - 1e-9 ? this.readyAt : sim.time) + (this.opts.cycleTime ?? 5);
      if (this.left <= 0) this.emptied(p);
    }
  }

  private emptied(p: Load): void {
    const sim = this.sim;
    this.pallet = null;
    if (this.act) this.act.ended = sim.time;
    this.act = undefined;
    this.busy.set(sim.time, false);
    sim.metrics.mark(`${this.id}.pallets`, sim.time);
    p.log(sim.time, this.id, 'emptied');
    this.empty = p;
  }

  *busyTimes(now: number): Iterable<[string, number]> {
    yield [this.id, this.busy.busyTime(now)];
  }

  utilisation(): number {
    return this.busy.utilisation(this.sim.time);
  }

  /** The pallet here: being emptied, or empty and waiting to leave. */
  get palletHere(): Load | null {
    return this.pallet ?? this.empty;
  }

  /** Cases still on the pallet being emptied. */
  get remaining(): number {
    return this.pallet ? this.left : 0;
  }

  poseOf(_load: Load, out: Pose): Pose {
    return toWorld(this.frame, 0, 0, 0, out);
  }
}
