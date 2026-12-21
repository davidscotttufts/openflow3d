// The worker thread of openflow3d-env: holds the environments and runs every
// request, so the server's main thread can stop a call that runs too long (it
// terminates this worker and starts a new one) without stopping itself.
import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import { resolve } from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';
import { ScenarioEnv, ENV_FEATURES, evaluateBatch } from '../dist/ai/index.js';
import { SiteEnv, sweepSite } from '../dist/operations/index.js';
import { CHOICE_FEATURES, policyNames } from '../dist/core/index.js';

const envs = new Map();

/** The most a scenario file may hold: the request-size limit (a file is no bigger than the same scenario sent inline). */
const MAX_FILE_MB = workerData?.maxFileMb ?? 32;

/**
 * A scenario object, or one read from a JSON file. Errors name the file but never quote its text.
 * Only a regular file up to MAX_FILE_MB is read: a device such as /dev/zero, a pipe or a folder is
 * refused before any byte is read (opened without blocking, so a pipe with no writer can't hold the
 * request), and at most MAX_FILE_MB + 1 bytes are ever read, even from a file that grows.
 */
function scenarioOf(s, what = 'scenario') {
  if (typeof s !== 'string') return s;
  const failed = (e) => new Error(`${what} "${s}": the file could not be read (${e && e.code ? e.code : 'error'})`);
  const max = Math.floor(MAX_FILE_MB * 1024 * 1024);
  const over = () => new Error(`${what} "${s}": the file is over this server's limit of ${MAX_FILE_MB} MB (the request-size limit; set OPENFLOW3D_ENV_MAX_REQUEST_MB to change it)`);
  let fd;
  try {
    fd = openSync(resolve(s), constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  } catch (e) {
    throw failed(e);
  }
  let text;
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) throw new Error(`${what} "${s}": not a regular file (${st.isDirectory() ? 'a folder' : 'a device, pipe or socket'}); give a .json file`);
    if (st.size > max) throw over();
    const chunks = [];
    let total = 0;
    for (;;) {
      const buf = Buffer.allocUnsafe(Math.min(1 << 20, max + 1 - total));
      const n = readSync(fd, buf, 0, buf.length, null);
      if (n === 0) break;
      chunks.push(buf.subarray(0, n));
      total += n;
      if (total > max) throw over();
    }
    text = Buffer.concat(chunks, total).toString('utf8');
  } catch (e) {
    throw e instanceof Error && e.message.startsWith(`${what} "`) ? e : failed(e);
  } finally {
    closeSync(fd);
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
