// Physics where it matters, through co-simulation: the rule-of-thumb topple
// and slide check (hand-worked numbers), and the example curve cell, where
// 2 m/s tips the tall cartons, 1.5 m/s doesn't, and the check's recommended
// speed fed back to the curve slows it only for the tall ones.
import { describe, expect, it } from 'vitest';
import { CoSimulation, GRAVITY, SimParticipant, ToppleCheck, toppleCheck, type CosimModel } from '../src/cosim/index.js';

const mod = (m: string) => import(m) as Promise<any>;
const { readFileSync } = await mod('node:fs');
const read = (p: string) => JSON.parse(readFileSync(new URL(`../${p}`, import.meta.url), 'utf8'));

describe('toppleCheck (rule of thumb)', () => {
  const curve = { kind: 'curve', radius: 0.8 } as const;

  it('a tall, narrow carton tips at 2 m/s on a 0.8 m curve, not at 1.5 m/s', () => {
    const fast = toppleCheck({ speed: 2, width: 0.3, height: 0.7, place: curve });
    // a = v²/r = 5 m/s²; a/g = 0.51 > (w/2)/h_cg = 0.15/0.35 = 0.4286, which is below μ = 0.6.
    expect(fast.acceleration).toBeCloseTo(5, 12);
    expect(fast.tipLimit).toBeCloseTo(0.15 / 0.35, 12);
    expect(fast.slideLimit).toBe(0.6);
    expect(fast).toMatchObject({ topple: true, slide: false });
    expect(fast.maxSpeed).toBeCloseTo(Math.sqrt((0.15 / 0.35) * GRAVITY * 0.8), 12);
    expect(toppleCheck({ speed: 1.5, width: 0.3, height: 0.7, place: curve })).toMatchObject({ topple: false, slide: false });
  });

  it('a low carton neither tips nor slides at 2 m/s; on a slippery belt it slides, it does not tip', () => {
    expect(toppleCheck({ speed: 2, width: 0.4, height: 0.3, place: curve })).toMatchObject({ topple: false, slide: false });
    // μ 0.3 < a/g 0.51 < tip limit 1.33: it slides.
    expect(toppleCheck({ speed: 2, width: 0.4, height: 0.3, friction: 0.3, place: curve })).toMatchObject({ topple: false, slide: true });
    // A box that slides first can't tip: friction caps the sideways force.
    expect(toppleCheck({ speed: 3, width: 0.3, height: 0.7, friction: 0.2, place: curve })).toMatchObject({ topple: false, slide: true });
  });

  it('a divert pushes with v·sin θ / τ; the centre of gravity can be given', () => {
    const d = toppleCheck({ speed: 2, width: 0.3, height: 0.7, place: { kind: 'divert', angle: 30, contactTime: 0.2 } });
    expect(d.acceleration).toBeCloseTo(5, 12);
    expect(d.topple).toBe(true);
    expect(d.maxSpeed).toBeCloseTo(((0.15 / 0.35) * GRAVITY * 0.2) / 0.5, 12);
    // Heavy at the bottom: the centre of gravity at a quarter of the height, so it stays up.
    expect(toppleCheck({ speed: 2, width: 0.3, height: 0.7, cogHeight: 0.175, place: curve }).topple).toBe(false);
  });

  it('checks its inputs', () => {
    expect(() => toppleCheck({ speed: -1, width: 0.3, height: 0.7, place: curve })).toThrow(/speed must be a finite number ≥ 0/);
    expect(() => toppleCheck({ speed: 1, width: 0, height: 0.7, place: curve })).toThrow(/width must be a finite number > 0/);
    expect(() => toppleCheck({ speed: 1, width: 0.3, height: 0.7, place: { kind: 'curve', radius: 0 } })).toThrow(/radius/);
    expect(() => toppleCheck({ speed: 1, width: 0.3, height: 0.7, place: { kind: 'divert', angle: 120, contactTime: 0.2 } })).toThrow(/at most 90 degrees/);
    expect(() => toppleCheck({ speed: 1, width: 0.3, height: 0.7, place: { kind: 'slope' } as never })).toThrow(/place must be/);
    expect(() => new ToppleCheck('t', { place: curve, safety: 0 })).toThrow(/safety must be a number > 0/);
    const t = new ToppleCheck('t', { place: curve });
    expect(() => t.setValues({ speed: 1e308 })).toThrow(/"speed" must be from 0 to 100 \(m\/s\)/);
    expect(() => t.setValues({ speed: 2 })).not.toThrow();
  });
});

const scenario = read('examples/cosim/curve-cell.json');
const cellModel = read('examples/cosim/curve-cell.cosim.json') as CosimModel;

/** The curve cell for 600 s: the plant first (it returns early on each carton), the check after it. */
async function runCell(opts: { curveSpeed: number; feedback: boolean }) {
  const model: CosimModel = { ...cellModel, variables: cellModel.variables.map((v) => (v.name === 'curve.speed' ? { ...v, start: opts.curveSpeed } : v)) };
  const plant = new SimParticipant({ name: 'plant', model, scenario });
  const check = new ToppleCheck('topple', { place: { kind: 'curve', radius: plant.getValues(['curve.radius'])['curve.radius'] as number }, nominalSpeed: opts.curveSpeed });
  const connections = [
    { from: 'plant.curve.entered', to: 'topple.entered' },
    { from: 'plant.curve.lastWidth', to: 'topple.width' },
    { from: 'plant.curve.lastHeight', to: 'topple.height' },
    { from: 'plant.curve.lastSpeed', to: 'topple.speed' },
    { from: 'plant.infeed.entered', to: 'topple.aheadEntered' },
    { from: 'plant.infeed.lastWidth', to: 'topple.aheadWidth' },
    { from: 'plant.infeed.lastHeight', to: 'topple.aheadHeight' },
  ];
  if (opts.feedback) connections.push({ from: 'topple.recommendedSpeed', to: 'plant.curve.speed' });
  const co = new CoSimulation({
    participants: [plant, check],
    connections,
    stepSize: 1,
    eventAware: true,
    record: ['plant.curve.entered', 'plant.curve.lastHeight', 'plant.curve.lastSpeed', 'topple.toppled', 'topple.recommendedSpeed'],
  });
  await co.initialize();
  await co.run(600);
  const out = await co.get(['topple.checked', 'topple.unchecked', 'topple.toppled', 'topple.slid', 'plant.curve.entered', 'plant.out.consumed']);
  // Each carton as it reached the curve: its height and the curve's speed then.
  const arrivals = co.rows.filter((r, i) => i > 0 && r.values['plant.curve.entered'] !== co.rows[i - 1]!.values['plant.curve.entered']).map((r) => ({ h: r.values['plant.curve.lastHeight'] as number, v: r.values['plant.curve.lastSpeed'] as number }));
  await co.terminate();
  return { out, arrivals, co };
}

describe('the curve cell (co-simulated physics check)', () => {
  it('at 2 m/s every tall carton tips; small ones are fine; each carton is checked once, alone', async () => {
    const { out, arrivals } = await runCell({ curveSpeed: 2, feedback: false });
    const tall = arrivals.filter((a) => a.h > 0.5).length;
    expect(tall).toBeGreaterThan(20);
    expect(out['topple.toppled']).toBe(tall);
    expect(out['topple.slid']).toBe(0);
    expect(out['topple.checked']).toBe(out['plant.curve.entered']);
    expect(out['topple.unchecked']).toBe(0);
    expect(arrivals.every((a) => a.v === 2)).toBe(true);
  }, 60_000);

  it('at 1.5 m/s nothing tips', async () => {
    const { out } = await runCell({ curveSpeed: 1.5, feedback: false });
    expect(out['topple.checked']).toBeGreaterThan(100);
    expect(out['topple.toppled']).toBe(0);
  }, 60_000);

  it('with the recommended speed fed back, the curve slows further for tall cartons, and nothing tips', async () => {
    const { out, arrivals } = await runCell({ curveSpeed: 2, feedback: true });
    expect(out['topple.toppled']).toBe(0);
    const tall = arrivals.filter((a) => a.h > 0.5);
    const small = arrivals.filter((a) => a.h < 0.5);
    const safe = 0.9 * Math.sqrt((0.15 / 0.35) * GRAVITY * 0.8);
    expect(tall.length).toBeGreaterThan(20);
    expect(tall.every((a) => Math.abs(a.v - safe) < 1e-9)).toBe(true);
    // Small cartons away from a tall one go round at their own, higher safe speed (0.9 × 2.17 m/s), never slower than a tall one's.
    const smallSafe = 0.9 * Math.sqrt(0.6 * GRAVITY * 0.8);
    expect(small.filter((a) => Math.abs(a.v - smallSafe) < 1e-9).length).toBeGreaterThan(50);
    expect(small.every((a) => a.v >= safe - 1e-9)).toBe(true);
  }, 60_000);

  it('is deterministic', async () => {
    const a = await runCell({ curveSpeed: 2, feedback: true });
    const b = await runCell({ curveSpeed: 2, feedback: true });
    expect(a.co.rows).toEqual(b.co.rows);
  }, 60_000);
});
