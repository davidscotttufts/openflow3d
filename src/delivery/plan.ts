// A delivery load plan: pallets of mixed cases, the stops they go to, and
// where each pallet stands in the trailer. Plain data, as a bin-packing tool
// could write it; `validateLoadPlan` checks it and names the path of each
// problem, `loadPlanFromCsv` reads the flat one-row-per-case form.
import { editDistance } from '../core/keys.js';
import { type VehicleSpec, vehicleIssues } from './balance.js';
import { type DeliveryRound, roundIssues } from './round.js';
import { DELIVERY_SUPPORT_TOLERANCE, DELIVERY_TOLERANCE, caseBox, footprintOverlap, type Box } from './geometry.js';

export { DELIVERY_SUPPORT_TOLERANCE, DELIVERY_TOLERANCE };

/**
 * A pallet: its footprint and the most a load on it may rise.
 * Distances are metres. On the pallet, x runs along `size[0]` (its length),
 * y along `size[1]` (its width) and z up from the deck (z = 0).
 */
export interface PalletSpec {
  id: string;
  /** Footprint [length, width], metres. */
  size: [number, number];
  /** Highest point a case may reach above the deck, metres. */
  maxHeight: number;
  /** Temperature zone, such as "ambient", "chilled" or "frozen". When given, the pallet must stand in the trailer compartment of that id. */
  compartment?: string;
}

/** A case on a pallet. */
export interface CaseSpec {
  id: string;
  /** [length, width, height], metres, before `rotated`. */
  size: [number, number, number];
  /** The case's lowest corner on its pallet [x, y, z], metres (z = 0 is the deck). */
  position: [number, number, number];
  /** Turned 90° about the vertical: its length runs along the pallet's y. Default false. */
  rotated?: boolean;
  /** The pallet's id. */
  pallet: string;
  /** The order the case belongs to. */
  order: string;
  /** The stop the order is delivered at (an id in `stops`). */
  stop: string;
  /** Mass, kg. Optional; used for the hand-truck limit of the time model and by `checkStacking`. */
  weight?: number;
  /** Most kilograms that may rest on this case (see `checkStacking`). Optional; no limit when left out. */
  maxLoad?: number;
  /** This side up: the case may not be laid on its side. Recorded and checked to be true or false; the plan only turns cases about the vertical, which keeps them upright. */
  keepUpright?: boolean;
  /** Nothing may rest on this case (see `checkStacking`). Default false. */
  noStackOnTop?: boolean;
}

/** A temperature compartment and the pallets on its floor. */
export interface CompartmentSpec {
  id: string;
  /**
   * Floor rows, front (the trailer's nose) to back (the door). Each row lists
   * its pallets side by side, lane 0 first; `null` is an empty place.
   */
  rows: (string | null)[][];
}

/** The trailer: its compartments, front (nose) to back (door). */
export interface TrailerSpec {
  compartments: CompartmentSpec[];
}

/** A multi-stop delivery load plan. */
export interface LoadPlan {
  version?: 1;
  name?: string;
  /** Stop ids in delivery order: the first stop is served first. */
  stops: string[];
  pallets: PalletSpec[];
  cases: CaseSpec[];
  trailer: TrailerSpec;
  /** Optional: the truck, for the weight and balance check (see `checkBalance`). */
  vehicle?: VehicleSpec;
  /** Optional: the round's timing, windows, duty limits and rates (see `DeliveryRound`). */
  round?: DeliveryRound;
}

/** A problem in a load plan. */
export interface LoadPlanIssue {
  /** Where the problem is, like "cases[12].position". */
  path: string;
  message: string;
}

/** Options for checking a load plan. */
export interface LoadPlanOptions {
  /**
   * Slack in metres for touching faces: cases may interpenetrate, overhang
   * the pallet or float by up to this much. Default 0.001 (1 mm).
   */
  tolerance?: number;
  /**
   * Largest gap in metres between a case's base and the highest case top
   * under its footprint (or the deck) that still holds it up. Layer-built
   * pallets leave gaps where a layer sits on its tallest case. Separate from
   * `tolerance`. Default 0.005 (5 mm).
   */
  supportTolerance?: number;
}

/** The plan is not valid; `issues` lists every problem. */
export class LoadPlanError extends Error {
  constructor(readonly issues: LoadPlanIssue[]) {
    super(`Invalid load plan:\n${issues.map((i) => `  ${i.path}: ${i.message}`).join('\n')}`);
    this.name = 'LoadPlanError';
  }
}

/** Sizes the checks will take (the overlap checks are quadratic per pallet). */
export const LOAD_PLAN_LIMITS = { maxCases: 200_000, maxCasesPerPallet: 5_000, maxPallets: 2_000, maxStops: 2_000, maxSize: 100 };

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isId = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
const q = (s: string) => JSON.stringify(s);

/** " (did you mean "x"?)" for a close match among `options`, else "". */
function suggest(word: string, options: Iterable<string>): string {
  let best = '';
  let bestD = Infinity;
  for (const o of options) {
    const d = editDistance(word.toLowerCase(), o.toLowerCase());
    if (d < bestD) [bestD, best] = [d, o];
  }
  return best && bestD <= Math.max(1, Math.floor(word.length / 3)) ? ` (did you mean ${q(best)}?)` : '';
}

/** The tolerance to use: a finite number ≥ 0, else a RangeError. */
export function toleranceOf(opts: LoadPlanOptions | undefined): number {
  const t = opts?.tolerance ?? DELIVERY_TOLERANCE;
  if (!(isNum(t) && t >= 0 && t < 0.5)) throw new RangeError(`tolerance: must be a number of metres from 0 to 0.5, got ${String(t)}`);
  return t;
}

/** The support tolerance to use: a finite number ≥ 0, else a RangeError. */
export function supportToleranceOf(opts: LoadPlanOptions | undefined): number {
  const t = opts?.supportTolerance ?? DELIVERY_SUPPORT_TOLERANCE;
  if (!(isNum(t) && t >= 0 && t < 0.5)) throw new RangeError(`supportTolerance: must be a number of metres from 0 to 0.5, got ${String(t)}`);
  return t;
}

/**
 * Every problem in a load plan, each with its path. Checks the shape of each
 * field; duplicate ids; unknown stops, pallets and compartments; cases that
 * overlap, stick out of their pallet (footprint or `maxHeight`) or float
 * (the highest case top under them, or the deck, more than
 * `supportTolerance` below their base); and that every case is unloaded
 * exactly once: a stop listed twice, or a pallet with no place in the
 * trailer (or placed twice), is an error. An empty list means the plan is valid.
 */
export function validateLoadPlan(input: unknown, opts?: LoadPlanOptions): LoadPlanIssue[] {
  const tol = toleranceOf(opts);
  const support = supportToleranceOf(opts);
  const issues: LoadPlanIssue[] = [];
  const add = (path: string, message: string) => issues.push({ path, message });
  if (!isObj(input)) return [{ path: '', message: 'a load plan must be an object { stops, pallets, cases, trailer }' }];
  const known = new Set(['version', 'name', 'stops', 'pallets', 'cases', 'trailer', 'vehicle', 'round']);
  for (const k of Object.keys(input)) if (!known.has(k)) add(k, `unknown field${suggest(k, known)}`);
  if (input.version !== undefined && input.version !== 1) add('version', `must be 1, got ${JSON.stringify(input.version)}`);
  if (input.name !== undefined && typeof input.name !== 'string') add('name', 'must be a string');
  const vehicleIssue = (i: string) => {
    const p = i.slice(0, i.indexOf(':'));
    add(p === 'vehicle' ? p : `vehicle.${p}`, i.slice(i.indexOf(':') + 2));
  };
  if (input.vehicle !== undefined) vehicleIssues(input.vehicle).forEach(vehicleIssue);

  // Stops.
  const stops = new Map<string, number>();
  if (!Array.isArray(input.stops) || !input.stops.length) add('stops', 'must be a non-empty list of stop ids, in delivery order');
  else if (input.stops.length > LOAD_PLAN_LIMITS.maxStops) add('stops', `at most ${LOAD_PLAN_LIMITS.maxStops} stops, got ${input.stops.length}`);
  else
    input.stops.forEach((s, i) => {
      if (!isId(s)) add(`stops[${i}]`, 'must be a non-empty string');
      else if (stops.has(s)) add(`stops[${i}]`, `${q(s)} is listed twice (also stops[${stops.get(s)}]); its cases would be unloaded twice`);
      else stops.set(s, i);
    });

  // Pallets.
  const pallets = new Map<string, { index: number; spec: PalletSpec }>();
  const palletOk = (p: Obj, path: string): boolean => {
    let ok = true;
    for (const k of Object.keys(p)) if (!['id', 'size', 'maxHeight', 'compartment'].includes(k)) (add(`${path}.${k}`, `unknown field${suggest(k, ['id', 'size', 'maxHeight', 'compartment'])}`), (ok = false));
    const s = p.size;
    if (!(Array.isArray(s) && s.length === 2 && s.every((v) => isNum(v) && v > 0 && v <= LOAD_PLAN_LIMITS.maxSize))) (add(`${path}.size`, `must be [length, width] in metres, each > 0 and at most ${LOAD_PLAN_LIMITS.maxSize}`), (ok = false));
    if (!(isNum(p.maxHeight) && p.maxHeight > 0 && p.maxHeight <= LOAD_PLAN_LIMITS.maxSize)) (add(`${path}.maxHeight`, `must be a height in metres, > 0 and at most ${LOAD_PLAN_LIMITS.maxSize}`), (ok = false));
    if (p.compartment !== undefined && !isId(p.compartment)) (add(`${path}.compartment`, 'must be a non-empty string'), (ok = false));
    return ok;
  };
  if (!Array.isArray(input.pallets) || !input.pallets.length) add('pallets', 'must be a non-empty list of pallets { id, size, maxHeight, compartment? }');
  else if (input.pallets.length > LOAD_PLAN_LIMITS.maxPallets) add('pallets', `at most ${LOAD_PLAN_LIMITS.maxPallets} pallets, got ${input.pallets.length}`);
  else
    input.pallets.forEach((p, i) => {
      const path = `pallets[${i}]`;
      if (!isObj(p)) return add(path, 'must be an object { id, size, maxHeight, compartment? }');
      if (!isId(p.id)) return add(`${path}.id`, 'must be a non-empty string');
      if (pallets.has(p.id)) return add(`${path}.id`, `duplicate pallet id ${q(p.id)} (also pallets[${pallets.get(p.id)!.index}])`);
      if (palletOk(p, path)) pallets.set(p.id, { index: i, spec: p as unknown as PalletSpec });
      else pallets.set(p.id, { index: i, spec: null as unknown as PalletSpec }); // known id, unusable shape
    });

  // Trailer.
  const placed = new Map<string, string>(); // pallet → path of its place
  if (!isObj(input.trailer)) add('trailer', 'must be an object { compartments: [{ id, rows }] }, front (nose) to back (door)');
  else {
    for (const k of Object.keys(input.trailer)) if (k !== 'compartments') add(`trailer.${k}`, 'unknown field');
    const comps = input.trailer.compartments;
    if (!Array.isArray(comps) || !comps.length) add('trailer.compartments', 'must be a non-empty list of compartments { id, rows }, front (nose) to back (door)');
    else {
      const compIds = new Map<string, number>();
      comps.forEach((c, ci) => {
        const cp = `trailer.compartments[${ci}]`;
        if (!isObj(c)) return add(cp, 'must be an object { id, rows }');
        for (const k of Object.keys(c)) if (k !== 'id' && k !== 'rows') add(`${cp}.${k}`, 'unknown field');
        if (!isId(c.id)) add(`${cp}.id`, 'must be a non-empty string');
        else if (compIds.has(c.id)) add(`${cp}.id`, `duplicate compartment id ${q(c.id)} (also trailer.compartments[${compIds.get(c.id)}])`);
        else compIds.set(c.id, ci);
        if (!Array.isArray(c.rows)) return add(`${cp}.rows`, 'must be a list of rows, front to back; each row a list of pallet ids (or null), lane 0 first');
        c.rows.forEach((row, ri) => {
          const rp = `${cp}.rows[${ri}]`;
          if (!Array.isArray(row)) return add(rp, 'must be a list of pallet ids (or null for an empty place), lane 0 first');
          row.forEach((id, li) => {
            const lp = `${rp}[${li}]`;
            if (id === null) return;
            if (!isId(id)) return add(lp, 'must be a pallet id or null');
            const p = pallets.get(id);
            if (!p) return add(lp, `unknown pallet ${q(id)}${suggest(id, pallets.keys())}`);
            if (placed.has(id)) return add(lp, `pallet ${q(id)} is placed twice (also ${placed.get(id)}); its cases would be unloaded twice`);
            placed.set(id, lp);
            const want = p.spec?.compartment;
            if (want !== undefined && isId(c.id) && want !== c.id) add(lp, `pallet ${q(id)} is for compartment ${q(want)}, not ${q(c.id)}`);
          });
        });
      });
      for (const [id, p] of pallets) {
        const want = p.spec?.compartment;
        if (want !== undefined && !compIds.has(want)) add(`pallets[${p.index}].compartment`, `no trailer compartment ${q(want)}${suggest(want, compIds.keys())}`);
      }
      for (const [id, p] of pallets) if (!placed.has(id)) add(`pallets[${p.index}]`, `pallet ${q(id)} has no place in the trailer; its cases would never be unloaded`);
    }
  }

  // Cases.
  const caseIds = new Map<string, number>();
  const byPallet = new Map<string, { index: number; box: Box }[]>();
  if (!Array.isArray(input.cases) || !input.cases.length) add('cases', 'must be a non-empty list of cases { id, size, position, pallet, order, stop, rotated? }');
  else if (input.cases.length > LOAD_PLAN_LIMITS.maxCases) add('cases', `at most ${LOAD_PLAN_LIMITS.maxCases} cases, got ${input.cases.length}`);
  else {
    const fields = ['id', 'size', 'position', 'rotated', 'pallet', 'order', 'stop', 'weight', 'maxLoad', 'keepUpright', 'noStackOnTop'];
    input.cases.forEach((c, i) => {
      const path = `cases[${i}]`;
      if (!isObj(c)) return add(path, 'must be an object { id, size, position, pallet, order, stop, rotated? }');
      let ok = true;
      const bad = (field: string, message: string) => (add(`${path}.${field}`, message), (ok = false));
      for (const k of Object.keys(c)) if (!fields.includes(k)) bad(k, `unknown field${suggest(k, fields)}`);
      if (!isId(c.id)) bad('id', 'must be a non-empty string');
      else if (caseIds.has(c.id)) bad('id', `duplicate case id ${q(c.id)} (also cases[${caseIds.get(c.id)}])`);
      else caseIds.set(c.id, i);
      if (!(Array.isArray(c.size) && c.size.length === 3 && c.size.every((v) => isNum(v) && v > 0 && v <= LOAD_PLAN_LIMITS.maxSize))) bad('size', `must be [length, width, height] in metres, each > 0 and at most ${LOAD_PLAN_LIMITS.maxSize}`);
      if (!(Array.isArray(c.position) && c.position.length === 3 && c.position.every((v) => isNum(v) && Math.abs(v) <= LOAD_PLAN_LIMITS.maxSize))) bad('position', 'must be [x, y, z] in metres on the pallet (z = 0 is the deck)');
      if (c.rotated !== undefined && typeof c.rotated !== 'boolean') bad('rotated', 'must be true or false');
      if (c.weight !== undefined && !(isNum(c.weight) && c.weight >= 0 && c.weight <= 10_000)) bad('weight', 'must be a mass in kg, from 0 to 10000');
      if (c.maxLoad !== undefined && !(isNum(c.maxLoad) && c.maxLoad >= 0 && c.maxLoad <= 100_000)) bad('maxLoad', 'must be a mass in kg, from 0 to 100000');
      if (c.keepUpright !== undefined && typeof c.keepUpright !== 'boolean') bad('keepUpright', 'must be true or false');
      if (c.noStackOnTop !== undefined && typeof c.noStackOnTop !== 'boolean') bad('noStackOnTop', 'must be true or false');
      if (!isId(c.order)) bad('order', 'must be a non-empty string (the order id)');
      if (!isId(c.stop)) bad('stop', 'must be a non-empty string');
      else if (stops.size && !stops.has(c.stop)) bad('stop', `unknown stop ${q(c.stop)}${suggest(c.stop, stops.keys())}; the case would never be unloaded`);
      if (!isId(c.pallet)) return bad('pallet', 'must be a non-empty string');
      const p = pallets.get(c.pallet);
      if (!p) return bad('pallet', `unknown pallet ${q(c.pallet)}${suggest(c.pallet, pallets.keys())}`);
      if (!ok || !p.spec) return;
      const box = caseBox(c as unknown as CaseSpec);
      const [L, W] = p.spec.size;
      if (box.x0 < -tol || box.y0 < -tol || box.x1 > L + tol || box.y1 > W + tol)
        add(`${path}.position`, `the case (x ${fmt(box.x0)}–${fmt(box.x1)}, y ${fmt(box.y0)}–${fmt(box.y1)}) is outside pallet ${q(c.pallet)} (${fmt(L)} × ${fmt(W)} m)`);
      if (box.z0 < -tol) add(`${path}.position`, `z ${fmt(box.z0)} is below the pallet deck (z = 0)`);
      if (box.z1 > p.spec.maxHeight + tol) add(`${path}.position`, `the case's top (${fmt(box.z1)} m) is above pallet ${q(c.pallet)}'s maxHeight ${fmt(p.spec.maxHeight)} m`);
      const list = byPallet.get(c.pallet) ?? [];
      list.push({ index: i, box });
      byPallet.set(c.pallet, list);
    });
    for (const [pid, list] of byPallet) {
      if (list.length > LOAD_PLAN_LIMITS.maxCasesPerPallet) {
        add(`pallets[${pallets.get(pid)!.index}]`, `at most ${LOAD_PLAN_LIMITS.maxCasesPerPallet} cases on one pallet, got ${list.length}`);
        continue;
      }
      // Overlaps: boxes that share more than the tolerance in all three directions.
      const sorted = [...list].sort((a, b) => a.box.x0 - b.box.x0 || a.index - b.index);
      for (let a = 0; a < sorted.length; a++) {
        const A = sorted[a]!;
        for (let b = a + 1; b < sorted.length; b++) {
          const B = sorted[b]!;
          if (B.box.x0 >= A.box.x1 - tol) break;
          if (footprintOverlap(A.box, B.box, tol) > 0 && Math.min(A.box.z1, B.box.z1) - Math.max(A.box.z0, B.box.z0) > tol) {
            const [first, second] = A.index < B.index ? [A, B] : [B, A];
            add(`cases[${second.index}].position`, `case ${q(String((input.cases as Obj[])[second.index]!.id))} overlaps case ${q(String((input.cases as Obj[])[first.index]!.id))} (cases[${first.index}]) on pallet ${q(pid)}`);
          }
        }
      }
      // Support: the highest top under the footprint (the deck at 0, or a case
      // top not above the base) is at most `support` below the base.
      for (const A of list) {
        let top = 0;
        for (const B of list) if (B !== A && B.box.z1 <= A.box.z0 + tol && B.box.z1 > top && footprintOverlap(A.box, B.box, tol) > 0) top = B.box.z1;
        if (A.box.z0 - top > support)
          add(`cases[${A.index}].position`, `case ${q(String((input.cases as Obj[])[A.index]!.id))} floats: its base at z ${fmt(A.box.z0)} is ${fmt(A.box.z0 - top)} m above the highest support under it (${top ? `z ${fmt(top)}` : 'the deck'}), more than supportTolerance ${fmt(support)} m, on pallet ${q(pid)}`);
      }
    }
  }
  // The round, against the plan's stops.
  if (input.round !== undefined)
    for (const i of roundIssues(input.round, Array.isArray(input.stops) && input.stops.every(isId) ? { stops: input.stops as string[] } : undefined)) {
      const p = i.slice(0, i.indexOf(':'));
      add(p === 'round' ? p : `round.${p}`, i.slice(i.indexOf(':') + 2));
    }
  // The plan's rows on the vehicle's floor, once the rest is sound.
  if (input.vehicle !== undefined && !issues.length) vehicleIssues(input.vehicle, input as unknown as LoadPlan).forEach(vehicleIssue);
  return issues;
}

const fmt = (v: number) => String(Math.round(v * 1000) / 1000);

/** The plan, checked: throws a `LoadPlanError` listing every problem. */
export function assertLoadPlan(input: unknown, opts?: LoadPlanOptions): LoadPlan {
  const issues = validateLoadPlan(input, opts);
  if (issues.length) throw new LoadPlanError(issues);
  return input as LoadPlan;
}

/**
 * The columns of the flat CSV form, one row per case. A header row names
 * them, in any order; names are case-insensitive. Required: case, order,
 * stop, stop_seq, pallet, pallet_length, pallet_width, pallet_max_height,
 * length, width, height, x, y, z. Optional: rotated, weight, max_load,
 * keep_upright, no_stack_on_top, compartment, row, lane.
 */
export const LOAD_PLAN_CSV_COLUMNS = {
  case: 'case id (unique)',
  order: 'order id',
  stop: 'stop id',
  stop_seq: 'the stop’s place in the delivery sequence, 1 = first; the same for every row of a stop',
  pallet: 'pallet id',
  pallet_length: 'pallet length, m (the same on every row of a pallet)',
  pallet_width: 'pallet width, m',
  pallet_max_height: 'highest point a case may reach above the deck, m',
  length: 'case length, m',
  width: 'case width, m',
  height: 'case height, m',
  x: 'case position along the pallet length, m (its lowest corner)',
  y: 'case position along the pallet width, m',
  z: 'case position above the deck, m',
  rotated: 'optional: 1/true when the case is turned 90° about the vertical (default 0)',
  weight: 'optional: the case’s mass, kg',
  max_load: 'optional: most kg that may rest on the case',
  keep_upright: 'optional: 1/true when the case must stay this side up (default 0)',
  no_stack_on_top: 'optional: 1/true when nothing may rest on the case (default 0)',
  compartment: 'optional: the pallet’s temperature compartment (default "main")',
  row: 'optional: the pallet’s floor row, 1 = the trailer’s nose, counted over the whole trailer',
  lane: 'optional: the pallet’s lane in its row, 1 = first (with row; default 1)',
} as const;

const REQUIRED = ['case', 'order', 'stop', 'stop_seq', 'pallet', 'pallet_length', 'pallet_width', 'pallet_max_height', 'length', 'width', 'height', 'x', 'y', 'z'];

/** Rows of a CSV text (RFC 4180: quoted fields, "" inside quotes, CRLF or LF). */
function csvRows(text: string): { line: number; cells: string[] }[] {
  const rows: { line: number; cells: string[] }[] = [];
  let cells: string[] = [];
  let cell = '';
  let quoted = false;
  let line = 1;
  let start = 1;
  let any = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') (cell += '"'), i++;
      else if (ch === '"') quoted = false;
      else {
        if (ch === '\n') line++;
        cell += ch;
      }
    } else if (ch === '"' && cell === '') (quoted = true), (any = true);
    else if (ch === ',') cells.push(cell), (cell = ''), (any = true);
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      cells.push(cell);
      if (any || cell.trim() !== '') rows.push({ line: start, cells });
      cells = [];
      cell = '';
      any = false;
      start = ++line;
    } else (cell += ch), (any = true);
  }
  if (quoted) throw new Error(`CSV line ${start}: a quoted field is not closed`);
  cells.push(cell);
  if (any || cell.trim() !== '') rows.push({ line: start, cells });
  return rows;
}

/**
 * A load plan from the flat CSV form: one row per case, with its pallet's
 * size, its stop's place in the sequence and (optionally) the pallet's place
 * in the trailer repeated on each row. See `LOAD_PLAN_CSV_COLUMNS`. Throws
 * on a missing column, a bad number or rows that disagree about a pallet or
 * stop, naming the line. The result is not yet validated: pass it to
 * `validateLoadPlan` (case `cases[i]` is data row i + 1, on line i + 2).
 * Without row and lane, pallets stand one per row in the order they first
 * appear, compartments in the order they first appear.
 */
export function loadPlanFromCsv(text: string, name?: string): LoadPlan {
  if (typeof text !== 'string') throw new TypeError('loadPlanFromCsv: give the CSV text');
  const rows = csvRows(text.replace(/^﻿/, ''));
  if (!rows.length) throw new Error('CSV: empty; the first row must name the columns');
  const header = rows[0]!.cells.map((h) => h.trim().toLowerCase());
  const col = new Map<string, number>();
  header.forEach((h, i) => {
    if (!(h in LOAD_PLAN_CSV_COLUMNS)) throw new Error(`CSV line 1: unknown column ${q(h)}${suggest(h, Object.keys(LOAD_PLAN_CSV_COLUMNS))}; the columns are ${Object.keys(LOAD_PLAN_CSV_COLUMNS).join(', ')}`);
    if (col.has(h)) throw new Error(`CSV line 1: column ${q(h)} is given twice`);
    col.set(h, i);
  });
  const missing = REQUIRED.filter((c) => !col.has(c));
  if (missing.length) throw new Error(`CSV line 1: missing column${missing.length > 1 ? 's' : ''} ${missing.join(', ')}`);
  if (col.has('lane') && !col.has('row')) throw new Error('CSV line 1: a lane column needs a row column');
  const placedByRow = col.has('row');

  const stopSeq = new Map<string, number>();
  const seqStop = new Map<number, string>();
  const pallets = new Map<string, PalletSpec & { line: number; row?: number; lane?: number }>();
  const cases: CaseSpec[] = [];
  for (const { line, cells } of rows.slice(1)) {
    if (cells.length !== header.length) throw new Error(`CSV line ${line}: ${cells.length} fields, but the header has ${header.length}`);
    const get = (c: string) => (col.has(c) ? cells[col.get(c)!]!.trim() : '');
    const str = (c: string) => {
      const v = get(c);
      if (!v) throw new Error(`CSV line ${line}, column ${c}: empty`);
      return v;
    };
    const num = (c: string) => {
      const v = get(c);
      const n = Number(v);
      if (v === '' || !Number.isFinite(n)) throw new Error(`CSV line ${line}, column ${c}: ${q(v)} is not a number`);
      return n;
    };
    const whole = (c: string) => {
      const n = num(c);
      if (!Number.isInteger(n) || n < 1) throw new Error(`CSV line ${line}, column ${c}: must be a whole number ≥ 1, got ${n}`);
      return n;
    };
    const stop = str('stop');
    const seq = whole('stop_seq');
    if (stopSeq.has(stop) && stopSeq.get(stop) !== seq) throw new Error(`CSV line ${line}: stop ${q(stop)} has stop_seq ${seq} here and ${stopSeq.get(stop)} on an earlier row`);
    if (seqStop.has(seq) && seqStop.get(seq) !== stop) throw new Error(`CSV line ${line}: stop_seq ${seq} is stop ${q(seqStop.get(seq)!)} on an earlier row, not ${q(stop)}`);
    stopSeq.set(stop, seq);
    seqStop.set(seq, stop);
    const pid = str('pallet');
    const p = { id: pid, size: [num('pallet_length'), num('pallet_width')] as [number, number], maxHeight: num('pallet_max_height'), compartment: get('compartment') || 'main', line, row: placedByRow ? whole('row') : undefined, lane: placedByRow ? (col.has('lane') ? whole('lane') : 1) : undefined };
    const had = pallets.get(pid);
    if (!had) pallets.set(pid, p);
    else
      for (const [k, a, b] of [['pallet_length', had.size[0], p.size[0]], ['pallet_width', had.size[1], p.size[1]], ['pallet_max_height', had.maxHeight, p.maxHeight], ['compartment', had.compartment, p.compartment], ['row', had.row, p.row], ['lane', had.lane, p.lane]] as const)
        if (a !== b) throw new Error(`CSV line ${line}: pallet ${q(pid)} has ${k} ${b} here but ${a} on line ${had.line}`);
    const flag = (k: string) => {
      const v = get(k).toLowerCase();
      if (!['', '0', '1', 'true', 'false'].includes(v)) throw new Error(`CSV line ${line}, column ${k}: ${q(v)} is not 0, 1, true or false`);
      return v === '1' || v === 'true';
    };
    const rot = get('rotated').toLowerCase();
    if (!['', '0', '1', 'true', 'false'].includes(rot)) throw new Error(`CSV line ${line}, column rotated: ${q(rot)} is not 0, 1, true or false`);
    const c: CaseSpec = { id: str('case'), size: [num('length'), num('width'), num('height')], position: [num('x'), num('y'), num('z')], pallet: pid, order: str('order'), stop };
    if (rot === '1' || rot === 'true') c.rotated = true;
    if (get('weight') !== '') c.weight = num('weight');
    if (get('max_load') !== '') c.maxLoad = num('max_load');
    if (flag('keep_upright')) c.keepUpright = true;
    if (flag('no_stack_on_top')) c.noStackOnTop = true;
    cases.push(c);
  }
  if (!cases.length) throw new Error('CSV: no data rows after the header');

  const compartments = new Map<string, (string | null)[][]>();
  if (!placedByRow) {
    for (const p of pallets.values()) {
      const rowsOf = compartments.get(p.compartment!) ?? [];
      rowsOf.push([p.id]);
      compartments.set(p.compartment!, rowsOf);
    }
  } else {
    // Rows count over the whole trailer; each compartment takes its rows, in order.
    const rowComp = new Map<number, string>();
    const at = new Map<string, string>();
    for (const p of pallets.values()) {
      const key = `${p.row}/${p.lane}`;
      if (at.has(key)) throw new Error(`CSV line ${p.line}: pallet ${q(p.id)} is at row ${p.row}, lane ${p.lane}, where pallet ${q(at.get(key)!)} already is`);
      at.set(key, p.id);
      if (rowComp.has(p.row!) && rowComp.get(p.row!) !== p.compartment) throw new Error(`CSV line ${p.line}: row ${p.row} holds compartments ${q(rowComp.get(p.row!)!)} and ${q(p.compartment!)}; a row is in one compartment`);
      rowComp.set(p.row!, p.compartment!);
    }
    const order = [...rowComp.keys()].sort((a, b) => a - b);
    let last: string | undefined;
    for (const r of order) {
      const comp = rowComp.get(r)!;
      if (comp !== last && compartments.has(comp)) throw new Error(`CSV: compartment ${q(comp)} is split by another (row ${r}); a compartment's rows must be together`);
      last = comp;
      const width = Math.max(...[...pallets.values()].filter((p) => p.row === r).map((p) => p.lane!));
      const row: (string | null)[] = Array.from({ length: width }, (_, i) => at.get(`${r}/${i + 1}`) ?? null);
      const rowsOf = compartments.get(comp) ?? [];
      rowsOf.push(row);
      compartments.set(comp, rowsOf);
    }
  }
  const plan: LoadPlan = {
    version: 1,
    stops: [...stopSeq.keys()].sort((a, b) => stopSeq.get(a)! - stopSeq.get(b)!),
    pallets: [...pallets.values()].map((p) => ({ id: p.id, size: p.size, maxHeight: p.maxHeight, compartment: p.compartment })),
    cases,
    trailer: { compartments: [...compartments].map(([id, rows]) => ({ id, rows })) },
  };
  if (name !== undefined) plan.name = name;
  return plan;
}
