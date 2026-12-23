// openflow3d/sd beside a simulation: a model's ramp on a source's arrival rate
// gives the arrivals it should (even: exactly; random: within the Poisson
// spread), a headcount takes people off and puts them back, measures feed
// inputs, a source's blocked count stays true, a run with a model that only
// reads gives the same results as a run without, runs repeat bit for bit, and
// every option is checked.
import { describe, expect, it } from 'vitest';
import { Crew, Path, Simulation, Sink, Source, buildScenario, vec3 } from '../src/core/index.js';
import { attachSd, type SdModelSpec } from '../src/sd/index.js';

const mod = (m: string) => import(m) as Promise<any>;
const { readFileSync } = await mod('node:fs');
const read = (f: string) => JSON.parse(readFileSync(new URL(`../${f}`, import.meta.url), 'utf8'));

/** A model in hours stepping by the minute, with `rate` and `staff` as auxiliaries. */
const sd = (aux: Record<string, string>, extra: Partial<SdModelSpec> = {}): SdModelSpec => ({
  version: 1,
  time: { dt: 1 / 60, unit: 'hour' },
  stocks: { got: { initial: 0, inflows: ['inflow'] } },
  inputs: { measured: 0 },
  flows: { inflow: 'measured' },
  auxiliaries: aux,
  ...extra,
});

/** A source straight into a sink. */
function line(seed = 1) {
  const sim = new Simulation({ seed, dt: 0.05 });
  const out = new Sink(sim, { id: 'out' });
  const src = new Source(sim, { id: 'in', output: out, interval: 1e9 });
  return { sim, src };
}

describe('a model sets a source’s arrival rate', () => {
  it('even arrivals follow the ramp exactly (the rate held over each sync step)', () => {
    const { sim, src } = line();
    // rate = 3600 t per hour: k per minute in minute k, so 0 + 1 + … + 59 = 1770 in the hour.
    attachSd(sim, sd({ rate: 'ramp(3600, 0)' }), { drives: [{ variable: 'rate', source: src, per: 'hour', arrivals: 'even' }] });
    // Away from sync steps, where an arrival could fall either side of the end.
    sim.run(1790);
    expect(src.count).toBe(430); // 0 + … + 29 = 435, less the last 10 s of minute 29 (29 a minute)
    sim.run(1800);
    // 1770 less the last 10 s of minute 59 (59 a minute): 1760.17, so 1760 arrivals.
    expect(src.count).toBe(1760);
  });

  it('random arrivals: a Poisson process at the ramp’s rate, unlike a constant rate', () => {
    const counts: number[] = [];
    const firstHalf: number[] = [];
    for (const seed of [1, 2, 3, 4, 5]) {
      const { sim, src } = line(seed);
      attachSd(sim, sd({ rate: 'ramp(3600, 0)' }), { drives: [{ variable: 'rate', source: src, per: 'hour' }] });
      sim.run(1800);
      firstHalf.push(src.count);
      sim.run(1800);
      counts.push(src.count);
    }
    for (const c of counts) expect(Math.abs(c - 1770)).toBeLessThan(4 * Math.sqrt(1770));
    for (const c of firstHalf) expect(Math.abs(c - 435)).toBeLessThan(4 * Math.sqrt(435));
    expect(new Set(counts).size).toBeGreaterThan(1);
    // A constant rate of the same total: about half arrive in each half hour.
    const { sim, src } = line(1);
    attachSd(sim, sd({ rate: '1770' }), { drives: [{ variable: 'rate', source: src, per: 'hour' }] });
    sim.run(1800);
    expect(Math.abs(src.count - 885)).toBeLessThan(4 * Math.sqrt(885));
  });

  it('the throughput the simulation measures goes back into the model', () => {
    const { sim, src } = line();
    const link = attachSd(sim, sd({ rate: '600' }), { drives: [{ variable: 'rate', source: src, per: 'hour', arrivals: 'even' }], measures: [{ input: 'measured', counter: 'out.consumed', per: 'hour' }] });
    sim.run(3600);
    const r = link.result();
    expect(r.times.length).toBe(61);
    // The first sync step has no window yet: the input keeps its starting value.
    expect(r.series.measured![0]).toBe(0);
    const later = r.series.measured!.slice(2);
    expect(later.reduce((a, b) => a + b, 0) / later.length).toBeCloseTo(600, -1);
    expect(Math.min(...later)).toBeGreaterThanOrEqual(540);
    // got adds up the measured rate: 600 an hour, less the first minute or two.
    expect(r.series.got!.at(-1)!).toBeGreaterThan(585);
    expect(r.series.got!.at(-1)!).toBeLessThan(592);
  });

  it('the rate is per the unit given, or per the model’s unit', () => {
    const perMinute = line();
    attachSd(perMinute.sim, sd({ rate: '2' }), { drives: [{ variable: 'rate', source: perMinute.src, per: 'minute', arrivals: 'even' }] });
    perMinute.sim.run(590);
    expect(perMinute.src.count).toBe(19); // every 30 s
    const perDay = line();
    attachSd(perDay.sim, sd({ rate: '2400' }, { time: { dt: 1 / 1440, unit: 'day' } }), { drives: [{ variable: 'rate', source: perDay.src, arrivals: 'even' }] });
    perDay.sim.run(3590);
    expect(perDay.src.count).toBe(99); // 100 an hour
  });

  it('a rate of 0 stops arrivals and a later rate starts them again', () => {
    const { sim, src } = line();
    attachSd(sim, sd({ rate: 'if time < 0.5 then 0 else 120' }), { drives: [{ variable: 'rate', source: src, per: 'hour', arrivals: 'even' }] });
    sim.run(1800);
    expect(src.count).toBe(0);
    sim.run(1790);
    expect(src.count).toBe(59); // one every 30 s from 1830 s
  });

  it('arrivals that find no room are counted as blocked, and the sync steps are not', () => {
    const sim = new Simulation({ seed: 1, dt: 0.05 });
    const out = new Sink(sim, { id: 'out' });
    const belt = sim.track({ id: 'belt', path: Path.line(vec3(0, 0.8, 0), vec3(3, 0.8, 0)), speed: 0.1 }).connect(out);
    const src = new Source(sim, { id: 'in', output: belt, interval: 1e9 });
    // Far more than a slow 3 m belt can take, evenly: real arrivals are exactly 1770 in the hour.
    attachSd(sim, sd({ rate: 'ramp(3600, 0)' }), { drives: [{ variable: 'rate', source: src, per: 'hour', arrivals: 'even' }] });
    sim.run(3590);
    const blocked = sim.metrics.count('in.blocked');
    expect(blocked).toBeGreaterThan(1000);
    const pending = (src as unknown as { pending: unknown }).pending ? 1 : 0;
    expect(src.count + blocked + pending).toBe(1760);
  });
});

describe('a model sets a crew’s headcount', () => {
  const scenario = () => {
    const s = read('docs/cookbook/crew-stations.json');
    s.nodes.find((n: { id: string }) => n.id === 'crew').size = 3;
    s.nodes[0].rate = 200;
    return s;
  };
  const run = (staff: string | null, round?: 'nearest' | 'down' | 'up') => {
    const sim = new Simulation({ seed: 1, dt: 0.05 });
    buildScenario(sim, scenario());
    if (staff !== null) attachSd(sim, sd({ staff }), { drives: [{ variable: 'staff', crew: 'crew', ...(round && { round }) }] });
    sim.run(3600);
    const crew = sim.node('crew') as Crew;
    return { done: sim.metrics.count('done.consumed'), used: [0, 1, 2].map((i) => crew.utilisation(i) > 0), sim, crew };
  };

  it('people from the headcount up stay away; fewer people pack less', () => {
    const one = run('1');
    const two = run('2');
    expect(one.used).toEqual([true, false, false]);
    expect(two.used.slice(0, 2)).toEqual([true, true]);
    expect(two.done).toBeGreaterThan(one.done * 1.6);
    expect(run('0').done).toBe(0);
    expect(run('1.4').used).toEqual([true, false, false]);
    expect(run('1.4', 'up').used.slice(0, 2)).toEqual([true, true]);
    expect(run('1.9', 'down').used).toEqual([true, false, false]);
  });

  it('a headcount that rises brings people back at the next sync step', () => {
    const sim = new Simulation({ seed: 1, dt: 0.05 });
    buildScenario(sim, scenario());
    attachSd(sim, sd({ staff: 'step(2, 0.5) + 1' }), { drives: [{ variable: 'staff', crew: 'crew' }] });
    const crew = sim.node('crew') as Crew;
    sim.run(1799);
    expect([crew.present(0), crew.present(1), crew.present(2)]).toEqual([true, false, false]);
    sim.run(2);
    expect([crew.present(0), crew.present(1), crew.present(2)]).toEqual([true, true, true]);
  });

  it('more than the crew’s size is capped, with a warning', () => {
    const r = run('9');
    expect([0, 1, 2].map((i) => r.crew.present(i))).toEqual([true, true, true]);
    expect(r.sim.warnings.some((w) => /crew "crew" was asked for 9 people but has 3/.test(w))).toBe(true);
  });
});

describe('unchanged without a model; the same with one', () => {
  const snapshot = (sim: Simulation) => {
    const m = sim.metrics;
    return { counts: m.snapshot(), stats: Object.fromEntries(m.statNames().map((n) => [n, [m.stat(n).count, m.stat(n).mean]])) };
  };
  const plain = () => {
    const sim = new Simulation({ seed: 3, dt: 0.05 });
    buildScenario(sim, read('docs/cookbook/crew-stations.json'));
    sim.run(3600);
    return snapshot(sim);
  };

  it('a model that only reads changes no result', () => {
    const sim = new Simulation({ seed: 3, dt: 0.05 });
    const built = buildScenario(sim, read('docs/cookbook/crew-stations.json'));
    const seen: number[] = [];
    const link = attachSd(sim, sd({ rate: 'measured * 2' }), {
      scenario: built,
      sync: 300,
      measures: [{ input: 'measured', counter: 'done.consumed' }],
      drives: [{ variable: 'rate', apply: (v) => seen.push(v) }],
    });
    sim.run(3600);
    expect(snapshot(sim)).toEqual(plain());
    expect(seen.length).toBe(13); // 0, 300, …, 3600 s
    expect(link.result().times.length).toBe(61);
  });

  it('the same scenario, model and seed give the same run', () => {
    const once = () => {
      const sim = new Simulation({ seed: 2, dt: 0.05 });
      const built = buildScenario(sim, read('docs/cookbook/crew-stations.json'));
      const link = attachSd(sim, sd({ rate: '50 + ramp(60, 0)', staff: '1 + step(1, 0.5)' }), {
        scenario: built,
        drives: [
          { variable: 'rate', source: 'in', per: 'hour' },
          { variable: 'staff', crew: 'crew' },
        ],
        measures: [{ input: 'measured', counter: 'done.consumed' }],
      });
      sim.run(3600);
      return { kpis: snapshot(sim), sd: link.result(), csv: link.csv() };
    };
    const a = once();
    expect(a.sd.series.rate!.at(-1)).toBeCloseTo(110, 9);
    expect(once()).toEqual(a);
  });
});

describe('measures and the link', () => {
  it('queues on nodes, waiting tasks and your own reads', () => {
    const sim = new Simulation({ seed: 1, dt: 0.05 });
    const s = read('docs/cookbook/crew-stations.json');
    s.nodes[0].rate = 400;
    buildScenario(sim, s);
    const model = sd({ q: 'measured' }, { inputs: { measured: 0, waiting: 0, mine: 0 }, auxiliaries: { q: 'measured + waiting + mine' } });
    const link = attachSd(sim, model, {
      measures: [
        { input: 'measured', loadsOn: ['main', 'feed1', 'feed2'] },
        { input: 'waiting', waiting: 'crew' },
        { input: 'mine', read: (x) => x.time },
      ],
    });
    sim.run(1800);
    const r = link.result();
    expect(r.series.measured!.at(-1)!).toBeGreaterThan(5);
    expect(r.series.mine![30]).toBeCloseTo(1800, 6);
    const crew = sim.node('crew') as Crew;
    expect(r.series.waiting!.at(-1)!).toBe(crew.waiting);
    expect(link.modelTime(1800)).toBeCloseTo(0.5, 12);
    expect(link.value('mine')).toBeCloseTo(1800, 6);
  });

  it('sync is a whole number of model steps; result stops at the simulation’s time', () => {
    const { sim, src } = line();
    const link = attachSd(sim, sd({ rate: '60' }), { sync: 600, drives: [{ variable: 'rate', source: src, per: 'hour', arrivals: 'even' }] });
    sim.run(1530);
    expect(link.result().times.at(-1)).toBeCloseTo(25 / 60, 9);
    expect(src.count).toBe(25);
    expect(() => attachSd(line().sim, sd({}), { sync: 90 })).toThrow(/sync \(90 s\) must be a whole number of model steps \(dt 0\.016666666666666666 hour is 60 s\)/);
  });

  it('stop lets the source go back to its own interval', () => {
    const { sim, src } = line();
    const link = attachSd(sim, sd({ rate: '3600' }), { drives: [{ variable: 'rate', source: src, per: 'hour', arrivals: 'even' }] });
    sim.run(60);
    link.stop();
    const n = src.count;
    sim.run(600);
    // Its own interval is 1e9 s: at most the arrival already drawn comes.
    expect(src.count - n).toBeLessThanOrEqual(1);
  });

  it('options are checked', () => {
    const { sim, src } = line();
    const m = sd({ rate: '1' });
    const bad: [object, RegExp][] = [
      [{ snyc: 60 }, /unknown option "snyc"/],
      [{ sync: 0 }, /sync must be a number of seconds more than 0/],
      [{ drives: [{ variable: 'nope', source: src }] }, /drives\[0\]\.variable: no variable "nope"/],
      [{ drives: [{ variable: 'rate' }] }, /drives\[0\] needs exactly one of source, crew or apply \(got none\)/],
      [{ drives: [{ variable: 'rate', source: 'in' }] }, /give the built scenario as the scenario option/],
      [{ drives: [{ variable: 'rate', source: src, arrivals: 'poisson' }] }, /arrivals must be "random" or "even"/],
      [{ drives: [{ variable: 'rate', source: src, per: 'month' }] }, /per must be one of second, minute, hour, day, week/],
      [{ drives: [{ variable: 'rate', source: src, extra: 1 }] }, /unknown field "extra"/],
      [{ drives: [{ variable: 'rate', crew: 'out' }] }, /"out" is not a crew/],
      [{ drives: [{ variable: 'rate', crew: 'nobody' }] }, /no node "nobody"/],
      [{ drives: [{ variable: 'rate', apply: 3 }] }, /apply must be a function/],
      [{ measures: [{ input: 'rate', counter: 'x' }] }, /"rate" is not under the model's inputs/],
      [{ measures: [{ input: 'measured' }] }, /needs exactly one of counter, loadsOn, waiting or read/],
      [{ measures: [{ input: 'measured', counter: 'x', as: 'mean' }] }, /as must be "rate" or "total"/],
      [{ measures: [{ input: 'measured', loadsOn: [] }] }, /loadsOn must be a node id or a list/],
      [{ measures: [{ input: 'measured', loadsOn: 'ghost' }] }, /no node "ghost"/],
    ];
    for (const [i, [o, msg]] of bad.entries()) expect(() => attachSd(sim, m, o as never), `case ${i}`).toThrow(msg);
    // A read that gives no number is named (the first sync step is when the model is attached).
    expect(() => attachSd(line().sim, m, { measures: [{ input: 'measured', read: () => Number.NaN }] })).toThrow(/measures\[0\]\.read returned NaN/);
    // A mistake in a later drive leaves the source alone; one source, one model.
    expect(() => attachSd(sim, m, { drives: [{ variable: 'rate', source: src }, { variable: 'rate', crew: 'nobody' }] })).toThrow(/no node "nobody"/);
    expect(() => attachSd(sim, m, { drives: [{ variable: 'rate', source: src }, { variable: 'rate', source: src }] })).toThrow(/drives\[1\]: source "in" is driven twice/);
    attachSd(sim, m, { drives: [{ variable: 'rate', source: src }] });
    expect(() => attachSd(sim, m, { drives: [{ variable: 'rate', source: src }] })).toThrow(/source "in" is already driven by a model/);
  });
});

describe('the example', () => {
  it('a week of the worked example: demand grows, pickers follow, the hall keeps up', () => {
    const scenario = read('examples/sd/packing-hall.json');
    const model = read('examples/sd/demand-and-hiring.sd.json');
    const sim = new Simulation({ seed: 1, dt: scenario.dt });
    const built = buildScenario(sim, scenario);
    const link = attachSd(sim, model, {
      scenario: built,
      drives: [
        { variable: 'orderRate', source: 'orders', per: 'hour' },
        { variable: 'staff', crew: 'pickers' },
      ],
      measures: [
        { input: 'shippedPerHour', counter: 'shipped.consumed', per: 'hour' },
        { input: 'queue', loadsOn: ['main', 'feed1', 'feed2', 'feed3', 'feed4'] },
      ],
    });
    sim.run(2 * 86400);
    const r = link.result();
    expect(r.times.at(-1)).toBeCloseTo(2, 9);
    expect(r.series.demand!.at(-1)!).toBeCloseTo(120 * Math.exp(0.015 * 2), 6);
    // Shipped about what was ordered: Monday 1.1 × and Tuesday 1.0 × the trend.
    const shipped = sim.metrics.count('shipped.consumed');
    expect(shipped).toBeGreaterThan(48 * 120 * 0.95);
    expect(shipped).toBeLessThan(48 * 130 * 1.1);
  }, 60_000);
});

describe('sd: initial values that depend on themselves (round 14)', () => {
  it('validateSdModel lists them, as the run would fail on them', async () => {
    const { validateSdModel, runSd } = await import('../src/sd/index.js');
    const time = { start: 0, stop: 3, dt: 1 };
    const cases: [unknown, string][] = [
      [{ version: 1, time, stocks: { s: { initial: 't', inflows: ['f'] }, t: { initial: 's' } }, flows: { f: '1' } }, 's → t → s'],
      [{ version: 1, time, stocks: { s: { initial: 's+1', inflows: ['f'] } }, flows: { f: '1' } }, 's → s'],
      [{ version: 1, time, stocks: { s: { initial: 'a', inflows: ['f'] } }, flows: { f: '1' }, auxiliaries: { a: 's*2+1' } }, 's → a → s'],
    ];
    for (const [m, ring] of cases) {
      expect(validateSdModel(m)).toEqual([{ path: 'stocks.s.initial', message: expect.stringContaining(`depends on itself when the model starts: ${ring}`) }]);
      expect(() => runSd(m as never)).toThrow();
    }
    // A stock whose flow reads it is fine: the flow is worked out after the start.
    expect(validateSdModel({ version: 1, time, stocks: { s: { initial: 'a', inflows: ['f'] } }, flows: { f: 's*0.1' }, auxiliaries: { a: '3' } })).toEqual([]);
  });
});
