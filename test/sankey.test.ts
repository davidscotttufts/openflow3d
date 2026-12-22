// flowSankey and sankeyLayout: flows conserve, totals equal throughput,
// grouping and filters, the "other" box, the layout keeps boxes apart, fewer
// crossings, determinism, and named errors.
import { describe, expect, it } from 'vitest';
import { Simulation } from '../src/core/index.js';
import { buildScenario, runScenario } from '../src/scenario/build.js';
import { runOperations } from '../src/operations/index.js';
import { eventLog, flowSankey, readEventLog, sankeyLayout, type SankeyFlow, type LogEvent } from '../src/data/index.js';

const { readFileSync } = await ((m: string) => import(m) as Promise<any>)('node:fs');
const dc = JSON.parse(readFileSync(new URL('../examples/scenarios/distribution-centre.json', import.meta.url), 'utf8'));
const gtp = JSON.parse(readFileSync(new URL('../examples/scenarios/goods-to-person.json', import.meta.url), 'utf8'));
const dcRun = runScenario(dc, { seed: 3, duration: 1500, recordHistory: true });

/** A line with a divert: source → belt → (pack | rework) → out. */
const line = {
  version: 1,
  dt: 0.25,
  nodes: [
    { type: 'source', id: 'in', output: 'belt', interval: 20, load: { kind: 'tote' } },
    { type: 'track', id: 'belt', path: { start: [0, 0.8, 0], segments: [{ straight: 6 }] }, speed: 1, exits: ['pack'] },
    { type: 'station', id: 'pack', position: [7, 0.8, 0], processTime: 10, output: 'out' },
    { type: 'sink', id: 'out' },
  ],
};

function conserves(f: SankeyFlow) {
  expect(f.links.every((l) => l.source !== l.target && l.value > 0)).toBe(true);
  for (const n of f.nodes) {
    expect(n.in, n.id).toBe(n.out + n.ended);
    expect(n.in, n.id).toBe(n.started + n.arrived);
    expect(n.arrived, n.id).toBe(f.links.filter((l) => l.target === n.id).reduce((a, l) => a + l.value, 0));
    expect(n.out, n.id).toBe(f.links.filter((l) => l.source === n.id).reduce((a, l) => a + l.value, 0));
    expect(n.left).toBeLessThanOrEqual(n.ended);
  }
  const sum = (k: 'started' | 'ended' | 'left') => f.nodes.reduce((a, n) => a + n[k], 0);
  expect(sum('started')).toBe(f.loads);
  expect(sum('ended')).toBe(f.loads);
  expect(sum('left')).toBe(f.left);
}

describe('flowSankey', () => {
  it('conserves loads at every box, and what left equals the run’s throughput', () => {
    const f = flowSankey(dcRun);
    conserves(f);
    expect(f.left).toBeGreaterThan(50);
    expect(f.left).toBe(dcRun.sim.loadsRemoved);
    // Every load the run made is counted once.
    expect(f.loads).toBe(new Set(dcRun.sim.historyLog.map((r) => r.load)).size);
    expect(f.links.every((l) => l.source !== l.target && l.value > 0)).toBe(true);
  });

  it('follows a load through a simple line', () => {
    const sim = new Simulation({ seed: 1, recordHistory: true });
    buildScenario(sim, line as any);
    sim.run(200);
    const f = flowSankey(sim);
    conserves(f);
    expect(f.nodes.map((n) => n.id)).toEqual(['in', 'belt', 'pack', 'out']);
    expect(f.links.map((l) => `${l.source}>${l.target}`)).toEqual(['in>belt', 'belt>pack', 'pack>out']);
    const out = f.nodes.find((n) => n.id === 'out')!;
    expect(out.left).toBe(sim.loadsRemoved);
    expect(out.left).toBe(f.left);
  });

  it('counts what a run removed without an exit event, such as a station with no output', () => {
    const sim = new Simulation({ seed: 1, recordHistory: true });
    buildScenario(sim, { ...line, nodes: [line.nodes[0], line.nodes[1], { type: 'station', id: 'pack', position: [7, 0.8, 0], processTime: 10 }] } as any);
    sim.run(200);
    const f = flowSankey(sim);
    conserves(f);
    expect(sim.loadsRemoved).toBeGreaterThan(3);
    expect(f.left).toBe(sim.loadsRemoved);
    expect(f.nodes.find((n) => n.id === 'pack')!.left).toBe(sim.loadsRemoved);
  });

  it('counts a load that goes round by the visit, and still conserves', () => {
    const r = runScenario(gtp, { seed: 1, duration: 900, recordHistory: true });
    const f = flowSankey(r);
    conserves(f);
    const moves = f.links.reduce((a, l) => a + l.value, 0);
    expect(moves).toBeGreaterThan(f.loads - f.nodes.reduce((a, n) => a + n.started, 0));
  });

  it('groups by kind of equipment, from the scenario or from kinds', () => {
    const f = flowSankey(dcRun, { groupBy: 'kind' });
    conserves(f);
    expect(new Set(f.nodes.map((n) => n.id))).toEqual(new Set(['dock', 'depalletizer', 'track', 'sorter', 'palletizer', 'fleet']));
    // A sorter's induct and a fleet's pick-ups are of their node's kind: nothing unknown.
    expect(f.nodes.some((n) => n.id === 'unknown')).toBe(false);
    expect(f.left).toBe(dcRun.sim.loadsRemoved);
    // kinds overrides; an id not given is "unknown".
    const g = flowSankey(dcRun, { groupBy: 'kind', kinds: { sorter: 'sortation' } });
    expect(g.nodes.some((n) => n.id === 'sortation')).toBe(true);
    const log = eventLog(dcRun.sim);
    const h = flowSankey(log, { groupBy: 'kind', kinds: { 'in-dock': 'dock', 'out-1': 'dock' } });
    conserves(h);
    expect(h.nodes.map((n) => n.id).sort()).toEqual(['dock', 'unknown']);
  });

  it('reads an operations run, with the kinds of its scenario', () => {
    const ex = (n: string) => JSON.parse(readFileSync(new URL(`../examples/operations/${n}.json`, import.meta.url), 'utf8'));
    const r = runOperations(ex('ship-waves'), ex('ship-waves-operations'), { duration: 3600, recordHistory: true });
    const f = flowSankey(r, { groupBy: 'kind' });
    conserves(f);
    expect(f.loads).toBeGreaterThan(0);
    expect(f.left).toBe(r.sim.loadsRemoved);
  });

  it('groups by zone, with places inside a node in its zone', () => {
    const zones = { inbound: ['in-dock', 'depal', 'in-belt'], sorting: ['sorter'], outbound: ['pal-1', 'pal-2', 'pal-3', 'out-1', 'out-2', 'out-3'] };
    const f = flowSankey(dcRun, { groupBy: 'zone', zones });
    conserves(f);
    expect(f.nodes.map((n) => n.id)).toContain('no zone');
    expect(f.links.find((l) => l.source === 'inbound' && l.target === 'sorting')!.value).toBeGreaterThan(0);
    // The induct belongs to the sorter: no move from "no zone" into sorting by way of it.
    const viaInduct = flowSankey(dcRun, { zones });
    expect(viaInduct.nodes.some((n) => n.id === 'induct')).toBe(true);
    expect(f.links.some((l) => l.source === 'inbound' && l.target === 'no zone')).toBe(false);
    expect(() => flowSankey(dcRun, { groupBy: 'zone', zones: { a: ['sorter'], b: ['sorter'] } })).toThrow(/"sorter" is in two zones, "a" and "b"/);
    expect(() => flowSankey(dcRun, { groupBy: 'zone' })).toThrow(/needs zones/);
  });

  it('filters by load kind and by time window', () => {
    const all = flowSankey(dcRun);
    const cases = flowSankey(dcRun, { loadKinds: ['case'] });
    const pallets = flowSankey(dcRun, { loadKinds: ['pallet'] });
    conserves(cases);
    conserves(pallets);
    expect(cases.loads).toBeGreaterThan(0);
    expect(pallets.loads).toBeGreaterThan(0);
    expect(cases.loads + pallets.loads).toBe(all.loads);
    expect(cases.left + pallets.left).toBe(all.left);
    expect(cases.nodes.some((n) => n.id === 'out-1')).toBe(false);

    const early = flowSankey(dcRun, { to: 600 });
    const late = flowSankey(dcRun, { from: 600 });
    conserves(early);
    conserves(late);
    expect(early.to).toBeLessThan(600);
    expect(late.from).toBeGreaterThanOrEqual(600);
    // A load is in both halves only if it has events in both; what left, left once.
    expect(early.left + late.left).toBe(all.left);
    expect(early.loads + late.loads).toBeGreaterThanOrEqual(all.loads);
  });

  it('puts boxes with few loads into one "other" box and still conserves', () => {
    const all = flowSankey(dcRun);
    const f = flowSankey(dcRun, { threshold: 60 });
    conserves(f);
    const other = f.nodes.find((n) => n.id === 'other')!;
    expect(other.members!.length).toBeGreaterThan(1);
    expect(other.members).toEqual(all.nodes.filter((n) => n.in < 60).map((n) => n.id));
    expect(f.nodes.filter((n) => n.id !== 'other').every((n) => n.in >= 60)).toBe(true);
    expect(f.loads).toBe(all.loads);
    expect(f.left).toBe(all.left);
    expect(f.nodes.length).toBe(all.nodes.length - other.members!.length + 1);
    // threshold 0 changes nothing.
    expect(flowSankey(dcRun, { threshold: 0 })).toEqual(all);
  });

  it('reads an event log: exits mark what left', () => {
    const log: LogEvent[] = [
      { t: 0, load: '1', kind: 'tote', at: 'a', event: 'created' },
      { t: 1, load: '1', kind: 'tote', at: 'b', event: 'enter' },
      { t: 2, load: '1', kind: 'tote', at: 'c', event: 'consumed' },
      { t: 0.5, load: '2', kind: 'tote', at: 'a', event: 'created' },
      { t: 3, load: '2', kind: 'tote', at: 'b', event: 'enter' },
      { t: 4, load: '2', kind: 'tote', at: 'b', event: 'processed' },
    ];
    const f = flowSankey(log);
    conserves(f);
    expect(f.nodes.map((n) => [n.id, n.in, n.out, n.ended, n.left])).toEqual([
      ['a', 2, 2, 0, 0],
      ['b', 2, 1, 1, 0],
      ['c', 1, 0, 1, 1],
    ]);
    expect(f.left).toBe(1);
    expect(flowSankey(log, { exits: ['processed'] }).left).toBe(1);
    expect(flowSankey(log, { exits: ['processed'] }).nodes.find((n) => n.id === 'b')!.left).toBe(1);
    // The same from CSV text, in any row order.
    const csv = ['t,load,kind,at,event', ...[...log].reverse().map((e) => `${e.t},${e.load},${e.kind},${e.at},${e.event}`)].join('\n');
    expect(flowSankey(readEventLog(csv))).toEqual(f);
    // Unsorted input is followed in time order.
    expect(flowSankey([...log].reverse())).toEqual(f);
  });

  it('is a pure function: the same input gives the same output', () => {
    const a = runScenario(dc, { seed: 5, duration: 900, recordHistory: true });
    const b = runScenario(dc, { seed: 5, duration: 900, recordHistory: true });
    expect(JSON.stringify(flowSankey(a, { groupBy: 'kind' }))).toBe(JSON.stringify(flowSankey(b, { groupBy: 'kind' })));
    expect(JSON.stringify(sankeyLayout(flowSankey(a)))).toBe(JSON.stringify(sankeyLayout(flowSankey(b))));
    // Reading does not change the run.
    const before = a.sim.historyLog.length;
    flowSankey(a, { threshold: 40 });
    expect(a.sim.historyLog.length).toBe(before);
  });

  it('names the problem with its input', () => {
    expect(() => flowSankey(new Simulation())).toThrow(/recordHistory: true/);
    expect(() => flowSankey({} as any)).toThrow(/give a Simulation/);
    expect(() => flowSankey(dcRun, { groupby: 'kind' } as any)).toThrow(/unknown option "groupby" \(did you mean "groupBy"\?\)/);
    expect(() => flowSankey(dcRun, { groupBy: 'type' as any })).toThrow(/groupBy must be 'node', 'kind' or 'zone'/);
    expect(() => flowSankey(dcRun, { from: 100, to: 50 })).toThrow(/to \(50\) must be after from \(100\)/);
    expect(() => flowSankey(dcRun, { threshold: -1 })).toThrow(/threshold must be/);
    // Boxes wider than the drawing would stand at negative x.
    expect(() => sankeyLayout(flowSankey(dcRun), { nodeWidth: 1000 })).toThrow(/nodeWidth \(1000\) must be at most width \(600\)/);
    expect(sankeyLayout(flowSankey(dcRun), { nodeWidth: 600 }).nodes.every((n) => n.x0 >= 0)).toBe(true);
    expect(() => flowSankey(dcRun, { loadKinds: 'tote' as any })).toThrow(/loadKinds must be a list of strings/);
    expect(() => flowSankey(dcRun, { exits: ['gone'] })).toThrow(/exits is for event logs/);
    expect(() => flowSankey([{ t: NaN, load: '1', kind: 'x', at: 'a', event: 'e' }])).toThrow(/events\[0\]/);
    expect(() => flowSankey([], { groupBy: 'kind' })).toThrow(/needs kinds/);
    const named = (at: string, load: string, t = 0): LogEvent => ({ t, load, kind: 'x', at, event: 'e' });
    expect(() => flowSankey([named('other', '1'), named('other', '2'), named('b', '3'), named('c', '4')], { threshold: 2 })).toThrow(/a box is called "other"/);
    // A small box called "other" is just put in it.
    expect(flowSankey([named('other', '1'), named('b', '2'), named('c', '3')], { threshold: 2 }).nodes.map((n) => n.id)).toEqual(['other']);
  });
});

describe('sankeyLayout', () => {
  const noOverlap = (lay: ReturnType<typeof sankeyLayout>, pad: number) => {
    for (let c = 0; c < lay.columns; c++) {
      const col = lay.nodes.filter((n) => n.column === c).sort((a, b) => a.y0 - b.y0);
      for (let i = 1; i < col.length; i++) expect(col[i]!.y0, `${col[i - 1]!.id} / ${col[i]!.id}`).toBeGreaterThanOrEqual(col[i - 1]!.y1 + pad - 0.02);
    }
  };

  it('places columns in flow order, boxes apart, inside the height', () => {
    const f = flowSankey(dcRun);
    const lay = sankeyLayout(f, { width: 800, height: 400, nodePadding: 10 });
    noOverlap(lay, 10);
    for (const n of lay.nodes) {
      expect(n.y0).toBeGreaterThanOrEqual(-0.01);
      expect(n.y1).toBeLessThanOrEqual(400.01);
      expect(n.x1 - n.x0).toBe(14);
    }
    const col = (id: string) => lay.nodes.find((n) => n.id === id)!.column;
    expect(col('in-dock')).toBe(0);
    expect(col('depal')).toBeLessThan(col('in-belt'));
    expect(col('in-belt')).toBeLessThan(col('sorter'));
    // Boxes no load leaves (sinks, outbound docks) are in the last column.
    const sinks = f.nodes.filter((n) => n.out === 0 && n.arrived > 0).map((n) => n.id);
    expect(sinks.length).toBeGreaterThan(1);
    for (const id of sinks) expect(col(id), id).toBe(lay.columns - 1);
    // Also one that leaves the line early.
    const box = (id: string, x: number) => ({ id, in: x, out: 0, started: 0, arrived: 0, ended: 0, left: 0 });
    const early = sankeyLayout({
      nodes: [box('a', 4), box('b', 3), box('c', 3), box('d', 3), box('e', 1)],
      links: [
        { source: 'a', target: 'b', value: 3 },
        { source: 'b', target: 'c', value: 3 },
        { source: 'c', target: 'd', value: 3 },
        { source: 'a', target: 'e', value: 1 },
      ],
    });
    expect(early.nodes.map((n) => n.column)).toEqual([0, 1, 2, 3, 3]);
    // Forward links go left to right; others are marked back.
    for (const l of lay.links) expect(l.back || col(l.source) < col(l.target)).toBe(true);
    expect(lay.links.every((l) => /^M[\d.,-]+C/.test(l.path))).toBe(true);
    // Heights by flow: a box with more loads is taller.
    const h = (id: string) => lay.nodes.find((n) => n.id === id)!;
    expect(h('depal').y1 - h('depal').y0).toBeGreaterThan(h('in-dock').y1 - h('in-dock').y0);
  });

  it('keeps boxes apart in crowded columns and with many sizes', () => {
    const nodes = Array.from({ length: 12 }, (_, i) => ({ id: `n${i}`, in: i === 0 ? 0 : (i * 37) % 11 + 1, out: 0, started: 0, arrived: 0, ended: 0, left: 0 }));
    const links = nodes.slice(1).map((n, i) => ({ source: 'n0', target: n.id, value: n.in }));
    nodes[0]!.in = links.reduce((a, l) => a + l.value, 0);
    for (const pad of [0, 4, 30]) noOverlap(sankeyLayout({ nodes, links }, { height: 200, nodePadding: pad }), pad);
  });

  it('draws loops below the boxes', () => {
    const r = runScenario(gtp, { seed: 1, duration: 900, recordHistory: true });
    const lay = sankeyLayout(flowSankey(r), { height: 300 });
    const back = lay.links.filter((l) => l.back);
    expect(back.length).toBeGreaterThan(0);
    expect(lay.height).toBeGreaterThan(300);
    for (const l of back) expect(l.path).toMatch(/L/);
  });

  it('iterations make fewer links cross', () => {
    // Two sources and two targets given in the order that crosses: a→d and b→c, plus a filler.
    const node = (id: string, x: number) => ({ id, in: x, out: 0, started: 0, arrived: 0, ended: 0, left: 0 });
    const flow = {
      nodes: [node('a', 10), node('b', 10), node('c', 10), node('d', 10)],
      links: [
        { source: 'a', target: 'd', value: 10 },
        { source: 'b', target: 'c', value: 10 },
      ],
    };
    expect(sankeyLayout(flow, { iterations: 0 }).crossings).toBe(1);
    expect(sankeyLayout(flow).crossings).toBe(0);
    const f = flowSankey(dcRun);
    expect(sankeyLayout(f).crossings).toBeLessThanOrEqual(sankeyLayout(f, { iterations: 0 }).crossings);
  });

  it('names the problem with its input', () => {
    const f = flowSankey(dcRun);
    expect(() => sankeyLayout({} as any)).toThrow(/give what flowSankey returns/);
    expect(() => sankeyLayout(f, { width: 0 })).toThrow(/width must be a number above 0/);
    expect(() => sankeyLayout(f, { iterations: 1.5 })).toThrow(/whole number/);
    expect(() => sankeyLayout(f, { heigth: 3 } as any)).toThrow(/did you mean "height"/);
    expect(() => sankeyLayout({ nodes: f.nodes, links: [{ source: 'x', target: 'y', value: 1 }] })).toThrow(/links\[0\] goes from "x" to "y"/);
    expect(sankeyLayout({ nodes: [], links: [] })).toMatchObject({ columns: 0, nodes: [], links: [], crossings: 0 });
  });
});
