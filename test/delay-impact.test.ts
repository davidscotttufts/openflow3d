import { describe, expect, it } from 'vitest';
import { applyChanges, delayImpact, delayTimelines, runOperations, tryChanges, validateOperations } from '../src/operations/index.js';
import { breathe } from './helpers/yielding.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;
const { readFileSync } = await ((m: string) => import(m) as Promise<Loose>)('node:fs');
const read = (n: string) => JSON.parse(readFileSync(new URL(`../examples/operations/${n}.json`, import.meta.url), 'utf8')) as Loose;

/**
 * One inbound door that unloads a pallet every 60 s and backs a truck up in 60 s.
 * A (10 loads) is at the door 1:00 from 0:10 to 0:21, clear 0:22. B comes at 0:30 and
 * is away at 0:41, with 4 minutes to spare before 0:45.
 */
const dock = (trucks: Loose[] = [{ id: 'A', at: 600, loads: 10, leaveBy: 2400 }, { id: 'B', at: 1800, loads: 10, leaveBy: 2700 }]): [Loose, Loose] => [
  { version: 1, duration: 7200, nodes: [{ type: 'dock', id: 'd', position: [0, 0, 0], mode: 'inbound', interval: 3600, capacity: 24, handlingTime: 60, output: 'out' }, { type: 'sink', id: 'out' }] },
  { operations: 1, docks: { d: { appointments: trucks } } },
];

/** The same two trucks at a yard of two doors, both booked at d1. */
const yard = (): [Loose, Loose] => [
  {
    version: 1,
    duration: 7200,
    nodes: [
      { type: 'dock', id: 'd1', position: [0, 0, 0], mode: 'inbound', interval: 3600, capacity: 24, handlingTime: 60, output: 'out' },
      { type: 'dock', id: 'd2', position: [0, 0, 6], mode: 'inbound', interval: 3600, capacity: 24, handlingTime: 60, output: 'out' },
      { type: 'sink', id: 'out' },
    ],
  },
  { operations: 1, yards: [{ id: 'yard', doors: ['d1', 'd2'], appointments: [{ id: 'A', at: 600, loads: 10, leaveBy: 2400, doors: ['d1'] }, { id: 'B', at: 1800, loads: 10, leaveBy: 2700, doors: ['d1'] }] }] },
];
const two = { seeds: [1, 2] };
const visit = (s: Loose, o: Loose, id: string) => runOperations(s, o).built.doors.flatMap((d) => d.visits).find((v) => v.id === id)!;

describe('a late truck as a change', () => {
  it('comes later and keeps its booking, so it counts as late', () => {
    const [s, o] = dock([{ id: 'A', at: 600, late: { uniform: [0, 300] }, noShow: 0.1, loads: 10, leaveBy: 1500 }]);
    const { operations } = applyChanges(s, o, [{ truck: 'A', delay: 1800 }]);
    expect(operations.docks!.d!.appointments![0]).toEqual({ id: 'A', at: 600, late: { uniform: [0, 300] }, noShow: 0.1, loads: 10, leaveBy: 1500, delay: 1800 });
    expect(validateOperations(operations, s)).toEqual([]);
    // Two delays add up; the file given isn't changed.
    expect(applyChanges(s, o, [{ truck: 'A', delay: 600 }, { truck: 'A', delay: 1200 }]).operations.docks!.d!.appointments![0]!.delay).toBe(1800);
    expect(o.docks.d.appointments[0].delay).toBeUndefined();
    // With separate streams its luck is the same: it comes exactly 30 min later.
    for (const seed of [1, 2, 3]) {
      const was = runOperations({ ...s, streams: 'separate' }, o, { seed }).built.doors[0]!.visits[0]!;
      const now = runOperations({ ...s, streams: 'separate' }, operations, { seed }).built.doors[0]!.visits[0]!;
      expect(now.noShow).toBe(was.noShow);
      if (!was.noShow) expect(now.arrived! - was.arrived!).toBeCloseTo(1800, 6);
      if (!was.noShow) expect(now.booked).toBe(600);
    }
    const r = runOperations(s, applyChanges(s, { operations: 1, docks: { d: { appointments: [{ id: 'A', at: 600, loads: 10, leaveBy: 1500 }] } } }, [{ truck: 'A', delay: 1800 }]).operations);
    expect(r.built.doors[0]!.visits[0]!.left).toBeGreaterThan(1500);
    expect(r.sim.metrics.count('d.leftLate')).toBe(1);
  });

  it('comes at a given time for sure, early too', () => {
    const [s, o] = dock([{ id: 'A', at: 600, late: { exp: 900 }, noShow: 0.5, loads: 10, leaveBy: 2400 }]);
    const late = applyChanges(s, o, [{ truck: 'A', arrives: 2000 }]).operations.docks!.d!.appointments![0]!;
    expect(late).toEqual({ id: 'A', at: 600, late: 1400, loads: 10, leaveBy: 2400 });
    const early = applyChanges(s, o, [{ truck: 'A', arrives: 300 }]).operations;
    expect(early.docks!.d!.appointments![0]!.late).toEqual({ choice: [[-300, 1]] });
    expect(visit(s, early, 'A').arrived).toBeCloseTo(300, 6);
    expect(visit(s, applyChanges(s, o, [{ truck: 'A', arrives: 2000 }]).operations, 'A').arrived).toBeCloseTo(2000, 6);
  });

  it('says what is wrong', () => {
    const [s, o] = dock();
    const bad = (c: Loose) => () => applyChanges(s, o, [c]);
    expect(bad({ truck: 'A', delay: -60 })).toThrow(/changes\[0\]: delay must be a number of seconds, 0 or more/);
    expect(bad({ truck: 'A', delay: '30m' })).toThrow(/delay must be a number of seconds/);
    expect(bad({ truck: 'A', arrives: Number.NaN })).toThrow(/arrives must be a number of seconds/);
    expect(bad({ truck: 'A', delay: 60, arrives: 900 })).toThrow(/give delay or arrives, not both/);
    expect(bad({ truck: 'A', delay: 60, at: 900 })).toThrow(/a late truck keeps its booking: give at, leaveBy or cancel in a change of their own/);
    expect(bad({ truck: 'A', delay: 60, cancel: true })).toThrow(/keeps its booking/);
    expect(bad({ truck: 'Z', delay: 60 })).toThrow(/no booked truck is called "Z"/);
    expect(bad({ truck: 'A', delay: 60, by: 3 })).toThrow(/by/);
    expect(bad({ truck: 'A', delay: 60, doors: ['d'] })).toThrow(/doors is for a truck booked at a yard/);
    // A truck at a yard can be late and go to another door in one change.
    const [ys, yo] = yard();
    expect(applyChanges(ys, yo, [{ truck: 'A', delay: 60, doors: ['d2'] }]).operations.yards![0]!.appointments![0]).toMatchObject({ delay: 60, doors: ['d2'] });
    // In the file itself.
    expect(validateOperations({ ...o, docks: { d: { appointments: [{ at: 0, delay: -1 }] } } }, s)).toEqual([expect.objectContaining({ path: 'docks.d.appointments[0].delay', message: expect.stringMatching(/0 or more/) })]);
  });

  it('works in tryChanges', () => {
    const [s, o] = dock();
    const r = tryChanges(s, o, [{ name: 'A late', changes: [{ truck: 'A', delay: 900 }] }], two);
    expect(r.results[0]!.differences.find((d) => d.kpi === 'Trucks late')).toMatchObject({ base: { mean: 0 }, variant: { mean: 1 } });
  });
});

describe('delayImpact', { timeout: 30_000 }, () => {
  it('with no delay shows no difference', () => {
    const [s, o] = dock();
    const r = delayImpact(s, o, { truck: 'A', delay: 0, ...two });
    for (const f of r.figures) expect(f.diff.mean).toBe(0);
    expect(r.delayed.arrived.diff.mean).toBe(0);
    expect([r.pushed, r.chain, r.fixes, r.tried]).toEqual([[], [], [], []]);
    expect(r.waited.every((w) => w.new === 0)).toBe(true);
    expect(r.departures.every((d) => d.left.diff.mean === 0 && d.pushed === 0)).toBe(true);
    expect(r.summary).toContain('The rest of the schedule absorbs it: no other truck leaves late more often.');
  });

  it('with no delay shows no difference on a site with luck, orders and pickers', () => {
    const [s, o] = [read('ship-waves'), read('ship-waves-operations')];
    const r = delayImpact(s, o, { truck: 'north-1', delay: 0, ...two, duration: 9000, fixes: false });
    for (const f of r.figures) expect(f.diff.mean).toBe(0);
    expect(r.orders!.slipped).toEqual([]);
    expect(r.teams.map((t) => t.team)).toEqual(['pickers']);
  }, 60_000);

  it('a late truck that blocks the only door makes the next leave late', () => {
    const r = delayImpact(...dock(), { truck: 'A', delay: 900, ...two });
    // A comes at 0:25 and is clear at 0:37; B waits from 0:30 to then and is away 0:48, 3 min late.
    expect(r.delayed).toMatchObject({ truck: 'A', at: 'd', booked: 600, leaveBy: 2400, came: 2, late: { before: { share: 0 }, after: { share: 0 } }, doors: { before: { d: 2 }, after: { d: 2 } } });
    expect(r.delayed.arrived.diff.mean).toBeCloseTo(900, 6);
    expect(r.waited).toEqual([{ truck: 'B', at: 'd', door: 'd', before: { runs: 0, mean: 0 }, after: { runs: 2, mean: expect.closeTo(420, -1) }, new: 2 }]);
    const b = r.departures.find((d) => d.truck === 'B')!;
    expect(b.left.before.mean).toBeCloseTo(2460, -1);
    expect(b.left.diff.mean).toBeCloseTo(420, -1);
    expect([b.late.before.share, b.late.after.share, b.pushed]).toEqual([0, 1, 2]);
    expect(r.pushed).toEqual(['B']);
    expect(r.chain).toEqual([{ truck: 'B', by: 'A', door: 'd', runs: 2, later: expect.closeTo(420, -1) }]);
    // The door has a truck at it as long as before, only later; a truck waiting isn't at it.
    expect(r.doors).toHaveLength(1);
    expect(r.doors[0]!.busy.diff.mean).toBeCloseTo(0, -1);
    // Round 12, delay finding 4: 10 + 1 + 1 min each for A and B, backing up and pulling away included.
    expect(r.doors[0]!.busy.base.mean).toBeCloseTo(1440, 6);
    expect(r.doors[0]!.busy.variant.mean).toBeCloseTo(1440, 6);
    // B 15 min earlier is the smallest earlier booking: it goes first and A is still in time.
    expect(r.fix).toMatchObject({ change: { truck: 'B', at: 900 }, kind: 'earlier', othersLate: { before: 0, delayed: 1, after: 0 }, late: { share: 0 }, back: true });
    expect(r.fixes.map((f) => f.kind)).toEqual(['earlier', 'later']);
    expect(r.fixes[1]!.change).toEqual({ truck: 'B', at: 2700, leaveBy: 3600 });
    expect(r.summary[0]).toBe('A comes 15 min later than it would have; it stays booked for 0:10, to leave by 0:40.');
    expect(r.summary).toContain('1 more truck waits for a door: B (in 2 of 2 runs).');
    expect(r.summary).toContain('The delay makes another truck leave late: B (0 → 2 of 2 runs).');
    expect(r.summary).toContain('B waits for A at d (in 2 of 2 runs).');
    expect(r.summary.at(-1)).toMatch(/^Smallest fix tried: book B for 0:15\. Other trucks late a run: 0 as it is, 1 with the delay, 0 with this\.$/);
  });

  it('a delay that the slack absorbs changes nothing', () => {
    // A 5 min late is clear of the door at 0:27, before B comes.
    const r = delayImpact(...dock(), { truck: 'A', delay: 300, ...two });
    expect(r.delayed.left.diff.mean).toBeCloseTo(300, 6);
    expect(r.waited).toEqual([]);
    expect(r.departures.map((d) => [d.truck, d.left.diff.mean, d.pushed])).toEqual([['B', 0, 0]]);
    expect([r.pushed, r.chain, r.fixes, r.tried]).toEqual([[], [], [], []]);
    expect(r.fix).toBeUndefined();
    expect(r.summary).toContain('The rest of the schedule absorbs it: no other truck leaves late more often.');
  });

  it('a truck that waited already is not new', () => {
    // A takes 22 min and is clear at 0:32; B comes at 0:30 and waits 2 min, or 12 with A 10 min late.
    const r = delayImpact(...dock([{ id: 'A', at: 600, loads: 20, leaveBy: 3600 }, { id: 'B', at: 1800, loads: 5, leaveBy: 3600 }]), { truck: 'A', delay: 600, ...two, fixes: false });
    expect(r.waited).toEqual([{ truck: 'B', at: 'd', door: 'd', before: { runs: 2, mean: expect.closeTo(120, -1) }, after: { runs: 2, mean: expect.closeTo(720, -1) }, new: 0 }]);
    expect(r.summary.join('\n')).not.toMatch(/more trucks? waits?/);
  });

  // Round 12, delay finding 3: ids need only be unique at one dock.
  it('keeps apart trucks of the same id at different docks', () => {
    const [s, o] = dock();
    s.nodes.unshift({ ...s.nodes[0], id: 'e', position: [10, 0, 0] });
    o.docks.e = { appointments: [{ id: 'B', at: 100, loads: 2 }] };
    const r = delayImpact(s, o, { truck: 'A', delay: 900, ...two, fixes: false });
    expect(r.waited).toEqual([{ truck: 'B', at: 'd', door: 'd', before: { runs: 0, mean: 0 }, after: { runs: 2, mean: expect.closeTo(420, -1) }, new: 2 }]);
    expect(r.summary).toContain('1 more truck waits for a door: B (in 2 of 2 runs).');
  });

  // Round 12, delay finding 2: each side counted for itself.
  it('says when the truck comes after the end of the run, and counts it late', () => {
    const r = delayImpact(...dock([{ id: 'A', at: 600, loads: 10, leaveBy: 2400 }]), { truck: 'A', delay: 7000, seeds: [1, 2, 3, 4], fixes: false });
    expect(r.delayed).toMatchObject({ came: 0, comes: { before: 4, after: 0 }, noShows: { before: 0, after: 0 }, due: 4, late: { before: { share: 0 }, after: { share: 1 } } });
    expect(r.summary).not.toContain("It doesn't come at all in 4 of 4 runs, as it is either.");
    expect(r.summary).toContain('It hasn\'t come by the end of the run, at 2:00, in 4 of 4 runs, against 0 as it is.');
    expect(r.summary).toContain('It leaves after its time in 4 of 4 runs, against 0 as it is.');
  });

  it('says when the truck comes for sure with arrives, though it might not have', () => {
    const r = delayImpact(...dock([{ id: 'A', at: 600, loads: 10, leaveBy: 2400, noShow: 0.5 }]), { truck: 'A', arrives: 1200, seeds: [1, 2, 3, 4, 5, 6, 7, 8], fixes: false });
    const no = r.delayed.noShows!.before;
    expect(no).toBeGreaterThan(0);
    expect(r.delayed).toMatchObject({ comes: { before: 8 - no, after: 8 }, noShows: { before: no, after: 0 }, due: 8 - no });
    expect(r.summary).toContain(`It comes in every run, though as it is it doesn't come at all in ${no} of 8 runs.`);
    expect(r.summary.join('\n')).not.toMatch(/as it is either/);
    // A truck that may not come, coming later, still doesn't come in the same runs.
    const d = delayImpact(...dock([{ id: 'A', at: 600, loads: 10, leaveBy: 2400, noShow: 0.5 }]), { truck: 'A', delay: 600, seeds: [1, 2, 3, 4, 5, 6, 7, 8], fixes: false });
    expect(d.delayed.noShows).toEqual({ before: no, after: no });
    expect(d.summary).toContain(`It doesn't come at all in ${no} of 8 runs, as it is either.`);
  });

  it('pairs its runs as tryChanges does', async () => {
    const [s, o] = [read('ship-waves'), read('ship-waves-operations')];
    const r = delayImpact(s, o, { truck: 'north-1', delay: 1800, ...two, duration: 9000, fixes: false });
    await breathe(); // lets the test worker answer between the two (each seconds of work under load)
    const t = tryChanges(s, o, [{ name: 'late', changes: [r.change] }], { ...two, duration: 9000 }).results[0]!.differences;
    for (const d of t) expect(r.figures.find((f) => f.kpi === d.kpi)).toEqual(d);
  }, 60_000);

  it('goes on down the chain', () => {
    const r = delayImpact(...dock([{ id: 'A', at: 600, loads: 10, leaveBy: 2400 }, { id: 'B', at: 1800, loads: 10, leaveBy: 2700 }, { id: 'C', at: 2700, loads: 10, leaveBy: 3420 }]), { truck: 'A', delay: 1200, ...two, fixes: false });
    expect(r.chain.map((c) => [c.by, c.truck])).toEqual([['A', 'B'], ['B', 'C']]);
    expect(r.pushed).toEqual(['B', 'C']);
    expect(r.fixes).toEqual([]);
  });

  it('at a yard, tries another door', () => {
    const r = delayImpact(...yard(), { truck: 'A', delay: 900, ...two });
    expect(r.pushed).toEqual(['B']);
    expect(r.fixes.filter((f) => f.kind === 'door').map((f) => f.change)).toEqual([{ truck: 'A', doors: ['d2'] }, { truck: 'B', doors: ['d2'] }]);
    for (const f of r.fixes) expect(f.back).toBe(true);
    expect(r.doors.map((d) => [d.door, d.delayed])).toEqual([
      ['d1', { before: 2, after: 2 }],
      ['d2', { before: 0, after: 0 }],
    ]);
  });

  it('names the orders that slip, with their truck, and the work that waits', () => {
    const [s, o] = [read('ship-waves'), read('ship-waves-operations')];
    const r = delayImpact(s, o, { truck: 'north-1', delay: 3000, seeds: [1, 2], duration: 9000, fixes: false });
    expect(r.delayed.late.after.share).toBe(1);
    expect(r.orders!.slipped.length).toBeGreaterThan(0);
    // Its own orders first; others can slip too, as theirs come later.
    expect(r.orders!.slipped[0]!.promised).toBe('north-1');
    for (const x of r.orders!.slipped) {
      expect(x.late.after + x.missed.after).toBeGreaterThan(x.late.before + x.missed.before);
      expect(x.lines).toBeGreaterThan(0);
    }
    expect(r.orders!.late.diff.mean).toBeGreaterThan(0);
    expect(r.orders!.lines.diff.mean).toBeGreaterThanOrEqual(r.orders!.late.diff.mean);
    expect(r.summary.join('\n')).toMatch(/orders? ships? late or on another truck more often/);
  }, 120_000);

  it('is the same each time', () => {
    const [s, o] = yard();
    o.yards[0].appointments.push({ id: 'C', at: 2400, late: { uniform: [0, 1800] }, noShow: 0.3, loads: 8, leaveBy: 3600 });
    o.yards[0].appointments.forEach((a: Loose) => (a.late = { triangular: [-300, 0, 900] }));
    const a = delayImpact(s, o, { truck: 'A', delay: 900, seeds: [3, 4, 5] });
    expect(delayImpact(s, o, { truck: 'A', delay: 900, seeds: [3, 4, 5] })).toEqual(a);
  });

  it('checks what it is given', () => {
    const [s, o] = dock();
    expect(() => delayImpact(s, o, { truck: 'A' } as Loose)).toThrow(/delayImpact: give delay \(seconds later than it would have come\) or arrives \(when it comes\), one of them/);
    expect(() => delayImpact(s, o, { truck: 'A', delay: 60, arrives: 60 })).toThrow(/one of them/);
    expect(() => delayImpact(s, o, { truck: '', delay: 60 })).toThrow(/truck must be the id of a booked truck/);
    expect(() => delayImpact(s, o, { truck: 'A', delay: -1 })).toThrow(/delay must be a number of seconds, 0 or more \(got -1\)/);
    expect(() => delayImpact(s, o, { truck: 'Z', delay: 60 })).toThrow(/delayImpact: no booked truck is called "Z"/);
    expect(() => delayImpact(s, o, { truck: 'A', delay: 60, seeds: [1] })).toThrow(/at least two seeds/);
    expect(() => delayImpact(s, o, { truck: 'A', delay: 60, level: 0.5 })).toThrow(/level must be/);
    expect(() => delayImpact(s, o, { truck: 'A', delay: 60, fixes: 'no' } as Loose)).toThrow(/fixes must be true or false/);
    expect(() => delayImpact(s, o, { truck: 'A', delay: 60, seed: 3 } as Loose)).toThrow(/seed/);
    expect(() => delayImpact(s, o, undefined as Loose)).toThrow(/give options/);
  });
});

describe('delayTimelines', () => {
  it('gives the two runs of one day, with the same luck as delayImpact', () => {
    const [s, o] = yard();
    o.yards[0].appointments.forEach((a: Loose) => (a.late = { triangular: [-300, 0, 900] }));
    const { before, after, seed } = delayTimelines(s, o, { truck: 'A', delay: 900, seed: 4 });
    expect(seed).toBe(4);
    before.seek(7200);
    after.seek(7200);
    const came = (t: typeof before, id: string) => t.context.yards[0]!.visits.find((v) => v.id === id)!.arrived!;
    expect(came(after, 'A') - came(before, 'A')).toBeCloseTo(900, 6);
    expect(came(after, 'B')).toBeCloseTo(came(before, 'B'), 6);
    expect(() => delayTimelines(s, o, { truck: 'A', delay: 60, seed: -1 })).toThrow(/seed/);
    expect(() => delayTimelines(s, o, { truck: 'A' } as Loose)).toThrow(/give delay/);
  });
});
