// openflow3d/delivery weight and balance: axle loads checked by hand (moment
// balance written out) for a rigid truck and a tractor-trailer, the change
// stop by stop, each finding, a property test against a brute-force sum over
// every case, the vehicle checks, side-door pallet times, and that plans
// without a vehicle give the same results as before.
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import {
  DEFAULT_DELIVERY_TIMING,
  LoadPlanError,
  assertVehicle,
  checkBalance,
  floorPlaces,
  simulateDelivery,
  validateLoadPlan,
  vehicleIssues,
  weighAxles,
  type CaseSpec,
  type LoadPlan,
  type RigidVehicle,
  type TractorTrailerVehicle,
  type VehicleSpec,
} from '../src/delivery/index.js';

const mod = (m: string) => import(m) as Promise<any>;
const { readFileSync } = await mod('node:fs');
const example = (f: string) => new URL(`../docs/cookbook/delivery/${f}`, import.meta.url);
const examplePlan = (): LoadPlan => JSON.parse(readFileSync(example('plan.json'), 'utf8'));
const load = (s: { axles: { group: string; load: number }[] }, g: string) => s.axles.find((a) => a.group === g)!.load;
const axle = (s: { axles: { group: string }[] }, g: string) => s.axles.find((a) => a.group === g) as any;

const sz: [number, number, number] = [0.4, 0.3, 0.25];
const kase = (id: string, pallet: string, stop: string, position: [number, number, number], weight: number): CaseSpec => ({ id, size: sz, position, pallet, order: `O-${id}`, stop, weight });

/** Two pallets one behind the other (rows), each one case. */
function twoRows(): LoadPlan {
  return {
    stops: ['S1', 'S2'],
    pallets: [
      { id: 'F', size: [1.2, 0.8], maxHeight: 2 },
      { id: 'B', size: [1.2, 0.8], maxHeight: 2 },
    ],
    cases: [kase('f', 'F', 'S1', [0, 0, 0], 300), kase('b', 'B', 'S2', [0.8, 0.5, 0], 200)],
    trailer: { compartments: [{ id: 'main', rows: [['F'], ['B']] }] },
  };
}

const rigid = (more: Partial<RigidVehicle> = {}): RigidVehicle => ({ kind: 'rigid', floor: { width: 2.4 }, steer: { position: -1 }, drive: { position: 4 }, ...more });

describe('statics, hand-checked', () => {
  it('rigid truck: one weight between the axles, by moments about each axle', () => {
    // Steer at 0, drive at 5, 1000 kg at 2 m. About the steer axle: R_drive · 5 = 1000 · 2, so 400 kg; the rest, 600 kg, on the steer.
    const v = rigid({ steer: { position: 0 }, drive: { position: 5 } });
    const r = weighAxles(v, [{ weight: 1000, x: 2 }]);
    expect(load(r, 'steer')).toBeCloseTo(600, 3);
    expect(load(r, 'drive')).toBeCloseTo(400, 3);
    expect(r.gross).toBeCloseTo(1000, 3);
    // Behind the drive axle (6 m): R_drive = 1000 · 6 / 5 = 1200, R_steer = −200 (it would lift).
    const behind = weighAxles(v, [{ weight: 1000, x: 6 }]);
    expect(load(behind, 'drive')).toBeCloseTo(1200, 3);
    expect(load(behind, 'steer')).toBeCloseTo(-200, 3);
  });

  it('rigid truck: a case on a pallet on the floor, the empty truck, an extra load, and side to side', () => {
    // Floor from 0.5 m: the pallet's front edge at 0.5, the case's centre 0.2 further, 0.7 m. Across, the
    // 0.8 m row is centred on a 2.4 m floor: pallet from y −0.4, the case's centre at −0.4 + 0.15 = −0.25.
    const plan: LoadPlan = { stops: ['S1'], pallets: [{ id: 'P', size: [1.2, 0.8], maxHeight: 2 }], cases: [kase('a', 'P', 'S1', [0, 0, 0], 100)], trailer: { compartments: [{ id: 'm', rows: [['P']] }] } };
    const v = rigid({ floor: { width: 2.4, front: 0.5 }, steer: { position: -1, empty: 2000, track: 2 }, drive: { position: 4, empty: 1500, track: 2 }, extraLoads: [{ name: 'driver', weight: 80, position: -1.5 }] });
    expect(floorPlaces(plan, v)).toEqual([{ pallet: 'P', row: 0, lane: 0, x0: 0.5, x1: 1.7, y0: -0.4, y1: 0.4 }]);
    const s = checkBalance(plan, v).departure;
    // Case: about the steer (at −1): R_drive · 5 = 100 · (0.7 + 1) → 34; steer 66.
    // Driver: R_drive · 5 = 80 · (−1.5 + 1) → −8; steer 88.
    expect(load(s, 'drive')).toBeCloseTo(1500 + 34 - 8, 3);
    expect(load(s, 'steer')).toBeCloseTo(2000 + 66 + 88, 3);
    expect(s.gross).toBeCloseTo(3500 + 100 + 80, 3);
    expect(s).toMatchObject({ payload: 100, tare: 0, extra: 80, centre: 0.7, lateral: -0.25 });
    // Side: the case's moment −0.25 · 100 goes 34/100 to the drive group: −8.5 kg·m over a 2 m track.
    const d = axle(s, 'drive');
    expect(d.left).toBeCloseTo(1526 / 2 + 8.5 / 2, 6);
    expect(d.right).toBeCloseTo(1526 / 2 - 8.5 / 2, 6);
    expect(d.imbalance).toBeCloseTo(8.5 / 1526, 6);
  });

  it('rigid truck: the empty weight as a mass and centre gives the same as split by hand', () => {
    // 3500 kg at 1 m between −1 and 4: drive 3500 · 2 / 5 = 1400, steer 2100.
    const a = weighAxles(rigid({ empty: { weight: 3500, position: 1 } }), []);
    expect(load(a, 'steer')).toBeCloseTo(2100, 3);
    expect(load(a, 'drive')).toBeCloseTo(1400, 3);
    const b = weighAxles(rigid({ steer: { position: -1, empty: 2100 }, drive: { position: 4, empty: 1400 } }), [{ weight: 500, x: 2 }]);
    const c = weighAxles(rigid({ empty: { weight: 3500, position: 1 } }), [{ weight: 500, x: 2 }]);
    for (const g of ['steer', 'drive']) expect(load(b, g)).toBeCloseTo(load(c, g), 3);
  });

  it('tractor-trailer: trailer on kingpin and axles, then the kingpin onto steer and drive', () => {
    const v: TractorTrailerVehicle = {
      kind: 'tractor-trailer',
      floor: { width: 2.5 },
      steer: { position: -3, empty: 5000 },
      drive: { position: 1.5, empty: 3000 },
      kingpin: { position: 1, empty: 2500 },
      trailer: { position: 11, empty: 4000 },
      extraLoads: [{ weight: 300, position: 0, on: 'tractor' }],
    };
    const r = weighAxles(v, [{ weight: 10000, x: 6 }]);
    // Trailer, about the kingpin (1): R_trailer · 10 = 10000 · 5 → 5000; kingpin 5000; plus the empties.
    const king = 5000 + 2500;
    expect(load(r, 'trailer')).toBeCloseTo(5000 + 4000, 3);
    expect(load(r, 'kingpin')).toBeCloseTo(king, 3);
    // Tractor, about the steer (−3): R_drive · 4.5 = 7500 · 4 + 300 · 3 → (30000 + 900) / 4.5.
    const drive = (king * 4 + 300 * 3) / 4.5;
    expect(load(r, 'drive')).toBeCloseTo(3000 + drive, 3);
    expect(load(r, 'steer')).toBeCloseTo(5000 + king + 300 - drive, 3);
    // The gross is everything once: the kingpin is inside the tractor's loads.
    expect(r.gross).toBeCloseTo(5000 + 3000 + 2500 + 4000 + 10000 + 300, 3);
    expect(axle(r, 'kingpin').share).toBeCloseTo(king / (king + 9000), 6);
    // The empty trailer as a mass and centre: 6500 kg at 1 + 10 · 4000/6500 gives the same split.
    const w: TractorTrailerVehicle = { ...v, kingpin: { position: 1 }, trailer: { position: 11 }, trailerEmpty: { weight: 6500, position: 1 + (10 * 4000) / 6500 } };
    const r2 = weighAxles(w, [{ weight: 10000, x: 6 }]);
    for (const g of ['steer', 'drive', 'trailer', 'kingpin']) expect(load(r2, g)).toBeCloseTo(load(r, g), 6);
  });
});

describe('stop by stop', () => {
  it('the front pallet comes off at S1: the loads change by its share', () => {
    const plan = twoRows();
    const v = rigid({ floor: { width: 2.4, gap: 0.1 }, steer: { position: -1, empty: 2000 }, drive: { position: 4, empty: 1500 }, palletTare: 20 });
    const r = checkBalance(plan, v);
    // Rows: F from 0 to 1.2, B from 1.3 to 2.5. f's centre at 0.2; b's at 1.3 + 1.0 = 2.3. Tares at 0.6 and 1.9.
    const share = (w: number, x: number) => (w * (x + 1)) / 5; // onto the drive group
    const tares = share(20, 0.6) + share(20, 1.9);
    expect(load(r.departure, 'drive')).toBeCloseTo(1500 + share(300, 0.2) + share(200, 2.3) + tares, 3);
    expect(r.stops[0]!.at).toBe('S1');
    expect(load(r.stops[0]!, 'drive')).toBeCloseTo(1500 + share(200, 2.3) + tares, 3);
    expect(load(r.stops[0]!, 'steer')).toBeCloseTo(2000 + 200 + 40 - share(200, 2.3) - tares, 3);
    expect(load(r.stops[1]!, 'drive')).toBeCloseTo(1500 + tares, 3);
    expect(r.stops.map((s) => s.payload)).toEqual([200, 0]);
    expect(r.stops.map((s) => s.tare)).toEqual([40, 40]);
    // The centre of what is on the floor: departure (300·0.2 + 200·2.3 + 20·0.6 + 20·1.9) / 540.
    expect(r.departure.centre).toBeCloseTo((60 + 460 + 12 + 38) / 540, 4);
  });

  it('simulateDelivery gives the same states, and rehandled cases stay where they were', () => {
    // b (for S2) rests on a (for S1): it is moved off at S1 and goes back to the same place.
    const plan: LoadPlan = { stops: ['S1', 'S2'], pallets: [{ id: 'P', size: [1.2, 0.8], maxHeight: 2 }], cases: [kase('a', 'P', 'S1', [0, 0, 0], 50), kase('b', 'P', 'S2', [0, 0, 0.25], 30)], trailer: { compartments: [{ id: 'm', rows: [['P']] }] } };
    const v = rigid({ steer: { position: -1, empty: 2000 }, drive: { position: 4, empty: 1500 } });
    const sim = simulateDelivery(plan, { vehicle: v });
    const rep = checkBalance(plan, v);
    expect(sim.stops[0]!.rehandled).toBe(1);
    expect(sim.balance).toEqual(rep.departure);
    expect(sim.stops.map((s) => s.balance)).toEqual(rep.stops);
    // After S1, b alone: its centre is where it was, x 0.2.
    expect(sim.stops[0]!.balance!.centre).toBe(0.2);
    // A vehicle in the plan is used when none is given; one given wins.
    const own = simulateDelivery({ ...plan, vehicle: v });
    expect(own.balance).toEqual(rep.departure);
    const other = simulateDelivery({ ...plan, vehicle: v }, { vehicle: rigid({ steer: { position: -2 }, drive: { position: 4 } }) });
    expect(other.balance!.gross).toBe(80);
  });
});

describe('findings', () => {
  const plan = twoRows();
  const codes = (v: VehicleSpec) => checkBalance(plan, v).departure.findings.map((f) => f.code);

  it('axle-over and gross-over, with their figures', () => {
    const r = checkBalance(plan, rigid({ drive: { position: 4, empty: 1500, limit: 1600 }, steer: { position: -1, empty: 2000 }, grossLimit: 3900 }));
    const over = r.departure.findings.find((f) => f.code === 'axle-over')!;
    expect(over).toMatchObject({ group: 'drive', limit: 1600 });
    expect(over.value).toBeCloseTo(load(r.departure, 'drive'), 3);
    expect(over.message).toMatch(/drive axle group carries .* kg, over its 1600 kg limit/);
    expect(r.departure.findings.find((f) => f.code === 'gross-over')).toMatchObject({ value: 4000, limit: 3900 });
    expect(r.ok).toBe(false);
    // After both stops the drive group is back to 1500 kg: no finding.
    expect(r.stops[1]!.ok).toBe(true);
  });

  it('steer-light: less than the given share of the gross on the steer axle', () => {
    // A load far back: steer share falls.
    const v = rigid({ steer: { position: -1, empty: 500 }, drive: { position: 2, empty: 1500 }, minSteerShare: 0.4 });
    const s = checkBalance(plan, v).departure;
    const f = s.findings.find((x) => x.code === 'steer-light')!;
    expect(f.value).toBeCloseTo(load(s, 'steer') / s.gross, 6);
    expect(f.limit).toBe(0.4);
  });

  it('lateral-imbalance: only on a group with a track', () => {
    // b sits right of the centreline (y 0.5 to 0.8 on a 0.8 m pallet centred: −0.4 + 0.65 = 0.25).
    const v = rigid({ steer: { position: -1, empty: 100, track: 2 }, drive: { position: 4, empty: 100, track: 2 }, maxLateralShare: 0.05 });
    const s = checkBalance({ ...plan, cases: [plan.cases[1]!] , stops: ['S2'] }, v).departure;
    const fs = s.findings.filter((f) => f.code === 'lateral-imbalance');
    expect(fs.length).toBeGreaterThan(0);
    for (const f of fs) {
      const a = axle(s, f.group!);
      expect(a.right).toBeGreaterThan(a.left);
      expect(f.value).toBeCloseTo((a.right - a.left) / a.load, 6);
    }
    expect(vehicleIssues(rigid({ maxLateralShare: 0.1 }))).toEqual(['maxLateralShare: needs a track on at least one axle group (the imbalance is worked out from it)']);
  });

  it('axle-lifted: a weight ahead of the steer axle with nothing else', () => {
    expect(codes(rigid({ steer: { position: 3 }, drive: { position: 4 } }))).toContain('axle-lifted');
  });

  it('no findings without limits', () => {
    expect(codes(rigid())).toEqual([]);
  });
});

describe('the vehicle is checked', () => {
  it('names each problem with its path', () => {
    expect(vehicleIssues(null)).toEqual([expect.stringMatching(/^vehicle: must be an object/)]);
    expect(vehicleIssues({ kind: 'van' })).toEqual(['kind: must be "rigid" or "tractor-trailer", got "van"']);
    const bad = vehicleIssues({ kind: 'rigid', floor: { width: 0 }, steer: { position: 5 }, drive: { position: 4, limit: -1 }, empty: { weight: 3000, position: 1 }, extraLoads: [{ weight: 50, position: 0, on: 'tractor' }], colour: 'red' });
    expect(bad).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^colour: unknown field/),
        'floor.width: must be a width in metres, > 0 and at most 10',
        'drive.limit: must be a mass in kg, from 0 to 1000000',
        'drive.position: must be behind the steer axle group (more than 5 m), got 4 m',
        'extraLoads[0].on: only for a tractor-trailer (a rigid truck is one body)',
      ]),
    );
    expect(vehicleIssues({ kind: 'rigid', floor: { width: 2 }, steer: { position: -1, empty: 1 }, drive: { position: 4 }, empty: { weight: 1, position: 0 } })).toEqual(['empty: give the empty weight either as empty or as steer.empty and drive.empty, not both']);
    const tt = vehicleIssues({ kind: 'tractor-trailer', floor: { width: 2.5 }, steer: { position: -3 }, drive: { position: 1 }, kingpin: { position: 9, track: 1 }, trailer: { position: 8 }, extraLoads: [{ weight: 1, position: 0 }] });
    expect(tt).toEqual(expect.arrayContaining(['kingpin.track: unknown field (the fields are position, empty, limit)', 'trailer.position: must be behind the kingpin (more than 9 m), got 8 m', 'extraLoads[0].on: must be "tractor" or "trailer" (the body it rests on), got undefined']));
  });

  it('keeps the kingpin between the tractor\'s steer and drive groups', () => {
    const tt = (kingpin: number): TractorTrailerVehicle => ({ kind: 'tractor-trailer', floor: { width: 2.5 }, steer: { position: 0 }, drive: { position: 4 }, kingpin: { position: kingpin }, trailer: { position: 12 } });
    // Ahead of the steer axle (or at it): refused, with its path.
    expect(vehicleIssues(tt(-1))).toEqual(["kingpin.position: must be behind the tractor's steer axle group (more than 0 m), got -1 m"]);
    expect(vehicleIssues(tt(0))).toEqual(["kingpin.position: must be behind the tractor's steer axle group (more than 0 m), got 0 m"]);
    expect(() => assertVehicle(tt(-1), twoRows())).toThrow(/Invalid vehicle:\n {2}kingpin\.position: must be behind the tractor's steer axle group/);
    // Behind the drive group's centre: refused too (it would take weight off the steer axle).
    expect(vehicleIssues(tt(4.5))).toEqual(["kingpin.position: must be at or ahead of the centre of the tractor's drive axle group (at most 4 m), got 4.5 m: a fifth wheel behind the drive axles would take weight off the steer axle"]);
    expect(() => assertVehicle(tt(4.5), twoRows())).toThrow(/kingpin\.position: must be at or ahead/);
    // Between them, or right over the drive group: accepted.
    expect(vehicleIssues(tt(3.6))).toEqual([]);
    expect(vehicleIssues(tt(4))).toEqual([]);
    // In a plan's own vehicle, the path is under vehicle.
    expect(validateLoadPlan({ ...twoRows(), vehicle: tt(-1) }).map((i) => `${i.path}: ${i.message}`)).toEqual(expect.arrayContaining([expect.stringMatching(/^vehicle\.kingpin\.position: must be behind/)]));
  });

  it('checks the plan fits the floor', () => {
    const plan = twoRows();
    expect(vehicleIssues(rigid({ floor: { width: 0.7 } }), plan)).toEqual(['floor.width: row 1 is 0.8 m wide, wider than the floor (0.7 m)', 'floor.width: row 2 is 0.8 m wide, wider than the floor (0.7 m)']);
    expect(vehicleIssues(rigid({ floor: { width: 2.4, length: 2.3 } }), plan)).toEqual(['floor.length: the last row ends at 2.4 m, past the end of the floor (2.3 m)']);
    expect(vehicleIssues(rigid({ floor: { width: 2.4, rows: [0] } }), plan)).toEqual(['floor.rows: gives 1 row front, but the plan has 2 rows']);
    expect(vehicleIssues(rigid({ floor: { width: 2.4, rows: [0, 1] } }), plan)).toEqual(['floor.rows: row 2 starts at 1 m, before row 1 ends (1.2 m)']);
    // Rows given by hand: B at 3 m.
    expect(floorPlaces(plan, rigid({ floor: { width: 2.4, rows: [0.2, 3] } })).map((p) => p.x0)).toEqual([0.2, 3]);
    // In the plan: validated with the plan, and simulateDelivery refuses it.
    const withVehicle = { ...plan, vehicle: rigid({ floor: { width: 0.7 } }) };
    expect(validateLoadPlan(withVehicle).map((i) => i.path)).toEqual(['vehicle.floor.width', 'vehicle.floor.width']);
    expect(() => simulateDelivery(withVehicle)).toThrow(LoadPlanError);
    expect(() => simulateDelivery(plan, { vehicle: rigid({ floor: { width: 0.7 } }) })).toThrow(/Invalid vehicle/);
    expect(validateLoadPlan({ ...plan, vehicle: 'truck' })).toEqual([{ path: 'vehicle', message: expect.stringMatching(/must be an object/) }]);
  });

  it('lays out compartments with a bulkhead, lanes centred with a lane gap, empty places', () => {
    const plan: LoadPlan = {
      stops: ['S1'],
      pallets: [
        { id: 'A', size: [1.2, 0.8], maxHeight: 2 },
        { id: 'B', size: [1.0, 1.2], maxHeight: 2 },
        { id: 'C', size: [1.2, 0.8], maxHeight: 2 },
      ],
      cases: [kase('a', 'A', 'S1', [0, 0, 0], 1)],
      trailer: { compartments: [{ id: 'x', rows: [['A', 'B']] }, { id: 'y', rows: [[null, 'C']] }] },
    };
    const places = floorPlaces(plan, rigid({ floor: { width: 2.5, front: 0.1, gap: 0.05, bulkhead: 0.2, laneGap: 0.1 } }));
    // Row 1: 0.8 + 0.1 + 1.2 = 2.1 wide, from −1.05; 1.2 long (A). Row 2 from 0.1 + 1.2 + 0.05 + 0.2 = 1.55;
    // an empty place is as wide as the widest pallet (1.2): 1.2 + 0.1 + 0.8 = 2.1, C from −1.05 + 1.3 = 0.25.
    expect(places).toEqual([
      { pallet: 'A', row: 0, lane: 0, x0: 0.1, x1: 1.3, y0: -1.05, y1: -0.25 },
      { pallet: 'B', row: 0, lane: 1, x0: 0.1, x1: 1.1, y0: -0.15, y1: 1.05 },
      { pallet: 'C', row: 1, lane: 1, x0: 1.55, x1: 2.75, y0: 0.25, y1: 1.05 },
    ]);
  });
});

describe('a second, plainer count: every case on its own', () => {
  // Plans of 1–6 pallets (0.8 × 1.2, length along the floor) in 1–3 rows of 1–2 lanes, each with a few
  // columns of weighed cases, for 1–4 stops. The test lays the pallets out itself and sums each case's
  // weight onto the supports with the lever rule, written out here, then compares every state.
  const arb = fc.record({
    rows: fc.array(fc.array(fc.boolean(), { minLength: 2, maxLength: 2 }), { minLength: 1, maxLength: 3 }),
    stops: fc.integer({ min: 1, max: 4 }),
    cols: fc.array(fc.record({ x: fc.integer({ min: 0, max: 2 }), y: fc.integer({ min: 0, max: 1 }), n: fc.integer({ min: 1, max: 3 }), kg: fc.array(fc.double({ min: 0, max: 40, noNaN: true }), { minLength: 3, maxLength: 3 }), stop: fc.array(fc.integer({ min: 0, max: 3 }), { minLength: 3, maxLength: 3 }) }), { minLength: 1, maxLength: 12 }),
    front: fc.double({ min: 0, max: 0.5, noNaN: true }),
    gap: fc.double({ min: 0, max: 0.2, noNaN: true }),
    tare: fc.double({ min: 0, max: 30, noNaN: true }),
    trailer: fc.boolean(),
    s: fc.double({ min: -3, max: 1, noNaN: true }),
    span: fc.double({ min: 1, max: 6, noNaN: true }),
  });

  it('matches checkBalance at departure and after every stop', async () => {
    await fc.assert(
      fc.property(arb, (a) => {
        const stops = Array.from({ length: a.stops }, (_, i) => `S${i + 1}`);
        const rows = a.rows.map((r, ri) => r.map((on, li) => (on || (ri === 0 && li === 0) ? `P${ri}${li}` : null)));
        const ids = rows.flat().filter((x): x is string => x !== null);
        const cases: CaseSpec[] = [];
        const used = new Set<string>();
        a.cols.forEach((c, k) => {
          const pallet = ids[k % ids.length]!;
          const key = `${pallet} ${c.x} ${c.y}`;
          if (used.has(key)) return;
          used.add(key);
          for (let z = 0; z < c.n; z++) cases.push(kase(`c${k}-${z}`, pallet, stops[c.stop[z]! % a.stops]!, [c.x * 0.4, c.y * 0.4, z * 0.25], c.kg[z]!));
        });
        if (!cases.length) return;
        const plan: LoadPlan = { stops, pallets: ids.map((id) => ({ id, size: [1.2, 0.8], maxHeight: 2 })), cases, trailer: { compartments: [{ id: 'm', rows }] } };
        const floor = { width: 2.4, front: a.front, gap: a.gap };
        const v: VehicleSpec = a.trailer
          ? { kind: 'tractor-trailer', floor, steer: { position: a.s - 3, empty: 4000, track: 2 }, drive: { position: a.s, empty: 3000, track: 1.8 }, kingpin: { position: a.s - 0.3, empty: 1500 }, trailer: { position: a.s - 0.3 + a.span + 4, empty: 3500, track: 2 }, palletTare: a.tare, extraLoads: [{ weight: 90, position: a.s - 3.5, lateral: -0.5, on: 'tractor' }, { weight: 60, position: 2, lateral: 0.3, on: 'trailer' }] }
          : { kind: 'rigid', floor, steer: { position: a.s, empty: 2500, track: 2 }, drive: { position: a.s + a.span, empty: 2000, track: 1.8 }, palletTare: a.tare, extraLoads: [{ weight: 90, position: a.s - 0.5, lateral: -0.5 }] };
        expect(validateLoadPlan(plan)).toEqual([]);
        const report = checkBalance(plan, v);

        // The test's own layout: row r starts at front + r · (1.2 + gap); a row of two 0.8 m places is 1.6 m
        // wide, centred on the 2.4 m floor, so lane l starts at −0.8 + 0.8 · l.
        const where = new Map<string, [number, number]>();
        rows.forEach((r, ri) => r.forEach((id, li) => id && where.set(id, [a.front + ri * (1.2 + a.gap), -0.8 + 0.8 * li])));
        const brute = (onBoard: CaseSpec[]) => {
          // Lever rule: a weight w at x between a (front) and b (rear) puts w(b − x)/(b − a) on a, w(x − a)/(b − a) on b.
          const lever = (w: number, x: number, fa: number, fb: number) => [(w * (fb - x)) / (fb - fa), (w * (x - fa)) / (fb - fa)] as const;
          const tot: Record<string, { r: number; m: number }> = { steer: { r: 0, m: 0 }, drive: { r: 0, m: 0 }, trailer: { r: 0, m: 0 }, kingpin: { r: 0, m: 0 } };
          const points: { w: number; x: number; y: number; on: 'tractor' | 'trailer' }[] = [];
          for (const c of onBoard) {
            const [px, py] = where.get(c.pallet)!;
            points.push({ w: c.weight!, x: px + c.position[0] + 0.2, y: py + c.position[1] + 0.15, on: 'trailer' });
          }
          for (const [px, py] of where.values()) points.push({ w: a.tare, x: px + 0.6, y: py + 0.4, on: 'trailer' });
          for (const e of v.extraLoads!) points.push({ w: e.weight, x: e.position, y: e.lateral ?? 0, on: e.on ?? 'trailer' });
          const add = (g: string, w: number, y: number) => ((tot[g]!.r += w), (tot[g]!.m += w * y));
          if (v.kind === 'rigid') {
            for (const p of points) {
              const [f, b] = lever(p.w, p.x, v.steer.position, v.drive.position);
              add('steer', f, p.y), add('drive', b, p.y);
            }
            add('steer', v.steer.empty!, 0), add('drive', v.drive.empty!, 0);
          } else {
            for (const p of points) {
              if (p.on === 'tractor') {
                const [f, b] = lever(p.w, p.x, v.steer.position, v.drive.position);
                add('steer', f, p.y), add('drive', b, p.y);
              } else {
                const [k, t] = lever(p.w, p.x, v.kingpin.position, v.trailer.position);
                add('trailer', t, p.y);
                add('kingpin', k, p.y);
                // The kingpin's share passes straight on to the tractor.
                const [f, b] = lever(k, v.kingpin.position, v.steer.position, v.drive.position);
                add('steer', f, p.y), add('drive', b, p.y);
              }
            }
            add('steer', v.steer.empty!, 0), add('drive', v.drive.empty!, 0), add('trailer', v.trailer.empty!, 0), add('kingpin', v.kingpin.empty!, 0);
            const [f, b] = lever(v.kingpin.empty!, v.kingpin.position, v.steer.position, v.drive.position);
            add('steer', f, 0), add('drive', b, 0);
          }
          return tot;
        };
        let onBoard = cases;
        const states = [report.departure, ...report.stops];
        states.forEach((s, k) => {
          if (k > 0) onBoard = onBoard.filter((c) => c.stop !== stops[k - 1]);
          const t = brute(onBoard);
          const all = onBoard.reduce((n, c) => n + c.weight!, 0) + a.tare * ids.length + v.extraLoads!.reduce((n, e) => n + e.weight, 0) + (v.kind === 'rigid' ? 4500 : 12000);
          expect(s.gross).toBeCloseTo(all, 2);
          for (const g of s.axles) {
            expect(g.load).toBeCloseTo(t[g.group]!.r, 2);
            const spec = (v as any)[g.group];
            if (spec.track) {
              expect(g.left!).toBeCloseTo(t[g.group]!.r / 2 - t[g.group]!.m / spec.track, 2);
              expect(g.right!).toBeCloseTo(t[g.group]!.r / 2 + t[g.group]!.m / spec.track, 2);
            }
          }
          expect(s.axles.filter((g) => g.group !== 'kingpin').reduce((n, g) => n + g.load, 0)).toBeCloseTo(s.gross, 2);
        });
      }),
      { numRuns: 150, seed: 20261224 },
    );
  });
});

describe('side doors', () => {
  const sha = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex');
  it('palletMoveSide defaults to palletMove; when set, only side-door compartments take it', () => {
    const base = simulateDelivery(examplePlan(), { access: 'doors', timing: DEFAULT_DELIVERY_TIMING });
    expect(sha(simulateDelivery(examplePlan(), { access: 'doors', timing: { ...DEFAULT_DELIVERY_TIMING, palletMoveSide: DEFAULT_DELIVERY_TIMING.palletMove } }))).toBe(sha(base));
    const slow = simulateDelivery(examplePlan(), { access: 'doors', timing: { ...DEFAULT_DELIVERY_TIMING, palletMoveSide: 90 } });
    const comp = new Map<string, string>();
    for (const c of examplePlan().trailer.compartments) for (const r of c.rows) for (const id of r) if (id) comp.set(id, c.id);
    let sideMoves = 0;
    slow.stops.forEach((s, k) => {
      const side = s.movedPallets.filter((p) => comp.get(p) !== 'ambient').length;
      sideMoves += side;
      expect(s.time! - base.stops[k]!.time!).toBeCloseTo(side * 45, 6);
    });
    expect(sideMoves).toBeGreaterThan(0);
    // With one rear door there is no side door: nothing changes.
    expect(sha(simulateDelivery(examplePlan(), { access: 'rear', timing: { ...DEFAULT_DELIVERY_TIMING, palletMoveSide: 90 } }))).toBe(sha(simulateDelivery(examplePlan(), { access: 'rear', timing: DEFAULT_DELIVERY_TIMING })));
  });
});

describe('without a vehicle nothing changes', () => {
  const sha = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex');
  // The same hashes as the stacking tests: simulateDelivery's JSON on the example plan in 1.1.0.
  const before: [Record<string, unknown>, string][] = [
    [{}, '06497c0cbfd729c6f30d3b2e6df10cdccfb1a7caee1cd664725b2c91a38b313a'],
    [{ access: 'doors', timing: DEFAULT_DELIVERY_TIMING }, '5c13fbec72016f6013a3ddefe65177d452163db3dc008e6af6e2c09618602c11'],
    [{ rule: 'rests-on', supportTolerance: 0.02, access: true }, '0a5203424ef87bac6399fc91822aab4fca5f3fef3b9f07f58c3cfff7283e5157'],
  ];

  it('byte-identical results, and with a vehicle only the balance fields are added', () => {
    const v: RigidVehicle = JSON.parse(readFileSync(example('rigid.json'), 'utf8'));
    for (const [opts, hash] of before) {
      expect(sha(simulateDelivery(examplePlan(), opts))).toBe(hash);
      const r = simulateDelivery(examplePlan(), { ...opts, vehicle: v });
      expect(r.balance).toBeDefined();
      delete r.balance;
      for (const s of r.stops) {
        expect(s.balance).toBeDefined();
        delete s.balance;
      }
      expect(sha(r)).toBe(hash);
    }
  });

  it('the example vehicles fit the example plan; the rigid one has a finding after stop-2', () => {
    for (const f of ['rigid.json', 'tractor-trailer.json']) expect(vehicleIssues(JSON.parse(readFileSync(example(f), 'utf8')), examplePlan())).toEqual([]);
    const r = checkBalance(examplePlan(), JSON.parse(readFileSync(example('rigid.json'), 'utf8')));
    expect(r.departure.payload).toBeCloseTo(3164.4, 6);
    expect(r.stops.filter((s) => !s.ok).map((s) => [s.at, s.findings.map((f) => `${f.code} ${f.group}`)])).toEqual([['stop-2', ['lateral-imbalance drive']]]);
    expect(checkBalance(examplePlan(), JSON.parse(readFileSync(example('tractor-trailer.json'), 'utf8'))).ok).toBe(true);
  });
});
