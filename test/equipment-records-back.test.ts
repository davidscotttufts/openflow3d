// equipmentRecords: the way back from applyEquipment (a scenario in, its records and the uses out), and OpenEBF
// classes for the openflow3d/equipment-extra nodes (stacker cranes, cube-grid storage, tugger trains).
import { describe, expect, it } from 'vitest';
import { validateScenario } from '../src/core/index.js';
import { EQUIPMENT_BINDING, applyEquipment, equipmentRecords, validateEquipment } from '../src/data/index.js';
import '../src/equipment-extra/index.js';

const { readFileSync } = (await (import('node:fs' as string) as Promise<any>)) as { readFileSync: (p: unknown, e: string) => string };
const read = (p: string) => JSON.parse(readFileSync(new URL(`../${p}`, import.meta.url), 'utf8'));

describe('equipmentRecords', () => {
  it('gives a record per bound node with only the figures it sets; applying them changes nothing', () => {
    const scenario = {
      version: 1,
      name: 'two stations',
      nodes: [
        { id: 'in', type: 'source', output: 'Belt_1', interval: 5 },
        { id: 'Belt_1', type: 'track', path: { start: [0, 0.8, 0], segments: [{ to: [5, 0.8, 0] }] }, speed: 0.6, exits: ['b2'] },
        { id: 'b2', type: 'track', path: { start: [5, 0.8, 0], segments: [{ to: [6, 0.8, 0] }] }, exits: ['st'] },
        { id: 'st', type: 'station', position: [6.5, 0.8, 0], processTime: { exp: 4 }, operator: 'human', output: 'out' },
        { id: 'out', type: 'sink' },
      ],
      failures: [{ target: 'st', mtbf: { exp: 3600 }, mttr: { triangular: [60, 120, 300] } }],
    };
    const r = equipmentRecords(scenario);
    expect(r.uses).toEqual({ Belt_1: 'scenario.conveyor.belt-1', st: 'scenario.station.st' });
    expect(r.skipped).toEqual([expect.stringMatching(/^b2: sets none of the figures of the class conveyor/)]);
    const [belt, st] = r.records;
    expect(belt).toEqual({ openebf: '0.1', id: 'scenario.conveyor.belt-1', version: '1.0.0', name: 'Belt_1 (conveyor)', class: 'conveyor', behaviour: { speed: 0.6 }, basis: { source: 'scenario two stations', confidence: 'estimate' } });
    expect(st!.behaviour).toEqual({ cycleTime: { distribution: 'exponential', mean: 4 }, operation: 'manual' });
    expect(st!.failures).toEqual([{ mtbf: { distribution: 'exponential', mean: 3600 }, mttr: { distribution: 'triangular', min: 60, mode: 120, max: 300 } }]);
    for (const rec of r.records) expect(validateEquipment(rec)).toEqual([]);
    // Back again: the nodes keep their values; only the equipment notes are added.
    const back = applyEquipment(scenario, r.records, r.uses);
    expect(back.changes).toEqual([]);
    expect(back.scenario.nodes).toEqual(scenario.nodes);
    expect(back.scenario.equipment!.map((u) => u.node)).toEqual(['Belt_1', 'st']);
  });

  it('takes a prefix, basis and version, and refuses bad ones', () => {
    const s = read('docs/cookbook/stations-along-line.json');
    const r = equipmentRecords(s, { prefix: 'site-a', basis: { source: 'survey', confidence: 'measured' }, version: '2.1.0' });
    expect(r.records.length).toBeGreaterThan(0);
    for (const rec of r.records) {
      expect(rec.id.startsWith('site-a.')).toBe(true);
      expect(rec.basis).toEqual({ source: 'survey', confidence: 'measured' });
      expect(rec.version).toBe('2.1.0');
      expect(validateEquipment(rec)).toEqual([]);
    }
    expect(new Set(r.records.map((x) => x.id)).size).toBe(r.records.length);
    expect(applyEquipment(s, r.records, r.uses).changes).toEqual([]);
    expect(() => equipmentRecords(s, { prefix: 'Bad Prefix' })).toThrow(/prefix/);
    expect(() => equipmentRecords(s, { version: 'one' })).toThrow(/version/);
    expect(() => equipmentRecords(s, { nope: 1 } as never)).toThrow(/unknown option "nope"/);
  });
});

describe('OpenEBF classes for the equipment-extra nodes', () => {
  it('stacker-crane, cube-grid-storage and tugger-train have bindings and records are valid', () => {
    expect(EQUIPMENT_BINDING['stacker-crane']!.node).toBe('stacker');
    expect(EQUIPMENT_BINDING['cube-grid-storage']!.node).toBe('cubegrid');
    expect(EQUIPMENT_BINDING['tugger-train']!.node).toBe('tugger');
    const rec = { openebf: '0.1', id: 'generic.crane.one', version: '1.0.0', name: 'x', class: 'stacker-crane', behaviour: { travelSpeed: 2.5, handlingTime: 6 }, basis: { source: 'test', confidence: 'estimate' } };
    expect(validateEquipment(rec)).toEqual([]);
    // A figure the node refuses is refused in the record, with the parameter's path.
    expect(validateEquipment({ ...rec, behaviour: { travelSpeed: -1 } }).map((i) => i.path)).toEqual(['$.behaviour.travelSpeed']);
  });

  it('records from the three example scenarios set their nodes again', () => {
    for (const [f, cls] of [['stacker-crane', 'stacker-crane'], ['cube-grid', 'cube-grid-storage'], ['tugger-milk-run', 'tugger-train']] as const) {
      const s = read(`examples/equipment-extra/${f}.json`);
      const r = equipmentRecords(s);
      const rec = r.records.find((x) => x.class === cls);
      expect(rec, f).toBeDefined();
      expect(Object.keys(rec!.behaviour).length).toBeGreaterThan(0);
      const back = applyEquipment(s, r.records, r.uses);
      expect(back.changes, f).toEqual([]);
      expect(validateScenario(back.scenario), f).toEqual([]);
      // A changed figure goes into the node.
      const id = Object.keys(r.uses).find((k) => r.uses[k] === rec!.id)!;
      const param = Object.keys(rec!.behaviour)[0]!;
      const v = rec!.behaviour[param];
      if (typeof v === 'number') {
        const changed = applyEquipment(s, [{ ...rec!, behaviour: { ...rec!.behaviour, [param]: v + 1 } }], { [id]: rec!.id });
        expect(changed.changes.length, f).toBe(1);
      }
    }
  });
});
