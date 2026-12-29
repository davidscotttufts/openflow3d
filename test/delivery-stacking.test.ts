// openflow3d/delivery stacking rules: each finding with hand-checked figures,
// the stop-by-stop check, the layer-gap tolerance, a property test against the
// plain second count, and that plans without rules give the same results as
// before.
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import {
  DEFAULT_DELIVERY_TIMING,
  DEFAULT_SUPPORT_FRACTION,
  LoadPlanError,
  checkStacking,
  loadPlanFromCsv,
  recheckStacking,
  simulateDelivery,
  stackingRulesIssues,
  validateLoadPlan,
  type CaseSpec,
  type LoadPlan,
  type StackingRules,
} from '../src/delivery/index.js';
import { compareStacking, recountStacking, settleCases } from '../src/delivery/stacking.js';

const mod = (m: string) => import(m) as Promise<any>;
const { readFileSync } = await mod('node:fs');
const example = (f: string) => new URL(`../docs/cookbook/delivery/${f}`, import.meta.url);

const S = ['S1', 'S2', 'S3'];
const box = (id: string, stop: string, position: [number, number, number], size: [number, number, number] = [0.4, 0.3, 0.25], extra: Partial<CaseSpec> = {}): CaseSpec => ({ id, size, position, pallet: 'P1', order: `O-${id}`, stop, ...extra });
const plan = (cases: CaseSpec[], stops = S): LoadPlan => ({ version: 1, stops, pallets: [{ id: 'P1', size: [1.2, 0.8], maxHeight: 2 }], cases, trailer: { compartments: [{ id: 'main', rows: [['P1']] }] } });
const fig = (r: ReturnType<typeof checkStacking>, id: string) => r.cases.find((c) => c.case === id)!;

describe('stacking findings, hand-checked', () => {
  // A column bottom up: a (10 kg, carries at most 15), b (12 kg), c (8 kg).
  const column = plan([box('a', 'S3', [0, 0, 0], undefined, { weight: 10, maxLoad: 15 }), box('b', 'S2', [0, 0, 0.25], undefined, { weight: 12 }), box('c', 'S1', [0, 0, 0.5], undefined, { weight: 8 })]);

  it('too tall: the top at 0.75 m over a 0.7 m limit', () => {
    const r = checkStacking(column, { maxHeight: 0.7 });
    const f = r.findings.find((x) => x.code === 'too-tall')!;
    expect(f).toMatchObject({ pallet: 'P1', value: 0.75, limit: 0.7 });
    expect(f.message).toMatch(/0\.75 m tall, above its limit of 0\.7 m/);
    expect(checkStacking(column, { maxHeight: 0.75 }).counts['too-tall']).toBe(0);
    // A pallet's own limit replaces the plan-wide one.
    expect(checkStacking(column, { maxHeight: 0.7, pallets: { P1: { maxHeight: 1 } } }).counts['too-tall']).toBe(0);
  });

  it('too heavy: 10 + 12 + 8 = 30 kg over 25 kg', () => {
    const r = checkStacking(column, { maxWeight: 25 });
    expect(r.findings.filter((x) => x.code === 'too-heavy')).toMatchObject([{ pallet: 'P1', value: 30, limit: 25 }]);
    expect(r.pallets[0]).toMatchObject({ weight: 30, unweighed: 0, height: 0.75, maxWeight: 25 });
  });

  it('overloaded: a carries b and c, 12 + 8 = 20 kg, over its 15 kg; b carries 8 kg', () => {
    const r = checkStacking(column);
    expect(fig(r, 'a').load).toBe(20);
    expect(fig(r, 'b').load).toBe(8);
    expect(fig(r, 'c').load).toBe(0);
    expect(r.findings).toMatchObject([{ code: 'overloaded', case: 'a', value: 20, limit: 15 }]);
    expect(r.findings[0]!.message).toMatch(/carries 20 kg, above its maxLoad of 15 kg/);
    expect(r.ok).toBe(false);
  });

  it('weight is shared in proportion to the contact areas', () => {
    // x (10 kg, 0.8 long) at x 0.1–0.9 over A (x 0–0.4) and B (x 0.4–0.8): contacts 0.3 × 0.3 and 0.4 × 0.3.
    const p = plan([box('A', 'S3', [0, 0, 0]), box('B', 'S3', [0.4, 0, 0]), box('x', 'S1', [0.1, 0, 0.25], [0.8, 0.3, 0.25], { weight: 10 })]);
    const r = checkStacking(p);
    expect(fig(r, 'A').load).toBeCloseTo((10 * 0.09) / 0.21, 6); // 4.285714 kg
    expect(fig(r, 'B').load).toBeCloseTo((10 * 0.12) / 0.21, 6); // 5.714286 kg
    expect(fig(r, 'x').support).toBeCloseTo(0.21 / 0.24, 6); // 0.875: 0.1 m hangs over the end
    expect(fig(r, 'x').restsOn).toEqual(['A', 'B']);
    expect(r.ok).toBe(true);
  });

  it('poorly supported: half a case over air, 0.5 under the default 0.6', () => {
    const p = plan([box('A', 'S3', [0, 0, 0]), box('y', 'S1', [0.2, 0, 0.25])]);
    const r = checkStacking(p);
    expect(DEFAULT_SUPPORT_FRACTION).toBe(0.6);
    expect(r.findings).toMatchObject([{ code: 'poorly-supported', case: 'y', value: 0.5, limit: 0.6 }]);
    expect(r.findings[0]!.message).toMatch(/only 50% of case "y"'s base is held up, less than 60%/);
    expect(checkStacking(p, { supportFraction: 0.5 }).ok).toBe(true);
    expect(checkStacking(p, { pallets: { P1: { supportFraction: 0 } } }).ok).toBe(true);
  });

  it('on a no-stack case: the case resting on it, with the kilograms it puts there', () => {
    const p = plan([box('egg', 'S3', [0, 0, 0], undefined, { noStackOnTop: true }), box('m', 'S1', [0, 0, 0.25], undefined, { weight: 5 })]);
    const r = checkStacking(p);
    expect(r.findings).toMatchObject([{ code: 'on-no-stack', pallet: 'P1', case: 'm', value: 5, limit: 0, on: ['egg'] }]);
    expect(r.counts).toEqual({ 'too-tall': 0, 'too-heavy': 0, overloaded: 0, 'poorly-supported': 0, 'on-no-stack': 1 });
  });

  it('cases without a weight count as 0 and are counted', () => {
    const r = checkStacking(plan([box('a', 'S1', [0, 0, 0]), box('b', 'S1', [0, 0, 0.25], undefined, { weight: 4 })]), { maxWeight: 100 });
    expect(r.pallets[0]).toMatchObject({ weight: 4, unweighed: 1 });
    expect(fig(r, 'a').load).toBe(4);
  });

  it('is deterministic and agrees with the plain count', () => {
    const rules = { maxHeight: 0.7, maxWeight: 25 };
    expect(JSON.stringify(checkStacking(column, rules))).toBe(JSON.stringify(checkStacking(column, rules)));
    expect(recheckStacking(column, checkStacking(column, rules), rules)).toEqual({ ok: true, mismatches: [] });
  });

  it('recheckStacking finds a changed report', () => {
    const r = checkStacking(column);
    r.cases[0]!.load = 19;
    r.findings.pop();
    const c = recheckStacking(column, r);
    expect(c.ok).toBe(false);
    expect(c.mismatches.join('\n')).toMatch(/case "a" load: the report has 19, counting again gives 20/);
    expect(c.mismatches.join('\n')).toMatch(/findings: the report has \[\], counting again gives \[overloaded P1 a\]/);
  });
});

describe('case properties and rules are checked', () => {
  it('maxLoad, keepUpright and noStackOnTop in JSON', () => {
    const p = plan([box('a', 'S1', [0, 0, 0], undefined, { maxLoad: 30, keepUpright: true, noStackOnTop: false })]);
    expect(validateLoadPlan(p)).toEqual([]);
    const bad = plan([box('a', 'S1', [0, 0, 0], undefined, { maxLoad: -1, keepUpright: 'yes' as never, noStackOnTop: 1 as never })]);
    expect(validateLoadPlan(bad).map((i) => i.path)).toEqual(['cases[0].maxLoad', 'cases[0].keepUpright', 'cases[0].noStackOnTop']);
  });

  it('max_load, keep_upright and no_stack_on_top in CSV', () => {
    const csv = ['case,order,stop,stop_seq,pallet,pallet_length,pallet_width,pallet_max_height,length,width,height,x,y,z,weight,max_load,keep_upright,no_stack_on_top', 'a,o1,S1,1,P1,1.2,0.8,2,0.4,0.3,0.25,0,0,0,6,40,1,true', 'b,o1,S1,1,P1,1.2,0.8,2,0.4,0.3,0.25,0,0,0.25,,,,'].join('\n');
    const p = loadPlanFromCsv(csv);
    expect(p.cases[0]).toMatchObject({ weight: 6, maxLoad: 40, keepUpright: true, noStackOnTop: true });
    expect(p.cases[1]).not.toHaveProperty('maxLoad');
    expect(p.cases[1]).not.toHaveProperty('noStackOnTop');
    expect(() => loadPlanFromCsv(csv.replace(',1,true', ',1,maybe'))).toThrow(/line 2, column no_stack_on_top: "maybe" is not 0, 1, true or false/);
  });

  it('bad rules are refused with their paths', () => {
    const p = plan([box('a', 'S1', [0, 0, 0])]);
    expect(stackingRulesIssues({ maxHeight: 0, supportFraction: 2, pallets: { P9: {}, P1: { maxWeigth: 3 } } }, p)).toEqual([
      'maxHeight: must be a height in metres, > 0 and at most 100, got 0',
      'supportFraction: must be a share from 0 to 1, got 2',
      'pallets.P9: no pallet "P9" in the plan',
      'pallets.P1.maxWeigth: unknown field (the fields are maxHeight, maxWeight, supportFraction)',
    ]);
    expect(() => checkStacking(p, { maxWeight: -1 })).toThrow(RangeError);
    expect(() => checkStacking({ ...p, cases: [] })).toThrow(LoadPlanError);
    // NaN and Infinity show as themselves, not as JSON's null.
    expect(stackingRulesIssues({ maxHeight: Number.NaN, maxWeight: Infinity }, p)).toEqual(['maxHeight: must be a height in metres, > 0 and at most 100, got NaN', 'maxWeight: must be a mass in kg, ≥ 0, got Infinity']);
    // A bad tolerance in the rules names its field as a path, like the rest.
    expect(() => checkStacking(p, { tolerance: 1 })).toThrow(/^tolerance: must be a number of metres from 0 to 0\.5, got 1$/);
    expect(() => checkStacking(p, { supportTolerance: -1 })).toThrow(/^supportTolerance: must be a number of metres from 0 to 0\.5, got -1$/);
  });
});

describe('stop by stop', () => {
  // x (for S2) bridges A (for S1) and B (for S3), half on each. When A comes off at S1,
  // x is moved off and put back where it was: half over air.
  const bridge = plan([box('A', 'S1', [0, 0, 0], undefined, { weight: 6 }), box('B', 'S3', [0.4, 0, 0], undefined, { weight: 6 }), box('x', 'S2', [0, 0, 0.25], [0.8, 0.3, 0.25], { weight: 10 })]);

  it('a pallet that becomes unstable after a stop is flagged at that stop', () => {
    const r = simulateDelivery(bridge, { stacking: {} });
    expect(r.stacking!.ok).toBe(true);
    expect(r.stops[0]!.rehandledIds).toEqual(['x']);
    expect(r.stops[0]!.stacking).toMatchObject({ ok: false, findings: [{ code: 'poorly-supported', case: 'x', value: 0.5, limit: 0.6 }] });
    expect(r.stops[0]!.stacking!.appeared).toHaveLength(1);
    expect(r.stops[1]!.stacking).toEqual({ ok: true, findings: [], appeared: [] });
    expect(r.stops[2]!.stacking).toEqual({ ok: true, findings: [], appeared: [] });
  });

  it('a case left hanging settles straight down: no "nothing under it" finding', () => {
    // y (for S2) rests only on A (for S1). After S1, y is put back and settles onto the deck.
    const p = plan([box('A', 'S1', [0, 0, 0], undefined, { weight: 6 }), box('y', 'S2', [0, 0, 0.25], undefined, { weight: 4 }), box('z', 'S3', [0, 0, 0.5], undefined, { weight: 3, maxLoad: 0 })]);
    const r = simulateDelivery(p, { stacking: { supportFraction: 0.6, maxHeight: 0.7 } });
    // Loaded: 0.75 m tall over 0.7 m.
    expect(r.stacking!.findings.map((f) => f.code)).toEqual(['too-tall']);
    // After S1, y and z settle down by 0.25 m: 0.5 m tall, both fully supported.
    expect(r.stops[0]!.stacking).toEqual({ ok: true, findings: [], appeared: [] });
    expect(r.stops[0]!.rehandledIds).toEqual(['y', 'z']); // the counts are unchanged
    expect(r.stops[0]!.stacking!.findings.some((f) => /nothing under it/.test(f.message))).toBe(false);
    // The second count settles the same way.
    const again = recountStacking(p, p.cases.slice(1), { supportFraction: 0.6, maxHeight: 0.7 }, 0.001, 0.005, true);
    expect(again.findings).toEqual([]);
    expect(again.cases.get('y')).toMatchObject({ support: 1, restsOn: [] });
    expect(again.cases.get('z')).toMatchObject({ load: 0, restsOn: ['y'] });
  });

  it('settleCases leaves a valid plan alone and drops only hanging cases', () => {
    const p = plan([box('A', 'S1', [0, 0, 0]), box('B', 'S1', [0, 0, 0.253]), box('C', 'S1', [0.5, 0, 0.4])]);
    const out = settleCases(p.cases, 0.001, 0.005);
    expect(out[0]).toBe(p.cases[0]);
    expect(out[1]).toBe(p.cases[1]); // 3 mm over A, within the support gap: stays
    expect(out[2]!.position).toEqual([0.5, 0, 0]); // hanging: onto the deck
  });

  it('per-stop findings agree with the plain count of what is left', () => {
    const r = simulateDelivery(bridge, { stacking: {} });
    let left = bridge.cases;
    for (const s of r.stops) {
      left = left.filter((c) => c.stop !== s.stop);
      const again = recountStacking(bridge, left, {}, 0.001, 0.005, true);
      expect(compareStacking({ cases: left.map((c) => ({ case: c.id, pallet: 'P1', weight: 0, load: again.cases.get(c.id)!.load, support: again.cases.get(c.id)!.support, restsOn: again.cases.get(c.id)!.restsOn })), findings: s.stacking!.findings }, again).ok).toBe(true);
    }
  });
});

describe('layer gaps: raise supportTolerance for layered builds', () => {
  // Layer 1: A and D are 0.25 m tall, B and C 0.232 m (1.8 cm lower). Layer 2 sits at
  // 0.25 m on the tall ones: E spans A and B, F spans C and D, half on each.
  const L1 = (id: string, x: number, y: number, h: number) => box(id, 'S1', [x, y, 0], [0.6, 0.4, h]);
  const layered = plan([L1('A', 0, 0, 0.25), L1('B', 0.6, 0, 0.232), L1('C', 0, 0.4, 0.232), L1('D', 0.6, 0.4, 0.25), box('E', 'S1', [0.3, 0, 0.25], [0.6, 0.4, 0.25]), box('F', 'S1', [0.3, 0.4, 0.25], [0.6, 0.4, 0.25])]);

  it('at the default 5 mm, the upper layer rests only on the tall cases: poorly supported', () => {
    expect(validateLoadPlan(layered)).toEqual([]); // held up: the plan check only needs the highest support
    const r = checkStacking(layered);
    expect(r.findings.map((f) => [f.code, f.case, f.value])).toEqual([
      ['poorly-supported', 'E', 0.5],
      ['poorly-supported', 'F', 0.5],
    ]);
  });

  it('with supportTolerance 0.02, the 1.8 cm gaps count: fully supported', () => {
    const r = checkStacking(layered, { supportTolerance: 0.02 });
    expect(r.ok).toBe(true);
    expect(fig(r, 'E')).toMatchObject({ support: 1, restsOn: ['A', 'B'] });
    // simulateDelivery's own supportTolerance is used unless the rules set one.
    expect(simulateDelivery(layered, { supportTolerance: 0.02, stacking: {} }).stacking!.ok).toBe(true);
  });
});

describe('property: checkStacking agrees with the plain count on random invented plans', () => {
  const caseArb = fc.record({
    x: fc.integer({ min: 0, max: 9 }),
    y: fc.integer({ min: 0, max: 6 }),
    l: fc.constantFrom(0.3, 0.4, 0.5, 0.6),
    w: fc.constantFrom(0.2, 0.3, 0.4),
    h: fc.constantFrom(0.2, 0.203, 0.25),
    weight: fc.option(fc.integer({ min: 1, max: 25 }), { nil: undefined }),
    maxLoad: fc.option(fc.integer({ min: 0, max: 60 }), { nil: undefined }),
    noStack: fc.boolean(),
    pallet: fc.integer({ min: 0, max: 1 }),
    stop: fc.integer({ min: 0, max: 2 }),
  });
  /** Drop each case where it lands: on the highest case under its footprint, or the deck. */
  const build = (specs: { x: number; y: number; l: number; w: number; h: number; weight?: number; maxLoad?: number; noStack: boolean; pallet: number; stop: number }[]): LoadPlan => {
    const cases: CaseSpec[] = [];
    specs.forEach((s, i) => {
      const x = Math.min(s.x * 0.1, 1.2 - s.l);
      const y = Math.min(s.y * 0.1, 0.8 - s.w);
      const pallet = `P${s.pallet + 1}`;
      const fp = (c: CaseSpec) => Math.min(x + s.l, c.position[0] + c.size[0]) - Math.max(x, c.position[0]) > 0.001 && Math.min(y + s.w, c.position[1] + c.size[1]) - Math.max(y, c.position[1]) > 0.001;
      const z = cases.filter((c) => c.pallet === pallet && fp(c)).reduce((m, c) => Math.max(m, c.position[2] + c.size[2]), 0);
      if (z + s.h > 3) return;
      const c: CaseSpec = { id: `k${i}`, size: [s.l, s.w, s.h], position: [x, y, z], pallet, order: `o${i}`, stop: S[s.stop]! };
      if (s.weight !== undefined) c.weight = s.weight;
      if (s.maxLoad !== undefined) c.maxLoad = s.maxLoad;
      if (s.noStack) c.noStackOnTop = true;
      cases.push(c);
    });
    return { version: 1, stops: S, pallets: [{ id: 'P1', size: [1.2, 0.8], maxHeight: 3 }, { id: 'P2', size: [1.2, 0.8], maxHeight: 3 }], cases, trailer: { compartments: [{ id: 'main', rows: [['P1', 'P2']] }] } };
  };

  it('loads, support, rests-on and findings match, loaded and after every stop', async () => {
    await fc.assert(
      fc.property(fc.array(caseArb, { minLength: 1, maxLength: 30 }), fc.constantFrom<StackingRules>({}, { maxHeight: 1, maxWeight: 60, supportFraction: 0.8 }, { supportFraction: 0.3, supportTolerance: 0.004 }), (specs, rules) => {
        const p = build(specs);
        if (!p.cases.length) return;
        expect(validateLoadPlan(p, rules)).toEqual([]);
        const r = checkStacking(p, rules);
        expect(recheckStacking(p, r, rules).mismatches).toEqual([]);
        const sim = simulateDelivery(p, { stacking: rules });
        expect(sim.stacking).toEqual(r);
        let left = p.cases;
        const sup = rules.supportTolerance ?? 0.005;
        for (const s of sim.stops) {
          left = left.filter((c) => c.stop !== s.stop);
          const again = recountStacking(p, left, rules, 0.001, sup, true);
          const keys = s.stacking!.findings.map((f) => `${f.code} ${f.pallet}${f.case === undefined ? '' : ` ${f.case}`}`).sort();
          expect(keys).toEqual([...again.findings].sort());
        }
      }),
      { seed: 20261224, numRuns: 150 },
    );
  });
});

describe('without rules nothing changes', () => {
  const sha = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex');
  const examplePlan = (): LoadPlan => JSON.parse(readFileSync(example('plan.json'), 'utf8'));
  // Hashes of simulateDelivery's JSON on the example plan, taken from the release before stacking rules (1.1.0).
  const before: [Record<string, unknown>, string][] = [
    [{}, '06497c0cbfd729c6f30d3b2e6df10cdccfb1a7caee1cd664725b2c91a38b313a'],
    [{ access: 'doors', timing: DEFAULT_DELIVERY_TIMING }, '5c13fbec72016f6013a3ddefe65177d452163db3dc008e6af6e2c09618602c11'],
    [{ rule: 'rests-on', supportTolerance: 0.02, access: true }, '0a5203424ef87bac6399fc91822aab4fca5f3fef3b9f07f58c3cfff7283e5157'],
  ];

  it('the example gives byte-identical results to the release before', () => {
    for (const [opts, hash] of before) expect(sha(simulateDelivery(examplePlan(), opts))).toBe(hash);
  });

  it('with rules, only the stacking fields are added', () => {
    for (const [opts, hash] of before) {
      const r = simulateDelivery(examplePlan(), { ...opts, stacking: { maxWeight: 400 } });
      expect(r.stacking).toBeDefined();
      delete r.stacking;
      for (const s of r.stops) {
        expect(s.stacking).toBeDefined();
        delete s.stacking;
      }
      expect(sha(r)).toBe(hash);
    }
  });

  it('the example plan under rules: the report agrees with the plain count', () => {
    const p = examplePlan();
    const rules = { maxHeight: 1.3, maxWeight: 400 };
    const r = checkStacking(p, rules);
    expect(recheckStacking(p, r, rules)).toEqual({ ok: true, mismatches: [] });
  });
});
