#!/usr/bin/env node
// openflow3d MCP server (Model Context Protocol, stdio): lets an AI assistant
// validate, run, compare and size scenarios, and find bottlenecks.
//
//   claude mcp add openflow3d -- npx -y -p openflow3d@next openflow3d-mcp
//
// Every run is deterministic: the same scenario, seed and duration give the
// same answer, so an assistant's numbers can be checked by re-running them.
import { createInterface } from 'node:readline';
import { VERSION } from '../dist/core/index.js';
import { TOOLS, handlers, scenarioHash } from './mcp-tools.mjs';

// Stateless 2026-07-28 clients call server/discover and send the version with
// each request; older clients use initialize. Both are answered.
const PROTOCOL = '2025-06-18';
const VERSIONS = ['2026-07-28', '2025-11-25', '2025-06-18', '2025-03-26'];
const INSTRUCTIONS =
  'openflow3d simulates material flow (conveyors, storage aisles, shuttles, lifts, stations, sorters, AMR fleets, people). Read scenario_schema before writing a scenario; validate it; run check_scenario before quoting results; then run, compare, sweep, optimize or explain_bottleneck. Runs are deterministic: quote the seed and duration with any figure.';
const SERVER_INFO = { name: 'openflow3d', version: VERSION };

// ---------------------------------------------------------------- JSON-RPC over stdio

const send = (m) => process.stdout.write(`${JSON.stringify(m)}\n`);
const reply = (id, result) => send({ jsonrpc: '2.0', id, result: { resultType: 'complete', ...result, _meta: { ...result._meta, 'io.modelcontextprotocol/serverInfo': SERVER_INFO } } });
const error = (id, code, message) => send({ jsonrpc: '2.0', id, error: { code, message } });

async function onMessage(m) {
  if (!m || m.jsonrpc !== '2.0' || typeof m.method !== 'string') return;
  const { id, method, params = {} } = m;
  if (id === undefined) return; // notifications (initialized, cancelled): nothing to do
  const asked = params._meta?.['io.modelcontextprotocol/protocolVersion'];
  if (asked !== undefined && !VERSIONS.includes(asked))
    return send({ jsonrpc: '2.0', id, error: { code: -32022, message: `Unsupported protocol version ${asked}`, data: { supportedVersions: VERSIONS } } });
  switch (method) {
    case 'initialize':
      return reply(id, {
        protocolVersion: VERSIONS.includes(params.protocolVersion) ? params.protocolVersion : PROTOCOL,
        capabilities: { tools: {} },
        serverInfo: SERVER_INFO,
        instructions: INSTRUCTIONS,
      });
    case 'server/discover':
      return reply(id, { supportedVersions: VERSIONS, capabilities: { tools: {} }, instructions: INSTRUCTIONS, ttlMs: 3600000, cacheScope: 'public' });
    case 'ping':
      return reply(id, {});
    case 'tools/list':
      return reply(id, { tools: TOOLS });
    case 'tools/call': {
      const fn = handlers[params.name];
      if (!fn) return error(id, -32602, `Unknown tool: ${params.name}`);
      try {
        const args = params.arguments ?? {};
        let out = await fn(args);
        // Provenance: the engine version and the exact scenario behind every figure.
        if (out && typeof out === 'object' && !Array.isArray(out)) out = { ...out, provenance: { engine: VERSION, scenarioHash: scenarioHash(args) } };
        return reply(id, { content: [{ type: 'text', text: JSON.stringify(out, null, 2) }], structuredContent: out });
      } catch (e) {
        return reply(id, { content: [{ type: 'text', text: e instanceof Error ? e.message : String(e) }], isError: true });
      }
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
