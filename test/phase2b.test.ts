// Phase 2, second part: human factors, walking graphs, near misses.
import { describe, expect, it } from 'vitest';
import { Crew, type CrewOptions, Fleet, ProximityMonitor, Rng, Simulation, Sink, Source, vec3 } from '../src/core/index.js';
import { shortestTree } from '../src/core/shortest.js';
import { validateScenario } from '../src/scenario/index.js';

/** A crew of people standing at the origin and `n` tasks there at t = 0; returns each task's finish time and person. */
function tasksAtHome(opts: Partial<CrewOptions>, n: number, work = 60) {
  const sim = new Simulation({ seed: 1, dt: 0.5 });
  const crew = new Crew(sim, { id: 'crew', home: vec3(), size: 1, route: 'straight', ...opts });
  const done: { t: number; person: number; needs?: string }[] = [];
  for (let i = 0; i < n; i++) {
    const needs = opts.skills ? (i % 2 ? 'b' : 'a') : undefined;
    crew.request({ at: crew.members[0]!.pos, work, needs, onDone: (s, person) => done.push({ t: s.time, person, needs }) });
  }
  return { sim, crew, done };
}

describe('human factors', () => {
  it('learning curve: the k-th task takes first × the base, the extra halving every halfLife tasks', () => {
    const { sim, done } = tasksAtHome({ learning: { first: 2, halfLife: 5 } }, 12);
    sim.run(3 * 3600);
    expect(done.length).toBe(12);
    let prev = 0;
    done.forEach((d, k) => {
      expect(d.t - prev).toBeCloseTo(60 * (1 + 2 ** (-k / 5)), 6);
      prev = d.t;
    });
  });

  it('fatigue: work slows with hours worked since the last break', () => {
    const { sim, done } = tasksAtHome({ fatigue: 0.2 }, 60);
    sim.run(3 * 3600);
    let prev = 0;
    let worked = 0;
    for (const d of done.slice(0, 40)) {
      const dur = d.t - prev;
      expect(dur).toBeCloseTo(60 * (1 + 0.2 * (worked / 3600)), 6);
      worked += dur;
      prev = d.t;
    }
  });

  it('breaks: after `after` seconds of work a break of `length`, which resets fatigue', () => {
    const { sim, done } = tasksAtHome({ breaks: { after: 600, length: 300 }, fatigue: 0.5 }, 30);
    sim.run(3 * 3600);
    expect(sim.metrics.count('crew.breaks')).toBeGreaterThanOrEqual(2);
    const gaps = done.slice(1).map((d, i) => d.t - done[i]!.t);
    // Ten tasks (600 s), then a 300 s break before the 11th finishes after its 60 s.
    expect(gaps[9]).toBeCloseTo(300 + 60, 6);
    // Fatigue starts again from zero after the break.
    expect(gaps[10]).toBeCloseTo(60 * (1 + (0.5 * 60) / 3600), 6);
  });

  it('shifts: nobody works off shift; people come back at the next start', () => {
    const sim = new Simulation({ seed: 2, dt: 1 });
    const crew = new Crew(sim, { id: 'crew', home: vec3(), size: 2, route: 'straight', shifts: [[0, 3600], [7200, 10800]] });
    const finished: number[] = [];
    new Source(sim, {
      id: 'src',
      interval: 30,
      output: { id: 'tasker', canAccept: () => true, accept: () => crew.request({ at: vec3(2, 0, 0), work: 50, onDone: (s) => finished.push(s.time) }), outlets: () => [] } as never,
    });
    let states: string[] = [];
    sim.at(9000, () => (states = crew.members.map((m) => m.state)));
    sim.run(3 * 3600);
    // A task started just before the end may finish a little after it.
    expect(finished.filter((t) => t > 3600 + 120 && t < 7200).length).toBe(0);
    expect(finished.filter((t) => t >= 7200).length).toBeGreaterThan(20);
    expect(states.every((st) => st !== 'off')).toBe(true);
    expect(crew.members.every((m) => m.state === 'off')).toBe(true);
    expect(sim.metrics.stat('crew.offShift').count).toBe(2);
    expect(crew.onShift(5000)).toBe(false);
    expect(crew.onShift(86400 + 100)).toBe(true);
  });

  it('skills: tasks that need a skill go only to people who have it', () => {
    const sim = new Simulation({ seed: 1, dt: 0.5 });
    const crew = new Crew(sim, { id: 'crew', home: vec3(), size: 2, route: 'straight', skills: [['a'], ['b']] });
    const done: { person: number; needs: string }[] = [];
    for (let i = 0; i < 20; i++) {
      const needs = i % 3 ? 'a' : 'b';
      crew.request({ at: vec3(i % 4, 0, 0), work: 30, needs, onDone: (_s, person) => done.push({ person, needs }) });
    }
    sim.run(3600);
    expect(done.length).toBe(20);
    for (const d of done) expect(d.person).toBe(d.needs === 'a' ? 0 : 1);
  });

  it('walking graph: people walk along the lanes, not across', () => {
    const sim = new Simulation({ seed: 1, dt: 0.1 });
    const crew = new Crew(sim, {
      id: 'crew',
      home: vec3(0, 0, 0),
      size: 1,
      walkGraph: { waypoints: { a: vec3(0, 0, 0), corner: vec3(10, 0, 0), b: vec3(10, 0, 10) }, lanes: [['a', 'corner'], ['corner', 'b']] },
    });
    let mid: { x: number; z: number } | null = null;
    crew.request({ at: vec3(10, 0, 10), work: 1 });
    sim.at(8, () => (mid = { ...crew.members[0]!.pos }));
    sim.run(60);
    expect(crew.members[0]!.walked).toBeCloseTo(20, 6);
    // About 8 s at 1.2 m/s: some 9.5 m along the first lane, not cutting the corner.
    expect(mid!.z).toBeCloseTo(0, 6);
    expect(Math.abs(mid!.x - 9.5)).toBeLessThan(0.2);
    expect(crew.distance(vec3(0, 0, 0), vec3(10, 0, 10))).toBeCloseTo(20, 6);
  });

  it('scenario files take the new crew fields and check them', () => {
    const spec = {
      version: 1,
      nodes: [
        { type: 'crew', id: 'c', home: [0, 0, 0], size: 2, shifts: [[21600, 50400]], breaks: { after: 7200, length: 900 }, fatigue: 0.03, learning: { first: 1.5, halfLife: 20 }, skills: [['pick'], ['pick', 'pack']] },
        { type: 'sink', id: 'out' },
        { type: 'station', id: 's', position: [0, 0, 0], processTime: 10, crew: 'c', crewSkill: 'pack', output: 'out' },
      ],
    };
    expect(validateScenario(spec)).toEqual([]);
    const bad = structuredClone(spec) as { nodes: Record<string, unknown>[] };
    bad.nodes[0]!.shifts = [[0, 90000]];
    bad.nodes[0]!.learning = { first: 0.5, halfLife: 3 };
    expect(validateScenario(bad).map((i) => i.path)).toEqual(['nodes[0].shifts', 'nodes[0].learning']);
  });
});

describe('near misses', () => {
  /** One vehicle shuttling between x = 0 and x = 20 along z = 0, a person standing at (10, 0, dz). */
  function crossing(dz: number) {
    const sim = new Simulation({ seed: 1, dt: 0.02 });
    const crew = new Crew(sim, { id: 'crew', home: vec3(10, 0, dz), size: 1 });
    const fleet = new Fleet(sim, { id: 'amr', vehicles: 1, speed: 1, handlingTime: 1, waypoints: { a: vec3(0, 0, 0), b: vec3(20, 0, 0) }, lanes: [['a', 'b']], homes: ['a'] });
    const out = new Sink(sim, { id: 'out' });
    const pick = fleet.addPickup({ id: 'pick', at: 'b' });
    fleet.addDropoff({ id: 'drop', at: 'a', output: out });
    new Source(sim, { id: 'src', output: pick, interval: 1e9, limit: 1 });
    const mon = new ProximityMonitor(sim, { crews: [crew], fleets: [fleet], radius: 1 });
    sim.run(120);
    return { sim, mon };
  }

  it('counts each pass within the radius once, with its closest approach', () => {
    const near = crossing(0.6);
    expect(near.mon.count).toBe(2);
    expect(near.sim.metrics.stat('safety.closestApproach').count).toBe(2);
    for (const e of near.mon.events) {
      expect(e.distance).toBeCloseTo(0.6, 2);
      expect(e.person).toBe('crew/0');
      expect(e.vehicle).toBe('amr/0');
    }
    expect(crossing(1.5).mon.count).toBe(0);
  });

  it('counts people entering vehicle lanes', () => {
    const sim = new Simulation({ seed: 1, dt: 0.02 });
    const crew = new Crew(sim, { id: 'crew', home: vec3(10, 0, 3), size: 1, route: 'straight', returnHome: true });
    const fleet = new Fleet(sim, { id: 'amr', vehicles: 1, waypoints: { a: vec3(0, 0, 0), b: vec3(20, 0, 0) }, lanes: [['a', 'b']] });
    const mon = new ProximityMonitor(sim, { crews: [crew], fleets: [fleet] });
    // Across the lane and back.
    crew.request({ at: vec3(10, 0, -3), work: 5 });
    sim.run(60);
    expect(sim.metrics.count('safety.laneEntries')).toBe(2);
    expect(mon.count).toBe(0);
  });
});

describe('route search', () => {
  /** The original O(n²) scan, as a reference. */
  function scan(n: number, adj: { to: number; len: number }[][], a: number, avoid: number) {
    const dist = new Float64Array(n).fill(Infinity);
    const prev = new Int32Array(n).fill(-1);
    const done = new Uint8Array(n);
    dist[a] = 0;
    for (;;) {
      let u = -1;
      for (let i = 0; i < n; i++) if (!done[i] && dist[i]! < Infinity && (u < 0 || dist[i]! < dist[u]!)) u = i;
      if (u < 0) break;
      done[u] = 1;
      for (const e of adj[u]!) {
        if (e.to === avoid) continue;
        const d = dist[u]! + e.len;
        if (d < dist[e.to]!) {
          dist[e.to] = d;
          prev[e.to] = u;
        }
      }
    }
    return { dist, prev };
  }

  it('the heap search gives exactly the same trees as the scan, ties included', () => {
    const rng = new Rng(4);
    for (let g = 0; g < 200; g++) {
      const n = 2 + rng.int(0, 60);
      const adj: { to: number; len: number }[][] = Array.from({ length: n }, () => []);
      const edges = rng.int(n, n * 4);
      for (let k = 0; k < edges; k++) {
        const a = rng.int(0, n - 1);
        const b = rng.int(0, n - 1);
        // Small whole lengths: many equal-length paths.
        const len = rng.int(1, 3);
        adj[a]!.push({ to: b, len });
        if (rng.chance(0.7)) adj[b]!.push({ to: a, len });
      }
      const a = rng.int(0, n - 1);
      const avoid = rng.chance(0.3) ? rng.int(0, n - 1) : -1;
      const x = shortestTree(n, adj, a, avoid);
      const y = scan(n, adj, a, avoid);
      expect([...x.dist]).toEqual([...y.dist]);
      expect([...x.prev]).toEqual([...y.prev]);
    }
  });
});

describe('overlays', () => {
  it('agent, near-miss and decision markers describe the scene', async () => {
    const { agentMarkers, nearMissMarkers, decisionMarkers, combineMarkers, recordPolicy, emptyLog } = await import('../src/ai/index.js');
    const { fleetNearestIdle } = await import('../src/core/index.js');
    const sim = new Simulation({ seed: 1, dt: 0.02 });
    const crew = new Crew(sim, { id: 'crew', home: vec3(10, 0, 0.6), size: 1 });
    const log = emptyLog();
    const fleet = new Fleet(sim, { id: 'amr', vehicles: 1, speed: 1, handlingTime: 1, waypoints: { a: vec3(0, 0, 0), b: vec3(20, 0, 0) }, lanes: [['a', 'b']], homes: ['a'], policy: recordPolicy(fleetNearestIdle, log) });
    const out = new Sink(sim, { id: 'out' });
    const pick = fleet.addPickup({ id: 'pick', at: 'b' });
    fleet.addDropoff({ id: 'drop', at: 'a', output: out });
    new Source(sim, { id: 'src', output: pick, interval: 1e9, limit: 1 });
    const mon = new ProximityMonitor(sim, { crews: [crew], fleets: [fleet] });
    sim.run(12);
    const all = combineMarkers(agentMarkers([fleet, crew]), nearMissMarkers(mon), decisionMarkers(fleet, log))(sim);
    const texts = all.map((m) => m.text);
    expect(texts).toContain('crew/0 · idle');
    expect(texts.some((t) => t.startsWith('amr/0 · '))).toBe(true);
    expect(texts.some((t) => /^near miss 0\.6\d m · crew\/0 \/ amr\/0$/.test(t))).toBe(true);
    expect(texts.some((t) => t.startsWith('→ pick'))).toBe(true);
    expect(agentMarkers([crew], { text: () => null })(sim)).toEqual([]);
  });
});
