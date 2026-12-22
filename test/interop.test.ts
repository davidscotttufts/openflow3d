// openflow3d/interop: equipment records as an AAS environment (metamodel 3.0
// JSON) and as NGSI-LD entities, and back; scenario nodes and their
// connections as NGSI-LD; the structure checks; errors; determinism.
import { describe, expect, it } from 'vitest';
import { type EquipmentRecord, applyEquipment, equipmentDigest } from '../src/data/index.js';
import { LayoutModel } from '../src/editor/index.js';
import { INTEROP_NAMESPACE, NGSI_LD_CORE_CONTEXT, fromAas, fromNgsiLd, toAas, toNgsiLd, validateAas, validateNgsiLd, type AasEnvironment, type AasSubmodelElement, type NgsiLdEntity } from '../src/interop/index.js';
import type { ScenarioSpec } from '../src/core/index.js';

// Node modules through variables: the project has no Node type declarations.
const { readFileSync } = (await (import('node:fs' as string) as Promise<any>)) as { readFileSync: (p: unknown, e: string) => string };

const json = (f: string) => JSON.parse(readFileSync(new URL(f, import.meta.url), 'utf8'));
const library: EquipmentRecord[] = json('../equipment/generic.json').records;
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));
/** Through JSON text, as a file or a server would hand it back. */
const viaText = <T>(x: T): T => JSON.parse(JSON.stringify(x, null, 2));
const shuttle = () => clone(library.find((r) => r.id === 'generic.shuttle.tote-aisle')!);

/** A record with every optional field, a figure as a plain number, an empirical distribution and nested validity. */
function rich(): EquipmentRecord {
  const r = shuttle() as EquipmentRecord & { $schema?: string };
  return {
    $schema: 'https://example.com/openebf-0.1.json',
    ...r,
    id: 'example.shuttle.rich',
    version: '1.2.3-beta.1',
    manufacturer: 'Example Maker',
    model: 'Model 7',
    behaviour: { ...r.behaviour, shuttle: { speed: 3.25, acceleration: 1.5, handlingTime: 2.75 } },
    failures: [{ mtbf: 400000, mttr: { distribution: 'empirical', values: [[600, 1], [1200, 2.25]] } }, { component: 'shuttle', mtbf: { distribution: 'lognormal', mean: 90000, sd: 4000 }, mttr: { distribution: 'normal', mean: 900, sd: 120 } }, ...r.failures!],
    basis: { source: 'Assumed figures for a test', confidence: 'datasheet', date: '2026-01-02', url: 'https://example.com/sheet' },
    validity: { 'shuttle.speed': [1, 5], 'lift.speed': [1, 6], lifts: [1, 2] },
    extensions: { 'x-example': { a: [1, 'two', null, true] } },
    notes: '',
  } as EquipmentRecord;
}

/** Every submodel element, with its parent's path of idShorts. */
function* walk(els: AasSubmodelElement[] | undefined, path = ''): Generator<[AasSubmodelElement, string]> {
  for (const el of els ?? []) {
    const p = `${path}/${el.idShort ?? '[]'}`;
    yield [el, p];
    if (Array.isArray(el.value)) yield* walk(el.value as AasSubmodelElement[], p);
  }
}
const technical = (env: AasEnvironment, recordId: string) => env.submodels!.find((s) => s.id.includes(`/${recordId}/`) && s.idShort === 'TechnicalData')!;
const behaviourOf = (env: AasEnvironment, recordId: string) => technical(env, recordId).submodelElements![0]!.value as AasSubmodelElement[];

describe('toAas / fromAas', () => {
  it('round trips every record of the generic library, lossless, through JSON text', () => {
    const env = toAas(library);
    const back = fromAas(viaText(env));
    expect(back).toEqual(library);
    expect(back.map(equipmentDigest)).toEqual(library.map(equipmentDigest));
    // One record at a time too, and from the JSON text itself.
    for (const r of library) expect(fromAas(JSON.stringify(toAas(r)))).toEqual([r]);
  });

  it('round trips every optional field: maker, model, $schema, basis date and url, extensions, empty notes, plain-number failures, empirical distributions, nested validity', () => {
    const r = rich();
    expect(fromAas(viaText(toAas([r])))).toEqual([r]);
    expect(fromAas(viaText(toAas({ records: [r, ...library] })))).toEqual([r, ...library]);
  });

  it('writes an environment that passes the structure check, with the shape AAS 3.0 asks for', () => {
    const env = toAas(library);
    expect(validateAas(env)).toEqual([]);
    expect(Object.keys(env)).toEqual(['assetAdministrationShells', 'submodels', 'conceptDescriptions']);
    expect(env.assetAdministrationShells).toHaveLength(library.length);
    expect(env.submodels).toHaveLength(library.length * 2);
    const ids = [...env.assetAdministrationShells, ...env.submodels, ...env.conceptDescriptions].map((x) => x.id);
    expect(new Set(ids).size).toBe(ids.length);
    const shell = env.assetAdministrationShells[0]!;
    expect(shell).toMatchObject({
      modelType: 'AssetAdministrationShell',
      id: 'https://openflow3d.example/equipment/generic.conveyor.belt-transport/0.1.0/aas',
      idShort: 'generic_conveyor_belt_transport',
      assetInformation: { assetKind: 'Type', globalAssetId: 'https://openflow3d.example/equipment/generic.conveyor.belt-transport/0.1.0' },
    });
    expect(shell.submodels!.map((r) => r.keys[0]!.value)).toEqual(env.submodels.slice(0, 2).map((s) => s.id));
    expect(env.submodels.slice(0, 2).map((s) => [s.idShort, s.kind, s.semanticId!.keys[0]!.value])).toEqual([
      ['Identification', 'Instance', `${INTEROP_NAMESPACE}aas/Identification`],
      ['TechnicalData', 'Instance', `${INTEROP_NAMESPACE}aas/TechnicalData`],
    ]);
    // Every element: an idShort openflow3d writes (letters, digits, "_"), a value type, a semantic id.
    for (const sm of env.submodels)
      for (const [el, p] of walk(sm.submodelElements)) {
        if (el.idShort !== undefined) expect(el.idShort, p).toMatch(/^[a-zA-Z][a-zA-Z0-9_]*$/);
        expect(el.semanticId?.keys[0]?.value, p).toMatch(/^https:\/\/openflow3d\.example\/ns\/1\/aas\//);
        if (el.modelType === 'Property') expect(['xs:string', 'xs:double', 'xs:int'], p).toContain(el.valueType);
      }
  });

  it('gives each figure its value type, and its unit through the concept description its semanticId names', () => {
    const env = toAas(library);
    const cd = new Map(env.conceptDescriptions.map((c) => [c.id, c.embeddedDataSpecifications![0]!.dataSpecificationContent]));
    const unitOf = (el: AasSubmodelElement) => cd.get(el.semanticId!.keys[0]!.value);
    const belt = behaviourOf(env, 'generic.conveyor.belt-transport');
    const speed = belt.find((e) => e.idShort === 'speed')!;
    expect(speed).toMatchObject({ modelType: 'Property', valueType: 'xs:double', value: '1' });
    expect(unitOf(speed)).toMatchObject({ modelType: 'DataSpecificationIec61360', unit: 'm/s', dataType: 'REAL_MEASURE', preferredName: [{ language: 'en', text: 'speed' }] });
    expect(unitOf(belt.find((e) => e.idShort === 'minGap')!)).toMatchObject({ unit: 'm' });
    expect(belt.find((e) => e.idShort === 'accumulation')).toMatchObject({ valueType: 'xs:string', value: 'accumulating' });
    const aisle = behaviourOf(env, 'generic.shuttle.tote-aisle');
    const lifts = aisle.find((e) => e.idShort === 'lifts')!;
    expect(lifts).toMatchObject({ valueType: 'xs:int', value: '2' });
    expect(unitOf(lifts)).toMatchObject({ dataType: 'INTEGER_COUNT' });
    expect(unitOf(lifts)!.unit).toBeUndefined();
    const accel = (aisle.find((e) => e.idShort === 'shuttle')!.value as AasSubmodelElement[]).find((e) => e.idShort === 'acceleration')!;
    expect(unitOf(accel)).toMatchObject({ unit: 'm/s²' });
    // A distribution: a collection marked as one, its figures in the parameter's unit.
    const pick = behaviourOf(env, 'generic.gtp.pick-station').find((e) => e.idShort === 'pickTime')!;
    expect(pick.modelType).toBe('SubmodelElementCollection');
    expect(pick.supplementalSemanticIds![0]!.keys[0]!.value).toBe(`${INTEROP_NAMESPACE}aas/Distribution`);
    expect((pick.value as AasSubmodelElement[]).map((e) => [e.idShort, e.value])).toEqual([['distribution', 'triangular'], ['min', '5'], ['mode', '8'], ['max', '14']]);
    expect(unitOf(pick)).toMatchObject({ unit: 's' });
    // Failures: an ordered list of collections; validity: Range elements.
    const tech = technical(env, 'generic.shuttle.tote-aisle').submodelElements!;
    expect(tech.map((e) => e.idShort)).toEqual(['Behaviour', 'Failures']);
    expect(tech[1]).toMatchObject({ modelType: 'SubmodelElementList', typeValueListElement: 'SubmodelElementCollection', orderRelevant: true });
    const sorter = technical(env, 'generic.sorter.tilt-tray').submodelElements!;
    expect(sorter[1]).toMatchObject({ idShort: 'Validity', value: [{ modelType: 'Range', idShort: 'speed', valueType: 'xs:double', min: '0.5', max: '2.8' }] });
    // Every Property named by a figure's semantic id has its concept description in the environment.
    for (const sm of env.submodels)
      for (const [el] of walk(sm.submodelElements)) {
        const id = el.semanticId!.keys[0]!.value;
        if (id.includes('/aas/param/') && el.modelType === 'Property') expect(cd.has(id), id).toBe(true);
      }
  });

  it('reads edits made in the environment (a changed figure comes back changed)', () => {
    const env = viaText(toAas(library));
    behaviourOf(env, 'generic.conveyor.belt-transport').find((e) => e.idShort === 'speed')!.value = '0.8';
    expect(fromAas(env)[0]!.behaviour.speed).toBe(0.8);
  });

  it('gives the same JSON, byte for byte, for the same records', () => {
    const a = JSON.stringify(toAas(library), null, 2);
    expect(JSON.stringify(toAas(clone(library)), null, 2)).toBe(a);
    expect(JSON.stringify(toAas({ records: clone(library) }), null, 2)).toBe(a);
    expect(JSON.stringify(toAas([rich()]))).toBe(JSON.stringify(toAas([rich()])));
  });

  it('idBase sets the ids; a bad one, an unknown option, an invalid or repeated record are refused with the record and field named', () => {
    const env = toAas(library[0]!, { idBase: 'urn:example:equipment:' });
    expect(env.assetAdministrationShells[0]!.id).toBe('urn:example:equipment:generic.conveyor.belt-transport/0.1.0/aas');
    expect(fromAas(env)).toEqual([library[0]]);
    expect(() => toAas(library, { idBase: 'equipment' })).toThrow(/idBase must be an IRI or URN ending in "\/", "#" or ":"/);
    expect(() => toAas(library, { idbase: 'x' } as never)).toThrow(/unknown option "idbase"/);
    const bad = clone(library[0]!);
    bad.behaviour.speed = -1;
    expect(() => toAas([bad])).toThrow(/toAas: equipment record "generic.conveyor.belt-transport": \$\.behaviour\.speed:/);
    expect(() => toAas([library[0], library[0]])).toThrow(/"generic.conveyor.belt-transport" version 0.1.0 is given twice/);
    expect(() => toAas([])).toThrow(/is empty/);
    expect(() => toAas('records')).toThrow(/give equipment records/);
    const extra = clone(library[0]!) as EquipmentRecord;
    (extra.basis as Record<string, unknown>).checkedBy = 'x';
    expect(() => toAas([extra])).toThrow(/basis\.checkedBy is not a field openflow3d writes to AAS/);
  });

  it('fromAas names the element path of what it cannot read', () => {
    const env = () => viaText(toAas(library));
    const e1 = env();
    Object.assign(behaviourOf(e1, 'generic.conveyor.belt-transport')[0]!, { valueType: 'xs:duration', value: 'PT1S' });
    expect(() => fromAas(e1)).toThrow('fromAas: $.submodels[1].submodelElements[0].value[0] (TechnicalData/Behaviour/speed): valueType xs:duration is not one openflow3d reads');
    const e2 = env();
    e2.submodels![0]!.submodelElements!.push({ modelType: 'Property', idShort: 'Colour', valueType: 'xs:string', value: 'red' });
    expect(() => fromAas(e2)).toThrow(/\$\.submodels\[0\]\.submodelElements\[\d+\] \(Identification\/Colour\): "Colour" is not an element openflow3d writes here/);
    const e3 = env();
    technical(e3, 'generic.palletizer.robot-cell').submodelElements!.shift();
    expect(() => fromAas(e3)).toThrow(/\$\.submodels\[11\] \(TechnicalData\): has no "Behaviour" element/);
    const e4 = env();
    Object.assign(behaviourOf(e4, 'generic.conveyor.belt-transport')[0]!, { value: '-2' });
    expect(() => fromAas(e4)).toThrow(/fromAas: \$\.assetAdministrationShells\[0\] \(.*\): the record read back is not a valid equipment record: \$\.behaviour\.speed/);
    const e5 = env();
    e5.submodels = e5.submodels!.filter((s) => s.idShort !== 'TechnicalData' || !s.id.includes('robot-cell'));
    expect(() => fromAas(e5)).toThrow(/\$\.assetAdministrationShells\[5\] \(.*robot-cell.*\): has an Identification submodel but no TechnicalData submodel/);
    expect(() => fromAas({ assetAdministrationShells: [], submodels: [] })).toThrow(/no equipment records/);
    expect(() => fromAas('{ not json')).toThrow(/fromAas: not valid JSON/);
    const e6 = env();
    e6.submodels![0]!.submodelElements![0]!.idShort = '1bad';
    expect(() => fromAas(e6)).toThrow(/fromAas: not a valid AAS environment: \$\.submodels\[0\]\.submodelElements\[0\]\.idShort: "1bad" is not a valid idShort/);
  });

  it('leaves shells that are not openflow3d records alone', () => {
    const env = viaText(toAas(library.slice(0, 2)));
    env.assetAdministrationShells!.push({ modelType: 'AssetAdministrationShell', id: 'urn:other:shell', assetInformation: { assetKind: 'Instance', globalAssetId: 'urn:other:asset' }, submodels: [{ type: 'ModelReference', keys: [{ type: 'Submodel', value: 'urn:other:sm' }] }] });
    env.submodels!.push({ modelType: 'Submodel', id: 'urn:other:sm', idShort: 'Other', submodelElements: [{ modelType: 'Property', idShort: 'x', valueType: 'xs:int', value: '3' }] });
    expect(fromAas(env)).toEqual(library.slice(0, 2));
  });
});

describe('validateAas', () => {
  const base = () => viaText(toAas(library.slice(0, 3)));
  const messages = (env: unknown) => validateAas(env).map((i) => `${i.path}: ${i.message}`);
  it('finds each broken rule, with its path', () => {
    expect(messages(null)).toEqual(['$: an AAS environment must be an object { assetAdministrationShells, submodels, conceptDescriptions }']);
    const cases: [string, (e: AasEnvironment) => void, RegExp][] = [
      ['an unknown top-level field', (e) => Object.assign(e, { extra: 1 }), /^\$\.extra: not a field/],
      ['a repeated id', (e) => (e.submodels![1]!.id = e.submodels![0]!.id), /^\$\.submodels\[1\]\.id: ".*" is also the id of \$\.submodels\[0\]/],
      ['a missing id', (e) => delete (e.conceptDescriptions![0] as Partial<{ id: string }>).id, /^\$\.conceptDescriptions\[0\]\.id: must be a non-empty string/],
      ['a wrong modelType', (e) => ((e.submodels![0] as { modelType: string }).modelType = 'SubModel'), /^\$\.submodels\[0\]\.modelType: must be "Submodel"/],
      ['an idShort with a dot', (e) => (e.submodels![0]!.submodelElements![0]!.idShort = 'a.b'), /^\$\.submodels\[0\]\.submodelElements\[0\]\.idShort: "a\.b" is not a valid idShort/],
      ['an idShort ending in "-"', (e) => (e.submodels![0]!.idShort = 'Ident-'), /idShort: "Ident-" is not a valid idShort/],
      ['a missing idShort', (e) => delete e.submodels![0]!.submodelElements![0]!.idShort, /submodelElements\[0\]\.idShort: is required \(AASd-117\)/],
      ['two siblings with one idShort', (e) => (e.submodels![0]!.submodelElements![1]!.idShort = e.submodels![0]!.submodelElements![0]!.idShort), /submodelElements\[1\]\.idShort: "OpenEbfVersion" is used twice here/],
      ['an unknown valueType', (e) => (e.submodels![0]!.submodelElements![0]!.valueType = 'string'), /valueType: must be an XSD type name/],
      ['a value that is not its type', (e) => Object.assign((e.submodels![1]!.submodelElements![0]!.value as AasSubmodelElement[])[0]!, { value: 'fast' }), /value\[0\]\.value: "fast" is not a xs:double/],
      ['an xs:int out of range', (e) => Object.assign(e.submodels![0]!.submodelElements![0]!, { valueType: 'xs:int', value: '2147483648' }), /2147483648 is out of range for xs:int/],
      ['a list item with an idShort', (e) => ((technical(e, 'generic.conveyor.belt-transport').submodelElements![1]!.value as AasSubmodelElement[])[0]!.idShort = 'f0'), /idShort: an element of a SubmodelElementList has no idShort \(AASd-120\)/],
      ['a list item of the wrong type', (e) => ((technical(e, 'generic.conveyor.belt-transport').submodelElements![1]!.value as AasSubmodelElement[])[0]!.modelType = 'Property'), /modelType: must be "SubmodelElementCollection", the list's typeValueListElement \(AASd-108\)/],
      ['a list item with another semanticId', (e) => ((technical(e, 'generic.conveyor.belt-transport').submodelElements![1]!.value as AasSubmodelElement[])[0]!.semanticId!.keys[0]!.value = 'urn:x'), /AASd-107/],
      ['a shell without assetInformation', (e) => delete (e.assetAdministrationShells![0] as Partial<{ assetInformation: unknown }>).assetInformation, /assetInformation: is required/],
      ['a shell without a global asset id', (e) => delete e.assetAdministrationShells![0]!.assetInformation.globalAssetId, /assetInformation: needs a globalAssetId or specificAssetIds \(AASd-131\)/],
      ['a bad assetKind', (e) => ((e.assetAdministrationShells![0]!.assetInformation as { assetKind: string }).assetKind = 'type'), /assetKind: must be "Type", "Instance" or "NotApplicable"/],
      ['an external reference with a model key', (e) => (e.submodels![0]!.semanticId!.keys[0]!.type = 'Submodel'), /keys\[0\]\.type: the first key of an ExternalReference must be GlobalReference \(AASd-122\)/],
      ['an unknown key type', (e) => (e.assetAdministrationShells![0]!.submodels![0]!.keys[0]!.type = 'Sub'), /keys\[0\]\.type: must be a key type/],
      ['a concept description without an English name', (e) => ((e.conceptDescriptions![0]!.embeddedDataSpecifications![0]!.dataSpecificationContent.preferredName as { language: string }[])[0]!.language = 'de'), /preferredName: needs a name in English \(AASd-076\)/],
      ['an unknown IEC 61360 data type', (e) => (e.conceptDescriptions![0]!.embeddedDataSpecifications![0]!.dataSpecificationContent.dataType = 'REAL'), /dataType: must be an IEC 61360 data type/],
      ['an empty description text', (e) => (e.assetAdministrationShells![0]!.description![0]!.text = ''), /description\[0\]\.text: must be a non-empty string/],
    ];
    for (const [what, edit, want] of cases) {
      const e = base();
      edit(e);
      const got = messages(e);
      expect(got.length, `${what}: ${got.join(' | ')}`).toBeGreaterThan(0);
      expect(got.some((m) => want.test(m)), `${what}: ${got.join(' | ')}`).toBe(true);
    }
  });

  it('accepts what AAS allows that openflow3d does not write: hyphens in idShorts, other element types, no conceptDescriptions', () => {
    const e = base();
    e.submodels![0]!.idShort = 'Ident-ification';
    e.submodels![0]!.submodelElements!.push({ modelType: 'MultiLanguageProperty', idShort: 'Label', value: [{ language: 'de', text: 'Förderer' }] }, { modelType: 'File', idShort: 'Sheet', contentType: 'application/pdf', value: 'sheet.pdf' });
    delete (e as AasEnvironment).conceptDescriptions;
    expect(validateAas(e)).toEqual([]);
  });
});

describe('toNgsiLd / fromNgsiLd (records)', () => {
  it('round trips every record of the generic library, lossless, with JsonProperty and with Property for structured values', () => {
    for (const complexAs of ['JsonProperty', 'Property'] as const) {
      const ents = toNgsiLd(library, { complexAs });
      expect(validateNgsiLd(ents)).toEqual([]);
      expect(fromNgsiLd(viaText(ents))).toEqual(library);
      expect(fromNgsiLd(JSON.stringify(ents))).toEqual(library);
    }
    const r = rich();
    expect(fromNgsiLd(viaText(toNgsiLd([r, ...library])))).toEqual([r, ...library]);
  });

  it('writes urn:ngsi-ld ids, properties with UN/CEFACT units, and one @context: openflow3d terms, then the core', () => {
    const ents = toNgsiLd(library);
    const belt = ents[0]!;
    expect(belt.id).toBe('urn:ngsi-ld:EquipmentRecord:generic.conveyor.belt-transport:0.1.0');
    expect(belt.type).toBe('EquipmentRecord');
    expect(belt.speed).toEqual({ type: 'Property', value: 1, unitCode: 'MTS' });
    expect(belt.minGap).toEqual({ type: 'Property', value: 0.1, unitCode: 'MTR' });
    expect(belt.routing).toEqual({ type: 'JsonProperty', json: { whenBlocked: 'wait', mergeRule: 'alternate' } });
    expect(belt.equipmentName).toEqual({ type: 'Property', value: 'Belt transport conveyor' });
    expect(ents.find((e) => e.recordId && (e.recordId as { value: string }).value === 'generic.dock.pallet-door')!.handlingTime).toMatchObject({ unitCode: 'SEC' });
    const ctx = belt['@context'] as [Record<string, string>, string];
    expect(ctx[1]).toBe(NGSI_LD_CORE_CONTEXT);
    expect(ctx[0].speed).toBe(`${INTEROP_NAMESPACE}ngsi-ld/speed`);
    expect(Object.keys(ctx[0])).toEqual([...Object.keys(ctx[0])].sort());
    // Names the core context defines are never redefined.
    for (const t of ['id', 'type', 'value', 'name', 'location', 'unitCode']) expect(ctx[0][t]).toBeUndefined();
    expect(JSON.stringify(toNgsiLd(library, { coreContext: 'https://example.com/core.jsonld' })[0]!['@context'])).toMatch(/"https:\/\/example\.com\/core\.jsonld"\]$/);
  });

  it('gives the same JSON, byte for byte, for the same input', () => {
    expect(JSON.stringify(toNgsiLd(clone(library)), null, 2)).toBe(JSON.stringify(toNgsiLd(library), null, 2));
    const s = json('../examples/scenarios/distribution-centre.json');
    expect(JSON.stringify(toNgsiLd(clone(s)))).toBe(JSON.stringify(toNgsiLd(s)));
  });

  it('fromNgsiLd names the entity and attribute it cannot read, and leaves other entity types alone', () => {
    const ents = () => viaText(toNgsiLd(library));
    const a = ents();
    a[1]!.speed = { type: 'Relationship', object: 'urn:x:y' };
    expect(() => fromNgsiLd(a)).toThrow('fromNgsiLd: $[1] (urn:ngsi-ld:EquipmentRecord:generic.conveyor.roller-accumulating:0.1.0).speed: is a Relationship; a record attribute is a Property or a JsonProperty');
    const b = ents();
    delete b[2]!.recordId;
    expect(() => fromNgsiLd(b)).toThrow(/\$\[2\] \(.*\)\.recordId: is required/);
    const c = ents();
    c[0]!.speed = [{ type: 'Property', value: 1 }, { type: 'Property', value: 2, datasetId: 'urn:ngsi-ld:Dataset:b' }];
    expect(() => fromNgsiLd(c)).toThrow(/\.speed: has more than one instance/);
    const d = ents();
    d[0]!.speed = { type: 'Property', value: 'fast' };
    expect(() => fromNgsiLd(d)).toThrow(/\$\[0\] \(.*\): the record read back is not a valid equipment record: \$\.behaviour\.speed/);
    const e = ents();
    e[0]!.equipmentName = { type: 'Property', value: 7 };
    expect(() => fromNgsiLd(e)).toThrow(/\.equipmentName: must be text, not 7/);
    expect(() => fromNgsiLd([{ id: 'urn:x:1', type: 'Other', a: { type: 'Property', value: 1 } }])).toThrow(/no entity of type "EquipmentRecord"/);
    expect(fromNgsiLd([{ id: 'urn:x:1', type: 'Other', a: { type: 'Property', value: 1 } }, ...ents()])).toEqual(library);
    expect(() => fromNgsiLd([ents()[0], ents()[0]])).toThrow(/is also the id of/);
  });

  it('toNgsiLd refuses bad options and records', () => {
    expect(() => toNgsiLd(library, { complexAs: 'Json' as never })).toThrow(/complexAs must be "JsonProperty" or "Property"/);
    expect(() => toNgsiLd(library, { coreContext: 'core.jsonld' })).toThrow(/coreContext must be an http\(s\) URL/);
    expect(() => toNgsiLd(library, { records: library })).toThrow(/options\.records goes with a scenario/);
    expect(() => toNgsiLd(library, { colour: 1 } as never)).toThrow(/unknown option "colour"/);
    const bad = clone(library[0]!);
    bad.behaviour = {};
    expect(() => toNgsiLd([bad])).toThrow(/toNgsiLd: equipment record "generic.conveyor.belt-transport": \$\.behaviour: must be an object with at least one parameter/);
  });
});

describe('toNgsiLd (a scenario)', () => {
  const dc = (): ScenarioSpec => json('../examples/scenarios/distribution-centre.json');
  it('writes the scenario, one entity per node, and every connection as a relationship to an entity it wrote', () => {
    const s = dc();
    const ents = toNgsiLd(s);
    expect(validateNgsiLd(ents)).toEqual([]);
    expect(ents).toHaveLength(s.nodes.length + 1);
    expect(ents[0]).toMatchObject({ id: 'urn:ngsi-ld:FlowScenario:distribution-centre', type: 'FlowScenario', nodeCount: { type: 'Property', value: s.nodes.length } });
    const ids = new Set(ents.map((e) => e.id));
    const byNode = new Map(ents.slice(1).map((e) => [(e.nodeId as { value: string }).value, e]));
    s.nodes.forEach((n, i) => {
      const e = ents[i + 1]!;
      expect(e.type).toBe(n.type.charAt(0).toUpperCase() + n.type.slice(1));
      expect(e.id).toBe(`urn:ngsi-ld:${e.type}:distribution-centre:${encodeURIComponent(n.id)}`);
      expect(e.partOf).toEqual({ type: 'Relationship', object: ents[0]!.id });
    });
    // The same connections as the layout editor finds, each to the node (or the node holding the place) it leads into.
    const want = new LayoutModel(s).connections();
    const got: { from: string; to: string; via: string; at?: string }[] = [];
    for (const [id, e] of byNode)
      for (const r of [e.connectsTo ?? []].flat() as { object: string; via: { value: string }; at?: { value: string } }[]) {
        expect(ids.has(r.object), r.object).toBe(true);
        const target = [...byNode.values()].find((x) => x.id === r.object)!;
        got.push({ from: id, to: r.at?.value ?? (target.nodeId as { value: string }).value, via: r.via.value });
      }
    const key = (c: { from: string; to: string; via: string }) => `${c.from}>${c.to}>${c.via}`;
    expect(got.map(key).sort()).toEqual(want.map(key).sort());
    expect(want.length).toBeGreaterThan(10);
    // A place inside a node (a sorter's induct) leads to that node, with the place as "at".
    const intoSorter = got.filter((c) => byNode.get(c.to) === undefined);
    expect(intoSorter.length).toBeGreaterThan(0);
    // A track's speed is a Property in m/s; its path a JsonProperty.
    const track = [...byNode.values()].find((e) => e.type === 'Track')!;
    expect(track.speed).toMatchObject({ type: 'Property', unitCode: 'MTS' });
    expect(track.path).toMatchObject({ type: 'JsonProperty' });
    expect(track.exits).toBeUndefined();
  });

  it('links nodes to the records they were set from, and writes those records with options.records', () => {
    const line = json('../docs/cookbook/stations-along-line.json');
    const set = applyEquipment(line, library, { 'pack*': 'generic.station.manual-pack', 'main*': 'generic.conveyor.belt-transport' }).scenario;
    const ents = toNgsiLd(set, { records: library, scenarioId: 'line-1' });
    expect(validateNgsiLd(ents)).toEqual([]);
    const recs = ents.filter((e) => e.type === 'EquipmentRecord');
    expect(recs.map((e) => e.id).sort()).toEqual(['urn:ngsi-ld:EquipmentRecord:generic.conveyor.belt-transport:0.1.0', 'urn:ngsi-ld:EquipmentRecord:generic.station.manual-pack:0.1.0']);
    for (const u of set.equipment!) {
      const node = ents.find((e) => (e.nodeId as { value: string } | undefined)?.value === u.node)!;
      expect(node.id).toMatch(/^urn:ngsi-ld:\w+:line-1:/);
      expect(node.equipmentRecord).toEqual({ type: 'Relationship', object: `urn:ngsi-ld:EquipmentRecord:${u.id}:${u.version}`, digest: { type: 'Property', value: u.digest } });
    }
    // The records come back from the same file.
    expect(fromNgsiLd(viaText(ents)).map((r) => r.id).sort()).toEqual(['generic.conveyor.belt-transport', 'generic.station.manual-pack']);
  });

  it('refuses an invalid scenario and a bad scenarioId', () => {
    const s = dc();
    (s.nodes[0] as { id: string }).id = '';
    expect(() => toNgsiLd(s)).toThrow(/toNgsiLd: not a valid scenario: nodes\[0\]\.id/);
    expect(() => toNgsiLd(dc(), { scenarioId: 'a b' })).toThrow(/scenarioId must be letters, digits/);
    expect(toNgsiLd({ ...dc(), name: '' })[0]!.id).toBe('urn:ngsi-ld:FlowScenario:scenario');
  });
});

describe('validateNgsiLd', () => {
  const ok = (): NgsiLdEntity[] => viaText(toNgsiLd(library.slice(0, 2)));
  it('finds each broken rule, with its path', () => {
    expect(validateNgsiLd(7).map((i) => i.message)).toEqual(['must be an NGSI-LD entity or a list of them']);
    const cases: [string, (e: NgsiLdEntity[]) => void, RegExp][] = [
      ['an id that is not a URI', (e) => (e[0]!.id = 'belt conveyor'), /^\$\[0\]\.id: must be a URI/],
      ['a repeated id', (e) => (e[1]!.id = e[0]!.id), /^\$\[1\]\.id: ".*" is also the id of \$\[0\]/],
      ['no type', (e) => delete (e[0] as Partial<NgsiLdEntity>).type, /^\$\[0\]\.type: must be a type name/],
      ['a Property with a null value', (e) => (e[0]!.speed = { type: 'Property', value: null }), /^\$\[0\]\.speed\.value: a Property needs a value, and it may not be null/],
      ['a Relationship to something that is not a URI', (e) => (e[0]!.partOf = { type: 'Relationship', object: 'line one' }), /^\$\[0\]\.partOf\.object: must be a URI/],
      ['an unknown attribute type', (e) => (e[0]!.speed = { type: 'Value', value: 1 }), /^\$\[0\]\.speed\.type: must be Property, Relationship/],
      ['an attribute with nothing in it', (e) => (e[0]!.speed = { unitCode: 'MTS' }), /speed: has no type and no value, object or json/],
      ['a repeated datasetId', (e) => (e[0]!.speed = [{ type: 'Property', value: 1, datasetId: 'urn:d:1' }, { type: 'Property', value: 2, datasetId: 'urn:d:1' }]), /speed\[1\]\.datasetId: "urn:d:1" is used twice/],
      ['two instances without a datasetId', (e) => (e[0]!.speed = [{ type: 'Property', value: 1 }, { type: 'Property', value: 2 }]), /speed\[1\]: only one instance may have no datasetId/],
      ['a name with a restricted character', (e) => (e[0]!['speed(m/s)'] = { type: 'Property', value: 1 }), /speed\(m\/s\): is not a valid attribute name/],
      ['an empty unitCode', (e) => (e[0]!.speed = { type: 'Property', value: 1, unitCode: '' }), /speed\.unitCode: must be a non-empty string/],
      ['a bad observedAt', (e) => (e[0]!.speed = { type: 'Property', value: 1, observedAt: 'yesterday' }), /speed\.observedAt: must be a date and time/],
      ['a bad sub-property', (e) => (e[0]!.speed = { type: 'Property', value: 1, accuracy: { type: 'Property', value: null } }), /speed\.accuracy\.value: a Property needs a value/],
      ['a bad @context', (e) => (e[0]!['@context'] = 5), /@context'\]: must be a URL, an object, or a list of them/],
      ['a JsonProperty without json', (e) => (e[0]!.routing = { type: 'JsonProperty' }), /routing\.json: a JsonProperty needs json/],
    ];
    for (const [what, edit, want] of cases) {
      const e = ok();
      edit(e);
      const got = validateNgsiLd(e).map((i) => `${i.path}: ${i.message}`);
      expect(got.some((m) => want.test(m)), `${what}: ${got.join(' | ')}`).toBe(true);
    }
  });

  it('accepts the concise form and the other attribute types', () => {
    const e: NgsiLdEntity = {
      id: 'urn:ngsi-ld:Thing:1',
      type: ['Thing', 'Other'],
      a: { value: 1 },
      b: { object: 'urn:ngsi-ld:Thing:2' },
      c: { type: 'GeoProperty', value: { type: 'Point', coordinates: [1, 2] } },
      d: { type: 'LanguageProperty', languageMap: { en: 'belt', de: 'Band' } },
      f: { type: 'ListProperty', valueList: [1, 2] },
      createdAt: '2026-03-02T06:00:00Z',
    };
    expect(validateNgsiLd(e)).toEqual([]);
  });
});
