// openflow3d/cosim: model descriptions, the participant phases, openflow3d as a
// participant (binds, inputs, early return, saved states replayed exactly),
// Jacobi and Gauss-Seidel masters against a closed-form tank, event-aware
// stepping with rollback, determinism, unchanged results, and the FMI 3.0
// modelDescription.xml.
import { describe, expect, it } from 'vitest';
import { Simulation, buildScenario, assertScenario } from '../src/core/index.js';
import {
  CoSimulation,
  CosimError,
  CosimModelError,
  SimParticipant,
  TankParticipant,
  assertCosimModel,
  cosimModelJsonSchema,
  modelDescriptionXml,
  tankModel,
  trackBendRadius,
  validateCosimModel,
  type CosimModel,
} from '../src/cosim/index.js';

const mod = (m: string) => import(m) as Promise<any>;
const { readFileSync } = await mod('node:fs');
const read = (p: string) => JSON.parse(readFileSync(new URL(`../${p}`, import.meta.url), 'utf8'));

/** A belt that a load enters every 2.5 s from time 0 (never at a whole second), 4 m at 1 m/s, into a sink. */
const belt = {
  version: 1,
  name: 'belt',
  seed: 3,
  nodes: [
    { type: 'source', id: 'src', output: 'belt', interval: 2.5 },
    { type: 'track', id: 'belt', path: { start: [0, 0.8, 0], segments: [{ straight: 4 }] }, speed: 1, exits: ['out'] },
    { type: 'sink', id: 'out' },
  ],
};
const beltModel: CosimModel = {
  cosim: 1,
  name: 'belt',
  variables: [
    { name: 'entered', type: 'Int64', causality: 'output', earlyReturn: true, bind: { track: 'belt', field: 'entered' } },
    { name: 'consumed', type: 'Float64', causality: 'output', bind: { counter: 'out.consumed' } },
    { name: 'speed', type: 'Float64', causality: 'input', start: 1, unit: 'm/s', bind: { track: 'belt', field: 'speed' } },
  ],
};
/** Loads that entered the belt by communication time t (h a whole number of seconds). */
const enteredBy = (t: number) => (t <= 0 ? 0 : Math.floor(t / 2.5 + 1e-9) + 1);

describe('model description', () => {
  it('accepts a valid one and the example cell', () => {
    expect(validateCosimModel(beltModel)).toEqual([]);
    expect(validateCosimModel(tankModel())).toEqual([]);
    expect(validateCosimModel(read('examples/cosim/curve-cell.cosim.json'))).toEqual([]);
  });

  it('names every problem with its path', () => {
    const issues = validateCosimModel({
      cosim: 2,
      name: '',
      extra: 1,
      variables: [
        { name: '1bad', type: 'Float64', causality: 'output' },
        { name: 'a', type: 'Int64', causality: 'input', variability: 'continuous', start: 1.5 },
        { name: 'a', type: 'Boolean', causality: 'parameter', variability: 'discrete', start: true },
        { name: 'p', type: 'Float64', causality: 'parameter' },
        { name: 'e', type: 'Float64', causality: 'input', start: 0, earlyReturn: true, valueReference: 5 },
        { name: 'f', type: 'Float64', causality: 'output', valueReference: 5 },
        { name: 'g', type: 'Float64', causality: 'output', bind: { track: 't', field: 'speeed' } },
        { name: 'h', type: 'Float64', causality: 'input', start: 0, bind: { counter: 'c' } },
        { name: 'i', type: 'Boolean', causality: 'output', bind: { track: 't', field: 'occupied' } },
        { name: 'j', type: 'Float64', causality: 'output', bind: { track: 't', station: 's', field: 'speed' } },
      ],
    });
    const at = (p: string) => issues.filter((i) => i.path === p).map((i) => i.message).join(' | ');
    expect(at('$.cosim')).toMatch(/must be 1/);
    expect(at('$.name')).toMatch(/non-empty/);
    expect(at('$.extra')).toMatch(/unknown key/);
    expect(at('$.variables[0].name')).toMatch(/must start with a letter/);
    expect(at('$.variables[1].variability')).toMatch(/Float64 only/);
    expect(at('$.variables[1].start')).toMatch(/whole number/);
    expect(at('$.variables[2].name')).toMatch(/used twice/);
    expect(at('$.variables[2].variability')).toMatch(/parameter is "fixed" or "tunable"/);
    expect(at('$.variables[3].start')).toMatch(/needs a start value/);
    expect(at('$.variables[4].earlyReturn')).toMatch(/outputs only/);
    expect(at('$.variables[5].valueReference')).toMatch(/also the value reference of variables\[4\]/);
    expect(at('$.variables[6].bind.field')).toMatch(/must be one of speed, running/);
    expect(at('$.variables[7].bind')).toMatch(/can only be an output/);
    expect(at('$.variables[8].bind.at')).toMatch(/needs at/);
    expect(at('$.variables[9].bind')).toMatch(/exactly one of/);
    expect(() => assertCosimModel({ cosim: 1 })).toThrow(CosimModelError);
  });

  it('has a JSON Schema in step with the validator, written to schema/cosim-model-v1.json', () => {
    expect(read('schema/cosim-model-v1.json')).toEqual(JSON.parse(JSON.stringify(cosimModelJsonSchema)));
    const props = (cosimModelJsonSchema as any).properties.variables.items.properties;
    expect(props.type.enum).toEqual(['Float64', 'Int64', 'Boolean', 'String']);
    expect(Object.keys(props.bind.properties)).toEqual(['track', 'equipment', 'source', 'station', 'counter', 'kpi', 'field', 'at', 'zone']);
  });
});

describe('participant phases and values', () => {
  it('refuses calls out of order, wrong types, outputs and fixed parameters in step mode', () => {
    const t = new TankParticipant('tank');
    expect(() => t.doStep(0, 1)).toThrow(/doStep is not allowed in the instantiated state/);
    t.enterInitializationMode(0);
    expect(() => t.setValues({ level: 1 })).toThrow(/"level" is an output/);
    expect(() => t.setValues({ inflow: 'x' as never })).toThrow(/"inflow" must be a finite number/);
    expect(() => t.setValues({ nope: 1 })).toThrow(/no variable "nope"/);
    expect(() => t.setValues({ inflow: 1, drain: -1 })).toThrow(/"drain" must be 0 or more/);
    // Nothing was set by the failed call.
    expect(t.getValues(['inflow'])).toEqual({ inflow: 0 });
    t.exitInitializationMode();
    expect(() => t.setValues({ gain: 2 })).toThrow(/fixed parameter/);
    t.setValues({ drain: 0.2 }); // tunable
    expect(() => t.doStep(1, 1)).toThrow(/doStep from 1 s, but it is at 0 s/);
    expect(() => t.doStep(0, 0)).toThrow(/stepSize must be a number of seconds > 0/);
    t.terminate();
    expect(() => t.getValues(['level'])).toThrow(/after terminate/);
  });

  it('the tank matches its closed form, and saved states round-trip', () => {
    const t = new TankParticipant('tank', { gain: 2, drain: 0.5, level0: 1 });
    t.enterInitializationMode(0);
    t.exitInitializationMode();
    t.setValues({ inflow: 3 });
    t.doStep(0, 2);
    const v = 1 * Math.exp(-1) + ((2 * 3) / 0.5) * (1 - Math.exp(-1));
    expect(t.getValues(['level']).level).toBeCloseTo(v, 12);
    const s = t.getState();
    t.doStep(2, 1);
    const after = t.getValues(['level']).level;
    t.setState(s);
    expect(t.time).toBe(2);
    expect(t.getValues(['level']).level).toBe(v);
    t.doStep(2, 1);
    expect(t.getValues(['level']).level).toBe(after);
    t.freeState(s);
    expect(() => t.setState(s)).toThrow(/no saved state/);
  });
});

describe('SimParticipant (openflow3d as a participant)', () => {
  const make = (model = beltModel) => new SimParticipant({ name: 'plant', model, scenario: belt });

  it('checks its options and binds against the model', () => {
    expect(() => new SimParticipant({ model: beltModel } as never)).toThrow(/give scenario/);
    expect(() => new SimParticipant({ model: beltModel, scenario: belt, wat: 1 } as never)).toThrow(/unknown option "wat"/);
    const bad = (bind: object, type = 'Float64', causality = 'output') =>
      new SimParticipant({ model: { cosim: 1, name: 'x', variables: [{ name: 'v', type, causality, ...(causality === 'input' ? { start: 0 } : {}), bind } as never] }, scenario: belt });
    expect(() => bad({ track: 'nope', field: 'speed' })).toThrow(/"nope" is not in the model/);
    expect(() => bad({ track: 'out', field: 'speed' })).toThrow(/"out" is not a track/);
    expect(() => bad({ source: 'belt', field: 'count' }, 'Int64')).toThrow(/no source "belt"/);
    expect(() => bad({ kpi: 'Nope' })).toThrow(/no KPI "Nope"/);
    expect(() => bad({ equipment: 'ghost', field: 'down' }, 'Boolean')).toThrow(/ghost/);
    expect(() => bad({ track: 'belt', field: 'occupied', at: 9 }, 'Boolean')).toThrow(/past the end of "belt"/);
    expect(() => new SimParticipant({ model: { cosim: 1, name: 'x', variables: [{ name: 'v', type: 'Float64', causality: 'output' }] }, scenario: belt })).toThrow(/has no bind/);
  });

  it('reports its capabilities: state, early return and its fixed step', () => {
    const p = make();
    expect(p.model.capabilities).toEqual({ canGetAndSetState: true, mightReturnEarly: true, fixedInternalStepSize: 0.02 });
  });

  it('counts loads entering a track exactly (closed form), and steps must be whole dt', () => {
    const p = make();
    p.enterInitializationMode(0);
    p.exitInitializationMode();
    expect(p.getValues(['entered']).entered).toBe(0);
    for (let k = 0; k < 20; k++) {
      p.doStep(k, 1);
      expect(p.getValues(['entered']).entered, `t=${k + 1}`).toBe(enteredBy(k + 1));
    }
    expect(() => p.doStep(20, 0.03)).toThrow(/not a whole number of simulation steps/);
  });

  it('sets inputs in the model: speed, running, divert, equipment down, source rate', () => {
    const spec = {
      version: 1,
      name: 'divert',
      seed: 1,
      nodes: [
        { type: 'source', id: 'src', output: 'main', interval: 4 },
        { type: 'track', id: 'main', path: { start: [0, 0.8, 0], segments: [{ straight: 4 }] }, speed: 1, exits: ['a', 'b'] },
        { type: 'track', id: 'a', path: { start: [4, 0.8, 0], segments: [{ straight: 3 }] }, speed: 1, exits: ['sa'] },
        { type: 'track', id: 'b', path: { start: [4, 0.8, 0], heading: 90, segments: [{ straight: 3 }] }, speed: 1, exits: ['sb'] },
        { type: 'sink', id: 'sa' },
        { type: 'sink', id: 'sb' },
      ],
    };
    const model: CosimModel = {
      cosim: 1,
      name: 'divert',
      variables: [
        { name: 'divert', type: 'Int64', causality: 'input', start: -1, bind: { track: 'main', field: 'divert' } },
        { name: 'rate', type: 'Float64', causality: 'input', start: 1, bind: { source: 'src', field: 'rateFactor' } },
        { name: 'aDown', type: 'Boolean', causality: 'input', start: false, bind: { equipment: 'a', field: 'down' } },
        { name: 'running', type: 'Boolean', causality: 'input', start: true, bind: { track: 'main', field: 'running' } },
        { name: 'made', type: 'Int64', causality: 'output', bind: { source: 'src', field: 'count' } },
        { name: 'sa', type: 'Float64', causality: 'output', bind: { counter: 'sa.consumed' } },
        { name: 'sb', type: 'Float64', causality: 'output', bind: { counter: 'sb.consumed' } },
        { name: 'onMain', type: 'Int64', causality: 'output', bind: { track: 'main', field: 'loads' } },
        { name: 'eye', type: 'Boolean', causality: 'output', bind: { track: 'main', field: 'occupied', at: 2, zone: 0.2 } },
      ],
    };
    const p = new SimParticipant({ name: 'plant', model, scenario: spec });
    p.enterInitializationMode(0);
    p.exitInitializationMode();
    p.doStep(0, 40);
    const first = p.getValues(['sa', 'sb', 'made']);
    // The model's own routing takes the first exit.
    expect(first.sa).toBeGreaterThan(5);
    expect(first.sb).toBe(0);
    expect(() => p.setValues({ divert: 2 })).toThrow(/an exit of "main" from 0 to 1/);
    p.setValues({ divert: 1 });
    p.doStep(40, 40);
    const second = p.getValues(['sa', 'sb']);
    expect(second.sb).toBeGreaterThan(5);
    expect((second.sa as number) - (first.sa as number)).toBeLessThanOrEqual(2);
    // Twice the rate: about twice the loads made in the same time.
    const made0 = p.getValues(['made']).made as number;
    p.setValues({ rate: 2, divert: -1 });
    p.doStep(80, 40);
    const made1 = (p.getValues(['made']).made as number) - made0;
    expect(made1).toBeGreaterThanOrEqual(18);
    expect(() => p.setValues({ rate: 0 })).toThrow(/must be more than 0/);
    // Stopped: nothing moves on main, loads pile up and the photo-eye's load stays seen.
    p.setValues({ running: false });
    p.doStep(120, 10);
    const sa = p.getValues(['sa']).sa;
    p.doStep(130, 10);
    expect(p.getValues(['sa']).sa).toBe(sa);
    p.setValues({ running: true, aDown: true });
    expect(p.sim.node('a').down).toBe(true);
  });

  it('returns early at the first step an earlyReturn output changes, only when allowed', () => {
    const p = make();
    p.enterInitializationMode(0);
    p.exitInitializationMode();
    const r = p.doStep(0, 1, { earlyReturnAllowed: true });
    expect(r.earlyReturn).toBe(true);
    expect(r.lastSuccessfulTime).toBeCloseTo(0.02, 12);
    const r2 = p.doStep(r.lastSuccessfulTime, 2, { earlyReturnAllowed: true });
    expect(r2.earlyReturn).toBe(false);
    const r3 = p.doStep(r2.lastSuccessfulTime, 1, { earlyReturnAllowed: true });
    // The second load comes at 2.5 s, in the step that ends at 2.5 s.
    expect(r3.earlyReturn).toBe(true);
    expect(r3.lastSuccessfulTime).toBeCloseTo(2.5, 9);
    const q = make();
    q.enterInitializationMode(0);
    q.exitInitializationMode();
    expect(q.doStep(0, 1).earlyReturn).toBe(false);
  });

  it('a saved state restores exactly by replaying the inputs, also on a new branch', () => {
    const p = make();
    p.enterInitializationMode(0);
    p.exitInitializationMode();
    p.doStep(0, 5);
    p.setValues({ speed: 0.5 });
    expect(() => p.setValues({ speed: 1e308 })).toThrow(/must be from 0 to 100 \(m\/s\), got 1e\+308/);
    p.doStep(5, 5);
    const s10 = p.getState();
    const out = () => p.getValues(['entered', 'consumed']);
    const trace = () => {
      const rows = [];
      for (let k = 0; k < 10; k++) {
        p.doStep(p.time, 2);
        rows.push(out());
      }
      return rows;
    };
    const a = trace();
    const s30 = p.getState();
    p.setState(s10);
    expect(p.time).toBe(10);
    expect(p.sim.time).toBeCloseTo(10, 9);
    expect(trace()).toEqual(a);
    // A different input after the restore: a different future; restoring again gives back the first.
    p.setState(s10);
    p.setValues({ speed: 2 });
    const b = trace();
    expect(b).not.toEqual(a);
    p.setState(s30);
    expect(out()).toEqual(a[a.length - 1]);
    p.setState(s10);
    expect(trace()).toEqual(a);
  });

  it('changes no result: outputs over a run match the plain simulation', () => {
    const spec = assertScenario(read('examples/scenarios/distribution-centre.json'));
    const sim = new Simulation({ seed: spec.seed ?? 1, dt: spec.dt, streams: spec.streams });
    const built = buildScenario(sim, spec);
    sim.run(900);
    const kpis = built.kpis.map((k) => k.value(sim));
    const model: CosimModel = { cosim: 1, name: 'dc', variables: built.kpis.map((k, i) => ({ name: `k${i}`, type: 'Float64', causality: 'output', bind: { kpi: k.name } })) };
    const p = new SimParticipant({ model, scenario: spec });
    p.enterInitializationMode(0);
    p.exitInitializationMode();
    for (let t = 0; t < 900; t += 10) p.doStep(t, 10);
    expect(Object.values(p.getValues(model.variables.map((v) => v.name)))).toEqual(kpis.map((x) => (Number.isFinite(x) ? x : 0)));
    expect(JSON.stringify(p.sim.metrics.snapshot())).toBe(JSON.stringify(sim.metrics.snapshot()));
  }, 60_000);

  it('finds the bend radius of a track from its points', () => {
    const p = new SimParticipant({ model: read('examples/cosim/curve-cell.cosim.json'), scenario: read('examples/cosim/curve-cell.json') });
    expect(trackBendRadius(p.sim.node('curve'))).toBeCloseTo(0.8, 6);
    expect(trackBendRadius(p.sim.node('infeed'))).toBe(0);
    expect(p.getValues(['curve.radius'])['curve.radius']).toBeCloseTo(0.8, 6);
  });
});

/** Belt + tank, the tank's inflow fed from the belt's entered count. */
async function beltTank(opts: { algorithm: 'jacobi' | 'gauss-seidel'; order?: 'plant-first' | 'tank-first'; eventAware?: boolean; stepSize?: number; until?: number }) {
  const plant = new SimParticipant({ name: 'plant', model: beltModel, scenario: belt });
  const tank = new TankParticipant('tank', { gain: 1, drain: 0.2 });
  const co = new CoSimulation({
    participants: opts.order === 'tank-first' ? [tank, plant] : [plant, tank],
    connections: [{ from: 'plant.entered', to: 'tank.inflow' }],
    algorithm: opts.algorithm,
    stepSize: opts.stepSize ?? 1,
    eventAware: opts.eventAware,
    record: ['plant.entered', 'tank.level'],
  });
  await co.initialize();
  await co.run(opts.until ?? 30);
  await co.terminate();
  return co;
}

describe('CoSimulation master', () => {
  it('checks its options and connections', () => {
    const a = new TankParticipant('a');
    const b = new TankParticipant('b');
    const make = (o: object) => () => new CoSimulation({ participants: [a, b], stepSize: 1, ...o });
    expect(make({ stepSize: 0 })).toThrow(/stepSize must be a number of seconds > 0/);
    expect(make({ algorithm: 'newton' })).toThrow(/"jacobi" or "gauss-seidel"/);
    expect(make({ connections: [{ from: 'a.inflow', to: 'b.inflow' }] })).toThrow(/"a.inflow" is not an output/);
    expect(make({ connections: [{ from: 'a.level', to: 'b.level' }] })).toThrow(/not an input or a tunable parameter/);
    expect(make({ connections: [{ from: 'a.level', to: 'b.gain' }] })).toThrow(/not an input or a tunable parameter/);
    expect(make({ connections: [{ from: 'a.level', to: 'a.inflow' }] })).toThrow(/same participant/);
    expect(make({ connections: [{ from: 'a.level', to: 'c.inflow' }] })).toThrow(/no participant "c"/);
    expect(make({ connections: [{ from: 'a.level', to: 'b.inflow' }, { from: 'a.level', to: 'b.inflow' }] })).toThrow(/already fed/);
    expect(make({ connections: [{ from: 'a.level', to: 'b.drain' }] })).not.toThrow(); // a tunable parameter
    expect(() => new CoSimulation({ participants: [a, a], stepSize: 1 })).toThrow(/two participants are named "a"/);
    expect(make({ wat: 1 })).toThrow(/unknown option "wat"/);
  });

  it('Jacobi: the tank sees the belt count at the start of each step (closed form)', async () => {
    const co = await beltTank({ algorithm: 'jacobi' });
    let level = 0;
    for (let k = 0; k < 30; k++) {
      level = TankParticipant.next(level, enteredBy(k), 1, 1, 0.2);
      const row = co.rows[k + 1]!;
      expect(row.t).toBeCloseTo(k + 1, 9);
      expect(row.values['plant.entered']).toBe(enteredBy(k + 1));
      expect(row.values['tank.level'] as number).toBeCloseTo(level, 12);
    }
  });

  it('Gauss-Seidel: the tank sees the belt count at the end of each step (closed form)', async () => {
    const co = await beltTank({ algorithm: 'gauss-seidel' });
    let level = 0;
    for (let k = 0; k < 30; k++) {
      level = TankParticipant.next(level, enteredBy(k + 1), 1, 1, 0.2);
      expect(co.rows[k + 1]!.values['tank.level'] as number).toBeCloseTo(level, 12);
    }
  });

  it('Jacobi and Gauss-Seidel differ, within the bound from one step of input delay', async () => {
    const j = await beltTank({ algorithm: 'jacobi' });
    const g = await beltTank({ algorithm: 'gauss-seidel' });
    // The inputs differ by at most 1 load in a step, so the levels differ by at most gain/drain × 1.
    const bound = 1 / 0.2;
    let most = 0;
    for (let k = 0; k < j.rows.length; k++) most = Math.max(most, Math.abs((j.rows[k]!.values['tank.level'] as number) - (g.rows[k]!.values['tank.level'] as number)));
    expect(most).toBeGreaterThan(0);
    expect(most).toBeLessThanOrEqual(bound);
  });

  it('is deterministic: the same co-simulation twice gives the same rows', async () => {
    const a = await beltTank({ algorithm: 'jacobi', eventAware: true, order: 'tank-first' });
    const b = await beltTank({ algorithm: 'jacobi', eventAware: true, order: 'tank-first' });
    expect(a.rows).toEqual(b.rows);
  });

  it('event-aware: steps are shortened to land on each new load', async () => {
    const co = await beltTank({ algorithm: 'jacobi', eventAware: true });
    // Every change of the count is at a communication point right after the load came.
    const changes = co.rows.filter((r, i) => i > 0 && r.values['plant.entered'] !== co.rows[i - 1]!.values['plant.entered']).map((r) => r.t);
    expect(changes.length).toBe(enteredBy(30));
    changes.forEach((t, i) => expect(Math.abs(t - Math.max(0.02, i * 2.5))).toBeLessThan(0.021));
    expect(co.stats.shortened).toBeGreaterThan(0);
    expect(co.stats.rollbacks).toBe(0); // the plant steps first: nothing to undo
  });

  it('event-aware with rollback: a participant stepped before the early one is restored, and Jacobi gives the same answer in either order', async () => {
    const first = await beltTank({ algorithm: 'jacobi', eventAware: true, order: 'plant-first' });
    const later = await beltTank({ algorithm: 'jacobi', eventAware: true, order: 'tank-first' });
    expect(later.stats.rollbacks).toBeGreaterThan(0);
    expect(later.rows).toEqual(first.rows);
    // And the tank's levels follow the closed form over the shortened steps.
    let level = 0;
    for (let i = 1; i < later.rows.length; i++) {
      const h = later.rows[i]!.t - later.rows[i - 1]!.t;
      level = TankParticipant.next(level, later.rows[i - 1]!.values['plant.entered'] as number, h, 1, 0.2);
      expect(later.rows[i]!.values['tank.level'] as number).toBeCloseTo(level, 10);
    }
  });

  it('refuses event-aware stepping when a participant before an early one cannot roll back', () => {
    const plant = new SimParticipant({ name: 'plant', model: beltModel, scenario: belt });
    const tank = new TankParticipant('tank');
    (tank.model as { capabilities?: object }).capabilities = { canGetAndSetState: false };
    expect(() => new CoSimulation({ participants: [tank, plant], stepSize: 1, eventAware: true })).toThrow(/put "plant" first, or give "tank" getState and setState/);
    expect(() => new CoSimulation({ participants: [plant, tank], stepSize: 1, eventAware: true })).not.toThrow();
  });

  it('run() cuts the last step to land on the stop time; step() before initialize() is an error', async () => {
    const t = new TankParticipant('t');
    const co = new CoSimulation({ participants: [t], stepSize: 1, record: 'all' });
    await expect(co.step()).rejects.toThrow(/initialize/);
    await co.initialize();
    expect(await co.run(2.5)).toBeCloseTo(2.5, 12);
    expect(co.rows.map((r) => r.t)).toEqual([0, 1, 2, 2.5]);
    await co.terminate();
    await expect(co.step()).rejects.toThrow(CosimError);
  });
});

describe('FMI 3.0 modelDescription.xml', () => {
  it('writes the variables, capabilities and structure', () => {
    const p = new SimParticipant({ name: 'plant', model: read('examples/cosim/curve-cell.cosim.json'), scenario: read('examples/cosim/curve-cell.json') });
    const xml = modelDescriptionXml(p.model);
    expect(xml).toMatch(/^<\?xml version="1.0" encoding="UTF-8"\?>\n<fmiModelDescription fmiVersion="3.0" modelName="curve-cell" instantiationToken="\{openflow3d-curve_cell\}"/);
    expect(xml).toContain('<CoSimulation modelIdentifier="curve_cell" canHandleVariableCommunicationStepSize="true" fixedInternalStepSize="0.02" canGetAndSetFMUState="true" canSerializeFMUState="false" mightReturnEarlyFromDoStep="true"');
    expect(xml).toContain('<Float64 name="curve.speed" valueReference="1" description="Speed of the curve." causality="input" variability="discrete" unit="m/s" start="2"/>');
    expect(xml).toContain('<Int64 name="infeed.entered" valueReference="2" description="Cartons that entered the infeed." causality="output" variability="discrete" initial="calculated"/>');
    expect(xml).toContain('<Float64 name="curve.radius" valueReference="9" causality="output" variability="constant" unit="m"/>');
    expect(xml).toContain('<Unit name="m/s"/>');
    expect(xml).toContain('<DefaultExperiment stepSize="1"/>');
    expect(xml).toContain('<Output valueReference="2"/>');
    expect(xml).toContain('<InitialUnknown valueReference="2"/>');
    expect(xml).not.toContain('<InitialUnknown valueReference="9"/>');
    // Elements in the order FMI 3.0 requires, and well formed (every element closed).
    const order = ['<CoSimulation', '<UnitDefinitions>', '<DefaultExperiment', '<ModelVariables>', '<ModelStructure>'].map((t) => xml.indexOf(t));
    expect([...order].sort((x, y) => x - y)).toEqual(order);
    const opened = (xml.match(/<[A-Za-z][^>]*[^/]>/g) ?? []).filter((t) => !t.startsWith('<?')).length;
    expect(opened).toBe((xml.match(/<\/[A-Za-z]+>/g) ?? []).length);
    expect(modelDescriptionXml(p.model)).toBe(xml);
  });

  it('escapes text and writes String starts as elements', () => {
    const xml = modelDescriptionXml({ cosim: 1, name: 'a<b>&"c"', description: "it's", variables: [{ name: 's', type: 'String', causality: 'parameter', start: '<x>' }] });
    expect(xml).toContain('modelName="a&lt;b&gt;&amp;&quot;c&quot;"');
    expect(xml).toContain('description="it&apos;s"');
    expect(xml).toContain('<String name="s" valueReference="1" causality="parameter" variability="fixed">\n      <Start value="&lt;x&gt;"/>\n    </String>');
    expect(() => modelDescriptionXml(tankModel(), { modelIdentifier: '9x' })).toThrow(/C name/);
  });
});
