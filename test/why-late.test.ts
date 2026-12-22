import { describe, expect, it } from 'vitest';
import { type LateTruck, whyLate } from '../src/operations/index.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;
const { readFileSync } = await ((m: string) => import(m) as Promise<Loose>)('node:fs');
const read = (n: string) => JSON.parse(readFileSync(new URL(`../examples/operations/${n}.json`, import.meta.url), 'utf8')) as Loose;

/** One inbound door that unloads a pallet every 60 s, and backs a truck up in 60 s. */
const site = (trucks: Loose[], more: Loose = {}, nodes: Loose[] = [{ type: 'sink', id: 'out' }]): [Loose, Loose] => [
  { version: 1, duration: 14_400, nodes: [{ type: 'dock', id: 'd', position: [0, 0, 0], mode: 'inbound', interval: 3600, capacity: 24, handlingTime: 60, output: nodes[0].id }, ...nodes] },
  { operations: 1, docks: { d: { appointments: trucks, ...more } } },
];
const lost = (t: LateTruck) => Object.fromEntries(t.steps.map((s) => [s.step, Math.round(s.lost)]));
const adds = (t: LateTruck) => expect(t.steps.reduce((n, s) => n + s.lost, 0) - t.spare!).toBeCloseTo(t.late!, 6);

describe('whyLate', () => {
  it('follows the wait for a door back to the truck that began it, and on to those it held up', () => {
    // A comes 30 min late and takes 11 min; B and C each wait for the one before.
    const [s, o] = site([
      { id: 'A', at: 600, late: 1800, loads: 20, leaveBy: 2400 },
      { id: 'B', at: 2400, loads: 20, leaveBy: 3900 },
      { id: 'C', at: 3900, loads: 20, leaveBy: 5280 },
      { id: 'D', at: 9000, loads: 5, leaveBy: 9900 },
    ]);
    const w = whyLate(s, o, { truck: 'B', seeds: [1, 2] })!;
    expect(w.chain.map((t) => t.id)).toEqual(['B', 'A']);
    w.chain.forEach(adds);
    // A: called at 2400, at the door 2460, empty 3660, clear 3720. B: at the door 3780, away 4980.
    expect(w.chain[0]).toMatchObject({ door: 'd', booked: 2400, leaveBy: 3900, spare: 240 });
    expect(w.chain[0]!.late! / 60).toBeCloseTo(18, 0);
    expect(lost(w.chain[0]!).wait! / 60).toBeCloseTo(22, 0);
    expect(w.chain[0]!.steps[1]!.because).toEqual([{ what: 'truck', truck: 'A', door: 'd', seconds: expect.closeTo(1320, -1) }]);
    expect(lost(w.chain[1]!)).toMatchObject({ arrive: 1800, dock: 0, unload: 0 });
    expect(w.heldUp.map((h) => h.truck)).toEqual(['C']);
    expect(w.heldUp[0]!.late).toBeGreaterThan(0);
    // An hour is the first step that is enough for A; for B, half an hour earlier puts it before A.
    expect(w.fixes.map((f) => f.change)).toContainEqual({ truck: 'B', at: 1500 });
    for (const f of w.fixes) expect([f.before.share, f.after.share]).toEqual([1, 0]);
  });

  it('names a closed door, and a way out that was full', () => {
    const closed = whyLate(...site([{ id: 'A', at: 600, loads: 10, leaveBy: 2400 }], { closures: [{ from: 0, to: 3000, reason: 'leveler repair' }] }), { fixes: false })!;
    expect(closed.chain[0]!.steps[1]!.because).toEqual([{ what: 'closed', door: 'd', seconds: expect.closeTo(2400, -1), reason: 'leveler repair' }]);
    adds(closed.chain[0]!);
    const slow = whyLate(...site([{ id: 'A', at: 0, loads: 10, leaveBy: 900 }], {}, [{ type: 'station', id: 'check', position: [3, 0, 0], processTime: 180, output: 'out' }, { type: 'sink', id: 'out' }]), { seeds: [1] })!;
    const un = slow.chain[0]!.steps.find((x) => x.step === 'unload')!;
    expect(un.least).toBe(600);
    expect(un.lost).toBeGreaterThan(600);
    const full = un.because.find((c) => c.what === 'full')!;
    expect(full).toMatchObject({ place: 'check' });
    expect(Math.abs((full as Loose).seconds - un.lost)).toBeLessThan(30);
    expect([slow.fixes, slow.tried]).toEqual([[], []]);
  });

  it('finds too few pickers behind a truck that waited for its orders', () => {
    const [s, o] = [read('ship-waves'), read('ship-waves-operations')];
    s.nodes.find((n: Loose) => n.type === 'crew').size = 1;
    o.shipping[0].hold = true;
    // Set up with a 20 s setup a tour (the default until it became 180 s), so that one more picker is the fix.
    for (const p of o.pickAreas) p.setupTime = 20;
    const w = whyLate(s, o, { seed: 1, seeds: [1] })!;
    const t = w.chain[0]!;
    adds(t);
    const load = t.steps.at(-1)!;
    expect(load.step).toBe('load');
    expect(load.lost).toBeGreaterThan(3600);
    expect(load.because.map((c) => c.what)).toEqual(['order', 'team']);
    expect(load.because[1]).toMatchObject({ team: 'pickers' });
    expect(w.orders!.late).toBeGreaterThan(0);
    expect(w.fixes.map((f) => f.change)).toEqual([expect.objectContaining({ add: 'pickers', count: 1 })]);
    expect(w.tried.length).toBeGreaterThan(1);
  }, 120_000);

  it('always adds up in the example yard', () => {
    const [s, o] = [read('truck-yard'), read('truck-yard-operations')];
    let chains = 0;
    for (const seed of [1, 2, 5, 9, 21]) {
      const w = whyLate(s, o, { seed, fixes: false });
      for (const t of w?.chain ?? []) adds(t);
      if (w && w.chain.length > 1) chains++;
    }
    expect(chains).toBeGreaterThan(0);
    expect(whyLate(s, o, { seed: 1, fixes: false })).toBeUndefined();
  }, 120_000);

  it('looks at a truck in time too, and says what it cannot do', () => {
    const [s, o] = site([{ id: 'A', at: 600, loads: 5, leaveBy: 2400 }, { id: 'N', at: 3000, loads: 5, leaveBy: 4000, noShow: 1 }, { id: 'X', at: 5000, loads: 5 }]);
    const w = whyLate(s, o, { truck: 'A' })!;
    expect(w.chain[0]!.late).toBeLessThan(0);
    expect([w.fixes, w.tried]).toEqual([[], []]);
    expect(whyLate(s, o)).toBeUndefined();
    expect(() => whyLate(s, o, { truck: 'N' })).toThrow(/never came/);
    expect(() => whyLate(s, o, { truck: 'X' })).toThrow(/no leaveBy/);
    expect(() => whyLate(s, o, { truck: 'Z' })).toThrow(/no booked truck is called "Z"/);
    expect(() => whyLate(s, { operations: 1 })).toThrow(/no booked truck has a leaveBy/);
  });
});
