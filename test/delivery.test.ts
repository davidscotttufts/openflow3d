// openflow3d/delivery: load plan checks, the rehandle rule, the stop-by-stop
// unload, conservation, timing, the improvement heuristic, CSV and 3D.
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  LoadPlanError,
  accessMoves,
  assertLoadPlan,
  checkDelivery,
  DEFAULT_DELIVERY_TIMING,
  blockingCases,
  buildOrder,
  buildPallets,
  deliveryConservation,
  deliveryCsv,
  deliveryObjects,
  footprintOverlap,
  improveLoadPlan,
  loadPlanFromCsv,
  restsOn,
  simulateDelivery,
  validateLoadPlan,
  type CaseSpec,
  type LoadPlan,
} from '../src/delivery/index.js';

const mod = (m: string) => import(m) as Promise<any>;
const { readFileSync } = await mod('node:fs');
const example = (f: string) => new URL(`../docs/cookbook/delivery/${f}`, import.meta.url);
const { makePlan, planToCsv } = await mod(example('make-plan.mjs').href);

const S = ['S1', 'S2', 'S3'];
const box = (id: string, stop: string, position: [number, number, number], size: [number, number, number] = [0.4, 0.3, 0.25], pallet = 'P1'): CaseSpec => ({ id, size, position, pallet, order: `O-${stop}`, stop });
/** One pallet, one compartment. */
const plan = (cases: CaseSpec[], stops = S): LoadPlan => ({ version: 1, stops, pallets: [{ id: 'P1', size: [1.2, 0.8], maxHeight: 2 }], cases, trailer: { compartments: [{ id: 'main', rows: [['P1']] }] } });
/** A column of cases, bottom up, for these stops. */
const column = (stops: string[]) => stops.map((s, i) => box(`c${i}`, s, [0, 0, i * 0.25]));
const rehandles = (p: LoadPlan) => simulateDelivery(p).totals.rehandled;

describe('the rehandle rule', () => {
  it('a column for stops 3, 2, 1 from the bottom up has no rehandles', () => {
    const r = simulateDelivery(plan(column(['S3', 'S2', 'S1'])));
    expect(r.totals.rehandled).toBe(0);
    expect(r.stops.map((s) => [s.unloaded, s.rehandled])).toEqual([[1, 0], [1, 0], [1, 0]]);
  });

  it('the same column reversed has the most: every later case above is moved at every stop', () => {
    const r = simulateDelivery(plan(column(['S1', 'S2', 'S3'])));
    // Stop 1: the cases for 2 and 3 come off and go back; stop 2: the case for 3.
    expect(r.stops.map((s) => s.rehandledIds)).toEqual([['c1', 'c2'], ['c2'], []]);
    expect(r.totals.rehandled).toBe(3);
    // n cases, all in the wrong order: n(n-1)/2.
    const six = ['A', 'B', 'C', 'D', 'E', 'F'];
    expect(rehandles(plan(column(six), six))).toBe(15);
    expect(rehandles(plan(column([...six].reverse()), six))).toBe(0);
  });

  it('two cases side by side never block each other, touching or not', () => {
    for (const x of [0.4, 0.5, 0.4 - 0.0008]) {
      const p = plan([box('a', 'S1', [0, 0, 0]), box('b', 'S3', [x, 0, 0])]);
      expect(rehandles(p)).toBe(0);
    }
    expect(footprintOverlap(box('a', 'S1', [0, 0, 0]), box('b', 'S1', [0.4, 0, 0]))).toBe(0);
  });

  it('partial overlap: a case across two below blocks only the one it rests on that is unloaded first', () => {
    // a (stop 1) and b (stop 3) side by side; u (stop 2) on top, over half of each.
    const p = plan([box('a', 'S1', [0, 0, 0]), box('b', 'S3', [0.4, 0, 0]), box('u', 'S2', [0.2, 0, 0.25])]);
    const r = simulateDelivery(p);
    expect(r.stops.map((s) => s.rehandledIds)).toEqual([['u'], [], []]);
    // Only a sliver within the tolerance over a: it rests on b alone.
    const sliver = plan([box('a', 'S1', [0, 0, 0]), box('b', 'S3', [0.4, 0, 0]), box('u', 'S2', [0.3995, 0, 0.25])]);
    expect(rehandles(sliver)).toBe(0);
    expect(footprintOverlap(box('a', 'S1', [0, 0, 0]), box('u', 'S1', [0.2, 0.1, 0]))).toBeCloseTo(0.2 * 0.2, 9);
  });

  it('blocks transitively: through a later case and through a case of the same stop', () => {
    // a (1), m (3) on a, t (2) on m: at stop 1 both m and t come off.
    expect(simulateDelivery(plan(column(['S1', 'S3', 'S2']))).stops.map((s) => s.rehandledIds)).toEqual([['c1', 'c2'], [], []]);
    // a (1), m (1) on a, t (3) on m: t is moved once at stop 1.
    expect(simulateDelivery(plan(column(['S1', 'S1', 'S3']))).stops.map((s) => s.rehandledIds)).toEqual([['c2'], [], []]);
  });

  it('blockingCases and restsOn on their own', () => {
    const cases = column(['S1', 'S2', 'S3']);
    expect(blockingCases(cases, S, 'S1')).toEqual(['c1', 'c2']);
    expect(blockingCases(cases, S, 'S2')).toEqual(['c2']);
    expect(blockingCases(cases, S, 'S3')).toEqual([]);
    expect(() => blockingCases(cases, S, 'S9')).toThrow(/not in the stop list/);
    expect(restsOn(cases[1]!, cases[0]!)).toBe(true);
    expect(restsOn(cases[0]!, cases[1]!)).toBe(false);
    expect(restsOn(cases[2]!, cases[0]!)).toBe(false); // above, but not on it
    // A gap within the tolerance still rests; a bigger one does not.
    expect(restsOn(box('u', 'S1', [0, 0, 0.2508]), cases[0]!)).toBe(true);
    expect(restsOn(box('u', 'S1', [0, 0, 0.26]), cases[0]!)).toBe(false);
    expect(restsOn(box('u', 'S1', [0, 0, 0.26]), cases[0]!, 0.001, 0.02)).toBe(true);
    // Never below the top by more than the tolerance (that would be an overlap).
    expect(restsOn(box('u', 'S1', [0, 0, 0.245]), cases[0]!)).toBe(false);
  });

  it('a rotated case turns its footprint', () => {
    // 0.4 × 0.3 turned is 0.3 along x: next to a case at x = 0.3 it no longer overlaps it.
    const a: CaseSpec = { ...box('a', 'S1', [0, 0, 0]), rotated: true };
    expect(footprintOverlap(a, box('b', 'S1', [0.3, 0, 0]))).toBe(0);
    expect(footprintOverlap(box('a', 'S1', [0, 0, 0]), box('b', 'S1', [0.3, 0, 0]))).toBeGreaterThan(0);
  });
});

describe('load plan checks', () => {
  const paths = (p: unknown) => validateLoadPlan(p).map((i) => `${i.path}: ${i.message}`);

  it('a valid plan has no issues, and assertLoadPlan returns it', () => {
    const p = plan(column(['S3', 'S2', 'S1']));
    expect(validateLoadPlan(p)).toEqual([]);
    expect(assertLoadPlan(p)).toBe(p);
    expect(validateLoadPlan(makePlan())).toEqual([]);
  });

  it('overlapping cases, cases outside the pallet, and floating cases, by path', () => {
    const p = plan([box('a', 'S1', [0, 0, 0]), box('b', 'S1', [0.2, 0.1, 0.1]), box('c', 'S1', [1.0, 0, 0]), box('d', 'S1', [0.8, 0.5, 0.6]), box('e', 'S1', [0, 0.5, 1.9])]);
    const out = paths(p);
    expect(out).toContainEqual(expect.stringMatching(/^cases\[1\]\.position: case "b" overlaps case "a" \(cases\[0\]\)/));
    expect(out).toContainEqual(expect.stringMatching(/^cases\[2\]\.position: the case .* is outside pallet "P1"/));
    expect(out).toContainEqual(expect.stringMatching(/^cases\[3\]\.position: case "d" floats/));
    expect(out).toContainEqual(expect.stringMatching(/^cases\[4\]\.position: the case's top \(2\.15 m\) is above pallet "P1"'s maxHeight 2 m/));
    // Within the 1 mm tolerance: a 0.8 mm overhang, overlap and gap are accepted; 3 mm is not.
    expect(validateLoadPlan(plan([box('a', 'S1', [0.8008, 0, 0]), box('b', 'S1', [0.4016, 0, 0]), box('c', 'S1', [0.4016, 0, 0.2508])]))).toEqual([]);
    expect(validateLoadPlan(plan([box('a', 'S1', [0.803, 0, 0])])).map((i) => i.path)).toEqual(['cases[0].position']);
    expect(validateLoadPlan(plan([box('a', 'S1', [0.803, 0, 0])]), { tolerance: 0.005 })).toEqual([]);
    // A bigger tolerance accepts more; a bad one is an error.
    expect(validateLoadPlan(plan([box('a', 'S1', [0, 0, 0]), box('b', 'S1', [0, 0, 0.27])]), { supportTolerance: 0.03 })).toEqual([]);
    expect(() => validateLoadPlan(plan([]), { supportTolerance: Number.NaN })).toThrow(/^supportTolerance: must be a number of metres from 0 to 0\.5, got NaN$/);
    expect(() => validateLoadPlan(plan([]), { tolerance: -1 })).toThrow(/^tolerance: must be a number of metres from 0 to 0\.5, got -1$/);
  });

  it('unknown stops and pallets, and duplicate ids', () => {
    const p = plan([box('a', 'S1', [0, 0, 0]), box('a', 'S9', [0.4, 0, 0]), box('b', 'S2', [0, 0.4, 0], undefined, 'P2')], ['S1', 'S2', 'S1']);
    p.pallets.push({ id: 'P1', size: [1, 1], maxHeight: 1 });
    p.trailer.compartments.push({ id: 'main', rows: [['P7']] });
    const out = paths(p);
    expect(out).toContainEqual('stops[2]: "S1" is listed twice (also stops[0]); its cases would be unloaded twice');
    expect(out).toContainEqual('cases[1].id: duplicate case id "a" (also cases[0])');
    expect(out).toContainEqual(expect.stringMatching(/^cases\[1\]\.stop: unknown stop "S9" \(did you mean "S1"\?\); the case would never be unloaded/));
    expect(out).toContainEqual(expect.stringMatching(/^cases\[2\]\.pallet: unknown pallet "P2" \(did you mean "P1"\?\)/));
    expect(out).toContainEqual('pallets[1].id: duplicate pallet id "P1" (also pallets[0])');
    expect(out).toContainEqual('trailer.compartments[1].id: duplicate compartment id "main" (also trailer.compartments[0])');
    expect(out).toContainEqual(expect.stringMatching(/^trailer\.compartments\[1\]\.rows\[0\]\[0\]: unknown pallet "P7"/));
  });

  it('a pallet with no place, or two, in the trailer; a pallet in the wrong compartment', () => {
    const p = plan(column(['S1']));
    p.pallets.push({ id: 'P2', size: [1.2, 0.8], maxHeight: 2 }, { id: 'P3', size: [1.2, 0.8], maxHeight: 2, compartment: 'frozen' });
    p.trailer.compartments[0]!.rows.push(['P1', 'P3']);
    const out = paths(p);
    expect(out).toContainEqual('pallets[1]: pallet "P2" has no place in the trailer; its cases would never be unloaded');
    expect(out).toContainEqual('trailer.compartments[0].rows[1][0]: pallet "P1" is placed twice (also trailer.compartments[0].rows[0][0]); its cases would be unloaded twice');
    expect(out).toContainEqual('trailer.compartments[0].rows[1][1]: pallet "P3" is for compartment "frozen", not "main"');
    expect(out).toContainEqual('pallets[2].compartment: no trailer compartment "frozen"');
  });

  it('shapes: not an object, bad fields, unknown fields', () => {
    expect(paths(null)).toEqual([': a load plan must be an object { stops, pallets, cases, trailer }']);
    const out = paths({ stops: [], pallets: [{ id: 'P', size: [1], maxHeight: 0 }], cases: [{ id: 'x', size: [1, 1, -1], position: [0, 0], pallet: 'P', order: '', stop: 'S', rotated: 'yes', colour: 1 }], trailer: {}, extra: 1 });
    for (const want of ['extra: unknown field', 'stops: must be', 'pallets[0].size: must be', 'pallets[0].maxHeight: must be', 'trailer.compartments: must be', 'cases[0].size: must be', 'cases[0].position: must be', 'cases[0].rotated: must be', 'cases[0].order: must be', 'cases[0].colour: unknown field'])
      expect(out.some((o) => o.startsWith(want)), want).toBe(true);
  });

  it('simulateDelivery refuses an invalid plan with every problem listed', () => {
    const p = plan([box('a', 'S1', [0, 0, 0.5])]);
    expect(() => simulateDelivery(p)).toThrow(LoadPlanError);
    try {
      simulateDelivery(p);
    } catch (e) {
      expect((e as LoadPlanError).issues[0]!.path).toBe('cases[0].position');
      expect((e as Error).message).toMatch(/^Invalid load plan:\n {2}cases\[0\]\.position: case "a" floats/);
    }
  });
});

describe('pallet build', () => {
  it('orders cases by support, bottom up, whatever order they are listed in', () => {
    // Listed top first: t on m, m on two side-by-side bottoms (fills are rounded to 4 places).
    const cases = [box('t', 'S1', [0.2, 0, 0.5]), box('m', 'S1', [0.2, 0, 0.25]), box('b2', 'S1', [0.4, 0, 0]), box('b1', 'S1', [0, 0, 0])];
    // Both bottoms are free first and equally low: the one listed first (b2) goes first.
    expect(buildOrder(cases).map((i) => cases[i]!.id)).toEqual(['b2', 'b1', 'm', 't']);
    const [build] = buildPallets(plan(cases));
    expect(build!.order).toEqual(['b2', 'b1', 'm', 't']);
    expect(build!.volume).toBeCloseTo(4 * 0.4 * 0.3 * 0.25, 9);
    expect(build!.capacity).toBeCloseTo(1.2 * 0.8 * 2, 9);
    expect(build!.fill).toBeCloseTo((4 * 0.03) / 1.92, 3);
    expect(build!.height).toBeCloseTo(0.75, 9);
    expect(build!.compartment).toBe('main');
  });

  it('every case in the example comes after the cases it rests on', () => {
    const p: LoadPlan = makePlan();
    for (const b of buildPallets(p)) {
      const at = new Map(b.order.map((id, i) => [id, i]));
      const cases = p.cases.filter((c) => c.pallet === b.pallet);
      expect(b.order.length).toBe(cases.length);
      for (const u of cases) for (const l of cases) if (restsOn(u, l)) expect(at.get(u.id)!).toBeGreaterThan(at.get(l.id)!);
    }
  });
});

describe('stop-by-stop unload', () => {
  /** Two compartments, three pallets: P1 and P2 in one lane (P2 nearer the door), P3 in the other. */
  const three = (): LoadPlan => ({
    stops: S,
    pallets: [
      { id: 'P1', size: [1.2, 0.8], maxHeight: 2, compartment: 'chilled' },
      { id: 'P2', size: [1.2, 0.8], maxHeight: 2 },
      { id: 'P3', size: [1.2, 0.8], maxHeight: 2 },
    ],
    cases: [box('a', 'S1', [0, 0, 0]), box('b', 'S2', [0, 0, 0.25]), box('c', 'S3', [0, 0, 0], undefined, 'P2'), box('d', 'S2', [0, 0, 0], undefined, 'P3'), box('e', 'S1', [0.4, 0, 0], undefined, 'P3')],
    trailer: { compartments: [{ id: 'chilled', rows: [['P1']] }, { id: 'ambient', rows: [['P2', 'P3']] }] },
  });

  it('counts per stop, pallet and compartment, with fills and running totals', () => {
    const r = simulateDelivery(three());
    const v = 0.4 * 0.3 * 0.25;
    const cap = 1.2 * 0.8 * 2;
    expect(r.stops.map((s) => [s.stop, s.unloaded, s.rehandled, s.running.unloaded, s.running.rehandled])).toEqual([
      ['S1', 2, 1, 2, 1],
      ['S2', 2, 0, 4, 1],
      ['S3', 1, 0, 5, 1],
    ]);
    const s1 = r.stops[0]!;
    expect(s1.unloadedIds).toEqual(['a', 'e']);
    expect(s1.rehandledIds).toEqual(['b']);
    expect(s1.fillBefore).toBeCloseTo((5 * v) / (3 * cap), 3);
    expect(s1.fillAfter).toBeCloseTo((3 * v) / (3 * cap), 3);
    expect(s1.pallets.find((p) => p.pallet === 'P1')).toMatchObject({ compartment: 'chilled', unloaded: 1, rehandled: 1, running: { unloaded: 1, rehandled: 1 } });
    expect(s1.pallets.find((p) => p.pallet === 'P1')!.fillBefore).toBeCloseTo((2 * v) / cap, 3);
    expect(s1.pallets.find((p) => p.pallet === 'P1')!.fillAfter).toBeCloseTo(v / cap, 3);
    expect(s1.compartments).toEqual([
      { compartment: 'chilled', unloaded: 1, rehandled: 1, fillBefore: expect.any(Number), fillAfter: expect.any(Number), running: { unloaded: 1, rehandled: 1 } },
      { compartment: 'ambient', unloaded: 1, rehandled: 0, fillBefore: expect.any(Number), fillAfter: expect.any(Number), running: { unloaded: 1, rehandled: 0 } },
    ]);
    expect(s1.compartments[1]!.fillBefore).toBeCloseTo((3 * v) / (2 * cap), 3);
    expect(r.stops[2]!.fillAfter).toBe(0);
    expect(r.stops[2]!.compartments.map((c) => c.running)).toEqual([{ unloaded: 2, rehandled: 1 }, { unloaded: 3, rehandled: 0 }]);
    expect(r.totals).toMatchObject({ cases: 5, unloaded: 5, rehandled: 1, palletMoves: 0, compartments: [{ compartment: 'chilled', cases: 2, unloaded: 2, rehandled: 1 }, { compartment: 'ambient', cases: 3, unloaded: 3, rehandled: 0 }] });
    expect(r.totals.time).toBeUndefined();
    expect(r.stops[0]!.time).toBeUndefined();
    expect(r.conservation.ok).toBe(true);
    // Plain JSON.
    expect(JSON.parse(JSON.stringify(r))).toEqual(r);
  });

  it('access blockers are off by default; with access, pallets nearer the door in the lane are moved', () => {
    expect(simulateDelivery(three()).totals.palletMoves).toBe(0);
    const r = simulateDelivery(three(), { access: true });
    // Stop 1 needs P1 (nose, lane 0) and P3 (lane 1): P2 stands in front of P1 at the door.
    // Stop 2 needs P1 and P3 again: P2 still holds c (stop 3). Stop 3: P2 only, nothing in front.
    expect(r.stops.map((s) => s.movedPallets)).toEqual([['P2'], ['P2'], []]);
    expect(r.totals.palletMoves).toBe(2);
    expect(accessMoves(three())).toBe(2);
    // An emptied pallet no longer blocks: with c for stop 1, P2 is empty after stop 1 and nothing is in P1's way at stop 2.
    const p = three();
    p.cases[2]!.stop = 'S1';
    expect(simulateDelivery(p, { access: true }).stops.map((s) => s.movedPallets)).toEqual([[], [], []]);
  });

  it('timing: constants give exact times; distributions are seeded', () => {
    const r = simulateDelivery(three(), { access: true, timing: { handle: 10, rehandle: 25, palletMove: 90 } });
    expect(r.stops.map((s) => s.time)).toEqual([2 * 10 + 25 + 90, 2 * 10 + 90, 10]);
    expect(r.stops.map((s) => s.running.time)).toEqual([135, 245, 255]);
    expect(r.totals.time).toBe(255);
    const dist = { handle: { triangular: [5, 8, 15] as [number, number, number] }, rehandle: { uniform: [10, 30] as [number, number] } };
    const a = simulateDelivery(makePlan(), { timing: { ...dist, seed: 4 } });
    const b = simulateDelivery(makePlan(), { timing: { ...dist, seed: 4 } });
    const c = simulateDelivery(makePlan(), { timing: { ...dist, seed: 5 } });
    expect(a).toEqual(b);
    expect(a.totals.time).not.toBe(c.totals.time);
    expect(a.totals.time).toBeGreaterThan(a.totals.cases * 5);
    expect(() => simulateDelivery(three(), { timing: { handle: { exp: -1 } } })).toThrow(/distribution/);
  });

  it('is deterministic: the same plan gives the same result', () => {
    expect(simulateDelivery(makePlan(), { access: true })).toEqual(simulateDelivery(makePlan(), { access: true }));
    expect(makePlan(7)).toEqual(makePlan(7));
    expect(makePlan(8)).not.toEqual(makePlan(7));
  });

  it('deliveryCsv: one row per stop and pallet', () => {
    const csv = deliveryCsv(simulateDelivery(three())).trim().split('\n');
    expect(csv[0]).toBe('stop,stop_seq,pallet,compartment,unloaded,rehandled,fill_before,fill_after,running_unloaded,running_rehandled');
    expect(csv.length).toBe(1 + 3 * 3);
    expect(csv[1]).toMatch(/^S1,1,P1,chilled,1,1,/);
  });
});

describe('conservation', () => {
  it('every case of a valid plan comes off exactly once and nothing is left', () => {
    const p: LoadPlan = makePlan();
    const r = simulateDelivery(p);
    expect(r.conservation).toEqual({ ok: true, planned: p.cases.length, unloaded: p.cases.length, unloadedTwice: [], neverUnloaded: [], wrongStop: [], unknown: [] });
    expect(r.stops.reduce((s, x) => s + x.unloaded, 0)).toBe(p.cases.length);
    expect(r.stops.at(-1)!.fillAfter).toBe(0);
    expect(new Set(r.stops.flatMap((s) => s.unloadedIds)).size).toBe(p.cases.length);
  });

  it('reports a case unloaded twice, never, at the wrong stop, or not in the plan', () => {
    const p = plan(column(['S1', 'S2', 'S3']));
    const c = deliveryConservation(p, [
      { case: 'c0', stop: 'S1' },
      { case: 'c0', stop: 'S1' },
      { case: 'c1', stop: 'S3' },
      { case: 'zz', stop: 'S1' },
    ]);
    expect(c).toEqual({ ok: false, planned: 3, unloaded: 4, unloadedTwice: ['c0'], neverUnloaded: ['c2'], wrongStop: ['c1'], unknown: ['zz'] });
    expect(deliveryConservation(p, [{ case: 'c0', stop: 'S1' }, { case: 'c1', stop: 'S2' }, { case: 'c2', stop: 'S3' }]).ok).toBe(true);
  });

  it('a plan whose cases would be unloaded twice or never is refused before the unload', () => {
    const twice = plan(column(['S1']), ['S1', 'S1']);
    expect(() => simulateDelivery(twice)).toThrow(/listed twice.*unloaded twice/);
    const never = plan(column(['S1']));
    never.trailer.compartments[0]!.rows = [[null]];
    expect(() => simulateDelivery(never)).toThrow(/no place in the trailer; its cases would never be unloaded/);
  });
});

describe('improveLoadPlan (a heuristic)', () => {
  it('restacks a reversed column of identical cases to no rehandles, and leaves the input alone', () => {
    const p = plan(column(['S1', 'S2', 'S3']));
    const before = JSON.stringify(p);
    const r = improveLoadPlan(p);
    expect(r.before.rehandled).toBe(3);
    expect(r.after.rehandled).toBe(0);
    expect(rehandles(r.plan)).toBe(0);
    expect(r.restacked).toEqual([{ pallet: 'P1', casesMoved: 2, rehandledBefore: 3, rehandledAfter: 0 }]);
    expect(validateLoadPlan(r.plan)).toEqual([]);
    expect(JSON.stringify(p)).toBe(before);
    expect(r.heuristic).toMatch(/greedy.*not an optimum/);
  });

  it('swaps floor places so pallets needed first stand nearer the door', () => {
    // One lane: P1 (stop 1) at the nose behind P2 (stop 2) at the door.
    const p: LoadPlan = {
      stops: ['S1', 'S2'],
      pallets: [{ id: 'P1', size: [1.2, 0.8], maxHeight: 2 }, { id: 'P2', size: [1.2, 0.8], maxHeight: 2 }],
      cases: [box('a', 'S1', [0, 0, 0]), box('b', 'S2', [0, 0, 0], undefined, 'P2')],
      trailer: { compartments: [{ id: 'main', rows: [['P1'], ['P2']] }] },
    };
    const r = improveLoadPlan(p);
    expect(r.before).toEqual({ rehandled: 0, palletMoves: 1 });
    expect(r.after).toEqual({ rehandled: 0, palletMoves: 0 });
    expect(r.plan.trailer.compartments[0]!.rows).toEqual([['P2'], ['P1']]);
    expect(r.palletsMoved).toEqual(['P1', 'P2']);
    expect(simulateDelivery(r.plan, { access: true }).totals.palletMoves).toBe(0);
    expect(improveLoadPlan(p, { trailer: false }).after.palletMoves).toBe(1);
  });

  it('lowers the example plan and never makes a count worse', () => {
    const p: LoadPlan = makePlan();
    const r = improveLoadPlan(p);
    expect(r.after.rehandled).toBeLessThan(r.before.rehandled);
    expect(r.after.palletMoves).toBeLessThanOrEqual(r.before.palletMoves);
    expect(simulateDelivery(r.plan).totals.rehandled).toBe(r.after.rehandled);
    expect(simulateDelivery(r.plan, { access: true }).totals.palletMoves).toBe(r.after.palletMoves);
    expect(simulateDelivery(p).totals.rehandled).toBe(r.before.rehandled);
    for (const seed of [1, 2, 3]) {
      const q = improveLoadPlan(makePlan(seed));
      expect(q.after.rehandled).toBeLessThanOrEqual(q.before.rehandled);
      expect(q.after.palletMoves).toBeLessThanOrEqual(q.before.palletMoves);
    }
    expect(improveLoadPlan(p, { restack: false }).after.rehandled).toBe(r.before.rehandled);
    expect(() => improveLoadPlan(p, { passes: -1 })).toThrow(/passes/);
  });
});

describe('CSV load plans', () => {
  const head = 'case,order,stop,stop_seq,pallet,pallet_length,pallet_width,pallet_max_height,length,width,height,x,y,z';

  it('the example CSV gives the same plan and the same result as the JSON', () => {
    const json: LoadPlan = JSON.parse(readFileSync(example('plan.json'), 'utf8'));
    const csv = loadPlanFromCsv(readFileSync(example('plan.csv'), 'utf8'), json.name);
    // CSV has no empty places at the end of a row.
    for (const c of json.trailer.compartments) c.rows = c.rows.map((r) => (r.at(-1) === null ? r.slice(0, -1) : r));
    expect(csv).toEqual(json);
    expect(simulateDelivery(csv, { access: true })).toEqual(simulateDelivery(JSON.parse(readFileSync(example('plan.json'), 'utf8')), { access: true }));
  });

  it('the committed example files are what the script writes', () => {
    expect(JSON.parse(readFileSync(example('plan.json'), 'utf8'))).toEqual(makePlan());
    expect(readFileSync(example('plan.csv'), 'utf8')).toBe(planToCsv(makePlan()));
    const p: LoadPlan = makePlan();
    expect(p.trailer.compartments.length).toBe(3);
    expect(p.pallets.length).toBeGreaterThanOrEqual(8);
    expect(p.pallets.length).toBeLessThanOrEqual(12);
    expect(p.cases.length).toBeGreaterThanOrEqual(300);
    expect(p.cases.length).toBeLessThanOrEqual(600);
    expect(p.stops.length).toBe(6);
  });

  it('columns in any order, quotes, defaults; stop order from stop_seq', () => {
    const text = ['Z,x,y,"case",order,stop,stop_seq,pallet,pallet_length,pallet_width,pallet_max_height,length,width,height,rotated', '0,0,0,"a,1",o1,late,2,P,1.2,0.8,2,0.4,0.3,0.25,0', '0.25,0,0,b,o2,early,1,P,1.2,0.8,2,0.4,0.3,0.25,true', ''].join('\r\n');
    const p = loadPlanFromCsv(text);
    expect(p.stops).toEqual(['early', 'late']);
    expect(p.cases.map((c) => [c.id, c.rotated])).toEqual([['a,1', undefined], ['b', true]]);
    expect(p.trailer).toEqual({ compartments: [{ id: 'main', rows: [['P']] }] });
    expect(p.pallets).toEqual([{ id: 'P', size: [1.2, 0.8], maxHeight: 2, compartment: 'main' }]);
    expect(validateLoadPlan(p)).toEqual([]);
  });

  it('row and lane place pallets; compartments follow their rows', () => {
    const rows = [
      `${head},compartment,row,lane`,
      'a,o,S1,1,P1,1.2,0.8,2,0.4,0.3,0.25,0,0,0,frozen,1,2',
      'b,o,S1,1,P2,1.2,0.8,2,0.4,0.3,0.25,0,0,0,ambient,3,1',
      'c,o,S1,1,P3,1.2,0.8,2,0.4,0.3,0.25,0,0,0,frozen,2,1',
    ];
    expect(loadPlanFromCsv(rows.join('\n')).trailer).toEqual({ compartments: [{ id: 'frozen', rows: [[null, 'P1'], ['P3']] }, { id: 'ambient', rows: [['P2']] }] });
  });

  it('errors name the line and column', () => {
    const ok = 'a,o,S1,1,P,1.2,0.8,2,0.4,0.3,0.25,0,0,0';
    expect(() => loadPlanFromCsv('')).toThrow(/empty/);
    expect(() => loadPlanFromCsv(head.replace(',z', ''))).toThrow(/line 1: missing column z/);
    expect(() => loadPlanFromCsv(`${head},colour`)).toThrow(/line 1: unknown column "colour"/);
    expect(() => loadPlanFromCsv(`${head}\n${ok.replace(',0.25,', ',high,')}`)).toThrow(/line 2, column height: "high" is not a number/);
    expect(() => loadPlanFromCsv(`${head}\n${ok}\n${ok.replace('a,', 'b,').replace(',2,0.4', ',1.8,0.4')}`)).toThrow(/line 3: pallet "P" has pallet_max_height 1.8 here but 2 on line 2/);
    expect(() => loadPlanFromCsv(`${head}\n${ok}\n${ok.replace('a,o,S1,1', 'b,o,S2,1')}`)).toThrow(/line 3: stop_seq 1 is stop "S1"/);
    expect(() => loadPlanFromCsv(`${head}\n${ok},9`)).toThrow(/line 2: 15 fields, but the header has 14/);
    expect(() => loadPlanFromCsv(`${head}\n"a`)).toThrow(/not closed/);
    expect(() => loadPlanFromCsv(head)).toThrow(/no data rows/);
  });
});

describe('deliveryObjects (three.js)', () => {
  it('a box per case, coloured by stop, laid out front to back; highlight hides and marks cases', () => {
    const p: LoadPlan = makePlan();
    const o = deliveryObjects(p, THREE, { stopColours: { 'stop-1': '#ff0000' } });
    expect(o.cases.size).toBe(p.cases.length);
    expect(o.pallets.size).toBe(p.pallets.length);
    expect(o.group.children.length).toBe(p.cases.length + p.pallets.length);
    expect(o.stopColours.get('stop-1')).toBe(0xff0000);
    expect(new Set(o.stopColours.values()).size).toBe(6);
    const first = p.cases.find((c) => c.stop === 'stop-1')!;
    const mesh = o.cases.get(first.id)!;
    expect((mesh.material as THREE.MeshStandardMaterial).color.getHex()).toBe(0xff0000);
    expect(mesh.userData).toEqual({ case: first.id, stop: 'stop-1', order: first.order, pallet: first.pallet });
    // The nose is at x = 0: frozen pallets come before ambient ones.
    expect(o.pallets.get('F1')!.position.x).toBeLessThan(o.pallets.get('A1')!.position.x);
    // A case sits on its pallet's deck.
    const bottom = p.cases.find((c) => c.position[2] === 0)!;
    expect(o.cases.get(bottom.id)!.position.y).toBeCloseTo(0.144 + bottom.size[2] / 2, 9);

    const r = simulateDelivery(p);
    const s = r.stops[0]!;
    o.highlight({ unloading: s.unloadedIds, moved: s.rehandledIds });
    const moved = o.cases.get(s.rehandledIds[0]!)!.material as THREE.MeshStandardMaterial;
    expect(moved.color.getHex()).toBe(0xd62828);
    expect((o.cases.get(s.unloadedIds[0]!)!.material as THREE.MeshStandardMaterial).emissive.getHex()).not.toBe(0);
    o.highlight({ hidden: s.unloadedIds });
    expect(o.cases.get(s.unloadedIds[0]!)!.visible).toBe(false);
    expect(moved.color.getHex()).not.toBe(0xd62828);
    o.highlight();
    expect([...o.cases.values()].every((m) => m.visible)).toBe(true);
    o.dispose();
    expect(() => deliveryObjects(p, {} as never)).toThrow(/pass three.js/);
  });
});

describe('rule, door model, spread and the independent check', () => {
  // a (S1) and b (S3) side by side, b taller; u (S2) sits on b and hangs over a with a 5 cm gap.
  const overhang = () => plan([box('a', 'S1', [0, 0, 0], [0.4, 0.3, 0.2]), box('b', 'S3', [0.4, 0, 0]), box('u', 'S2', [0.2, 0, 0.25])]);

  it("rule 'above' (the default) counts a case over a needed one without resting on it; 'rests-on' does not", () => {
    expect(validateLoadPlan(overhang())).toEqual([]);
    // 'above' is the default.
    expect(simulateDelivery(overhang()).stops[0]!.rehandledIds).toEqual(['u']);
    expect(simulateDelivery(overhang(), { rule: 'rests-on' }).stops[0]!.rehandledIds).toEqual([]);
    expect(blockingCases(overhang().cases, S, 'S1')).toEqual(['u']);
    expect(blockingCases(overhang().cases, S, 'S1', 0.001, 'rests-on')).toEqual([]);
    expect(simulateDelivery(overhang()).options.rule).toBe('above');
    // On a plain column both rules agree.
    for (const order of [['S1', 'S2', 'S3'], ['S3', 'S1', 'S2']]) expect(simulateDelivery(plan(column(order)), { rule: 'rests-on' }).totals.rehandled).toBe(rehandles(plan(column(order))));
    expect(() => simulateDelivery(overhang(), { rule: 'top' as never })).toThrow(/rule must be/);
    expect(simulateDelivery(overhang(), { rule: 'above' }).options.rule).toBe('above');
  });

  /** Two compartments, one lane each row: chilled (P1 nose, P2 its door end), ambient (P3) behind at the rear. */
  const doors = (): LoadPlan => ({
    stops: S,
    pallets: ['P1', 'P2', 'P3'].map((id) => ({ id, size: [1.2, 0.8] as [number, number], maxHeight: 2 })),
    cases: [box('a', 'S1', [0, 0, 0]), box('b', 'S2', [0, 0, 0], undefined, 'P2'), box('c', 'S3', [0, 0, 0], undefined, 'P3')],
    trailer: { compartments: [{ id: 'chilled', rows: [['P1'], ['P2']] }, { id: 'ambient', rows: [['P3']] }] },
  });

  it("access 'doors': only pallets in the same compartment and lane, nearer its door, block", () => {
    const rear = simulateDelivery(doors(), { access: 'rear' });
    const own = simulateDelivery(doors(), { access: 'doors' });
    expect(rear.stops.map((s) => s.movedPallets)).toEqual([['P2', 'P3'], ['P3'], []]);
    expect(own.stops.map((s) => s.movedPallets)).toEqual([['P2'], [], []]);
    expect(simulateDelivery(doors(), { access: true })).toEqual(rear);
    expect(own.options.access).toBe('doors');
    expect(accessMoves(doors(), 'doors')).toBe(1);
    expect(improveLoadPlan(doors(), { access: 'doors' }).after.palletMoves).toBe(0);
    expect(() => simulateDelivery(doors(), { access: 'side' as never })).toThrow(/access must be/);
  });

  it('spread and pallets touched per stop', () => {
    const r = simulateDelivery(doors(), { access: 'rear' });
    expect(r.stops.map((s) => [s.spread, s.palletsTouched])).toEqual([[1, 3], [1, 2], [1, 1]]);
    const p: LoadPlan = makePlan();
    const e = simulateDelivery(p);
    for (const s of e.stops) {
      expect(s.spread).toBe(new Set(p.cases.filter((c) => c.stop === s.stop).map((c) => c.pallet)).size);
      expect(s.palletsTouched).toBe(s.spread);
      expect(s.pallets.filter((x) => x.unloaded > 0).length).toBe(s.spread);
    }
  });

  it('checkDelivery counts again and agrees, under every rule and access model', () => {
    const p: LoadPlan = makePlan();
    for (const opts of [{}, { rule: 'above' as const }, { access: 'rear' as const }, { access: 'doors' as const, rule: 'above' as const }]) {
      expect(checkDelivery(p, simulateDelivery(p, opts), opts)).toEqual({ ok: true, mismatches: [] });
      expect(checkDelivery(doors(), simulateDelivery(doors(), opts), opts).ok).toBe(true);
    }
  });

  it('checkDelivery finds a changed result', () => {
    const p: LoadPlan = makePlan();
    const r = simulateDelivery(p, { access: 'rear' });
    const bad = JSON.parse(JSON.stringify(r));
    bad.stops[0].rehandledIds.pop();
    bad.stops[0].rehandled--;
    bad.stops[1].unloadedIds.push(bad.stops[0].unloadedIds[0]);
    bad.stops[2].movedPallets = [];
    const c = checkDelivery(p, bad, { access: 'rear' });
    expect(c.ok).toBe(false);
    expect(c.mismatches.some((m) => m.startsWith('stops[0].rehandledIds'))).toBe(true);
    expect(c.mismatches.some((m) => m.startsWith('stops[1].unloadedIds'))).toBe(true);
    expect(c.mismatches.some((m) => m.startsWith('conservation: twice'))).toBe(true);
    expect(c.mismatches.some((m) => m.startsWith('stops[2].movedPallets'))).toBe(true);
    bad.totals.rehandled = 0;
    expect(checkDelivery(p, bad, { access: 'rear' }).mismatches.some((m) => m.startsWith('totals'))).toBe(true);
    // Checked with other options than the result's, it disagrees too.
    expect(checkDelivery(p, r, {}).ok).toBe(false);
  });
});

describe('time model', () => {
  /** Stop S1: two cases on P1 under one S2 case; P2 (S2) stands in front of P1 at the door. */
  const timed = (): LoadPlan => ({
    stops: ['S1', 'S2'],
    pallets: [{ id: 'P1', size: [1.2, 0.8], maxHeight: 2, compartment: 'c1' }, { id: 'P2', size: [1.2, 0.8], maxHeight: 2, compartment: 'c1' }],
    cases: [
      { ...box('a', 'S1', [0, 0, 0]), weight: 30 },
      { ...box('b', 'S1', [0.4, 0, 0]), weight: 30 },
      { ...box('c', 'S1', [0.8, 0, 0]), weight: 70 },
      box('u', 'S2', [0, 0, 0.25]),
      box('v', 'S2', [0, 0, 0], undefined, 'P2'),
    ],
    trailer: { compartments: [{ id: 'c1', rows: [['P1'], ['P2']] }] },
  });

  it('parts add up: park, door, shifts, moves, picks and trips, in order', () => {
    const timing = { park: 100, door: 20, handle: 5, rehandle: 10, palletMove: 40, trips: { cases: 2, kg: 80, distance: 10, speed: 1, drop: 7 } };
    const s = simulateDelivery(timed(), { access: 'rear', timing }).stops[0]!;
    // Trips: a+b (2 cases), c alone (would be 130 kg with them): 2 trips of 20 s walking + 7 s.
    expect(s.trips).toBe(2);
    expect(s.timeParts).toEqual({ park: 100, doors: 20, shifts: 40, moves: 10, picks: 15, trips: 54 });
    expect(s.time).toBe(239);
    expect(s.events!.map((e) => e.kind)).toEqual(['park', 'door-open', 'shift-out', 'move-off', 'pick', 'pick', 'pick', 'move-on', 'shift-in', 'trip', 'trip', 'door-close']);
    expect(s.events!.filter((e) => e.kind === 'trip').map((e) => e.cases)).toEqual([['a', 'b'], ['c']]);
    // Back to back, from 0 to the stop's time.
    expect(s.events![0]!.t0).toBe(0);
    for (let i = 1; i < s.events!.length; i++) expect(s.events![i]!.t0).toBe(s.events![i - 1]!.t1);
    expect(s.events!.at(-1)!.t1).toBe(s.time);
    expect(s.events!.find((e) => e.kind === 'move-off')).toMatchObject({ pallet: 'P1', case: 'u' });
  });

  it("with access 'doors', each compartment used opens its own door", () => {
    const p = makePlan();
    const r = simulateDelivery(p, { access: 'doors', timing: { door: 20 } });
    for (const s of r.stops) {
      const comps = new Set(s.pallets.filter((x) => x.unloaded > 0).map((x) => x.compartment));
      expect(s.timeParts!.doors).toBe(20 * comps.size);
      expect(s.events!.filter((e) => e.kind === 'door-open').map((e) => e.compartment).sort()).toEqual([...comps].sort());
    }
    expect(simulateDelivery(p, { timing: { door: 20 } }).stops.every((s) => s.timeParts!.doors === 20)).toBe(true);
  });

  it('the invented defaults run, and are seeded', () => {
    const a = simulateDelivery(makePlan(), { access: 'doors', timing: DEFAULT_DELIVERY_TIMING });
    expect(a.totals.time).toBeGreaterThan(0);
    expect(a.stops.every((s) => s.trips! >= Math.ceil(s.unloaded / 8))).toBe(true);
    expect(simulateDelivery(makePlan(), { access: 'doors', timing: DEFAULT_DELIVERY_TIMING })).toEqual(a);
    expect(simulateDelivery(makePlan()).stops[0]!.events).toBeUndefined();
    expect(() => simulateDelivery(timed(), { timing: { trips: { cases: 0 } } })).toThrow(/trips.cases/);
    expect(() => simulateDelivery(timed(), { timing: { trips: { speed: -1 } } })).toThrow(/trips.speed/);
  });

  it('case weights: checked, read from CSV', () => {
    const p = timed();
    p.cases[2]!.weight = -1;
    expect(validateLoadPlan(p).map((i) => `${i.path}: ${i.message}`)).toEqual(['cases[2].weight: must be a mass in kg, from 0 to 10000']);
    const csv = 'case,order,stop,stop_seq,pallet,pallet_length,pallet_width,pallet_max_height,length,width,height,x,y,z,weight\na,o,S1,1,P,1.2,0.8,2,0.4,0.3,0.25,0,0,0,12.5\nb,o,S1,1,P,1.2,0.8,2,0.4,0.3,0.25,0.4,0,0,';
    expect(loadPlanFromCsv(csv).cases.map((c) => c.weight)).toEqual([12.5, undefined]);
  });
});

describe('layer gaps (supportTolerance)', () => {
  /**
   * A layer-built pallet, invented: the bottom layer has cases of three
   * heights (0.25, 0.24 and 0.235 m), and the layer above goes at the
   * tallest, z = 0.25, leaving 10 and 15 mm gaps over the shorter ones.
   */
  const layered = (): LoadPlan => {
    const heights = [0.25, 0.24, 0.235];
    const bottom: CaseSpec[] = [];
    for (let i = 0; i < 3; i++) for (let j = 0; j < 2; j++) bottom.push(box(`b${i}${j}`, 'S1', [i * 0.4, j * 0.4, 0], [0.4, 0.4, heights[i]!]));
    // Top layer: each case straddles two columns of the bottom, so it is over a tall one and a short one, or two short ones.
    const top = [box('t0', 'S2', [0.2, 0, 0.25], [0.4, 0.4, 0.2]), box('t1', 'S2', [0.6, 0.4, 0.25], [0.4, 0.4, 0.2]), box('t2', 'S2', [0.8, 0, 0.25], [0.4, 0.4, 0.2])];
    return plan([...bottom, ...top]);
  };

  it('a case over a gap within supportTolerance is held up; a bigger gap floats', () => {
    // t0 is over b0x (0.25, flush) and b1x (10 mm below); t1 over b1x and b2x (10 and 15 mm); t2 over b2x only (15 mm).
    expect(validateLoadPlan(layered(), { supportTolerance: 0.011 }).map((i) => i.path)).toEqual(['cases[8].position']);
    const out = validateLoadPlan(layered()).map((i) => `${i.path}: ${i.message}`);
    expect(out).toEqual([
      'cases[7].position: case "t1" floats: its base at z 0.25 is 0.01 m above the highest support under it (z 0.24), more than supportTolerance 0.005 m, on pallet "P1"',
      'cases[8].position: case "t2" floats: its base at z 0.25 is 0.015 m above the highest support under it (z 0.235), more than supportTolerance 0.005 m, on pallet "P1"',
    ]);
    expect(validateLoadPlan(layered(), { supportTolerance: 0.02 })).toEqual([]);
    // The rehandle tolerance stays separate: it does not hold up a case.
    expect(validateLoadPlan(layered(), { tolerance: 0.02 }).length).toBe(2);
    // Overlaps are still refused, whatever the support tolerance.
    const p = layered();
    p.cases.push(box('x', 'S2', [0, 0, 0.24], [0.4, 0.4, 0.1]));
    const bad = validateLoadPlan(p, { supportTolerance: 0.02 });
    expect(bad.length).toBeGreaterThan(0);
    expect(bad.every((i) => i.path === 'cases[9].position')).toBe(true);
    expect(bad.map((i) => i.message)).toContainEqual(expect.stringMatching(/^case "x" overlaps case "b00"/));
  });

  it("both rules count the cases over the gaps; 'rests-on' rests on every case within the gap", () => {
    const opts = { supportTolerance: 0.02 };
    // Stop 1 unloads the whole bottom layer: every top case (stop 2) is in the way.
    expect(simulateDelivery(layered(), opts).stops[0]!.rehandledIds).toEqual(['t0', 't1', 't2']);
    expect(simulateDelivery(layered(), { ...opts, rule: 'rests-on' }).stops[0]!.rehandledIds).toEqual(['t0', 't1', 't2']);
    // Only the 15 mm-short column (b2x) for stop 1: t1 and t2 are over it.
    const p = layered();
    for (const c of p.cases) if (c.id.startsWith('b') && !c.id.startsWith('b2')) c.stop = 'S3';
    expect(simulateDelivery(p, opts).stops[0]!.rehandledIds).toEqual(['t1', 't2']);
    expect(simulateDelivery(p, { ...opts, rule: 'rests-on' }).stops[0]!.rehandledIds).toEqual(['t1', 't2']);
    expect(blockingCases(p.cases, S, 'S1', 0.001, 'rests-on', 0.02)).toEqual(['t1', 't2']);
    // With a smaller support gap, 'rests-on' no longer sees t1 on the short column (it rests on b1x only).
    expect(blockingCases(p.cases, S, 'S1', 0.001, 'rests-on', 0.012)).toEqual([]);
    expect(blockingCases(p.cases, S, 'S1', 0.001, 'above', 0.012)).toEqual(['t1', 't2']);
    // The build order puts every bottom case first; the independent check agrees.
    expect(buildPallets(layered(), opts)[0]!.order.slice(-3).sort()).toEqual(['t0', 't1', 't2']);
    for (const rule of ['above', 'rests-on'] as const) expect(checkDelivery(p, simulateDelivery(p, { ...opts, rule }), { ...opts, rule }).ok).toBe(true);
    expect(simulateDelivery(layered(), opts).options.supportTolerance).toBe(0.02);
  });
});

