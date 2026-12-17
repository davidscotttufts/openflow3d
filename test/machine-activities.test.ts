import { describe, expect, it } from 'vitest';
import { type Activity, Simulation, Sink, VerticalLift, Workstation, buildScenario, vec3 } from '../src/core/index.js';
import { recordActivities } from '../src/operations/index.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;
const { readFileSync } = await ((m: string) => import(m) as Promise<Loose>)('node:fs');

/** Run a scenario with every activity noted, and the log of them. */
const run = (nodes: Loose[], t: number, start?: (sim: Simulation, built: Loose) => void) => {
  const spec = { version: 1, dt: 0.1, nodes } as Loose;
  const sim = new Simulation({ seed: 1, dt: 0.1 });
  const built: Loose = buildScenario(sim, spec);
  const log = recordActivities(sim);
  start?.(sim, built);
  sim.run(t);
  return { sim, built, log };
};
const times = (a: Activity) => [a.began, a.reached, a.lifted, a.delivered, a.ended];

describe('what machines do is recorded', () => {
  it('a storage aisle: lift and shuttle store, then retrieve, each in order of time', () => {
    const acts: Activity[] = [];
    const { log, sim, built } = run([{ type: 'aisle', id: 'rack', position: [0, 0, 0], levels: 2, bays: 6, output: 'out' }, { type: 'sink', id: 'out' }], 60, (s, b) => {
      s.on('activity', (a) => void acts.push(a));
      b.nodes.get('rack').accept(s.createLoad({ data: { order: 'orders/4' } }));
    });
    expect(log.rows().map((r) => [r.work, r.actor.replace(/\d+$/, 'n')])).toEqual([['store', 'rack/lift/n'], ['store', 'rack/shuttle/n']]);
    const aisle = built.nodes.get('rack');
    expect(aisle.stored).toBe(1);
    aisle.retrieveWhere(() => true);
    sim.run(60);
    expect(log.rows({ work: 'retrieve' }).map((r) => r.actor.split('/')[1])).toEqual(['shuttle', 'lift']);
    expect(log.rows({ order: 'orders/4' })).toHaveLength(4);
    for (const a of acts) {
      const t = times(a);
      expect(t.every((x) => x !== undefined)).toBe(true);
      expect([...t].sort((p, q) => p! - q!)).toEqual(t);
    }
    // The log's busy time is the machine's own.
    const spent = log.rows({ actor: 'rack/lift/0' }).concat(log.rows({ actor: 'rack/lift/1' })).reduce((n, r) => n + r.end! - r.start, 0);
    const busy = Array.from({ length: aisle.liftCount }, (_, i) => aisle.liftBusyTime(i) as number).reduce((a, b) => a + b, 0);
    expect(spent).toBeCloseTo(busy, 6);
  });

  it('a lift that carries two gives a row for each, with the wait at the inlet', () => {
    const sim = new Simulation({ seed: 1, dt: 0.1 });
    const up = new Sink(sim, { id: 'up', position: vec3(5, 4, 0) });
    const lift = new VerticalLift(sim, { id: 'lift', position: vec3(0, 0, 0), levels: [0, 4], carriage: { loads: 2 }, output: (k) => (k === 1 ? up : null) });
    const log = recordActivities(sim);
    for (let i = 0; i < 2; i++) lift.inlet(0).accept(sim.createLoad({ dest: 'up' }));
    sim.run(60);
    const rows = log.rows({ work: 'ride' });
    expect(rows.map((r) => [r.actor, r.place, r.to, r.asked])).toEqual([['lift', 'lift.in0', 'up', 0], ['lift', 'lift.in0', 'up', 0]]);
    expect(rows[0]!.end).toBeGreaterThan(rows[1]!.start);
    expect(rows.every((r) => r.travel > 0 && r.handling > 0)).toBe(true);
  });

  it('a palletizer stacks loads, a depalletizer empties pallets', () => {
    const { log } = run(
      [
        { type: 'palletizer', id: 'pal', position: [0, 0, 0], perLayer: 2, layers: 1, cycleTime: 3, output: 'depal' },
        { type: 'depalletizer', id: 'depal', position: [5, 0, 0], cycleTime: 4, output: 'out' },
        { type: 'sink', id: 'out' },
        { type: 'source', id: 'in', interval: 5, limit: 2, output: 'pal' },
      ],
      60,
    );
    expect(log.rows({ actor: 'pal' }).map((r) => [r.work, r.end! - r.start])).toEqual([['stack', expect.closeTo(3, 5)], ['stack', expect.closeTo(3, 5)]]);
    const [emptied] = log.rows({ work: 'unstack' });
    expect(emptied).toMatchObject({ actor: 'depal', loadKind: 'pallet' });
    expect(emptied!.end! - emptied!.start).toBeCloseTo(8, 5);
  });

  it('a workstation: one row for each line, about the order, with its SKU', () => {
    const sim = new Simulation({ seed: 1, dt: 0.1 });
    const ws = new Workstation(sim, { id: 'gtp', position: vec3(0, 0, 0), pickTime: 6 });
    const log = recordActivities(sim);
    ws.orderPort.accept(sim.createLoad({ data: { need: { A: 2 }, order: 'orders/7' } }));
    ws.sourcePort.accept(sim.createLoad({ data: { sku: 'A' } }));
    sim.run(60);
    expect(log.rows({ work: 'pick' })).toEqual([expect.objectContaining({ kind: 'process', actor: 'gtp', sku: 'A', orders: ['orders/7'], handling: expect.closeTo(12, 5) })]);
  });

  it('a truck: each load out of it, each load into it', () => {
    const { log } = run(
      [
        { type: 'dock', id: 'in', position: [0, 0, 0], mode: 'inbound', interval: 5000, capacity: 3, maneuverTime: 10, handlingTime: 20, output: 'out' },
        { type: 'dock', id: 'out', position: [9, 0, 0], mode: 'outbound', interval: 5000, capacity: 3, maneuverTime: 10 },
      ],
      300,
    );
    const un = log.rows({ work: 'unload' });
    expect(un.map((r) => [r.actor, Math.round(r.end! - r.start)])).toEqual([['in', 20], ['in', 20], ['in', 20]]);
    const on = log.rows({ work: 'load' });
    expect(on.map((r) => r.load)).toEqual(un.map((r) => r.load));
    expect(on.every((r) => r.end! >= r.start)).toBe(true);
  });

  it('only watches: every bundled scenario with machines ends the same with it', () => {
    const seen = new Set<string>();
    for (const n of ['distribution-centre', 'goods-to-person', 'fulfilment-centre']) {
      const spec = JSON.parse(readFileSync(new URL(`../examples/scenarios/${n}.json`, import.meta.url), 'utf8'));
      const end = (watch: boolean) => {
        const sim = new Simulation({ seed: spec.seed, dt: spec.dt, streams: spec.streams });
        buildScenario(sim, spec);
        const log = watch ? recordActivities(sim) : undefined;
        sim.run(240);
        for (const r of log?.rows() ?? []) if (r.work) seen.add(r.work);
        return [sim.metrics.snapshot(), sim.loadsCreated, sim.rng.getState()];
      };
      expect(end(true), n).toEqual(end(false));
    }
    expect([...seen].sort()).toEqual(['retrieve', 'ride', 'stack', 'store', 'unload', 'unstack']);
  }, 50_000);
});
