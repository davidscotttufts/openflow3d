// Lifts that share traffic (`liftGroups`, since 1.4): in ends that lead to the same places share the loads that would
// go through any of them, by a rule. The plants are invented.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { Simulation, liftGroup, liftGroupRules, liftGroupsOf, registerLiftGroupRule, type LiftGroupChoice } from '../src/core/index.js';
import { StorageAisle } from '../src/core/equipment/storage.js';
import { buildScenario, scenarioTimeline, validateScenario, validateKpis, type ScenarioSpec } from '../src/scenario/index.js';
import { describeScenarioSchema } from '../src/scenario/schema-help.js';
import { scenarioJsonSchema } from '../src/scenario/schema.js';
import { conservation } from '../src/ai/conservation.js';
import { runScenarioYielding, seekYielding } from './helpers/yielding.js';

const plant = (): ScenarioSpec & Record<string, unknown> => JSON.parse(readFileSync(new URL('../docs/cookbook/lift-groups.json', import.meta.url), 'utf8'));
const today = () => {
  const s = plant();
  delete s.liftGroups;
  s.kpis = s.kpis!.slice(0, 3);
  return s;
};
const withRule = (rule?: string, members?: string[]) => {
  const s = plant();
  s.liftGroups = [{ id: 'down', members: members ?? ['lift-a.L2.in', 'lift-b.L2.in'], ...(rule && { rule }) }];
  return s;
};
const counters = (sim: Simulation, drop = /^down\./) => Object.fromEntries(Object.entries(sim.metrics.snapshot()).filter(([k]) => !drop.test(k)));
const stats = (sim: Simulation, drop = /^down\./) => Object.fromEntries(sim.metrics.statNames().filter((k) => !drop.test(k)).map((k) => [k, { ...sim.metrics.stat(k) }]));

/** Three lifts down from 4.8 m to 0.8 m: "main" splits to lift a and to "on" (a minute long), which splits to lifts b and c. */
const three = (extra: Record<string, unknown> = {}): Record<string, unknown> => {
  const track = (id: string, from: number[], to: number[], exits: string[]) => ({ type: 'track', id, path: { start: from, segments: [{ to }] }, speed: 0.5, exits });
  const lift = (id: string, x: number) => [
    { type: 'lift', id, position: [x + 0.8, 0, 2.8], levels: [{ height: 0.8, output: `${id}-low` }, { height: 4.8 }], speed: 1, accel: 1, transferTime: 3 },
    track(`${id}-low`, [x + 2, 0.8, 2.8], [x + 3, 0.8, 2.8], ['ship']),
  ];
  return {
    version: 1,
    seed: 1,
    duration: 1800,
    nodes: [
      { type: 'source', id: 'upper', output: 'main', rate: 540, load: { kind: 'tote', dest: 'ship' } },
      track('main', [0, 4.8, 0], [6, 4.8, 0], ['to-a', 'on']),
      track('to-a', [6, 4.8, 0], [6, 4.8, 2], ['lift-a.L2.in']),
      track('on', [6, 4.8, 0], [36, 4.8, 0], ['to-b', 'on2']),
      track('to-b', [36, 4.8, 0], [36, 4.8, 2], ['lift-b.L2.in']),
      track('on2', [36, 4.8, 0], [46, 4.8, 0], ['to-c']),
      track('to-c', [46, 4.8, 0], [46, 4.8, 2], ['lift-c.L2.in']),
      ...lift('lift-a', 6),
      ...lift('lift-b', 36),
      ...lift('lift-c', 46),
      { type: 'sink', id: 'ship', position: [50, 0.8, 6] },
    ],
    liftGroups: [{ id: 'down', members: ['lift-a.L2.in', 'lift-b.L2.in', 'lift-c.L2.in'] }],
    ...extra,
  };
};

/** A lift and an aisle's front lane, both from 4.8 m down to 0.8 m and on to "ship"; "stock" sends totes to the aisle itself. */
const mixed = (extra: Record<string, unknown> = {}): Record<string, unknown> => {
  const tote = { kind: 'tote', length: 0.6, width: 0.4, height: 0.32 };
  const track = (id: string, from: number[], to: number[], exits: string[]) => ({ type: 'track', id, path: { start: from, segments: [{ to }] }, speed: 0.5, exits });
  return {
    version: 1,
    seed: 1,
    duration: 1800,
    nodes: [
      { type: 'source', id: 'upper', output: 'main', rate: 300, load: { ...tote, dest: 'ship' } },
      { type: 'source', id: 'stock', output: 'main', rate: 30, load: { ...tote, dest: 'aisle' } },
      track('main', [-20, 4.8, -0.4], [-12, 4.8, -0.4], ['to-aisle', 'to-a']),
      track('to-aisle', [-12, 4.8, -0.4], [-2.6, 4.8, -0.4], ['aisle.F2.in']),
      track('to-a', [-12, 4.8, -0.4], [-12, 4.8, -4], ['lift-a.L2.in']),
      { type: 'lift', id: 'lift-a', position: [-11.2, 0, -4.8], levels: [{ height: 0.8, output: 'lift-a-low' }, { height: 4.8 }], speed: 1, accel: 1, transferTime: 3 },
      track('lift-a-low', [-10, 0.8, -4.8], [-8, 0.8, -4.8], ['ship']),
      { type: 'aisle', id: 'aisle', position: [0, 0, 0], levels: 10, bays: 10, lifts: 1, front: [{ height: 0.8, role: 'out', output: 'aisle-low' }, { height: 4.8, role: 'in' }] },
      { type: 'track', id: 'aisle-low', path: { start: [-2.6, 0.8, 0.4], heading: 180, segments: [{ straight: 4 }] }, speed: 0.5, exits: ['ship'] },
      { type: 'sink', id: 'ship', position: [-8, 0.8, 0] },
    ],
    liftGroups: [{ id: 'down', members: ['aisle.F2.in', 'lift-a.L2.in'] }],
    ...extra,
  };
};

describe('lift groups: the two-lift plant', () => {
  it('today (no group): every load takes lift a; 222 shipped, 115 turned away (as before groups, bit for bit)', async () => {
    const { sim, built } = await runScenarioYielding(today());
    const k = Object.fromEntries(built.kpis.map((x) => [x.name, x.value(sim)]));
    expect(k.Shipped).toBe(222);
    expect(k['Lift b']).toBe(0);
    expect(sim.metrics.count('upper.blocked')).toBe(115);
    expect(liftGroupsOf(sim)).toEqual([]);
    expect(Object.keys(sim.metrics.snapshot()).some((n) => n.startsWith('down.'))).toBe(false);
  });

  it('shortestQueue: both lifts used, assigned is the sum over the members, more shipped and fewer turned away than today', async () => {
    expect(validateScenario(plant())).toEqual([]);
    const { sim, built } = await runScenarioYielding(plant());
    const m = sim.metrics;
    const a = m.count('down.assigned.lift-a.L2.in');
    const b = m.count('down.assigned.lift-b.L2.in');
    expect([a, b, m.count('down.assigned')]).toEqual([204, 147, 351]);
    expect(a + b).toBe(m.count('down.assigned'));
    expect(m.count('ship.consumed')).toBe(347); // today 222
    expect(m.count('upper.blocked')).toBe(2); // today 115
    expect(m.count('down.reassigned')).toBe(0);
    const k = Object.fromEntries(built.kpis.map((x) => [x.name, x.value(sim)]));
    expect(k['Lift a']).toBeGreaterThan(0.85);
    expect(k['Lift b']).toBeGreaterThan(0.6);
    expect(m.stat('down.wait').count).toBe(349);
    expect(m.stat('down.wait').mean).toBeCloseTo(20.83, 2);
    // The report run --limits prints.
    const r = liftGroupsOf(sim)[0]!.report();
    expect(r).toMatchObject({ group: 'down', rule: 'shortestQueue', assigned: 351, reassigned: 0, wait: { count: 349 } });
    expect(r.members.map((x) => [x.id, x.assigned, x.waiting])).toEqual([['lift-a.L2.in', 204, 0], ['lift-b.L2.in', 147, 1]]);
    expect(r.members[0]!.busy).toBeCloseTo(k['Lift a'] as number, 9);
    expect(conservation(sim).ok).toBe(true);
    expect(validateKpis(sim, built)).toEqual([]);
  });

  it('rule left out is shortestQueue', async () => {
    const { sim } = await runScenarioYielding(withRule(undefined), { duration: 600 });
    const { sim: q } = await runScenarioYielding(withRule('shortestQueue'), { duration: 600 });
    expect(sim.metrics.snapshot()).toEqual(q.metrics.snapshot());
    expect(liftGroupsOf(sim)[0]!.rule).toBe('shortestQueue');
  });

  it('nearest: the run equals today\'s, every load given to lift a', async () => {
    const { sim: t } = await runScenarioYielding(today());
    const { sim } = await runScenarioYielding(withRule('nearest'));
    expect(counters(sim)).toEqual(counters(t));
    expect(stats(sim)).toEqual(stats(t));
    expect(sim.metrics.count('down.assigned')).toBe(sim.metrics.count('down.assigned.lift-a.L2.in'));
    expect(sim.metrics.count('down.assigned.lift-b.L2.in')).toBe(0);
    expect([...sim.loads].map((l) => [l.id, l.holder?.id, l.s])).toEqual([...t.loads].map((l) => [l.id, l.holder?.id, l.s]));
  });

  it('shortestQueue ties: fewer hops first, then list order', async () => {
    const first = async (s: Record<string, unknown>) => {
      const sim = new Simulation({ seed: 1 });
      buildScenario(sim, s as unknown as ScenarioSpec);
      while (!sim.metrics.count('down.assigned')) sim.step();
      return Object.entries(sim.metrics.snapshot()).find(([k, v]) => k.startsWith('down.assigned.') && v === 1)![0];
    };
    // Both empty: lift a's in end is 2 hops from the divert (main, to-a, the in end), lift b's 3, whatever the list order.
    expect(await first(withRule('shortestQueue', ['lift-b.L2.in', 'lift-a.L2.in']))).toBe('down.assigned.lift-a.L2.in');
    // Equal hops (both straight off the divert): the first listed.
    const eq = (members: string[]) => {
      const s = withRule('shortestQueue', members);
      const main = s.nodes.find((n) => n.id === 'main') as { exits: string[] };
      main.exits = ['to-a', 'to-b'];
      (s.nodes.find((n) => n.id === 'to-b') as { path: unknown }).path = { start: [6, 4.8, 0], segments: [{ to: [6, 4.8, -2] }] };
      return s;
    };
    expect(await first(eq(['lift-b.L2.in', 'lift-a.L2.in']))).toBe('down.assigned.lift-b.L2.in');
    expect(await first(eq(['lift-a.L2.in', 'lift-b.L2.in']))).toBe('down.assigned.lift-a.L2.in');
  });

  it('a registered rule (the policy hook liftGroup.<name>) is asked with the group, the load and the members', async () => {
    const asked: LiftGroupChoice[] = [];
    registerLiftGroupRule('liftGroup.testAlwaysB', () => (c) => (asked.push(c), 'lift-b.L2.in'), 'Test: always lift b.');
    expect(liftGroupRules().map((r) => r.name)).toEqual(['liftGroup.nearest', 'liftGroup.roundRobin', 'liftGroup.shortestQueue', 'liftGroup.testAlwaysB']);
    const s = withRule('testAlwaysB');
    expect(validateScenario(s)).toEqual([]);
    const { sim } = await runScenarioYielding(s, { duration: 300 });
    expect(sim.metrics.count('down.assigned.lift-a.L2.in')).toBe(0);
    expect(sim.metrics.count('down.assigned.lift-b.L2.in')).toBe(sim.metrics.count('down.assigned'));
    expect(asked[0]).toMatchObject({ group: 'down', all: ['lift-a.L2.in', 'lift-b.L2.in'], today: 'lift-a.L2.in', members: [{ id: 'lift-a.L2.in', assigned: 0, hops: 2 }, { id: 'lift-b.L2.in', assigned: 0, hops: 3 }] });
    expect(asked[1]!.members[1]).toMatchObject({ id: 'lift-b.L2.in', assigned: 1 });
    // A rule that answers a member that can't be chosen is a mistake.
    registerLiftGroupRule('liftGroup.testWrong', () => () => 'lift-z');
    await expect(runScenarioYielding(withRule('testWrong'), { duration: 60 })).rejects.toThrow(/liftGroup "down": its rule chose "lift-z" for load 1, which is not one of the members that can be chosen now \(lift-a\.L2\.in, lift-b\.L2\.in\)/);
  });
});

describe('lift groups: three lifts', () => {
  it('roundRobin takes turns in list order, leaving out a member that is down', async () => {
    const order = (s: Record<string, unknown>, n: number) => {
      const sim = new Simulation({ seed: 1 });
      buildScenario(sim, s as unknown as ScenarioSpec);
      const seen: string[] = [];
      const before = () => Object.fromEntries(Object.entries(sim.metrics.snapshot()).filter(([k]) => k.startsWith('down.assigned.')));
      let last = before();
      while (seen.length < n) {
        sim.step();
        const now = before();
        for (const k of Object.keys(now)) if (now[k] !== (last[k] ?? 0)) seen.push(k.slice('down.assigned.'.length, -'.L2.in'.length));
        last = now;
      }
      return seen;
    };
    const rr = three({ liftGroups: [{ id: 'down', members: ['lift-a.L2.in', 'lift-b.L2.in', 'lift-c.L2.in'], rule: 'roundRobin' }] });
    expect(order(rr, 7)).toEqual(['lift-a', 'lift-b', 'lift-c', 'lift-a', 'lift-b', 'lift-c', 'lift-a']);
    expect(order({ ...rr, failures: [{ target: 'lift-b', at: 0, duration: 3600 }] }, 6)).toEqual(['lift-a', 'lift-c', 'lift-a', 'lift-c', 'lift-a', 'lift-c']);
  });

  it('a load is chosen again when its member goes down before it entered it', async () => {
    const s = three({ failures: [{ target: 'lift-b', at: 600, duration: 600 }] });
    expect(validateScenario(s)).toEqual([]);
    const { sim } = await runScenarioYielding(s);
    const m = sim.metrics;
    // One load was on its way to lift b, past the divert to lift a, when b failed: it goes on to lift c.
    expect(m.count('down.reassigned')).toBe(1);
    const per = ['a', 'b', 'c'].map((x) => m.count(`down.assigned.lift-${x}.L2.in`));
    expect(per).toEqual([115, 60, 82]);
    expect(per.reduce((p, q) => p + q, 0)).toBe(m.count('down.assigned'));
    expect(per.every((n) => n > 0)).toBe(true);
    expect(conservation(sim).ok).toBe(true);
    // Without the failure nothing is chosen again.
    const { sim: up } = await runScenarioYielding(three(), { duration: 900 });
    expect(up.metrics.count('down.reassigned')).toBe(0);
    expect(m.count('ship.consumed')).toBeGreaterThan(0);
  });

  it('is the same run twice, and a timeline seek gives the same state as a run', async () => {
    const s = three({ failures: [{ target: 'lift-b', at: 300, duration: 300 }] });
    const { sim: a } = await runScenarioYielding(s, { duration: 900 });
    const { sim: b } = await runScenarioYielding(s, { duration: 900 });
    expect(a.metrics.snapshot()).toEqual(b.metrics.snapshot());
    const tl = scenarioTimeline(s, { checkpoints: { every: 200 } });
    await seekYielding(tl, 900);
    expect(tl.sim.metrics.snapshot()).toEqual(a.metrics.snapshot());
    tl.seek(450);
    await seekYielding(tl, 900);
    expect(tl.sim.metrics.snapshot()).toEqual(a.metrics.snapshot());
    expect(liftGroupsOf(tl.sim)[0]!.report()).toEqual(liftGroupsOf(a)[0]!.report());
  });
});

describe('lift groups: a lift and an aisle lane', () => {
  it('shares loads between a lift level and a front lane; loads bound for the aisle itself are left alone', async () => {
    const asked: number[] = [];
    registerLiftGroupRule('liftGroup.testWatch', () => (c) => (asked.push(c.load.id), c.members.reduce((p, q) => (q.assigned < p.assigned ? q : p)).id));
    const s = mixed({ liftGroups: [{ id: 'down', members: ['aisle.F2.in', 'lift-a.L2.in'], rule: 'testWatch' }] });
    expect(validateScenario(s)).toEqual([]);
    const sim = new Simulation({ seed: 1 });
    const built = buildScenario(sim, s as unknown as ScenarioSpec);
    const dests = new Map<number, string | null>();
    sim.on('activity', () => undefined); // (as a host that records activities)
    const { runYielding } = await import('./helpers/yielding.js');
    const loads = () => [...sim.loads].forEach((l) => dests.set(l.id, l.dest));
    for (let t = 60; t <= 1800; t += 60) {
      await runYielding(sim, 60);
      loads();
    }
    const m = sim.metrics;
    expect(m.count('down.assigned.aisle.F2.in')).toBe(87);
    expect(m.count('down.assigned.lift-a.L2.in')).toBe(65);
    expect(m.count('down.assigned.aisle.F2.in') + m.count('down.assigned.lift-a.L2.in')).toBe(m.count('down.assigned'));
    expect(m.count('aisle.passThrough')).toBe(86);
    expect(m.count('aisle.stored')).toBe(8);
    // Every load the rule was asked about is bound for ship; none for the aisle.
    expect(asked.length).toBe(m.count('down.assigned'));
    expect(asked.filter((id) => dests.has(id)).every((id) => dests.get(id) === 'ship')).toBe(true);
    expect(m.stat('down.wait').count).toBe(151); // both members: the lift's carriage and the aisle's lift
    expect(conservation(sim).ok).toBe(true);
    // aisle.limits() is as without the group: the same fields.
    const aisle = built.aisles[0] as StorageAisle;
    const plain = new Simulation({ seed: 1 });
    const pb = buildScenario(plain, mixed({ liftGroups: undefined }) as unknown as ScenarioSpec);
    plain.run(60);
    expect(Object.keys(aisle.limits()).sort()).toEqual(Object.keys((pb.aisles[0] as StorageAisle).limits()).sort());
  });

  it('lane F1\'s in end is the aisle itself too: a track that feeds the aisle feeds the member', async () => {
    const s = mixed({ liftGroups: [{ id: 'down', members: ['aisle.F1.in', 'lift-a.L2.in'] }] });
    const nodes = s.nodes as Record<string, unknown>[];
    const aisle = nodes.find((n) => n.id === 'aisle')!;
    aisle.front = [{ height: 4.8, role: 'in' }, { height: 0.8, role: 'out', output: 'aisle-low' }];
    nodes.find((n) => n.id === 'to-aisle')!.exits = ['aisle'];
    expect(validateScenario(s)).toEqual([]);
    const { sim } = await runScenarioYielding(s, { duration: 900 });
    const m = sim.metrics;
    expect(m.count('down.assigned.aisle.F1.in')).toBeGreaterThan(20);
    expect(m.count('down.assigned.lift-a.L2.in')).toBeGreaterThan(20);
    expect(m.count('aisle.passThrough')).toBeGreaterThan(20);
    expect(m.count('aisle.stored')).toBeGreaterThan(0);
    expect(conservation(sim).ok).toBe(true);
  });
});

describe('lift groups: checks', () => {
  const issues = (s: unknown) => validateScenario(s).map((i) => `${i.path}: ${i.message}`);
  it('refuses a member in two groups, one that is not an in end, and a group of one, with a path', () => {
    const g = (groups: unknown) => issues(three({ liftGroups: groups }));
    expect(g([{ id: 'down', members: ['lift-a.L2.in', 'lift-b.L2.in'] }, { id: 'more', members: ['lift-b.L2.in', 'lift-c.L2.in'] }])).toEqual(['liftGroups[1].members[0]: "lift-b.L2.in" is already in liftGroups[0]; a member belongs to one group']);
    expect(g([{ id: 'down', members: ['lift-a.L2.in', 'lift-a'] }])).toEqual(['liftGroups[0].members[1]: "lift-a" is not a lift level\'s or an aisle front lane\'s in end (expected "<lift>.L<k>.in" or "<aisle>.F<k>.in")']);
    expect(g([{ id: 'down', members: ['lift-a.L2.in', 'to-b'] }])[0]).toMatch(/^liftGroups\[0\]\.members\[1\]: "to-b" is not a lift level's or an aisle front lane's in end/);
    expect(g([{ id: 'down', members: ['lift-a.L2.in'] }])).toEqual(['liftGroups[0].members: must list at least two in ends (a group of one shares nothing)']);
    expect(g([{ id: 'down', members: ['lift-a.L2.in', 'lift-a.L2.in'] }])).toEqual(['liftGroups[0].members[1]: "lift-a.L2.in" is already in liftGroups[0]; a member belongs to one group']);
    expect(g([{ id: 'down', members: ['lift-a.L2.in', 'lift-q.L2.in'] }])[0]).toMatch(/^liftGroups\[0\]\.members\[1\]: unknown node "lift-q\.L2\.in" \(did you mean "lift-[abc]\.L2\.in"\?\)/);
    expect(g([{ id: 'down', members: ['lift-a.L2.in', 'lift-b.L2.in'], rule: 'shortestQueu' }])[0]).toMatch(/^liftGroups\[0\]\.rule: must be "nearest", "shortestQueue", "roundRobin".*\(did you mean "shortestQueue"\?\)/);
    expect(g([{ id: 'down', members: ['lift-a.L2.in', 'lift-b.L2.in'], ruel: 'nearest' }])).toEqual(['liftGroups[0].ruel: unknown field (did you mean "rule"?) (expected id, members, rule)']);
    expect(g([{ id: 'main', members: ['lift-a.L2.in', 'lift-b.L2.in'] }])).toEqual(['liftGroups[0].id: "main" is already a node id; give the group its own, or their counters mix']);
    expect(g([{ id: 'g', members: ['lift-a.L2.in', 'lift-b.L2.in'] }, { id: 'g', members: ['lift-c.L2.in', 'lift-a.L1.in'] }])).toEqual(['liftGroups[1].id: liftGroups[0] already has the id "g"']);
    expect(g({ id: 'down' })).toEqual(['$.liftGroups: must be a list of { id, members, rule? }']);
    // An aisle's lanes are members too; an out lane has no in end.
    expect(issues(mixed())).toEqual([]);
    expect(issues(mixed({ liftGroups: [{ id: 'down', members: ['aisle.F1.in', 'lift-a.L2.in'] }] }))[0]).toMatch(/^liftGroups\[0\]\.members\[0\]: unknown node "aisle\.F1\.in"/);
  });

  it('refuses the same in the API: a member that is not an in end, one in two groups, a group of one', () => {
    const sim = new Simulation({ seed: 1 });
    const built = buildScenario(sim, three({ liftGroups: undefined }) as unknown as ScenarioSpec);
    const n = (id: string) => built.nodes.get(id)!;
    expect(() => liftGroup(sim, { id: 'x', members: [n('lift-a.L2.in')] })).toThrow('liftGroup "x": members must list at least two in ends (a group of one shares nothing)');
    expect(() => liftGroup(sim, { id: 'x', members: [n('lift-a.L2.in'), n('main')] })).toThrow('liftGroup "x": members[1] "main" is not a lift level\'s or an aisle front lane\'s in end');
    expect(() => liftGroup(sim, { id: 'x', members: [n('lift-a.L2.in'), n('lift-b.L2.in')], rule: 'fastest' })).toThrow(/liftGroup "x": unknown rule "fastest"/);
    liftGroup(sim, { id: 'g1', members: [{ id: 'A', node: n('lift-a.L2.in') }, n('lift-b.L2.in')] });
    expect(() => liftGroup(sim, { id: 'g2', members: [n('lift-c.L2.in'), n('lift-b.L2.in')] })).toThrow('liftGroup "g2": members[1] "lift-b.in1" is already in lift group "g1"; a member belongs to one group');
    expect(liftGroupsOf(sim).map((g) => g.members)).toEqual([['A', 'lift-b.in1']]);
  });

  it('is in the described schema (scenario-v1.json), not the compact one', () => {
    const d = describeScenarioSchema(scenarioJsonSchema) as { properties: Record<string, { items?: { properties?: Record<string, unknown> } }> };
    expect(Object.keys(d.properties.liftGroups!.items!.properties!)).toEqual(['id', 'members', 'rule']);
    expect('liftGroups' in scenarioJsonSchema.properties).toBe(false);
    const file = JSON.parse(readFileSync(new URL('../schema/scenario-v1.json', import.meta.url), 'utf8'));
    expect(file.properties.liftGroups).toEqual(JSON.parse(JSON.stringify(d.properties.liftGroups)));
  });
});
