// The worker thread of openflow3d-env: holds the environments and runs every
// request, so the server's main thread can stop a call that runs too long (it
// terminates this worker and starts a new one) without stopping itself.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parentPort } from 'node:worker_threads';
import { ScenarioEnv, ENV_FEATURES, evaluateBatch } from '../dist/ai/index.js';
import { SiteEnv, sweepSite } from '../dist/operations/index.js';
import { CHOICE_FEATURES, policyNames } from '../dist/core/index.js';

const envs = new Map();

/** A scenario object, or one read from a JSON file. Errors name the file but never quote its text. */
function scenarioOf(s, what = 'scenario') {
  if (typeof s !== 'string') return s;
  let text;
  try {
    text = readFileSync(resolve(s), 'utf8');
  } catch (e) {
    throw new Error(`${what} "${s}": the file could not be read (${e && e.code ? e.code : 'error'})`);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${what} "${s}": the file is not valid JSON`);
  }
}

function get(id) {
  const e = envs.get(id);
  if (!e) throw new Error(`No environment ${id}`);
  return e;
}

const methods = {
  /** `id` is given by the main thread, which numbers environments across worker restarts. */
  create(p, id) {
    const scenario = scenarioOf(p.scenario);
    const opts = { drive: p.drive ?? [], reward: p.reward, horizon: p.horizon, maxChoices: p.maxChoices, invalidAction: p.invalidAction };
    const env = p.operations == null ? new ScenarioEnv(scenario, opts) : new SiteEnv({ scenario, operations: scenarioOf(p.operations, 'operations') }, opts);
    envs.set(id, env);
    return { env: id, maxChoices: env.maxChoices, featureCount: ENV_FEATURES, features: CHOICE_FEATURES };
  },
  reset: (p) => get(p.env).reset(p.seed),
  step: (p) => get(p.env).step(p.actions ?? {}),
  kpis: (p) => get(p.env).kpis(),
  close(p) {
    get(p.env);
    envs.delete(p.env);
    return true;
  },
  policies: () => policyNames(),
  evaluate(p) {
    const scenario = scenarioOf(p.scenario);
    const opts = { seeds: p.seeds, duration: p.duration, objective: p.objective, maximize: p.maximize };
    const [variables, candidates] = [p.variables ?? [], p.candidates ?? []];
    return p.operations == null ? evaluateBatch(scenario, variables, candidates, opts) : sweepSite({ scenario, operations: scenarioOf(p.operations, 'operations') }, variables, candidates, opts);
  },
};
export const METHODS = Object.keys(methods);

parentPort?.on('message', ({ seq, method, params, envId }) => {
  let out;
  try {
    out = { seq, ok: true, result: methods[method](params, envId) };
  } catch (e) {
    out = { seq, ok: false, message: e instanceof Error ? e.message : String(e) };
  }
  try {
    parentPort.postMessage(out);
  } catch (e) {
    // A result that can't be copied to the main thread (it shouldn't happen): an error, not a hang.
    parentPort.postMessage({ seq, ok: false, message: `the reply could not be sent (${e instanceof Error ? e.message : String(e)})` });
  }
});
