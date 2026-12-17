import { Crew } from '../core/equipment/crew.js';
import { Fleet, type FleetPickup } from '../core/equipment/fleet.js';
import { failures } from '../core/failures.js';
import { assertKnownKeys } from '../core/keys.js';
import { type Activity, Simulation } from '../core/simulation.js';
import { checkDuration, checkSeeds } from '../scenario/options.js';
import type { ScenarioSpec } from '../scenario/spec.js';
import { type BuiltOperations, buildOperations } from './build.js';
import { type Chance, chance } from './chance.js';
import { ManagedFleet } from './managed-fleet.js';

export interface WorkByHourOptions {
  /** Seconds to run. Default: the scenario's duration, else 3600. */
  duration?: number;
  /** Length of a period in seconds. Default 3600. */
  every?: number;
  /** One run for each. Default 1 to 8. */
  seeds?: readonly number[];
}

/** One period. All but `short` are hours of work by one person or vehicle, averaged over the runs. */
export interface WorkHour {
  /** Seconds of simulated time. */
  from: number;
  to: number;
  /** Work there would have been if someone had always been free at once, travel included. */
  needed: number;
  /** Time people were there and not on a break; vehicles not failed, not away and not off to charge. */
  possible: number;
  /** Work done. */
  done: number;
  /** Work asked for and not done by the end of the period: the needed so far less the done so far. */
  carried: number;
  /** How often more was needed than was possible. */
  short: Chance;
}

/** A crew or a fleet. */
export interface WorkTeam {
  id: string;
  kind: 'crew' | 'fleet';
  /** People or vehicles. */
  size: number;
  hours: WorkHour[];
}

export interface WorkByHour {
  every: number;
  duration: number;
  runs: number;
  teams: WorkTeam[];
}

/** A piece of work: one task and those it led to, or one move. */
interface Job {
  team: number;
  place: string;
  asked: number;
  began: number;
  /** Undefined while in hand. */
  ended: number | undefined;
}

export interface Sums {
  needed: number[];
  possible: number[];
  done: number[];
}

/** Add the part of [from, to) in each period. */
function spread(into: number[], every: number, from: number, to: number, k = 1): void {
  for (let i = Math.floor(from / every + 1e-9); i < into.length && i * every < to; i++) into[i]! += k * Math.max(0, Math.min(to, (i + 1) * every) - Math.max(from, i * every));
}

/** Watch the work of these teams. Call it before the run; what it returns gives the sums (seconds) once the run is over. */
export function watchWork(sim: Simulation, teams: readonly (Crew | Fleet)[], every: number, duration: number): () => Sums[] {
  const periods = Math.ceil(duration / every - 1e-9);
  const zeros = () => Array.from({ length: periods }, () => 0);
  const out = teams.map((): Sums => ({ needed: zeros(), possible: zeros(), done: zeros() }));
  const jobs: Job[] = [];
  const records = new Map<Activity, { job: Job; last: Activity }>();
  const teamOf = new Map(teams.map((t, i) => [t.id, i]));
  sim.on('activity', (a) => {
    // "crew/person/0" belongs to "crew"; stations have no slash and aren't listed.
    const team = teamOf.get(a.actor.replace(/\/(person|vehicle)\/\d+$/, ''));
    if (team === undefined || a.kind === 'process') return;
    const r = a.first && records.get(a.first);
    if (r) r.last = a;
    else {
      const job: Job = { team, place: a.place ?? '', asked: a.asked ?? a.began, began: a.began, ended: undefined };
      jobs.push(job);
      records.set(a, { job, last: a });
    }
  });

  const down = failures(sim);
  const able = teams.map((t) =>
    t instanceof Crew
      ? () => t.members.filter((m) => m.state !== 'off' && m.state !== 'break').length
      : () => t.vehicles.filter((v) => !v.down && !down.isDown(t.id) && !(t instanceof ManagedFleet && (t.needsCharge(v.index) || t.away(v.index) !== null) && !v.load && (v.state === 'idle' || v.state === 'parking'))).length,
  );
  sim.add({
    step() {
      const i = Math.min(periods - 1, Math.floor((sim.time - sim.dt / 2) / every));
      able.forEach((f, t) => (out[t]!.possible[i]! += f() * sim.dt));
    },
  });

  return () => {
    const end = sim.time;
    for (const { job, last } of records.values()) job.ended = last.ended;

    // How long a piece of work takes, for what is still to do at the end.
    const times = new Map<string, { n: number; s: number }>();
    const all = teams.map(() => ({ n: 0, s: 0 }));
    for (const j of jobs) {
      if (j.ended === undefined) continue;
      const key = `${j.team} ${j.place}`;
      const t = times.get(key) ?? { n: 0, s: 0 };
      times.set(key, t);
      for (const x of [t, all[j.team]!]) {
        x.n++;
        x.s += j.ended - j.began;
      }
    }
    const usual = (team: number, place: string) => {
      const t = times.get(`${team} ${place}`) ?? all[team]!;
      return t.n ? t.s / t.n : 0;
    };
    for (const j of jobs) {
      const { needed, done } = out[j.team]!;
      spread(done, every, j.began, j.ended ?? end);
      spread(needed, every, j.asked, Math.min(end, j.asked + (j.ended === undefined ? Math.max(end - j.began, usual(j.team, j.place)) : j.ended - j.began)));
    }
    const waits = (team: number, place: string, since: number) => spread(out[team]!.needed, every, since, Math.min(end, since + usual(team, place)));
    teams.forEach((t, i) => {
      if (t instanceof Crew) for (const w of t.waitingTasks) waits(i, w.task.from ?? '', w.since);
      else for (const p of t.pickups as readonly FleetPickup[]) for (const l of p.waiting.slice(p.claimed)) waits(i, p.id, p.cameAt(l) ?? l.createdAt);
    });
    return out;
  };
}

/**
 * The people and vehicles the work needs against what the shift can do, hour
 * by hour, for every crew and fleet of a site.
 *
 * A piece of work counts as needed from the moment it is asked for, as if
 * someone had been free at once, and as done when it was done. What is carried
 * into the next hour is the difference, so the three always add up. The work
 * comes from runs of the site: walking, waiting in traffic and repeats are in
 * it. Work that never reaches a team, such as loads held up on a conveyor
 * before a pickup, isn't.
 */
export function workByHour(scenario: unknown, operations?: unknown, opts: WorkByHourOptions = {}): WorkByHour {
  const who = 'workByHour';
  assertKnownKeys(opts, ['duration', 'every', 'seeds'], who);
  const seeds = opts.seeds ?? [1, 2, 3, 4, 5, 6, 7, 8];
  checkSeeds(seeds, who);
  checkDuration(opts.duration, who);
  const every = opts.every ?? 3600;
  if (!(typeof every === 'number' && every >= 60 && every <= 86400)) throw new Error(`${who}: every must be from 60 to 86400 seconds, not ${String(every)}`);
  const spec = scenario as ScenarioSpec;
  const ops = operations ?? { operations: 1 };

  let duration = 0;
  let found: { id: string; kind: 'crew' | 'fleet'; size: number }[] = [];
  const runs = seeds.map((seed) => {
    const sim = new Simulation({ seed, dt: spec?.dt, streams: spec?.streams });
    const built: BuiltOperations = buildOperations(sim, scenario, ops);
    duration = opts.duration ?? spec.duration ?? 3600;
    const teams = [...built.nodes.values()].filter((n): n is Crew | Fleet => n instanceof Crew || n instanceof Fleet);
    if (!teams.length) throw new Error(`${who}: the scenario has no crew and no fleet`);
    found = teams.map((t) => ({ id: t.id, kind: t instanceof Crew ? 'crew' : 'fleet', size: t instanceof Crew ? t.members.length : t.vehicles.length }));
    const sums = watchWork(sim, teams, every, duration);
    sim.run(duration);
    return sums();
  });

  const n = runs.length;
  return {
    every,
    duration,
    runs: n,
    teams: found.map((t, i) => {
      let open = 0;
      const hours = runs[0]![i]!.needed.map((_, h): WorkHour => {
        const mean = (k: keyof Sums) => runs.reduce((s, r) => s + r[i]![k][h]!, 0) / n / 3600;
        const [needed, possible, done] = [mean('needed'), mean('possible'), mean('done')];
        open = Math.max(0, open + needed - done);
        // A minute's difference is rounding to steps, not a shortage.
        const short = runs.filter((r) => r[i]!.needed[h]! > r[i]!.possible[h]! + 60).length;
        return { from: h * every, to: Math.min(duration, (h + 1) * every), needed, possible, done, carried: open, short: chance(short, n) };
      });
      return { ...t, hours };
    }),
  };
}
