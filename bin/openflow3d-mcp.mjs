#!/usr/bin/env node
// openflow3d MCP server (Model Context Protocol, stdio): lets an AI assistant
// validate, run, compare and size scenarios, and find bottlenecks.
//
//   claude mcp add openflow3d -- npx -y -p openflow3d@latest openflow3d-mcp
//
// Every run is deterministic: the same scenario, seed and duration give the
// same answer, so an assistant's numbers can be checked by re-running them.
import { randomUUID } from 'node:crypto';
import { VERSION } from '../dist/core/index.js';
import { buildMcpApp } from './build-scene.mjs';
import { readLines } from './line-reader.mjs';
import { readWrittenPage, writeScenePage, writtenPage } from './mcp-pages.mjs';
import { ToolPool } from './mcp-pool.mjs';
import { LIMITS, ROOT, TOOLS, checkArguments, handlers } from './mcp-tools.mjs';

// --help (or -h): what this is and how to add it; without it, the server waits for requests on stdin.
if (process.argv.includes('--help') || process.argv.includes('-h')) {
  process.stdout.write(
    `openflow3d-mcp ${VERSION}: the openflow3d MCP server (Model Context Protocol, over stdio)\n\nUsage: openflow3d-mcp\n  takes no options; an MCP client starts it and talks JSON-RPC on stdin and stdout, e.g.\n  claude mcp add openflow3d -- npx -y -p openflow3d@latest openflow3d-mcp\n\nEvery path a tool reads or writes is relative to the working folder (docs/ai.md).\n`,
    () => process.exit(0),
  );
  await new Promise(() => {});
}

// Stateless 2026-07-28 clients call server/discover and send the version with
// each request; older clients use initialize. Both are answered.
const PROTOCOL = '2025-06-18';
const VERSIONS = ['2026-07-28', '2025-11-25', '2025-06-18', '2025-03-26'];
const INSTRUCTIONS =
  `openflow3d simulates material flow (conveyors, storage aisles, shuttles, lifts, stations, sorters, AMR fleets, people). This server has its own files: every \`path\` argument is relative to its working folder, ${ROOT}. Call list_scenarios to see the scenario files there (and show_scenario with a \`path\` to show one in 3D) instead of asking the user for a folder. Read scenario_schema before writing a scenario; validate it; run check_scenario before quoting results; then run, compare, sweep, optimize or explain_bottleneck. Runs are deterministic: quote the seed and duration with any figure. show_scenario also returns a link that opens the scenario with the real engine in any browser: where its view doesn't appear, give the user that link (or call build_scene_page for a self-contained local file that works offline); never write your own 3D version of a scenario.`;
const SERVER_INFO = { name: 'openflow3d', version: VERSION };
const TASKS = 'io.modelcontextprotocol/tasks';
const UI = 'io.modelcontextprotocol/ui';
const CAPABILITIES = { tools: {}, resources: {}, extensions: { [TASKS]: {}, [UI]: {} } };
// Tool calls that can take long: run as tasks when the client supports them.
// Tools that touch no scenario answer on the main thread. Tools that read a
// scenario but don't run it go to a pool of their own, so they are never
// queued behind long runs, and a huge or hostile scenario can't block the
// protocol (ping, cancel) or take the process down.
const MAIN = new Set(['scenario_schema', 'list_policies']);
const QUICK = new Set(['validate_scenario', 'diff_scenarios', 'show_scenario', 'list_scenarios', 'build_scene_page', 'list_equipment', 'apply_equipment', 'compose_scenario', 'merge_scenarios', 'camera_coverage', 'tracks_summary', 'area_status']);
const LONG = new Set(['run_scenario', 'agent_step', 'capacity_sweep', 'compare_scenarios', 'sweep_parameters', 'optimize', 'explain_bottleneck', 'check_scenario', 'kpi_series', 'prove_scenario', 'size_line', 'energy_report', 'delay_impact', 'capacity_curve', 'stock_scan']);
// The view needs no network and no outside resources, so it declares no CSP
// domains: the host's restrictive default policy is enough (WebGL, inline
// script and style, data: images).
const PLAYER_META = { ui: { prefersBorder: true } };
const PLAYER = { uri: 'ui://openflow3d/player.html', name: 'openflow3d player', description: 'Interactive 3D playback of a scenario (MCP Apps view for show_scenario).', mimeType: 'text/html;profile=mcp-app', _meta: PLAYER_META };
let playerHtml = null;

const budget = { timeoutMs: LIMITS.seconds * 1000, maxMemoryMb: LIMITS.memoryMb };
const pool = new ToolPool(undefined, undefined, budget);
const quick = new ToolPool(1, undefined, budget);
/** Tasks by id: { taskId, status, statusMessage, createdAt, lastUpdatedAt, ttlMs, job, result?, error? }. */
const tasks = new Map();
/** Jobs of plain (non-task) requests, by request id, for notifications/cancelled. */
const requestJobs = new Map();
/** Plain tools/call requests waiting for or running on a worker (at most LIMITS.calls). */
let plainCalls = 0;
const TASK_TTL = 3600_000;

/**
 * What this session's client said at initialize: whether it shows MCP Apps
 * views, and the protocol version agreed. Stateless (2026-07-28) requests
 * carry their own capabilities and version in _meta instead.
 */
const session = { ui: undefined, protocol: undefined };

/** True if the client declared the MCP Apps extension for HTML views. */
function showsViews(ext) {
  const ui = ext && typeof ext === 'object' ? ext[UI] : undefined;
  if (!ui || typeof ui !== 'object') return false;
  return !Array.isArray(ui.mimeTypes) || ui.mimeTypes.includes(PLAYER.mimeType);
}

/**
 * The text an assistant reads after show_scenario: a summary, the link, and
 * whether the user sees the view, so it neither claims a view that isn't there
 * nor writes its own approximation. The scene is in structuredContent (for the view).
 */
function showScenarioText(out, ui) {
  const { summary, linkProblem, overBudget, linkTitleCut } = out;
  const link = out.link && linkTitleCut ? `${out.link}\n(${linkTitleCut})` : out.link;
  if (overBudget)
    return `${summary}\n\nThis scenario can't be shown in the chat or given as a link (${linkProblem}) Call build_scene_page with the same scenario instead: it writes a self-contained page that runs the openflow3d engine and returns its path for the user to open in a browser. Don't write an approximate 3D version yourself: its timings and figures would not be the engine's.`;
  if (ui)
    return `${summary}\n\nThe user sees this scenario as an interactive 3D simulation in the chat: an MCP Apps view running the openflow3d engine. Don't recreate it in an artifact or code.${link ? ` To open it full-size in a browser or share it: ${link}` : ''}`;
  if (link)
    return `${summary}\n\nThis host did not declare MCP Apps support, so the user may not see a 3D view here. Give them this link: it opens the scenario as an interactive 3D simulation running the openflow3d engine in their browser.\n${link}\nFor a local file that works offline, call build_scene_page. Don't write an approximate 3D version yourself: its timings and figures would not be the engine's.`;
  return `${summary}\n\nThis host did not declare MCP Apps support, so the user may not see a 3D view here, and this scenario can't be given as a link (${linkProblem}). Call build_scene_page with the same scenario instead: it writes a self-contained page that runs the openflow3d engine and returns its path for the user to open in a browser. Don't write an approximate 3D version yourself: its timings and figures would not be the engine's.`;
}

/** Shape a tool's output as a CallToolResult. */
function present(name, out, ctx) {
  if (name === 'show_scenario') return { content: [{ type: 'text', text: showScenarioText(out, ctx.ui) }], structuredContent: out };
  if (name === 'build_scene_page') {
    const { html, ...rest } = out;
    let w;
    try {
      w = writeScenePage(out);
    } catch (e) {
      return { content: [{ type: 'text', text: e instanceof Error ? e.message : String(e) }], isError: true };
    }
    const result = { ...rest, bytes: w.bytes, path: w.path, uri: w.uri, replaced: w.replaced };
    const text = `Wrote ${w.path} (${Math.round(w.bytes / 1024)} KiB): "${out.title}" as an interactive 3D simulation running the openflow3d engine, seed ${out.seed}. It is one self-contained file that works offline. Give the user this path to open in a web browser.${out.warnings?.length ? `\nWarnings: ${out.warnings.join('; ')}` : ''}`;
    const content = [{ type: 'text', text }];
    // resource_link content arrived in protocol 2025-06-18.
    if (!ctx.protocol || ctx.protocol >= '2025-06-18') content.push({ type: 'resource_link', uri: w.uri, name: rest.file.split('/').pop(), title: out.title, mimeType: 'text/html', size: w.bytes });
    return { content, structuredContent: result };
  }
  return { content: [{ type: 'text', text: JSON.stringify(out, null, 2) }], structuredContent: out };
}

/** Run a tool in the pool and shape a CallToolResult (tool errors are results, not protocol errors). */
async function callTool(name, args, onJob, ctx = { ui: false }) {
  const r = MAIN.has(name) ? await runHere(name, args) : await (QUICK.has(name) ? quick : pool).run(name, args, onJob);
  if (r.cancelled) return { cancelled: true };
  // Over the wall-clock budget: a tool error the assistant can act on, not a protocol failure.
  if (r.timedOut)
    return {
      result: {
        content: [
          {
            type: 'text',
            text: `${name} was stopped: it ran over this server's limit of ${LIMITS.seconds} s of wall-clock time per call (set OPENFLOW3D_MCP_MAX_SECONDS to change it). A run this slow usually takes too many steps or events: look for a very small time step (dt) over a long duration or a very busy scenario, or give a shorter duration.`,
          },
        ],
        isError: true,
      },
    };
  if (r.crashed) return { failed: { code: -32603, message: `The tool crashed: ${r.message}${/memory/i.test(r.message) ? ` (each call may use ${LIMITS.memoryMb} MB; set OPENFLOW3D_MCP_MAX_MEMORY_MB to change it)` : ''}` } };
  if (!r.ok) return { result: { content: [{ type: 'text', text: r.message }], isError: true } };
  // Provenance (the engine version and the exact scenario behind every figure) is added by the handler.
  return { result: present(name, r.out, ctx) };
}

/** Run a tool on the main thread, shaped like a pool result. */
async function runHere(name, args) {
  try {
    return { ok: true, out: await handlers[name](args) };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : String(e) };
  }
}

const taskView = (t) => {
  const v = { taskId: t.taskId, status: t.status, createdAt: t.createdAt, lastUpdatedAt: t.lastUpdatedAt, ttlMs: t.ttlMs };
  if (t.statusMessage) v.statusMessage = t.statusMessage;
  return v;
};
/** Finished tasks kept for polling at most (the oldest go first); they also expire after their ttlMs. */
const KEEP_FINISHED = Math.max(256, LIMITS.tasks * 8);
const prune = () => {
  const now = Date.now();
  for (const [id, t] of tasks) if (t.status !== 'working' && now - Date.parse(t.lastUpdatedAt) > t.ttlMs) tasks.delete(id);
  const finished = [...tasks.values()].filter((t) => t.status !== 'working');
  for (const t of finished.slice(0, Math.max(0, finished.length - KEEP_FINISHED))) tasks.delete(t.taskId);
};
const working = () => {
  let n = 0;
  for (const t of tasks.values()) if (t.status === 'working') n++;
  return n;
};

// ---------------------------------------------------------------- JSON-RPC over stdio

// The reader may go away (the client exits, a pipe closes): then replies are
// dropped instead of crashing the server with an EPIPE.
let outClosed = false;
const stopOutput = () => {
  if (outClosed) return;
  outClosed = true;
  // Nobody can read the answers: stop the work and exit.
  pool.close();
  quick.close();
  process.exit(0);
};
process.stdout.on('error', (e) => {
  if (e && (e.code === 'EPIPE' || e.code === 'ERR_STREAM_DESTROYED')) stopOutput();
  else process.stderr.write(`openflow3d-mcp: stdout: ${e instanceof Error ? e.message : String(e)}\n`);
});
const send = (m) => {
  if (outClosed) return;
  process.stdout.write(`${JSON.stringify(m)}\n`);
};
const reply = (id, result) => send({ jsonrpc: '2.0', id, result: { resultType: 'complete', ...result, _meta: { ...result._meta, 'io.modelcontextprotocol/serverInfo': SERVER_INFO } } });
const error = (id, code, message, data) => send({ jsonrpc: '2.0', id, error: data ? { code, message, data } : { code, message } });

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const validId = (id) => typeof id === 'string' || (typeof id === 'number' && Number.isFinite(id));

async function onMessage(m) {
  if (Array.isArray(m)) return error(null, -32600, 'Invalid Request: batches (a JSON array of requests) are not supported; send one JSON-RPC 2.0 object per line');
  if (!isObject(m)) return error(null, -32600, 'Invalid Request: expected a JSON-RPC 2.0 object');
  const hasId = 'id' in m;
  // A response from the client (we send no requests): ignore it.
  if (!('method' in m) && ('result' in m || 'error' in m)) return;
  if (m.jsonrpc !== '2.0' || typeof m.method !== 'string' || (hasId && !validId(m.id))) {
    if (hasId) return error(validId(m.id) ? m.id : null, -32600, `Invalid Request: ${m.jsonrpc !== '2.0' ? 'jsonrpc must be "2.0"' : typeof m.method !== 'string' ? 'method must be a string' : 'id must be a string or a number'}`);
    return; // an invalid notification gets no reply
  }
  const { id, method } = m;
  if (m.params !== undefined && m.params !== null && !isObject(m.params)) {
    if (!hasId) return;
    return error(id, -32602, 'Invalid params: params must be an object');
  }
  const params = isObject(m.params) ? m.params : {};
  if (!hasId) {
    // A plain request the client gave up on: stop its run.
    if (method === 'notifications/cancelled') {
      const job = requestJobs.get(params.requestId);
      if (job !== undefined) job.pool.cancel(job.id);
    }
    return;
  }
  const meta = isObject(params._meta) ? params._meta : {};
  const clientExt = meta['io.modelcontextprotocol/clientCapabilities']?.extensions ?? {};
  const asked = meta['io.modelcontextprotocol/protocolVersion'];
  // A stateless request says what its client supports; else what initialize said holds.
  const hasClientCaps = isObject(meta['io.modelcontextprotocol/clientCapabilities']);
  const ctx = { ui: hasClientCaps ? showsViews(clientExt) : session.ui === true, protocol: asked ?? session.protocol };
  if (asked !== undefined && !VERSIONS.includes(asked))
    return send({ jsonrpc: '2.0', id, error: { code: -32022, message: `Unsupported protocol version ${asked}`, data: { supportedVersions: VERSIONS } } });
  switch (method) {
    case 'initialize': {
      const agreed = VERSIONS.includes(params.protocolVersion) ? params.protocolVersion : PROTOCOL;
      session.ui = showsViews(isObject(params.capabilities) ? params.capabilities.extensions : undefined);
      session.protocol = agreed;
      return reply(id, {
        protocolVersion: agreed,
        // The MCP Apps extension is declared here too (SEP-1724), as server/discover does.
        capabilities: { tools: {}, resources: {}, extensions: { [UI]: {} } },
        serverInfo: SERVER_INFO,
        instructions: INSTRUCTIONS,
      });
    }
    case 'server/discover':
      return reply(id, { supportedVersions: VERSIONS, capabilities: CAPABILITIES, instructions: INSTRUCTIONS, ttlMs: 3600000, cacheScope: 'public' });
    case 'ping':
      return reply(id, {});
    case 'tools/list':
      return reply(id, { tools: TOOLS });
    case 'tools/call': {
      if (typeof params.name !== 'string') return error(id, -32602, 'Invalid params: name must be a string');
      if (!Object.hasOwn(handlers, params.name)) return error(id, -32602, `Unknown tool: ${params.name}`);
      const args = params.arguments ?? {};
      if (!isObject(args)) return error(id, -32602, 'Invalid params: arguments must be an object');
      if (clientExt[TASKS] && LONG.has(params.name)) {
        // Bad arguments (over a per-call limit, say) are an error now, not a task that fails once a worker gets to it.
        try {
          checkArguments(params.name, args);
        } catch (e) {
          return reply(id, { content: [{ type: 'text', text: e instanceof Error ? e.message : String(e) }], isError: true });
        }
        prune();
        if (working() >= LIMITS.tasks)
          return reply(id, {
            content: [{ type: 'text', text: `This server already has ${LIMITS.tasks} tasks working, its limit (set OPENFLOW3D_MCP_MAX_TASKS to change it): wait for one to finish, or cancel one with tasks/cancel, then try again.` }],
            isError: true,
          });
        const now = new Date().toISOString();
        const t = { taskId: randomUUID(), status: 'working', createdAt: now, lastUpdatedAt: now, ttlMs: TASK_TTL, job: null };
        tasks.set(t.taskId, t);
        void callTool(params.name, args, (job) => (t.job = job), ctx).then((r) => {
          if (t.status !== 'working') return;
          t.lastUpdatedAt = new Date().toISOString();
          if (r.cancelled) t.status = 'cancelled';
          else if (r.failed) Object.assign(t, { status: 'failed', error: r.failed, statusMessage: r.failed.message });
          // A tool error (isError) fails the task; its result still says why.
          else if (r.result.isError) Object.assign(t, { status: 'failed', result: r.result, statusMessage: r.result.content[0]?.text ?? 'The tool reported an error' });
          else Object.assign(t, { status: 'completed', result: r.result });
        });
        return reply(id, { ...taskView(t), resultType: 'task', pollIntervalMs: 1000 });
      }
      // Plain calls bound for a worker are capped too: without it a client could
      // queue any number of them, each holding its arguments in memory.
      const queued = !MAIN.has(params.name);
      if (queued && plainCalls >= LIMITS.calls)
        return error(id, -32000, `Server busy: ${LIMITS.calls} tool calls are already waiting or running, this server's limit (set OPENFLOW3D_MCP_MAX_CALLS to change it). Wait for one to finish, then try again.`);
      const owner = QUICK.has(params.name) ? quick : pool;
      if (queued) plainCalls++;
      let r;
      try {
        r = await callTool(params.name, args, (job) => requestJobs.set(id, { pool: owner, id: job }), ctx);
      } finally {
        if (queued) plainCalls--;
      }
      requestJobs.delete(id);
      if (r.cancelled) return; // the client cancelled: no reply
      if (r.failed) return error(id, r.failed.code, r.failed.message);
      return reply(id, r.result);
    }
    case 'tasks/list': {
      if (!clientExt[TASKS]) return error(id, -32021, `Missing required client capability: ${TASKS}`);
      prune();
      return reply(id, { tasks: [...tasks.values()].map(taskView) });
    }
    case 'tasks/get':
    case 'tasks/cancel':
    case 'tasks/update': {
      if (!clientExt[TASKS]) return error(id, -32021, `Missing required client capability: ${TASKS}`);
      const t = tasks.get(params.taskId);
      if (!t) return error(id, -32602, `Unknown or expired task: ${params.taskId}`);
      if (method === 'tasks/get') return reply(id, { ...taskView(t), ...(t.result ? { result: t.result } : {}), ...(t.error ? { error: t.error } : {}) });
      if (method === 'tasks/cancel') {
        if (t.status !== 'working') return error(id, -32602, `Task ${t.taskId} is already ${t.status}: it cannot be cancelled`);
        Object.assign(t, { status: 'cancelled', lastUpdatedAt: new Date().toISOString() });
        if (t.job !== null) pool.cancel(t.job);
        return reply(id, taskView(t));
      }
      return reply(id, {});
    }
    case 'resources/list':
      return reply(id, { resources: [PLAYER] });
    case 'resources/read': {
      // A page build_scene_page wrote this session (its resource_link): served as written.
      // A page swapped for a link (or a folder) since is refused, as the write path refuses it.
      if (typeof params.uri === 'string' && writtenPage(params.uri) !== undefined) {
        try {
          return reply(id, { contents: [{ uri: params.uri, mimeType: 'text/html', text: readWrittenPage(params.uri) }] });
        } catch {
          return error(id, -32002, `Resource not found: ${params.uri} (the page is gone, or is no longer a plain file in the scenes folder)`);
        }
      }
      if (params.uri !== PLAYER.uri) return error(id, -32002, `Resource not found: ${params.uri}`);
      playerHtml ??= buildMcpApp();
      return reply(id, { contents: [{ uri: PLAYER.uri, mimeType: PLAYER.mimeType, text: playerHtml, _meta: PLAYER_META }] });
    }
    default:
      return error(id, -32601, `Method not found: ${method}`);
  }
}

/** Requests still being answered, so stdin closing doesn't drop their replies. */
const inFlight = new Set();
let stopping = false;
/** Stop the workers and exit once every reply is written. */
function shutdown() {
  if (stopping) return;
  stopping = true;
  // Tasks nobody can poll any more (stdin is closed) are stopped.
  for (const t of tasks.values()) if (t.status === 'working' && t.job !== null) pool.cancel(t.job);
  void Promise.allSettled([...inFlight]).then(() => {
    pool.close();
    quick.close();
    if (outClosed) process.exit(0);
    // Exit once everything written so far has been flushed.
    process.stdout.write('', () => process.exit(0));
  });
}

/**
 * Nesting depth of a parsed message, counted without recursion (a message
 * nested 100 000 deep must not overflow the stack), stopping past `max`.
 */
/** Bytes as MB, with decimals below 10 MB (never "0 MB"). */
const megabytes = (n) => {
  const mb = n / 1048576;
  return `${mb >= 10 ? Math.round(mb) : mb >= 0.01 ? mb.toFixed(2) : mb.toPrecision(2)} MB`;
};

function depthOver(v, max) {
  const stack = [[v, 1]];
  while (stack.length) {
    const [x, d] = stack.pop();
    if (d > max) return true;
    if (x && typeof x === 'object') for (const y of Array.isArray(x) ? x : Object.values(x)) if (y && typeof y === 'object') stack.push([y, d + 1]);
  }
  return false;
}

const tooBig = (bytes) => error(null, -32600, `Invalid Request: the message is ${megabytes(bytes)}, over this server's limit of ${LIMITS.requestMb} MB (set OPENFLOW3D_MCP_MAX_REQUEST_MB to change it)`);
// A bounded reader: a line over the limit is counted, never kept, so even a
// line of gigabytes with no newline gets this error instead of ending the
// process (readline would hold the whole line in memory first).
readLines(process.stdin, {
  maxBytes: () => LIMITS.requestMb * 1024 * 1024,
  onTooLong: (bytes) => {
    if (!stopping) tooBig(bytes);
  },
  onLine: (line) => {
    if (!line.trim() || stopping) return;
    let m;
    try {
      m = JSON.parse(line);
    } catch {
      return error(null, -32700, 'Parse error');
    }
    if (depthOver(m, LIMITS.depth)) {
      const id = isObject(m) && validId(m.id) ? m.id : null;
      if (isObject(m) && !('id' in m)) return; // a notification gets no reply
      return error(id, -32600, `Invalid Request: the message is nested more than ${LIMITS.depth} levels deep (a scenario needs about 10; set OPENFLOW3D_MCP_MAX_DEPTH to change it)`);
    }
    // Any bug in a handler answers the request instead of killing the server.
    const p = onMessage(m).catch((e) => {
      const id = isObject(m) && validId(m.id) ? m.id : undefined;
      if (id !== undefined) error(id, -32603, `Internal error: ${e instanceof Error ? e.message : String(e)}`);
      else process.stderr.write(`openflow3d-mcp: ${e instanceof Error ? e.stack : String(e)}\n`);
    });
    inFlight.add(p);
    void p.finally(() => inFlight.delete(p));
  },
  // The client closed stdin: answer the requests already received, then stop
  // the workers so the process can exit.
  onClose: shutdown,
});
