import type { Simulation } from '../core/simulation.js';
import type { BuiltScenario } from './build.js';
import type { ScenarioIssue } from './validate.js';
import { nodeKind } from './kinds.js';

/** Counter suffixes the built-in equipment records, as "<id>.<suffix>". */
const COUNTERS = [
  'arrivals', 'blocked', 'blockedWaits', 'breaks', 'cases', 'compactions', 'consumed', 'created', 'errors', 'evasions', 'handovers', 'inducted',
  'laneEntries', 'lines', 'loads', 'moved', 'moves', 'nearMiss', 'orders', 'pallets', 'picks', 'processed', 'recirculated', 'redirected', 'reissued',
  'rejected', 'relocationBlocked', 'relocations', 'reports', 'retrieved', 'sorted', 'sources', 'stored', 'tasks', 'trucks', 'unreachable',
  'blockedByFailure', 'deadlocks', 'detours', 'untangles', 'oversize', 'noChute', 'passThrough',
];
/** Statistic suffixes, as "<id>.<suffix>". */
const STATS = ['breakTime', 'closestApproach', 'dwell', 'fill', 'offShift', 'operatorWait', 'taskWait', 'timeInSystem', 'wait', 'walkDistance', 'walkTime', 'yardMax'];
/** What each node type records: a KPI on another of the names above, under a node of a listed type, reads 0. Also for "did you mean" hints. */
const BY_TYPE: Record<string, string[]> = {
  sink: ['consumed', 'timeInSystem'],
  source: ['blocked'],
  station: ['processed', 'operatorWait', 'wait'],
  aisle: ['stored', 'retrieved', 'relocations', 'compactions', 'relocationBlocked', 'oversize', 'passThrough'],
  sorter: ['inducted', 'sorted', 'rejected', 'recirculated', 'noChute'],
  workstation: ['picks', 'lines', 'orders', 'sources'],
  palletizer: ['cases', 'pallets', 'oversize'],
  depalletizer: ['cases', 'pallets'],
  dock: ['arrivals', 'trucks', 'loads', 'dwell', 'fill', 'yardMax'],
  fleet: ['moves', 'handovers', 'evasions', 'blockedWaits', 'nearMiss', 'laneEntries', 'closestApproach', 'blockedByFailure', 'deadlocks', 'detours', 'unreachable', 'untangles'],
  crew: ['tasks', 'breaks', 'breakTime', 'offShift', 'taskWait', 'walkDistance', 'walkTime'],
  orders: ['created', 'lines'],
  release: ['lines', 'redirected', 'reissued'],
};
const GLOBAL_COUNTERS = ['orders.completed', 'failures', 'repairs', 'route.unreachable', 'route.recirculated'];
const GLOBAL_STATS = ['orders.cycleTime'];

/**
 * Check a built scenario's KPIs against the counters and statistics the
 * simulation records: a KPI on a name nothing records (a typo such as
 * "snk.in" for "snk.consumed") reads 0 forever. Returns one issue per such
 * KPI, with a suggestion; an empty list means every KPI has a source.
 *
 * Call it after building, or after a run: names recorded during the run
 * count as known too (so custom counters a host records are accepted).
 */
export function validateKpis(sim: Simulation, built: BuiltScenario): ScenarioIssue[] {
  const issues: ScenarioIssue[] = [];
  const ids = new Set<string>();
  const typeOf = new Map<string, string>();
  const collect = (v: unknown): void => {
    if (Array.isArray(v)) v.forEach(collect);
    else if (v && typeof v === 'object') {
      const o = v as Record<string, unknown>;
      if (typeof o.id === 'string') {
        ids.add(o.id);
        if (typeof o.type === 'string') typeOf.set(o.id, o.type);
      }
      for (const x of Object.values(o)) if (x && typeof x === 'object') collect(x);
    }
  };
  collect(built.spec.nodes);
  for (const d of built.spec.demand ?? []) {
    const id = d.id ?? 'orders';
    ids.add(id);
    typeOf.set(id, 'orders');
    const rel = d.id ? `${d.id}.release` : 'release';
    ids.add(rel);
    typeOf.set(rel, 'release');
  }
  for (const id of built.nodes.keys()) ids.add(id);

  const counters = new Set(Object.keys(sim.metrics.snapshot()));
  const stats = new Set(sim.metrics.statNames());
  const knownCounters = [...GLOBAL_COUNTERS, ...counters];
  const knownStats = [...GLOBAL_STATS, ...stats];
  for (const id of ids) {
    // A node of a known type records only its own names; one of another (or no) type may record any.
    const rec = nodeKind(typeOf.get(id))?.records;
    const own = BY_TYPE[typeOf.get(id) ?? ''] ?? (rec && [...rec.counters, ...rec.stats]);
    for (const c of COUNTERS) if (!own || own.includes(c)) knownCounters.push(`${id}.${c}`);
    for (const s of STATS) if (!own || own.includes(s)) knownStats.push(`${id}.${s}`);
    // A registered type's own names (openflow3d/equipment-extra).
    for (const c of rec?.counters ?? []) knownCounters.push(`${id}.${c}`);
    for (const s of rec?.stats ?? []) knownStats.push(`${id}.${s}`);
  }
  // A lift group's counters and its wait (since 1.4).
  for (const g of built.spec.liftGroups ?? []) {
    ids.add(g.id);
    knownCounters.push(`${g.id}.assigned`, `${g.id}.reassigned`, ...g.members.map((m) => `${g.id}.assigned.${m}`));
    knownStats.push(`${g.id}.wait`);
  }
  const cset = new Set(knownCounters);
  const sset = new Set(knownStats);

  (built.spec.kpis ?? []).forEach((k, i) => {
    const kind = k.count !== undefined ? 'count' : k.rate !== undefined ? 'rate' : k.mean !== undefined ? 'mean' : null;
    if (!kind) return;
    const name = k[kind]!;
    const wantStat = kind === 'mean';
    if ((wantStat ? sset : cset).has(name)) return;
    const path = `kpis[${i}].${kind}`;
    if ((wantStat ? cset : sset).has(name)) {
      issues.push({ path, message: wantStat ? `"${name}" is a counter, not a statistic: use count or rate` : `"${name}" is a statistic, not a counter: use mean` });
      return;
    }
    // The node is the longest known id that prefixes the name ("orders.release.lines" -> "orders.release").
    let id = '';
    for (const x of ids) if (name.startsWith(`${x}.`) && x.length > id.length) id = x;
    const dot = name.indexOf('.');
    if (!id) id = dot > 0 ? name.slice(0, dot) : name;
    const pool = wantStat ? knownStats : knownCounters;
    if (dot > 0 && !ids.has(id) && !pool.some((p) => p.startsWith(`${id}.`))) {
      issues.push({ path, message: `KPI "${k.name}" reads "${name}", but there is no node "${id}"${suggest(id, [...ids])}; it will read 0` });
      return;
    }
    // What this node's type records, plus the run-wide names under the same id
    // ("orders.completed" is recorded by the run, not by the demand node "orders").
    const global = (wantStat ? GLOBAL_STATS : GLOBAL_COUNTERS).filter((g) => g.startsWith(`${id}.`));
    const rec = nodeKind(typeOf.get(id))?.records;
    const typed = (rec ? (wantStat ? rec.stats : rec.counters) : BY_TYPE[typeOf.get(id) ?? '']?.filter((x) => (wantStat ? STATS : COUNTERS).includes(x)))?.map((x) => `${id}.${x}`).concat(global);
    const near = typed?.length ? typed : ids.has(id) ? pool.filter((p) => p.startsWith(`${id}.`)) : pool;
    issues.push({ path, message: `KPI "${k.name}" reads ${wantStat ? 'statistic' : 'counter'} "${name}", which nothing records${suggest(name, near)}; it will read 0` });
  });
  return issues;
}

function suggest(word: string, options: string[]): string {
  let best = '';
  let bestD = Infinity;
  for (const o of options) {
    const d = lev(word.toLowerCase(), o.toLowerCase());
    if (d < bestD) {
      bestD = d;
      best = o;
    }
  }
  if (best && bestD <= Math.max(2, Math.floor(word.length / 3))) return ` (did you mean "${best}"?)`;
  // Same node, different suffix: list what that node records.
  const dot = word.indexOf('.');
  if (dot > 0) {
    const same = options.filter((o) => o.startsWith(word.slice(0, dot + 1)));
    if (same.length && same.length <= 40) return ` (known: ${same.join(', ')})`;
  }
  return '';
}

function lev(a: string, b: string): number {
  const d: number[] = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = d[0]!;
    d[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const t = d[j]!;
      d[j] = Math.min(d[j]! + 1, d[j - 1]! + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = t;
    }
  }
  return d[b.length]!;
}
