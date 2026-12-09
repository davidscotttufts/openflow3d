import { describe, expect, it } from 'vitest';
import { Crew, Palletizer, PickRelease, Simulation, Sink, Source, Station, StorageAisle, validateScenario, vec3 } from '../src/core/index.js';
import type { Order } from '../src/core/demand.js';

function world() {
  const sim = new Simulation({ seed: 1 });
  const warnings: string[] = [];
  sim.on('warning', (e) => warnings.push(e.message));
  return { sim, warnings };
}

const order = (sku: string, n: number): Order => {
  const o = { id: 1, lines: [], createdAt: 0 } as unknown as Order;
  for (let i = 0; i < n; i++) o.lines.push({ order: o, sku });
  return o;
};

describe('pick release: what counts as stocked', () => {
  /** Two aisles with 4 A and 4 B totes each; picked totes go back to aisle a0 when `back` is set, else they leave. */
  function release(back: boolean) {
    const { sim, warnings } = world();
    const st = new Station(sim, { id: 'st', position: vec3(10, 0.8, 0), processTime: 5, capacity: 3 });
    const aisles = [0, 1].map((i) => {
      const a = new StorageAisle(sim, { id: `a${i}`, position: vec3(0, 0, i * 4), levels: 2, bays: 4, output: st });
      a.fill(8, (j) => ({ data: { sku: j % 2 ? 'B' : 'A' } }));
      return a;
    });
    if (back) st.output = aisles[0];
    const r = new PickRelease(sim, { storage: aisles, stations: [st], lookahead: 3 });
    return { sim, warnings, r };
  }

  it('a tote with the SKU that is in none of its aisles, nor heading to one, does not count', () => {
    const { sim, warnings, r } = release(true);
    // A stray tote with SKU Q, held by nothing: lines for Q can't be picked.
    sim.createLoad({ data: { sku: 'Q' } });
    r.add(order('Q', 5));
    r.add(order('A', 3));
    sim.run(600);
    expect(sim.metrics.count('release.lines')).toBe(3);
    expect(r.backlog.length).toBe(5);
    expect(warnings).toContain('"release": no tote in or on its way to its aisles has SKU "Q"; its lines wait, passed over');
  });

  it('totes out for picking or on their way back still count, so no line is passed over', () => {
    const { sim, warnings, r } = release(true);
    // 20 lines of A for 8 A totes: each tote goes round several times.
    r.add(order('A', 20));
    sim.run(3600);
    expect(sim.metrics.count('release.lines')).toBe(20);
    expect(warnings.filter((w) => w.includes('no tote'))).toEqual([]);
  });

  it('totes that have left for good no longer count', () => {
    const { sim, warnings, r } = release(false);
    // The station has no output: each picked tote is removed. 8 A totes, 12 A lines, then B lines.
    r.add(order('A', 12));
    r.add(order('B', 4));
    sim.run(3600);
    expect(sim.metrics.count('release.lines')).toBe(12);
    expect(r.backlog.map((l) => l.sku)).toEqual(['A', 'A', 'A', 'A']);
    expect(warnings).toContain('"release": no tote in or on its way to its aisles has SKU "A"; its lines wait, passed over');
  });
});

describe('palletizer overhang option', () => {
  function pal(overhang?: 'warn' | 'refuse', size = 5) {
    const { sim, warnings } = world();
    const p = new Palletizer(sim, { id: 'p', position: vec3(0, 0, 0), perLayer: 4, layers: 1, cycleTime: 1, output: new Sink(sim, { id: 'k' }), overhang });
    new Source(sim, { id: 'src', output: p, interval: 2, limit: 4, make: () => ({ length: size, width: size, height: 1 }) });
    sim.run(60);
    return { sim, warnings };
  }
  it("'warn' (the default) stacks an oversize case with a warning", () => {
    const { sim, warnings } = pal();
    expect(sim.metrics.count('p.pallets')).toBe(1);
    expect(warnings).toContain('"p": a 5 × 5 m case overhangs the 1.2 × 0.8 m pallet');
  });
  it("'refuse' leaves an oversize case waiting, counted once in <id>.oversize", () => {
    const { sim, warnings } = pal('refuse');
    expect(sim.metrics.count('p.cases')).toBe(0);
    expect(sim.metrics.count('p.pallets')).toBe(0);
    expect(sim.metrics.count('p.oversize')).toBe(1);
    expect(sim.metrics.count('src.blocked')).toBeGreaterThan(0);
    expect(warnings).toContain('"p": a 5 × 5 m case overhangs the 1.2 × 0.8 m pallet; it is refused and waits where it is');
  });
  it("'refuse' still takes cases that fit", () => {
    const { sim } = pal('refuse', 0.4);
    expect(sim.metrics.count('p.pallets')).toBe(1);
  });
  it('checks the option, in code and in scenarios', () => {
    const { sim } = world();
    expect(() => new Palletizer(sim, { id: 'p', position: vec3(0, 0, 0), overhang: 'reject' as never })).toThrow(/"p": overhang must be one of "warn", "refuse"/);
    const issues = validateScenario({ version: 1, nodes: [{ type: 'palletizer', id: 'p', position: [0, 0, 0], overhang: 'reject' }] });
    expect(issues).toContainEqual({ path: 'nodes[0].overhang', message: 'must be "warn" or "refuse"' });
  });
});

describe('crew fatigue range', () => {
  it('fatigue is 0 to 1 in code and in scenarios', () => {
    const { sim } = world();
    expect(() => new Crew(sim, { id: 'c', home: vec3(0, 0, 0), fatigue: 5 })).toThrow(/"c": fatigue must be 0 to 1/);
    expect(new Crew(sim, { id: 'ok', home: vec3(0, 0, 0), fatigue: 1 }).id).toBe('ok');
    const issues = validateScenario({ version: 1, nodes: [{ type: 'crew', id: 'c', home: [0, 0, 0], fatigue: 5 }] });
    expect(issues.map((i) => i.path)).toContain('nodes[0].fatigue');
  });
});
