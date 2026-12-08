/** One difference between two scenarios. */
export interface ScenarioChange {
  /** JSON path, with `[id=x]` for nodes, demand and failures that have ids. */
  path: string;
  kind: 'added' | 'removed' | 'changed';
  before?: unknown;
  after?: unknown;
}

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const hasIds = (a: unknown[]) => a.length > 0 && a.every((x) => isObj(x) && typeof x.id === 'string') && new Set(a.map((x) => (x as { id: string }).id)).size === a.length;

function walk(a: unknown, b: unknown, path: string, out: ScenarioChange[]): void {
  if (Array.isArray(a) && Array.isArray(b) && hasIds(a) && hasIds(b)) {
    const ma = new Map(a.map((x) => [(x as { id: string }).id, x]));
    const mb = new Map(b.map((x) => [(x as { id: string }).id, x]));
    for (const [id, x] of ma) {
      if (!mb.has(id)) out.push({ path: `${path}[id=${id}]`, kind: 'removed', before: x });
      else walk(x, mb.get(id), `${path}[id=${id}]`, out);
    }
    for (const [id, y] of mb) if (!ma.has(id)) out.push({ path: `${path}[id=${id}]`, kind: 'added', after: y });
    return;
  }
  if (Array.isArray(a) && Array.isArray(b) && a.every((x) => isObj(x)) && b.every((x) => isObj(x)) && a.length && b.length) {
    const n = Math.max(a.length, b.length);
    for (let i = 0; i < n; i++) {
      if (i >= a.length) out.push({ path: `${path}[${i}]`, kind: 'added', after: b[i] });
      else if (i >= b.length) out.push({ path: `${path}[${i}]`, kind: 'removed', before: a[i] });
      else walk(a[i], b[i], `${path}[${i}]`, out);
    }
    return;
  }
  if (isObj(a) && isObj(b)) {
    const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])];
    for (const k of keys) {
      const p = path ? `${path}.${k}` : k;
      if (!(k in b)) out.push({ path: p, kind: 'removed', before: a[k] });
      else if (!(k in a)) out.push({ path: p, kind: 'added', after: b[k] });
      else walk(a[k], b[k], p, out);
    }
    return;
  }
  if (JSON.stringify(a) !== JSON.stringify(b)) out.push({ path, kind: 'changed', before: a, after: b });
}

/**
 * What changed between two scenarios, as paths that `applyVariables` and
 * `validateScenario` understand. Lists with ids (nodes, failures) are compared
 * by id, so reordering is not a change.
 */
export function diffScenarios(before: unknown, after: unknown): ScenarioChange[] {
  const out: ScenarioChange[] = [];
  walk(before, after, '', out);
  return out;
}
