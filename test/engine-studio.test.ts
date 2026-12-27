// Three points found while building scenarios in a host app: a workstation's utilisation KPI, a source
// turning away bunched arrivals (by design, now explained), and a track with no exits that fills unannounced.
import { describe, expect, it } from 'vitest';
import { Path, Simulation, Sink, Source, vec3 } from '../src/core/index.js';
import type { Workstation } from '../src/core/equipment/workstation.js';
import { FlowMonitor, sanityChecks } from '../src/ai/index.js';
import { runScenario, staticChecks } from '../src/scenario/index.js';

const belt = (id: string, exits?: string[]) => ({ type: 'track', id, path: { start: [0, 0.8, 0], segments: [{ straight: 5 }] }, ...(exits ? { exits } : {}) });

describe('host scenario points', () => {
  it('reads a utilisation KPI on a workstation instead of throwing "Unknown node"', () => {
    // A workstation is equipment, not a flow node (its ports are): the KPI looked it up among the flow nodes only.
    const { sim, built } = runScenario({
      version: 1,
      duration: 600,
      seed: 1,
      nodes: [
        { type: 'source', id: 'totes', interval: 30, output: 'ws.source', load: { kind: 'tote', data: { sku: 'A' } } },
        { type: 'source', id: 'orders', interval: 30, output: 'ws.order', load: { kind: 'tote', data: { need: { A: 2 } } } },
        { type: 'workstation', id: 'ws', position: [6, 0.8, 0], pickTime: 3, sourceOutput: 'out', orderOutput: 'out' },
        { type: 'sink', id: 'out' },
      ],
      kpis: [{ name: 'ws busy', utilisation: 'ws' }],
    });
    const ws = built.equipment.find((e) => e.id === 'ws') as Workstation;
    const u = built.kpis[0]!.value(sim);
    expect(u).toBeGreaterThan(0.1);
    expect(u).toBe(ws.utilisation());
  });

  it('turns away a third arrival that comes while the second still waits for the belt start, and says why', () => {
    // A source keeps one arrival waiting; a 0.6 m tote clears a 0.8 m/s belt's start after (0.6 + 0.05) / 0.8 s.
    const sim = new Simulation({ seed: 1 });
    const out = new Sink(sim, { id: 'out' });
    const track = sim.track({ id: 'belt', path: Path.line(vec3(0, 0.8, 0), vec3(10, 0.8, 0)) }).connect(out);
    const gaps = [0.3, 0.3, 100];
    new Source(sim, { id: 'in', output: track, interval: () => gaps.shift() ?? Infinity });
    const monitor = new FlowMonitor(sim);
    sim.run(30);
    expect(sim.metrics.count('in.blocked')).toBe(1);
    expect(sim.loadsCreated).toBe(2); // the dropped one was never made
    const c = sanityChecks(sim, monitor).find((x) => x.name === 'arrivals turned away')!;
    expect(c.status).toBe('warn');
    expect(c.detail).toContain('keeps one arrival waiting');
    expect(c.detail).toContain('processTime 0');
  });

  it('keeps bunched arrivals with a station as a queue before the belt', () => {
    const run = (queue: boolean) =>
      runScenario({
        version: 1,
        duration: 3600,
        seed: 3,
        nodes: [
          { type: 'source', id: 'in', rate: 360, output: queue ? 'q' : 'belt', load: { kind: 'tote' } },
          ...(queue ? [{ type: 'station', id: 'q', position: [-1, 0.8, 0], capacity: 4, processTime: 0, output: 'belt' }] : []),
          belt('belt', ['out']),
          { type: 'sink', id: 'out' },
        ],
      }).sim.metrics.count('in.blocked');
    expect(run(false)).toBeGreaterThan(0);
    expect(run(true)).toBe(0);
  });

  it('does not warn about "station places" on a queue station (processTime 0), but still on one doing work', () => {
    const places = (processTime: unknown) => {
      const { sim } = runScenario({
        version: 1,
        duration: 900,
        seed: 3,
        nodes: [
          { type: 'source', id: 'in', rate: 360, output: 'q', load: { kind: 'tote' } },
          { type: 'station', id: 'q', position: [-1, 0.8, 0], capacity: 4, processTime, output: 'belt' },
          belt('belt', ['out']),
          { type: 'sink', id: 'out' },
        ],
      });
      return sanityChecks(sim, new FlowMonitor(sim)).find((c) => c.name === 'station places');
    };
    expect(places(0)).toBeUndefined();
    expect(places({ const: 0 })).toBeUndefined();
    expect(places(2)?.status).toBe('warn');
    expect(places({ uniform: [0, 1] })?.status).toBe('warn');
  });

  it('warns about a track with no exits that something leads into', () => {
    const scenario = (exits?: string[], fed = true) => ({
      version: 1,
      duration: 60,
      nodes: [{ type: 'source', id: 'in', interval: 5, output: fed ? 'belt' : 'out' }, belt('belt', exits), { type: 'sink', id: 'out' }],
    });
    const deadEnd = (s: unknown) => staticChecks(s).filter((c) => c.name === 'settings' && c.detail.includes('no exits'));
    const [w] = deadEnd(scenario());
    expect(w?.status).toBe('warn');
    expect(w?.detail).toMatch(/^belt: the track has no exits/);
    expect(deadEnd(scenario([]))).toHaveLength(1);
    // Connected, or nothing leads into it (a belt drawn for show): no warning.
    expect(deadEnd(scenario(['out']))).toEqual([]);
    expect(deadEnd(scenario(undefined, false))).toEqual([]);
    // A track whose own fields repeat its id does not lead into itself.
    expect(deadEnd({ ...scenario(undefined, false), nodes: [...scenario(undefined, false).nodes.slice(0, 1), { ...belt('roller'), style: 'roller' }, { type: 'sink', id: 'out' }] })).toEqual([]);
  });

  it('does not count an aisle nothing releases from as feeding its outfeed track', () => {
    const scenario = (released: boolean) => ({
      version: 1,
      duration: 60,
      nodes: [
        { type: 'source', id: 'in', interval: 20, output: 'infeed', load: { kind: 'tote', data: { sku: 1 } } },
        { ...belt('infeed'), exits: ['a1'] },
        { type: 'aisle', id: 'a1', position: [6, 0, 0], levels: 2, bays: 5, output: 'outfeed' },
        belt('outfeed'),
        { type: 'station', id: 'pick', position: [0, 0.8, 4], processTime: 5, output: 'done' },
        { type: 'sink', id: 'done' },
      ],
      ...(released ? { demand: [{ type: 'orders', rate: 60, skus: { count: 1 }, release: { from: ['a1'], to: ['pick'] } }] } : {}),
    });
    const deadEnd = (s: unknown) => staticChecks(s).filter((c) => c.name === 'settings' && c.detail.includes('no exits'));
    expect(deadEnd(scenario(false))).toEqual([]);
    expect(deadEnd(scenario(true)).map((c) => c.detail)).toEqual([expect.stringMatching(/^outfeed: the track has no exits/)]);
  });
});
