#!/usr/bin/env node
// openflow3d-env: scenarios as reinforcement-learning environments, over stdio.
//
// One JSON request per line in, one JSON reply per line out:
//   {"id": 1, "method": "create", "params": {"scenario": {...} | "path.json", "drive": ["amr"], "reward": {...}, "horizon": 3600, "maxChoices": 16}}
//   -> {"id": 1, "result": {"env": 1, "features": ["distance", ...], "maxChoices": 16, "featureCount": 4}}
//   {"id": 2, "method": "reset", "params": {"env": 1, "seed": 7}}       -> {"id": 2, "result": EnvStep}
//   {"id": 3, "method": "step",  "params": {"env": 1, "actions": {"12": 0}}} -> {"id": 3, "result": EnvStep}
//   {"id": 4, "method": "kpis",  "params": {"env": 1}}
//   {"id": 5, "method": "close", "params": {"env": 1}}
//   {"id": 6, "method": "policies"}  (registered policy names)
//   {"id": 7, "method": "evaluate", "params": {"scenario": ..., "variables": [{"name", "path", "type", "min", "max"}],
//      "candidates": [[...], ...], "seeds": [1, 2, 3], "duration": 3600, "objective": "<KPI name>", "maximize": false}}
//   -> one { values, objective, perSeed, kpis } per candidate (same seeds for all: common random numbers)
// create and evaluate also take "operations" ({...} | "path.json"), the file the scenario is run with.
// A path must name a regular file no bigger than OPENFLOW3D_ENV_MAX_REQUEST_MB: a device (/dev/zero),
// a pipe or a folder is refused before it is read.
// Errors: {"id": n, "error": {"message": "..."}}. Many environments per process.
// Requests are answered one at a time, in the order they arrive.
// The protocol is experimental and may change in a minor release.
//
// Limits, each set by an environment variable (see SECURITY.md):
//   OPENFLOW3D_ENV_MAX_ENVS        environments open at once (256)
//   OPENFLOW3D_ENV_MAX_SECONDS     wall-clock seconds per request (600); a request over it
//                                  stops the worker that holds the environments, so they close
//   OPENFLOW3D_ENV_MAX_MEMORY_MB   heap of that worker (2048)
//   OPENFLOW3D_ENV_MAX_REQUEST_MB  size of one request line, in MB of UTF-8 bytes (32)
//   OPENFLOW3D_ENV_MAX_DEPTH       nesting depth of one request (64)
import { Worker } from 'node:worker_threads';
import { readLines } from './line-reader.mjs';

// --help (or -h): the protocol in brief; without it, the process waits for requests on stdin.
if (process.argv.includes('--help') || process.argv.includes('-h')) {
  process.stdout.write(
    'openflow3d-env: scenarios as reinforcement-learning environments, over stdio\n\nUsage: openflow3d-env\n  takes no options; one JSON request per line on stdin ({"id", "method", "params"}), one JSON reply per line on stdout.\n  Methods: create, reset, step, kpis, close, policies, evaluate. Limits: the OPENFLOW3D_ENV_MAX_* variables (SECURITY.md).\n',
    () => process.exit(0),
  );
  await new Promise(() => {});
}

const limit = (name, dflt, max = Infinity, int = false) => {
  const key = `OPENFLOW3D_ENV_MAX_${name}`;
  const raw = process.env[key];
  const v = raw === undefined || raw === '' ? dflt : Number(raw);
  if (!(Number.isFinite(v) && v > 0 && v <= max && (!int || Number.isInteger(v)))) {
    process.stderr.write(`openflow3d-env: ${key} must be ${int ? 'a whole number' : 'a number'} greater than 0${max < Infinity ? ` and at most ${max}` : ''}, not "${raw}"\n`);
    process.exit(2);
  }
  return v;
};
const LIMITS = {
  envs: limit('ENVS', 256, Infinity, true),
  seconds: limit('SECONDS', 600, 2_147_483),
  memoryMb: limit('MEMORY_MB', 2048),
  requestMb: limit('REQUEST_MB', 32),
  depth: limit('DEPTH', 64, 10_000, true),
};
/** Each method's params: a key not listed (a misspelling such as "horizn") is an error, never silently ignored. */
const PARAMS = {
  create: ['scenario', 'operations', 'drive', 'reward', 'horizon', 'maxChoices', 'invalidAction'],
  reset: ['env', 'seed'],
  step: ['env', 'actions'],
  kpis: ['env'],
  close: ['env'],
  policies: [],
  evaluate: ['scenario', 'operations', 'variables', 'candidates', 'seeds', 'duration', 'objective', 'maximize'],
};
const METHODS = Object.keys(PARAMS);

// ---------------------------------------------------------------- the worker

/** Open environments (ids), numbered here so ids are never reused, even after a restart. */
const open = new Set();
let nextEnv = 0;
let worker = null;
let seq = 0;
const pending = new Map(); // seq -> { resolve }

function start() {
  const w = new Worker(new URL('./env-worker.mjs', import.meta.url), { resourceLimits: { maxOldGenerationSizeMb: LIMITS.memoryMb }, workerData: { maxFileMb: LIMITS.requestMb } });
  w.on('message', (m) => {
    const p = pending.get(m.seq);
    if (!p) return;
    pending.delete(m.seq);
    p.resolve(m);
  });
  let lastError = null;
  w.on('error', (e) => (lastError = e));
  w.on('exit', (code) => {
    if (w.stopping) return;
    // It died on its own (out of memory, say): fail what it was doing.
    if (worker === w) worker = null;
    for (const [s, p] of pending) {
      pending.delete(s);
      p.resolve({ seq: s, ok: false, died: true, message: lastError ? (lastError.message ?? String(lastError)) : `the worker exited with code ${code}` });
    }
  });
  return w;
}

/** Stop the worker (its environments go with it). */
function stop() {
  if (!worker) return;
  worker.stopping = true;
  void worker.terminate();
  worker = null;
}

/** The environments that went with a stopped worker, for the error message. */
function lost() {
  const ids = [...open];
  open.clear();
  return ids.length ? ` The environments it held (${ids.join(', ')}) were closed; create them again.` : '';
}

/** Run one request in the worker, within the wall-clock limit. */
function run(method, params, envId) {
  worker ??= start();
  const w = worker;
  const s = ++seq;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      if (!pending.has(s)) return;
      pending.delete(s);
      stop();
      resolve({
        ok: false,
        message: `${method} was stopped: it ran over this server's limit of ${LIMITS.seconds} s of wall-clock time per request (set OPENFLOW3D_ENV_MAX_SECONDS to change it). A run this slow usually takes too many steps or events: look for a very small time step (dt) over a long run or a very busy scenario, or give a shorter horizon or duration.${lost()}`,
      });
    }, LIMITS.seconds * 1000);
    pending.set(s, {
      resolve: (m) => {
        clearTimeout(timer);
        if (m.died) {
          resolve({ ok: false, message: `${method} failed: the worker stopped (${m.message})${/memory/i.test(m.message) ? ` (it may use ${LIMITS.memoryMb} MB; set OPENFLOW3D_ENV_MAX_MEMORY_MB to change it)` : ''}.${lost()}` });
        } else resolve(m);
      },
    });
    w.postMessage({ seq: s, method, params, envId });
  });
}

/** Answer one request (as { id, result } or { id, error }). */
async function handle(msg) {
  const id = typeof msg.id === 'number' || typeof msg.id === 'string' ? msg.id : null;
  const fail = (message) => ({ id, error: { message } });
  const method = typeof msg.method === 'string' && METHODS.includes(msg.method) ? msg.method : undefined;
  if (!method) return fail(`Unknown method "${msg.method}"`);
  const params = msg.params ?? {};
  if (!params || typeof params !== 'object' || Array.isArray(params)) return fail('params must be an object');
  for (const k of Object.keys(params)) {
    if (PARAMS[method].includes(k) || params[k] === undefined) continue;
    const near = PARAMS[method].find((p) => close(k, p));
    return fail(`${method}: unknown param "${k}"${near ? ` (did you mean "${near}"?)` : ''}; ${method} takes ${PARAMS[method].join(', ') || 'no params'}`);
  }
  // An environment id is the whole number create returned: "1" is not 1 (it would match nothing, so close would do nothing).
  if (PARAMS[method].includes('env') && !(typeof params.env === 'number' && Number.isInteger(params.env) && params.env > 0))
    return fail(`${method}: env must be an environment id, the whole number create returned (got ${JSON.stringify(params.env) ?? 'nothing'})`);
  if (method === 'close' && !open.has(params.env)) return fail(`No environment ${params.env}`);
  let envId;
  if (method === 'create') {
    if (open.size >= LIMITS.envs) return fail(`too many environments open (${LIMITS.envs}, set OPENFLOW3D_ENV_MAX_ENVS to change it); close some first`);
    envId = ++nextEnv;
  }
  const r = await run(method, params, envId);
  if (!r.ok) return fail(r.message);
  if (method === 'create') open.add(envId);
  if (method === 'close') open.delete(params.env);
  return { id, result: r.result };
}

// ---------------------------------------------------------------- stdio

/**
 * Nesting depth of a parsed request, counted without recursion (a request
 * nested 100 000 deep must not overflow the stack), stopping past `max`.
 */
function depthOver(v, max) {
  const stack = [[v, 1]];
  while (stack.length) {
    const [x, d] = stack.pop();
    if (d > max) return true;
    if (x && typeof x === 'object') for (const y of Array.isArray(x) ? x : Object.values(x)) if (y && typeof y === 'object') stack.push([y, d + 1]);
  }
  return false;
}

/** Whether two names are a likely typo of each other (one edit, or two in a longer word). */
function close(a, b) {
  a = a.toLowerCase();
  b = b.toLowerCase();
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  return d[a.length][b.length] <= Math.max(1, Math.floor(a.length / 3));
}

/** Where the first `__proto__` key is in a parsed request (it could reach an object's prototype), or null. Walked without recursion. */
function protoKey(v) {
  const stack = [[v, '']];
  while (stack.length) {
    const [x, at] = stack.pop();
    if (!x || typeof x !== 'object') continue;
    if (Array.isArray(x)) x.forEach((y, i) => stack.push([y, `${at}[${i}]`]));
    else
      for (const k of Object.keys(x)) {
        if (k === '__proto__') return at ? `${at}.${k}` : k;
        stack.push([x[k], at ? `${at}.${k}` : k]);
      }
  }
  return null;
}

/** The reply to a request line over the size limit (its bytes were counted, never kept). */
function tooLong(bytes) {
  const mb = bytes / 1048576;
  return { id: null, error: { message: `the request is ${mb >= 10 ? Math.round(mb) : mb.toFixed(1)} MB, over this server's limit of ${LIMITS.requestMb} MB (set OPENFLOW3D_ENV_MAX_REQUEST_MB to change it)` } };
}

/** Turn one line into a reply. Nothing a client sends stops the server. */
async function answer(line) {
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return { id: null, error: { message: 'not JSON' } };
  }
  // Any JSON value can arrive (null, a number, a list): only an object is a request.
  if (!msg || typeof msg !== 'object' || Array.isArray(msg))
    return { id: null, error: { message: `a request must be a JSON object { id, method, params } (got ${msg === null ? 'null' : Array.isArray(msg) ? 'a list' : typeof msg})` } };
  if (depthOver(msg, LIMITS.depth)) {
    const id = typeof msg.id === 'number' || typeof msg.id === 'string' ? msg.id : null;
    return { id, error: { message: `the request is nested more than ${LIMITS.depth} levels deep (a scenario needs about 10; set OPENFLOW3D_ENV_MAX_DEPTH to change it)` } };
  }
  const proto = protoKey(msg);
  if (proto) return { id: typeof msg.id === 'number' || typeof msg.id === 'string' ? msg.id : null, error: { message: `the key "__proto__" is not allowed (at ${proto})` } };
  return handle(msg);
}

function reply(obj) {
  let text;
  try {
    text = JSON.stringify(obj);
  } catch (e) {
    text = JSON.stringify({ id: obj.id ?? null, error: { message: `the reply could not be encoded (${e instanceof Error ? e.message : String(e)})` } });
  }
  process.stdout.write(`${text}\n`);
}

// Requests are answered one at a time, in order (clients read replies in order).
// Lines are read as bytes with a bounded buffer: a line over the limit (even
// hundreds of MB with no newline) is counted, not kept, and refused, so its
// size is in bytes (UTF-8), and it can never end the process.
let chain = Promise.resolve();
const queue = (work) => {
  chain = chain.then(work).then(reply, (e) => reply({ id: null, error: { message: `internal error: ${e instanceof Error ? e.message : String(e)}` } }));
};
readLines(process.stdin, {
  maxBytes: LIMITS.requestMb * 1024 * 1024,
  onLine: (line) => {
    if (line.trim()) queue(() => answer(line));
  },
  onTooLong: (bytes) => queue(() => tooLong(bytes)),
  // stdin closed: answer what has arrived, then stop the worker so the process can exit.
  onClose: () => {
    void chain.then(() => stop());
  },
});
