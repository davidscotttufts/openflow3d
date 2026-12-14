import { describe, expect, it } from 'vitest';
import { proveScenario, verifyProof } from '../src/ai/index.js';
import { validateScenario } from '../src/core/index.js';
import { EQUIPMENT_BINDING, type EquipmentRecord, applyEquipment, equipmentConformance, equipmentDigest, validateEquipment } from '../src/data/index.js';

// Node modules through variables: the project has no Node type declarations.
const { readFileSync } = (await (import('node:fs' as string) as Promise<any>)) as { readFileSync: (p: unknown, e: string) => string };

const library: EquipmentRecord[] = JSON.parse(readFileSync(new URL('../equipment/generic.json', import.meta.url), 'utf8')).records;
const line = () => JSON.parse(readFileSync(new URL('../docs/cookbook/stations-along-line.json', import.meta.url), 'utf8'));
const USES = { 'main*': 'generic.conveyor.belt-transport', 'spur*': 'generic.conveyor.roller-accumulating', 'pack*': 'generic.station.manual-pack' };

describe('equipment records (OpenEBF)', () => {
  it('every record of the generic library can be used, and every class has a binding', () => {
    expect(library.length).toBeGreaterThanOrEqual(10);
    for (const r of library) expect(validateEquipment(r), r.id).toEqual([]);
    for (const r of library) expect(Object.keys(EQUIPMENT_BINDING)).toContain(r.class);
    expect(new Set(library.map((r) => r.id)).size).toBe(library.length);
  });

  it('refuses records it cannot represent, naming the field', () => {
    const base = library.find((r) => r.id === 'generic.conveyor.roller-accumulating')!;
    const path = (r: unknown) => validateEquipment(r).map((i) => `${i.path}: ${i.message}`).join(' | ');
    expect(path({ ...base, openebf: '9.0' })).toMatch(/\$\.openebf/);
    expect(path({ ...base, class: 'teleporter' })).toMatch(/\$\.class/);
    expect(path({ ...base, behaviour: { ...base.behaviour, warp: 9 } })).toMatch(/behaviour\.warp is not a parameter/);
    expect(path({ ...base, behaviour: { ...base.behaviour, accumulation: 'non-accumulating' } })).toMatch(/cannot represent/);
    expect(path({ ...base, basis: { source: '', confidence: 'guess' } })).toMatch(/\$\.basis\.source.*\$\.basis\.confidence/);
    expect(path({ ...base, failures: [{ mtbf: { distribution: 'weibull', k: 2 }, mttr: 60 }] })).toMatch(/unknown distribution "weibull"/);
    expect(path({ ...base, validity: { speed: [2, 1] } })).toMatch(/low ≤ high/);
    expect(path({ ...base, extra: 1 })).toMatch(/\$\.extra: unknown field/);
  });

  it('applies records to nodes, converts quantities, adds failures and notes the records', () => {
    const before = line();
    const { scenario, changes } = applyEquipment(before, library, USES);
    expect(before.equipment).toBeUndefined(); // the input is not changed
    expect(validateScenario(scenario)).toEqual([]);
    const node = (id: string) => scenario.nodes.find((n) => n.id === id) as unknown as Record<string, unknown>;
    expect(node('main1')).toMatchObject({ speed: 1, spacing: 0.1, policy: 'wait', mergePolicy: 'alternate' });
    expect(node('spur2')).toMatchObject({ speed: 0.5, spacing: 0.05 });
    expect(node('pack3')).toMatchObject({ processTime: { triangular: [30, 45, 75] }, capacity: 1, operator: 'human' });
    expect(scenario.equipment).toHaveLength(9);
    expect(scenario.equipment![0]).toEqual({ node: 'main1', id: 'generic.conveyor.belt-transport', version: '0.1.0', digest: equipmentDigest(library.find((r) => r.id === 'generic.conveyor.belt-transport')!) });
    expect(scenario.failures!.map((f) => f.target)).toEqual(['main1', 'main2', 'main3', 'spur1', 'spur2', 'spur3']);
    expect(scenario.failures![0]).toMatchObject({ mtbf: { exp: 900000 }, mttr: { uniform: [300, 1800] } });
    expect(changes.some((c) => c.startsWith('pack1.processTime: 45 → '))).toBe(true);
    // Applying again changes nothing and gives the same file.
    const again = applyEquipment(scenario, library, USES);
    expect(again.changes).toEqual([]);
    expect(again.scenario).toEqual(scenario);
  });

  it('maps nested parameters and component failures', () => {
    const g2p = JSON.parse(readFileSync(new URL('../examples/scenarios/goods-to-person.json', import.meta.url), 'utf8'));
    const aisle = g2p.nodes.find((n: { type: string }) => n.type === 'aisle').id;
    const { scenario } = applyEquipment(g2p, library, { [aisle]: 'generic.shuttle.tote-aisle' });
    const a = scenario.nodes.find((n) => n.id === aisle) as unknown as Record<string, unknown>;
    expect(a).toMatchObject({ shuttle: { speed: 4, accel: 2, handlingTime: 3 }, lift: { speed: 4, accel: 3, handlingTime: 2.5 }, liftLoads: 1, lifts: 2, depth: 2, bufferCapacity: 2 });
    expect(scenario.failures!.map((f) => f.target)).toEqual(expect.arrayContaining([`${aisle}/lift/0`, `${aisle}/lift/1`]));
  });

  it('throws on unknown nodes and records, and on a record for another node type', () => {
    expect(() => applyEquipment(line(), library, { nope: 'generic.station.manual-pack' })).toThrow(/unknown node "nope"/);
    expect(() => applyEquipment(line(), library, { pack1: 'generic.nope.x' })).toThrow(/unknown equipment record "generic.nope.x"/);
    expect(() => applyEquipment(line(), library, { pack1: 'generic.conveyor.belt-transport' })).toThrow(/is a conveyor record \(a track node\), but node "pack1" is a station/);
    expect(() => applyEquipment(line(), library, { 'zzz*': 'generic.station.manual-pack' })).toThrow(/no station node has an id starting with "zzz"/);
  });

  it('conformance reports overrides, changed records and values outside the valid range', () => {
    const { scenario } = applyEquipment(line(), library, USES);
    expect(equipmentConformance(scenario, library).every((f) => f.status === 'pass')).toBe(true);
    const edited = structuredClone(scenario);
    (edited.nodes.find((n) => n.id === 'spur1') as { speed: number }).speed = 0.8;
    (edited.nodes.find((n) => n.id === 'spur2') as { speed: number }).speed = 9;
    const f = equipmentConformance(edited, library);
    expect(f.find((x) => x.node === 'spur1')).toMatchObject({ status: 'warn' });
    expect(f.find((x) => x.node === 'spur1')!.detail).toMatch(/speed is 0.8, not the record's 0.5/);
    expect(f.find((x) => x.node === 'spur2')).toMatchObject({ status: 'fail' });
    const bumped = library.map((r) => (r.id === 'generic.station.manual-pack' ? { ...r, version: '0.2.0', behaviour: { ...r.behaviour, places: 2 } } : r));
    expect(equipmentConformance(scenario, bumped).find((x) => x.node === 'pack1')!.detail).toMatch(/has changed since it was applied/);
    expect(equipmentConformance(scenario, [])[0]).toMatchObject({ status: 'warn' });
    expect(equipmentConformance(line(), library)).toEqual([]);
  });

  it('a proof lists the records behind the figures, and verifies with or without the library', () => {
    const { scenario } = applyEquipment(line(), library, { 'pack*': 'generic.station.manual-pack' });
    const proof = proveScenario(scenario, { seeds: [1, 2], duration: 900, selfTest: false, equipment: library });
    expect(proof.equipment.map((e) => e.node)).toEqual(['pack1', 'pack2', 'pack3']);
    expect(proof.equipment[0]).toMatchObject({ id: 'generic.station.manual-pack', confidence: 'estimate' });
    expect(proof.limits.join(' ')).toMatch(/3 of the 3 equipment records used are estimates/);
    expect(verifyProof(scenario, proof, { equipment: library })).toEqual({ ok: true, problems: [], notes: [], rerun: true });
    const without = verifyProof(scenario, proof);
    expect(without.ok).toBe(true);
    expect(without.notes[0]).toMatch(/equipment records were not given/);
    // Without the library the proof says the notes were not checked.
    expect(proveScenario(scenario, { seeds: [1, 2], duration: 900, selfTest: false }).checks.find((c) => c.name === 'equipment')).toMatchObject({ status: 'skip' });
  }, 180_000);

  it('the scenario validator checks the equipment notes', () => {
    const s = { ...line(), equipment: [{ node: 'pack9', id: 'x.y', version: '1.0.0', digest: 'd' }, { node: 'pack1', id: 'x.y', version: '1.0.0' }, { node: 'pack1', id: 'x.y', version: '1.0.0', digest: 'd', extra: 1 }] };
    const paths = validateScenario(s).map((i) => i.path);
    expect(paths).toEqual(['equipment[0].node', 'equipment[1].digest', 'equipment[2].extra']);
  });
});
