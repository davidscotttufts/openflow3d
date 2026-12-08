import type { BusySource, FlowNode, Load, LoadSize } from '../load.js';
import type { Pose, Vec3 } from '../math.js';
import { BusyTracker } from '../metrics.js';
import type { Simulation } from '../simulation.js';

export interface CrewOptions {
  id: string;
  /** Where the crew waits when there is nothing to do. */
  home: Vec3;
  /** People in the crew. Default 1. */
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
}

/** Work for a crew member: walk to `at`, then work for `work` seconds. */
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
}

/** A crew member's state, for display and inspection. */
export interface CrewMember {
  index: number;
  state: 'idle' | 'walking' | 'working';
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
  from: Vec3;
  to: Vec3;
  departAt: number;
  arriveAt: number;
  busy: BusyTracker;
  walkBusy: number;
  walkSince: number;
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
  private readonly people: Person[] = [];
  private readonly queue: { task: CrewTask; since: number; seq: number }[] = [];
  private seq = 0;

  constructor(
    readonly sim: Simulation,
    opts: CrewOptions,
  ) {
    this.id = opts.id;
    this.home = { ...opts.home };
    this.speed = opts.speed ?? 1.2;
    this.route = opts.route ?? 'manhattan';
    this.returnHome = opts.returnHome ?? false;
    const n = Math.max(1, Math.floor(opts.size ?? 1));
    for (let i = 0; i < n; i++) {
      // Stand side by side at home.
      const pos = { x: this.home.x + (i - (n - 1) / 2) * 0.8, y: this.home.y, z: this.home.z };
      this.people.push({ index: i, state: 'idle', pos: { ...pos }, yaw: 0, task: null, walked: 0, from: { ...pos }, to: { ...pos }, departAt: 0, arriveAt: 0, busy: new BusyTracker(sim.time), walkBusy: 0, walkSince: 0 });
    }
    sim.add(this);
  }

  /** The crew members, for display. */
  get members(): readonly CrewMember[] {
    return this.people;
  }

  /** Tasks waiting for a free person. */
  get waiting(): number {
    return this.queue.length;
  }

  /** Walking distance between two points by this crew's route rule. */
  distance(a: Vec3, b: Vec3): number {
    const dx = Math.abs(b.x - a.x);
    const dz = Math.abs(b.z - a.z);
    return this.route === 'manhattan' ? dx + dz : Math.hypot(dx, dz);
  }

  /** Ask for a person. The task waits until someone is free. */
  request(task: CrewTask): void {
    const free = this.people.filter((p) => p.state === 'idle');
    if (free.length) {
      let best = free[0]!;
      for (const p of free) if (this.distance(p.pos, task.at) < this.distance(best.pos, task.at)) best = p;
      this.assign(best, task);
      return;
    }
    this.queue.push({ task, since: this.sim.time, seq: this.seq++ });
  }

  private assign(p: Person, task: CrewTask): void {
    const sim = this.sim;
    p.task = task;
    p.busy.set(sim.time, true);
    this.walk(p, task.at, () => {
      task.onArrive?.(sim, p.index);
      p.state = 'working';
      const w = typeof task.work === 'number' ? task.work : task.work(sim);
      sim.schedule(Math.max(0, w), () => {
        sim.metrics.mark(`${this.id}.tasks`, sim.time);
        p.task = null;
        task.onDone?.(sim, p.index);
        this.next(p);
      });
    });
  }

  private walk(p: Person, to: Vec3, then: () => void): void {
    const sim = this.sim;
    const d = this.distance(p.pos, to);
    p.from = { ...p.pos };
    p.to = { ...to };
    p.departAt = sim.time;
    p.arriveAt = sim.time + d / this.speed;
    p.state = 'walking';
    p.walkSince = sim.time;
    if (d > 1e-6) p.yaw = Math.atan2(to.z - p.pos.z, to.x - p.pos.x);
    sim.schedule(d / this.speed, () => {
      p.pos = { ...to };
      p.walked += d;
      p.walkBusy += sim.time - p.walkSince;
      sim.metrics.stat(`${this.id}.walkDistance`).add(d);
      sim.metrics.stat(`${this.id}.walkTime`).add(sim.time - p.walkSince);
      then();
    });
  }

  private next(p: Person): void {
    const sim = this.sim;
    if (this.queue.length) {
      // Highest priority, then oldest.
      let bi = 0;
      for (let i = 1; i < this.queue.length; i++) {
        const a = this.queue[i]!;
        const b = this.queue[bi]!;
        if ((a.task.priority ?? 0) > (b.task.priority ?? 0) || ((a.task.priority ?? 0) === (b.task.priority ?? 0) && a.seq < b.seq)) bi = i;
      }
      const [q] = this.queue.splice(bi, 1);
      sim.metrics.stat(`${this.id}.taskWait`).add(sim.time - q!.since);
      this.assign(p, q!.task);
      return;
    }
    p.state = 'idle';
    p.busy.set(sim.time, false);
    if (this.returnHome && this.distance(p.pos, this.home) > 0.5) {
      this.walk(p, this.home, () => {
        p.state = 'idle';
        // A task may have come in on the way home.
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
    for (const p of this.people) {
      if (p.state !== 'walking' || p.arriveAt <= p.departAt) continue;
      const f = Math.min(1, Math.max(0, (t - p.departAt) / (p.arriveAt - p.departAt)));
      if (this.route === 'manhattan') {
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
