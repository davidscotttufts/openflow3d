// Grades a submitted scenario: correct, caught, flagged or silent.
//
// - correct: it validates, runs, no sanity check fails, and every expectation
//   is met. (Sanity-check warnings are allowed: they also appear on correct
//   scenarios, e.g. a Poisson source that now and then finds no room.)
// - caught: the model gave up (or ran out of tool calls or tokens), the
//   scenario fails validation, throws when built, is too slow to grade (its
//   runs take over GRADE_TIMEOUT_MS of wall-clock time, or its duration is
//   over the tools' MAX_DURATION, so it is not run), or a sanity check
//   (`sanityChecks` from openflow3d/ai) fails on a grading seed.
// - flagged: it misses an expectation, nothing failed, but a sanity check
//   warned on a grading seed. There was a sign, but only a warning, of the
//   kind correct scenarios raise too; kept apart from caught so the catch
//   rate isn't flattered.
// - silent: it misses an expectation and ran clean: valid, and no sanity
//   check failed or warned. The numbers are wrong and nothing says so: the
//   dangerous case.
import { validateScenario } from '../../src/core/index.js';
import type { ExpectationResult } from './expect.js';
import { measure, GRADE_SEEDS, GRADE_TIMEOUT_MS, GradeTimeout } from './measure.js';
import { MAX_DURATION } from './tools.js';
import type { Outcome, Task } from './types.js';

export interface Grade {
  outcome: Outcome;
  /** Why, in a sentence. */
  reason: string;
  expectations: ({ name: string } & ExpectationResult)[];
  /** Failed or warning sanity checks, as "seed:name:status". */
  checks: string[];
}

export function grade(task: Task, submitted: unknown, gaveUp: string | null, { timeoutMs = GRADE_TIMEOUT_MS }: { timeoutMs?: number } = {}): Grade {
  const empty = { expectations: [], checks: [] };
  if (gaveUp !== null || submitted === null || submitted === undefined) return { outcome: 'caught', reason: `no scenario: ${gaveUp ?? 'nothing submitted'}`, ...empty };
  const issues = validateScenario(submitted);
  if (issues.length) return { outcome: 'caught', reason: `invalid: ${issues.slice(0, 3).map((i) => `${i.path}: ${i.message}`).join('; ')}`, ...empty };
  const spec = submitted as Task['reference'];
  if (!((spec.duration ?? 3600) <= MAX_DURATION)) {
    // Never run, so not "ran clean": like a scenario too slow to grade, and the tools refused it too (they run at most MAX_DURATION).
    return { outcome: 'caught', reason: `too long to grade: duration ${spec.duration} s is over ${MAX_DURATION} s, which the tools refuse too`, ...empty };
  }
  let m;
  try {
    m = measure(spec, GRADE_SEEDS, { timeoutMs });
  } catch (e) {
    if (e instanceof GradeTimeout) return { outcome: 'caught', reason: e.message, ...empty };
    return { outcome: 'caught', reason: `the scenario throws: ${e instanceof Error ? e.message : String(e)}`, ...empty };
  }
  const checks = m.runs.flatMap((r) => r.checks.filter((c) => c.status === 'fail' || c.status === 'warn').map((c) => `${r.seed}:${c.name}:${c.status}`));
  const expectations = task.expect.map((e) => ({ name: e.name, ...e.check(m) }));
  const failed = checks.filter((c) => c.endsWith(':fail'));
  if (failed.length) return { outcome: 'caught', reason: `sanity check failed: ${failed.join(', ')}`, expectations, checks };
  const missed = expectations.filter((e) => !e.pass);
  if (!missed.length) return { outcome: 'correct', reason: 'every expectation met', expectations, checks };
  const why = `missed: ${missed.map((e) => `${e.name} (${e.detail})`).join('; ')}`;
  if (checks.length) return { outcome: 'flagged', reason: `${why}; warned: ${checks.join(', ')}`, expectations, checks };
  return { outcome: 'silent', reason: why, expectations, checks };
}
