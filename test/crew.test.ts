import { describe, expect, it } from 'vitest';
import { Crew, Path, Simulation, Sink, Source, Station, utilisationReport, vec3 } from '../src/core/index.js';

describe('Crew', () => {
  it('walks to work along aisles, then works; the nearest free person goes', () => {
    const sim = new Simulation({ seed: 1 });
    const crew = new Crew(sim, { id: 'crew', home: vec3(0, 0, 0), size: 1, speed: 1 });
    const log: string[] = [];
    crew.request({ at: vec3(3, 0, 4), work: 5, onArrive: (s) => log.push(`arrive ${s.time.toFixed(1)}`), onDone: (s) => log.push(`done ${s.time.toFixed(1)}`) });
    sim.run(3.5);
    expect(crew.members[0]!.state).toBe('walking');
    expect(crew.members[0]!.pos.x).toBeCloseTo(3, 1); // x first
    expect(crew.members[0]!.pos.z).toBeCloseTo(0.5, 1);
    sim.run(20);
    expect(log).toEqual(['arrive 7.0', 'done 12.0']); // 3 + 4 m at 1 m/s, then 5 s
    expect(crew.members[0]!.walked).toBeCloseTo(7);
    expect(sim.metrics.stat('crew.walkTime').mean).toBeCloseTo(7);
  });

  it('queues work by priority, then age', () => {
    const sim = new Simulation({ seed: 1 });
    const crew = new Crew(sim, { id: 'crew', home: vec3(), size: 1, route: 'straight' });
    const order: string[] = [];
    const t = (name: string, priority = 0) => ({ at: vec3(), work: 1, priority, onDone: () => order.push(name) });
    crew.request(t('first'));
    crew.request(t('low'));
    crew.request(t('high', 5));
    crew.request(t('low2'));
    sim.run(10);
    expect(order).toEqual(['first', 'high', 'low', 'low2']);
  });

  it('staffs stations: fewer people than stations means operator waits and walking, deterministically', () => {
    const run = (people: number) => {
      const sim = new Simulation({ seed: 3 });
      const crew = new Crew(sim, { id: 'crew', home: vec3(0, 0, 4), size: people });
      const done = new Sink(sim, { id: 'done' });
      const stations = [0, 6, 12, 18].map((x, i) => new Station(sim, { id: `s${i}`, position: vec3(x, 0.8, 0), processTime: 20, crew, output: done }));
      stations.forEach((st, i) => {
        const feed = sim.track({ id: `f${i}`, path: Path.line(vec3(st.frame.origin.x, 0.8, -4), vec3(st.frame.origin.x, 0.8, -0.6)) }).connect(st);
        new Source(sim, { id: `in${i}`, output: feed, interval: (s) => s.rng.exp(60) });
      });
      sim.run(3600);
      return { sim, crew };
    };
    const two = run(2);
    const four = run(4);
    expect(two.sim.metrics.count('done.consumed')).toBeLessThanOrEqual(four.sim.metrics.count('done.consumed'));
    expect(two.sim.metrics.stat('s0.operatorWait').mean).toBeGreaterThan(four.sim.metrics.stat('s0.operatorWait').mean);
    expect(two.crew.utilisation()).toBeGreaterThan(four.crew.utilisation());
    expect(two.crew.walkShare()).toBeGreaterThan(0);
    expect(utilisationReport(two.sim).map((b) => b.id)).toContain('crew/person/1');
    const again = run(2);
    expect(again.sim.metrics.count('done.consumed')).toBe(two.sim.metrics.count('done.consumed'));
    expect(again.crew.members.map((m) => m.walked)).toEqual(two.crew.members.map((m) => m.walked));
  });
});

describe('crew in a scenario', () => {
  it('builds crews from JSON, wherever they are listed, and reports their utilisation', async () => {
    const { runScenario, validateScenario } = await import('../src/core/index.js');
    const spec = {
      version: 1,
      seed: 2,
      nodes: [
        { type: 'source', id: 'in', output: 'feed', interval: { exp: 40 } },
        { type: 'track', id: 'feed', path: { start: [0, 0.8, 0], segments: [{ straight: 3 }] }, exits: ['st'] },
        { type: 'station', id: 'st', position: [3.6, 0.8, 0], processTime: 25, output: 'out', crew: 'team', columns: 1, slotPitch: 0.7 },
        { type: 'sink', id: 'out' },
        { type: 'crew', id: 'team', home: [10, 0, 5], size: 1 },
      ],
      kpis: [{ name: 'Crew busy', utilisation: 'team' }],
    };
    expect(validateScenario(spec)).toEqual([]);
    expect(validateScenario({ ...spec, nodes: spec.nodes.map((n) => (n.id === 'st' ? { ...n, crew: 'nobody' } : n)) }).map((i) => i.path)).toContain('nodes[2].crew');
    const { sim, built } = runScenario(spec, { duration: 3600 });
    expect(sim.metrics.count('out.consumed')).toBeGreaterThan(30);
    const busy = built.kpis[0]!.value(sim);
    expect(busy).toBeGreaterThan(0.3);
    expect(busy).toBeLessThan(1);
    expect(sim.metrics.stat('st.operatorWait').mean).toBeGreaterThanOrEqual(0);
  });
});
