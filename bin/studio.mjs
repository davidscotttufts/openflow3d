// `openflow3d studio [folder]`: a local web app over one folder of scenario and
// operations files. It lists them, opens a scenario in the layout editor
// (openflow3d-editor.js), runs it (KPIs, checks, the resources' states as a Gantt
// chart), shows it in the 3D view with its heat maps (the page `openflow3d build`
// makes), runs replications and comparisons on a pool of worker threads, and
// saves edits back to the file, keeping the old one as <file>.bak.
// Node standard library only (node:http); see docs/studio.md.
//
// Security (it reads and writes files): it listens on 127.0.0.1 unless told
// otherwise; every /api/ call needs the session's token (a random 256-bit
// value, given to the page in the URL's #fragment, never in a request line) in
// the x-studio-token header; a request with a foreign Origin, a cross-site
// Sec-Fetch-Site or a Host that is not this server (DNS rebinding) is refused;
// writes need a JSON content type (so a plain form post can't make one); bodies,
// files, listings, seeds and runs at once are capped; and a path must stay in
// the folder: no "..", no absolute paths, and no symbolic link that leads out.
// Pages get a strict Content-Security-Policy (scripts only from this server, no
// other network).
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { closeSync, constants, existsSync, fsyncSync, lstatSync, openSync, readFileSync, readdirSync, realpathSync, renameSync, statSync, unlinkSync, writeSync } from 'node:fs';
import { createServer } from 'node:http';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pairResults, summarizeResults, validateScenario } from '../dist/core/index.js';
import { validateOperations } from '../dist/operations/validate.js';
// Stacker cranes, cube-grid storage and tugger trains (experimental), as `openflow3d run` has them.
import '../dist/equipment-extra/index.js';
import { BATCH_LIMITS, defaultParallel, seedsOf } from './batch.mjs';
import { buildScenePage } from './build-scene.mjs';
import { ToolPool } from './mcp-pool.mjs';

const here = dirname(fileURLToPath(import.meta.url));

/** Defaults; each can be changed with an option of `startStudio`. */
export const STUDIO_DEFAULTS = Object.freeze({
  host: '127.0.0.1',
  /** 0: a free port chosen by the system. */
  port: 0,
  /** Largest request body, bytes. */
  maxBodyBytes: 8 * 1024 * 1024,
  /** Largest file it reads, lists or writes, bytes. */
  maxFileBytes: 8 * 1024 * 1024,
  /** Files listed at most, and folder depth searched. */
  maxFiles: 500,
  maxDepth: 4,
  /** Seeds in one replications or comparison call. */
  maxSeeds: 200,
  /** Variants in one comparison. */
  maxVariants: 8,
  /** Runs waiting or working at once, over every call. */
  maxRuns: 2000,
  /** Worker threads. */
  parallel: defaultParallel(),
  /** Wall-clock limit of one run, ms (0: none). */
  runTimeoutMs: 10 * 60 * 1000,
  /** 3D view pages kept, and for how long, ms. */
  maxViews: 8,
  viewTtlMs: 30 * 60 * 1000,
});

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };
/** The page's own files and the two library scripts it loads, by URL path. Nothing else is served from disk but the folder's .json files through the API. */
const STATIC = {
  '/': join(here, 'studio/index.html'),
  '/index.html': join(here, 'studio/index.html'),
  '/studio.js': join(here, 'studio/studio.js'),
  '/studio.css': join(here, 'studio/studio.css'),
  '/lib/openflow3d.js': join(here, '../dist/standalone/openflow3d.js'),
  '/lib/openflow3d-editor.js': join(here, '../dist/standalone/openflow3d-editor.js'),
};
/** The studio's pages: scripts and connections only to this server; inline styles (the editor and the 3D view set them). */
export const STUDIO_CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "connect-src 'self'",
  "frame-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const bad = (message) => new HttpError(400, message);

const isLoopback = (h) => h === '127.0.0.1' || h === 'localhost' || h === '::1' || h === '[::1]' || /^127\.\d+\.\d+\.\d+$/.test(h);

/** What kind of file a parsed JSON value is: a scenario, an operations file, or neither (null). */
export function kindOf(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  if (v.operations === 1) return 'operations';
  if (Array.isArray(v.nodes)) return 'scenario';
  return null;
}

/**
 * A path inside `root` (a real path) from a relative name the page sent, or an
 * HttpError. Refused: anything but a relative POSIX path of .json file names
 * ("a/b.json"), "." or ".." parts, NUL, back-slashes, a folder on the way that
 * is (or leads through) a link out of the folder, and a file that is a link out
 * of it. For writing, a link of any kind is refused (saving would replace the
 * link with a file, or write somewhere else).
 */
export function insidePath(root, name, { write = false } = {}) {
  if (typeof name !== 'string' || !name || name.length > 512) throw bad('path must be a file name relative to the folder');
  if (name.includes('\0') || name.includes('\\') || name.startsWith('/') || /^[A-Za-z]:/.test(name)) throw new HttpError(403, `path "${name}": only names relative to the folder, with forward slashes`);
  const parts = name.split('/');
  if (parts.some((p) => p === '..' || p === '.' || p === '')) throw new HttpError(403, `path "${name}": ".", ".." and empty parts are not allowed`);
  if (!/\.json$/i.test(name)) throw new HttpError(403, `path "${name}": only .json files`);
  const full = join(root, ...parts);
  let parent;
  try {
    parent = realpathSync(dirname(full));
  } catch {
    throw new HttpError(404, `path "${name}": the folder ${dirname(name)} does not exist`);
  }
  if (parent !== root && !parent.startsWith(root + sep)) throw new HttpError(403, `path "${name}": a folder on the way is a link out of the studio's folder`);
  let st = null;
  try {
    st = lstatSync(full);
  } catch {
    /* a new file */
  }
  if (st?.isSymbolicLink()) {
    if (write) throw new HttpError(403, `path "${name}" is a symbolic link; the studio does not write through links`);
    let real;
    try {
      real = realpathSync(full);
    } catch {
      throw new HttpError(404, `path "${name}": a link to nothing`);
    }
    if (!real.startsWith(root + sep)) throw new HttpError(403, `path "${name}" is a link out of the studio's folder`);
    st = statSync(real);
  }
  if (st && !st.isFile()) throw new HttpError(403, `path "${name}" is not a file`);
  return { full: join(parent, basename(full)), exists: !!st, size: st?.size ?? 0 };
}

/** Write a file by writing a new one beside it and renaming it over the old: a crash leaves the old file or the new, never half of one, and a link planted at the name is replaced, not followed. */
function writeAtomic(full, text) {
  const tmp = join(dirname(full), `.${basename(full)}.${randomBytes(6).toString('hex')}.tmp`);
  // O_EXCL: never opens an existing file or a link someone placed at the temporary name.
  const fd = openSync(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o644);
  try {
    writeSync(fd, text);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  try {
    renameSync(tmp, full);
  } catch (e) {
    try {
      unlinkSync(tmp);
    } catch {
      /* gone */
    }
    throw e;
  }
}

/**
 * Start the studio over `folder`. Resolves when it listens, with its `url` (the
 * page, with the session token in its #fragment), `origin`, `token`, `port`,
 * `folder` and `close()`. Options as STUDIO_DEFAULTS, plus `token` (default: a
 * new random one) and `log` (a function for one-line notes).
 */
export async function startStudio(options = {}) {
  const { folder = '.', token: givenToken, log: givenLog, ...rest } = options;
  for (const k of Object.keys(rest)) if (!(k in STUDIO_DEFAULTS)) throw new RangeError(`startStudio: unknown option "${k}"`);
  const o = { ...STUDIO_DEFAULTS, ...rest };
  for (const k of ['maxBodyBytes', 'maxFileBytes', 'maxFiles', 'maxDepth', 'maxSeeds', 'maxVariants', 'maxRuns', 'parallel', 'maxViews', 'viewTtlMs'])
    if (!Number.isInteger(o[k]) || o[k] < 1) throw new RangeError(`startStudio: ${k} must be a whole number >= 1, got ${o[k]}`);
  if (o.parallel > BATCH_LIMITS.parallel) throw new RangeError(`startStudio: parallel must be at most ${BATCH_LIMITS.parallel}, got ${o.parallel}`);
  if (!Number.isInteger(o.runTimeoutMs) || o.runTimeoutMs < 0 || o.runTimeoutMs > 2_147_483_647) throw new RangeError(`startStudio: runTimeoutMs must be 0 (none) to 2147483647, got ${o.runTimeoutMs}`);
  if (!Number.isInteger(o.port) || o.port < 0 || o.port > 65535) throw new RangeError(`startStudio: port must be a whole number from 0 to 65535, got ${o.port}`);
  if (typeof o.host !== 'string' || !/^[A-Za-z0-9.:[\]-]{1,253}$/.test(o.host)) throw new RangeError(`startStudio: host must be a host name or address, got ${JSON.stringify(o.host)}`);
  const token = givenToken ?? randomBytes(32).toString('base64url');
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{32,256}$/.test(token)) throw new RangeError('startStudio: token must be 32 to 256 letters, digits, "-" or "_"');
  const log = typeof givenLog === 'function' ? givenLog : () => {};
  let root;
  try {
    root = realpathSync(resolve(folder));
  } catch {
    throw new Error(`studio: ${folder}: no such folder`);
  }
  if (!statSync(root).isDirectory()) throw new Error(`studio: ${folder} is not a folder`);
  for (const f of Object.values(STATIC)) if (!existsSync(f)) throw new Error(`studio: ${relative(join(here, '..'), f)} is missing${f.includes('dist') ? ': run npm run build' : ''}`);

  const tokenDigest = createHash('sha256').update(token).digest();
  const tokenOk = (sent) => typeof sent === 'string' && sent.length > 0 && timingSafeEqual(createHash('sha256').update(sent).digest(), tokenDigest);
  const pool = new ToolPool(o.parallel, new URL('./jobs-worker.mjs', import.meta.url), { timeoutMs: o.runTimeoutMs });
  let running = 0;
  /** 3D view pages by id: { html, csp, made }. */
  const views = new Map();

  const server = createServer();
  await new Promise((ok, no) => {
    server.once('error', no);
    server.listen(o.port, o.host, () => {
      server.off('error', no);
      ok();
    });
  });
  const port = server.address().port;
  const hostForUrl = o.host.includes(':') && !o.host.startsWith('[') ? `[${o.host}]` : o.host;
  const origin = `http://${hostForUrl}:${port}`;
  // The Host names this server answers to: what it listens on, and the loopback names when it listens on loopback.
  const hosts = new Set([`${hostForUrl}:${port}`.toLowerCase()]);
  if (isLoopback(o.host)) for (const h of ['127.0.0.1', 'localhost', '[::1]']) hosts.add(`${h}:${port}`);
  const origins = new Set([...hosts].map((h) => `http://${h}`));

  const headers = (type, extra = {}) => ({
    'content-type': type,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'cross-origin-opener-policy': 'same-origin',
    'cross-origin-resource-policy': 'same-origin',
    'x-frame-options': 'DENY',
    'content-security-policy': STUDIO_CSP,
    ...extra,
  });
  const json = (res, status, body) => {
    res.writeHead(status, headers('application/json; charset=utf-8'));
    res.end(JSON.stringify(body));
  };

  const readBody = (req) =>
    new Promise((ok, no) => {
      const declared = Number(req.headers['content-length']);
      if (Number.isFinite(declared) && declared > o.maxBodyBytes) return no(new HttpError(413, `the request is ${declared} bytes; at most ${o.maxBodyBytes}`));
      const chunks = [];
      let size = 0;
      let over = false;
      req.on('data', (c) => {
        if (over) return;
        size += c.length;
        if (size > o.maxBodyBytes) {
          over = true;
          chunks.length = 0;
          no(new HttpError(413, `the request is over ${o.maxBodyBytes} bytes`));
          req.resume();
          return;
        }
        chunks.push(c);
      });
      req.on('end', () => {
        if (over) return;
        const text = Buffer.concat(chunks).toString('utf8');
        try {
          ok(text ? JSON.parse(text) : {});
        } catch (e) {
          no(bad(`the request body is not valid JSON (${e.message})`));
        }
      });
      req.on('error', no);
    });

  /** Read a .json file in the folder: its text and parsed value. */
  const readInside = (name) => {
    const p = insidePath(root, name);
    if (!p.exists) throw new HttpError(404, `${name}: no such file`);
    if (p.size > o.maxFileBytes) throw new HttpError(413, `${name} is ${p.size} bytes; the studio opens files up to ${o.maxFileBytes}`);
    const text = readFileSync(p.full, 'utf8');
    let value;
    try {
      value = JSON.parse(text);
    } catch (e) {
      throw bad(`${name} is not valid JSON (${e.message})`);
    }
    return { text, value };
  };

  /** The scenario and operations of a request: inline (`scenario`, `operations`) or by file (`path`, `operationsPath`). */
  const inputs = (b, at = '') => {
    if (!b || typeof b !== 'object' || Array.isArray(b)) throw bad(`${at || 'the request'} must be an object`);
    if ((b.scenario === undefined) === (b.path === undefined)) throw bad(`${at}give "scenario" (an object) or "path" (a file in the folder), one of them`);
    const scenario = b.path !== undefined ? readInside(b.path).value : b.scenario;
    if (!scenario || typeof scenario !== 'object' || Array.isArray(scenario)) throw bad(`${at}the scenario must be a JSON object`);
    if (b.operations !== undefined && b.operationsPath !== undefined) throw bad(`${at}give "operations" or "operationsPath", not both`);
    const operations = b.operationsPath !== undefined && b.operationsPath !== null ? readInside(b.operationsPath).value : (b.operations ?? undefined);
    return { scenario, operations };
  };
  const optNumber = (v, name, { min = 0, positive = false } = {}) => {
    if (v === undefined || v === null) return undefined;
    if (typeof v !== 'number' || !Number.isFinite(v) || v < min || (positive && v === 0)) throw bad(`${name} must be a number ${positive ? '> 0' : `>= ${min}`}, not ${JSON.stringify(v)}`);
    return v;
  };
  const optSeed = (v) => {
    if (v === undefined || v === null) return undefined;
    if (!Number.isSafeInteger(v) || v < 0) throw bad(`seed must be a whole number >= 0, not ${JSON.stringify(v)}`);
    return v;
  };
  const seedList = (v) => {
    try {
      const s = seedsOf(v ?? '1-10', 'seeds');
      if (s.length > o.maxSeeds) throw new Error(`seeds: at most ${o.maxSeeds} in one call, not ${s.length}`);
      return s;
    } catch (e) {
      throw bad(e.message);
    }
  };

  /** Run jobs on the pool, refusing when too many are waiting already. */
  const runAll = async (list) => {
    if (running + list.length > o.maxRuns) throw new HttpError(503, `busy: ${running} runs are waiting or working; at most ${o.maxRuns}. Try again when they finish`);
    running += list.length;
    try {
      return await Promise.all(
        list.map(async ([name, args]) => {
          const r = await pool.run(name, args);
          if (!r.ok) throw r.timedOut ? new HttpError(504, `a run was stopped after ${o.runTimeoutMs / 1000} s`) : bad(r.message);
          return r.out;
        }),
      );
    } finally {
      running -= list.length;
    }
  };

  const listFiles = () => {
    const out = [];
    let more = false;
    const walk = (dir, rel, depth) => {
      let entries;
      try {
        entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      } catch {
        return;
      }
      for (const e of entries) {
        if (out.length >= o.maxFiles) {
          more = true;
          return;
        }
        if (e.name.startsWith('.') || e.name === 'node_modules') continue;
        const name = rel ? `${rel}/${e.name}` : e.name;
        const full = join(dir, e.name);
        let isDir = e.isDirectory();
        let isFile = e.isFile();
        if (e.isSymbolicLink()) {
          // Followed only while it stays in the folder.
          let real;
          try {
            real = realpathSync(full);
          } catch {
            continue;
          }
          if (!real.startsWith(root + sep)) continue;
          const st = statSync(real);
          isDir = st.isDirectory();
          isFile = st.isFile();
          if (isDir) continue; // a linked folder could loop; list real folders only
        }
        if (isDir) {
          if (depth < o.maxDepth) walk(full, name, depth + 1);
        } else if (isFile && /\.json$/i.test(e.name)) {
          let size;
          try {
            size = statSync(full).size;
          } catch {
            continue;
          }
          if (size > o.maxFileBytes) continue;
          let kind = null;
          let title;
          try {
            const v = JSON.parse(readFileSync(full, 'utf8'));
            kind = kindOf(v);
            title = typeof v?.name === 'string' ? v.name.slice(0, 200) : undefined;
          } catch {
            /* not JSON: not listed */
          }
          if (kind) out.push({ path: name, kind, size, ...(title && { name: title }) });
        }
      }
    };
    walk(root, '', 1);
    // The operations file usually beside each scenario: <name>-operations.json.
    const paths = new Set(out.map((f) => f.path));
    for (const f of out) {
      const ops = f.path.replace(/\.json$/i, '-operations.json');
      if (f.kind === 'scenario' && paths.has(ops)) f.operations = ops;
    }
    return { files: out, more };
  };

  const api = {
    'GET /api/files': () => ({ folder: basename(root), ...listFiles(), limits: { maxFileBytes: o.maxFileBytes, maxSeeds: o.maxSeeds, maxVariants: o.maxVariants } }),
    'GET /api/file': (_b, url) => {
      const name = url.searchParams.get('path');
      const { text, value } = readInside(name);
      return { path: name, kind: kindOf(value), text };
    },
    'PUT /api/file': (b) => {
      if (!b || typeof b !== 'object') throw bad('give { path, text }');
      if (typeof b.text !== 'string') throw bad('text must be the file as JSON text');
      if (Buffer.byteLength(b.text) > o.maxFileBytes) throw new HttpError(413, `the file would be ${Buffer.byteLength(b.text)} bytes; at most ${o.maxFileBytes}`);
      let value;
      try {
        value = JSON.parse(b.text);
      } catch (e) {
        throw bad(`not saved: the text is not valid JSON (${e.message})`);
      }
      const kind = kindOf(value);
      if (!kind) throw bad('not saved: the text is neither a scenario (with "nodes") nor an operations file ("operations": 1)');
      const p = insidePath(root, b.path, { write: true });
      let backup = null;
      if (p.exists) {
        if (p.size > o.maxFileBytes) throw new HttpError(413, `${b.path} is over ${o.maxFileBytes} bytes; not replaced`);
        // <file>.bak beside it (its folder was checked above); renamed into place, so a link planted there is replaced, never followed.
        const bak = `${p.full}.bak`;
        writeAtomic(bak, readFileSync(p.full));
        backup = relative(root, bak).split(sep).join('/');
      }
      writeAtomic(p.full, b.text);
      log(`saved ${b.path}${backup ? ` (old version in ${backup})` : ''}`);
      // Saved either way; the problems are shown so they can be fixed.
      const issues = kind === 'scenario' ? validateScenario(value) : [];
      return { saved: b.path, kind, backup, issues: issues.map((i) => ({ path: i.path, message: i.message })) };
    },
    'POST /api/validate': (b) => {
      const { scenario, operations } = inputs(b);
      const issues = operations === undefined ? validateScenario(scenario) : validateOperations(operations, scenario);
      return { issues: issues.map((i) => ({ path: i.path, message: i.message })) };
    },
    'POST /api/run': async (b) => {
      const { scenario, operations } = inputs(b);
      const [out] = await runAll([['studioRun', { scenario, operations, seed: optSeed(b.seed), duration: optNumber(b.duration, 'duration', { positive: true }) }]]);
      return out;
    },
    'POST /api/replicate': async (b) => {
      const { scenario, operations } = inputs(b);
      const seeds = seedList(b.seeds);
      const common = { duration: optNumber(b.duration, 'duration', { positive: true }), warmup: optNumber(b.warmup, 'warmup') ?? 0 };
      const runs = await runAll(seeds.map((seed) => ['replication', { scenario, operations, seed, ...common }]));
      return { seeds, runs, summary: summarizeResults(runs).map(({ kpi, summary: s }) => ({ kpi, ...s })) };
    },
    'POST /api/compare': async (b) => {
      if (!Array.isArray(b?.variants) || b.variants.length < 2) throw bad('variants must be a list of two or more { name, scenario | path, operations | operationsPath }');
      if (b.variants.length > o.maxVariants) throw bad(`at most ${o.maxVariants} variants, not ${b.variants.length}`);
      const variants = b.variants.map((v, i) => ({ name: typeof v?.name === 'string' && v.name ? v.name.slice(0, 120) : `variant ${i + 1}`, ...inputs(v, `variants[${i}]: `) }));
      const seeds = seedList(b.seeds);
      const common = { duration: optNumber(b.duration, 'duration', { positive: true }), warmup: optNumber(b.warmup, 'warmup') ?? 0 };
      const all = await runAll(variants.flatMap((v) => seeds.map((seed) => ['replication', { scenario: v.scenario, operations: v.operations, seed, ...common }])));
      const runs = variants.map((_, i) => all.slice(i * seeds.length, (i + 1) * seeds.length));
      let results;
      try {
        results = variants.slice(1).map((v, i) => ({ name: v.name, differences: pairResults(runs[0], runs[i + 1]) }));
      } catch (e) {
        throw bad(e.message);
      }
      return { baseline: variants[0].name, seeds, results };
    },
    'POST /api/view': (b) => {
      const { scenario, operations } = inputs(b);
      let page;
      try {
        page = buildScenePage({ scenario, operations, title: typeof b.title === 'string' ? b.title.slice(0, 200) : undefined, view: b.heat ? { heat: b.heat } : undefined });
      } catch (e) {
        throw bad(e.message);
      }
      // The page's one inline script, allowed by its hash; its embedded scene is data (type application/json), never run.
      const hashes = [...page.html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => `'sha256-${createHash('sha256').update(m[1], 'utf8').digest('base64')}'`);
      const csp = ["default-src 'none'", `script-src ${hashes.join(' ')}`, "style-src 'unsafe-inline'", 'img-src data: blob:', 'connect-src data: blob:', "base-uri 'none'", "form-action 'none'", "frame-ancestors 'self'"].join('; ');
      const now = Date.now();
      for (const [k, v] of views) if (now - v.made > o.viewTtlMs) views.delete(k);
      while (views.size >= o.maxViews) views.delete(views.keys().next().value);
      const id = randomBytes(24).toString('base64url');
      views.set(id, { html: page.html, csp, made: now });
      return { url: `/view/${id}`, warnings: page.warnings };
    },
  };

  server.on('request', async (req, res) => {
    try {
      // DNS rebinding: a page on another name that resolves here sends its own Host.
      const host = String(req.headers.host ?? '').toLowerCase();
      if (!hosts.has(host)) throw new HttpError(421, `this studio answers to ${[...hosts].join(', ')}, not "${host}"`);
      // Another site's page: browsers send its origin.
      const from = req.headers.origin;
      if (from !== undefined && !origins.has(String(from).toLowerCase())) throw new HttpError(403, 'requests from other sites are refused');
      const url = new URL(req.url ?? '/', origin);
      // Opening the studio's own page from a link or another app is a top-level GET navigation
      // (Sec-Fetch-Site cross-site): allowed for the page itself, which does nothing without the
      // token in its #fragment (never sent to the server). Everything else must be same-origin.
      const site = req.headers['sec-fetch-site'];
      const opensPage = req.method === 'GET' && url.pathname === '/' && req.headers['sec-fetch-mode'] === 'navigate' && req.headers['sec-fetch-dest'] === 'document';
      if (site !== undefined && site !== 'same-origin' && site !== 'none' && !opensPage) throw new HttpError(403, 'requests from other sites are refused');
      if (url.pathname.startsWith('/api/')) {
        if (!tokenOk(req.headers['x-studio-token'])) throw new HttpError(401, 'this call needs the session token (open the address the studio printed, with its #token=…)');
        const route = api[`${req.method} ${url.pathname}`];
        if (!route) throw new HttpError(404, `no such call: ${req.method} ${url.pathname}`);
        let body;
        if (req.method !== 'GET') {
          if (!/^application\/json\b/i.test(String(req.headers['content-type'] ?? ''))) throw new HttpError(415, 'send the body as application/json');
          body = await readBody(req);
        }
        return json(res, 200, await route(body, url));
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, `${req.method} is not allowed here`);
      if (url.pathname.startsWith('/view/')) {
        const v = views.get(url.pathname.slice(6));
        if (!v || Date.now() - v.made > o.viewTtlMs) throw new HttpError(404, 'this 3D view has expired; open it again from the studio');
        res.writeHead(200, { ...headers('text/html; charset=utf-8'), 'content-security-policy': v.csp, 'x-frame-options': 'SAMEORIGIN' });
        return res.end(req.method === 'HEAD' ? undefined : v.html);
      }
      const file = Object.hasOwn(STATIC, url.pathname) ? STATIC[url.pathname] : undefined;
      if (!file) throw new HttpError(404, 'not found');
      const ext = file.slice(file.lastIndexOf('.'));
      res.writeHead(200, headers(MIME[ext]));
      return res.end(req.method === 'HEAD' ? undefined : readFileSync(file));
    } catch (e) {
      const status = e instanceof HttpError ? e.status : 500;
      // An unexpected error stays in the terminal: its text (a file system error names the full path
      // on this computer, say) is not sent to the page. The studio's own refusals are sent as they are.
      if (status === 500) log(`error: ${e instanceof Error ? e.message : String(e)}`);
      if (!res.headersSent) json(res, status, { error: e instanceof HttpError ? e.message : 'the studio hit an unexpected error; its terminal has the details' });
      else res.end();
    }
  });

  return {
    url: `${origin}/#token=${token}`,
    origin,
    token,
    port,
    folder: root,
    close: () =>
      new Promise((ok) => {
        pool.close();
        server.closeAllConnections?.();
        server.close(() => ok());
      }),
  };
}

/** The command: `openflow3d studio [folder] [--port n] [--host address]` (flags already checked by the CLI). */
export async function studioCommand({ files, flags, fail }) {
  if (files.length > 1) fail(`openflow3d studio: give one folder, not ${files.length}. Usage: openflow3d studio [folder] [--port n] [--host 127.0.0.1] (see openflow3d --help)`);
  let port = 0;
  if (flags.port !== undefined) {
    if (!/^\d+$/.test(flags.port) || Number(flags.port) > 65535) fail(`--port must be a whole number from 0 to 65535, not "${flags.port}"`);
    port = Number(flags.port);
  }
  let parallel;
  if (flags.parallel !== undefined) {
    if (!/^\d+$/.test(flags.parallel) || Number(flags.parallel) < 1 || Number(flags.parallel) > BATCH_LIMITS.parallel) fail(`--parallel must be a whole number from 1 to ${BATCH_LIMITS.parallel}, not "${flags.parallel}"`);
    parallel = Number(flags.parallel);
  }
  const host = flags.host ?? STUDIO_DEFAULTS.host;
  let s;
  try {
    s = await startStudio({ folder: files[0] ?? '.', host, port, ...(parallel && { parallel }), log: (m) => console.error(m) });
  } catch (e) {
    fail(e.code === 'EADDRINUSE' ? `--port ${port} is in use; give another, or leave --port out for a free one` : e.message);
  }
  if (!isLoopback(host)) console.error(`⚠ listening on ${host}: other machines that can reach it can use the studio if they have the address with its token`);
  console.log(`openflow3d studio: ${s.folder}`);
  console.log(`Open ${s.url}`);
  console.log('(the #token=… part is this session\'s key; Ctrl+C stops the studio)');
  const stop = () => s.close().then(() => process.exit(0));
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  await new Promise(() => {});
}
