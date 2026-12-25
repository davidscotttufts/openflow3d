// LiveConveyor analog values (kind "analog": signed or scaled values kept apart
// from counters) and the opt-in strict counter check (`counters: "strict"`).
import { describe, expect, it } from 'vitest';
import { Simulation, buildScenario } from '../src/core/index.js';
import { LiveConveyor, type ControllerMap, checkControllerMessage, controllerMapJsonSchema, controllerStatesJsonSchema, validateControllerMap } from '../src/live/index.js';
import { PlantEmulator } from '../src/emulate/index.js';
import { type AnalogBridgePoint, BridgeEmitter, type BridgeMap, type BridgePoint, bridgeMapJsonSchema, validateBridgeMap } from '../src/live/node/index.js';

const mod = (m: string) => import(m) as Promise<any>;
const { readFileSync } = await mod('node:fs');
const read = (f: string): string => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const SPEC = JSON.parse(read('examples/live/parcel-hub.json'));
const NO_SOURCES = { ...SPEC, nodes: SPEC.nodes.filter((n: { type: string }) => n.type !== 'source') };
const BASE: ControllerMap = JSON.parse(read('examples/live/parcel-hub-map.json'));
const MAP: ControllerMap = { ...BASE, tags: { ...BASE.tags, 'HUB1.CV02.SPEED': { analog: 'main.speed', unit: 'm/s' }, 'HUB1.DRIVE.KW': { analog: 'main.power' } } };

function hub() {
  const sim = new Simulation({ seed: 1 });
  buildScenario(sim, NO_SOURCES);
  return sim;
}
function gateway(source = 'plc-a') {
  let seq = 0;
  return (body: Record<string, unknown>) => ({ source, seq: seq++, t: 1000 + seq, ...body });
}
const env = { source: 'plc', seq: 1, t: 10 };

describe('analog messages', () => {
  it('are well formed with a tag or an analog name, a finite value and an optional unit', () => {
    for (const m of [
      { ...env, kind: 'analog', analog: 'main.speed', value: -0.35 },
      { ...env, kind: 'analog', tag: 'X', value: 12.5, unit: 'kW' },
    ])
      expect(checkControllerMessage(m), JSON.stringify(m)).toBeNull();
    const bad: [unknown, RegExp][] = [
      [{ ...env, kind: 'analog', analog: 'a' }, /an? "analog" message needs value/],
      [{ ...env, kind: 'analog', node: 'main', value: 1 }, /an analog message names a tag or an analog name, not a node/],
      [{ ...env, kind: 'analog', value: 1 }, /exactly one of tag, node, counter or analog/],
      [{ ...env, kind: 'analog', analog: 'a', counter: 'c', value: 1 }, /exactly one of tag, node, counter or analog/],
      [{ ...env, kind: 'counter', analog: 'a', value: 1 }, /analog is only for kind "analog"/],
      [{ ...env, kind: 'counter', counter: 'c', value: 1, unit: 'm' }, /a "counter" message takes no unit/],
      [{ ...env, kind: 'analog', analog: 'a', value: Number.NaN }, /value must be a finite number/],
      [{ ...env, kind: 'analog', analog: 'a', value: 1, unit: '' }, /unit must be text of 1 to 32 characters/],
      [{ ...env, kind: 'analog', analog: 'a', value: 1, unit: 'x'.repeat(33) }, /unit must be text of 1 to 32 characters/],
    ];
    for (const [m, re] of bad) expect(checkControllerMessage(m), JSON.stringify(m)).toMatch(re);
    // Messages without analog fields read as before.
    expect(checkControllerMessage({ ...env, kind: 'state', state: 1 })).toMatch(/^give exactly one of tag, node or counter$/);
  });

  it('are in the JSON schemas of the message and the mapping', () => {
    const s = JSON.stringify(controllerStatesJsonSchema);
    expect(s).toContain('"kind":{"const":"analog"}');
    expect(s).toContain('"unit":{"type":"string","minLength":1,"maxLength":32');
    expect(JSON.parse(read('schema/controller-states-v1.json'))).toEqual(JSON.parse(s));
    expect(JSON.parse(read('schema/controller-map-v1.json'))).toEqual(JSON.parse(JSON.stringify(controllerMapJsonSchema)));
    expect(JSON.stringify(controllerMapJsonSchema)).toContain('{"required":["analog"]}');
  });

  it('a mapping tag can name an analog value, with a unit; checked like a counter tag', () => {
    expect(validateControllerMap(MAP, hub())).toEqual([]);
    const issues = (tags: Record<string, unknown>) => validateControllerMap({ version: 1, tags }).join('; ');
    expect(issues({ A: { analog: 'x', counter: 'y' } })).toMatch(/give one of node, counter or analog/);
    expect(issues({ A: { analog: 'x', at: 1 } })).toMatch(/an analog tag takes no at/);
    expect(issues({ A: { analog: '' } })).toMatch(/\.analog must be an analog value's name/);
    expect(issues({ A: { analog: 'x', unit: 5 } })).toMatch(/\.unit must be text of 1 to 32 characters/);
    expect(issues({ A: { counter: 'x', unit: 'm' } })).toMatch(/\.unit is only for an analog tag/);
    // Old mappings read as before.
    expect(issues({ A: { node: 'main', counter: 'x' } })).toMatch(/give one of node or counter$/);
  });

  it('LiveConveyor keeps analog values apart from counters, with their unit, source and tag', () => {
    const sim = hub();
    const live = new LiveConveyor(sim, { id: 'live', map: MAP });
    const g = gateway('plc-b');
    expect(live.apply(g({ kind: 'analog', tag: 'HUB1.CV02.SPEED', value: -0.4 }))).toBe('applied');
    expect(live.apply(g({ kind: 'analog', tag: 'HUB1.DRIVE.KW', value: 3.25, unit: 'kW' }))).toBe('applied');
    expect(live.apply(g({ kind: 'analog', analog: 'hall.temp', value: 18.5, unit: '°C' }))).toBe('applied');
    expect(live.apply(g({ kind: 'analog', tag: 'HUB1.CV02.SPEED', value: 0.6, unit: 'ft/s' }))).toBe('applied');
    expect(live.analogs).toEqual({
      'main.speed': { name: 'main.speed', value: 0.6, unit: 'ft/s', since: 0, source: 'plc-b', tag: 'HUB1.CV02.SPEED' },
      'main.power': { name: 'main.power', value: 3.25, unit: 'kW', since: 0, source: 'plc-b', tag: 'HUB1.DRIVE.KW' },
      'hall.temp': { name: 'hall.temp', value: 18.5, unit: '°C', since: 0, source: 'plc-b' },
    });
    expect(live.counters).toEqual({});
    // An analog tag is not a counter or a node, and a counter tag is not an analog value.
    expect(live.apply(g({ kind: 'counter', tag: 'HUB1.CV02.SPEED', value: 1 }))).toBe('unknown');
    expect(live.apply(g({ kind: 'state', tag: 'HUB1.CV02.SPEED', state: 1 }))).toBe('unknown');
    expect(live.apply(g({ kind: 'analog', tag: 'HUB1.CNT.SHIP', value: 1 }))).toBe('unknown');
    expect(live.problems.at(-1)!.reason).toBe('tag "HUB1.CNT.SHIP" maps to a counter, not what a "analog" message needs');
    // A copy: changing it changes nothing inside.
    live.analogs['main.speed']!.value = 99;
    expect(live.analogs['main.speed']!.value).toBe(0.6);
    expect(live.stats.applied).toBe(4);
  });
});

describe('strict counters', () => {
  it('by default a counter takes any finite number, as before, and nothing is counted as a reset', () => {
    const live = new LiveConveyor(hub(), { id: 'live', map: MAP });
    expect(live.counterCheck).toBe('lenient');
    const g = gateway();
    for (const value of [5, -2, 1.5, 0.25]) expect(live.apply(g({ kind: 'counter', counter: 'c', value }))).toBe('applied');
    expect(live.counters).toEqual({ c: 0.25 });
    expect(live.resets).toEqual([]);
    expect(live.sim.metrics.count('live.counterResets')).toBe(0);
    expect(live.stats.invalid).toBe(0);
  });

  it('"strict" refuses negative and fractional counter values, and counts a fall as a reset with a reason', () => {
    const sim = hub();
    const live = new LiveConveyor(sim, { id: 'live', map: MAP, counters: 'strict' });
    expect(live.counterCheck).toBe('strict');
    const g = gateway();
    expect(live.apply(g({ kind: 'counter', tag: 'HUB1.CNT.SHIP', value: 120 }))).toBe('applied');
    expect(live.apply(g({ kind: 'counter', tag: 'HUB1.CNT.SHIP', value: -1 }))).toBe('invalid');
    expect(live.problems.at(-1)).toMatchObject({ result: 'invalid', reason: 'counter value -1 is negative (strict counters; send a signed value as an analog message)', tag: 'HUB1.CNT.SHIP' });
    expect(live.apply(g({ kind: 'counter', counter: 'c', value: 2.5 }))).toBe('invalid');
    expect(live.problems.at(-1)!.reason).toBe('counter value 2.5 is not a whole number (strict counters; send a scaled value as an analog message)');
    expect(live.counters).toEqual({ 'ship.consumed': 120 });
    // A fall: applied, counted and kept with why.
    expect(live.apply(g({ kind: 'counter', tag: 'HUB1.CNT.SHIP', value: 0 }))).toBe('applied');
    expect(live.apply(g({ kind: 'counter', tag: 'HUB1.CNT.SHIP', value: 7 }))).toBe('applied');
    expect(live.apply(g({ kind: 'counter', tag: 'HUB1.CNT.SHIP', value: 3 }))).toBe('applied');
    expect(live.counters).toEqual({ 'ship.consumed': 3 });
    expect(live.resets).toEqual([
      { t: 0, counter: 'ship.consumed', from: 120, to: 0, reason: 'ship.consumed fell from 120 to 0: the plant reset it', source: 'plc-a', tag: 'HUB1.CNT.SHIP' },
      { t: 0, counter: 'ship.consumed', from: 7, to: 3, reason: 'ship.consumed fell from 7 to 3: the plant reset it or it wrapped', source: 'plc-a', tag: 'HUB1.CNT.SHIP' },
    ]);
    expect(sim.metrics.count('live.counterResets')).toBe(2);
    expect(live.stats).toMatchObject({ invalid: 2, applied: 4 });
    // Analog values are never checked as counters.
    expect(live.apply(g({ kind: 'analog', analog: 'a', value: -1.5 }))).toBe('applied');
    expect(live.apply(g({ kind: 'analog', analog: 'a', value: -3 }))).toBe('applied');
    expect(live.resets).toHaveLength(2);
  });

  it('keeps the newest 100 resets and checks the option', () => {
    const live = new LiveConveyor(hub(), { id: 'live', counters: 'strict' });
    const g = gateway();
    for (let i = 0; i < 120; i++) {
      live.apply(g({ kind: 'counter', counter: 'c', value: 10 }));
      live.apply(g({ kind: 'counter', counter: 'c', value: 0 }));
    }
    expect(live.resets).toHaveLength(100);
    expect(live.sim.metrics.count('live.counterResets')).toBe(120);
    expect(() => new LiveConveyor(hub(), { id: 'x', counters: 'loose' as never })).toThrow(/counters must be "lenient" or "strict", got "loose"/);
  });
});

describe('analog points in bridge maps', () => {
  const base = (points: unknown[]): BridgeMap => ({ version: 1, source: 'plc-e', modbus: { host: '127.0.0.1' }, points }) as BridgeMap;
  const speed = { kind: 'analog', analog: 'main.speed', unit: 'm/s', modbus: { table: 'holding', address: 0, type: 'int16' }, scale: 0.5 };

  it('are checked: an analog name or a tag, a unit only for analog points', () => {
    expect(validateBridgeMap(base([speed]))).toEqual([]);
    expect(validateBridgeMap(base([{ ...speed, analog: undefined, tag: 'HUB1.CV02.SPEED' }]))).toEqual([]);
    const issues = (p: Record<string, unknown>) => validateBridgeMap(base([p])).join('; ');
    expect(issues({ ...speed, node: 'main', analog: undefined })).toMatch(/an analog point names a tag or an analog name, not a node/);
    expect(issues({ ...speed, counter: 'c' })).toMatch(/give exactly one of tag, node, counter or analog/);
    expect(issues({ ...speed, kind: 'counter' })).toMatch(/analog is only for kind "analog"/);
    expect(issues({ kind: 'counter', counter: 'c', unit: 'm', modbus: { table: 'holding', address: 0 } })).toMatch(/\.unit is only for kind "analog"/);
    expect(issues({ ...speed, unit: '' })).toMatch(/\.unit must be text of 1 to 32 characters/);
    expect(JSON.stringify(bridgeMapJsonSchema)).toContain('"enum":["state","station","occupancy","counter","analog"]');
    expect(JSON.parse(read('schema/bridge-map-v1.json'))).toEqual(JSON.parse(JSON.stringify(bridgeMapJsonSchema)));
  });

  it('make analog messages, signed and scaled, with the unit; LiveConveyor takes them', () => {
    const out: unknown[] = [];
    const e = new BridgeEmitter(base([speed]), { onMessage: (m) => out.push(m), now: () => 5 });
    expect(e.offer(0, -35)).toBe('sent');
    expect(e.offer(0, -35)).toBe('same');
    expect(e.offer(0, 'x')).toBe('problem');
    expect(out).toEqual([{ source: 'plc-e', seq: 0, t: 5, kind: 'analog', analog: 'main.speed', value: -17.5, unit: 'm/s' }]);
    const live = new LiveConveyor(hub(), { id: 'live', counters: 'strict' });
    expect(live.feed(out)).toEqual(['applied']);
    expect(live.analogs['main.speed']).toMatchObject({ value: -17.5, unit: 'm/s' });
    const noUnit: AnalogBridgePoint = { kind: 'analog', analog: 'p', modbus: { table: 'holding', address: 1 } };
    const out2: unknown[] = [];
    new BridgeEmitter(base([noUnit as unknown as BridgePoint]), { onMessage: (m) => out2.push(m), now: () => 5 }).offer(0, 4);
    expect(out2).toEqual([{ source: 'plc-e', seq: 0, t: 5, kind: 'analog', analog: 'p', value: 4 }]);
  });

  it('the plant emulator leaves analog points alone', () => {
    const plant: BridgeMap = JSON.parse(read('examples/emulate/parcel-hub-plant.json'));
    const withAnalog = { ...plant, points: [...plant.points, { kind: 'analog', analog: 'main.speed', modbus: { table: 'holding', address: 900 } } as unknown as BridgePoint] };
    const sim = new Simulation({ seed: 1 });
    buildScenario(sim, SPEC);
    expect(() => new PlantEmulator(sim, { map: withAnalog, controllerMap: BASE })).not.toThrow();
  });
});
