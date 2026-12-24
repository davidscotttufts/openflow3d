// openflow3d/building: the file and its checks, rules over time to the second (exactly n minutes, flapping doors), alerts with their cost, messages, and markers.
import { describe, expect, it } from 'vitest';
import { BuildingRules, validateBuilding, type BuildingFile, type Condition } from '../src/building/index.js';
import { SensorMarkers, sensorsOf } from '../src/building/three.js';
import { Simulation } from '../src/core/index.js';
import { breathe } from './helpers/yielding.js';

const file = (when: Condition, wasteKW?: number): BuildingFile => ({
  building: 1,
  sensors: {
    d3: { kind: 'door', name: 'Dock door 3', states: ['open', 'closed'], position: [10, 0, 0] },
    zone2: { kind: 'heating', states: ['on', 'off'] },
    t1: { kind: 'weather', unit: '°C' },
  },
  rules: [{ id: 'door-heat', when, alert: { level: 'warning', text: 'Door 3 open while zone 2 heats' }, ...(wasteKW !== undefined && { wasteKW }) }],
});
const doorHeat: Condition = { all: [{ for: 600, when: { sensor: 'd3', is: 'open' } }, { sensor: 'zone2', is: 'on' }] };

describe('building file', () => {
  it('checks sensors, rules and conditions', () => {
    expect(validateBuilding(file(doorHeat))).toEqual([]);
    const bad = validateBuilding({
      building: 1,
      sensors: { d: { kind: 'door', states: ['open', 'closed'] }, x: { kind: 'lamp' } },
      rules: [
        { id: 'a', when: { sensor: 'd', is: 'ajar' }, alert: { level: 'warning', text: 'x' } },
        { id: 'a', when: { for: 0, when: { sensor: 'nope', above: 1 } }, alert: { level: 'loud', text: '' }, wasteKW: -1 },
        { id: 'b', when: { all: [] }, alert: { level: 'info', text: 'x' } },
        { id: 'c', when: { sensor: 'd', is: 'open', above: 2 }, alert: { level: 'info', text: 'x' } },
      ],
    });
    expect(bad.map((i) => i.path)).toEqual(['sensors.x.kind', 'rules[0].when.is', 'rules[1].id', 'rules[1].when.for', 'rules[1].when.when.sensor', 'rules[1].alert', 'rules[1].wasteKW', 'rules[2].when.all', 'rules[3].when']);
  });
});

describe('rules over time', () => {
  it('starts exactly when the door has been open 10 minutes, not a second sooner', () => {
    const r = new BuildingRules(file(doorHeat));
    r.reading('zone2', 0, 'on');
    r.reading('d3', 100, 'open');
    r.advance(699);
    expect(r.activeAlerts()).toEqual([]);
    r.advance(800);
    expect(r.activeAlerts()).toEqual([{ rule: 'door-heat', level: 'warning', text: 'Door 3 open while zone 2 heats', from: 700, seconds: 100 }]);
    r.reading('d3', 900, 'closed');
    expect(r.pastAlerts()).toEqual([{ rule: 'door-heat', level: 'warning', text: 'Door 3 open while zone 2 heats', from: 700, to: 900, seconds: 200 }]);
  });

  it('a door that closes for a moment starts the 10 minutes again', () => {
    const r = new BuildingRules(file(doorHeat));
    r.reading('zone2', 0, 'on');
    r.reading('d3', 0, 'open');
    r.reading('d3', 590, 'closed');
    r.reading('d3', 595, 'open');
    r.advance(1194);
    expect(r.activeAlerts()).toEqual([]);
    r.advance(1195);
    expect(r.activeAlerts()[0]!.from).toBe(1195);
  });

  it('the start time does not depend on how often readings come', () => {
    const sparse = new BuildingRules(file(doorHeat));
    sparse.reading('zone2', 0, 'on');
    sparse.reading('d3', 13, 'open');
    sparse.advance(5000);
    const dense = new BuildingRules(file(doorHeat));
    dense.reading('zone2', 0, 'on');
    dense.reading('d3', 13, 'open');
    for (let t = 14; t <= 5000; t += 7) dense.reading('d3', t, 'open');
    dense.advance(5000);
    expect(dense.activeAlerts()[0]!.from).toBe(613);
    expect(sparse.activeAlerts()[0]!.from).toBe(613);
  });

  it('heating switched off ends it; on again with the door still open starts it at once', () => {
    const r = new BuildingRules(file(doorHeat));
    r.reading('d3', 0, 'open');
    r.reading('zone2', 0, 'on');
    r.reading('zone2', 700, 'off');
    r.reading('zone2', 800, 'on');
    expect(r.pastAlerts().map((a) => [a.from, a.to])).toEqual([[600, 700]]);
    expect(r.activeAlerts()[0]!.from).toBe(800);
  });

  it('numbers, any, not and nested for', () => {
    // Cold outside (below 5 °C for 5 minutes) and either the door is not closed or the heating is off.
    const when: Condition = { all: [{ for: 300, when: { sensor: 't1', below: 5 } }, { any: [{ not: { sensor: 'd3', is: 'closed' } }, { sensor: 'zone2', is: 'off' }] }] };
    const r = new BuildingRules(file(when));
    r.reading('d3', 0, 'closed');
    r.reading('zone2', 0, 'on');
    r.reading('t1', 0, 4);
    r.advance(400);
    expect(r.activeAlerts()).toEqual([]);
    r.reading('zone2', 400, 'off');
    expect(r.activeAlerts()[0]!.from).toBe(400);
    r.reading('t1', 450, 5); // 5 is not below 5
    expect(r.pastAlerts()[0]).toMatchObject({ from: 400, to: 450 });
  });

  it('costs an alert from wasted power, carbon and price', () => {
    const r = new BuildingRules(file(doorHeat, 18), { carbon: 200, price: 0.25 });
    r.reading('zone2', 0, 'on');
    r.reading('d3', 0, 'open');
    r.reading('d3', 1800, 'closed'); // alert 600 → 1800: 20 min at 18 kW = 6 kWh
    const [a] = r.pastAlerts();
    expect(a).toMatchObject({ seconds: 1200, kWh: 6, kgCO2: 1.2, cost: 1.5 });
  });

  it('refuses late readings, unknown sensors and states, and counts them', () => {
    const r = new BuildingRules(file(doorHeat));
    expect(r.reading('d3', 10, 'open')).toBe(true);
    expect(r.reading('d3', 5, 'closed')).toBe(false);
    expect(r.reading('nope', 20, 1)).toBe(false);
    expect(r.reading('d3', 20, 'ajar')).toBe(false);
    expect(r.dropped).toBe(3);
    expect(r.reasons.at(-1)).toMatch(/"ajar" is not one of its states/);
  });
});

describe('messages and the simulation clock', () => {
  it('reads messages with sequence checks, sorting readings by time', () => {
    const r = new BuildingRules(file(doorHeat));
    const seen: string[] = [];
    r.onAlert((a, c) => void seen.push(`${c} ${a.from}`));
    expect(r.apply({ buildingReadings: 1, source: 'bms', seq: 1, readings: [{ sensor: 'd3', t: 10, value: 'open' }, { sensor: 'zone2', t: 0, value: 'on' }] })).toEqual({ result: 'applied', applied: 2 });
    expect(r.apply({ buildingReadings: 1, source: 'bms', seq: 1, readings: [] }).result).toBe('duplicate');
    expect(r.apply({ buildingReadings: 1, source: 'bms', readings: [{ sensor: 'd3', t: 'x', value: 1 }] })).toMatchObject({ result: 'invalid' });
    r.advance(700);
    expect(seen).toEqual(['start 610']);
  });

  it('follows a simulation clock', async () => {
    await breathe();
    const sim = new Simulation({ seed: 1 });
    const r = new BuildingRules(file(doorHeat));
    r.watch(sim);
    r.reading('zone2', 0, 'on');
    r.reading('d3', 0, 'open');
    sim.run(900);
    expect(r.time).toBe(sim.time);
    expect(r.activeAlerts()[0]!.from).toBe(600);
  });
});

describe('markers', () => {
  it('places sensors with positions, colours by value, rings alerts', () => {
    const f = file(doorHeat);
    const m = new SensorMarkers(f);
    expect(m.group.children.map((o) => o.name)).toEqual(['sensor:d3', 'sensor-alert:d3']);
    m.setValue('d3', 'open');
    const mat = (m.group.getObjectByName('sensor:d3') as unknown as { material: { color: { getHexString(): string } } }).material;
    expect(mat.color.getHexString()).toBe('d9582b');
    m.setAlerts({ d3: 'critical' });
    expect(m.group.getObjectByName('sensor-alert:d3')!.visible).toBe(true);
    expect(sensorsOf(doorHeat).sort()).toEqual(['d3', 'zone2']);
    m.dispose();
    expect(m.group.children.length).toBe(0);
  });
});

describe('schema files', () => {
  it('are up to date (npm run scenarios)', async () => {
    const { buildingJsonSchema, buildingReadingsJsonSchema } = await import('../src/building/schema.js');
    const { readFileSync } = await ((m: string) => import(m) as Promise<{ readFileSync: (u: URL, e: string) => string }>)('node:fs');
    const read = (f: string) => JSON.parse(readFileSync(new URL(`../schema/${f}`, import.meta.url), 'utf8'));
    expect(read('building-v1.json')).toEqual(JSON.parse(JSON.stringify(buildingJsonSchema)));
    expect(read('building-readings-v1.json')).toEqual(JSON.parse(JSON.stringify(buildingReadingsJsonSchema)));
  });
});
