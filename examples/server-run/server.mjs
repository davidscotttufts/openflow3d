#!/usr/bin/env node
// Server-run mode: the model stays on this server. It runs the scenario with
// the engine and streams only frames of state (where each load is, and the
// KPIs) to a viewer page. The scenario, the operations file and every
// parameter in them never leave the server. This is the only way to show a
// model to someone without giving them the model: anything a browser runs,
// its user can read (docs/bundles.md).
//
//   npm run build
//   node examples/server-run/server.mjs examples/scenarios/goods-to-person.json
//   open http://127.0.0.1:8790/
//
// Node standard library only (node:http). Each viewer gets its own run, from
// the scenario's seed, so every viewer sees the same thing.
//
//   GET /          the viewer page (examples/server-run/viewer.html): holds no model
//   GET /frames    Server-Sent Events: `hello` (title, KPI names), then one `frame`
//                  every 1/fps s: { t, loads: [x, z, x, z, …] in metres, kpis: [[name, value], …] },
//                  then `end` when the run's time is up. With a token, it needs
//                  `Authorization: Bearer <token>` (401 otherwise).
//
// Listens on 127.0.0.1 by default. It refuses to listen on any other address
// without an access token. Limits: viewers at once (`maxClients`), simulated
// seconds per run (`maxRunSeconds`) and wall-clock seconds per stream (`maxWallSeconds`).
import { createHash, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { Simulation, buildScenario, validateScenario } from '../../dist/core/index.js';
import { buildOperations, validateOperations } from '../../dist/operations/index.js';

export const SERVER_DEFAULTS = Object.freeze({
  host: '127.0.0.1',
  port: 8790,
  /** Access token: when set, /frames needs `Authorization: Bearer <token>`. 16 to 1024 visible ASCII characters. Needed for any host but loopback. */
  token: null,
  /** Viewers streaming at once; the next gets 503. */
  maxClients: 4,
  /** Simulated seconds one run may cover. */
  maxRunSeconds: 8 * 3600,
  /** Wall-clock seconds one stream may last. */
  maxWallSeconds: 600,
  /** Frames a second. */
  fps: 10,
  /** Simulated seconds per wall-clock second. */
  speed: 20,
  /** Title shown to viewers. Default: "Simulation" (the scenario's own name is not sent unless you give it here). */
  title: 'Simulation',
  /** The KPIs to send, by name (their names are sent too, and may name parts of the plant). Default null: all of them. */
  kpis: null,
});

const TOKEN_RULE = /^[\x21-\x7e]{16,1024}$/;
const LOOPBACK = new Set(['127.0.0.1', '::1', 'localhost']);
const here = fileURLToPath(new URL('.', import.meta.url));

/**
 * Start the server. Resolves when it listens, with `url`, `port`, `clients()`
 * (streams open now) and `close()`. `scenario` (and `operations`) are objects;
 * they are checked here and never sent.
 */
export async function startModelServer(options = {}) {
  const { scenario, operations, log = () => {}, ...rest } = options;
  for (const k of Object.keys(rest)) if (!(k in SERVER_DEFAULTS)) throw new RangeError(`startModelServer: unknown option "${k}"`);
  const o = { ...SERVER_DEFAULTS, ...rest };
  const issues = validateScenario(scenario);
  if (issues.length) throw new Error(`startModelServer: the scenario is not valid: ${issues.slice(0, 3).map((i) => `${i.path}: ${i.message}`).join('; ')}`);
  if (operations !== undefined) {
    const wrong = validateOperations(operations, scenario);
    if (wrong.length) throw new Error(`startModelServer: the operations file is not valid: ${wrong.slice(0, 3).map((i) => `${i.path}: ${i.message}`).join('; ')}`);
  }
  for (const k of ['maxClients', 'maxRunSeconds', 'maxWallSeconds', 'fps'])
    if (!Number.isInteger(o[k]) || o[k] < 1) throw new RangeError(`startModelServer: ${k} must be a whole number >= 1, got ${o[k]}`);
  if (o.fps > 60) throw new RangeError(`startModelServer: fps must be at most 60, got ${o.fps}`);
  if (typeof o.speed !== 'number' || !(o.speed > 0) || o.speed > 10_000) throw new RangeError(`startModelServer: speed must be a number above 0 and at most 10000, got ${o.speed}`);
  if (!Number.isInteger(o.port) || o.port < 0 || o.port > 65535) throw new RangeError(`startModelServer: port must be a whole number from 0 to 65535, got ${o.port}`);
  if (typeof o.title !== 'string' || o.title.length > 200) throw new RangeError('startModelServer: title must be text of at most 200 characters');
  if (o.token !== null && (typeof o.token !== 'string' || !TOKEN_RULE.test(o.token))) throw new RangeError('startModelServer: token must be 16 to 1024 visible ASCII characters without spaces');
  if (!LOOPBACK.has(o.host) && o.token === null)
    throw new Error(`startModelServer: listening on ${o.host} lets anyone who can reach it watch the model run; give a token (or keep the default host 127.0.0.1)`);
  if (o.kpis !== null && (!Array.isArray(o.kpis) || o.kpis.some((k) => typeof k !== 'string'))) throw new RangeError('startModelServer: kpis must be a list of KPI names, or null for all');
  const tokenDigest = o.token === null ? null : createHash('sha256').update(o.token).digest();
  const authorized = (req) => {
    if (!tokenDigest) return true;
    const m = /^Bearer (\S+)$/.exec(req.headers.authorization ?? '');
    return !!m && timingSafeEqual(createHash('sha256').update(m[1]).digest(), tokenDigest);
  };
  const viewer = readFileSync(`${here}viewer.html`, 'utf8');
  const streams = new Set();

  /** One viewer's run: its own simulation from the scenario's seed. */
  const stream = (res) => {
    const sim = new Simulation({ seed: scenario.seed, dt: scenario.dt, streams: scenario.streams });
    const built = operations === undefined ? buildScenario(sim, scenario) : buildOperations(sim, scenario, operations);
    const kpis = o.kpis === null ? built.kpis : built.kpis.filter((k) => o.kpis.includes(k.name));
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', Connection: 'keep-alive' });
    const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    // Only names of KPIs and their values: nothing that describes the layout or its settings.
    send('hello', { title: o.title, kpis: kpis.map((k) => k.name), fps: o.fps, speed: o.speed, maxRunSeconds: o.maxRunSeconds });
    const started = Date.now();
    const step = o.speed / o.fps;
    const r2 = (x) => Math.round(x * 100) / 100;
    const s = { res, timer: null };
    const end = (reason) => {
      if (!streams.has(s)) return;
      streams.delete(s);
      clearInterval(s.timer);
      if (!res.writableEnded) {
        send('end', { reason, t: sim.time });
        res.end();
      }
    };
    s.timer = setInterval(() => {
      try {
        if (Date.now() - started > o.maxWallSeconds * 1000) return end('wall-clock limit');
        if (sim.time >= o.maxRunSeconds) return end('run-length limit');
        sim.advanceTo(Math.min(sim.time + step, o.maxRunSeconds));
        const loads = [];
        sim.forEachLoad((_load, p) => loads.push(r2(p.x), r2(p.z)));
        send('frame', { t: r2(sim.time), loads, kpis: kpis.map((k) => {
          const v = k.value(sim);
          return [k.name, Number.isFinite(v) ? Number(v.toPrecision(6)) : null];
        }) });
        // A viewer that doesn't read: let it go rather than hold its frames.
        if (res.writableLength > 1 << 20) end('viewer too slow');
      } catch (e) {
        log(`run failed: ${e.message}`);
        end('run failed');
      }
    }, Math.round(1000 / o.fps));
    streams.add(s);
    res.on('close', () => end('viewer left'));
  };

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    const plain = (code, text, more = {}) => {
      res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...more });
      res.end(`${text}\n`);
    };
    if (req.method !== 'GET') return plain(405, 'only GET', { Allow: 'GET' });
    if (url.pathname === '/' || url.pathname === '/index.html') {
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
        'Content-Security-Policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'",
      });
      return res.end(viewer);
    }
    if (url.pathname === '/frames') {
      if (!authorized(req)) return plain(401, 'give the access token: Authorization: Bearer <token>', { 'WWW-Authenticate': 'Bearer' });
      if (streams.size >= o.maxClients) return plain(503, `${o.maxClients} viewers are watching already; try again later`, { 'Retry-After': '30' });
      log(`viewer ${streams.size + 1} of ${o.maxClients}`);
      return stream(res);
    }
    return plain(404, 'not found');
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(o.port, o.host, resolve);
  });
  const port = server.address().port;
  return {
    url: `http://${o.host.includes(':') ? `[${o.host}]` : o.host}:${port}/`,
    port,
    clients: () => streams.size,
    close: () =>
      new Promise((resolve) => {
        for (const s of [...streams]) {
          clearInterval(s.timer);
          streams.delete(s);
          s.res.end();
        }
        server.close(() => resolve());
        server.closeAllConnections?.();
      }),
  };
}

// Run from the command line.
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  const usage = 'usage: node examples/server-run/server.mjs <scenario.json> [--operations ops.json] [--host 127.0.0.1] [--port 8790] [--token-file file] [--title text] [--max-clients 4] [--max-run-seconds 28800] [--max-wall-seconds 600]';
  const flags = {};
  const files = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i].startsWith('--')) {
      if (args[i + 1] === undefined) {
        console.error(`${args[i]} needs a value\n${usage}`);
        process.exit(1);
      }
      flags[args[i].slice(2)] = args[++i];
    } else files.push(args[i]);
  }
  if (files.length !== 1) {
    console.error(usage);
    process.exit(1);
  }
  const known = ['operations', 'host', 'port', 'token-file', 'title', 'max-clients', 'max-run-seconds', 'max-wall-seconds'];
  for (const k of Object.keys(flags))
    if (!known.includes(k)) {
      console.error(`unknown option --${k}\n${usage}`);
      process.exit(1);
    }
  const json = (f) => JSON.parse(readFileSync(f, 'utf8'));
  const int = (k) => (flags[k] === undefined ? undefined : Number(flags[k]));
  // The token comes from a file or OPENFLOW3D_TOKEN, never the command line (other users of the machine can see that).
  const token = flags['token-file'] !== undefined ? readFileSync(flags['token-file'], 'utf8').trim() : (process.env.OPENFLOW3D_TOKEN ?? null);
  try {
    const s = await startModelServer({
      scenario: json(files[0]),
      ...(flags.operations ? { operations: json(flags.operations) } : {}),
      ...(flags.host ? { host: flags.host } : {}),
      ...(flags.port ? { port: int('port') } : {}),
      ...(flags.title ? { title: flags.title } : {}),
      ...(flags['max-clients'] ? { maxClients: int('max-clients') } : {}),
      ...(flags['max-run-seconds'] ? { maxRunSeconds: int('max-run-seconds') } : {}),
      ...(flags['max-wall-seconds'] ? { maxWallSeconds: int('max-wall-seconds') } : {}),
      token,
      log: (m) => console.log(m),
    });
    console.log(`Serving ${s.url} (the model stays here; viewers get positions and KPIs only)${token ? ', with an access token' : ''}. Ctrl-C to stop.`);
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
