// A proof for a scenario: the evidence that its figures can be trusted, as one
// deterministic JSON document that anyone can check by running the scenario
// again. It ties the figures to the exact scenario (a digest) and run (a
// fingerprint), repeats the run to show it is deterministic, runs the sanity
// checks on every seed, gives every KPI a confidence interval, and compares the
// run with figures worked out from the scenario alone (and with any figures
// from outside that the caller supplies).
import { drain, runSteps, type StepOptions, type Steps } from '../core/steps.js';
import { type AnyDist, type Dist, lnGamma, mean as distMean } from '../core/dist.js';
import { Buffer } from '../core/equipment/buffer.js';
import { Sink } from '../core/equipment/sink.js';
import { Source } from '../core/equipment/source.js';
import { Station } from '../core/equipment/station.js';
import { vec3 } from '../core/math.js';
import { Simulation } from '../core/simulation.js';
import { type BuiltScenario, buildScenario } from '../scenario/build.js';
import { type EquipmentRecord, equipmentConformance, equipmentDigest } from '../scenario/equipment.js';
import { canonicalJson, runFingerprint, scenarioDigest, sha256Hex } from '../scenario/fingerprint.js';
import { SCENARIO_LIMITS } from '../scenario/limits.js';
import { validateKpis } from '../scenario/kpicheck.js';
import { summaryOf } from '../scenario/replicate.js';
import type { ScenarioSpec, StationSpec } from '../scenario/spec.js';
import { type StaticCheck, staticChecks } from '../scenario/static-checks.js';
import { type ScenarioIssue, validateScenario } from '../scenario/validate.js';
import { runMeasured } from '../scenario/warmup.js';
import { FlowMonitor, type CheckStatus, sanityChecks } from './checks.js';
import { type Conservation, conservation, conservationLine } from './conservation.js';

/** The engine version a proof records: the same string as `VERSION` in openflow3d (a test keeps them equal). */
export const PROOF_ENGINE = '1.1.0';
const ENGINE = PROOF_ENGINE;

/** The proof format this module writes and reads. */
export const PROOF_FORMAT = 'openflow3d.proof/1';

/** The revision of the format a proof with the "loads conserved" check records (`Proof.revision`); proofs without it have none. */
export const PROOF_REVISION = 2;

export type ProofStatus = 'pass' | 'warn' | 'fail';

/** One line of evidence. */
export interface ProofCheck {
  /** What was checked, e.g. "conservation" or "utilisation law: pack1". */
  name: string;
  /** `static`: read from the scenario; `run`: a sanity check on every seed; `reference`: against a figure worked out without the engine; `external`: against a figure supplied from outside. */
  kind: 'static' | 'run' | 'reference' | 'external';
  status: CheckStatus;
  /** What was found, in a sentence. */
  detail: string;
  /** The seeds on which a run check did not pass (absent when it passed on all). */
  seeds?: number[];
  /** The figures behind it. */
  values?: Record<string, number>;
}

/** A KPI over the seeds, with its confidence interval. */
export interface ProofKpi {
  name: string;
  n: number;
  mean: number;
  /** Sample standard deviation over the seeds. */
  sd: number;
  /** Half-width of the confidence interval; null with one seed. */
  half: number | null;
  low: number | null;
  high: number | null;
  /** Half-width as a share of the mean (0.03 is ±3%); null when it cannot be given. */
  relative: number | null;
}

/** A figure from outside the engine to compare a KPI with: another simulator, a spreadsheet, a measurement on site. */
export interface ExternalReference {
  /** The scenario KPI to compare. */
  kpi: string;
  /** The outside figure. */
  value: number;
  /** How far the KPI's mean may be from it, as a share of `value` (0.05 is ±5%). Default 0.05. */
  tolerance?: number;
  /** Where the figure comes from, in words. */
  source: string;
}

/** One row of the engine's self-test: a small model with a known answer, run on this machine. */
export interface SelfTestRow {
  name: string;
  expected: number;
  got: number;
  /** (got − expected) ÷ expected. */
  error: number;
  /** The largest |error| that passes. */
  tolerance: number;
  status: 'pass' | 'fail';
}

export interface ProofOptions {
  /** Seeds, one run each: distinct whole numbers. The first is the reference run. Default 1–5. */
  seeds?: number[];
  /** Seconds to run. Default: the scenario's `duration`, else 3600. */
  duration?: number;
  /** Seconds at the start of each run that KPIs ignore. Default 0. */
  warmup?: number;
  /** Confidence level: 0.9, 0.95 (default) or 0.99. */
  level?: number;
  /** A KPI whose interval is wider than this share of its mean is reported as imprecise. Default 0.1 (±10%). */
  precision?: number;
  /** Figures from outside the engine to compare KPIs with. */
  references?: ExternalReference[];
  /** Run the engine's self-test (two small models with known answers). Default true. */
  selfTest?: boolean;
  /** Equipment records to check the scenario's `equipment` notes against (see `applyEquipment`). */
  equipment?: EquipmentRecord[];
  /**
   * Add the "loads conserved" check: on every seed, loads created = loads that left + loads in the system,
   * counted by the node that holds them (see `conservation`). Default true. Such a proof has `revision: 2`;
   * `verifyProof` turns it off to prove again a proof written before the check (no `revision`).
   */
  conservation?: boolean;
  /**
   * Random streams for the runs, recorded in the proof's settings. Default: the scenario's `streams`, else "separate".
   * `verifyProof` runs with the ones the proof records: "shared" in a proof of a scenario without the field written
   * up to 1.0.0-rc.8, when that was the default.
   */
  streams?: 'shared' | 'separate';
}

/** Whether release `v` (as `1.0.0` or `1.0.0-rc.10`) comes before `than` (a release without a pre-release part). */
function beforeVersion(v: string, than: string): boolean {
  const m = /^(\d+)\.(\d+)\.(\d+)(-.+)?$/.exec(v);
  const t = than.split('.').map(Number);
  if (!m) return false;
  for (let i = 0; i < 3; i++) {
    const a = Number(m[i + 1]);
    if (a !== t[i]) return a < t[i]!;
  }
  return m[4] !== undefined;
}

// 1.1.0 names the diverts that held loads in the "keeping up" check (and counts them in its values).
// Found by plain search, not a regular expression, so a crafted detail can't make it slow.
const DIVERT_HEAD = ' Loads waited at diverts because the exit their route chose was full: ';
const DIVERT_TAIL = "; what is past that exit can't keep up.";
function dropDivertCause(detail: string): string {
  for (let from = 0; ; ) {
    const i = detail.indexOf(DIVERT_HEAD, from);
    if (i < 0) return detail;
    const j = detail.indexOf(DIVERT_TAIL, i + DIVERT_HEAD.length);
    if (j < 0) return detail;
    detail = detail.slice(0, i) + detail.slice(j + DIVERT_TAIL.length);
    from = i;
  }
}
function withoutLaterEvidence(p: Proof): Proof {
  return {
    ...p,
    checks: p.checks.map((c) => {
      const detail = dropDivertCause(c.detail);
      const values = c.values && Object.fromEntries(Object.entries(c.values).filter(([k]) => !k.endsWith('.divertBlocked')));
      return { ...c, detail, ...(values ? { values } : {}) };
    }),
  };
}

/** The evidence for a scenario's figures. Deterministic: the same scenario and options give the same proof, digest included. */
export interface Proof {
  format: typeof PROOF_FORMAT;
  /** Engine version that wrote the proof. */
  engine: string;
  /**
   * What the proof holds, within its format: absent in proofs written before the "loads conserved" check,
   * 2 in proofs that have it (`PROOF_REVISION`). `verifyProof` proves a proof again as its revision was written.
   */
  revision?: number;
  scenario: { name: string; digest: string; nodes: number };
  /** The operations file the scenario was run with (see `proveSite` in openflow3d/operations); absent when it was run alone. */
  operations?: { digest: string };
  settings: { seeds: number[]; duration: number; warmup: number; level: number; precision: number; dt: number; streams: 'shared' | 'separate'; selfTest: boolean };
  /** The outside figures the proof was asked to compare with (also in `checks`, kind `external`). */
  references: ExternalReference[];
  /** The equipment records the scenario's nodes take their values from, with how good each record's figures are. Empty when none were checked. */
  equipment: { node: string; id: string; version: string; digest: string; confidence: string; source: string }[];
  /** The reference run (the first seed): run the scenario with this seed for `duration` seconds and its fingerprint must match. */
  reference: { seed: number; fingerprint: string; kpis: Record<string, number | null> };
  /** The reference run made twice. */
  determinism: { status: 'pass' | 'fail'; detail: string };
  checks: ProofCheck[];
  kpis: ProofKpi[];
  selfTest: SelfTestRow[];
  /** `fail`: a check failed, so the figures are not to be used. `warn`: usable with the caveats listed. `pass`: every check passed. */
  verdict: ProofStatus;
  /** What the proof does not show, in sentences. */
  limits: string[];
  /** SHA-256 of this proof without `digest` (canonical JSON). */
  digest: string;
}

/** The confidence levels tCritical has a table for. */
const LEVELS = [0.9, 0.95, 0.99];
const LEVEL_TEXT = '0.9, 0.95 or 0.99';

const RANK: Record<CheckStatus, number> = { pass: 0, skip: 0, warn: 1, fail: 2 };
/** The verdict a proof's checks, determinism and self-test give: the worst of them. */
const verdictOf = (p: Pick<Proof, 'determinism' | 'checks' | 'selfTest'>): ProofStatus => {
  const worst = Math.max(p.determinism.status === 'fail' ? 2 : 0, ...p.checks.map((c) => RANK[c.status]), ...p.selfTest.map((r) => (r.status === 'fail' ? 2 : 0)));
  return worst === 2 ? 'fail' : worst === 1 ? 'warn' : 'pass';
};
/** The most seeds a proof may list: as many as `openflow3d prove --seeds` takes. */
const MAX_PROOF_SEEDS = 1000;
const r4 = (x: number) => Number(x.toPrecision(4));
const fin = (x: number): number | null => (Number.isFinite(x) ? x : null);

/** The digest of a proof: SHA-256 of its canonical JSON without the `digest` field. */
export function proofDigest(proof: Omit<Proof, 'digest'> | Proof): string {
  const { digest: _d, ...rest } = proof as Proof;
  return sha256Hex(canonicalJson(rest));
}

/**
 * What a proof of a scenario with an operations file needs beside the scenario:
 * `openflow3d/operations` gives it (src/operations/proof.ts), so that this file
 * and the pages that carry it don't depend on that code.
 */
export interface ProofSite {
  /** Of the operations file. */
  digest: string;
  issues: (scenario: unknown) => ScenarioIssue[];
  /** Built with the KPIs of both files in `spec.kpis`, in the order of `kpis`. */
  build: (sim: Simulation, spec: ScenarioSpec) => BuiltScenario;
  kpiIssues: (spec: ScenarioSpec) => ScenarioIssue[];
  kpiNames: (spec: ScenarioSpec) => string[];
  staticChecks: (spec: ScenarioSpec) => StaticCheck[];
  /** What in the operations file creates loads of its own. */
  creators: string[];
}

interface OneRun {
  kpis: number[];
  whole: Record<string, number>;
  fingerprint: string;
  checks: { name: string; status: CheckStatus; detail: string; values?: Record<string, number> }[];
  created: number;
  blocked: number;
  time: number;
  processed: Map<string, number>;
  busy: Map<string, number>;
  conserved: Conservation;
}

function runOnce(spec: ScenarioSpec, seed: number, duration: number, warmup: number, site?: ProofSite): OneRun {
  const sim = new Simulation({ seed, dt: spec.dt, streams: spec.streams });
  const built = site ? site.build(sim, spec) : buildScenario(sim, spec);
  const monitor = new FlowMonitor(sim);
  const kpis = runMeasured(sim, built, built.kpis, duration, warmup);
  const whole = Object.fromEntries(built.kpis.map((k) => [k.name, k.value(sim)]));
  const snap = sim.metrics.snapshot();
  const processed = new Map<string, number>();
  const busy = new Map<string, number>();
  for (const st of built.stations) {
    processed.set(st.id, sim.metrics.count(`${st.id}.processed`));
    busy.set(st.id, st.busy.busyTime(sim.time));
  }
  const checks = sanityChecks(sim, monitor, whole);
  for (const w of built.warnings) checks.push({ name: 'settings', status: 'warn', detail: w });
  return {
    kpis,
    whole,
    fingerprint: runFingerprint(sim, whole),
    checks,
    created: sim.loadsCreated,
    blocked: Object.entries(snap).reduce((a, [k, v]) => a + (k.endsWith('.blocked') ? v : 0), 0),
    time: sim.time,
    processed,
    busy,
    conserved: conservation(sim),
  };
}

/** The name of the load-conservation check in a proof. */
const CONSERVED = 'loads conserved';
/** The figures a "loads conserved" check records: the reference run's. */
const conservedValues = (c: Conservation): Record<string, number> => ({ created: c.created, left: c.left, inSystem: c.inSystem, rejected: c.rejected, unplaced: c.unplaced, duplicated: c.duplicated });

/** The "loads conserved" check over the runs: fail when a seed lost or duplicated a load; its figures are the reference run's. */
function conservedCheck(runs: OneRun[], seeds: number[]): ProofCheck {
  const bad = seeds.filter((_, i) => !runs[i]!.conserved.ok);
  const ref = runs[0]!.conserved;
  const values = conservedValues(ref);
  if (!bad.length)
    return {
      name: CONSERVED,
      kind: 'run',
      status: 'pass',
      detail: `On every seed, loads created = loads that left + loads in the system, counted where they are. Seed ${seeds[0]}: ${ref.created} = ${ref.left} + ${ref.inSystem}${ref.rejected ? `; ${ref.rejected} arrival${ref.rejected > 1 ? 's' : ''} turned away` : ''}.`,
      values,
    };
  const first = runs[seeds.indexOf(bad[0]!)]!.conserved;
  return {
    name: CONSERVED,
    kind: 'run',
    status: 'fail',
    detail: `On seed${bad.length > 1 ? 's' : ''} ${bad.join(', ')} of ${seeds.length} a load was lost or counted twice, a modelling or engine bug (seed ${bad[0]}: ${conservationLine(first)}).`,
    seeds: bad,
    values,
  };
}

/** Arrivals per second a source is set to make, when that is one number; else null. */
function sourceRate(n: { rate?: unknown; interval?: unknown }): { rate: number; cv2: number } | null {
  if (typeof n.rate === 'number') return { rate: n.rate / 3600, cv2: 1 };
  if (n.rate !== undefined) return null; // a daily profile
  if (n.interval === undefined) return null;
  const { mean: m, cv2 } = moments(n.interval as Dist);
  return Number.isFinite(m) && m > 0 ? { rate: 1 / m, cv2 } : null;
}

/**
 * The mean of a distribution as `sample` draws it, and its squared coefficient of variation (variance ÷
 * mean²). A `normal` is clamped at 0 when drawn, so its mean is higher than the stated one near 0.
 */
function moments(d: AnyDist): { mean: number; cv2: number } {
  const of = (mean: number, variance: number) => ({ mean, cv2: mean > 0 ? Math.max(0, variance) / (mean * mean) : 0 });
  if (typeof d === 'number') return of(d, 0);
  if ('const' in d) return of(d.const, 0);
  if ('uniform' in d) return of((d.uniform[0] + d.uniform[1]) / 2, (d.uniform[1] - d.uniform[0]) ** 2 / 12);
  if ('exp' in d) return of(d.exp, d.exp * d.exp);
  if ('normal' in d) {
    const [mu, sd] = d.normal;
    if (!(sd > 0)) return of(Math.max(0, mu), 0);
    // max(0, Y) for Y normal: E = μΦ(z) + σφ(z), E[X²] = (μ² + σ²)Φ(z) + μσφ(z), with z = μ/σ.
    const z = mu / sd;
    const pdf = Math.exp(-z * z / 2) / Math.sqrt(2 * Math.PI);
    const cdf = normalCdf(z);
    const m = mu * cdf + sd * pdf;
    return of(m, (mu * mu + sd * sd) * cdf + mu * sd * pdf - m * m);
  }
  if ('triangular' in d) {
    const [a, c, b] = d.triangular;
    return of((a + b + c) / 3, (a * a + b * b + c * c - a * b - a * c - b * c) / 18);
  }
  if ('lognormal' in d) return of(d.lognormal[0], d.lognormal[1] ** 2);
  if ('choice' in d) {
    let t = 0;
    let s = 0;
    let s2 = 0;
    for (const [v, w] of d.choice) {
      t += w;
      s += v * w;
      s2 += v * v * w;
    }
    return t ? of(s / t, s2 / t - (s / t) ** 2) : of(0, 0);
  }
  if ('gamma' in d) return of(d.gamma[0] * d.gamma[1], d.gamma[0] * d.gamma[1] ** 2);
  if ('erlang' in d) return of(d.erlang[1], d.erlang[1] ** 2 / d.erlang[0]);
  if ('weibull' in d) {
    const [k, l] = d.weibull;
    const g1 = Math.exp(lnGamma(1 + 1 / k));
    return of(l * g1, l * l * (Math.exp(lnGamma(1 + 2 / k)) - g1 * g1));
  }
  if ('beta' in d) {
    const [a, b, lo, hi] = d.beta;
    return of(lo + ((hi - lo) * a) / (a + b), ((hi - lo) ** 2 * a * b) / ((a + b) ** 2 * (a + b + 1)));
  }
  if ('empirical' in d) {
    const v = d.empirical;
    const m = distMean(d);
    if (!d.smooth || v.length < 2) return of(m, v.reduce((t, x) => t + x * x, 0) / v.length - m * m);
    // Smooth: E[X²] over each straight piece between sorted values a and b is (a² + ab + b²) / 3.
    const s = v.slice().sort((x, y) => x - y);
    let e2 = 0;
    for (let i = 1; i < s.length; i++) e2 += (s[i - 1]! ** 2 + s[i - 1]! * s[i]! + s[i]! ** 2) / 3;
    return of(m, e2 / (s.length - 1) - m * m);
  }
  return { mean: NaN, cv2: NaN };
}

/** The standard normal distribution function (Abramowitz and Stegun 7.1.26, error below 1.5e-7). */
function normalCdf(z: number): number {
  const x = Math.abs(z) / Math.SQRT2;
  const k = 1 / (1 + 0.3275911 * x);
  const erf = 1 - ((((1.061405429 * k - 1.453152027) * k + 1.421413741) * k - 0.284496736) * k + 0.254829592) * k * Math.exp(-x * x);
  return z >= 0 ? (1 + erf) / 2 : (1 - erf) / 2;
}

/**
 * Figures worked out from the scenario alone, compared with the runs: the
 * arrivals the sources are set to make, and for each station the work its
 * process time allows.
 */
function referenceChecks(spec: ScenarioSpec, runs: OneRun[], duration: number, creators: string[] = []): ProofCheck[] {
  const out: ProofCheck[] = [];
  const n = runs.length;
  const avg = (f: (r: OneRun) => number) => runs.reduce((a, r) => a + f(r), 0) / n;

  // Demand: loads created (and arrivals turned away) against the sources' rates.
  const sources = spec.nodes.filter((x) => x.type === 'source');
  const others = spec.nodes.filter((x) => x.type === 'dock' || x.type === 'depalletizer' || x.type === 'palletizer' || (x.type === 'aisle' && x.fill)).map((x) => x.id).concat(creators);
  if (!sources.length) out.push({ name: 'demand', kind: 'reference', status: 'skip', detail: 'The scenario has no source, so there is no arrival rate to compare with.' });
  else if (others.length || spec.demand?.length)
    out.push({ name: 'demand', kind: 'reference', status: 'skip', detail: `Loads are also created by ${[...others, ...(spec.demand?.length ? ['order demand'] : [])].join(', ')}, so the loads created cannot be compared with the sources' rates alone.` });
  else {
    let expected = 0;
    // The variance of the count: about expected × cv² of the intervals (a renewal process; Poisson has cv² 1).
    let variance = 0;
    let known = true;
    for (const s of sources) {
      const r = sourceRate(s);
      if (r === null) known = false;
      else {
        const e = Math.min(r.rate * duration, s.limit ?? Number.POSITIVE_INFINITY);
        expected += e;
        // Never tighter than Poisson: evenly spaced arrivals still start at a random phase.
        variance += e * Math.max(1, r.cv2);
      }
    }
    if (!known) out.push({ name: 'demand', kind: 'reference', status: 'skip', detail: 'A source follows a daily rate profile, which this check does not integrate.' });
    else {
      const got = avg((r) => r.created + r.blocked);
      // The mean count over the seeds has standard error √(variance ÷ n): √(expected ÷ n) for Poisson
      // arrivals, more for bursty ones (a sound model with lognormal or two-valued intervals failed here).
      const tol = 4 * Math.sqrt(variance / n) + 2;
      out.push({
        name: 'demand',
        kind: 'reference',
        status: Math.abs(got - expected) <= tol ? 'pass' : 'fail',
        detail: `The sources are set to make ${r4(expected)} arrivals in ${duration} s; the runs made ${r4(got)} on average (allowed difference ${r4(tol)}).`,
        values: { expected: r4(expected), simulated: r4(got), tolerance: r4(tol) },
      });
    }
  }

  // Stations: the work done against what the process time allows.
  const failing = new Set((spec.failures ?? []).map((f) => f.target));
  for (const st of spec.nodes.filter((x): x is StationSpec => x.type === 'station')) {
    const { mean: s, cv2 } = moments(st.processTime);
    if (!(Number.isFinite(s) && s > 0)) continue;
    const c = st.capacity ?? 1;
    const done = avg((r) => r.processed.get(st.id) ?? 0);
    const T = avg((r) => r.time);
    const busy = avg((r) => r.busy.get(st.id) ?? 0) / T;
    if (!done) continue; // "stations used" reports a station nothing reached
    // The sum of `done` service times varies by about cv/√done (never taken below an exponential's); one
    // unfinished load at each end. A rare long job made a sound station fail the utilisation law.
    const rel = (4 * Math.sqrt(Math.max(1, cv2))) / Math.sqrt(done * n);
    const most = ((c * T) / s) * (1 + rel) + c;
    if (done > most) {
      out.push({
        name: `capacity bound: ${st.id}`,
        kind: 'reference',
        status: 'fail',
        detail: `${st.id} processed ${r4(done)} loads per run, more than its ${c} place${c > 1 ? 's' : ''} and ${r4(s)} s mean process time allow in ${r4(T)} s (${r4((c * T) / s)}).`,
        values: { processed: r4(done), limit: r4((c * T) / s) },
      });
      continue;
    }
    if (c !== 1 || st.crew || failing.has(st.id)) {
      out.push({
        name: `capacity bound: ${st.id}`,
        kind: 'reference',
        status: 'pass',
        detail: `${st.id} processed ${r4(done)} loads per run, within the ${r4((c * T) / s)} its ${c} place${c > 1 ? 's' : ''} and ${r4(s)} s mean process time allow.`,
        values: { processed: r4(done), limit: r4((c * T) / s) },
      });
      continue;
    }
    // One place, a dedicated operator, no failures: busy share = loads × mean process time ÷ run length.
    const law = (done * s) / T;
    const tol = law * rel + (2 * s) / T + 0.005;
    const blockedShare = busy - law;
    out.push({
      name: `utilisation law: ${st.id}`,
      kind: 'reference',
      status: busy < law - tol ? 'fail' : 'pass',
      detail:
        busy < law - tol
          ? `${st.id} was busy ${r4(busy * 100)}% of the run, less than its ${r4(done)} loads × ${r4(s)} s need (${r4(law * 100)}%): the work recorded does not fit in the time recorded.`
          : blockedShare > tol
            ? `${st.id} was busy ${r4(busy * 100)}% of the run; its ${r4(done)} loads × ${r4(s)} s explain ${r4(law * 100)}%. The other ${r4(blockedShare * 100)}% it held finished loads it could not pass on (blocked downstream).`
            : `${st.id} was busy ${r4(busy * 100)}% of the run, as its ${r4(done)} loads × ${r4(s)} s mean process time give (${r4(law * 100)}%).`,
      values: { simulated: r4(busy), expected: r4(law), tolerance: r4(tol) },
    });
  }
  return out;
}

/**
 * The engine against two small models with known answers, run on this
 * machine: a deterministic line (exact), and an M/M/1 queue at 80% load over
 * 500 simulated hours (utilisation 0.8; mean wait 240 s). Under a second.
 */
export function engineSelfTest(): SelfTestRow[] {
  const rows: SelfTestRow[] = [];
  const row = (name: string, expected: number, got: number, tolerance: number) => {
    const error = (got - expected) / expected;
    rows.push({ name, expected, got: Number(got.toPrecision(6)), error: Number(error.toPrecision(3)), tolerance, status: Math.abs(error) <= tolerance ? 'pass' : 'fail' });
  };
  {
    // Every 10 s a load, 6 s of work each: exactly 360 an hour and 60% busy.
    const sim = new Simulation({ seed: 1, dt: 0.5 });
    const out = new Sink(sim, { id: 'out' });
    const st = new Station(sim, { id: 's', position: vec3(), processTime: 6, output: out });
    const q = new Buffer(sim, { id: 'q', output: st });
    new Source(sim, { id: 'in', output: q, interval: 10 });
    sim.run(36_000);
    row('Deterministic line: loads per hour', 360, sim.metrics.count('out.consumed') / 10, 0.002);
    row('Deterministic line: busy share', 0.6, st.utilisation(), 0.002);
  }
  {
    const sim = new Simulation({ seed: 1, dt: 1 });
    const out = new Sink(sim, { id: 'out' });
    const st = new Station(sim, { id: 's', position: vec3(), processTime: (_l, s) => s.rng.exp(60), output: out });
    const q = new Buffer(sim, { id: 'q', output: st });
    new Source(sim, { id: 'in', output: q, interval: (s) => s.rng.exp(75) });
    sim.run(500 * 3600);
    row('M/M/1 at 80% load: busy share', 0.8, st.utilisation(), 0.02);
    // One 500-hour run: the mean wait of a queue at 80% load is noisy; docs/validation.md has the 20 × 4,000 h figures.
    row('M/M/1 at 80% load: mean wait (s)', 240, sim.metrics.stat('q.wait').mean, 0.15);
  }
  return rows;
}

/**
 * Prove a scenario: run it on several seeds and gather the evidence that its
 * figures can be trusted (see `Proof`). The proof is deterministic, so the
 * same scenario and options give the same proof and digest on every machine;
 * `verifyProof` runs it again and compares.
 *
 * An invalid scenario gives a proof whose verdict is `fail` with the problems
 * listed, not an exception: a proof is a report.
 */
export function proveScenario(scenario: unknown, opts: ProofOptions = {}): Proof {
  return drain(proveSteps(scenario, opts));
}

/** `proveScenario` one simulation run at a time, with progress and a way to stop (see `runSteps`); the same proof. */
export function proveScenarioAsync(scenario: unknown, opts: ProofOptions = {}, steps: StepOptions = {}): Promise<Proof> {
  return runSteps(proveSteps(scenario, opts), steps, 'proveScenario');
}

/** `proveScenario` as a generator that yields after each simulation run (and after the engine self-test). */
export function proveScenarioSteps(scenario: unknown, opts: ProofOptions = {}): Steps<Proof> {
  return proveSteps(scenario, opts);
}

/** `proveScenario`, also for a scenario with an operations file beside it. */
export function proveWith(scenario: unknown, opts: ProofOptions, site?: ProofSite): Proof {
  return drain(proveSteps(scenario, opts, site));
}

/** `proveWith` as a generator that yields after each simulation run. */
export function* proveSteps(scenario: unknown, opts: ProofOptions = {}, site?: ProofSite): Steps<Proof> {
  const seeds = opts.seeds ?? [1, 2, 3, 4, 5];
  if (!Array.isArray(seeds) || !seeds.length || seeds.some((s) => !Number.isInteger(s) || s < 0 || s > SCENARIO_LIMITS.maxSeed) || new Set(seeds).size !== seeds.length)
    throw new Error(`proveScenario: seeds must be a non-empty list of distinct whole numbers from 0 to ${SCENARIO_LIMITS.maxSeed}`);
  const level = opts.level ?? 0.95;
  if (!LEVELS.includes(level)) throw new Error(`proveScenario: level must be ${LEVEL_TEXT} (a confidence level), not ${String(opts.level)}`);
  const precision = opts.precision ?? 0.1;
  if (!(precision > 0 && precision <= 1)) throw new Error(`proveScenario: precision must be a share between 0 and 1 (0.1 is ±10%), not ${String(opts.precision)}`);
  if (opts.conservation !== undefined && typeof opts.conservation !== 'boolean') throw new TypeError(`proveScenario: conservation must be true or false, not ${JSON.stringify(opts.conservation)}`);
  if (opts.streams !== undefined && opts.streams !== 'shared' && opts.streams !== 'separate') throw new TypeError(`proveScenario: streams must be "shared" or "separate", not ${JSON.stringify(opts.streams)}`);
  const streams = opts.streams ?? ((scenario as Partial<ScenarioSpec> | undefined)?.streams === 'shared' ? 'shared' : 'separate');
  const checks: ProofCheck[] = [];
  const base = (spec: Partial<ScenarioSpec> | undefined, duration: number, warmup: number) => ({
    format: PROOF_FORMAT as typeof PROOF_FORMAT,
    engine: ENGINE,
    ...(opts.conservation !== false ? { revision: PROOF_REVISION } : {}),
    scenario: { name: typeof spec?.name === 'string' ? spec.name : 'scenario', digest: scenario && typeof scenario === 'object' && !Array.isArray(scenario) ? scenarioDigest(scenario) : sha256Hex(canonicalJson(scenario)), nodes: Array.isArray(spec?.nodes) ? spec.nodes.length : 0 },
    ...(site ? { operations: { digest: site.digest } } : {}),
    settings: { seeds, duration, warmup, level, precision, dt: typeof spec?.dt === 'number' ? spec.dt : 0.02, streams, selfTest: opts.selfTest !== false },
    references: (opts.references ?? []).map((r) => ({ kpi: r.kpi, value: r.value, tolerance: r.tolerance ?? 0.05, source: r.source })),
    equipment: [] as Proof['equipment'],
  });
  const finish = (p: Omit<Proof, 'digest' | 'verdict'>): Proof => {
    const withVerdict = { ...p, verdict: verdictOf(p) };
    return { ...withVerdict, digest: proofDigest(withVerdict) };
  };
  const limits = [
    'The checks show that the model is consistent with itself and with the figures in the scenario. They do not show that the scenario describes the real plant: process times, rates and routing are the author\'s inputs.',
    'The reference checks are worked out by hand formulas (arrival rates, process times), not by a second simulator. Give outside figures as `references` to compare KPIs with another tool or with measurements.',
  ];

  const issues = site ? site.issues(scenario) : validateScenario(scenario);
  if (issues.length) {
    checks.push({ name: 'valid', kind: 'static', status: 'fail', detail: issues.slice(0, 8).map((i) => `${i.path}: ${i.message}`).join('; ') + (issues.length > 8 ? `; and ${issues.length - 8} more` : '') });
    return finish({ ...base(scenario as Partial<ScenarioSpec>, 0, 0), reference: { seed: seeds[0]!, fingerprint: '', kpis: {} }, determinism: { status: 'fail', detail: 'The scenario is not valid, so it was not run.' }, checks, kpis: [], selfTest: [], limits });
  }
  const spec: ScenarioSpec = { ...(scenario as ScenarioSpec), streams };
  const duration = opts.duration ?? spec.duration ?? 3600;
  const warmup = opts.warmup ?? 0;
  if (!(Number.isFinite(duration) && duration > 0 && duration <= SCENARIO_LIMITS.maxDuration)) throw new Error(`proveScenario: duration must be more than 0 seconds and at most ${SCENARIO_LIMITS.maxDuration} (30 days), not ${String(duration)}`);
  if (!(Number.isFinite(warmup) && warmup >= 0 && warmup < duration)) throw new Error(`proveScenario: warmup must be at least 0 and less than the duration (${duration} s), not ${String(warmup)}`);
  checks.push({ name: 'valid', kind: 'static', status: 'pass', detail: site ? 'The scenario and its operations file are valid.' : 'The scenario is valid.' });

  // KPI wiring and the static checks.
  {
    const alone = () => {
      const sim = new Simulation({ seed: seeds[0], dt: spec.dt, streams: spec.streams });
      return validateKpis(sim, buildScenario(sim, spec));
    };
    const kpiIssues = site ? site.kpiIssues(spec) : alone();
    checks.push(
      kpiIssues.length
        ? { name: 'KPI names', kind: 'static', status: 'warn', detail: kpiIssues.map((i) => `${i.path}: ${i.message}`).join('; ') }
        : { name: 'KPI names', kind: 'static', status: 'pass', detail: 'Every KPI reads something the simulation records.' },
    );
  }
  for (const c of site ? site.staticChecks(spec) : staticChecks(spec)) checks.push({ ...c, kind: 'static' });

  // Where the figures in the nodes come from.
  const equipment: Proof['equipment'] = [];
  if (spec.equipment?.length) {
    if (!opts.equipment) checks.push({ name: 'equipment', kind: 'static', status: 'skip', detail: `${spec.equipment.length} node${spec.equipment.length > 1 ? 's take' : ' takes'} values from equipment records, which were not given, so they were not checked against the records.` });
    else {
      for (const f of equipmentConformance(spec, opts.equipment)) checks.push({ name: `equipment: ${f.node}`, kind: 'static', status: f.status, detail: f.detail });
      for (const use of spec.equipment) {
        const rec = opts.equipment.find((r) => r.id === use.id);
        if (rec) equipment.push({ node: use.node, id: rec.id, version: rec.version, digest: equipmentDigest(rec), confidence: rec.basis.confidence, source: rec.basis.source });
      }
      const estimates = equipment.filter((e) => e.confidence === 'estimate').length;
      if (estimates) limits.push(`${estimates} of the ${equipment.length} equipment records used are estimates, not data-sheet or measured figures.`);
    }
  }

  // One run per seed; the reference seed twice.
  const total = seeds.length + 1 + (opts.selfTest === false ? 0 : 1);
  const runs: OneRun[] = [];
  for (const s of seeds) {
    runs.push(runOnce(spec, s, duration, warmup, site));
    yield { done: runs.length, total };
  }
  const again = runOnce(spec, seeds[0]!, duration, warmup, site);
  yield { done: seeds.length + 1, total };
  const same = again.fingerprint === runs[0]!.fingerprint;
  const determinism = {
    status: same ? ('pass' as const) : ('fail' as const),
    detail: same ? `Seed ${seeds[0]} run twice ended in the same state (fingerprint ${runs[0]!.fingerprint.slice(0, 12)}…).` : `Seed ${seeds[0]} run twice ended in different states (${runs[0]!.fingerprint.slice(0, 12)}… and ${again.fingerprint.slice(0, 12)}…): the model is not deterministic, so no figure from it can be reproduced.`,
  };

  // Sanity checks: the worst status over the seeds, naming the seeds that did not pass.
  const names: string[] = [];
  for (const r of runs) for (const c of r.checks) if (!names.includes(c.name)) names.push(c.name);
  for (const name of names) {
    let worst: OneRun['checks'][number] | undefined;
    const bad: number[] = [];
    runs.forEach((r, i) => {
      for (const c of r.checks.filter((x) => x.name === name)) {
        if (!worst || RANK[c.status] > RANK[worst.status]) worst = c;
        if (RANK[c.status] > 0 && !bad.includes(seeds[i]!)) bad.push(seeds[i]!);
      }
    });
    if (!worst) continue;
    // A static check of the same name that is worse stands; else the run's.
    const i = checks.findIndex((c) => c.name === name);
    // Every destination can be reached on the drawing (the static check passed), so loads that found
    // no way through were stopped by equipment that was down, which the scenario's failures ask for.
    if (name === 'reachable' && worst.status === 'fail' && i >= 0 && checks[i]!.status === 'pass' && spec.failures?.length)
      worst = { ...worst, status: 'warn', detail: `While equipment was down, loads found no way to their destination and queued or took another exit (${Object.entries(worst.values ?? {}).map(([k, v]) => `${k.replace(/\.unreachable$/, '')}: ${v} routing decisions`).join(', ')}). Every destination can be reached when nothing has failed.` };
    const entry: ProofCheck = { name, kind: 'run', status: worst.status, detail: bad.length && bad.length < seeds.length ? `On seed${bad.length > 1 ? 's' : ''} ${bad.join(', ')} of ${seeds.length}: ${worst.detail}` : worst.detail, ...(bad.length ? { seeds: bad } : {}), ...(worst.values ? { values: worst.values } : {}) };
    if (i < 0) checks.push(entry);
    else if (RANK[entry.status] > RANK[checks[i]!.status]) checks[i] = entry;
  }
  if (opts.conservation !== false) checks.push(conservedCheck(runs, seeds));

  // KPIs with confidence intervals.
  const kpiNames = site ? site.kpiNames(spec) : (spec.kpis ?? []).map((k) => k.name);
  const kpis: ProofKpi[] = kpiNames.map((name, k) => {
    const s = summaryOf(runs.map((r) => r.kpis[k] as number), level);
    const half = fin(s.half);
    return { name, n: s.n, mean: s.mean, sd: s.sd, half, low: fin(s.low), high: fin(s.high), relative: half !== null && s.mean !== 0 ? Math.abs(half / s.mean) : null };
  });
  if (seeds.length < 2) checks.push({ name: 'precision', kind: 'run', status: 'warn', detail: 'One seed gives no confidence interval: a single run says nothing about how much the figures vary. Use at least 3 seeds.' });
  else {
    const wide = kpis.filter((k) => k.relative !== null && k.relative > precision);
    checks.push(
      wide.length
        ? { name: 'precision', kind: 'run', status: 'warn', detail: `${wide.map((k) => `${k.name} is ${r4(k.mean)} ± ${r4((k.relative as number) * 100)}%`).join('; ')}: wider than ±${r4(precision * 100)}%. Use more seeds or a longer run before quoting ${wide.length > 1 ? 'them' : 'it'}.`, values: Object.fromEntries(wide.map((k) => [k.name, r4(k.relative as number)])) }
        : { name: 'precision', kind: 'run', status: 'pass', detail: kpis.length ? `Every KPI's ${Math.round(level * 100)}% interval over ${seeds.length} seeds is within ±${r4(precision * 100)}% of its mean.` : 'The scenario defines no KPIs.' },
    );
  }

  checks.push(...referenceChecks(spec, runs, duration, site?.creators));

  // Figures from outside.
  for (const ref of opts.references ?? []) {
    const k = kpis.find((x) => x.name === ref.kpi);
    const tol = ref.tolerance ?? 0.05;
    if (!k) {
      checks.push({ name: `external: ${ref.kpi}`, kind: 'external', status: 'fail', detail: `The scenario has no KPI named "${ref.kpi}" to compare with ${ref.source}${kpiNames.length ? ` (it has ${kpiNames.map((x) => `"${x}"`).join(', ')})` : ''}.` });
      continue;
    }
    // A tolerance given as text ("0.05") would be added to the slack as text: refuse it.
    if (!(typeof ref.value === 'number' && Number.isFinite(ref.value)) || !(typeof tol === 'number' && tol > 0)) throw new Error(`proveScenario: references for "${ref.kpi}" need a finite value and a tolerance above 0 (numbers)`);
    const diff = ref.value !== 0 ? (k.mean - ref.value) / Math.abs(ref.value) : k.mean;
    // Agreement within the tolerance, allowing for the interval of the simulated mean.
    const slack = k.half !== null && ref.value !== 0 ? k.half / Math.abs(ref.value) : 0;
    const sign = diff >= 0 ? '+' : '';
    checks.push({
      name: `external: ${ref.kpi}`,
      kind: 'external',
      status: Math.abs(diff) <= tol + slack ? 'pass' : 'fail',
      detail:
        `${ref.kpi} is ${r4(k.mean)}${k.half !== null ? ` ± ${r4(k.half)}` : ''} against ${r4(ref.value)} from ${ref.source}: ` +
        (ref.value !== 0
          ? `${sign}${r4(diff * 100)}% (allowed ±${r4(tol * 100)}%${slack ? `, ±${r4((tol + slack) * 100)}% with the interval` : ''}).`
          : `${sign}${r4(diff)} (the outside figure is 0, so the difference is absolute; allowed ±${r4(tol)}).`),
      values: { simulated: k.mean, reference: ref.value, difference: Number(diff.toPrecision(4)), tolerance: tol },
    });
  }
  if (opts.references?.length) limits[1] = 'The outside figures are taken as given: the proof shows the model agrees with them, not that they are right.';

  const selfTest = opts.selfTest === false ? [] : engineSelfTest();
  if (opts.selfTest !== false) yield { done: total, total };
  return finish({
    ...base(spec, duration, warmup),
    equipment,
    reference: { seed: seeds[0]!, fingerprint: runs[0]!.fingerprint, kpis: Object.fromEntries(Object.entries(runs[0]!.whole).map(([k, v]) => [k, fin(v)])) },
    determinism,
    checks,
    kpis,
    selfTest,
    limits,
  });
}

/** What `verifyProof` found. */
export interface ProofVerification {
  ok: boolean;
  /** What does not match, in sentences; empty when `ok`. */
  problems: string[];
  /** What could not be repeated, without making the proof wrong: another engine version, equipment records not given. */
  notes: string[];
  /**
   * Whether the whole proof was proved again (`full`). When false, only its consistency was checked: the
   * digests and the reference run. Its other seeds, checks, figures and verdict were not re-run, and as
   * the digest is not a signature anyone could have edited them. Also false when the proof names
   * equipment records and they were not given: its equipment checks and verdict were not proved again.
   */
  rerun: boolean;
}

/** What is missing from something that says it is a proof, or null when it has every part `verifyProof` reads. */
function proofShape(p: Proof): string | null {
  const obj = (x: unknown) => !!x && typeof x === 'object' && !Array.isArray(x);
  const s = p.settings as Partial<Proof['settings']> | undefined;
  const r = p.reference as Partial<Proof['reference']> | undefined;
  if (typeof p.digest !== 'string') return 'no digest';
  if (!obj(p.scenario) || typeof p.scenario.digest !== 'string') return 'no scenario digest';
  if (!obj(s) || !Array.isArray(s!.seeds) || typeof s!.duration !== 'number' || typeof s!.warmup !== 'number') return 'no settings (seeds, duration, warm-up)';
  if (!obj(r) || typeof r!.seed !== 'number' || typeof r!.fingerprint !== 'string') return 'no reference run (seed, fingerprint)';
  for (const k of ['references', 'equipment', 'checks', 'kpis', 'selfTest', 'limits'] as const) if (!Array.isArray(p[k])) return `no ${k} list`;
  // Each entry as the page's panel, proofReport and a full verify read it: a null KPI broke the page halfway.
  const str = (x: unknown) => typeof x === 'string';
  const num = (x: unknown) => typeof x === 'number';
  const numOrNull = (x: unknown) => x === null || num(x);
  const d = p.determinism as Partial<Proof['determinism']> | undefined;
  if (!obj(d) || !str(d!.detail)) return 'no determinism (status, detail)';
  if (!obj(r!.kpis)) return 'no reference run KPIs';
  const bad = (k: string, test: (x: any) => boolean) => ((p as any)[k] as unknown[]).some((x) => !obj(x) || !test(x));
  if (bad('kpis', (k) => str(k.name) && num(k.n) && numOrNull(k.mean) && numOrNull(k.half) && numOrNull(k.low) && numOrNull(k.high))) return 'a KPI that is not { name, n, mean, half, low, high }';
  if (bad('checks', (c) => str(c.name) && str(c.detail))) return 'a check that is not { name, status, detail }';
  if (bad('references', (x) => str(x.kpi) && num(x.value) && str(x.source) && (x.tolerance === undefined || num(x.tolerance)))) return 'an outside figure that is not { kpi, value, source }';
  if (bad('equipment', (e) => str(e.node) && str(e.id) && str(e.version))) return 'an equipment row that is not { node, id, version }';
  if (bad('selfTest', (x) => str(x.name) && num(x.expected) && num(x.got) && num(x.error))) return 'a self-test row that is not { name, expected, got, error }';
  if (p.limits.some((l) => !str(l))) return 'a limit that is not text';
  return null;
}

/**
 * What in a proof's settings is out of the bounds a run may have (SCENARIO_LIMITS), or null. Checked
 * before anything runs: a forged duration of 1e9 s would otherwise run for hours.
 */
function settingsProblem(p: Proof): string | null {
  const { seeds, duration, warmup, level, precision } = p.settings;
  const { maxDuration, maxSeed } = SCENARIO_LIMITS;
  if (!(Number.isFinite(duration) && duration > 0 && duration <= maxDuration)) return `its duration must be more than 0 and at most ${maxDuration} s (30 days), not ${duration}`;
  if (!(Number.isFinite(warmup) && warmup >= 0 && warmup < duration)) return `its warm-up must be at least 0 and less than its duration, not ${warmup}`;
  if (!seeds.length || seeds.length > MAX_PROOF_SEEDS || seeds.some((x) => !Number.isSafeInteger(x) || x < 0 || x > maxSeed) || new Set(seeds).size !== seeds.length)
    return `its seeds must be 1 to ${MAX_PROOF_SEEDS} distinct whole numbers from 0 to ${maxSeed}`;
  if (p.reference.seed !== seeds[0]) return `its reference run must be on its first seed (${seeds[0]}), not ${p.reference.seed}`;
  if (!LEVELS.includes(level)) return `its level must be ${LEVEL_TEXT}, not ${level}`;
  if (!(precision > 0 && precision <= 1)) return 'its precision must be a share between 0 and 1';
  if (p.revision !== undefined && p.revision !== PROOF_REVISION) return `its revision must be ${PROOF_REVISION}, or absent in a proof written before the "loads conserved" check, not ${JSON.stringify(p.revision)}`;
  if (p.settings.streams !== 'shared' && p.settings.streams !== 'separate') return `its streams must be "shared" or "separate", not ${JSON.stringify(p.settings.streams)}`;
  const statuses = [p.determinism?.status, ...p.checks.map((c) => c?.status)];
  if (statuses.some((x) => !Object.hasOwn(RANK, x as string))) return 'every check status must be pass, warn, fail or skip';
  return null;
}

/**
 * Check a proof against a scenario by doing the work again: the proof's own
 * digest, the scenario's digest, the reference run (its fingerprint and KPIs),
 * and then the whole proof with the same settings (`full`, default true).
 * Anyone holding the scenario can run this; nothing has to be taken on trust.
 *
 * The digest is not a signature: whoever edits a proof can compute a new one.
 * So with `full: false` an `ok` means only that the proof is consistent and
 * its reference run repeats; its other seeds, checks, figures and verdict
 * were not re-run (`rerun` is false). Either way the verdict must follow from
 * the proof's own checks, its equipment rows must be records the scenario's
 * equipment notes name, and its settings must be within SCENARIO_LIMITS. A
 * proof that names equipment records needs them (`equipment`) to be proved
 * again in full; without them `rerun` is false.
 */
export function verifyProof(scenario: unknown, proof: Proof, opts: { full?: boolean; equipment?: EquipmentRecord[] } = {}): ProofVerification {
  return verifyWith(scenario, proof, opts);
}

/** `verifyProof`, also for a proof of a scenario with an operations file beside it. */
export function verifyWith(scenario: unknown, proof: Proof, opts: { full?: boolean; equipment?: EquipmentRecord[] }, site?: ProofSite): ProofVerification {
  const problems: string[] = [];
  let rerun = opts.full !== false;
  if (!proof || typeof proof !== 'object' || proof.format !== PROOF_FORMAT) return { ok: false, problems: [`Not a proof in the format ${PROOF_FORMAT}.`], notes: [], rerun };
  const missing = proofShape(proof);
  if (missing) return { ok: false, problems: [`Not a complete proof: it has ${missing}.`], notes: [], rerun };
  if (proofDigest(proof) !== proof.digest) problems.push('The proof was changed after it was written: its digest does not match its content.');
  const digest = scenario && typeof scenario === 'object' && !Array.isArray(scenario) ? scenarioDigest(scenario) : '';
  if (digest !== proof.scenario.digest) problems.push(`The proof is for another scenario (digest ${proof.scenario.digest.slice(0, 12)}…, this one is ${digest.slice(0, 12)}…).`);
  const ranWith = proof.operations?.digest;
  if (ranWith !== undefined && !site) problems.push('The proof is of the scenario with an operations file: give that file too.');
  else if (ranWith === undefined && site) problems.push('The proof is of the scenario alone, without an operations file.');
  else if (ranWith !== site?.digest) problems.push(`The proof is with another operations file (digest ${String(ranWith).slice(0, 12)}…, this one is ${site!.digest.slice(0, 12)}…).`);
  const notes: string[] = [];
  if (problems.length) return { ok: false, problems, notes, rerun };
  const bounds = settingsProblem(proof);
  if (bounds) return { ok: false, problems: [`The proof cannot be checked: ${bounds}.`], notes, rerun };
  // The verdict is the worst of the proof's own checks: one that does not follow from them was edited.
  if (verdictOf(proof) !== proof.verdict) problems.push(`Its verdict (${proof.verdict}) does not follow from its own checks, which give ${verdictOf(proof)}.`);
  if (proof.engine !== ENGINE) notes.push(`The proof was written by engine ${proof.engine}; this is ${ENGINE}. Results may differ between versions.`);
  if ((site ? site.issues(scenario) : validateScenario(scenario)).length) return { ok: false, problems: [...problems, site ? 'The scenario with its operations file is not valid.' : 'The scenario is not valid.'], notes, rerun };
  const s = proof.settings;
  const spec: ScenarioSpec = { ...(scenario as ScenarioSpec), streams: s.streams };
  // Each equipment row must be a record the scenario's equipment notes name, on that node.
  const stray = proof.equipment.find((e) => !spec.equipment?.some((u) => u.node === e?.node && u.id === e?.id));
  if (stray) problems.push(`It lists equipment record ${String(stray?.id)} on node ${String(stray?.node)}, which the scenario's equipment notes do not name.`);
  if (problems.length) return { ok: false, problems, notes, rerun };
  // A valid scenario always has a reference run: a proof without one has nothing to check against.
  if (!proof.reference.fingerprint) return { ok: false, problems: ['The proof records no reference run (its fingerprint is empty), so there is nothing to check its figures against.'], notes, rerun };
  const run = runOnce(spec, proof.reference.seed, s.duration, s.warmup, site);
  // A run that differs reads like tampering, but most often the engine changed: a proof made with an
  // earlier release, or with a build of main, whose version can still be that of the last release.
  const changed =
    proof.engine === ENGINE
      ? ` This happens when the proof was made with another build of openflow3d ${ENGINE} (a build of main between releases keeps the release's version): make it again with this one. Otherwise the scenario, the proof or the engine was changed.`
      : ` This happens when the proof was made with another version of openflow3d (it names ${proof.engine}; this is ${ENGINE}): make it again with this one. Otherwise the scenario, the proof or the engine was changed.`;
  if (run.fingerprint !== proof.reference.fingerprint) problems.push(`The reference run (seed ${proof.reference.seed}, ${s.duration} s) ended in a different state here (fingerprint ${run.fingerprint.slice(0, 12)}…, the proof says ${proof.reference.fingerprint.slice(0, 12)}…).${changed}`);
  else if (canonicalJson(Object.fromEntries(Object.entries(run.whole).map(([k, v]) => [k, fin(v)]))) !== canonicalJson(proof.reference.kpis))
    problems.push(`The reference run's KPIs here are not the ones the proof records for it.`);
  // Load conservation, only in proofs that have it: its figures are the reference run's, so even a quick check repeats them.
  const conserves = proof.revision === PROOF_REVISION;
  if (conserves) {
    const c = proof.checks.find((x) => x?.name === CONSERVED);
    if (!c) problems.push(`It is revision ${PROOF_REVISION}, which checks that loads are conserved, but it has no "${CONSERVED}" check.`);
    else if (!problems.length && canonicalJson(c.values ?? {}) !== canonicalJson(conservedValues(run.conserved)))
      problems.push(`The reference run's load counts here (${conservationLine(run.conserved)}) are not the ones its "${CONSERVED}" check records.`);
  } else notes.push(`The proof was written before proofs checked that loads are conserved, so it has no "${CONSERVED}" check; \`openflow3d prove\` writes a proof with it.`);
  if (rerun && !problems.length) {
    const again = proveWith(scenario, { seeds: s.seeds, duration: s.duration, warmup: s.warmup, level: s.level, precision: s.precision, references: proof.references, selfTest: s.selfTest, equipment: opts.equipment, conservation: conserves, streams: s.streams }, site);
    // The same engine gives the same proof, digest included; across versions, compare everything but the version.
    // Without the equipment records, compare everything but what was read from them: the equipment checks, and
    // so the verdict, are then not proved again (`rerun` false).
    const partial = !opts.equipment && proof.equipment.length > 0;
    // Evidence a later engine adds to a check, not there when an earlier one made the proof: left out of both.
    const older = beforeVersion(proof.engine, '1.1.0');
    const comparable = (q: Proof) => {
      const p = older ? withoutLaterEvidence(q) : q;
      if (!partial) return proofDigest({ ...p, engine: proof.engine });
      const estimate = (l: string) => / equipment records used are estimates/.test(l);
      const { verdict: _v, ...rest } = p;
      return proofDigest({ ...rest, engine: proof.engine, equipment: [], checks: p.checks.filter((c) => !c.name.startsWith('equipment')), limits: p.limits.filter((l) => !estimate(l)) } as unknown as Proof);
    };
    if (comparable(again) !== comparable(proof)) {
      problems.push(`Proving the scenario again with the same settings gives different evidence than the proof records.${opts.equipment ? '' : changed}`);
      // An honest proof made with other records reads as tampered: name the records that were not given.
      const absent = proof.equipment.filter((e) => !opts.equipment?.some((r) => r.id === e.id && r.version === e.version));
      if (opts.equipment && absent.length)
        problems.push(`The records given do not include ${[...new Set(absent.map((e) => `${e.id} ${e.version}`))].join(', ')}, which the proof names: give the equipment records it was made with.`);
    } else if (partial) {
      rerun = false;
      notes.push('The equipment records were not given, so the equipment checks, and the verdict that rests on them, were not proved again: give the records to prove it in full.');
    }
  }
  return { ok: !problems.length, problems, notes, rerun };
}

/** A proof as lines of plain text, for a terminal or a report. */
export function proofReport(proof: Proof): string[] {
  const mark: Record<CheckStatus, string> = { pass: '✓', warn: '⚠', fail: '✗', skip: '-' };
  const s = proof.settings;
  const lines = [
    `${mark[proof.verdict]} ${proof.scenario.name}: ${proof.verdict}`,
    `  scenario ${proof.scenario.digest.slice(0, 16)}…  ${proof.operations ? `operations ${proof.operations.digest.slice(0, 16)}…  ` : ''}engine ${proof.engine}  ${s.seeds.length} seed${s.seeds.length > 1 ? 's' : ''} × ${s.duration} s${s.warmup ? ` (warm-up ${s.warmup} s)` : ''}`,
    `  ${mark[proof.determinism.status]} deterministic  ${proof.determinism.detail}`,
  ];
  const w = Math.max(0, ...proof.checks.map((c) => c.name.length));
  for (const c of proof.checks) lines.push(`  ${mark[c.status]} ${c.name.padEnd(w)}  ${c.detail}`);
  if (proof.kpis.length) {
    lines.push('  Figures:');
    const kw = Math.max(...proof.kpis.map((k) => k.name.length));
    // An interval wider than the precision asked for is marked: with few seeds it is a
    // rough guide and can reach past what the figure can be (a negative time, a share above 1).
    const wide = (k: ProofKpi) => k.half !== null && typeof s.precision === 'number' && (k.relative === null || k.relative > s.precision);
    for (const k of proof.kpis) lines.push(`    ${k.name.padEnd(kw)}  ${r4(k.mean)}${k.half !== null ? ` ± ${r4(k.half)}  (${Math.round(s.level * 100)}% interval ${r4(k.low as number)} to ${r4(k.high as number)})${wide(k) ? ' *' : ''}` : ''}`);
    if (proof.kpis.some(wide))
      lines.push(`    * wider than ±${r4(s.precision * 100)}% (see "precision"): a rough guide only, which can reach past the possible range (below 0, a busy share above 1); use more seeds or a longer run.`);
  }
  if (proof.selfTest.length) {
    lines.push('  Engine self-test on this machine:');
    for (const r of proof.selfTest) lines.push(`    ${mark[r.status]} ${r.name}: ${r.got} against ${r.expected} (${r.error >= 0 ? '+' : ''}${(r.error * 100).toFixed(2)}%)`);
  }
  lines.push(`  proof ${proof.digest.slice(0, 16)}…`);
  return lines;
}
