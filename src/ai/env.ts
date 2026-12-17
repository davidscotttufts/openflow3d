import { TruckDock } from '../core/equipment/dock.js';
import { Sink } from '../core/equipment/sink.js';
import { CHOICE_FEATURES, type LearnedPoint, choiceFeatures } from '../core/learned.js';
import type { PolicyKind } from '../core/policy.js';
import { assertKnownKeys } from '../core/keys.js';
import { checkSeed } from '../scenario/options.js';
import { Simulation } from '../core/simulation.js';
import { type BuildOptions, type BuiltScenario, buildScenario } from '../scenario/build.js';
import { validateKpis } from '../scenario/kpicheck.js';
import { SCENARIO_LIMITS, type ScenarioIssue, assertScenario } from '../scenario/validate.js';
import type { ScenarioSpec } from '../scenario/spec.js';
import { checkAnswer, type DecisionAnswer, DecisionDriver, type DecisionRequest } from './driver.js';

/** How rewards are counted between two decisions. */
export interface RewardSpec {
  /** Counter weights: reward += weight × the counter's increase (e.g. `{ "out.consumed": 1 }`). Default: 1 per load into a sink (a sorter's reject sink too) or onto an outbound truck, and per order line picked. */
  counters?: Record<string, number>;
  /** Reward per simulated second (negative for a cost of time). Default 0. */
  perSecond?: number;
}

/** The most choices per decision an observation can hold (`EnvOptions.maxChoices`). */
const MAX_CHOICES = 4096;

/** A value as an error message shows it: NaN and Infinity as themselves (JSON would say null). */
const shown = (v: unknown): string => (typeof v === 'number' ? String(v) : (JSON.stringify(v) ?? String(v)));

/** Check a reward spec up front: counter weights and `perSecond` must be finite numbers, so a reward is never NaN. */
function checkReward(r: unknown): void {
  if (r == null) return;
  if (typeof r !== 'object' || Array.isArray(r)) throw new Error('reward must be { counters?: { name: weight }, perSecond? }');
  const o = r as Record<string, unknown>;
  for (const k of Object.keys(o)) if (k !== 'counters' && k !== 'perSecond') throw new Error(`reward: unknown key "${k}" (known: counters, perSecond)`);
  if (o.perSecond !== undefined && !(typeof o.perSecond === 'number' && Number.isFinite(o.perSecond))) throw new Error(`reward.perSecond must be a finite number (got ${shown(o.perSecond)})`);
  if (o.counters !== undefined) {
    const c = o.counters;
    if (!c || typeof c !== 'object' || Array.isArray(c)) throw new Error('reward.counters must be an object of counter name → weight');
    for (const [k, w] of Object.entries(c)) if (!(typeof w === 'number' && Number.isFinite(w))) throw new Error(`reward.counters["${k}"] must be a finite number (got ${shown(w)})`);
  }
}

export interface EnvOptions {
  /**
   * Equipment whose decisions the agent makes, by id: fleets (`assign`), crews
   * (`chooseTask`) and order releases (`station`; id "release" or "<orders id>.release").
   */
  drive: string[];
  reward?: RewardSpec;
  /** Seconds per episode, at most 30 days. Default: the scenario's duration, else 3600. */
  horizon?: number;
  /**
   * Choices per decision the observation holds. More are cut off (the first
   * `maxChoices` are kept), with a warning and `EnvDecision.available` above
   * `maxChoices`. A policy deployed as `fleet.linear`/`fleet.mlp` scores every
   * choice, so train with enough room. Default 16, at most 4096.
   */
  maxChoices?: number;
  /**
   * What a choice index that is not a real choice (out of range, past the
   * mask) does (an index that is not a whole number is always an error): 'first' takes the first choice (the default,
   * so a fixed-size action space always works), 'error' throws, naming the
   * decision. Use 'error' while developing an agent to catch masking bugs.
   */
  invalidAction?: 'first' | 'error';
}

/**
 * How an environment puts its scenario in a simulation and knows what can be
 * counted there. `SiteEnv` adds an operations file this way.
 * @internal
 */
export interface EnvBuild {
  build: (sim: Simulation, spec: ScenarioSpec, options: BuildOptions) => BuiltScenario;
  /** As `validateKpis`, for `built.spec.kpis`. */
  kpiIssues: (sim: Simulation, built: BuiltScenario) => ScenarioIssue[];
}

/** One decision for the agent: every choice with its features, padded to `maxChoices`. */
export interface EnvDecision {
  /** Answer with this id. */
  id: number;
  owner: string;
  point: LearnedPoint;
  t: number;
  /** `maxChoices` rows of `featureCount` numbers (zeros past the last choice). */
  features: number[][];
  /** True for the rows that are real choices. */
  mask: boolean[];
  /** The answer each row stands for. */
  choices: NonNullable<DecisionAnswer>[];
  /**
   * Real choices the decision had. More than `maxChoices` means the rest were
   * cut off: the agent never sees them (a warning says so once per owner).
   */
  available: number;
  /** The plain-JSON view (see docs/agents.md). */
  view: DecisionRequest['view'];
}

export interface EnvStep {
  /** Decisions waiting for answers (empty when the episode is over). */
  decisions: EnvDecision[];
  /** Reward since the last step. */
  reward: number;
  /** The simulation can't go on (never, for these models). */
  terminated: boolean;
  /** The horizon was reached. */
  truncated: boolean;
  t: number;
}

/** What the scenario delivers: loads into sinks, loads onto outbound trucks, and order lines picked. */
export function defaultRewardCounters(built: BuiltScenario): Record<string, number> {
  const out: Record<string, number> = {};
  for (const n of built.nodes.values()) {
    if (n instanceof Sink) out[`${n.id}.consumed`] = 1;
    else if (n instanceof TruckDock && n.mode === 'outbound') out[`${n.id}.loads`] = 1;
  }
  for (const r of built.releases) out[`${r.id}.lines`] = 1;
  return out;
}

/** Features per choice row (the largest of any decision). */
export const ENV_FEATURES = Math.max(...Object.values(CHOICE_FEATURES).map((f) => f.length));

/**
 * A scenario as a reinforcement-learning environment, stepped decision by
 * decision. `reset(seed)` starts an episode and runs to the first decision;
 * `step({ [decisionId]: choiceIndex })` answers some or all waiting decisions;
 * once all are answered, the simulation runs to the next. The reward `reset`
 * returns is what was earned before the first decision. Rewards come from
 * counters, so the same seed and the same answers always give the same episode.
 * Used by `openflow3d-env` (JSON over stdio) and the Python `openflow3d-gym`.
 */
export class ScenarioEnv {
  readonly spec: ScenarioSpec;
  readonly maxChoices: number;
  sim!: Simulation;
  built!: BuiltScenario;
  private driver!: DecisionDriver;
  private horizon = 0;
  private last = 0;
  private counters: [string, number][] = [];

  readonly opts: EnvOptions;
  private readonly how: EnvBuild;

  constructor(scenario: unknown, opts: EnvOptions);
  /** @internal */
  constructor(scenario: unknown, opts: EnvOptions, how: EnvBuild);
  constructor(scenario: unknown, opts: EnvOptions, how: EnvBuild = { build: buildScenario, kpiIssues: validateKpis }) {
    this.opts = opts;
    this.how = how;
    this.spec = assertScenario(scenario);
    if (!opts || typeof opts !== 'object' || Array.isArray(opts)) throw new Error('ScenarioEnv: options must be { drive: [ids], … }');
    // A misspelt option ("horizn") would otherwise silently use the default.
    assertKnownKeys(opts, ['drive', 'reward', 'horizon', 'maxChoices', 'invalidAction'], 'ScenarioEnv');
    this.maxChoices = opts.maxChoices ?? 16;
    if (!(Number.isInteger(this.maxChoices) && this.maxChoices >= 1 && this.maxChoices <= MAX_CHOICES)) throw new Error(`maxChoices must be a whole number ≥ 1 and at most ${MAX_CHOICES} (got ${String(opts.maxChoices)})`);
    if (opts.horizon != null && !(typeof opts.horizon === 'number' && Number.isFinite(opts.horizon) && opts.horizon > 0 && opts.horizon <= SCENARIO_LIMITS.maxDuration)) throw new Error(`horizon must be a finite number of seconds > 0 and at most ${SCENARIO_LIMITS.maxDuration} (30 days) (got ${String(opts.horizon)})`);
    checkReward(opts.reward);
    if (opts.invalidAction !== undefined && opts.invalidAction !== 'first' && opts.invalidAction !== 'error') throw new Error(`invalidAction must be "first" or "error" (got ${JSON.stringify(opts.invalidAction)})`);
    if (typeof opts.drive === 'string') throw new Error(`drive must be a list of ids, such as ${JSON.stringify([opts.drive])}, not a single string`);
    if (!Array.isArray(opts.drive) || !opts.drive.length) throw new Error('drive: name at least one fleet, crew or order release');
    opts.drive.forEach((d, i) => {
      if (typeof d !== 'string') throw new Error(`drive[${i}]: expected an id (a string), got ${JSON.stringify(d)}`);
      if (opts.drive.indexOf(d) !== i) throw new Error(`drive[${i}]: "${d}" is already listed (drive[${opts.drive.indexOf(d)}])`);
    });
    // Build once now, so a drive id or reward counter that names nothing is an error here, not at reset (or never).
    const { sim, built } = this.build(this.spec.seed ?? 1);
    const counters = opts.reward?.counters;
    if (counters) {
      const kpis = Object.keys(counters).map((c) => ({ name: c, count: c }));
      const issues = this.how.kpiIssues(sim, { ...built, spec: { ...built.spec, kpis } });
      if (issues.length) {
        const msg = issues.map((i) => {
          const name = kpis[Number(/^kpis\[(\d+)\]/.exec(i.path)?.[1])]?.name;
          return `reward.counters["${name}"]: ${i.message.replace(/^KPI "[^"]*" reads /, '').replace(/; it will read 0$/, '; it would always add 0 reward')}`;
        });
        throw new Error(msg.join('\n'));
      }
    }
  }

  /** A new simulation of the scenario with the driven equipment's decisions handed to a `DecisionDriver`. */
  private build(seed: number): { sim: Simulation; built: BuiltScenario; driver: DecisionDriver } {
    const sim = new Simulation({ seed, dt: this.spec.dt, streams: this.spec.streams });
    const driver = new DecisionDriver(sim);
    const found = new Set<string>();
    const built = this.how.build(sim, this.spec, {
      policy: (kind: PolicyKind, id: string) => {
        if (!this.opts.drive.includes(id)) return undefined;
        found.add(id);
        if (kind === 'fleet') return driver.fleet();
        if (kind === 'crew') return driver.crew();
        if (kind === 'release') return driver.release();
        throw new Error(`drive: "${id}" is a ${kind}; only fleets, crews and order releases can be driven`);
      },
    });
    const missing = this.opts.drive.filter((d) => !found.has(d));
    if (missing.length) throw new Error(`drive: no fleet, crew or order release with id ${missing.map((m) => `"${m}"`).join(', ')}`);
    return { sim, built, driver };
  }

  /** Start an episode with this seed and run to the first decision. */
  reset(seed?: number): EnvStep {
    // The same range as evaluateBatch and replicateScenario: -1 or 2^32 would silently wrap to another seed.
    if (seed !== undefined) checkSeed(seed, 'reset');
    const { sim, built, driver } = this.build(seed ?? this.spec.seed ?? 1);
    this.sim = sim;
    this.built = built;
    this.driver = driver;
    this.horizon = this.opts.horizon ?? this.spec.duration ?? 3600;
    const counters = this.opts.reward?.counters ?? defaultRewardCounters(built);
    this.counters = Object.entries(counters);
    this.last = this.score();
    return this.run();
  }

  private score(): number {
    let s = 0;
    for (const [k, w] of this.counters) s += w * this.sim.metrics.count(k);
    return s + (this.opts.reward?.perSecond ?? 0) * this.sim.time;
  }

  /**
   * Answer decisions by id: a choice index (a row of `features`), or a raw
   * answer object. Unanswered decisions stay waiting. When none are left, the
   * simulation runs to the next decision or the horizon.
   */
  step(actions: Record<number, number | DecisionAnswer>): EnvStep {
    if (!this.sim) throw new Error('reset() first');
    // A string or a list would otherwise be read by its indexes ("No waiting decision 0"), hiding the real mistake.
    if (!actions || typeof actions !== 'object' || Array.isArray(actions)) throw new Error(`actions must be an object of decision id → choice index or answer, like {"${this.driver.pending[0]?.id ?? 0}": 0} (got ${Array.isArray(actions) ? 'a list' : actions === null ? 'null' : typeof actions})`);
    const pending = new Map(this.driver.pending.map((r) => [r.id, r]));
    // Check every id and answer first, so a bad one answers none (not the ones before it).
    const todo = Object.entries(actions).map(([k, a]) => {
      const req = pending.get(Number(k));
      if (!req) throw new Error(`No waiting decision ${Number(k)}`);
      // A number is a choice index (for crew tasks, the same as the task's index).
      const answer = typeof a === 'number' ? this.choice(req, a) : a;
      checkAnswer(req, answer);
      return [req.id, answer] as const;
    });
    for (const [id, a] of todo) this.driver.answer(id, a);
    if (this.driver.pending.length) return { decisions: this.decisions(), reward: 0, terminated: false, truncated: false, t: this.sim.time };
    return this.run();
  }

  /** The answer a choice index stands for (an invalid index takes the first choice, or throws with `invalidAction: 'error'`). */
  private choice(req: DecisionRequest, i: number): DecisionAnswer {
    const c = choiceFeatures(req.point, req.view);
    const n = Math.min(c.answers.length, this.maxChoices);
    // Not a whole number is a bug in the agent, never a masked choice.
    if (typeof i !== 'number' || !Number.isInteger(i)) throw new Error(`Decision ${req.id} (${req.owner} ${req.point} at t=${req.t.toFixed(2)} s): action ${String(i)} is not a whole number (a choice index, 0 to ${Math.max(0, n - 1)})`);
    const ok = i >= 0 && i < n;
    if (!ok && this.opts.invalidAction === 'error') throw new Error(`Decision ${req.id} (${req.owner} ${req.point} at t=${req.t.toFixed(2)} s): action ${i} is not a valid choice (${n ? `0 to ${n - 1}` : 'there are none'}; see mask)`);
    if (!c.answers.length) return null;
    return c.answers[ok ? i : 0]!;
  }

  private run(): EnvStep {
    const sim = this.sim;
    if (sim.time + sim.dt / 2 < this.horizon && !this.driver.pending.length) this.driver.advance(this.horizon);
    const s = this.score();
    const reward = s - this.last;
    this.last = s;
    const truncated = sim.time + sim.dt / 2 >= this.horizon;
    return { decisions: truncated ? [] : this.decisions(), reward, terminated: false, truncated, t: sim.time };
  }

  /** The waiting decisions, encoded. */
  decisions(): EnvDecision[] {
    if (!this.sim) throw new Error('reset() first');
    return this.driver.pending.map((r) => {
      const c = choiceFeatures(r.point, r.view);
      const n = Math.min(c.answers.length, this.maxChoices);
      const features: number[][] = [];
      const mask: boolean[] = [];
      for (let i = 0; i < this.maxChoices; i++) {
        const row = i < n ? c.features[i]! : [];
        features.push(Array.from({ length: ENV_FEATURES }, (_, k) => row[k] ?? 0));
        mask.push(i < n);
      }
      const all = c.answers.length;
      if (all > n) this.sim.warn(`ScenarioEnv: a ${r.point} decision of ${r.owner} had more choices than maxChoices (${this.maxChoices}); the rest are cut off and the agent never sees them (EnvDecision.available counts them). Raise maxChoices to offer them all.`);
      return { id: r.id, owner: r.owner, point: r.point, t: r.t, features, mask, choices: c.answers.slice(0, n), available: all, view: r.view };
    });
  }

  /** The scenario's KPIs now. */
  kpis(): { name: string; value: number }[] {
    if (!this.sim) throw new Error('reset() first');
    return this.built.kpis.map((k) => ({ name: k.name, value: k.value(this.sim) }));
  }
}
