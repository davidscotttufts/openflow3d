// `openflow3d batch <jobs.json>`: run a list of jobs, each a scenario (with its
// operations file, if any) over a list of seeds, on a pool of worker threads,
// and write the results as JSON and CSV to a folder. Made for a container that
// mounts a folder (see the Dockerfile and docs/studio.md), but runs anywhere.
//
// The results do not depend on --parallel or on the order the runs finish in:
// every run is one scenario and one seed, and they are put back in job and seed order.
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { SCENARIO_LIMITS, VERSION, pairResults, summarizeResults } from '../dist/core/index.js';
import { ToolPool } from './mcp-pool.mjs';

/** Limits of one jobs file. */
export const BATCH_LIMITS = Object.freeze({
  /** Jobs in one file. */
  jobs: 200,
  /** Seeds in one job. */
  seeds: 1000,
  /** Runs in all (jobs × seeds). */
  runs: 20_000,
  /** Size of the jobs file and of each scenario or operations file it names, bytes. */
  fileBytes: 32 * 1024 * 1024,
  /** Worker threads at most (--parallel). */
  parallel: 64,
});

const JOB_KEYS = ['name', 'scenario', 'operations', 'seeds', 'duration', 'warmup', 'streams', 'baseline'];
const NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const WORKER = new URL('./jobs-worker.mjs', import.meta.url);

/** A default worker count: the CPUs less one, from 1 to 8. */
export const defaultParallel = () => Math.max(1, Math.min(8, availableParallelism() - 1));

/** "1-10", "5" (1 to 5), "1,4,9", or a list of whole numbers -> distinct seeds. `at` names the field in errors. */
export function seedsOf(v, at) {
  let out;
  if (Array.isArray(v)) out = v;
  else if (typeof v === 'number') out = [v];
  else if (typeof v === 'string') {
    const s = v.trim();
    if (/^\d+$/.test(s)) {
      if (Number(s) > BATCH_LIMITS.seeds) throw new Error(`${at}: at most ${BATCH_LIMITS.seeds} seeds in one job, not ${s}`);
      out = Array.from({ length: Number(s) }, (_, i) => i + 1);
    }
    else if (/^\d+-\d+$/.test(s)) {
      const [a, b] = s.split('-').map(Number);
      if (b < a) throw new Error(`${at}: the range "${s}" runs backwards; write the smaller seed first`);
      if (b - a + 1 > BATCH_LIMITS.seeds) throw new Error(`${at}: at most ${BATCH_LIMITS.seeds} seeds in one job, not ${b - a + 1}`);
      out = Array.from({ length: b - a + 1 }, (_, i) => a + i);
    } else if (/^\d+(\s*,\s*\d+)+$/.test(s)) out = s.split(',').map((x) => Number(x.trim()));
  }
  if (!out) throw new Error(`${at} must be a count ("10"), a range ("1-10"), a list ("1,2,3") or a list of whole numbers, not ${JSON.stringify(v)}`);
  if (!out.length) throw new Error(`${at}: give at least one seed`);
  if (out.length > BATCH_LIMITS.seeds) throw new Error(`${at}: at most ${BATCH_LIMITS.seeds} seeds in one job, not ${out.length}`);
  for (const s of out) if (!Number.isSafeInteger(s) || s < 0 || s > SCENARIO_LIMITS.maxSeed) throw new Error(`${at}: each seed must be a whole number from 0 to ${SCENARIO_LIMITS.maxSeed}, not ${JSON.stringify(s)}`);
  const dup = out.find((s, i) => out.indexOf(s) !== i);
  if (dup !== undefined) throw new Error(`${at}: seed ${dup} is given twice; replications need distinct seeds`);
  return out;
}

function readJson(file, what) {
  let st;
  try {
    st = statSync(file);
  } catch (e) {
    throw new Error(`${what}: ${e.code === 'ENOENT' ? `${file}: no such file` : e.message}`);
  }
  if (!st.isFile()) throw new Error(`${what}: ${file} is not a file`);
  if (st.size > BATCH_LIMITS.fileBytes) throw new Error(`${what}: ${file} is ${st.size} bytes; at most ${BATCH_LIMITS.fileBytes}`);
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    throw new Error(`${what}: ${file} is not valid JSON (${e.message})`);
  }
}

const number = (v, at, { min = 0, max = SCENARIO_LIMITS.maxDuration, positive = false } = {}) => {
  if (v === undefined) return undefined;
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max || (positive && v === 0)) throw new Error(`${at} must be a number ${positive ? 'above' : 'from'} ${min}${max === SCENARIO_LIMITS.maxDuration ? ` to ${max} s (30 days)` : ` to ${max}`}, not ${JSON.stringify(v)}`);
  return v;
};

/**
 * Read and check a jobs file: `{ "jobs": [{ name, scenario, operations?, seeds?, duration?, warmup?, streams?, baseline? }] }`.
 * File names are relative to the jobs file. Every problem is found before any run. Returns the jobs with their files read.
 */
export function readJobs(jobsFile) {
  const doc = readJson(jobsFile, 'jobs file');
  const base = dirname(resolve(jobsFile));
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new Error(`${jobsFile}: must be a JSON object { "jobs": [...] }`);
  for (const k of Object.keys(doc)) if (k !== 'jobs' && k !== '$schema' && k !== 'description') throw new Error(`${jobsFile}: unknown key "${k}" (a jobs file has "jobs", and may have "description")`);
  if (!Array.isArray(doc.jobs) || !doc.jobs.length) throw new Error(`${jobsFile}: "jobs" must be a list of one or more jobs`);
  if (doc.jobs.length > BATCH_LIMITS.jobs) throw new Error(`${jobsFile}: at most ${BATCH_LIMITS.jobs} jobs, not ${doc.jobs.length}`);
  const names = new Set();
  const cache = new Map();
  const load = (rel, at) => {
    if (typeof rel !== 'string' || !rel) throw new Error(`${at} must be a file name (relative to the jobs file), not ${JSON.stringify(rel)}`);
    const file = isAbsolute(rel) ? rel : resolve(base, rel);
    if (!cache.has(file)) cache.set(file, readJson(file, at));
    return { file, value: cache.get(file) };
  };
  const jobs = doc.jobs.map((j, i) => {
    const at = `jobs[${i}]`;
    if (!j || typeof j !== 'object' || Array.isArray(j)) throw new Error(`${at} must be an object { name, scenario, seeds, ... }`);
    for (const k of Object.keys(j)) if (!JOB_KEYS.includes(k)) throw new Error(`${at}: unknown key "${k}" (a job may have ${JOB_KEYS.join(', ')})`);
    if (typeof j.name !== 'string' || !NAME.test(j.name)) throw new Error(`${at}.name must be 1 to 64 letters, digits, ".", "-" or "_" (it names the job in the results), not ${JSON.stringify(j.name)}`);
    if (names.has(j.name)) throw new Error(`${at}.name: two jobs are called "${j.name}"`);
    names.add(j.name);
    const scenario = load(j.scenario, `${at}.scenario`);
    const operations = j.operations === undefined ? undefined : load(j.operations, `${at}.operations`);
    const seeds = seedsOf(j.seeds ?? (typeof scenario.value?.seed === 'number' ? [scenario.value.seed] : [1]), `${at}.seeds`);
    const duration = number(j.duration, `${at}.duration`, { positive: true });
    const warmup = number(j.warmup, `${at}.warmup`) ?? 0;
    const d = duration ?? scenario.value?.duration ?? 3600;
    if (warmup >= d) throw new Error(`${at}.warmup (${warmup} s) must be less than the duration (${d} s)`);
    if (j.streams !== undefined && j.streams !== 'shared' && j.streams !== 'separate') throw new Error(`${at}.streams must be "shared" or "separate", not ${JSON.stringify(j.streams)}`);
    return { name: j.name, scenarioFile: scenario.file, scenario: scenario.value, ...(operations && { operationsFile: operations.file, operations: operations.value }), seeds, duration, warmup, streams: j.streams, baseline: j.baseline };
  });
  for (const [i, j] of jobs.entries()) {
    if (j.baseline === undefined) continue;
    const at = `jobs[${i}].baseline`;
    const b = jobs.find((x) => x.name === j.baseline);
    if (typeof j.baseline !== 'string' || !b) throw new Error(`${at}: no job is called ${JSON.stringify(j.baseline)} (jobs: ${jobs.map((x) => x.name).join(', ')})`);
    if (b === j) throw new Error(`${at}: a job can not be its own baseline`);
    if (b.seeds.join() !== j.seeds.join()) throw new Error(`${at}: "${j.name}" and its baseline "${b.name}" must have the same seeds, so that runs pair up by seed`);
  }
  const runs = jobs.reduce((n, j) => n + j.seeds.length, 0);
  if (runs > BATCH_LIMITS.runs) throw new Error(`${jobsFile}: ${runs} runs in all; at most ${BATCH_LIMITS.runs}`);
  return jobs;
}

const csvCell = (v) => {
  const s = v === null || v === undefined ? '' : typeof v === 'number' ? (Number.isFinite(v) ? String(v) : '') : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const csv = (rows) => `${rows.map((r) => r.map(csvCell).join(',')).join('\n')}\n`;
const finite = (v) => (Number.isFinite(v) ? v : null);
/** As the CLI prints figures: two decimals below 10, else whole numbers. */
const fmt = (v) => (v === null || !Number.isFinite(v) ? '—' : Math.abs(v) < 10 && v % 1 !== 0 ? v.toFixed(2) : Math.round(v).toLocaleString('en-US'));

/**
 * Run the jobs (from `readJobs`) on `parallel` worker threads. Resolves with the
 * results: per job, every run's KPIs by seed, each KPI's summary (mean and 95%
 * interval), and, for a job with a baseline, the paired differences from it.
 * `onRun(done, total)` is told as runs finish.
 */
export async function runJobs(jobs, { parallel = defaultParallel(), timeoutMs = 0, onRun } = {}) {
  if (!Number.isInteger(parallel) || parallel < 1 || parallel > BATCH_LIMITS.parallel) throw new RangeError(`parallel must be a whole number from 1 to ${BATCH_LIMITS.parallel}, not ${parallel}`);
  const pool = new ToolPool(parallel, WORKER, { timeoutMs });
  const total = jobs.reduce((n, j) => n + j.seeds.length, 0);
  let done = 0;
  try {
    const runs = await Promise.all(
      jobs.map((j) =>
        Promise.all(
          j.seeds.map(async (seed) => {
            const r = await pool.run('replication', { scenario: j.scenario, operations: j.operations, seed, duration: j.duration, warmup: j.warmup, streams: j.streams });
            onRun?.(++done, total);
            if (!r.ok) throw new Error(`job "${j.name}", seed ${seed}: ${r.timedOut ? `stopped: ${r.message}` : r.message}`);
            return r.out;
          }),
        ),
      ),
    );
    const byName = new Map(jobs.map((j, i) => [j.name, runs[i]]));
    return {
      engine: VERSION,
      jobs: jobs.map((j, i) => ({
        name: j.name,
        scenario: basename(j.scenarioFile),
        ...(j.operationsFile && { operations: basename(j.operationsFile) }),
        seeds: j.seeds,
        duration: j.duration ?? j.scenario.duration ?? 3600,
        warmup: j.warmup,
        streams: j.streams ?? j.scenario.streams ?? 'separate',
        runs: runs[i].map((r) => ({ seed: r.seed, kpis: Object.fromEntries(r.kpis.map((k) => [k.name, finite(k.value)])) })),
        summary: summarizeResults(runs[i]).map(({ kpi, summary: s }) => ({ kpi, n: s.n, mean: finite(s.mean), sd: finite(s.sd), half: finite(s.half), low: finite(s.low), high: finite(s.high) })),
        ...(j.baseline !== undefined && {
          baseline: j.baseline,
          differences: pairResults(byName.get(j.baseline), runs[i]).map((d) => ({ kpi: d.kpi, base: finite(d.base.mean), variant: finite(d.variant.mean), diff: finite(d.diff.mean), half: finite(d.diff.half), relative: finite(d.relative), significant: d.significant })),
        }),
      })),
    };
  } finally {
    pool.close();
  }
}

/** Write results.json, runs.csv, summary.csv and (when a job has a baseline) differences.csv into `out`. Returns the files written. */
export function writeResults(results, out) {
  mkdirSync(out, { recursive: true });
  const files = { 'results.json': `${JSON.stringify(results, null, 2)}\n` };
  files['runs.csv'] = csv([['job', 'seed', 'kpi', 'value'], ...results.jobs.flatMap((j) => j.runs.flatMap((r) => Object.entries(r.kpis).map(([k, v]) => [j.name, r.seed, k, v])))]);
  files['summary.csv'] = csv([['job', 'kpi', 'n', 'mean', 'sd', 'half_width_95', 'low', 'high'], ...results.jobs.flatMap((j) => j.summary.map((s) => [j.name, s.kpi, s.n, s.mean, s.sd, s.half, s.low, s.high]))]);
  if (results.jobs.some((j) => j.differences))
    files['differences.csv'] = csv([
      ['job', 'baseline', 'kpi', 'baseline_mean', 'job_mean', 'difference', 'half_width_95', 'relative', 'significant'],
      ...results.jobs.filter((j) => j.differences).flatMap((j) => j.differences.map((d) => [j.name, j.baseline, d.kpi, d.base, d.variant, d.diff, d.half, d.relative, d.significant])),
    ]);
  for (const [name, text] of Object.entries(files)) writeFileSync(join(out, name), text);
  return Object.keys(files).map((f) => join(out, f));
}

/** The command: `openflow3d batch <jobs.json> [-o folder] [--parallel n] [--json]` (flags already checked by the CLI). */
export async function batchCommand({ files, flags, fail }) {
  const syntax = 'batch <jobs.json> [-o results-folder] [--parallel n] [--json]';
  if (files.length !== 1) fail(`openflow3d batch: give one jobs file${files.length ? `, not ${files.length}` : ''}. Usage: openflow3d ${syntax} (see openflow3d --help)`);
  let parallel;
  if (flags.parallel !== undefined) {
    if (!/^\d+$/.test(flags.parallel) || Number(flags.parallel) < 1 || Number(flags.parallel) > BATCH_LIMITS.parallel) fail(`--parallel must be a whole number from 1 to ${BATCH_LIMITS.parallel}, not "${flags.parallel}"`);
    parallel = Number(flags.parallel);
  }
  let jobs;
  try {
    jobs = readJobs(files[0]);
  } catch (e) {
    fail(e.message);
  }
  const out = resolve(flags.out ?? join(dirname(resolve(files[0])), 'results'));
  if (existsSync(out) && !statSync(out).isDirectory()) fail(`-o ${flags.out}: not a folder`);
  // An output folder that is a scenario's own file would be odd; one that holds them is fine (files are named results.json and so on).
  const inputs = new Set(jobs.flatMap((j) => [j.scenarioFile, j.operationsFile].filter(Boolean).map((f) => realpathSync(f))));
  for (const f of ['results.json', 'runs.csv', 'summary.csv', 'differences.csv']) if (existsSync(join(out, f)) && inputs.has(realpathSync(join(out, f)))) fail(`-o ${out}: ${f} there is one of the jobs' input files; write the results to another folder`);
  const total = jobs.reduce((n, j) => n + j.seeds.length, 0);
  const t0 = performance.now();
  const results = await runJobs(jobs, { parallel, onRun: flags.json ? undefined : (d, n) => d === n && process.stderr.write(`${n} runs done\n`) });
  const written = writeResults(results, out);
  if (flags.json) {
    process.stdout.write(`${JSON.stringify(results, null, 2)}\n`);
    return;
  }
  console.log(`${jobs.length} job${jobs.length === 1 ? '' : 's'}, ${total} run${total === 1 ? '' : 's'} in ${((performance.now() - t0) / 1000).toFixed(1)} s on ${parallel ?? defaultParallel()} worker${(parallel ?? defaultParallel()) === 1 ? '' : 's'}`);
  for (const j of results.jobs) {
    console.log(`\n${j.name} (${j.scenario}${j.operations ? ` + ${j.operations}` : ''}; ${j.seeds.length} seed${j.seeds.length === 1 ? '' : 's'})`);
    const w = Math.max(4, ...j.summary.map((s) => s.kpi.length));
    for (const s of j.summary) console.log(`  ${s.kpi.padEnd(w)}  ${fmt(s.mean)}${s.half === null ? '' : ` ± ${fmt(s.half)}`}`);
  }
  console.log(`\nResults → ${written.join(', ')}`);
}
