import { Crew } from './equipment/crew.js';
import { Fleet } from './equipment/fleet.js';
import { Station } from './equipment/station.js';
import { StorageAisle } from './equipment/storage.js';
import { failures } from './failures.js';
import type { BusySource } from './load.js';
import { BusyTracker } from './metrics.js';
import type { Simulation } from './simulation.js';
import { RESOURCE_STATES, type RecordStatesOptions, type ResourceState, type StateLog, type StateRecorder, type StateSegment, type StateSummary } from './states.js';
import { assertKnownKeys } from './keys.js';

interface Probe {
  key: string;
  read: () => ResourceState;
  state: ResourceState;
  from: number;
  /** The closed segment before `from`, not yet in the log (so a zero-length change can still merge back into it). */
  prev: StateSegment | null;
  /** Time of the last engine report (busy change, failure) since the last step, or -1. */
  hook: number;
  totals: Record<ResourceState, number>;
}

const zeros = (): Record<ResourceState, number> => ({ busy: 0, blocked: 0, travel: 0, starved: 0, off: 0, idle: 0, down: 0 });
// busyTime(t) grows with t only while busy, so this reads the state without touching the tracker.
const working = (b: BusyTracker): boolean => b.busyTime(1) !== b.busyTime(0);

/**
 * Records each resource's state over time as segments, for a Gantt chart
 * (`<GanttChart>` in `openflow3d/react`) or a CSV. Make it with
 * `recordStates(sim)` after the scenario is built; it only watches, so the
 * run's results are the same with it or without it.
 *
 * Times are exact where the engine reports a change (a busy tracker switching,
 * a failure); other changes (a vehicle starting to move, a blocked station
 * releasing its load) are placed at the end of the time step they happen in.
 */
class Recorder implements StateRecorder {
  /** Start of the recorded period. */
  readonly since: number;
  readonly maxSegments: number;
  private readonly probes: Probe[] = [];
  private readonly segs: StateSegment[] = [];
  private head = 0;
  private droppedCount = 0;
  /** Time `stop()` was called, or null while recording. */
  private end: number | null = null;
  private readonly undo: (() => void)[] = [];
  private readonly sources: {
    src: BusySource;
    last: Map<string, number>;
    cur: Map<string, number>;
  }[] = [];

  constructor(
    readonly sim: Simulation,
    opts: RecordStatesOptions = {},
  ) {
    if (!opts || typeof opts !== 'object' || Array.isArray(opts)) throw new TypeError('recordStates: options must be an object, { nodes?, since?, maxSegments? }');
    assertKnownKeys(opts, ['nodes', 'since', 'maxSegments'], 'recordStates');
    const { nodes, since = sim.time, maxSegments = 100_000 } = opts;
    if (nodes !== undefined && !(Array.isArray(nodes) && nodes.every((n) => typeof n === 'string'))) throw new TypeError('recordStates: nodes must be a list of node ids');
    if (!Number.isFinite(since)) throw new RangeError(`recordStates: since must be a finite time, got ${since}`);
    if (!(Number.isInteger(maxSegments) && maxSegments >= 1)) throw new RangeError(`recordStates: maxSegments must be a whole number of 1 or more, got ${maxSegments}`);
    for (const n of nodes ?? []) if (!sim.hasId(n)) throw new Error(`recordStates: unknown node "${n}"`);
    this.since = Math.max(since, sim.time);
    this.maxSegments = maxSegments;
    const want = nodes ? new Set(nodes) : null;
    const fl = failures(sim);
    const isDown = (key: string, id: string) => fl.isDown(key) || fl.isDown(id);
    const seen = new Set<object>();
    const add = (key: string, read: () => ResourceState, tracker?: BusyTracker) => {
      const p: Probe = {
        key,
        read,
        state: read(),
        from: sim.time,
        prev: null,
        hook: -1,
        totals: zeros(),
      };
      this.probes.push(p);
      if (tracker) this.watch(tracker, p);
    };
    const machine = (key: string, id: string, b: BusyTracker, down: () => boolean) => add(key, () => (down() || isDown(key, id) ? 'down' : working(b) ? 'busy' : 'idle'), b);
    const visit = (n: object) => {
      if (seen.has(n)) return;
      seen.add(n);
      const id = (n as { id: string }).id;
      if (want && !want.has(id)) return;
      if (n instanceof Station) add(id, () => (n.down || isDown(id, id) ? 'down' : !n.open ? 'off' : working(n.busy) ? 'busy' : n.occupancy ? 'blocked' : 'starved'), n.busy);
      else if (n instanceof StorageAisle) {
        const parts = n as unknown as {
          shuttleList: { busy: BusyTracker; down: boolean }[];
          liftList: { busy: BusyTracker; down: boolean }[];
        };
        parts.shuttleList.forEach((s, l) => machine(`${id}/shuttle/${l}`, id, s.busy, () => s.down));
        parts.liftList.forEach((s, i) => machine(`${id}/lift/${i}`, id, s.busy, () => s.down));
      } else if (n instanceof Fleet)
        for (const v of n.vehicles) {
          const key = `${id}/vehicle/${v.index}`;
          const w = v as typeof v & {
            busy: BusyTracker;
            waitingSince: number | null;
          };
          add(key, () => (v.down || isDown(key, id) ? 'down' : v.state === 'loading' || v.state === 'unloading' ? 'busy' : v.state === 'idle' ? 'idle' : w.waitingSince !== null ? 'blocked' : 'travel'), w.busy);
        }
      else if (n instanceof Crew)
        for (const m of n.members) {
          const key = `${id}/person/${m.index}`;
          add(key, () => (isDown(key, id) ? 'down' : m.state === 'off' || m.state === 'break' ? 'off' : m.state === 'walking' ? 'travel' : m.state === 'working' ? 'busy' : 'idle'), (m as typeof m & { busy: BusyTracker }).busy);
        }
      else if (typeof (n as Partial<BusySource>).busyTimes === 'function') {
        const b = (n as { busy?: unknown }).busy;
        const down = () => !!(n as { down?: boolean }).down;
        if (b instanceof BusyTracker) machine(id, id, b, down);
        else {
          // Busy time kept some other way (a sorter's loaded carriers): busy while it grows.
          const s = { src: n as BusySource, last: new Map(), cur: new Map() };
          s.last = s.cur = new Map(s.src.busyTimes(sim.time));
          this.sources.push(s);
          for (const key of s.cur.keys()) add(key, () => (down() || isDown(key, id) ? 'down' : (s.cur.get(key) ?? 0) > (s.last.get(key) ?? 0) ? 'busy' : 'idle'));
        }
      }
    };
    for (const n of sim.nodes) visit(n);
    for (const s of sim.busySources) visit(s);
    this.undo.push(
      sim.on('availability', ({ target }) => {
        for (const p of this.probes) if (p.key === target || p.key.startsWith(`${target}/`)) p.hook = sim.time;
      }),
    );
    sim.add(this);
  }

  /** Note the time whenever the engine switches this tracker, without changing what it does. */
  private watch(b: BusyTracker, p: Probe): void {
    const own = Object.prototype.hasOwnProperty.call(b, 'set');
    const orig = b.set;
    const sim = this.sim;
    const wrapped = function (this: BusyTracker, now: number, busy: boolean) {
      orig.call(this, now, busy);
      p.hook = sim.time;
    };
    b.set = wrapped;
    this.undo.push(() => {
      if (b.set !== wrapped) return;
      if (own) b.set = orig;
      else delete (b as { set?: unknown }).set;
    });
  }

  /** Called by the simulation every step. */
  step(): void {
    if (this.end !== null) return;
    const now = this.sim.time;
    for (const s of this.sources) {
      s.last = s.cur;
      s.cur = new Map(s.src.busyTimes(now));
    }
    for (const p of this.probes) {
      const s = p.read();
      if (s !== p.state) this.change(p, s, p.hook >= 0 ? p.hook : now);
      p.hook = -1;
    }
  }

  private change(p: Probe, s: ResourceState, at: number): void {
    if (at <= p.from) {
      // The last state lasted no time: replace it, merging with the one before if that was `s`.
      const q = p.prev;
      if (q && q.state === s && q.to === p.from) {
        p.from = q.from;
        p.prev = null;
      }
    } else {
      this.commit(p, p.prev);
      p.prev = { resource: p.key, state: p.state, from: p.from, to: at };
      p.from = at;
    }
    p.state = s;
  }

  /** The part of a segment inside the recorded period, or null. */
  private clip(seg: StateSegment): StateSegment | null {
    const from = Math.max(seg.from, this.since);
    return seg.to > from ? (from === seg.from ? seg : { ...seg, from }) : null;
  }

  private commit(p: Probe, seg: StateSegment | null): void {
    const c = seg && this.clip(seg);
    if (!c) return;
    p.totals[c.state] += c.to - c.from;
    this.segs.push(c);
    if (this.segs.length - this.head > this.maxSegments) {
      this.head++;
      this.droppedCount++;
      // Drop in batches, not one shift() per segment.
      if (this.head >= 4096 && this.head * 2 >= this.segs.length) {
        this.segs.splice(0, this.head);
        this.head = 0;
      }
    }
  }

  /** Oldest segments dropped so far to keep within `maxSegments`. */
  get dropped(): number {
    return this.droppedCount;
  }

  /** The open segments, closed at now: the last closed one and the current one per resource. */
  private tail(): StateSegment[][] {
    const now = this.sim.time;
    if (this.end !== null) return this.probes.map(() => []);
    return this.probes.map((p) => [p.prev, { resource: p.key, state: p.state, from: p.from, to: now }].flatMap((s) => (s && this.clip(s)) || []));
  }

  /** The segments and summary so far. A fresh copy each call. */
  log(): StateLog {
    const tail = this.tail();
    const order = new Map(this.probes.map((p, i) => [p.key, i]));
    const segments = this.segs.slice(this.head).concat(tail.flat());
    segments.sort((a, b) => order.get(a.resource)! - order.get(b.resource)! || a.from - b.from);
    const from = this.since;
    const to = Math.max(from, this.end ?? this.sim.time);
    const summary = this.probes.map((p, i) => {
      const time = { ...p.totals };
      for (const s of tail[i]!) time[s.state] += s.to - s.from;
      return withShares(p.key, time, to - from);
    });
    return {
      from,
      to,
      resources: this.probes.map((p) => p.key),
      segments,
      dropped: this.droppedCount,
      summary,
    };
  }

  /** Stop recording: the log keeps what it has, ending now. */
  stop(): void {
    if (this.end !== null) return;
    const now = this.sim.time;
    for (const p of this.probes) {
      this.commit(p, p.prev);
      p.prev = null;
      if (now > p.from)
        this.commit(p, {
          resource: p.key,
          state: p.state,
          from: p.from,
          to: now,
        });
      p.from = now;
    }
    this.end = now;
    for (const u of this.undo) u();
  }

  /** True once `stop()` has been called. */
  get stopped(): boolean {
    return this.end !== null;
  }
}

function withShares(resource: string, time: Record<ResourceState, number>, span: number): StateSummary {
  const share = zeros();
  for (const k of RESOURCE_STATES) share[k] = span > 0 ? time[k] / span : 0;
  return { resource, time, share };
}

/**
 * Record each resource's state over time: stations, aisle shuttles and lifts,
 * fleet vehicles, crew members and other equipment that reports busy time.
 *
 * ```ts
 * const rec = recordStates(sim, { since: 600 });
 * sim.run(3600);
 * const log = rec.log(); // { segments: [{ resource: 'pick1', state: 'busy', from: 600, to: 642.5 }, …], summary, … }
 * ```
 */
export function recordStates(sim: Simulation, opts?: RecordStatesOptions): StateRecorder {
  return new Recorder(sim, opts);
}

/**
 * Time and share in each state per resource, worked out from segments over
 * `from`–`to` (default: the log's period). Time no segment covers (dropped by
 * `maxSegments`, or outside the period) is left out, so check `dropped`.
 */
export function summarizeStates(log: Pick<StateLog, 'segments' | 'resources' | 'from' | 'to'>, from = log.from, to = log.to): StateSummary[] {
  const time = new Map(log.resources.map((r) => [r, zeros()]));
  for (const s of log.segments) {
    const a = Math.max(s.from, from);
    const b = Math.min(s.to, to);
    const t = time.get(s.resource);
    if (t && b > a) t[s.state] += b - a;
  }
  return [...time].map(([r, t]) => withShares(r, t, to - from));
}

const num = (x: number) => String(Math.round(x * 1e6) / 1e6);
const cell = (s: string) => (/[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);

/** The segments as CSV: resource,state,from,to,duration (seconds). */
export function statesCSV(log: Pick<StateLog, 'segments'>): string {
  return ['resource,state,from,to,duration', ...log.segments.map((s) => [cell(s.resource), s.state, num(s.from), num(s.to), num(s.to - s.from)].join(','))].join('\n') + '\n';
}

/** The summary as CSV: one row per resource, seconds then share for each state. */
export function stateSummaryCSV(log: Pick<StateLog, 'summary'>): string {
  const head = ['resource', ...RESOURCE_STATES.map((s) => `${s}_s`), ...RESOURCE_STATES.map((s) => `${s}_share`)];
  return [head.join(','), ...log.summary.map((r) => [cell(r.resource), ...RESOURCE_STATES.map((s) => num(r.time[s])), ...RESOURCE_STATES.map((s) => num(r.share[s]))].join(','))].join('\n') + '\n';
}
