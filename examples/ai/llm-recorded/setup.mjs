// The run that record.mjs records and replay.mjs (and test/llm-recorded.test.ts) repeats.
//
// The example distribution centre (examples/scenarios/distribution-centre.json) for two
// simulated hours, seed 1. Its two forklifts are dispatched by a language model through a
// DecisionDriver: each time loads wait at a pickup and a forklift is free, the model is asked
// which forklift goes where, or to wait. Everything else follows the scenario's built-in rules.
//
// Decisions are sparse (about 40 an hour); a "wait" is asked again only after 30 simulated
// seconds (reaskAfter), and calls are capped in total (maxCalls) and per simulated hour.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DecisionDriver, languageModelDecider, runDecisions } from '../../../dist/ai/index.js';
import { Simulation, buildScenario } from '../../../dist/core/index.js';

export const SETTINGS = Object.freeze({
  scenario: 'examples/scenarios/distribution-centre.json',
  fleet: 'forklifts',
  seed: 1,
  hours: 2,
  reaskAfter: 30,
  maxCallsPerSimHour: 80,
  instructions: 'You dispatch the forklifts of a small distribution centre. Keep the oldest waiting loads moving and prefer the nearer free forklift. Answer with the JSON object only.',
});

/** The default cap on model calls for the whole run (retries included). */
export const DEFAULT_MAX_CALLS = 120;

const here = (f) => new URL(f, import.meta.url);
export const CACHE_FILE = here('cache.json');
export const RUN_FILE = here('run.json');

/**
 * Run the example once.
 * `halt`, when given, is asked after each decision: an error it returns is thrown, ending the run
 * (record.mjs stops this way on the first request the API refuses for good).
 * @param {{ model: { name: string, complete(prompt: string): string | Promise<string> }, cache?: Record<string, string>, offline?: boolean, maxCalls?: number, retries?: number, timeoutMs?: number, halt?: () => Error | null | undefined }} opts
 */
export async function runExample(opts) {
  const spec = JSON.parse(readFileSync(here('../../scenarios/distribution-centre.json'), 'utf8'));
  const sim = new Simulation({ seed: SETTINGS.seed, dt: spec.dt });
  const driver = new DecisionDriver(sim, { reaskAfter: SETTINGS.reaskAfter });
  const built = buildScenario(sim, spec, { policy: (kind, id) => (kind === 'fleet' && id === SETTINGS.fleet ? driver.fleet() : undefined) });
  const llm = languageModelDecider({
    model: opts.model,
    instructions: SETTINGS.instructions,
    maxCalls: opts.maxCalls ?? DEFAULT_MAX_CALLS,
    maxCallsPerSimHour: SETTINGS.maxCallsPerSimHour,
    ...(opts.cache ? { cache: opts.cache } : {}),
    ...(opts.offline ? { offline: true } : {}),
    ...(opts.retries !== undefined ? { retries: opts.retries } : {}),
    ...(opts.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}),
  });
  let decisions = 0;
  const seconds = SETTINGS.hours * 3600;
  await runDecisions(
    driver,
    async (req) => {
      decisions++;
      const answer = await llm.decide(req);
      const stop = opts.halt?.();
      if (stop) throw stop;
      return answer;
    },
    seconds,
  );
  const kpis = Object.fromEntries(built.kpis.map((k) => [k.name, k.value(sim)]));
  const metricsDigest = createHash('sha256').update(JSON.stringify(sim.metrics.snapshot())).digest('hex');
  return { kpis, metricsDigest, decisions, stats: { ...llm.stats }, cache: llm.cache, seconds };
}

/** What a replay must repeat exactly. */
export function sameRun(recorded, replayed) {
  const problems = [];
  for (const [name, value] of Object.entries(recorded.kpis)) if (!Object.is(replayed.kpis[name], value)) problems.push(`KPI "${name}": recorded ${value}, replayed ${replayed.kpis[name]}`);
  for (const name of Object.keys(replayed.kpis)) if (!(name in recorded.kpis)) problems.push(`KPI "${name}" is not in the recording`);
  if (recorded.metricsDigest !== replayed.metricsDigest) problems.push('the metrics differ (metricsDigest)');
  if (recorded.decisions !== replayed.decisions) problems.push(`decisions: recorded ${recorded.decisions}, replayed ${replayed.decisions}`);
  if (recorded.stats.fallbacks !== replayed.stats.fallbacks) problems.push(`fallbacks to the built-in rule: recorded ${recorded.stats.fallbacks}, replayed ${replayed.stats.fallbacks}`);
  if (recorded.stats.invalid !== replayed.stats.invalid) problems.push(`unusable answers: recorded ${recorded.stats.invalid}, replayed ${replayed.stats.invalid}`);
  if (replayed.stats.calls !== 0) problems.push(`the replay made ${replayed.stats.calls} model calls`);
  return problems;
}

/** A model for replays: it counts any call (\`calls\`) and throws, so a call can never answer. */
export function noModel(name) {
  const model = {
    name,
    calls: 0,
    complete() {
      model.calls++;
      throw new Error('a replay must not call the model');
    },
  };
  return model;
}

/**
 * A deterministic local stand-in for a real model (`record.mjs --fake`): no network, no key.
 * It sends the free forklift nearest the pickup whose load has waited longest, and waits when
 * every pickup's oldest load has waited under 5 s, so recordings with it hold both answers.
 */
export function fakeModel() {
  return {
    name: 'local/fake-dispatcher-1',
    complete(prompt) {
      const pickups = JSON.parse(/^Pickups: (.*)$/m.exec(prompt)[1]);
      const vehicles = JSON.parse(/^Free vehicles[^:]*: (.*)$/m.exec(prompt)[1]);
      const oldest = [...pickups].sort((a, b) => b.oldestWait - a.oldestWait || (a.id < b.id ? -1 : 1))[0];
      if (oldest.oldestWait < 5 && pickups.length === 1 && vehicles.length > 1) return 'Nothing urgent yet. {"wait": true}';
      const reach = vehicles.filter((v) => v.distance[oldest.id] !== undefined);
      if (!reach.length) return '{"wait": true}';
      const v = reach.sort((a, b) => a.distance[oldest.id] - b.distance[oldest.id] || a.index - b.index)[0];
      return `Send the nearest forklift. {"pickup": ${JSON.stringify(oldest.id)}, "vehicle": ${v.index}}`;
    },
  };
}
