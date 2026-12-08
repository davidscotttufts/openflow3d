// Grades a submitted scenario: correct, caught or silent.
//
// - correct: it validates, runs, no sanity check fails, and every expectation
//   is met. (Sanity-check warnings are allowed: they also appear on correct
//   scenarios, e.g. a Poisson source that now and then finds no room.)
// - caught: the model gave up (or ran out of tool calls or tokens), the
//   scenario fails validation or throws when built, or it misses an
//   expectation and the library's sanity checks (`sanityChecks` from
//   openflow3d/ai) flagged the run on a grading seed, with a failure or a
//   warning. Someone using the tools had a sign that something was wrong.
//   `byWarning` marks the ones flagged only by a warning.
// - silent: it misses an expectation and ran clean: valid, and no sanity
//   check failed or warned. The numbers are wrong and nothing says so: the
//   dangerous case.
import { validateScenario } from '../../src/core/index.js';
import type { ExpectationResult } from './expect.js';
import { measure, GRADE_SEEDS } from './measure.js';
import { MAX_DURATION } from './tools.js';
import type { Outcome, Task } from './types.js';

export interface Grade {
  outcome: Outcome;
  /** Why, in a sentence. */
  reason: string;
  /** Caught only because a sanity check warned (no failure). */
  byWarning: boolean;
  expectations: ({ name: string } & ExpectationResult)[];
  /** Failed or warning sanity checks, as "seed:name:status". */
  checks: string[];
}

export function grade(task: Task, submitted: unknown, gaveUp: string | null): Grade {
  const empty = { byWarning: false, expectations: [], checks: [] };
  if (gaveUp !== null || submitted === null || submitted === undefined) return { outcome: 'caught', reason: `no scenario: ${gaveUp ?? 'nothing submitted'}`, ...empty };
  const issues = validateScenario(submitted);
  if (issues.length) return { outcome: 'caught', reason: `invalid: ${issues.slice(0, 3).map((i) => `${i.path}: ${i.message}`).join('; ')}`, ...empty };
  const spec = submitted as Task['reference'];
  if (!((spec.duration ?? 3600) <= MAX_DURATION)) {
    const expectations = task.expect.map((e) => ({ name: e.name, pass: false, detail: `not run: duration ${spec.duration} s is over ${MAX_DURATION} s` }));
    return { outcome: 'silent', reason: `duration ${spec.duration} s`, byWarning: false, expectations, checks: [] };
  }
  let m;
  try {
    m = measure(spec, GRADE_SEEDS);
  } catch (e) {
    return { outcome: 'caught', reason: `the scenario throws: ${e instanceof Error ? e.message : String(e)}`, ...empty };
  }
  const checks = m.runs.flatMap((r) => r.checks.filter((c) => c.status === 'fail' || c.status === 'warn').map((c) => `${r.seed}:${c.name}:${c.status}`));
  const expectations = task.expect.map((e) => ({ name: e.name, ...e.check(m) }));
  const failed = checks.filter((c) => c.endsWith(':fail'));
  if (failed.length) return { outcome: 'caught', reason: `sanity check failed: ${failed.join(', ')}`, byWarning: false, expectations, checks };
  const missed = expectations.filter((e) => !e.pass);
  if (!missed.length) return { outcome: 'correct', reason: 'every expectation met', byWarning: false, expectations, checks };
  const why = `missed: ${missed.map((e) => `${e.name} (${e.detail})`).join('; ')}`;
  if (checks.length) return { outcome: 'caught', reason: `${why}; flagged: ${checks.join(', ')}`, byWarning: true, expectations, checks };
  return { outcome: 'silent', reason: why, byWarning: false, expectations, checks };
}
