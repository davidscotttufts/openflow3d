// Equipment records as an Asset Administration Shell (AAS) environment, in the
// JSON serialisation of the AAS metamodel version 3.0, and back. One shell per
// record, with two submodels: "Identification" (a nameplate-like submodel:
// the record's id, version, name, class, maker and where its figures come
// from) and "TechnicalData" (the behaviour figures as Property elements with
// their value types, distributions, failures and validity ranges). Each
// figure's unit is in a ConceptDescription (IEC 61360 data specification)
// that the Property's semanticId names. The semantic ids are openflow3d's own,
// under INTEROP_NAMESPACE; they are not IDTA submodel template ids.
import type { EquipmentRecord } from '../scenario/equipment.js';
import { INTEROP_NAMESPACE, type InteropIssue, assembleRecord, checkReadRecords, isNum, isObj, issueList, paramUnit, readRecords } from './common.js';

/** A key of an AAS reference. */
export interface AasKey {
  type: string;
  value: string;
}
/** An AAS reference: to something outside the environment (ExternalReference) or inside it (ModelReference). */
export interface AasReference {
  type: 'ExternalReference' | 'ModelReference';
  keys: AasKey[];
}
/** A text in one language. */
export interface AasLangString {
  language: string;
  text: string;
}
/** A submodel element: Property, Range, SubmodelElementCollection, SubmodelElementList and the others of the metamodel. */
export interface AasSubmodelElement {
  modelType: string;
  idShort?: string;
  semanticId?: AasReference;
  supplementalSemanticIds?: AasReference[];
  description?: AasLangString[];
  valueType?: string;
  /** A Property's value (a string), or the elements of a collection or list. */
  value?: string | AasSubmodelElement[] | unknown;
  min?: string;
  max?: string;
  typeValueListElement?: string;
  valueTypeListElement?: string;
  semanticIdListElement?: AasReference;
  orderRelevant?: boolean;
  [key: string]: unknown;
}
/** An AAS submodel. */
export interface AasSubmodel {
  modelType: 'Submodel';
  id: string;
  idShort?: string;
  kind?: 'Template' | 'Instance';
  semanticId?: AasReference;
  description?: AasLangString[];
  submodelElements?: AasSubmodelElement[];
  [key: string]: unknown;
}
/** An Asset Administration Shell. */
export interface AasShell {
  modelType: 'AssetAdministrationShell';
  id: string;
  idShort?: string;
  displayName?: AasLangString[];
  description?: AasLangString[];
  assetInformation: { assetKind: 'Type' | 'Instance' | 'NotApplicable'; globalAssetId?: string; [key: string]: unknown };
  submodels?: AasReference[];
  [key: string]: unknown;
}
/** An AAS concept description: here, a figure's name, unit and data type (IEC 61360). */
export interface AasConceptDescription {
  modelType: 'ConceptDescription';
  id: string;
  idShort?: string;
  embeddedDataSpecifications?: { dataSpecification: AasReference; dataSpecificationContent: Record<string, unknown> }[];
  [key: string]: unknown;
}
/** An AAS environment: the top level of an AAS JSON file. */
export interface AasEnvironment {
  assetAdministrationShells?: AasShell[];
  submodels?: AasSubmodel[];
  conceptDescriptions?: AasConceptDescription[];
}

/** Options of `toAas`. */
export interface AasOptions {
  /**
   * Where the ids of the shells, submodels and assets start: an IRI or URN
   * ending in "/", "#" or ":". A record's ids are `<idBase><record id>/<version>`
   * and that followed by "/aas", "/submodels/identification" and
   * "/submodels/technical-data". Default "https://openflow3d.example/equipment/":
   * give your own so the ids are yours.
   */
  idBase?: string;
}

const NS = `${INTEROP_NAMESPACE}aas/`;
/** The semantic ids openflow3d gives its submodels and the elements it reads by meaning. */
const SEM = {
  identification: `${NS}Identification`,
  technicalData: `${NS}TechnicalData`,
  behaviour: `${NS}Behaviour`,
  failures: `${NS}Failures`,
  failure: `${NS}Failure`,
  validity: `${NS}Validity`,
  distribution: `${NS}Distribution`,
  basis: `${NS}Basis`,
  point: `${NS}distribution/point`,
} as const;
const IEC61360 = 'https://admin-shell.io/DataSpecificationTemplates/DataSpecificationIec61360/3/0';
const DEFAULT_ID_BASE = 'https://openflow3d.example/equipment/';

/** The idShort openflow3d writes: letters, digits and "_", starting with a letter. */
const ID_SHORT_OWN = /^[a-zA-Z][a-zA-Z0-9_]*$/;

const ext = (value: string): AasReference => ({ type: 'ExternalReference', keys: [{ type: 'GlobalReference', value }] });
const en = (text: string): AasLangString[] => [{ language: 'en', text }];
const semOf = (x: { semanticId?: AasReference } | undefined): string | undefined => x?.semanticId?.keys?.[0]?.value;

function prop(idShort: string | undefined, valueType: string, value: string, semantic?: string): AasSubmodelElement {
  const p: AasSubmodelElement = { modelType: 'Property' };
  if (idShort !== undefined) p.idShort = idShort;
  if (semantic) p.semanticId = ext(semantic);
  p.valueType = valueType;
  // An empty string is written as a Property with no value (the metamodel's strings are not empty).
  if (value !== '') p.value = value;
  return p;
}
const collection = (idShort: string | undefined, semantic: string, value: AasSubmodelElement[], extra: Partial<AasSubmodelElement> = {}): AasSubmodelElement => ({
  modelType: 'SubmodelElementCollection',
  ...(idShort !== undefined && { idShort }),
  semanticId: ext(semantic),
  ...extra,
  value,
});
const list = (idShort: string | undefined, semantic: string, itemSemantic: string, value: AasSubmodelElement[]): AasSubmodelElement => ({
  modelType: 'SubmodelElementList',
  ...(idShort !== undefined && { idShort }),
  semanticId: ext(semantic),
  orderRelevant: true,
  semanticIdListElement: ext(itemSemantic),
  typeValueListElement: 'SubmodelElementCollection',
  value,
});

const INT32 = 2 ** 31;
/** A scalar as a Property: its value type and text. Numbers keep every digit (`String(n)` reads back as the same number). */
function scalar(v: unknown, count: boolean, where: string): { valueType: string; value: string } {
  if (isNum(v)) return { valueType: count && Number.isInteger(v) && Math.abs(v) < INT32 ? 'xs:int' : 'xs:double', value: String(v) };
  if (typeof v === 'string') return { valueType: 'xs:string', value: v };
  if (typeof v === 'boolean') return { valueType: 'xs:boolean', value: String(v) };
  throw new Error(`${where}: ${JSON.stringify(v)} cannot be written as an AAS Property (a number, text or true/false)`);
}

function checkIdShort(k: string, where: string): string {
  if (!ID_SHORT_OWN.test(k) || k.length > 128) throw new Error(`${where}: "${k}" cannot be an AAS idShort (letters, digits and "_", starting with a letter)`);
  return k;
}

/** Writes one environment: shells, submodels and the concept descriptions they name. */
class AasWriter {
  readonly cds = new Map<string, AasConceptDescription>();

  /** The concept description of a figure: its name, unit and IEC 61360 data type. */
  concept(id: string, idShort: string, name: string, dataType: string, unit: string | undefined, definition: string): void {
    if (this.cds.has(id)) return;
    const content: Record<string, unknown> = { modelType: 'DataSpecificationIec61360', preferredName: en(name) };
    if (unit) content.unit = unit;
    content.dataType = dataType;
    content.definition = en(definition);
    this.cds.set(id, { modelType: 'ConceptDescription', idShort, id, embeddedDataSpecifications: [{ dataSpecification: ext(IEC61360), dataSpecificationContent: content }] });
  }

  paramConcept(cls: string, path: string, v: unknown): string {
    const id = `${NS}param/${cls}/${path}`;
    const u = paramUnit(path);
    const dataType = typeof v === 'string' ? 'STRING' : typeof v === 'boolean' ? 'BOOLEAN' : u.count ? 'INTEGER_COUNT' : 'REAL_MEASURE';
    const what = isObj(v) ? ' A distribution: its figures (mean, min, max…) are in this unit.' : '';
    this.concept(id, `${cls}_${path}`.replace(/[^a-zA-Z0-9_]/g, '_'), path, dataType, u.unit, `OpenEBF ${cls} parameter "${path}"${u.unit ? `, in ${u.unit}` : ''}.${what}`);
    return id;
  }

  /** A distribution as a collection: "distribution" (its kind), then its figures; empirical "values" as a list of points. */
  distribution(idShort: string | undefined, semantic: string, d: Record<string, unknown>, where: string): AasSubmodelElement {
    const items: AasSubmodelElement[] = [prop('distribution', 'xs:string', String(d.distribution), `${NS}distribution/distribution`)];
    for (const [k, v] of Object.entries(d)) {
      if (k === 'distribution') continue;
      checkIdShort(k, `${where}.${k}`);
      if (k === 'values' && Array.isArray(v)) {
        const points = v.map((pt, i) => {
          if (!(Array.isArray(pt) && pt.length === 2 && pt.every(isNum))) throw new Error(`${where}.values[${i}]: must be [value, weight]`);
          return collection(undefined, SEM.point, [prop('value', 'xs:double', String(pt[0]), `${NS}distribution/value`), prop('weight', 'xs:double', String(pt[1]), `${NS}distribution/weight`)]);
        });
        items.push(list('values', `${NS}distribution/values`, SEM.point, points));
      } else {
        const s = scalar(v, false, `${where}.${k}`);
        items.push(prop(k, s.valueType, s.value, `${NS}distribution/${k}`));
      }
    }
    return collection(idShort, semantic, items, { supplementalSemanticIds: [ext(SEM.distribution)] });
  }

  behaviour(cls: string, o: Record<string, unknown>, prefix: string, where: string): AasSubmodelElement[] {
    return Object.entries(o).map(([k, v]) => {
      const path = prefix ? `${prefix}.${k}` : k;
      checkIdShort(k, `${where}.${path}`);
      if (isObj(v) && typeof v.distribution === 'string') return this.distribution(k, this.paramConcept(cls, path, v), v, `${where}.${path}`);
      if (isObj(v)) return collection(k, `${NS}param/${cls}/${path}`, this.behaviour(cls, v, path, where));
      const s = scalar(v, !!paramUnit(path).count, `${where}.${path}`);
      return prop(k, s.valueType, s.value, this.paramConcept(cls, path, v));
    });
  }

  quantity(idShort: string, q: unknown, where: string): AasSubmodelElement {
    const sem = `${NS}failure/${idShort}`;
    this.concept(sem, `failure_${idShort}`, idShort, 'REAL_MEASURE', 's', `Failure ${idShort === 'mtbf' ? 'mean time between failures' : 'mean time to repair'}, in s. A distribution: its figures are in s.`);
    if (isObj(q)) return this.distribution(idShort, sem, q, where);
    const s = scalar(q, false, where);
    return prop(idShort, s.valueType, s.value, sem);
  }

  record(r: EquipmentRecord, base: string): { shell: AasShell; submodels: AasSubmodel[] } {
    const where = `toAas: record "${r.id}"`;
    const id = `${base}${r.id}/${r.version}`;
    const str = (idShort: string, v: string) => prop(idShort, 'xs:string', v, `${NS}record/${idShort}`);
    const ident: AasSubmodelElement[] = [str('OpenEbfVersion', r.openebf), str('RecordId', r.id), str('RecordVersion', r.version), str('Name', r.name)];
    if (r.manufacturer !== undefined) ident.push(str('Manufacturer', r.manufacturer));
    if (r.model !== undefined) ident.push(str('Model', r.model));
    ident.push(str('EquipmentClass', r.class));
    const b = r.basis;
    const basis = [str('Source', b.source), str('Confidence', b.confidence)];
    for (const k of Object.keys(b)) if (!['source', 'confidence', 'date', 'url'].includes(k)) throw new Error(`${where}: basis.${k} is not a field openflow3d writes to AAS (source, confidence, date, url)`);
    if (b.date !== undefined) basis.push(str('Date', b.date));
    if (b.url !== undefined) basis.push(str('Url', b.url));
    ident.push(collection('Basis', SEM.basis, basis));
    if (r.notes !== undefined) ident.push(str('Notes', r.notes));
    if (r.extensions !== undefined) ident.push(str('Extensions', JSON.stringify(r.extensions)));
    const schema = (r as EquipmentRecord & { $schema?: unknown }).$schema;
    if (schema !== undefined) ident.push(str('Schema', String(schema)));

    const tech: AasSubmodelElement[] = [collection('Behaviour', SEM.behaviour, this.behaviour(r.class, r.behaviour, '', `${where}: behaviour`))];
    if (r.failures !== undefined) {
      const items = r.failures.map((f, i) => {
        const w = `${where}: failures[${i}]`;
        for (const k of Object.keys(f)) if (!['component', 'mtbf', 'mttr'].includes(k)) throw new Error(`${w}.${k}: not a failure field openflow3d writes to AAS (component, mtbf, mttr)`);
        const parts: AasSubmodelElement[] = [];
        if (f.component !== undefined) parts.push(prop('component', 'xs:string', f.component, `${NS}failure/component`));
        parts.push(this.quantity('mtbf', f.mtbf, `${w}.mtbf`), this.quantity('mttr', f.mttr, `${w}.mttr`));
        return collection(undefined, SEM.failure, parts);
      });
      tech.push(list('Failures', SEM.failures, SEM.failure, items));
    }
    if (r.validity !== undefined) {
      // Paths like "shuttle.speed" become nested collections, as in the behaviour.
      const root: AasSubmodelElement[] = [];
      for (const [path, [lo, hi]] of Object.entries(r.validity)) {
        const keys = path.split('.');
        let at = root;
        keys.slice(0, -1).forEach((k, i) => {
          checkIdShort(k, `${where}: validity.${path}`);
          let group = at.find((e) => e.idShort === k);
          if (!group) at.push((group = collection(k, `${NS}param/${r.class}/${keys.slice(0, i + 1).join('.')}`, [])));
          at = group.value as AasSubmodelElement[];
        });
        const leaf = checkIdShort(keys[keys.length - 1]!, `${where}: validity.${path}`);
        at.push({ modelType: 'Range', idShort: leaf, semanticId: ext(`${NS}param/${r.class}/${path}`), valueType: 'xs:double', min: String(lo), max: String(hi) });
      }
      tech.push(collection('Validity', SEM.validity, root));
    }

    const sm = (suffix: string, idShort: string, semantic: string, elements: AasSubmodelElement[]): AasSubmodel => ({
      modelType: 'Submodel',
      idShort,
      id: `${id}/submodels/${suffix}`,
      kind: 'Instance',
      semanticId: ext(semantic),
      submodelElements: elements,
    });
    const submodels = [sm('identification', 'Identification', SEM.identification, ident), sm('technical-data', 'TechnicalData', SEM.technicalData, tech)];
    const shell: AasShell = {
      modelType: 'AssetAdministrationShell',
      idShort: r.id.replace(/[^a-zA-Z0-9_]/g, '_'),
      id: `${id}/aas`,
      ...(r.name.length <= 128 && { displayName: en(r.name) }),
      ...(r.name.length <= 1023 && { description: en(`${r.name}: OpenEBF equipment record ${r.id} ${r.version} (${r.basis.confidence})`.slice(0, 1023)) }),
      assetInformation: { assetKind: 'Type', globalAssetId: id },
      submodels: submodels.map((s) => ({ type: 'ModelReference', keys: [{ type: 'Submodel', value: s.id }] })),
    };
    return { shell, submodels };
  }
}

function checkIdBase(v: unknown): string {
  if (v === undefined) return DEFAULT_ID_BASE;
  if (typeof v !== 'string' || !/^[a-zA-Z][a-zA-Z0-9+.-]*:\S*[/#:]$/.test(v) || v.length > 1500)
    throw new Error(`toAas: idBase must be an IRI or URN ending in "/", "#" or ":" (e.g. "https://example.com/equipment/"), not ${JSON.stringify(v)}`);
  return v;
}

/**
 * Equipment records as an AAS environment (metamodel 3.0, JSON): one
 * AssetAdministrationShell per record (asset kind "Type"), with an
 * Identification and a TechnicalData submodel, and the concept descriptions
 * that give each figure's unit. `records` is a list, `{ records }` or one
 * record; each must pass `validateEquipment`. The same records give the same
 * JSON, byte for byte. Throws, naming the record and field, on a record that
 * is not valid or holds something AAS cannot carry.
 */
export function toAas(records: unknown, options: AasOptions = {}): Required<AasEnvironment> {
  if (!isObj(options)) throw new Error('toAas: options must be an object { idBase? }');
  for (const k of Object.keys(options)) if (k !== 'idBase') throw new Error(`toAas: unknown option "${k}" (idBase)`);
  const base = checkIdBase(options.idBase);
  const recs = readRecords(records, 'toAas');
  const w = new AasWriter();
  const env: Required<AasEnvironment> = { assetAdministrationShells: [], submodels: [], conceptDescriptions: [] };
  for (const r of recs) {
    const { shell, submodels } = w.record(r, base);
    env.assetAdministrationShells.push(shell);
    env.submodels.push(...submodels);
  }
  env.conceptDescriptions = [...w.cds.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  // A control character in a name or note (which validateEquipment allows) becomes U+FFFD, as toXes does.
  return aasText(env);
}

// ---- Reading -----------------------------------------------------------------

/** Where an element is: its JSON path and its idShort path. */
interface At {
  json: string;
  names: string;
}
const fail = (at: At, msg: string): never => {
  throw new Error(`fromAas: ${at.json}${at.names ? ` (${at.names})` : ''}: ${msg}`);
};
const child = (at: At, i: number, el: AasSubmodelElement, key = 'value'): At => ({ json: `${at.json}.${key}[${i}]`, names: `${at.names}/${el.idShort ?? `[${i}]`}` });

const NUMERIC = new Set(['xs:double', 'xs:float', 'xs:decimal', 'xs:integer', 'xs:long', 'xs:int', 'xs:short', 'xs:byte', 'xs:nonNegativeInteger', 'xs:positiveInteger', 'xs:nonPositiveInteger', 'xs:negativeInteger', 'xs:unsignedLong', 'xs:unsignedInt', 'xs:unsignedShort', 'xs:unsignedByte']);

/** A Property's value as a number, text or true/false, by its value type. */
function readScalar(el: AasSubmodelElement, at: At): number | string | boolean {
  if (el.modelType !== 'Property') fail(at, `must be a Property, not a ${el.modelType}`);
  const t = el.valueType as string;
  const v = el.value;
  if (t === 'xs:string' || t === 'xs:anyURI') return typeof v === 'string' ? v : '';
  if (v === undefined) fail(at, `has no value (a ${t} Property needs one)`);
  if (t === 'xs:boolean') return v === 'true' || v === '1';
  if (NUMERIC.has(t)) {
    const n = Number(v);
    if (!Number.isFinite(n)) fail(at, `value "${v}" is not a finite number`);
    return n;
  }
  return fail(at, `valueType ${t} is not one openflow3d reads (xs:string, xs:boolean, xs:double, xs:int and the other number types)`);
}
const readString = (el: AasSubmodelElement, at: At): string => {
  const v = readScalar(el, at);
  if (typeof v !== 'string') fail(at, `must be text (valueType xs:string), not ${el.valueType}`);
  return v as string;
};
const readNumber = (el: AasSubmodelElement, at: At): number => {
  const v = readScalar(el, at);
  if (typeof v !== 'number') fail(at, `must be a number (valueType xs:double or xs:int), not ${el.valueType}`);
  return v as number;
};
const elementsOf = (el: AasSubmodelElement, at: At, type: string): AasSubmodelElement[] => {
  if (el.modelType !== type) fail(at, `must be a ${type}, not a ${el.modelType}`);
  return (Array.isArray(el.value) ? el.value : []) as AasSubmodelElement[];
};
/** Elements by idShort, refusing any that openflow3d does not write there (nothing is dropped). */
function named(els: AasSubmodelElement[], at: At, known: string[], required: string[]): Map<string, [AasSubmodelElement, At]> {
  const out = new Map<string, [AasSubmodelElement, At]>();
  els.forEach((el, i) => {
    const a = child(at, i, el);
    if (!known.includes(el.idShort as string)) fail(a, `"${el.idShort}" is not an element openflow3d writes here (${known.join(', ')})`);
    out.set(el.idShort as string, [el, a]);
  });
  for (const k of required) if (!out.has(k)) fail(at, `has no "${k}" element`);
  return out;
}
const hasSemantic = (el: AasSubmodelElement, id: string) => semOf(el) === id || (el.supplementalSemanticIds ?? []).some((r) => r?.keys?.[0]?.value === id);

function readDistribution(el: AasSubmodelElement, at: At): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  elementsOf(el, at, 'SubmodelElementCollection').forEach((c, i) => {
    const a = child(at, i, c);
    const k = c.idShort as string;
    if (k === 'values' && c.modelType === 'SubmodelElementList') {
      out.values = elementsOf(c, a, 'SubmodelElementList').map((pt, j) => {
        const pa = child(a, j, pt);
        const m = named(elementsOf(pt, pa, 'SubmodelElementCollection'), pa, ['value', 'weight'], ['value', 'weight']);
        return [readNumber(...m.get('value')!), readNumber(...m.get('weight')!)];
      });
    } else out[k] = readScalar(c, a);
  });
  if (typeof out.distribution !== 'string') fail(at, 'a distribution needs a "distribution" Property (xs:string) naming its kind');
  return out;
}

function readBehaviour(els: AasSubmodelElement[], at: At): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  els.forEach((el, i) => {
    const a = child(at, i, el);
    if (el.modelType === 'Property') out[el.idShort as string] = readScalar(el, a);
    else if (el.modelType === 'SubmodelElementCollection') out[el.idShort as string] = hasSemantic(el, SEM.distribution) ? readDistribution(el, a) : readBehaviour(elementsOf(el, a, 'SubmodelElementCollection'), a);
    else fail(a, `is a ${el.modelType}; the behaviour holds Property and SubmodelElementCollection elements only`);
  });
  return out;
}

const readQuantity = (el: AasSubmodelElement, at: At): unknown => (el.modelType === 'SubmodelElementCollection' ? readDistribution(el, at) : readNumber(el, at));

function readValidity(els: AasSubmodelElement[], at: At, prefix: string, out: Record<string, [number, number]>): void {
  els.forEach((el, i) => {
    const a = child(at, i, el);
    const path = prefix ? `${prefix}.${el.idShort}` : (el.idShort as string);
    if (el.modelType === 'SubmodelElementCollection') return readValidity(elementsOf(el, a, 'SubmodelElementCollection'), a, path, out);
    if (el.modelType !== 'Range') fail(a, `must be a Range (or a collection of them), not a ${el.modelType}`);
    if (el.min === undefined || el.max === undefined) fail(a, 'a validity Range needs both min and max');
    const lo = Number(el.min);
    const hi = Number(el.max);
    if (!Number.isFinite(lo) || !Number.isFinite(hi)) fail(a, `min "${el.min}" and max "${el.max}" must be finite numbers`);
    out[path] = [lo, hi];
  });
}

function readShell(ident: [AasSubmodel, number], tech: [AasSubmodel, number]): EquipmentRecord {
  const ia: At = { json: `$.submodels[${ident[1]}]`, names: ident[0].idShort ?? 'Identification' };
  const ta: At = { json: `$.submodels[${tech[1]}]`, names: tech[0].idShort ?? 'TechnicalData' };
  const sub = (sm: AasSubmodel, a: At): [AasSubmodelElement[], At] => [sm.submodelElements ?? [], { json: a.json, names: a.names }];
  const [iEls, iAt] = sub(ident[0], ia);
  const childOfSm = (a: At, i: number, el: AasSubmodelElement): At => child(a, i, el, 'submodelElements');
  const namedSm = (els: AasSubmodelElement[], a: At, known: string[], required: string[]) => {
    const out = new Map<string, [AasSubmodelElement, At]>();
    els.forEach((el, i) => {
      const c = childOfSm(a, i, el);
      if (!known.includes(el.idShort as string)) fail(c, `"${el.idShort}" is not an element openflow3d writes here (${known.join(', ')})`);
      out.set(el.idShort as string, [el, c]);
    });
    for (const k of required) if (!out.has(k)) fail(a, `has no "${k}" element`);
    return out;
  };
  const im = namedSm(iEls, iAt, ['OpenEbfVersion', 'RecordId', 'RecordVersion', 'Name', 'Manufacturer', 'Model', 'EquipmentClass', 'Basis', 'Notes', 'Extensions', 'Schema'], ['OpenEbfVersion', 'RecordId', 'RecordVersion', 'Name', 'EquipmentClass', 'Basis']);
  const s = (k: string) => (im.has(k) ? readString(...im.get(k)!) : undefined);
  const [basisEl, basisAt] = im.get('Basis')!;
  const bm = named(elementsOf(basisEl, basisAt, 'SubmodelElementCollection'), basisAt, ['Source', 'Confidence', 'Date', 'Url'], ['Source', 'Confidence']);
  const basis: Record<string, string> = { source: readString(...bm.get('Source')!), confidence: readString(...bm.get('Confidence')!) };
  if (bm.has('Date')) basis.date = readString(...bm.get('Date')!);
  if (bm.has('Url')) basis.url = readString(...bm.get('Url')!);
  let extensions: Record<string, unknown> | undefined;
  if (im.has('Extensions')) {
    const [el, a] = im.get('Extensions')!;
    try {
      extensions = JSON.parse(readString(el, a));
    } catch (e) {
      fail(a, `must hold the record's extensions as JSON (${(e as Error).message})`);
    }
  }

  const [tEls, tAt] = sub(tech[0], ta);
  const tm = namedSm(tEls, tAt, ['Behaviour', 'Failures', 'Validity'], ['Behaviour']);
  const [behEl, behAt] = tm.get('Behaviour')!;
  const behaviour = readBehaviour(elementsOf(behEl, behAt, 'SubmodelElementCollection'), behAt);
  let failures: EquipmentRecord['failures'];
  if (tm.has('Failures')) {
    const [fl, fa] = tm.get('Failures')!;
    failures = elementsOf(fl, fa, 'SubmodelElementList').map((f, i) => {
      const a = child(fa, i, f);
      const m = named(elementsOf(f, a, 'SubmodelElementCollection'), a, ['component', 'mtbf', 'mttr'], ['mtbf', 'mttr']);
      const out: Record<string, unknown> = {};
      if (m.has('component')) out.component = readString(...m.get('component')!);
      out.mtbf = readQuantity(...m.get('mtbf')!);
      out.mttr = readQuantity(...m.get('mttr')!);
      return out as NonNullable<EquipmentRecord['failures']>[number];
    });
  }
  let validity: Record<string, [number, number]> | undefined;
  if (tm.has('Validity')) {
    const [vl, va] = tm.get('Validity')!;
    validity = {};
    readValidity(elementsOf(vl, va, 'SubmodelElementCollection'), va, '', validity);
  }
  return assembleRecord({
    ...(im.has('Schema') && { schema: s('Schema') }),
    openebf: s('OpenEbfVersion')!,
    id: s('RecordId')!,
    version: s('RecordVersion')!,
    name: s('Name')!,
    ...(im.has('Manufacturer') && { manufacturer: s('Manufacturer') }),
    ...(im.has('Model') && { model: s('Model') }),
    class: s('EquipmentClass')!,
    behaviour,
    ...(failures && { failures }),
    basis: basis as EquipmentRecord['basis'],
    ...(validity && { validity }),
    ...(extensions !== undefined && { extensions }),
    ...(im.has('Notes') && { notes: s('Notes') }),
  });
}

/**
 * Equipment records from an AAS environment (an object, or its JSON text):
 * every shell with an openflow3d Identification submodel gives one record;
 * other shells are left alone. The environment is checked first
 * (`validateAas`), and each record read must pass `validateEquipment`.
 * Throws an error that names the element's JSON path and idShort path.
 */
export function fromAas(env: unknown): EquipmentRecord[] {
  if (typeof env === 'string') {
    try {
      env = JSON.parse(env);
    } catch (e) {
      throw new Error(`fromAas: not valid JSON (${(e as Error).message})`);
    }
  }
  const issues = validateAas(env);
  if (issues.length) throw new Error(`fromAas: not a valid AAS environment: ${issueList(issues)}`);
  const e = env as AasEnvironment;
  const byId = new Map<string, [AasSubmodel, number]>();
  (e.submodels ?? []).forEach((sm, i) => byId.set(sm.id, [sm, i]));
  const records: EquipmentRecord[] = [];
  const where: string[] = [];
  (e.assetAdministrationShells ?? []).forEach((shell, si) => {
    let ident: [AasSubmodel, number] | undefined;
    let tech: [AasSubmodel, number] | undefined;
    for (const ref of shell.submodels ?? []) {
      const hit = byId.get(ref.keys[ref.keys.length - 1]!.value);
      if (!hit) continue;
      if (semOf(hit[0]) === SEM.identification) ident = hit;
      else if (semOf(hit[0]) === SEM.technicalData) tech = hit;
    }
    if (!ident) return;
    const at = `$.assetAdministrationShells[${si}] (${shell.id})`;
    if (!tech) throw new Error(`fromAas: ${at}: has an Identification submodel but no TechnicalData submodel (semanticId ${SEM.technicalData}) in this environment`);
    records.push(readShell(ident, tech));
    where.push(at);
  });
  if (!records.length) throw new Error(`fromAas: no equipment records: no shell refers to a submodel with semanticId ${SEM.identification} in this environment`);
  checkReadRecords(records, (i) => where[i]!, 'fromAas');
  return records;
}

// ---- Checking ----------------------------------------------------------------

const XSD = new Set([
  'xs:anyURI',
  'xs:base64Binary',
  'xs:boolean',
  'xs:byte',
  'xs:date',
  'xs:dateTime',
  'xs:decimal',
  'xs:double',
  'xs:duration',
  'xs:float',
  'xs:gDay',
  'xs:gMonth',
  'xs:gMonthDay',
  'xs:gYear',
  'xs:gYearMonth',
  'xs:hexBinary',
  'xs:int',
  'xs:integer',
  'xs:long',
  'xs:negativeInteger',
  'xs:nonNegativeInteger',
  'xs:nonPositiveInteger',
  'xs:positiveInteger',
  'xs:short',
  'xs:string',
  'xs:time',
  'xs:unsignedByte',
  'xs:unsignedInt',
  'xs:unsignedLong',
  'xs:unsignedShort',
]);
const KEY_TYPES = new Set([
  'AnnotatedRelationshipElement',
  'AssetAdministrationShell',
  'BasicEventElement',
  'Blob',
  'Capability',
  'ConceptDescription',
  'DataElement',
  'Entity',
  'EventElement',
  'File',
  'FragmentReference',
  'GlobalReference',
  'Identifiable',
  'MultiLanguageProperty',
  'Operation',
  'Property',
  'Range',
  'Referable',
  'ReferenceElement',
  'RelationshipElement',
  'Submodel',
  'SubmodelElement',
  'SubmodelElementCollection',
  'SubmodelElementList',
]);
const ELEMENT_TYPES = new Set(['AnnotatedRelationshipElement', 'BasicEventElement', 'Blob', 'Capability', 'Entity', 'File', 'MultiLanguageProperty', 'Operation', 'Property', 'Range', 'ReferenceElement', 'RelationshipElement', 'SubmodelElementCollection', 'SubmodelElementList']);
const LIST_ITEM_TYPES = new Set([...ELEMENT_TYPES, 'DataElement', 'EventElement', 'SubmodelElement']);
const IEC_TYPES = new Set(['DATE', 'STRING', 'STRING_TRANSLATABLE', 'INTEGER_MEASURE', 'INTEGER_COUNT', 'INTEGER_CURRENCY', 'REAL_MEASURE', 'REAL_COUNT', 'REAL_CURRENCY', 'BOOLEAN', 'IRI', 'IRDI', 'RATIONAL', 'RATIONAL_MEASURE', 'TIME', 'TIMESTAMP', 'FILE', 'HTML', 'BLOB']);
/** The idShort rule (AASd-002): a letter first, then letters, digits, "_" or "-", not ending in "-"; at most 128 characters. */
const ID_SHORT = /^[a-zA-Z]([a-zA-Z0-9_-]*[a-zA-Z0-9_])?$/;
const LANG = /^[a-zA-Z]{2,8}(-[a-zA-Z0-9]{1,8})*$/;
const DECIMAL = /^[+-]?(\d+(\.\d*)?|\.\d+)$/;
const FLOAT = /^([+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?|[+-]?INF|NaN)$/;
const INTEGER = /^[+-]?\d+$/;
const INT_RANGE: Record<string, [bigint, bigint]> = {
  'xs:long': [-(2n ** 63n), 2n ** 63n - 1n],
  'xs:int': [-(2n ** 31n), 2n ** 31n - 1n],
  'xs:short': [-32768n, 32767n],
  'xs:byte': [-128n, 127n],
  'xs:unsignedLong': [0n, 2n ** 64n - 1n],
  'xs:unsignedInt': [0n, 2n ** 32n - 1n],
  'xs:unsignedShort': [0n, 65535n],
  'xs:unsignedByte': [0n, 255n],
  'xs:nonNegativeInteger': [0n, -1n],
  'xs:positiveInteger': [1n, -1n],
  'xs:nonPositiveInteger': [-1n, 0n],
  'xs:negativeInteger': [-1n, -1n],
};

/** Why a value is not a valid text of its XSD type, or null when it is (types without a check here pass). */
function lexical(type: string, v: string): string | null {
  if (type === 'xs:double' || type === 'xs:float') return FLOAT.test(v) ? null : `"${v}" is not a ${type}`;
  if (type === 'xs:decimal') return DECIMAL.test(v) ? null : `"${v}" is not an xs:decimal`;
  if (type === 'xs:boolean') return /^(true|false|1|0)$/.test(v) ? null : `"${v}" is not an xs:boolean (true, false, 1 or 0)`;
  if (type === 'xs:integer' || type in INT_RANGE) {
    if (!INTEGER.test(v)) return `"${v}" is not a whole number (${type})`;
    const r = INT_RANGE[type];
    if (!r) return null;
    const n = BigInt(v);
    const [lo, hi] = r;
    const ok =
      type === 'xs:nonNegativeInteger' ? n >= 0n : type === 'xs:positiveInteger' ? n >= 1n : type === 'xs:nonPositiveInteger' ? n <= 0n : type === 'xs:negativeInteger' ? n <= -1n : n >= lo && n <= hi;
    return ok ? null : `${v} is out of range for ${type}`;
  }
  if (type === 'xs:date') return /^-?\d{4,}-\d{2}-\d{2}(Z|[+-]\d{2}:\d{2})?$/.test(v) ? null : `"${v}" is not an xs:date (YYYY-MM-DD)`;
  if (type === 'xs:dateTime') return /^-?\d{4,}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})?$/.test(v) ? null : `"${v}" is not an xs:dateTime`;
  return null;
}

/**
 * Check an AAS environment against the key rules of the AAS metamodel 3.0
 * (JSON): the required fields and their types, model types, idShort pattern
 * and uniqueness among siblings, unique ids, value types and that each value
 * reads as its type, references and their keys, list rules (AASd-107, 108,
 * 109, 120), IEC 61360 concept descriptions (a preferred name in English).
 * Returns every problem found, each with its JSON path; [] when none. It is
 * not a full schema check: an official test engine checks every rule.
 */
export function validateAas(env: unknown): InteropIssue[] {
  const issues: InteropIssue[] = [];
  const err = (path: string, message: string) => void issues.push({ path, message });
  if (!isObj(env)) return [{ path: '$', message: 'an AAS environment must be an object { assetAdministrationShells, submodels, conceptDescriptions }' }];
  for (const k of Object.keys(env)) if (!['assetAdministrationShells', 'submodels', 'conceptDescriptions'].includes(k)) err(`$.${k}`, 'not a field of an AAS environment');
  const ids = new Map<string, string>();

  const str = (v: unknown, p: string, max: number, required = true): v is string => {
    if (v === undefined && !required) return false;
    if (typeof v !== 'string' || !v) return err(p, 'must be a non-empty string'), false;
    if (v.length > max) return err(p, `must be at most ${max} characters (is ${v.length})`), false;
    return true;
  };
  const langs = (v: unknown, p: string, max: number) => {
    if (v === undefined) return;
    if (!Array.isArray(v) || !v.length) return err(p, 'must be a non-empty list of { language, text }');
    const seen = new Set<string>();
    v.forEach((l, i) => {
      const q = `${p}[${i}]`;
      if (!isObj(l)) return err(q, 'must be { language, text }');
      if (typeof l.language !== 'string' || !LANG.test(l.language)) err(`${q}.language`, 'must be a language tag such as "en" or "de-DE"');
      else if (seen.has(l.language)) err(`${q}.language`, `"${l.language}" is given twice`);
      else seen.add(l.language);
      str(l.text, `${q}.text`, max);
    });
  };
  const reference = (r: unknown, p: string) => {
    if (!isObj(r)) return err(p, 'must be a reference { type, keys }');
    if (r.type !== 'ExternalReference' && r.type !== 'ModelReference') err(`${p}.type`, 'must be "ExternalReference" or "ModelReference"');
    if (!Array.isArray(r.keys) || !r.keys.length) return err(`${p}.keys`, 'must be a non-empty list of { type, value }');
    r.keys.forEach((k, i) => {
      const q = `${p}.keys[${i}]`;
      if (!isObj(k)) return err(q, 'must be { type, value }');
      if (typeof k.type !== 'string' || !KEY_TYPES.has(k.type)) err(`${q}.type`, `must be a key type (${[...KEY_TYPES].slice(0, 4).join(', ')}…), not ${JSON.stringify(k.type)}`);
      str(k.value, `${q}.value`, 2000);
    });
    const first = (r.keys[0] as Record<string, unknown> | undefined)?.type;
    if (r.type === 'ModelReference' && !['AssetAdministrationShell', 'ConceptDescription', 'Identifiable', 'Submodel'].includes(first as string))
      err(`${p}.keys[0].type`, 'the first key of a ModelReference must be an identifiable: AssetAdministrationShell, Submodel, ConceptDescription or Identifiable (AASd-123)');
    if (r.type === 'ExternalReference' && first !== 'GlobalReference') err(`${p}.keys[0].type`, 'the first key of an ExternalReference must be GlobalReference (AASd-122)');
  };
  const referable = (o: Record<string, unknown>, p: string, idShortRule: 'required' | 'optional' | 'forbidden') => {
    if (o.idShort === undefined) {
      if (idShortRule === 'required') err(`${p}.idShort`, 'is required (AASd-117)');
    } else if (idShortRule === 'forbidden') err(`${p}.idShort`, 'an element of a SubmodelElementList has no idShort (AASd-120)');
    else if (typeof o.idShort !== 'string' || !ID_SHORT.test(o.idShort) || o.idShort.length > 128)
      err(`${p}.idShort`, `${JSON.stringify(o.idShort)} is not a valid idShort: a letter, then letters, digits, "_" or "-" (not last), at most 128 characters (AASd-002)`);
    langs(o.displayName, `${p}.displayName`, 128);
    langs(o.description, `${p}.description`, 1023);
    if (o.semanticId !== undefined) reference(o.semanticId, `${p}.semanticId`);
    if (o.supplementalSemanticIds !== undefined) {
      if (!Array.isArray(o.supplementalSemanticIds) || !o.supplementalSemanticIds.length) err(`${p}.supplementalSemanticIds`, 'must be a non-empty list of references');
      else o.supplementalSemanticIds.forEach((r, i) => reference(r, `${p}.supplementalSemanticIds[${i}]`));
    }
    if (o.qualifiers !== undefined) {
      if (!Array.isArray(o.qualifiers) || !o.qualifiers.length) err(`${p}.qualifiers`, 'must be a non-empty list');
      else
        o.qualifiers.forEach((q, i) => {
          const qp = `${p}.qualifiers[${i}]`;
          if (!isObj(q)) return err(qp, 'must be { type, valueType, value? }');
          str(q.type, `${qp}.type`, 128);
          if (typeof q.valueType !== 'string' || !XSD.has(q.valueType)) err(`${qp}.valueType`, `must be an XSD type name such as "xs:string" or "xs:double", not ${JSON.stringify(q.valueType)}`);
          else if (q.value !== undefined) {
            const why = typeof q.value === 'string' ? lexical(q.valueType, q.value) : 'must be a string';
            if (why) err(`${qp}.value`, why);
          }
        });
    }
  };
  const identifiable = (o: unknown, p: string, modelType: string): o is Record<string, unknown> => {
    if (!isObj(o)) return err(p, `must be an object (a ${modelType})`), false;
    if (o.modelType !== modelType) err(`${p}.modelType`, `must be "${modelType}"`);
    if (str(o.id, `${p}.id`, 2000)) {
      const before = ids.get(o.id);
      if (before) err(`${p}.id`, `"${o.id}" is also the id of ${before}: ids must be unique`);
      else ids.set(o.id, p);
    }
    referable(o, p, 'optional');
    return true;
  };
  const valueOf = (o: Record<string, unknown>, key: string, type: unknown, p: string) => {
    if (o[key] === undefined) return;
    if (typeof o[key] !== 'string') return err(`${p}.${key}`, 'must be a string');
    if (typeof type === 'string' && XSD.has(type)) {
      const why = lexical(type, o[key] as string);
      if (why) err(`${p}.${key}`, why);
    }
  };
  const valueType = (o: Record<string, unknown>, key: string, p: string, required = true) => {
    if (o[key] === undefined && !required) return;
    if (typeof o[key] !== 'string' || !XSD.has(o[key] as string)) err(`${p}.${key}`, `must be an XSD type name such as "xs:string", "xs:double" or "xs:int", not ${JSON.stringify(o[key])}`);
  };

  const elements = (v: unknown, p: string, inList: boolean, depth: number) => {
    if (v === undefined) return;
    if (!Array.isArray(v)) return err(p, 'must be a list of submodel elements');
    const seen = new Set<string>();
    v.forEach((el, i) => {
      element(el, `${p}[${i}]`, inList, depth);
      if (!inList && isObj(el) && typeof el.idShort === 'string') {
        if (seen.has(el.idShort)) err(`${p}[${i}].idShort`, `"${el.idShort}" is used twice here: idShorts must be unique among siblings (AASd-022)`);
        seen.add(el.idShort);
      }
    });
  };
  const element = (el: unknown, p: string, inList: boolean, depth: number) => {
    if (!isObj(el)) return err(p, 'must be a submodel element object');
    if (depth > 64) return err(p, 'is nested more than 64 levels deep');
    if (typeof el.modelType !== 'string' || !ELEMENT_TYPES.has(el.modelType)) return err(`${p}.modelType`, `must be a submodel element type (Property, Range, SubmodelElementCollection, SubmodelElementList…), not ${JSON.stringify(el.modelType)}`);
    referable(el, p, inList ? 'forbidden' : 'required');
    switch (el.modelType) {
      case 'Property':
        valueType(el, 'valueType', p);
        valueOf(el, 'value', el.valueType, p);
        if (el.valueId !== undefined) reference(el.valueId, `${p}.valueId`);
        break;
      case 'Range':
        valueType(el, 'valueType', p);
        valueOf(el, 'min', el.valueType, p);
        valueOf(el, 'max', el.valueType, p);
        break;
      case 'MultiLanguageProperty':
        langs(el.value, `${p}.value`, 2000);
        break;
      case 'File':
      case 'Blob':
        str(el.contentType, `${p}.contentType`, 128);
        break;
      case 'ReferenceElement':
        if (el.value !== undefined) reference(el.value, `${p}.value`);
        break;
      case 'SubmodelElementCollection':
        elements(el.value, `${p}.value`, false, depth + 1);
        break;
      case 'SubmodelElementList': {
        const t = el.typeValueListElement;
        if (typeof t !== 'string' || !LIST_ITEM_TYPES.has(t)) err(`${p}.typeValueListElement`, `must name a submodel element type, not ${JSON.stringify(t)}`);
        if ((t === 'Property' || t === 'Range') && el.valueTypeListElement === undefined) err(`${p}.valueTypeListElement`, `is required when the list holds ${t} elements (AASd-109)`);
        valueType(el, 'valueTypeListElement', p, false);
        if (el.semanticIdListElement !== undefined) reference(el.semanticIdListElement, `${p}.semanticIdListElement`);
        if (el.orderRelevant !== undefined && typeof el.orderRelevant !== 'boolean') err(`${p}.orderRelevant`, 'must be true or false');
        elements(el.value, `${p}.value`, true, depth + 1);
        if (Array.isArray(el.value))
          el.value.forEach((c, i) => {
            if (!isObj(c)) return;
            const q = `${p}.value[${i}]`;
            if (typeof t === 'string' && ELEMENT_TYPES.has(t) && c.modelType !== t) err(`${q}.modelType`, `must be "${t}", the list's typeValueListElement (AASd-108)`);
            if (el.valueTypeListElement !== undefined && c.valueType !== undefined && c.valueType !== el.valueTypeListElement) err(`${q}.valueType`, `must be "${el.valueTypeListElement}", the list's valueTypeListElement (AASd-109)`);
            const ls = (el.semanticIdListElement as AasReference | undefined)?.keys?.[0]?.value;
            const cs = (c.semanticId as AasReference | undefined)?.keys?.[0]?.value;
            if (ls !== undefined && cs !== undefined && ls !== cs) err(`${q}.semanticId`, `must be the list's semanticIdListElement "${ls}" (AASd-107)`);
          });
        break;
      }
      case 'Entity':
        if (el.entityType !== 'CoManagedEntity' && el.entityType !== 'SelfManagedEntity') err(`${p}.entityType`, 'must be "CoManagedEntity" or "SelfManagedEntity"');
        elements(el.statements, `${p}.statements`, false, depth + 1);
        break;
      case 'RelationshipElement':
      case 'AnnotatedRelationshipElement':
        reference(el.first, `${p}.first`);
        reference(el.second, `${p}.second`);
        break;
      default:
        break;
    }
  };

  const listOf = (key: string): unknown[] => {
    const v = env[key];
    if (v === undefined) return [];
    if (!Array.isArray(v)) return err(`$.${key}`, 'must be a list'), [];
    return v;
  };
  listOf('assetAdministrationShells').forEach((s, i) => {
    const p = `$.assetAdministrationShells[${i}]`;
    if (!identifiable(s, p, 'AssetAdministrationShell')) return;
    const a = s.assetInformation;
    if (!isObj(a)) err(`${p}.assetInformation`, 'is required: { assetKind, globalAssetId }');
    else {
      if (!['Type', 'Instance', 'NotApplicable'].includes(a.assetKind as string)) err(`${p}.assetInformation.assetKind`, 'must be "Type", "Instance" or "NotApplicable"');
      const hasGlobal = str(a.globalAssetId, `${p}.assetInformation.globalAssetId`, 2000, false);
      if (!hasGlobal && !(Array.isArray(a.specificAssetIds) && a.specificAssetIds.length)) err(`${p}.assetInformation`, 'needs a globalAssetId or specificAssetIds (AASd-131)');
    }
    if (s.submodels !== undefined) {
      if (!Array.isArray(s.submodels)) err(`${p}.submodels`, 'must be a list of references');
      else
        s.submodels.forEach((r, j) => {
          const q = `${p}.submodels[${j}]`;
          reference(r, q);
          if (isObj(r) && r.type !== 'ModelReference') err(`${q}.type`, 'a shell refers to its submodels with a ModelReference');
          const keys = isObj(r) && Array.isArray(r.keys) ? r.keys : [];
          if (keys.length && (keys[keys.length - 1] as Record<string, unknown>)?.type !== 'Submodel') err(`${q}.keys`, 'the last key must be of type "Submodel"');
        });
    }
  });
  listOf('submodels').forEach((s, i) => {
    const p = `$.submodels[${i}]`;
    if (!identifiable(s, p, 'Submodel')) return;
    if (s.kind !== undefined && s.kind !== 'Template' && s.kind !== 'Instance') err(`${p}.kind`, 'must be "Template" or "Instance"');
    elements(s.submodelElements, `${p}.submodelElements`, false, 0);
  });
  listOf('conceptDescriptions').forEach((c, i) => {
    const p = `$.conceptDescriptions[${i}]`;
    if (!identifiable(c, p, 'ConceptDescription')) return;
    if (c.embeddedDataSpecifications === undefined) return;
    if (!Array.isArray(c.embeddedDataSpecifications) || !c.embeddedDataSpecifications.length) return err(`${p}.embeddedDataSpecifications`, 'must be a non-empty list');
    c.embeddedDataSpecifications.forEach((d, j) => {
      const q = `${p}.embeddedDataSpecifications[${j}]`;
      if (!isObj(d)) return err(q, 'must be { dataSpecification, dataSpecificationContent }');
      reference(d.dataSpecification, `${q}.dataSpecification`);
      const content = d.dataSpecificationContent;
      if (!isObj(content)) return err(`${q}.dataSpecificationContent`, 'is required');
      if (content.modelType !== 'DataSpecificationIec61360') return;
      const cp = `${q}.dataSpecificationContent`;
      langs(content.preferredName, `${cp}.preferredName`, 255);
      if (content.preferredName === undefined) err(`${cp}.preferredName`, 'is required');
      else if (Array.isArray(content.preferredName) && !content.preferredName.some((l) => isObj(l) && typeof l.language === 'string' && /^en(-|$)/i.test(l.language)))
        err(`${cp}.preferredName`, 'needs a name in English (AASd-076)');
      if (content.dataType !== undefined && !IEC_TYPES.has(content.dataType as string)) err(`${cp}.dataType`, `must be an IEC 61360 data type (REAL_MEASURE, INTEGER_COUNT, STRING…), not ${JSON.stringify(content.dataType)}`);
      if (content.unit !== undefined) str(content.unit, `${cp}.unit`, 255);
      langs(content.definition, `${cp}.definition`, 1023);
    });
  });
  // AAS 3.0 strings allow no control character other than tab, newline and carriage return, and no lone surrogate.
  const walk = (v: unknown, p: string): void => {
    if (typeof v === 'string') {
      if (NOT_AAS_TEXT.test(v)) err(p, 'has a character AAS 3.0 does not allow in a string (a control character other than tab, newline and carriage return, a lone surrogate, U+FFFE or U+FFFF)');
    } else if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${p}[${i}]`));
    else if (isObj(v)) for (const [k, x] of Object.entries(v)) walk(x, `${p}.${k}`);
  };
  walk(env, '$');
  return issues;
}

/** A character AAS 3.0 does not allow in a string (its JSON schema's string pattern), as in XML 1.0. */
const NOT_AAS_TEXT = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

/** Every string in a JSON value with the characters AAS cannot carry replaced by U+FFFD. */
function aasText<T>(v: T): T {
  if (typeof v === 'string') return (NOT_AAS_TEXT.test(v) ? v.replace(new RegExp(NOT_AAS_TEXT.source, 'g'), '\ufffd') : v) as T;
  if (Array.isArray(v)) return v.map(aasText) as T;
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, aasText(x)])) as T;
  return v;
}
