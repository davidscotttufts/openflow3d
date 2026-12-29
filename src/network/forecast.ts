// Demand forecasts read back from a network-planning tool: periods with a
// volume (and a mix by load kind), turned into the site's arrival rates, and
// the least staffing per period that meets service, from a capacity curve.
import { assertKnownKeys } from '../core/keys.js';
import { csvRows, delimiterOf } from '../data/csv.js';
import type { OperationsSpec } from '../operations/spec.js';
import { scenarioDigest } from '../scenario/fingerprint.js';
import type { ScenarioSpec } from '../scenario/spec.js';
import { type CapacityCurveOptions, type CapacityCurveResult, type CurveSite, capacityCurve, siteOf } from './curve.js';
import { demandGenerators, scaleGenerators, volumeFactors } from './demand.js';
import { type CapacityCurveFile, type CapacityRow, capacityCurveFile } from './format.js';

/** One period of a forecast. */
export interface ForecastPeriod {
  /** Its name, as the file gives it: "2027-W03", "Mon", "1". */
  period: string;
  /** Units (orders or loads) in the period. */
  volume: number;
  /** Operating hours in the period. */
  hours: number;
  /** Shares of the volume by load kind or demand id, adding up to 1; absent for the site's own mix. */
  mix?: Record<string, number>;
}

export interface DemandForecast {
  periods: ForecastPeriod[];
}

export interface ReadForecastOptions {
  /** Operating hours of a period with no hours of its own. */
  hours?: number;
}

/** A forecast that can't be read, with every problem and its line or path. */
export class ForecastError extends Error {
  constructor(readonly issues: string[]) {
    super(`readDemandForecast: ${issues.slice(0, 8).join('; ')}${issues.length > 8 ? `; and ${issues.length - 8} more` : ''}`);
    this.name = 'ForecastError';
  }
}

const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
const PERIOD = ['period', 'date', 'week', 'day', 'month', 'bucket', 'name'];
const VOLUME = ['volume', 'units', 'quantity', 'qty', 'orders', 'loads', 'demand', 'forecast'];
const HOURS = ['hours', 'operatinghours', 'openhours'];
const isNum = (s: string) => /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/.test(s);

/**
 * Read a demand forecast from CSV or JSON. CSV: a header with a period column
 * (period, date, week, day…), a volume column (volume, units, orders…), an
 * optional hours column, and optional mix columns named "mix:<kind>" (shares,
 * or counts that are made into shares). JSON: `{ periods: [{ period, volume,
 * hours?, mix? }] }` or the list alone. Throws a `ForecastError` listing every
 * problem with its line.
 */
export function readDemandForecast(input: string | object, opts: ReadForecastOptions = {}): DemandForecast {
  assertKnownKeys(opts, ['hours'], 'readDemandForecast');
  if (opts.hours !== undefined && !(typeof opts.hours === 'number' && Number.isFinite(opts.hours) && opts.hours > 0 && opts.hours <= 24 * 366))
    throw new Error(`readDemandForecast: hours must be the operating hours of a period (> 0), not ${String(opts.hours)}`);
  if (typeof input === 'string') {
    const t = input.replace(/^﻿/, '').trim();
    if (!t) throw new ForecastError(['the forecast is empty']);
    if (t.startsWith('{') || t.startsWith('[')) {
      let doc: unknown;
      try {
        doc = JSON.parse(t);
      } catch (e) {
        throw new ForecastError([`not valid JSON (${(e as Error).message})`]);
      }
      return fromJson(doc, opts);
    }
    return fromCsv(t, opts);
  }
  return fromJson(input, opts);
}

function fromJson(doc: unknown, opts: ReadForecastOptions): DemandForecast {
  const list = Array.isArray(doc) ? doc : doc && typeof doc === 'object' ? (doc as { periods?: unknown }).periods : undefined;
  if (!Array.isArray(list)) throw new ForecastError(['must be { periods: [{ period, volume, hours?, mix? }] } or that list']);
  if (!Array.isArray(doc)) for (const k of Object.keys(doc as object)) if (k !== 'periods' && k !== '$schema' && k !== 'name' && k !== 'unit') throw new ForecastError([`unknown key "${k}" (known: periods, name, unit)`]);
  const issues: string[] = [];
  const periods = list.map((p, i) => {
    const at = `periods[${i}]`;
    if (!p || typeof p !== 'object' || Array.isArray(p)) {
      issues.push(`${at}: must be { period, volume, hours?, mix? }`);
      return undefined;
    }
    for (const k of Object.keys(p)) if (!['period', 'volume', 'hours', 'mix'].includes(k)) issues.push(`${at}: unknown key "${k}" (known: period, volume, hours, mix)`);
    const o = p as Record<string, unknown>;
    return checkPeriod(at, typeof o.period === 'number' ? String(o.period) : o.period, o.volume, o.hours, o.mix, opts, issues);
  });
  return finish(periods, issues);
}

function fromCsv(text: string, opts: ReadForecastOptions): DemandForecast {
  let rows: { cells: string[]; line: number }[];
  try {
    rows = csvRows(text, delimiterOf(text), 'readDemandForecast');
  } catch (e) {
    throw new ForecastError([(e as Error).message.replace(/^readDemandForecast: /, '')]);
  }
  const [head, ...body] = rows;
  const heads = head!.cells.map((h) => h.trim());
  const find = (names: string[]) => {
    for (const n of names) {
      const i = heads.findIndex((h) => plain(h) === n);
      if (i >= 0) return i;
    }
    return -1;
  };
  const pi = find(PERIOD);
  const vi = find(VOLUME);
  const hi = find(HOURS);
  const issues: string[] = [];
  if (pi < 0) issues.push(`no period column (one of ${PERIOD.join(', ')}); it has ${heads.join(', ')}`);
  if (vi < 0) issues.push(`no volume column (one of ${VOLUME.join(', ')}); it has ${heads.join(', ')}`);
  const mixCols = heads.flatMap((h, i) => (/^mix[:_ ]/i.test(h) ? [{ i, key: h.replace(/^mix[:_ ]\s*/i, '').trim() }] : []));
  for (const m of mixCols) if (!m.key) issues.push(`a mix column has no kind after "mix:"`);
  for (const [i, h] of heads.entries()) if (h && i !== pi && i !== vi && i !== hi && !mixCols.some((m) => m.i === i)) issues.push(`unknown column "${h}" (period, volume, hours and mix:<kind> are read)`);
  if (issues.length) throw new ForecastError(issues);
  if (!body.length) throw new ForecastError(['the forecast has a header but no periods']);
  const periods = body.map((r) => {
    const at = `line ${r.line}`;
    const get = (i: number) => (r.cells[i] ?? '').trim();
    const num = (s: string, what: string): number | undefined => {
      if (s === '') return undefined;
      if (!isNum(s.replace(/,/g, ''))) {
        issues.push(`${at}: ${what} "${s}" is not a number`);
        return Number.NaN;
      }
      return Number(s.replace(/,/g, ''));
    };
    const volume = num(get(vi), 'volume');
    const hours = hi >= 0 ? num(get(hi), 'hours') : undefined;
    let mix: Record<string, number> | undefined;
    // A row with every mix cell empty has the site's own mix.
    if (mixCols.length && mixCols.some((m) => get(m.i) !== '')) {
      const counts = mixCols.map((m) => [m.key, num(get(m.i), `mix:${m.key}`) ?? 0] as const);
      const sum = counts.reduce((s, [, v]) => s + v, 0);
      // Whole numbers are counts, made into shares; anything else is shares, which must add up to 1, as in JSON.
      const shares = counts.some(([, v]) => Number.isFinite(v) && !Number.isInteger(v));
      if (counts.some(([k, v]) => v < 0 && (issues.push(`${at}: mix:${k} must be 0 or more, not ${v}`), true))) mix = undefined;
      else if (shares && Number.isFinite(sum) && Math.abs(sum - 1) > 1e-6) issues.push(`${at}: the mix shares add up to ${+sum.toFixed(6)}, not 1 (whole numbers are read as counts and made into shares; fractions must add up to 1)`);
      else if (sum > 0) mix = Object.fromEntries(counts.map(([k, v]) => [k, v / sum]));
      else if (counts.every(([, v]) => Number.isFinite(v))) issues.push(`${at}: the mix columns add up to 0`);
    }
    return checkPeriod(at, get(pi), volume, hours, mix, opts, issues);
  });
  return finish(periods, issues);
}

function checkPeriod(at: string, period: unknown, volume: unknown, hours: unknown, mix: unknown, opts: ReadForecastOptions, issues: string[]): ForecastPeriod | undefined {
  const before = issues.length;
  if (typeof period !== 'string' || !period.trim()) issues.push(`${at}: the period has no name`);
  if (volume === undefined) issues.push(`${at}: the volume is missing`);
  else if (!(typeof volume === 'number' && Number.isFinite(volume) && volume >= 0)) {
    if (!(typeof volume === 'number' && Number.isNaN(volume))) issues.push(`${at}: the volume must be a number ≥ 0, not ${JSON.stringify(volume)}`);
  }
  const h = hours ?? opts.hours;
  if (h === undefined) issues.push(`${at}: no operating hours: give an hours column, or readDemandForecast(text, { hours })`);
  else if (!(typeof h === 'number' && Number.isFinite(h) && h > 0 && h <= 24 * 366)) {
    if (!(typeof h === 'number' && Number.isNaN(h))) issues.push(`${at}: hours must be a number > 0, not ${JSON.stringify(h)}`);
  }
  if (mix !== undefined) {
    if (!mix || typeof mix !== 'object' || Array.isArray(mix)) issues.push(`${at}: mix must be { kind: share }`);
    else {
      const e = Object.entries(mix as Record<string, unknown>);
      if (!e.length) issues.push(`${at}: mix is empty`);
      for (const [k, v] of e) if (!(typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1)) issues.push(`${at}: mix "${k}" must be a share from 0 to 1, not ${JSON.stringify(v)}`);
      const sum = e.reduce((s, [, v]) => s + (typeof v === 'number' ? v : 0), 0);
      if (e.length && Math.abs(sum - 1) > 1e-6) issues.push(`${at}: the mix shares add up to ${sum}, not 1`);
    }
  }
  if (issues.length > before) return undefined;
  return { period: (period as string).trim(), volume: volume as number, hours: h as number, ...(mix !== undefined && { mix: { ...(mix as Record<string, number>) } }) };
}

function finish(periods: (ForecastPeriod | undefined)[], issues: string[]): DemandForecast {
  if (!periods.length) issues.push('the forecast has no periods');
  const seen = new Set<string>();
  periods.forEach((p) => {
    if (!p) return;
    if (seen.has(p.period)) issues.push(`period "${p.period}" is given twice`);
    seen.add(p.period);
  });
  if (issues.length) throw new ForecastError(issues);
  return { periods: periods as ForecastPeriod[] };
}

/** Units per hour of a period. */
export const perHour = (p: ForecastPeriod): number => p.volume / p.hours;

/**
 * The site with its arrivals set to one period of a forecast: each demand
 * generator's rate (or a source's interval) is scaled so that together they
 * offer the period's volume per operating hour, shared by its mix (or the
 * site's own). A daily rate profile keeps its shape. `demand` limits which
 * generators are set, as in `capacityCurve`.
 */
export function forecastArrivals(site: CurveSite, period: ForecastPeriod, opts: { demand?: string[]; warmup?: number; duration?: number } = {}): { scenario: ScenarioSpec; operations: OperationsSpec | undefined } {
  const who = 'forecastArrivals';
  assertKnownKeys(opts, ['demand', 'warmup', 'duration'], who);
  const { scenario, operations } = siteOf(site, who);
  const all = demandGenerators(scenario, operations, opts.warmup ?? 0, opts.duration ?? scenario.duration ?? 3600);
  for (const id of opts.demand ?? []) if (!all.some((g) => g.id === id)) throw new Error(`${who}: demand "${id}" is no demand generator (they are: ${all.map((g) => g.id).join(', ') || 'none'})`);
  const gens = all.filter((g) => !opts.demand || opts.demand.includes(g.id));
  if (!gens.length || !gens.every((g) => g.baseline > 0)) throw new Error(`${who}: the site has no demand to set (a source with a rate or interval, or orders with a rate, that offers some)`);
  return scaleGenerators(scenario, operations, gens, volumeFactors(gens, perHour(period), period.mix, `${who}: period "${period.period}"`));
}

/** The plan for one period. */
export interface PeriodPlan {
  period: string;
  volume: number;
  hours: number;
  /** Units per hour: volume ÷ hours. */
  perHour: number;
  /** The volume of the curve this was judged at: the lowest tried at or above perHour; null past the curve. */
  curveVolume: number | null;
  /** The option chosen, or null when none is feasible there. */
  option: string | null;
  headcount: number | null;
  staffing: string | null;
  shift: string | null;
  /** At curveVolume, for that option. */
  serviceLevel: number | null;
  throughput: number | null;
  costPerUnit: number | null;
  /** Paid hours of the staffed people over the period, and their cost with the fixed cost (null without cost inputs). */
  labourHours: number | null;
  cost: number | null;
  /** Why there is no option, or what to keep in mind. */
  note?: string;
}

export interface PlanCapacityOptions extends Partial<Omit<CapacityCurveOptions, 'volumes'>> {
  /** A curve made already (from `capacityCurve`, or read with `readCapacityCurve`). Else one is run with the other options, at the forecast's volumes. */
  curve?: CapacityCurveResult | CapacityCurveFile;
  /**
   * Use a `curve` made from another scenario or operations file than `site`
   * (its `metadata.scenarioDigest` or `operationsDigest` differs), for
   * example after a small edit that changes nothing the curve measures. The
   * plan then lists the difference in `warnings`. Default false: such a curve
   * is refused, since its figures are another site's.
   */
  allowMismatch?: boolean;
}

export interface CapacityPlan {
  periods: PeriodPlan[];
  /** The curve the plan used, as a file. */
  curve: CapacityCurveFile;
  /** With `allowMismatch`: how the curve's scenario or operations differ from the site's. Absent when they match. */
  warnings?: string[];
}

/**
 * How a curve's recorded digests differ from the site's, in sentences: empty
 * when the curve was made from this scenario and operations file.
 */
function curveMismatch(file: CapacityCurveFile, scenario: ScenarioSpec, operations: OperationsSpec | undefined): string[] {
  const m = file.metadata;
  const out: string[] = [];
  const short = (d: string | null) => (d === null ? 'none' : `${d.slice(0, 12)}…`);
  const sd = scenarioDigest(scenario);
  if (m.scenarioDigest !== sd) out.push(`the curve was made from another scenario (digest ${short(m.scenarioDigest)}${m.name ? `, "${m.name}"` : ''}) than this one (${short(sd)}${scenario.name ? `, "${scenario.name}"` : ''})`);
  const od = operations === undefined ? null : scenarioDigest(operations);
  if (m.operationsDigest !== od)
    out.push(
      m.operationsDigest === null
        ? `the curve was made without an operations file, and this site has one (${short(od)})`
        : od === null
          ? `the curve was made with an operations file (${short(m.operationsDigest)}), and this site has none`
          : `the curve was made with another operations file (digest ${short(m.operationsDigest)}) than this one (${short(od)})`,
    );
  return out;
}

/**
 * For each period of a forecast, the least staffing that meets the service
 * level, from a capacity curve: the option with the fewest people (then the
 * lowest cost per unit) that is feasible (keeps up and meets service) at the
 * lowest volume of the curve at or above the period's volume per hour. Judging
 * at the volume above is on the safe side; a period past the highest volume of
 * the curve gets no option. Without `curve`, one is run at the forecast's
 * volumes with the other options (staffing and targetTime are then needed).
 */
export async function planCapacity(site: CurveSite, forecast: DemandForecast, opts: PlanCapacityOptions = {}): Promise<CapacityPlan> {
  const who = 'planCapacity';
  if (!forecast || !Array.isArray(forecast.periods) || !forecast.periods.length) throw new TypeError(`${who}: forecast must be what readDemandForecast gives: { periods: [...] }`);
  const { curve: given, allowMismatch, ...rest } = opts;
  if (allowMismatch !== undefined && typeof allowMismatch !== 'boolean') throw new TypeError(`${who}: allowMismatch must be true or false, not ${JSON.stringify(allowMismatch)}`);
  let file: CapacityCurveFile;
  let warnings: string[] = [];
  if (given !== undefined) {
    if (Object.keys(rest).some((k) => rest[k as keyof typeof rest] !== undefined)) throw new Error(`${who}: give a curve, or the options to make one (${Object.keys(rest).join(', ')}), not both`);
    file = 'capacityCurve' in given ? given : capacityCurveFile(given);
    const { scenario, operations } = siteOf(site, who);
    warnings = curveMismatch(file, scenario, operations);
    if (warnings.length && !allowMismatch) throw new Error(`${who}: ${warnings.join('; ')}. Its figures are for that site: make the curve again from this one, or pass allowMismatch: true to use it anyway`);
  } else {
    if (allowMismatch !== undefined) throw new Error(`${who}: allowMismatch is for a curve given as curve; without one the curve is made from this site`);
    if (rest.staffing === undefined || rest.targetTime === undefined) throw new Error(`${who}: give a curve, or staffing and targetTime to make one`);
    const volumes = [...new Set(forecast.periods.map(perHour).filter((v) => v > 0))].sort((a, b) => a - b);
    if (!volumes.length) throw new Error(`${who}: every period has a volume of 0; there is nothing to plan`);
    // One mix in every period: make the curve with it.
    const mixes = new Set(forecast.periods.map((p) => (p.mix ? JSON.stringify(sortKeys(p.mix)) : '')));
    const mix = rest.mix ?? (mixes.size === 1 && forecast.periods[0]!.mix ? forecast.periods[0]!.mix : undefined);
    file = capacityCurveFile(await capacityCurve(site, { ...(rest as Omit<CapacityCurveOptions, 'volumes'>), volumes, ...(mix && { mix }) }));
  }
  const rows = file.rows;
  const volumes = [...new Set(rows.map((r) => r.volume))].sort((a, b) => a - b);
  const siteMix = file.metadata.mix;
  const periods = forecast.periods.map((p): PeriodPlan => {
    const v = perHour(p);
    const base = { period: p.period, volume: p.volume, hours: p.hours, perHour: v };
    const none = { option: null, headcount: null, staffing: null, shift: null, serviceLevel: null, throughput: null, costPerUnit: null, labourHours: null, cost: null };
    if (v === 0) return { ...base, curveVolume: null, ...none, headcount: 0, labourHours: 0, cost: 0, note: 'no volume: nobody is needed' };
    const at = volumes.find((x) => x >= v - 1e-9);
    if (at === undefined) return { ...base, curveVolume: null, ...none, note: `past the curve: ${v.toFixed(1)} per hour is more than its highest volume (${volumes[volumes.length - 1]})` };
    const ok = rows.filter((r) => r.volume === at && r.feasible);
    let best: CapacityRow | undefined;
    for (const r of ok) if (!best || r.headcount < best.headcount || (r.headcount === best.headcount && (r.costPerUnit ?? 0) < (best.costPerUnit ?? 0))) best = r;
    const mixNote = p.mix && JSON.stringify(sortKeys(p.mix)) !== JSON.stringify(siteMix && sortKeys(siteMix)) ? 'the period\'s mix differs from the curve\'s: make a curve with that mix to be sure' : undefined;
    if (!best) return { ...base, curveVolume: at, ...none, note: `no staffing option tried keeps up and meets the service level at ${at} per hour${mixNote ? `; ${mixNote}` : ''}` };
    const labourHours = best.labourHoursPerHour * p.hours;
    return {
      ...base,
      curveVolume: at,
      option: best.option,
      headcount: best.headcount,
      staffing: best.staffing,
      shift: best.shift,
      serviceLevel: best.serviceLevel,
      throughput: best.throughput,
      costPerUnit: best.costPerUnit,
      labourHours,
      cost: best.costPerHour === null ? null : best.costPerHour * p.hours,
      ...(mixNote && { note: mixNote }),
    };
  });
  return { periods, curve: file, ...(warnings.length && { warnings }) };
}

const sortKeys = (o: Record<string, number>) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)));

/** A plan as CSV, one row per period. */
export function capacityPlanCsv(plan: CapacityPlan): string {
  const cols: (keyof PeriodPlan)[] = ['period', 'volume', 'hours', 'perHour', 'curveVolume', 'option', 'headcount', 'staffing', 'shift', 'serviceLevel', 'throughput', 'costPerUnit', 'labourHours', 'cost', 'note'];
  const cell = (v: unknown) => {
    if (v === null || v === undefined) return '';
    const s = String(v);
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return `${[cols.map((c) => c.replace(/[A-Z]/g, (m) => `_${m.toLowerCase()}`)).join(','), ...plan.periods.map((p) => cols.map((c) => cell(p[c])).join(','))].join('\n')}\n`;
}
