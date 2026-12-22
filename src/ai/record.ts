import { assertKnownKeys, editDistance } from '../core/keys.js';
import { Load } from '../core/load.js';
import type { DecisionContext } from '../core/policy.js';
import type { Simulation } from '../core/simulation.js';

/** One decision as it was made. */
export interface DecisionRecord {
  /** Simulation time. */
  t: number;
  /** The equipment that asked. */
  owner: string;
  /** The decision, e.g. "assign". */
  point: string;
  /** Digest of what the policy was shown (see `observationDigest`). */
  obs: string;
  /** The answer, as JSON (undefined is stored as null with `builtin: true`). */
  answer: unknown;
  builtin?: true;
}

/** A recorded run's decisions, in order. Plain JSON: save it next to the scenario. */
export interface DecisionLog {
  version: 1;
  records: DecisionRecord[];
}

export function emptyLog(): DecisionLog {
  return { version: 1, records: [] };
}

/**
 * A short, stable digest of an observation: equipment and loads by id, functions
 * left out, everything else by value. Two runs that show a policy the same
 * situation give the same digest.
 */
export function observationDigest(obs: unknown): string {
  const seen = new WeakSet<object>();
  const json = JSON.stringify(obs, function (key, v) {
    if (typeof v === 'function') return undefined;
    if (v instanceof Load) return `#load:${v.id}`;
    if (v && typeof v === 'object') {
      // Equipment (any class instance with an id) is named, not expanded.
      if (key !== '' && !Array.isArray(v) && Object.getPrototypeOf(v) !== Object.prototype && typeof (v as { id?: unknown }).id === 'string') return `#${(v as { id: string }).id}`;
      if (seen.has(v)) return '#seen';
      seen.add(v);
    }
    return v;
  });
  return fnv(json ?? 'undefined');
}

function fnv(s: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 ^ c, 0x5bd1e995);
  }
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
}

type AnyPolicy = Record<string, unknown>;

/**
 * Wrap a policy so every decision it makes is appended to `log`. Works for any
 * policy (fleet, crew, release, storage, sorter, agents). The wrapped policy
 * decides exactly as the original.
 */
export function recordPolicy<P extends object>(policy: P, log: DecisionLog): P {
  const out: AnyPolicy = {};
  // Anything that is not a decision (a name, settings, helpers) is passed through.
  for (const k of Object.keys(policy)) if (!(DECISION_POINTS as readonly string[]).includes(k)) out[k] = (policy as AnyPolicy)[k];
  for (const [name, fn] of methods(policy)) {
    out[name] = (obs: unknown, ctx: DecisionContext) => {
      const answer = fn.call(policy, obs, ctx);
      // A copy, not the object itself: a policy that reuses one result object would otherwise rewrite every earlier record.
      const rec: DecisionRecord = { t: ctx.sim.time, owner: ctx.owner, point: ctx.point, obs: observationDigest(obs), answer: answer === undefined ? null : copyAnswer(answer) };
      if (answer === undefined) rec.builtin = true;
      log.records.push(rec);
      return answer;
    };
  }
  return out as P;
}

/** A copy of an answer as it was given (a JSON copy if it holds something that can't be cloned, such as a function). */
function copyAnswer(answer: unknown): unknown {
  if (!answer || typeof answer !== 'object') return answer;
  try {
    return structuredClone(answer);
  } catch {
    return JSON.parse(JSON.stringify(answer) ?? 'null');
  }
}

/** A replayed run saw something different from the recording at this decision. */
export class DivergenceError extends Error {
  constructor(
    readonly index: number,
    readonly expected: DecisionRecord | undefined,
    readonly got: { t: number; owner: string; point: string; obs: string },
  ) {
    super(
      expected
        ? `Replay diverged at decision ${index} (t=${got.t.toFixed(2)} s, ${got.owner}.${got.point}): ` +
            (expected.owner !== got.owner || expected.point !== got.point
              ? `recorded ${expected.owner}.${expected.point} at t=${expected.t.toFixed(2)} s`
              : expected.t !== got.t
                ? `recorded at t=${expected.t.toFixed(2)} s`
                : 'the observation differs')
        : `Replay diverged at decision ${index} (t=${got.t.toFixed(2)} s, ${got.owner}.${got.point}): the recording has no more decisions`,
    );
    this.name = 'DivergenceError';
  }
}

/**
 * A policy that answers every decision from a recording, and throws a
 * `DivergenceError` the moment the run asks something the recording didn't (a
 * different time, decision or observation). Give it the same shape of policy
 * as was recorded: `replayPolicy(log, ['assign', 'dropoff'])`, or a policy of
 * that kind as a template: `replayPolicy(log, recordedPolicy)`.
 *
 * Several replay policies (one per piece of equipment) can share one log:
 * pass them one `ReplayCursor`. A run that ends (`sim.run()` returns) with
 * recorded decisions left over raises a `sim.warn`ing on its own; call
 * `cursor.finish()` after the run to make that an error.
 */
export function replayPolicy<P extends object>(log: DecisionLog, shape: P | string[], cursor: ReplayCursor = new ReplayCursor(log)): P {
  if (!log || typeof log !== 'object' || !Array.isArray((log as { records?: unknown }).records)) throw new TypeError('replayPolicy: log must be a DecisionLog, { version: 1, records: [...] }');
  if (!shape || typeof shape !== 'object') throw new TypeError('replayPolicy: shape must be a list of decision names, such as ["assign"], or a policy to copy the shape of');
  const names = Array.isArray(shape) ? shape : methods(shape).map(([n]) => n);
  // A misspelt name ("asign") would replay nothing: the run would use the built-in rule and only the end-of-run warning would show it.
  names.forEach((n, i) => {
    if (typeof n === 'string' && (DECISION_POINTS as readonly string[]).includes(n)) return;
    const near = typeof n === 'string' ? DECISION_POINTS.find((p) => editDistance(n.toLowerCase(), p.toLowerCase()) <= Math.max(1, Math.floor(n.length / 3))) : undefined;
    throw new Error(`replayPolicy: shape[${i}] ${JSON.stringify(n) ?? String(n)} is not a decision${near ? ` (did you mean "${near}"?)` : ''}; decisions are ${DECISION_POINTS.join(', ')}`);
  });
  if (!names.length) throw new Error(`replayPolicy: the shape names no decision, so nothing would be replayed; give decision names (${DECISION_POINTS.join(', ')}) or a policy that has some`);
  const out: AnyPolicy = {};
  for (const name of names) out[name] = (obs: unknown, ctx: DecisionContext) => cursor.next(ctx, observationDigest(obs));
  return out as P;
}

/** Position in a recording, shared by the replay policies of one run. */
export interface ReplayCursorOptions {
  /**
   * At the end of every `sim.run()` (the simulation's `end` event), warn
   * (`sim.warn`) if the run left recorded decisions unreplayed: some from
   * before the time it reached (the run skipped them), or the rest of the
   * recording (it stopped early). Once per cursor. Default true; set false
   * when you deliberately replay only part of a recording, or run in pieces
   * and call `finish()` at the end.
   */
  warnAtEnd?: boolean;
}

export class ReplayCursor {
  private i = 0;
  private watching = false;
  private warned = false;
  private readonly warnAtEnd: boolean;
  constructor(
    readonly log: DecisionLog,
    opts: ReplayCursorOptions = {},
  ) {
    if (!opts || typeof opts !== 'object') throw new Error('ReplayCursor: options must be an object, { warnAtEnd? }');
    assertKnownKeys(opts, ['warnAtEnd'], 'ReplayCursor');
    if (opts.warnAtEnd !== undefined && typeof opts.warnAtEnd !== 'boolean') throw new Error(`ReplayCursor: warnAtEnd must be true or false (got ${JSON.stringify(opts.warnAtEnd)})`);
    this.warnAtEnd = opts.warnAtEnd ?? true;
    if (!log || typeof log !== 'object' || !Array.isArray((log as { records?: unknown }).records)) throw new Error('ReplayCursor: the log must be a DecisionLog, { version: 1, records: [...] }');
    if (log.version !== 1) throw new Error(`ReplayCursor: unknown log version ${String((log as { version?: unknown }).version)} (expected 1)`);
    log.records.forEach((r, i) => {
      if (!r || typeof r !== 'object') throw new Error(`ReplayCursor: records[${i}] is not an object`);
      if (typeof r.t !== 'number' || !Number.isFinite(r.t)) throw new Error(`ReplayCursor: records[${i}].t must be a finite number`);
      for (const k of ['owner', 'point', 'obs'] as const) if (typeof r[k] !== 'string') throw new Error(`ReplayCursor: records[${i}].${k} must be a string`);
    });
  }

  /** Decisions replayed so far. */
  get position(): number {
    return this.i;
  }

  /**
   * True when every recorded decision has been replayed. A replayed run that
   * ends before this is true asked fewer questions than the recording holds
   * (a shorter run, or a change that drops later decisions): see `finish()`.
   */
  get done(): boolean {
    return this.i >= this.log.records.length;
  }

  /** Recorded decisions not replayed yet. */
  get remaining(): number {
    return Math.max(0, this.log.records.length - this.i);
  }

  /**
   * Call when the replayed run is over: throws if the run stopped before the
   * recording did, naming how many decisions were replayed and the first one
   * left. A replay that diverges throws on its own; one that stops early is
   * silent without this.
   */
  finish(): void {
    if (this.done) return;
    const r = this.log.records[this.i]!;
    throw new Error(`Replay stopped early: ${this.i} of ${this.log.records.length} recorded decisions replayed; the next was ${r.owner}.${r.point} at t=${r.t.toFixed(2)} s (was the run shorter than the recording?)`);
  }

  /** The run has ended (`sim.run()` returned): warn once if it left recorded decisions unreplayed. */
  private atEnd(sim: Simulation): void {
    if (this.warned || this.done) return;
    this.warned = true;
    const r = this.log.records[this.i]!;
    const n = this.log.records.length;
    sim.warn(
      r.t < sim.time
        ? `Replay: the run passed t=${r.t.toFixed(2)} s without asking recorded decision ${this.i} (${r.owner}.${r.point}); ${this.i} of ${n} recorded decisions replayed. The run no longer makes the recorded decisions`
        : `Replay stopped early: the run ended at t=${sim.time.toFixed(2)} s with ${this.i} of ${n} recorded decisions replayed; the next was ${r.owner}.${r.point} at t=${r.t.toFixed(2)} s (the recording is longer than the run). If you replay in pieces or on purpose only part of it, create the cursor with { warnAtEnd: false }`,
    );
  }

  next(ctx: DecisionContext, obs: string): unknown {
    if (!this.watching && this.warnAtEnd && typeof ctx.sim?.on === 'function') {
      // Without the user having to call finish(): check at the end of each run of this simulation.
      this.watching = true;
      const sim = ctx.sim;
      sim.on('end', () => this.atEnd(sim));
    }
    const r = this.log.records[this.i];
    const got = { t: ctx.sim.time, owner: ctx.owner, point: ctx.point, obs };
    if (!r || r.owner !== got.owner || r.point !== got.point || r.t !== got.t || r.obs !== got.obs) throw new DivergenceError(this.i, r, got);
    this.i++;
    return r.builtin ? undefined : r.answer;
  }
}

/** Every decision a policy can make, across all kinds of equipment. */
export const DECISION_POINTS = ['assign', 'dropoff', 'park', 'outranks', 'choosePerson', 'chooseTask', 'station', 'aisles', 'store', 'retrieve', 'lift', 'shuttle', 'chute'] as const;

function methods(policy: object): [string, (obs: unknown, ctx: DecisionContext) => unknown][] {
  const out: [string, (obs: unknown, ctx: DecisionContext) => unknown][] = [];
  const seen = new Set<string>();
  for (let o: object | null = policy; o && o !== Object.prototype; o = Object.getPrototypeOf(o)) {
    for (const k of Object.getOwnPropertyNames(o)) {
      if (seen.has(k) || k === 'constructor') continue;
      const d = Object.getOwnPropertyDescriptor(o, k);
      if (d && typeof d.value === 'function' && (DECISION_POINTS as readonly string[]).includes(k)) {
        seen.add(k);
        out.push([k, d.value]);
      }
    }
  }
  return out.sort((a, b) => (a[0] < b[0] ? -1 : 1));
}
