// No module in src/ imports, at run time, a module that imports it back.
// A cycle is how handlingRenderers once ended in `undefined`: three/handling.ts
// built the list from three/live.ts's renderer at load time while live.ts
// imported handling.ts, so a bundler that ran handling first (Vite's dev
// server did) left a hole and FlowView threw "r is not a function".
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = resolve(__dirname, '../src');

/** Cycles known to be safe: each import is used only inside functions, never while the modules load. Keep it short. */
const ALLOWED = ['editor/geometry.ts editor/palette.ts'];

/** Run-time imports and re-exports (not `import type`) of each module in src/, as paths relative to src/. */
function graph(): Map<string, string[]> {
  const files: string[] = [];
  const walk = (d: string) => {
    for (const f of readdirSync(d)) {
      const p = join(d, f);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.tsx?$/.test(f) && !f.endsWith('.d.ts')) files.push(p);
    }
  };
  walk(SRC);
  const known = new Set(files);
  const re = /^\s*(?:import|export)\s+(?!type\b)(?:[^'";]*?\sfrom\s+)?['"](\.[^'"]+)['"]/gm;
  const g = new Map<string, string[]>();
  for (const f of files) {
    const deps: string[] = [];
    for (const m of readFileSync(f, 'utf8').matchAll(re)) {
      const base = resolve(dirname(f), m[1]!).replace(/\.js$/, '');
      const hit = ['.ts', '.tsx', '/index.ts'].map((e) => base + e).find((p) => known.has(p));
      if (hit) deps.push(relative(SRC, hit));
    }
    g.set(relative(SRC, f), deps);
  }
  return g;
}

/** Strongly connected groups of more than one module (Tarjan), each sorted and joined by spaces. */
function cycles(g: Map<string, string[]>): string[] {
  let n = 0;
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const on = new Set<string>();
  const out: string[] = [];
  const visit = (v: string) => {
    index.set(v, n);
    low.set(v, n++);
    stack.push(v);
    on.add(v);
    for (const w of g.get(v) ?? []) {
      if (!index.has(w)) {
        visit(w);
        low.set(v, Math.min(low.get(v)!, low.get(w)!));
      } else if (on.has(w)) low.set(v, Math.min(low.get(v)!, index.get(w)!));
    }
    if (low.get(v) === index.get(v)) {
      const group: string[] = [];
      let w: string;
      do {
        w = stack.pop()!;
        on.delete(w);
        group.push(w);
      } while (w !== v);
      if (group.length > 1) out.push(group.sort().join(' '));
    }
  };
  for (const v of [...g.keys()].sort()) if (!index.has(v)) visit(v);
  return out.sort();
}

describe('import cycles', () => {
  const found = cycles(graph());

  it('three/handling.ts and three/live.ts do not import each other', () => {
    expect(found.filter((c) => c.includes('three/handling.ts') || c.includes('three/live.ts'))).toEqual([]);
  });

  it('no module in src/three is in a cycle', () => {
    expect(found.filter((c) => c.includes('three/'))).toEqual([]);
  });

  it('no other cycle in src/ than the known safe ones (and none of those has gone)', () => {
    expect(found).toEqual(ALLOWED);
  });
});

describe('renderer lists, live.js loaded first', () => {
  it('every entry of defaultRenderers and handlingRenderers is a function', async () => {
    // The order a bundler may run them in: live first, then handling, then equipment.
    const live = await import('../src/three/live.js');
    const { handlingRenderers } = await import('../src/three/handling.js');
    const { defaultRenderers } = await import('../src/three/equipment.js');
    expect(typeof live.liveFleetRenderer).toBe('function');
    expect(handlingRenderers.every((r) => typeof r === 'function')).toBe(true);
    expect(handlingRenderers).toContain(live.liveFleetRenderer);
    expect(defaultRenderers.every((r) => typeof r === 'function')).toBe(true);
  });
});
