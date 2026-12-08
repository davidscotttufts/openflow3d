#!/usr/bin/env node
// openflow3d MCP server (Model Context Protocol, stdio): lets an AI assistant
// validate, run, compare and size scenarios, and find bottlenecks.
//
//   claude mcp add openflow3d -- npx -y -p openflow3d@next openflow3d-mcp
//
// Every run is deterministic: the same scenario, seed and duration give the
// same answer, so an assistant's numbers can be checked by re-running them.
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import { VERSION } from '../dist/core/index.js';
import { buildMcpApp } from './build-scene.mjs';
import { ToolPool } from './mcp-pool.mjs';
import { TOOLS, handlers, scenarioHash } from './mcp-tools.mjs';

// Stateless 2026-07-28 clients call server/discover and send the version with
// each request; older clients use initialize. Both are answered.
const PROTOCOL = '2025-06-18';
const VERSIONS = ['2026-07-28', '2025-11-25', '2025-06-18', '2025-03-26'];
const INSTRUCTIONS =
  'openflow3d simulates material flow (conveyors, storage aisles, shuttles, lifts, stations, sorters, AMR fleets, people). Read scenario_schema before writing a scenario; validate it; run check_scenario before quoting results; then run, compare, sweep, optimize or explain_bottleneck. Runs are deterministic: quote the seed and duration with any figure.';
const SERVER_INFO = { name: 'openflow3d', version: VERSION };
const TASKS = 'io.modelcontextprotocol/tasks';
const UI = 'io.modelcontextprotocol/ui';
const CAPABILITIES = { tools: {}, resources: {}, extensions: { [TASKS]: {}, [UI]: {} } };
// Tool calls that can take long: run as tasks when the client supports them.
const LONG = new Set(['capacity_sweep', 'compare_scenarios', 'sweep_parameters', 'optimize', 'explain_bottleneck', 'check_scenario', 'kpi_series']);
const PLAYER = { uri: 'ui://openflow3d/player.html', name: 'openflow3d player', description: 'Interactive 3D playback of a scenario (MCP Apps view for show_scenario).', mimeType: 'text/html;profile=mcp-app' };
let playerHtml = null;

const pool = new ToolPool();
/** Tasks by id: { taskId, status, statusMessage, createdAt, lastUpdatedAt, ttlMs, job, result?, error? }. */
const tasks = new Map();
/** Jobs of plain (non-task) requests, by request id, for notifications/cancelled. */
const requestJobs = new Map();
const TASK_TTL = 3600_000;

/** Run a tool in the pool and shape a CallToolResult (tool errors are results, not protocol errors). */
async function callTool(name, args, onJob) {
  const r = await pool.run(name, args, onJob);
  if (r.cancelled) return { cancelled: true };
  if (r.crashed) return { failed: { code: -32603, message: `The tool crashed: ${r.message}` } };
  if (!r.ok) return { result: { content: [{ type: 'text', text: r.message }], isError: true } };
  let out = r.out;
  // Provenance: the engine version and the exact scenario behind every figure.
  if (out && typeof out === 'object' && !Array.isArray(out)) out = { ...out, provenance: { engine: VERSION, scenarioHash: scenarioHash(args) } };
  return { result: { content: [{ type: 'text', text: JSON.stringify(out, null, 2) }], structuredContent: out } };
}

const taskView = (t) => {
  const v = { taskId: t.taskId, status: t.status, createdAt: t.createdAt, lastUpdatedAt: t.lastUpdatedAt, ttlMs: t.ttlMs };
  if (t.statusMessage) v.statusMessage = t.statusMessage;
  return v;
};
const prune = () => {
  const now = Date.now();
  for (const [id, t] of tasks) if (t.status !== 'working' && now - Date.parse(t.lastUpdatedAt) > t.ttlMs) tasks.delete(id);
};

// ---------------------------------------------------------------- JSON-RPC over stdio

const send = (m) => process.stdout.write(`${JSON.stringify(m)}\n`);
const reply = (id, result) => send({ jsonrpc: '2.0', id, result: { resultType: 'complete', ...result, _meta: { ...result._meta, 'io.modelcontextprotocol/serverInfo': SERVER_INFO } } });
const error = (id, code, message, data) => send({ jsonrpc: '2.0', id, error: data ? { code, message, data } : { code, message } });

async function onMessage(m) {
  if (!m || m.jsonrpc !== '2.0' || typeof m.method !== 'string') return;
  const { id, method, params = {} } = m;
  if (id === undefined) {
    // A plain request the client gave up on: stop its run.
    if (method === 'notifications/cancelled') {
      const job = requestJobs.get(params.requestId);
      if (job !== undefined) pool.cancel(job);
    }
    return;
  }
  const clientExt = params._meta?.['io.modelcontextprotocol/clientCapabilities']?.extensions ?? {};
  const asked = params._meta?.['io.modelcontextprotocol/protocolVersion'];
  if (asked !== undefined && !VERSIONS.includes(asked))
    return send({ jsonrpc: '2.0', id, error: { code: -32022, message: `Unsupported protocol version ${asked}`, data: { supportedVersions: VERSIONS } } });
  switch (method) {
    case 'initialize':
      return reply(id, {
        protocolVersion: VERSIONS.includes(params.protocolVersion) ? params.protocolVersion : PROTOCOL,
        capabilities: { tools: {}, resources: {} },
        serverInfo: SERVER_INFO,
        instructions: INSTRUCTIONS,
      });
    case 'server/discover':
      return reply(id, { supportedVersions: VERSIONS, capabilities: CAPABILITIES, instructions: INSTRUCTIONS, ttlMs: 3600000, cacheScope: 'public' });
    case 'ping':
      return reply(id, {});
    case 'tools/list':
      return reply(id, { tools: TOOLS });
    case 'tools/call': {
      if (!handlers[params.name]) return error(id, -32602, `Unknown tool: ${params.name}`);
      const args = params.arguments ?? {};
      if (clientExt[TASKS] && LONG.has(params.name)) {
        prune();
        const now = new Date().toISOString();
        const t = { taskId: randomUUID(), status: 'working', createdAt: now, lastUpdatedAt: now, ttlMs: TASK_TTL, job: null };
        tasks.set(t.taskId, t);
        void callTool(params.name, args, (job) => (t.job = job)).then((r) => {
          if (t.status !== 'working') return;
          t.lastUpdatedAt = new Date().toISOString();
          if (r.cancelled) t.status = 'cancelled';
          else if (r.failed) Object.assign(t, { status: 'failed', error: r.failed, statusMessage: r.failed.message });
          else Object.assign(t, { status: 'completed', result: r.result });
        });
        return reply(id, { ...taskView(t), resultType: 'task', pollIntervalMs: 1000 });
      }
      const r = await callTool(params.name, args, (job) => requestJobs.set(id, job));
      requestJobs.delete(id);
      if (r.cancelled) return; // the client cancelled: no reply
      if (r.failed) return error(id, r.failed.code, r.failed.message);
      return reply(id, r.result);
    }
    case 'tasks/get':
    case 'tasks/cancel':
    case 'tasks/update': {
      if (!clientExt[TASKS]) return error(id, -32021, `Missing required client capability: ${TASKS}`);
      const t = tasks.get(params.taskId);
      if (!t) return error(id, -32602, `Unknown or expired task: ${params.taskId}`);
      if (method === 'tasks/get') return reply(id, { ...taskView(t), ...(t.result ? { result: t.result } : {}), ...(t.error ? { error: t.error } : {}) });
      if (method === 'tasks/cancel' && t.status === 'working') {
        Object.assign(t, { status: 'cancelled', lastUpdatedAt: new Date().toISOString() });
        if (t.job !== null) pool.cancel(t.job);
      }
      return reply(id, {});
    }
    case 'resources/list':
      return reply(id, { resources: [PLAYER] });
    case 'resources/read': {
      if (params.uri !== PLAYER.uri) return error(id, -32002, `Resource not found: ${params.uri}`);
      playerHtml ??= buildMcpApp();
      return reply(id, { contents: [{ uri: PLAYER.uri, mimeType: PLAYER.mimeType, text: playerHtml, _meta: { ui: { prefersBorder: true } } }] });
    }
    default:
      return error(id, -32601, `Method not found: ${method}`);
  }
}

const rl = createInterface({ input: process.stdin });
rl.on('line', (line) => {
  if (!line.trim()) return;
  let m;
  try {
    m = JSON.parse(line);
  } catch {
    return error(null, -32700, 'Parse error');
  }
  void onMessage(m);
});
// The client closed stdin: stop the workers so the process can exit.
rl.on('close', () => {
  pool.close();
  process.exit(0);
});
