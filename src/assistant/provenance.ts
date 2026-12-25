// The provenance block a tool result carries: the engine version, the tool, and
// a hash of each input the call used (scenario, operations, cameras, ...). One
// builder for the MCP server (bin/mcp-tools.mjs, which reads files under its
// working directory) and for `runSimulationTool` with `provenance: true` (inline
// inputs only), so the two give the same block for the same call. No node:fs.
import { VERSION } from '../core/index.js';
import { canonicalJson } from '../scenario/fingerprint.js';

/** The provenance of a tool result (experimental): which engine and tool made it, and hashes of what it was given. */
export interface ToolProvenance {
  /** The openflow3d version that ran the tool. */
  engine: string;
  /** The tool's name. */
  tool: string;
  /** Hash of the scenario (tools that take one); null when it could not be read. */
  scenarioHash?: string | null;
  /** Run settings and the other hashes (operationsHash, scenarioHashes, seed, duration, warmup, streams, ...). */
  [key: string]: unknown;
}

/**
 * How the inputs of a call are read for their hashes (internal). Each may
 * throw: the hash is then null. The defaults read inline values only (a
 * `path` argument throws), as `runSimulationTool` takes them.
 */
export interface ProvenanceReaders {
  /** The scenario of a call or a variant (`scenario`, or a file named by `path`). */
  scenario(args: Record<string, unknown>): unknown;
  /** The operations of a call or a variant (`operations`, or a file named by `operationsPath`), or undefined. */
  operations(args: Record<string, unknown>): unknown;
  /** A JSON file named by a `...Path` argument. */
  file(path: string): unknown;
  /** A compose site file named by `sitePath`. */
  site(path: string): unknown;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);

const INLINE: ProvenanceReaders = {
  scenario: (a) => {
    if (isObj(a.scenario)) return a.scenario;
    throw new Error('no inline scenario');
  },
  operations: (a) => {
    if (a.operationsPath !== undefined) throw new Error('files are not read here');
    return a.operations;
  },
  file: () => {
    throw new Error('files are not read here');
  },
  site: () => {
    throw new Error('files are not read here');
  },
};

/** FNV-1a hash of a value's canonical JSON (keys sorted at every depth), as 8 hex digits; null for undefined (internal). */
export function provenanceHash(v: unknown): string | null {
  if (v === undefined) return null;
  const text = canonicalJson(v);
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(16).padStart(8, '0');
}

const tryHash = (read: () => unknown): string | null => {
  try {
    return provenanceHash(read());
  } catch {
    return null;
  }
};

/**
 * Provenance for a tool result (internal; the MCP server and
 * `runSimulationTool` attach it): the engine version, and the hash of each
 * scenario the call used: `scenarioHash` for tools that take one scenario,
 * `scenarioHashes` (by variant name, or before/after) for compare_scenarios
 * and diff_scenarios, and none for tools without a scenario.
 */
export function toolProvenance(name: string, args: unknown, readers: Partial<ProvenanceReaders> = {}): ToolProvenance {
  const r: ProvenanceReaders = { ...INLINE, ...readers };
  const a = (isObj(args) ? args : {}) as Obj;
  const p: ToolProvenance = { engine: VERSION, tool: name };
  const scenarioHash = (x: Obj) => tryHash(() => r.scenario(x));
  const operationsHash = (x: Obj) => tryHash(() => r.operations(x));
  const hasOperations = (x: unknown) => isObj(x) && (x.operations !== undefined || x.operationsPath !== undefined);
  const inlineOrFile = (inline: string, path: string) => tryHash(() => (a[path] === undefined ? a[inline] : r.file(a[path] as string)));
  if (hasOperations(a)) p.operationsHash = operationsHash(a);
  if (name === 'camera_coverage' && (a.cameras !== undefined || a.camerasPath !== undefined)) p.camerasHash = inlineOrFile('cameras', 'camerasPath');
  for (const [key, inline, path] of [['recordingHash', 'recording', 'recordingPath'], ['areasHash', 'areas', 'areasPath']] as const) {
    if ((name === 'tracks_summary' || name === 'area_status') && (a[inline] !== undefined || a[path] !== undefined)) p[key] = inlineOrFile(inline, path);
  }
  if (name === 'energy_report' && (a.energy !== undefined || a.energyPath !== undefined)) p.energyHash = inlineOrFile('energy', 'energyPath');
  const one = (x: unknown) => (isObj(x) && x.path !== undefined ? scenarioHash({ path: x.path }) : isObj(x) && x.scenario !== undefined ? scenarioHash({ scenario: x.scenario }) : provenanceHash(x));
  if (name === 'compare_scenarios' && Array.isArray(a.variants)) {
    const named = a.variants.map((v: unknown, i): [string, Obj] => [((v as Obj | null)?.name as string | undefined) ?? `variant ${i + 1}`, (v ?? {}) as Obj]);
    p.scenarioHashes = Object.fromEntries(named.map(([n, v]) => [n, scenarioHash(v)]));
    if (a.variants.some(hasOperations)) p.operationsHashes = Object.fromEntries(named.filter(([, v]) => hasOperations(v)).map(([n, v]) => [n, operationsHash(v)]));
  } else if (name === 'diff_scenarios') {
    p.scenarioHashes = { before: one(a.before), after: one(a.after) };
  } else if (name === 'merge_scenarios') {
    p.scenarioHashes = { base: one(a.base), ours: one(a.ours), theirs: one(a.theirs) };
  } else if (name === 'compose_scenario') {
    p.siteHash = tryHash(() => (a.sitePath !== undefined ? r.site(a.sitePath as string) : a.site));
  } else if (a.scenario !== undefined || a.path !== undefined) p.scenarioHash = scenarioHash(a);
  return p;
}
