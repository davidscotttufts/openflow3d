// The facility capacity file: a capacity curve as rows that a network-planning
// tool reads, in JSON (schema/capacity-curve-v1.json) and CSV, and back.
import { csvRows } from '../data/csv.js';
import type { CapacityCurveResult, CurveMetadata, CurvePoint } from './curve.js';
import { capacityCurveJsonSchema, schemaIssues } from './schema.js';

/** One staffing option at one volume, flat. Missing figures are null. */
export interface CapacityRow {
  option: string;
  staffing: string;
  shift: string | null;
  headcount: number;
  volume: number;
  throughput: number;
  throughputLow: number | null;
  throughputHigh: number | null;
  serviceLevel: number;
  serviceLevelLow: number | null;
  serviceLevelHigh: number | null;
  leadTimeMean: number | null;
  leadTimeP95: number | null;
  bindingResource: string | null;
  bindingUtilisation: number;
  labourHoursPerHour: number;
  labourCostPerHour: number | null;
  fixedCostPerHour: number | null;
  costPerHour: number | null;
  costPerUnit: number | null;
  costPerUnitLow: number | null;
  costPerUnitHigh: number | null;
  keepsUp: boolean;
  meetsService: boolean;
  feasible: boolean;
  envelope: boolean;
  knee: number | null;
  optionBinding: string | null;
}

/** In (volumeFrom, volumeTo], staff as `option`: cost per unit runs linearly from costPerUnitFrom to costPerUnitTo. */
export interface CapacityBand {
  volumeFrom: number;
  volumeTo: number;
  option: string;
  headcount: number;
  throughputTo: number;
  costPerUnitFrom: number | null;
  costPerUnitTo: number | null;
  labourHoursPerHour: number;
}

/** A facility capacity file (`capacityCurve: 1`). */
export interface CapacityCurveFile {
  $schema?: string;
  capacityCurve: 1;
  metadata: CurveMetadata;
  rows: CapacityRow[];
  bands: CapacityBand[];
}

const FIELDS = Object.keys(capacityCurveJsonSchema.properties.rows.items.properties) as (keyof CapacityRow)[];
const snake = (k: string) => k.replace(/[A-Z0-9]+/g, (m) => `_${m.toLowerCase()}`);
const fin = (x: number) => (Number.isFinite(x) ? x : null);

/** The rows of a curve, envelope marked. */
export function curveRows(curve: CapacityCurveResult): CapacityRow[] {
  const best = new Set(curve.byVolume.flatMap((b) => (b.option === null ? [] : [`${b.option}\u0000${b.volume}`])));
  const opt = new Map(curve.options.map((o) => [o.option, o]));
  return curve.points.map((p: CurvePoint) => ({
    option: p.option,
    staffing: Object.entries(p.people).map(([k, v]) => `${k}=${v}`).join(','),
    shift: p.shift,
    headcount: p.headcount,
    volume: p.volume,
    throughput: fin(p.throughput.mean) ?? 0,
    throughputLow: fin(p.throughput.low),
    throughputHigh: fin(p.throughput.high),
    serviceLevel: fin(p.serviceLevel.mean) ?? 0,
    serviceLevelLow: fin(p.serviceLevel.low),
    serviceLevelHigh: fin(p.serviceLevel.high),
    leadTimeMean: fin(p.leadTime.mean),
    leadTimeP95: fin(p.leadTimeP95.mean),
    bindingResource: p.binding,
    bindingUtilisation: p.bindingUtilisation,
    labourHoursPerHour: p.labourHoursPerHour,
    labourCostPerHour: p.cost ? p.cost.labourPerHour : null,
    fixedCostPerHour: p.cost ? p.cost.fixedPerHour : null,
    costPerHour: p.cost ? p.cost.perHour : null,
    costPerUnit: p.cost ? fin(p.cost.perUnit.mean) : null,
    costPerUnitLow: p.cost ? fin(p.cost.perUnit.low) : null,
    costPerUnitHigh: p.cost ? fin(p.cost.perUnit.high) : null,
    keepsUp: p.keepsUp,
    meetsService: p.meetsService,
    feasible: p.feasible,
    envelope: best.has(`${p.option}\u0000${p.volume}`),
    knee: opt.get(p.option)?.knee ?? null,
    optionBinding: opt.get(p.option)?.binding ?? null,
  }));
}

/** The bands of the envelope rows: one per volume that some option can serve, from the volume before it. */
export function curveBands(rows: readonly CapacityRow[]): CapacityBand[] {
  const env = rows.filter((r) => r.envelope).sort((a, b) => a.volume - b.volume);
  return env.map((r, i) => ({
    volumeFrom: i ? env[i - 1]!.volume : 0,
    volumeTo: r.volume,
    option: r.option,
    headcount: r.headcount,
    throughputTo: r.throughput,
    // At the start of the band, the same option's cost per unit at the volume below, if it was tried there.
    costPerUnitFrom: i ? (rows.find((x) => x.option === r.option && x.volume === env[i - 1]!.volume)?.costPerUnit ?? r.costPerUnit) : r.costPerUnit,
    costPerUnitTo: r.costPerUnit,
    labourHoursPerHour: r.labourHoursPerHour,
  }));
}

/** A curve as a facility capacity file (JSON-ready). */
export function capacityCurveFile(curve: CapacityCurveResult): CapacityCurveFile {
  const rows = curveRows(curve);
  return { capacityCurve: 1, metadata: curve.metadata, rows, bands: curveBands(rows) };
}

/** A facility capacity file as JSON text. */
export function capacityCurveJson(curve: CapacityCurveResult | CapacityCurveFile): string {
  const file = 'capacityCurve' in curve ? curve : capacityCurveFile(curve);
  return `${JSON.stringify(file, null, 2)}\n`;
}

const cell = (v: unknown): string => {
  if (v === null || v === undefined) return '';
  const s = typeof v === 'string' ? v : String(v);
  return /[",\n\r#]/.test(s) || s !== s.trim() ? `"${s.replace(/"/g, '""')}"` : s;
};

/**
 * A facility capacity file as CSV: lines starting "#" give the metadata (one
 * key a line, its value as JSON), then a header of snake_case names and one
 * row per staffing option and volume. Most tools can skip the "#" lines
 * (pandas `comment="#"`); `metadata: false` leaves them out.
 */
export function capacityCurveCsv(curve: CapacityCurveResult | CapacityCurveFile, opts: { metadata?: boolean } = {}): string {
  const file = 'capacityCurve' in curve ? curve : capacityCurveFile(curve);
  const lines: string[] = [];
  if (opts.metadata !== false) {
    lines.push('# capacity_curve: 1');
    for (const [k, v] of Object.entries(file.metadata)) lines.push(`# ${snake(k)}: ${JSON.stringify(v)}`);
  }
  lines.push(FIELDS.map(snake).join(','));
  for (const r of file.rows) lines.push(FIELDS.map((f) => cell(r[f])).join(','));
  return `${lines.join('\n')}\n`;
}

/** A facility capacity file that is not right, with every problem and its place. */
export class CapacityCurveError extends Error {
  constructor(readonly issues: string[]) {
    super(`readCapacityCurve: ${issues.slice(0, 8).join('; ')}${issues.length > 8 ? `; and ${issues.length - 8} more` : ''}`);
    this.name = 'CapacityCurveError';
  }
}

const camel = (s: string) => s.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase());
const NUMERIC = new Set<string>(FIELDS.filter((f) => {
  const t = (capacityCurveJsonSchema.properties.rows.items.properties as Record<string, { type?: unknown }>)[f]!.type;
  return t === 'number' || t === 'integer' || (Array.isArray(t) && t.includes('number'));
}));
const BOOLEAN = new Set<string>(['keepsUp', 'meetsService', 'feasible', 'envelope']);

/**
 * Read a facility capacity file back, from its JSON (text or object) or its
 * CSV, and check it against schema/capacity-curve-v1.json. A CSV without
 * metadata lines can't be read: the metadata says what the figures mean.
 * Throws a `CapacityCurveError` listing every problem.
 */
export function readCapacityCurve(input: string | object): CapacityCurveFile {
  let doc: unknown = input;
  if (typeof input === 'string') {
    const t = input.replace(/^﻿/, '').trim();
    if (t.startsWith('{')) {
      try {
        doc = JSON.parse(t);
      } catch (e) {
        throw new CapacityCurveError([`not valid JSON (${(e as Error).message})`]);
      }
    } else doc = fromCsv(t);
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new CapacityCurveError(['must be a facility capacity file: { capacityCurve: 1, metadata, rows, bands }, or its CSV']);
  const issues = schemaIssues(capacityCurveJsonSchema as never, doc);
  if (issues.length) throw new CapacityCurveError(issues);
  return doc as CapacityCurveFile;
}

function fromCsv(text: string): CapacityCurveFile {
  const lines = text.split(/\r?\n/);
  const meta: Record<string, unknown> = {};
  let version: unknown;
  const issues: string[] = [];
  let i = 0;
  for (; i < lines.length && (lines[i]!.startsWith('#') || !lines[i]!.trim()); i++) {
    // The value is the rest of the line, its leading space trimmed; a line break in it is no metadata line.
    // (One pattern, \s*(.*)$, took time growing with the square of the spaces before a stray line break.)
    const m = /^#\s*([a-z0-9_]+):([\s\S]*)$/.exec(lines[i]!);
    const value = m?.[2]!.trimStart();
    if (!m || /[\n\r\u2028\u2029]/.test(value!)) continue;
    let v: unknown;
    try {
      v = JSON.parse(value!);
    } catch {
      issues.push(`line ${i + 1}: the value of ${m[1]} is not JSON`);
      continue;
    }
    if (m[1] === 'capacity_curve') version = v;
    else meta[camel(m[1]!)] = v;
  }
  if (version === undefined) throw new CapacityCurveError(['the CSV has no "# capacity_curve: 1" line: write it with its metadata (capacityCurveCsv without metadata: false)']);
  const body = lines.slice(i).join('\n');
  const [head, ...rest] = csvRows(body, ',', 'readCapacityCurve');
  if (!head) throw new CapacityCurveError(['the CSV has no header row']);
  const cols = head.cells.map((h) => camel(h.trim()));
  for (const f of FIELDS) if (!cols.includes(f)) issues.push(`no ${snake(f)} column`);
  for (const c of cols) if (!(FIELDS as string[]).includes(c)) issues.push(`unknown column ${snake(c)}`);
  const rows = rest.map((r) => {
    const o: Record<string, unknown> = {};
    cols.forEach((c, j) => {
      const s = r.cells[j] ?? '';
      const line = r.line + i;
      if (BOOLEAN.has(c)) {
        if (s !== 'true' && s !== 'false') issues.push(`line ${line}: ${snake(c)} must be true or false, not "${s}"`);
        o[c] = s === 'true';
      } else if (NUMERIC.has(c)) {
        if (s === '') o[c] = null;
        else {
          const v = Number(s);
          if (!Number.isFinite(v)) issues.push(`line ${line}: ${snake(c)} must be a number, not "${s}"`);
          o[c] = v;
        }
      } else o[c] = s === '' && c !== 'option' && c !== 'staffing' ? null : s;
    });
    return o as unknown as CapacityRow;
  });
  if (issues.length) throw new CapacityCurveError(issues);
  return { capacityCurve: version as 1, metadata: meta as unknown as CurveMetadata, rows, bands: curveBands(rows) };
}
