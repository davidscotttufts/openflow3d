import { type DecisionContext, decisionContext } from '../policy.js';
import { badShifts, noLength, overlappingShifts } from '../shifts.js';
import { shortestTree } from '../shortest.js';
import type { BusySource, FlowNode, Load, LoadSize } from '../load.js';
import type { Pose, Vec3 } from '../math.js';
import { BusyTracker } from '../metrics.js';
import type { Activity, Simulation } from '../simulation.js';
import { assertId, assertInteger, assertNonNegative, assertOneOf, assertPoint, assertPositive, assertType, checkPolicy, checkTime, warnUnknownKeys } from './check.js';

const isPoint = (v: unknown): v is Vec3 => !!v && typeof v === 'object' && Number.isFinite((v as Vec3).x) && Number.isFinite((v as Vec3).z);

/** Most people a crew can have (each is simulated one by one). */
const MAX_CREW = 10_000;
/** Keys of a crew task (`CrewTask`). */
const TASK_KEYS = ['at', 'work', 'priority', 'onArrive', 'onDone', 'from', 'needs', 'via', 'until', 'then', 'about'];

export interface CrewOptions {
  id: string;
  /** Where the crew waits when there is nothing to do. Required. */
  home: Vec3;
  /** People in the crew: a whole number from 1 to 10 000. Default 1. */
  size?: number;
  /** Walking speed in m/s. Default 1.2. */
  speed?: number;
  /**
   * How walking distance is measured: 'manhattan' (along aisles, |dx| + |dz|,
   * the default) or 'straight'. People are drawn walking along the same route.
   */
  route?: 'manhattan' | 'straight';
  /** Go home when idle (true), or wait where the last task ended (false, the default). */
  returnHome?: boolean;
  /** Decisions to replace (docs/policies.md). */
  policy?: CrewPolicy;
  /**
   * Working hours, as [start, end] seconds of the day, each from 0 to 86400
   * (repeating daily; an end before the start runs past midnight). Outside
   * them people finish their task and go off. Default: always.
   */
  shifts?: [number, number][];
  /** Shifts of one person (by index), in place of the crew's. */
  hours?: readonly { person: number; shifts: [number, number][] }[];
  /**
   * Times one person (by index) isn't there, in seconds of simulated time, on
   * top of the shifts: someone who comes later, leaves early or is off sick.
   * Without `to`, to the end. They finish their task first.
   */
  away?: readonly { person: number; from: number; to?: number }[];
  /** A break of `length` seconds once a person has worked `after` seconds since the last one (taken between tasks). Both are required. */
  breaks?: { after: number; length: number };
  /** Work slows by this share per hour worked since the last break (0.05: 5% slower after an hour), 0 to 1. Default 0. */
  fatigue?: number;
  /** Learning curve: the first task takes `first` times as long (1 to 10), and the extra halves every `halfLife` tasks a person does. Both are required. */
  learning?: { first: number; halfLife: number };
  /** Skills per person, by index (the list repeats if shorter than the crew). Tasks with `needs` go only to people who have it. */
  skills?: string[][];
  /** Walk along a graph of waypoints and two-way lanes instead of across open floor. */
  walkGraph?: { waypoints: Record<string, Vec3>; lanes: [string, string][] };
}

/** Work for a crew member: walk to `at`, then work for `work` seconds. */
/** A task waiting for a person, as a crew policy sees it. */
export interface WaitingTask {
  task: CrewTask;
  /** Simulation time it started waiting. */
  since: number;
}

/**
 * Decisions a crew makes that a policy can take over. Return undefined from
 * either to use the built-in rule for that decision.
 */
export interface CrewPolicy {
  /**
   * A task has come in and people are free: which person goes (a `CrewMember.index`),
   * or null to queue the task (free people are offered it again each step). Built-in:
   * the nearest free person.
   */
  choosePerson?(obs: { crew: Crew; task: CrewTask; free: readonly CrewMember[] }, ctx: DecisionContext): number | null | undefined;
  /**
   * A person has finished and tasks are waiting: which one they take (an index
   * into `waiting`), or null to leave them all waiting for now (asked again next
   * step). Built-in: highest priority, then the longest waiting.
   */
  chooseTask?(obs: { crew: Crew; person: CrewMember; waiting: readonly WaitingTask[] }, ctx: DecisionContext): number | null | undefined;
}

export interface CrewTask {
  at: Vec3;
  /** Seconds of work once there: a constant or decided when the person arrives. */
  work: number | ((sim: Simulation) => number);
  /** Higher first. Default 0. Equal priorities: oldest first. */
  priority?: number;
  /** Called when the person arrives, before the work starts. */
  onArrive?: (sim: Simulation, person: number) => void;
  /** Called when the work is done. */
  onDone?: (sim: Simulation, person: number) => void;
  /** Who asked (for metrics and display), e.g. a station id. */
  from?: string;
  /** What it is about, for the record of it (`SimEvents.activity`), e.g. `{ load: 12 }` or `{ order: 3, sku: 'SKU-0007' }`. */
  about?: Readonly<Record<string, unknown>>;
  /** A skill the person must have (`CrewOptions.skills`). Default: anyone. */
  needs?: string;
  /**
   * Points to walk through on the way to `at`, in order, straight from one to
   * the next (round the end of a rack, say). A function gets where the person
   * starts from. Replaces the crew's `route` and `walkGraph` for this walk.
   */
  via?: readonly Vec3[] | ((from: Vec3) => readonly Vec3[]);
  /**
   * For work whose end isn't known beforehand, such as driving a truck: called
   * after `work` seconds with a function that ends the task. `Crew.due` says
   * when to.
   */
  until?: (done: () => void, sim: Simulation, person: number) => void;
  /**
   * Called after `onDone`: the same person's next task, taken up at once, with
   * no break, end of shift or other task in between. Return nothing to set the
   * person free. For a job with several stops, such as a pick tour. A task
   * that `needs` a skill this person lacks goes to someone who has it.
   */
  then?: (sim: Simulation, person: number) => CrewTask | null | undefined;
}

/** A crew member's state, for display and inspection. */
export interface CrewMember {
  index: number;
  /** `break` and `off` (outside a shift) only with `CrewOptions.breaks` and `shifts`. */
  state: 'idle' | 'walking' | 'working' | 'break' | 'off';
  /** Where the person is now (updated every step). */
  pos: Vec3;
  /** Heading in radians, along the direction of the last walk. */
  yaw: number;
  /** The task being walked to or worked on. */
  task: CrewTask | null;
  /** Total metres walked. */
  walked: number;
}

interface Person extends CrewMember {
  /** Worked seconds since the last break. */
  worked: number;
  /** When the task being done was taken up. */
  started: number;
  /** Tasks done. */
  done: number;
  skills: ReadonlySet<string> | null;
  /** Walking-graph route: points and cumulative lengths. */
  poly: Vec3[] | null;
  polyLen: number[];
  from: Vec3;
  to: Vec3;
  departAt: number;
  arriveAt: number;
  busy: BusyTracker;
  walkBusy: number;
  walkSince: number;
  /** Counts walks, so the end of a walk home given up for a task is ignored. */
  walkId: number;
}

/**
 * A pool of people who walk to where work is and do it: shared operators for
 * stations, replenishment, decanting, or any manual task. A task goes to the
 * nearest free person; a person who becomes free takes the highest-priority,
 * then oldest, waiting task. Walking time counts as busy time, and is also
 * reported on its own (`<id>.walkTime`, `<id>.walkDistance`), so labour
 * figures include the walking that real staffing plans must allow for.
 *
 * Give a `Station` a `crew` to make it wait for a person before processing.
 */
export class Crew implements FlowNode, BusySource {
  readonly id: string;
  readonly home: Vec3;
  readonly speed: number;
  readonly route: 'manhattan' | 'straight';
  private readonly returnHome: boolean;
  /** The policy in use, if any (`CrewOptions.policy`). */
  readonly policy: CrewPolicy | null;
  private readonly ctx: Record<string, DecisionContext> = {};
  private readonly people: Person[] = [];
  private readonly queue: { task: CrewTask; since: number; seq: number }[] = [];
  private seq = 0;
  private readonly opts: CrewOptions;
  private readonly graph: { pts: Vec3[]; adj: { to: number; len: number }[][]; trees: Map<number, { dist: Float64Array; prev: Int32Array }> } | null;

  constructor(
    readonly sim: Simulation,
    opts: CrewOptions,
  ) {
    this.id = assertId('Crew', opts);
    warnUnknownKeys((m) => sim.warn(m), `Crew "${opts.id}"`, opts, ['id', 'home', 'size', 'speed', 'route', 'returnHome', 'policy', 'shifts', 'hours', 'away', 'breaks', 'fatigue', 'learning', 'skills', 'walkGraph']);
    const id = opts.id;
    const warn = (m: string) => sim.warn(m);
    assertPoint(id, 'home', opts.home, true);
    assertInteger(id, 'size', opts.size);
    if (opts.size !== undefined && opts.size > MAX_CREW) throw new RangeError(`"${id}": size must be at most ${MAX_CREW} (got ${opts.size})`);
    assertOneOf(opts.id, 'route', opts.route, ['manhattan', 'straight'] as const);
    if (opts.shifts !== undefined) {
      if (!Array.isArray(opts.shifts)) throw new Error(`"${opts.id}": shifts must be a list of [start, end] seconds of the day`);
      opts.shifts.forEach((sh, k) => {
        if (!(Array.isArray(sh) && sh.length === 2 && sh.every((v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 86400)))
          throw new Error(`"${opts.id}": shifts[${k}] must be [start, end] in seconds of the day, each from 0 to 86400 (got ${JSON.stringify(sh)})`);
        if (noLength(sh)) throw new Error(`"${opts.id}": shifts[${k}] starts and ends at the same time of day (${sh[0]} s), so it has no length; for round-the-clock work leave out shifts or use [0, 86400]`);
      });
      // An empty list reads as "no shifts" (always on), the opposite of what it seems to say; overlapping shifts double-count nothing but hide a typo.
      if (!opts.shifts.length) throw new Error(`"${opts.id}": shifts is an empty list; leave out shifts for round-the-clock work, or list at least one [start, end]`);
      const ov = overlappingShifts(opts.shifts);
      if (ov) throw new Error(`"${opts.id}": shifts[${ov[0]}] ${JSON.stringify(opts.shifts[ov[0]])} and shifts[${ov[1]}] ${JSON.stringify(opts.shifts[ov[1]])} overlap; shifts must not cover the same time of day (one may end as the next starts)`);
    }
    if (opts.skills !== undefined && !(Array.isArray(opts.skills) && opts.skills.every((l) => Array.isArray(l) && l.every((x) => typeof x === 'string')))) throw new Error(`"${opts.id}": skills must be a list, per person, of lists of skill names`);
    assertType(opts.id, 'returnHome', opts.returnHome, 'boolean');
    const wg = opts.walkGraph as { waypoints?: unknown; lanes?: unknown } | undefined;
    if (wg !== undefined) {
      const bad = (f: string, want: string, got: unknown) => new TypeError(`"${opts.id}": walkGraph${f} must be ${want} (got ${JSON.stringify(got)})`);
      if (wg === null || typeof wg !== 'object') throw bad('', '{ waypoints, lanes }', wg);
      warnUnknownKeys(warn, `Crew "${opts.id}" walkGraph`, wg, ['waypoints', 'lanes']);
      if (!wg.waypoints || typeof wg.waypoints !== 'object' || Array.isArray(wg.waypoints) || !Object.keys(wg.waypoints).length) throw bad('.waypoints', 'an object of named points, at least one', wg.waypoints);
      for (const [k, p] of Object.entries(wg.waypoints)) assertPoint(opts.id, `walkGraph.waypoints.${k}`, p, true);
      if (!Array.isArray(wg.lanes) || !wg.lanes.every((l) => Array.isArray(l) && l.length === 2 && l.every((w) => typeof w === 'string'))) throw bad('.lanes', 'a list of [from, to] names', wg.lanes);
    }
    assertPositive(opts.id, 'speed', opts.speed);
    assertNonNegative(opts.id, 'fatigue', opts.fatigue);
    if (opts.fatigue !== undefined && opts.fatigue > 1) throw new RangeError(`"${opts.id}": fatigue must be 0 to 1, the share work slows per hour (got ${opts.fatigue})`);
    // breaks and learning must be objects with their fields: learning: NaN (falsy) or a misspelt field ("frist") used to be ignored.
    for (const [f, keys] of [['breaks', ['after', 'length']], ['learning', ['first', 'halfLife']]] as const) {
      const v = opts[f] as Record<string, unknown> | undefined;
      if (v === undefined) continue;
      if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(`"${opts.id}": ${f} must be { ${keys.join(', ')} } (got ${typeof v === 'number' ? String(v) : JSON.stringify(v)})`);
      warnUnknownKeys((m) => sim.warn(m), `Crew "${opts.id}" ${f}`, v, keys);
      for (const k of keys) if (v[k] === undefined) throw new Error(`"${opts.id}": ${f}.${k} is required (${f} is { ${keys.join(', ')} })`);
    }
    if (opts.breaks) {
      assertPositive(id, 'breaks.after', opts.breaks.after);
      assertNonNegative(id, 'breaks.length', opts.breaks.length);
    }
    if (opts.learning) {
      const f = opts.learning.first;
      if (!(typeof f === 'number' && f >= 1 && f <= 10)) throw new RangeError(`"${id}": learning.first must be 1 to 10 (got ${f})`);
      assertPositive(id, 'learning.halfLife', opts.learning.halfLife);
    }
    this.home = { ...opts.home };
    this.speed = opts.speed ?? 1.2;
    this.route = opts.route ?? 'manhattan';
    this.returnHome = opts.returnHome ?? false;
    this.policy = checkPolicy(warn, `Crew "${id}"`, id, opts.policy, ['choosePerson', 'chooseTask']);
    this.opts = opts;
    this.graph = null;
    if (opts.walkGraph) {
      const ids = Object.keys(opts.walkGraph.waypoints);
      const pts = ids.map((k) => ({ ...(opts.walkGraph!.waypoints[k] as Vec3) }));
      const adj: { to: number; len: number }[][] = pts.map(() => []);
      for (const [a, b] of opts.walkGraph.lanes) {
        const ia = ids.indexOf(a);
        const ib = ids.indexOf(b);
        if (ia < 0 || ib < 0) throw new Error(`${this.id}: walk graph lane names unknown waypoint "${ia < 0 ? a : b}"`);
        const len = Math.hypot(pts[ib]!.x - pts[ia]!.x, pts[ib]!.z - pts[ia]!.z);
        adj[ia]!.push({ to: ib, len });
        adj[ib]!.push({ to: ia, len });
      }
      this.graph = { pts, adj, trees: new Map() };
    }
    const n = opts.size ?? 1;
    for (let i = 0; i < n; i++) {
      // Stand side by side at home.
      const pos = { x: this.home.x + (i - (n - 1) / 2) * 0.8, y: this.home.y, z: this.home.z };
      const sk = opts.skills?.length ? (opts.skills[i % opts.skills.length] as string[]) : null;
      this.people.push({ index: i, state: 'idle', pos: { ...pos }, yaw: 0, task: null, walked: 0, worked: 0, started: 0, done: 0, skills: sk ? new Set(sk) : null, poly: null, polyLen: [], from: { ...pos }, to: { ...pos }, departAt: 0, arriveAt: 0, busy: new BusyTracker(sim.time), walkBusy: 0, walkSince: 0, walkId: 0 });
    }
    sim.add(this);
    for (const k of ['away', 'hours'] as const) if (opts[k] !== undefined && !Array.isArray(opts[k])) throw new TypeError(`"${id}": ${k} must be a list (got ${JSON.stringify(opts[k])})`);
    (opts.away ?? []).forEach((a, i) => {
      const f = `away[${i}]`;
      if (a) warnUnknownKeys(warn, `Crew "${id}" ${f}`, a, ['person', 'from', 'to']);
      if (!a || !Number.isInteger(a.person) || !this.people[a.person]) throw new RangeError(`"${id}": ${f}.person must be from 0 to ${n - 1} (got ${JSON.stringify(a?.person)})`);
      if (a.from === undefined) throw new TypeError(`"${id}": ${f}.from is required (seconds)`);
      assertNonNegative(id, `${f}.from`, a.from);
      assertNonNegative(id, `${f}.to`, a.to);
      if (a.to !== undefined && a.to <= a.from) throw new RangeError(`"${id}": ${f}.to must be after from (got ${a.to} for ${a.from})`);
    });
    for (const [i, h] of (opts.hours ?? []).entries()) {
      if (!h || !Number.isInteger(h.person) || !this.people[h.person]) throw new RangeError(`"${id}": hours[${i}].person must be from 0 to ${n - 1} (got ${JSON.stringify(h?.person)})`);
      warnUnknownKeys(warn, `Crew "${id}" hours[${i}]`, h, ['person', 'shifts']);
      if (opts.hours!.findIndex((o) => o.person === h.person) < i) throw new Error(`"${id}": hours[${i}] is a second entry for person ${h.person}; put all their shifts in one`);
      const bad = badShifts(h.shifts);
      if (bad) throw new RangeError(`"${id}": hours[${i}].shifts ${bad}`);
    }
    // People start off if the run starts when they aren't there.
    for (const p of this.people) if (this.offUntil(p, sim.time) !== null) this.goOff(p);
  }

  /** The shifts of one person, or the crew's; undefined without any. */
  private shiftsOf(person: number): [number, number][] | undefined {
    return this.opts.hours?.find((h) => h.person === person)?.shifts ?? this.opts.shifts;
  }

  /** True if `t` is inside a shift of the crew (always, without shifts). */
  onShift(t: number): boolean {
    return this.personOnShift(-1, t);
  }

  /** The same for one person, who may have `hours` of their own. */
  personOnShift(person: number, t: number): boolean {
    const sh = this.shiftsOf(person);
    if (!sh?.length) return true;
    const tod = ((t % 86400) + 86400) % 86400;
    return sh.some(([a, b]) => (a <= b ? tod >= a && tod < b : tod >= a || tod < b));
  }

  /** The next shift start after `t`. */
  private nextShiftStart(t: number, person: number): number {
    const day = Math.floor(t / 86400) * 86400;
    let best = Infinity;
    for (const [a] of this.shiftsOf(person) ?? []) for (const d of [day, day + 86400]) if (d + a > t && d + a < best) best = d + a;
    return best;
  }

  /** Is anyone ever not there? */
  private get timed(): boolean {
    const o = this.opts;
    return !!(o.shifts?.length || o.hours?.length || o.away?.length);
  }

  /** When a person who isn't there at `t` is back (Infinity: never), or null if they are there. */
  private offUntil(p: Person, t: number): number | null {
    if (!this.timed) return null;
    let back = t;
    for (;;) {
      const a = this.opts.away?.find((x) => x.person === p.index && back >= x.from && back < (x.to ?? Infinity));
      const next = a ? (a.to ?? Infinity) : this.personOnShift(p.index, back) ? back : this.nextShiftStart(back, p.index);
      if (next === back) return back === t ? null : back;
      if (next === Infinity) return next;
      back = next;
    }
  }

  /** Should this person be there now? False outside the shifts and while `away`. */
  present(person: number): boolean {
    const p = this.people[person];
    if (!p) throw new RangeError(`"${this.id}": no person ${person}`);
    return this.offUntil(p, this.sim.time) === null;
  }

  private goOff(p: Person): void {
    const sim = this.sim;
    p.state = 'off';
    p.busy.set(sim.time, false);
    const back = this.offUntil(p, sim.time) ?? sim.time;
    if (back === Infinity) return;
    const since = sim.time;
    sim.at(back, () => {
      sim.metrics.stat(`${this.id}.offShift`).add(sim.time - since);
      p.state = 'idle';
      p.worked = 0;
      if (this.queue.length) this.next(p);
    });
  }

  private qualified(p: Person, task: CrewTask): boolean {
    return !task.needs || !!p.skills?.has(task.needs);
  }

  /** True if someone in the crew has `skill` (`CrewOptions.skills`). */
  hasSkill(skill: string): boolean {
    return this.people.some((p) => !!p.skills?.has(skill));
  }

  /** How long `p` takes for work that nominally takes `w` seconds (fatigue and learning). */
  private pace(p: Person, w: number): number {
    const o = this.opts;
    if (o.fatigue) w *= 1 + o.fatigue * (p.worked / 3600);
    if (o.learning) w *= 1 + (o.learning.first - 1) * 2 ** (-p.done / o.learning.halfLife);
    return w;
  }

  /** The crew members, for display. */
  get members(): readonly CrewMember[] {
    return this.people;
  }

  /** Tasks waiting for a free person. */
  get waiting(): number {
    return this.queue.length;
  }

  /** The tasks waiting for a free person, and since when. */
  get waitingTasks(): readonly WaitingTask[] {
    return this.queue;
  }

  /** Walking distance between two points by this crew's route rule. */
  distance(a: Vec3, b: Vec3): number {
    if (this.graph) return this.graphRoute(a, b).len;
    const dx = Math.abs(b.x - a.x);
    const dz = Math.abs(b.z - a.z);
    return this.route === 'manhattan' ? dx + dz : Math.hypot(dx, dz);
  }

  private context(point: string): DecisionContext {
    let c = this.ctx[point];
    if (!c) c = this.ctx[point] = decisionContext(this.sim, this.id, point);
    return c;
  }

  /** Throws for a task that makes no sense, naming the field. */
  private check(task: CrewTask): void {
    const who = `"${this.id}": a task${task?.from ? ` from "${task.from}"` : ''}`;
    if (!task || typeof task !== 'object') throw new TypeError(`"${this.id}": request needs a task ({ at, work, ... })`);
    if (!(task.at && Number.isFinite(task.at.x) && Number.isFinite(task.at.y ?? 0) && Number.isFinite(task.at.z))) throw new Error(`${who}: at must be a point with finite x, y and z (got ${JSON.stringify(task.at)})`);
    if (typeof task.work === 'number') checkTime(this.id, `work of a task${task.from ? ` from "${task.from}"` : ''}`, task.work);
    else if (typeof task.work !== 'function') throw new TypeError(`${who}: work must be a number of seconds or a function (got ${typeof task.work})`);
    if (task.priority !== undefined && !Number.isFinite(task.priority)) throw new Error(`${who}: priority must be a finite number (got ${task.priority})`);
    if (task.then !== undefined && typeof task.then !== 'function') throw new TypeError(`${who}: then must be a function that returns the next task`);
    if (task.until !== undefined && typeof task.until !== 'function') throw new TypeError(`${who}: until must be a function`);
    if (task.via !== undefined && typeof task.via !== 'function' && !(Array.isArray(task.via) && task.via.every(isPoint))) throw new TypeError(`${who}: via must be a list of points with finite x and z, or a function that returns one`);
    // A task nobody can ever do would wait for ever: say so instead.
    warnUnknownKeys((m) => this.sim.warn(m), `Crew "${this.id}" task${task.from ? ` from "${task.from}"` : ''}`, task, TASK_KEYS);
    if (task.needs && !this.hasSkill(task.needs)) throw new Error(`"${this.id}": a task${task.from ? ` from "${task.from}"` : ''} needs skill "${task.needs}", which nobody in the crew has`);
  }

  /**
   * Should a person on a long task (`CrewTask.until`) be let go at the next
   * chance? True when their break or the end of their shift is due, or when a
   * task they can do waits that has a priority above `priority`.
   */
  due(person: number, priority = 0): boolean {
    const p = this.people[person];
    if (!p) throw new RangeError(`"${this.id}": no person ${person}`);
    if (this.offUntil(p, this.sim.time) !== null) return true;
    const br = this.opts.breaks;
    if (br && p.worked + (p.task ? this.sim.time - p.started : 0) >= br.after) return true;
    return this.queue.some((q) => (q.task.priority ?? 0) > priority && this.qualified(p, q.task));
  }

  /** Ask for a person. The task waits until someone is free. */
  request(task: CrewTask): void {
    this.check(task);
    // Someone walking home (with no task) is free too, on shift: they turn round from where they are.
    const free = this.people.filter((p) => (p.state === 'idle' || (p.state === 'walking' && !p.task && this.offUntil(p, this.sim.time) === null)) && this.qualified(p, task));
    for (const p of free) this.place(p, this.sim.time);
    if (free.length && this.policy?.choosePerson) {
      const who = this.policy.choosePerson({ crew: this, task, free }, this.context('choosePerson'));
      if (who !== undefined) {
        const p = who === null ? null : free.find((x) => x.index === who);
        if (who !== null && !p) throw new Error(`${this.id}: policy chose person ${who}, who isn't free`);
        if (p) this.assign(p, task);
        else this.queue.push({ task, since: this.sim.time, seq: this.seq++ });
        return;
      }
    }
    if (free.length) {
      let best = free[0]!;
      for (const p of free) if (this.distance(p.pos, task.at) < this.distance(best.pos, task.at)) best = p;
      this.assign(best, task);
      return;
    }
    this.queue.push({ task, since: this.sim.time, seq: this.seq++ });
  }

  /** Take back a task (the object given to `request`) that still waits for a person. False if someone has taken it up, or it isn't here. */
  cancel(task: CrewTask): boolean {
    const i = this.queue.findIndex((q) => q.task === task);
    if (i >= 0) this.queue.splice(i, 1);
    return i >= 0;
  }

  private assign(p: Person, task: CrewTask, asked = this.sim.time, first?: Activity): void {
    const sim = this.sim;
    const load = task.about?.load;
    const act = sim.begin(() => ({ kind: 'task', actor: `${this.id}/person/${p.index}`, place: task.from, ...(typeof load === 'number' && { load }), ...(task.about && { about: task.about }), asked, ...(first && { first }), began: sim.time }));
    // Give up a walk home where they are; the part walked counts.
    if (p.state === 'walking') this.addWalk(p, (sim.time - p.departAt) * this.speed);
    p.task = task;
    p.busy.set(sim.time, true);
    p.started = sim.time;
    const via = typeof task.via === 'function' ? task.via({ ...p.pos }) : task.via;
    this.walk(p, task.at, () => {
      if (act) act.reached = sim.time;
      task.onArrive?.(sim, p.index);
      p.state = 'working';
      let w = typeof task.work === 'number' ? task.work : checkTime(this.id, `work of a task${task.from ? ` from "${task.from}"` : ''}`, task.work(sim), ' (returned by its work function)');
      if (this.opts.fatigue || this.opts.learning) w = this.pace(p, w);
      const done = () => {
        if (p.task !== task) return;
        if (act) act.ended = sim.time;
        sim.metrics.mark(`${this.id}.tasks`, sim.time);
        p.worked += sim.time - p.started;
        p.done++;
        p.task = null;
        task.onDone?.(sim, p.index);
        const more = task.then?.(sim, p.index);
        if (more) this.check(more);
        if (more && this.qualified(p, more)) return this.assign(p, more, sim.time, act?.first ?? act);
        // A next task this person can't do goes to someone who can.
        if (more) this.request(more);
        this.next(p);
      };
      sim.schedule(Math.max(0, w), () => (task.until ? task.until(done, sim, p.index) : done()));
    }, via);
  }

  private nearestPoint(v: Vec3): number {
    const pts = this.graph!.pts;
    let bi = 0;
    let bd = Infinity;
    for (let i = 0; i < pts.length; i++) {
      const d = Math.hypot(pts[i]!.x - v.x, pts[i]!.z - v.z);
      if (d < bd) {
        bd = d;
        bi = i;
      }
    }
    return bi;
  }

  /** The walk from a to b on the walking graph: onto the nearest waypoint, along lanes, off at the end. */
  private graphRoute(a: Vec3, b: Vec3): { pts: Vec3[]; len: number } {
    const g = this.graph!;
    const ia = this.nearestPoint(a);
    const ib = this.nearestPoint(b);
    let tree = g.trees.get(ia);
    if (!tree) {
      tree = shortestTree(g.pts.length, g.adj, ia);
      g.trees.set(ia, tree);
    }
    if (tree.dist[ib] === Infinity) {
      // Not connected: walk straight.
      return { pts: [a, b], len: Math.hypot(b.x - a.x, b.z - a.z) };
    }
    const chain: number[] = [];
    for (let k = ib; k >= 0; k = tree.prev[k]!) chain.unshift(k);
    const pts = [a, ...chain.map((k) => g.pts[k]!), b];
    let len = 0;
    for (let i = 1; i < pts.length; i++) len += Math.hypot(pts[i]!.x - pts[i - 1]!.x, pts[i]!.z - pts[i - 1]!.z);
    return { pts, len };
  }

  private walk(p: Person, to: Vec3, then: () => void, via?: readonly Vec3[]): void {
    const sim = this.sim;
    let d: number;
    p.poly = null;
    if (via || this.graph) {
      const pts = via ? [p.pos, ...via, to] : this.graphRoute(p.pos, to).pts;
      p.poly = pts.map((q) => ({ ...q }));
      p.polyLen = [0];
      for (let i = 1; i < p.poly.length; i++) p.polyLen.push(p.polyLen[i - 1]! + Math.hypot(p.poly[i]!.x - p.poly[i - 1]!.x, p.poly[i]!.z - p.poly[i - 1]!.z));
      d = p.polyLen[p.polyLen.length - 1]!;
    } else d = this.distance(p.pos, to);
    p.from = { ...p.pos };
    p.to = { ...to };
    p.departAt = sim.time;
    p.arriveAt = sim.time + d / this.speed;
    p.state = 'walking';
    p.walkSince = sim.time;
    const id = ++p.walkId;
    if (d > 1e-6) p.yaw = Math.atan2(to.z - p.pos.z, to.x - p.pos.x);
    sim.schedule(d / this.speed, () => {
      if (p.walkId !== id) return;
      p.pos = { ...to };
      this.addWalk(p, d);
      then();
    });
  }

  /** Count a walk, or the part of one walked. */
  private addWalk(p: Person, d: number): void {
    p.walked += d;
    p.walkBusy += this.sim.time - p.walkSince;
    this.sim.metrics.stat(`${this.id}.walkDistance`).add(d);
    this.sim.metrics.stat(`${this.id}.walkTime`).add(this.sim.time - p.walkSince);
  }

  private next(p: Person): void {
    const sim = this.sim;
    if (this.offUntil(p, sim.time) !== null) return this.goOff(p);
    const br = this.opts.breaks;
    if (br && p.worked >= br.after) {
      p.state = 'break';
      p.busy.set(sim.time, false);
      sim.metrics.mark(`${this.id}.breaks`, sim.time);
      sim.schedule(br.length, () => {
        sim.metrics.stat(`${this.id}.breakTime`).add(br.length);
        p.worked = 0;
        p.state = 'idle';
        this.next(p);
      });
      return;
    }
    let chosen: number | null | undefined;
    if (this.queue.length && this.policy?.chooseTask) {
      chosen = this.policy.chooseTask({ crew: this, person: p, waiting: this.queue }, this.context('chooseTask'));
      if (chosen !== undefined && chosen !== null && !(Number.isInteger(chosen) && chosen >= 0 && chosen < this.queue.length)) throw new Error(`${this.id}: policy chose waiting task ${JSON.stringify(chosen) ?? String(chosen)} of ${this.queue.length} (give a whole number from 0, or null)`);
      if (chosen !== undefined && chosen !== null && !this.qualified(p, this.queue[chosen]!.task)) throw new Error(`${this.id}: policy gave person ${p.index} a task needing "${this.queue[chosen]!.task.needs}"`);
    }
    if (chosen !== undefined && chosen !== null) {
      const [q] = this.queue.splice(chosen, 1);
      sim.metrics.stat(`${this.id}.taskWait`).add(sim.time - q!.since);
      this.assign(p, q!.task, q!.since);
      return;
    }
    if (this.queue.length && chosen === undefined) {
      // Highest priority, then oldest (of the tasks this person can do).
      let bi = this.queue.findIndex((q) => this.qualified(p, q.task));
      for (let i = bi + 1; bi >= 0 && i < this.queue.length; i++) {
        const a = this.queue[i]!;
        const b = this.queue[bi]!;
        if (!this.qualified(p, a.task)) continue;
        if ((a.task.priority ?? 0) > (b.task.priority ?? 0) || ((a.task.priority ?? 0) === (b.task.priority ?? 0) && a.seq < b.seq)) bi = i;
      }
      if (bi >= 0) {
        const [q] = this.queue.splice(bi, 1);
        sim.metrics.stat(`${this.id}.taskWait`).add(sim.time - q!.since);
        this.assign(p, q!.task, q!.since);
        return;
      }
    }
    p.state = 'idle';
    p.busy.set(sim.time, false);
    if (this.returnHome && this.distance(p.pos, this.home) > 0.5) {
      this.walk(p, this.home, () => {
        p.state = 'idle';
        // A task may have come in on the way home (one a policy held back).
        if (this.queue.length) this.next(p);
      });
      p.state = 'walking';
    }
  }

  /** Busy share (walking + working) of one person, or the mean over the crew. */
  utilisation(person?: number): number {
    const now = this.sim.time;
    if (person !== undefined) return this.people[person]?.busy.utilisation(now) ?? 0;
    return this.people.reduce((s, p) => s + p.busy.utilisation(now), 0) / this.people.length;
  }

  /** Share of time spent walking, over the crew. */
  walkShare(): number {
    const now = this.sim.time;
    if (now <= 0) return 0;
    let t = 0;
    for (const p of this.people) t += p.walkBusy + (p.state === 'walking' ? now - p.walkSince : 0);
    return t / (now * this.people.length);
  }

  busyTimes(now: number): Iterable<[string, number]> {
    return this.people.map((p) => [`${this.id}/person/${p.index}`, p.busy.busyTime(now)] as [string, number]);
  }

  /** Move walking people along their routes (called every step). */
  step(): void {
    const t = this.sim.time;
    // With a policy that can say "not now", idle people and waiting tasks can both
    // exist: ask again each step. (Without one they never do.)
    if (this.policy && this.queue.length) for (const p of this.people) if (p.state === 'idle' && this.queue.length) this.next(p);
    // At the end of a shift, people with nothing to do go off.
    if (this.timed) for (const p of this.people) if (p.state === 'idle' && this.offUntil(p, t) !== null) this.goOff(p);
    for (const p of this.people) if (p.state === 'walking') this.place(p, t);
  }

  /** Put a walking person where they are at time `t` on their route. */
  private place(p: Person, t: number): void {
    if (p.arriveAt <= p.departAt) return;
    const f = Math.min(1, Math.max(0, (t - p.departAt) / (p.arriveAt - p.departAt)));
    if (p.poly) {
      const s = f * p.polyLen[p.polyLen.length - 1]!;
      let i = 1;
      while (i < p.poly.length - 1 && p.polyLen[i]! < s) i++;
      const a = p.poly[i - 1]!;
      const b = p.poly[i]!;
      const seg = p.polyLen[i]! - p.polyLen[i - 1]!;
      const u = seg > 1e-9 ? (s - p.polyLen[i - 1]!) / seg : 1;
      p.pos.x = a.x + (b.x - a.x) * u;
      p.pos.z = a.z + (b.z - a.z) * u;
      if (seg > 1e-6) p.yaw = Math.atan2(b.z - a.z, b.x - a.x);
    } else if (this.route === 'manhattan') {
      // Along x first, then z.
      const dx = p.to.x - p.from.x;
      const dz = p.to.z - p.from.z;
      const total = Math.abs(dx) + Math.abs(dz);
      const s = f * total;
      if (s <= Math.abs(dx)) {
        p.pos.x = p.from.x + Math.sign(dx) * s;
        p.pos.z = p.from.z;
        if (Math.abs(dx) > 1e-6) p.yaw = dx > 0 ? 0 : Math.PI;
      } else {
        p.pos.x = p.to.x;
        p.pos.z = p.from.z + Math.sign(dz) * (s - Math.abs(dx));
        if (Math.abs(dz) > 1e-6) p.yaw = dz > 0 ? Math.PI / 2 : -Math.PI / 2;
      }
    } else {
      p.pos.x = p.from.x + (p.to.x - p.from.x) * f;
      p.pos.z = p.from.z + (p.to.z - p.from.z) * f;
    }
    p.pos.y = p.from.y + (p.to.y - p.from.y) * f;
  }

  // A crew holds no loads; it is a node so renderers and inspectors can find it.
  canAccept(_load: LoadSize): boolean {
    return false;
  }

  accept(_load: Load): void {
    throw new Error(`Crew "${this.id}" does not take loads`);
  }

  poseOf(_load: Load, out: Pose): Pose {
    return out;
  }
}
