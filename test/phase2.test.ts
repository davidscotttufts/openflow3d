// Phase 2 of the AI roadmap: agents, recorded decisions, outside deciders.
import { describe, expect, it } from 'vitest';
import { runYielding } from './helpers/yielding.js';
import { type FleetFn, makeFleetRun } from './helpers/phase2.js';
import { DecisionDriver, DivergenceError, ReplayCursor, crewAgents, emptyLog, fleetAgents, languageModelDecider, recordPolicy, replayPolicy, runDecisions, runDecisionsSync } from '../src/ai/index.js';
import { Crew, type CrewPolicy, type FleetPolicy, Path, Simulation, Sink, Source, Station, fleetRandom, vec3 } from '../src/core/index.js';

const run: FleetFn = makeFleetRun();

describe('agents', () => {
  it('fleet agents with no policies of their own behave exactly like the pool', async () => {
    expect(await run.fingerprintAsync(() => fleetAgents())).toBe(await run.fingerprintAsync());
    expect(await run.fingerprintAsync(() => fleetAgents(), 'fulfilment', 600)).toBe(await run.fingerprintAsync(undefined, 'fulfilment', 600));
  }, 60_000);

  it('crew agents with no policies of their own behave exactly like the pool', async () => {
    const crewRun = async (policy?: CrewPolicy) => {
      const sim = new Simulation({ seed: 3 });
      const crew = new Crew(sim, { id: 'crew', home: vec3(0, 0, 4), size: 2, policy });
      const done = new Sink(sim, { id: 'done' });
      [0, 6, 12, 18].forEach((x, i) => {
        const st = new Station(sim, { id: `s${i}`, position: vec3(x, 0.8, 0), processTime: 20, crew, crewPriority: i % 2, output: done });
        const feed = sim.track({ id: `f${i}`, path: Path.line(vec3(x, 0.8, -4), vec3(x, 0.8, -0.6)) }).connect(st);
        new Source(sim, { id: `in${i}`, output: feed, interval: (s) => s.rng.exp(45) });
      });
      await runYielding(sim, 3600);
      return JSON.stringify([sim.metrics.snapshot(), crew.members.map((m) => m.walked)]);
    };
    const agents = crewAgents();
    expect(await crewRun(agents)).toBe(await crewRun());
    expect(agents.agents.map((a) => a.id)).toEqual(['crew/0', 'crew/1']);
    // A person who never volunteers is never granted a new task.
    const lazy = crewAgents({ policyFor: (a) => (a.index === 1 ? { propose: () => null } : undefined) });
    await crewRun(lazy);
    expect(lazy.granted.get('crew/1') ?? 0).toBe(0);
    expect(lazy.granted.get('crew/0')).toBeGreaterThan(0);
  }, 60_000); // about a second alone, past the 5 s default under load

  it('a vehicle that always declines is never sent; attributes are seeded and do not change the run', async () => {
    const lazy = fleetAgents({ policyFor: (a) => (a.index === 0 ? { propose: () => null } : undefined) });
    await run.fingerprintAsync(() => lazy);
    expect(lazy.granted.has(lazy.agents[0]!.id)).toBe(false);
    expect(lazy.granted.size).toBeGreaterThan(0);

    const attrs = () => fleetAgents({ attributes: (_a, rng) => ({ skill: rng.range(0.8, 1.2) }) });
    const a1 = attrs();
    const fp = await run.fingerprintAsync(() => a1);
    expect(fp).toBe(await run.fingerprintAsync());
    const a2 = attrs();
    await run.fingerprintAsync(() => a2);
    expect(a2.agents.map((a) => a.attrs.skill)).toEqual(a1.agents.map((a) => a.attrs.skill));
    expect(new Set(a1.agents.map((a) => a.attrs.skill)).size).toBe(a1.agents.length);
  }, 60_000); // about a second alone, past the 5 s default under load
});

describe('recording and replay', () => {
  it('replays a random policy exactly, and detects a changed model', () => {
    const log = emptyLog();
    const recorded = run.fingerprint(() => recordPolicy(fleetRandom, log));
    expect(log.records.length).toBeGreaterThan(10);
    expect(JSON.parse(JSON.stringify(log))).toEqual(log);
    const cursor = new ReplayCursor(log);
    expect(run.fingerprint(() => replayPolicy(log, fleetRandom, cursor))).toBe(recorded);
    expect(cursor.done).toBe(true);
    // Slower vehicles: the run asks different questions at different times.
    expect(() => run.fingerprint(() => replayPolicy(log, fleetRandom), 'distribution', 1800, { speed: 0.7 })).toThrow(DivergenceError);
  }, 60_000); // about a second alone, past the 5 s default under load
});

describe('decision driver', () => {
  const nearest = (req: Parameters<Parameters<typeof runDecisionsSync>[1]>[0]) => {
    if (req.point !== 'assign') return undefined;
    const v = req.view as import('../src/ai/index.js').AssignView;
    const p = v.pickups.reduce((a, b) => (b.oldestWait > a.oldestWait ? b : a));
    const veh = v.vehicles.reduce((a, b) => ((b.distance[p.id] ?? Infinity) < (a.distance[p.id] ?? Infinity) ? b : a));
    return { pickup: p.id, vehicle: veh.index };
  };

  it('a crew answer names the task as listed when asked, even if the list has changed since', () => {
    const sim = new Simulation({ seed: 1, dt: 0.5 });
    const crew = new Crew(sim, { id: 'crew', home: vec3(), size: 1 });
    const driver = new DecisionDriver(sim);
    const policy = driver.crew() as Required<CrewPolicy>;
    const task = (x: number) => ({ task: { at: vec3(x, 0, 0), work: 1 }, since: 0 }) as unknown as import('../src/core/equipment/crew.js').WaitingTask;
    const [a, b, c] = [task(1), task(2), task(3)];
    const obs = (waiting: unknown[]) => ({ crew, person: crew.members[0]!, waiting }) as unknown as Parameters<NonNullable<CrewPolicy['chooseTask']>>[0];
    expect(policy.chooseTask(obs([a, b, c]), { sim } as never)).toBeNull();
    driver.answer(driver.pending[0]!.id, 2); // task c
    // Before it is applied, task a is taken (by someone else): c is now second.
    expect(policy.chooseTask(obs([b, c]), { sim } as never)).toBe(1);
  });

  it('hands fleet decisions out, runs reproducibly, and the recording replays without the decider', () => {
    const go = () => {
      const log = emptyLog();
      const fp = run.fingerprintDriven((driver) => recordPolicy(driver.fleet(), log), (driver, until) => runDecisionsSync(driver, nearest, until));
      return { fp, log };
    };
    const a = go();
    const b = go();
    expect(a.fp.text).toBe(b.fp.text);
    expect(a.fp.asked).toBeGreaterThan(10);
    expect(a.fp.delivered).toBeGreaterThan(0);
    expect(run.fingerprint(() => replayPolicy<FleetPolicy>(a.log, ['assign']))).toBe(a.fp.text);
  }, 60_000); // about a second alone, past the 5 s default under load

  it('a language model through the adapter: cached replay is exact, budgets and bad answers fall back', async () => {
    // A "model" that answers at random (its own generator, not the simulation's).
    let seed = 99;
    const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const randomModel = {
      name: 'mock/random-1',
      complete(prompt: string) {
        const pickups = JSON.parse(/Pickups: (.*)/.exec(prompt)![1]!) as { id: string }[];
        const vehicles = JSON.parse(/Free vehicles[^:]*: (.*)/.exec(prompt)![1]!) as { index: number }[];
        return `Sure. {"pickup": "${pickups[Math.floor(rand() * pickups.length)]!.id}", "vehicle": ${vehicles[Math.floor(rand() * vehicles.length)]!.index}}`;
      },
    };
    const llm = languageModelDecider({ model: randomModel });
    const first = await run.fingerprintDrivenAsync((d) => d.fleet(), (d, until) => runDecisions(d, llm.decide, until), 600);
    expect(llm.stats.calls).toBeGreaterThan(3);
    expect(llm.stats.invalid).toBe(0);

    for (let i = 0; i < 3; i++) {
      const offline = languageModelDecider({ model: { name: 'mock/random-1', complete: () => { throw new Error('no calls on replay'); } }, cache: structuredClone(llm.cache), offline: true });
      const again = await run.fingerprintDrivenAsync((d) => d.fleet(), (d, until) => runDecisions(d, offline.decide, until), 600);
      expect(again.text).toBe(first.text);
      expect(offline.stats.calls).toBe(0);
      expect(offline.stats.fallbacks).toBe(0);
    }

    const capped = languageModelDecider({ model: randomModel, maxCalls: 3 });
    await run.fingerprintDrivenAsync((d) => d.fleet(), (d, until) => runDecisions(d, capped.decide, until), 600);
    expect(capped.stats.calls).toBe(3);
    expect(capped.stats.fallbacks).toBeGreaterThan(0);

    const confused = languageModelDecider({ model: { name: 'mock/confused', complete: () => 'I would rather not.' } });
    const r = await run.fingerprintDrivenAsync((d) => d.fleet(), (d, until) => runDecisions(d, confused.decide, until), 600);
    expect(confused.stats.invalid).toBeGreaterThan(0);
    expect(r.delivered).toBeGreaterThan(0);
  }, 60_000);

  it('a driven crew takes the tasks it is told to', () => {
    const sim = new Simulation({ seed: 3 });
    const driver = new DecisionDriver(sim);
    const crew = new Crew(sim, { id: 'crew', home: vec3(0, 0, 4), size: 2, policy: driver.crew() });
    const done = new Sink(sim, { id: 'done' });
    [0, 6, 12].forEach((x, i) => {
      const st = new Station(sim, { id: `s${i}`, position: vec3(x, 0.8, 0), processTime: 20, crew, output: done });
      const feed = sim.track({ id: `f${i}`, path: Path.line(vec3(x, 0.8, -4), vec3(x, 0.8, -0.6)) }).connect(st);
      new Source(sim, { id: `in${i}`, output: feed, interval: (s) => s.rng.exp(60) });
    });
    // Always the task that has waited longest.
    runDecisionsSync(driver, (req) => {
      const w = (req.view as import('../src/ai/index.js').ChooseTaskView).waiting;
      return w.reduce((a, b) => (b.waited > a.waited ? b : a)).index;
    }, 1800);
    expect(driver.asked).toBeGreaterThan(10);
    expect(sim.metrics.count('done.consumed')).toBeGreaterThan(10);
  });
});
