// Stacking rules for a load plan: how tall and how heavy a pallet may be,
// how much of each case's base must be held up, and how much weight may rest
// on a case. `checkStacking` reports every breach with its figures;
// `recheckStacking` works the same figures out again in a plainer way.
import { buildOrder, caseBox, footprintOverlap, restsOn, supportGraph, type Box } from './geometry.js';
import { type CaseSpec, type LoadPlan, type LoadPlanOptions, assertLoadPlan, supportToleranceOf, toleranceOf } from './plan.js';

/** Default least share of a case's base that must rest on cases below or on the deck (0.6). */
export const DEFAULT_SUPPORT_FRACTION = 0.6;

/** Limits for one pallet. Each is optional. */
export interface PalletStackingRule {
  /** Highest point a case may reach above the deck (z = 0), metres. Separate from the pallet's own `maxHeight`, which the plan check already enforces. */
  maxHeight?: number;
  /** Most kilograms of cases on the pallet (the cases' `weight`s only; the pallet's own mass is not counted). */
  maxWeight?: number;
  /** Least share of each case's base, 0 to 1, that must rest on cases below (within `supportTolerance`) or on the deck. Default 0.6; 0 checks only that something is under it. */
  supportFraction?: number;
}

/**
 * Stacking rules: limits for every pallet, `pallets` overriding them for
 * some, and the tolerances of the plan check (`tolerance`, `supportTolerance`).
 */
export interface StackingRules extends PalletStackingRule, LoadPlanOptions {
  /** Limits for single pallets, by pallet id; each field given replaces the plan-wide one. */
  pallets?: Record<string, PalletStackingRule>;
}

/**
 * What a finding is about:
 * - 'too-tall': the pallet's load is higher than `maxHeight`;
 * - 'too-heavy': its cases weigh more than `maxWeight`;
 * - 'overloaded': the weight resting on a case is more than its `maxLoad`;
 * - 'poorly-supported': less than `supportFraction` of a case's base is held up (or nothing at all is);
 * - 'on-no-stack': a case rests on a case marked `noStackOnTop`.
 */
export type StackingCode = 'too-tall' | 'too-heavy' | 'overloaded' | 'poorly-supported' | 'on-no-stack';

/** One breach of a stacking rule. */
export interface StackingFinding {
  code: StackingCode;
  pallet: string;
  /** The case, for the per-case codes. */
  case?: string;
  /** The measured figure: metres, kg or a share of the base. */
  value: number;
  /** The limit it breaks (0 for 'on-no-stack'). */
  limit: number;
  /** For 'on-no-stack': the no-stack cases it rests on. */
  on?: string[];
  message: string;
}

/** The figures of one case. */
export interface StackingCase {
  case: string;
  pallet: string;
  /** Its own `weight`, kg (0 if not given). */
  weight: number;
  /** Weight resting on it from the cases above, kg (see `checkStacking`). */
  load: number;
  /** Share of its base, 0 to 1, resting on cases below or on the deck. */
  support: number;
  /** The cases it rests on (none on the deck). */
  restsOn: string[];
}

/** The figures and findings of one pallet. */
export interface StackingPallet {
  pallet: string;
  cases: number;
  /** Top of its highest case above the deck, m. */
  height: number;
  /** Its cases' weights, kg. */
  weight: number;
  /** Cases without a `weight` (counted as 0). */
  unweighed: number;
  /** The limits that apply to it. */
  maxHeight?: number;
  maxWeight?: number;
  supportFraction: number;
  ok: boolean;
  findings: StackingFinding[];
}

/** The result of `checkStacking`: plain JSON. */
export interface StackingReport {
  ok: boolean;
  options: { tolerance: number; supportTolerance: number };
  /** Every finding, pallet by pallet in plan order: the pallet's own first, then its cases' in plan order. */
  findings: StackingFinding[];
  /** Findings by code. */
  counts: Record<StackingCode, number>;
  pallets: StackingPallet[];
  cases: StackingCase[];
}

const CODES: readonly StackingCode[] = ['too-tall', 'too-heavy', 'overloaded', 'poorly-supported', 'on-no-stack'];
const round = (v: number, d = 6) => Math.round(v * 10 ** d) / 10 ** d;
const fmt = (v: number) => String(Math.round(v * 1000) / 1000);
const pct = (v: number) => `${Math.round(v * 1000) / 10}%`;
const q = (s: string) => JSON.stringify(s);
/** A value for an error message: NaN and ±Infinity as themselves (JSON shows them as null). */
const show = (v: unknown): string => (typeof v === 'number' && !Number.isFinite(v) ? String(v) : JSON.stringify(v));
/** Slack for comparing kilograms and shares, so rounding never makes a finding. */
const EPS = 1e-9;

/**
 * Every problem in a set of stacking rules, as "path: message" lines.
 * Pallet ids must be in the plan.
 */
export function stackingRulesIssues(rules: unknown, plan?: Pick<LoadPlan, 'pallets'>): string[] {
  const out: string[] = [];
  if (!rules || typeof rules !== 'object' || Array.isArray(rules)) return ['rules: must be an object { maxHeight?, maxWeight?, supportFraction?, pallets? }'];
  const r = rules as Record<string, unknown>;
  const limit = (o: Record<string, unknown>, path: string, fields: readonly string[]) => {
    for (const k of Object.keys(o)) if (!fields.includes(k)) out.push(`${path}${k}: unknown field (the fields are ${fields.join(', ')})`);
    const num = (k: string, ok: (v: number) => boolean, what: string) => {
      const v = o[k];
      if (v !== undefined && !(typeof v === 'number' && Number.isFinite(v) && ok(v))) out.push(`${path}${k}: must be ${what}, got ${show(v)}`);
    };
    num('maxHeight', (v) => v > 0 && v <= 100, 'a height in metres, > 0 and at most 100');
    num('maxWeight', (v) => v >= 0, 'a mass in kg, ≥ 0');
    num('supportFraction', (v) => v >= 0 && v <= 1, 'a share from 0 to 1');
  };
  limit(r, '', ['maxHeight', 'maxWeight', 'supportFraction', 'pallets', 'tolerance', 'supportTolerance']);
  if (r.pallets !== undefined) {
    if (!r.pallets || typeof r.pallets !== 'object' || Array.isArray(r.pallets)) out.push('pallets: must be an object of pallet id → { maxHeight?, maxWeight?, supportFraction? }');
    else {
      const ids = plan ? new Set(plan.pallets.map((p) => p.id)) : null;
      for (const [id, p] of Object.entries(r.pallets as Record<string, unknown>)) {
        if (ids && !ids.has(id)) out.push(`pallets.${id}: no pallet ${q(id)} in the plan`);
        if (!p || typeof p !== 'object' || Array.isArray(p)) out.push(`pallets.${id}: must be an object { maxHeight?, maxWeight?, supportFraction? }`);
        else limit(p as Record<string, unknown>, `pallets.${id}.`, ['maxHeight', 'maxWeight', 'supportFraction']);
      }
    }
  }
  return out;
}

/** The limits for one pallet: its own over the plan-wide ones. */
function limitsOf(rules: StackingRules, pallet: string): { maxHeight?: number; maxWeight?: number; supportFraction: number } {
  const own = rules.pallets?.[pallet] ?? {};
  const out: { maxHeight?: number; maxWeight?: number; supportFraction: number } = { supportFraction: own.supportFraction ?? rules.supportFraction ?? DEFAULT_SUPPORT_FRACTION };
  const h = own.maxHeight ?? rules.maxHeight;
  const w = own.maxWeight ?? rules.maxWeight;
  if (h !== undefined) out.maxHeight = h;
  if (w !== undefined) out.maxWeight = w;
  return out;
}

/** The area of the union of rectangles, clipped to `base`, m² (slabs between the x edges, merged y intervals in each). */
function unionArea(base: Box, rects: readonly Box[]): number {
  const clip = rects
    .map((r) => ({ x0: Math.max(r.x0, base.x0), x1: Math.min(r.x1, base.x1), y0: Math.max(r.y0, base.y0), y1: Math.min(r.y1, base.y1) }))
    .filter((r) => r.x1 > r.x0 && r.y1 > r.y0);
  const xs = [...new Set(clip.flatMap((r) => [r.x0, r.x1]))].sort((a, b) => a - b);
  let area = 0;
  for (let k = 0; k + 1 < xs.length; k++) {
    const a = xs[k]!;
    const b = xs[k + 1]!;
    const ys = clip.filter((r) => r.x0 <= a && r.x1 >= b).map((r) => [r.y0, r.y1] as const).sort((p, s) => p[0] - s[0]);
    let len = 0;
    let lo = -Infinity;
    let hi = -Infinity;
    for (const [y0, y1] of ys) {
      if (y0 > hi) (len += hi - lo > 0 ? hi - lo : 0), (lo = y0), (hi = y1);
      else hi = Math.max(hi, y1);
    }
    if (hi - lo > 0) len += hi - lo;
    area += (b - a) * len;
  }
  return area;
}

/** Figures and findings for one pallet's cases. Assumes a valid plan. */
function palletStacking(pallet: string, cases: readonly CaseSpec[], limits: ReturnType<typeof limitsOf>, tol: number, sup: number): { pallet: StackingPallet; cases: StackingCase[] } {
  const boxes = cases.map(caseBox);
  const { above, below } = supportGraph(boxes, tol, sup);
  const n = cases.length;
  const weight = cases.map((c) => c.weight ?? 0);
  const load = new Array<number>(n).fill(0);
  const support = new Array<number>(n).fill(0);
  // Each case passes its weight and the load on it down to what it rests on,
  // shared in proportion to the contact areas; the deck takes the rest of the
  // base of a case standing on it. Top down: each case after everything on it.
  const order = buildOrder(cases, tol, sup).reverse();
  for (const i of order) {
    const b = boxes[i]!;
    const base = (b.x1 - b.x0) * (b.y1 - b.y0);
    const contacts = below[i]!.map((j) => footprintOverlap(b, boxes[j]!, tol));
    const onCases = contacts.reduce((s, a) => s + a, 0);
    const onDeck = b.z0 <= sup;
    const deck = onDeck ? Math.max(0, base - onCases) : 0;
    const total = onCases + deck;
    support[i] = onDeck ? 1 : Math.min(1, unionArea(b, below[i]!.map((j) => boxes[j]!)) / base);
    const force = weight[i]! + load[i]!;
    if (total > 0) below[i]!.forEach((j, k) => (load[j]! += (force * contacts[k]!) / total));
  }
  const out: StackingCase[] = cases.map((c, i) => ({ case: c.id, pallet, weight: weight[i]!, load: round(load[i]!), support: round(support[i]!), restsOn: below[i]!.map((j) => cases[j]!.id) }));
  const findings: StackingFinding[] = [];
  const height = round(boxes.reduce((m, b) => Math.max(m, b.z1), 0));
  const total = round(weight.reduce((s, w) => s + w, 0));
  if (limits.maxHeight !== undefined && height > limits.maxHeight + tol)
    findings.push({ code: 'too-tall', pallet, value: height, limit: limits.maxHeight, message: `pallet ${q(pallet)} is ${fmt(height)} m tall, above its limit of ${fmt(limits.maxHeight)} m` });
  if (limits.maxWeight !== undefined && total > limits.maxWeight + EPS)
    findings.push({ code: 'too-heavy', pallet, value: total, limit: limits.maxWeight, message: `pallet ${q(pallet)}'s cases weigh ${fmt(total)} kg, above its limit of ${fmt(limits.maxWeight)} kg` });
  cases.forEach((c, i) => {
    const r = out[i]!;
    if (c.maxLoad !== undefined && load[i]! > c.maxLoad + EPS)
      findings.push({ code: 'overloaded', pallet, case: c.id, value: r.load, limit: c.maxLoad, message: `case ${q(c.id)} carries ${fmt(r.load)} kg, above its maxLoad of ${fmt(c.maxLoad)} kg` });
    if (support[i]! < limits.supportFraction - EPS || support[i]! <= 0)
      findings.push({ code: 'poorly-supported', pallet, case: c.id, value: r.support, limit: limits.supportFraction, message: support[i]! <= 0 ? `case ${q(c.id)} has nothing under it` : `only ${pct(r.support)} of case ${q(c.id)}'s base is held up, less than ${pct(limits.supportFraction)}` });
    const on = below[i]!.filter((j) => cases[j]!.noStackOnTop);
    if (on.length) {
      const b = boxes[i]!;
      const contacts = below[i]!.map((j) => footprintOverlap(b, boxes[j]!, tol));
      const deck = b.z0 <= sup ? Math.max(0, (b.x1 - b.x0) * (b.y1 - b.y0) - contacts.reduce((s, a) => s + a, 0)) : 0;
      const all = contacts.reduce((s, a) => s + a, 0) + deck;
      const share = on.reduce((s, j) => s + footprintOverlap(b, boxes[j]!, tol), 0) / all;
      const kg = round((weight[i]! + load[i]!) * share);
      const ids = on.map((j) => cases[j]!.id);
      findings.push({ code: 'on-no-stack', pallet, case: c.id, value: kg, limit: 0, on: ids, message: `case ${q(c.id)} rests on ${ids.map(q).join(', ')}, marked noStackOnTop (${fmt(kg)} kg on ${ids.length > 1 ? 'them' : 'it'})` });
    }
  });
  const report: StackingPallet = { pallet, cases: n, height, weight: total, unweighed: cases.filter((c) => c.weight === undefined).length, supportFraction: limits.supportFraction, ok: !findings.length, findings };
  if (limits.maxHeight !== undefined) report.maxHeight = limits.maxHeight;
  if (limits.maxWeight !== undefined) report.maxWeight = limits.maxWeight;
  return { pallet: report, cases: out };
}

/** The report from per-pallet parts, in plan order. */
function assemble(parts: { pallet: StackingPallet; cases: StackingCase[] }[], tol: number, sup: number): StackingReport {
  const findings = parts.flatMap((p) => p.pallet.findings);
  const counts = Object.fromEntries(CODES.map((c) => [c, findings.filter((f) => f.code === c).length])) as Record<StackingCode, number>;
  return { ok: !findings.length, options: { tolerance: tol, supportTolerance: sup }, findings, counts, pallets: parts.map((p) => p.pallet), cases: parts.flatMap((p) => p.cases) };
}

/** Check the rules and resolve the tolerances: throws a RangeError naming each problem. */
export function resolveStackingRules(plan: Pick<LoadPlan, 'pallets'>, rules: StackingRules = {}, base?: LoadPlanOptions): { rules: StackingRules; tolerance: number; supportTolerance: number } {
  const issues = stackingRulesIssues(rules, plan);
  if (issues.length) throw new RangeError(`Invalid stacking rules:\n${issues.map((i) => `  ${i}`).join('\n')}`);
  return { rules, tolerance: toleranceOf({ tolerance: rules.tolerance ?? base?.tolerance }), supportTolerance: supportToleranceOf({ supportTolerance: rules.supportTolerance ?? base?.supportTolerance }) };
}

/**
 * The cases left after a stop, settled: cases left hanging (the highest case
 * top under their footprint, or the deck, more than `supportTolerance` below
 * their base) drop straight down onto it, keeping x and y. Bottom up (by
 * base height, then list order), so a case lands on cases that have already
 * settled. Cases that were held up keep their place, so a valid plan is
 * unchanged. Returns new objects only for the cases that moved, in the same
 * order. Used by the stop-by-stop check and its second count alike.
 */
export function settleCases(cases: readonly CaseSpec[], tol: number, sup: number): CaseSpec[] {
  const out = [...cases];
  const order = cases.map((_, i) => i).sort((a, b) => cases[a]!.position[2] - cases[b]!.position[2] || a - b);
  const placed: number[] = [];
  for (const i of order) {
    const c = out[i]!;
    const b = caseBox(c);
    let top = 0;
    for (const j of placed) {
      const o = out[j]!;
      if (o.pallet !== c.pallet) continue;
      const ob = caseBox(o);
      if (ob.z1 <= b.z0 + tol && ob.z1 > top && footprintOverlap(b, ob, tol) > 0) top = ob.z1;
    }
    if (b.z0 - top > sup) out[i] = { ...c, position: [c.position[0], c.position[1], top] };
    placed.push(i);
  }
  return out;
}

/**
 * Stacking figures and findings for the given cases of a valid plan (all of
 * them, or what is still on board after some stops). `only`: work out just
 * these pallets and take the others from `previous`.
 */
export function stackingOf(plan: LoadPlan, cases: readonly CaseSpec[], rules: StackingRules, tol: number, sup: number, previous?: StackingReport, only?: ReadonlySet<string>): StackingReport {
  const byPallet = new Map(plan.pallets.map((p) => [p.id, [] as CaseSpec[]]));
  for (const c of cases) byPallet.get(c.pallet)?.push(c);
  const parts = plan.pallets.map((p) => {
    if (previous && only && !only.has(p.id)) {
      const pal = previous.pallets.find((x) => x.pallet === p.id)!;
      return { pallet: pal, cases: previous.cases.filter((x) => x.pallet === p.id) };
    }
    return palletStacking(p.id, byPallet.get(p.id)!, limitsOf(rules, p.id), tol, sup);
  });
  return assemble(parts, tol, sup);
}

/**
 * Check a load plan against stacking rules. Pure and deterministic.
 *
 * Per pallet: its height (highest case top above the deck) against
 * `maxHeight`, and its cases' weights against `maxWeight` (cases without a
 * weight count as 0; `unweighed` says how many). Per case: the share of its
 * base held up (`support`) against `supportFraction` (default 0.6), and the
 * weight resting on it (`load`) against its `maxLoad`; a case resting on a
 * `noStackOnTop` case is a finding too.
 *
 * Support: a case rests on the cases under its footprint whose tops are at
 * most `supportTolerance` below its base (`restsOn`, as in the plan check);
 * its support is the area of the union of those contacts over its base
 * area, or 1 on the deck.
 *
 * Weight on a case: each case passes its own weight plus the load on it
 * down to the cases it rests on, shared in proportion to the contact areas
 * (a case also standing on the deck gives the deck the share of its base not
 * on cases). Worked from the top down, so a load is the weight of
 * everything above that reaches the case along the support.
 *
 * Validates the plan (throws a `LoadPlanError`) and the rules (a RangeError).
 */
export function checkStacking(plan: LoadPlan, rules: StackingRules = {}): StackingReport {
  const r = resolveStackingRules(plan, rules);
  assertLoadPlan(plan, { tolerance: r.tolerance, supportTolerance: r.supportTolerance });
  return stackingOf(plan, plan.cases, rules, r.tolerance, r.supportTolerance);
}

/** What `recheckStacking` found: each figure of the report that its own count does not match. */
export interface StackingCheck {
  ok: boolean;
  mismatches: string[];
}

/**
 * Check a `checkStacking` report by working it out again, deliberately
 * plainly: pairwise `restsOn` loops over each pallet's cases (not the
 * support graph), each case's weight pushed down every path of supports on
 * its own, support as the sum of the contact areas (supports do not overlap
 * each other in a valid plan), and the findings rebuilt from those figures.
 * Quadratic or worse: for tests and small plans. Give the rules the report
 * was made with.
 */
export function recheckStacking(plan: LoadPlan, report: StackingReport, rules: StackingRules = {}): StackingCheck {
  const { tolerance: tol, supportTolerance: sup } = resolveStackingRules(plan, rules);
  return compareStacking(report, recountStacking(plan, plan.cases, rules, tol, sup));
}

/** The plain second count (see `recheckStacking`) for the given cases. */
export function recountStacking(plan: LoadPlan, given: readonly CaseSpec[], rules: StackingRules, tol: number, sup: number, settle = false): { cases: Map<string, { load: number; support: number; restsOn: string[] }>; findings: string[] } {
  const figures = new Map<string, { load: number; support: number; restsOn: string[] }>();
  const findings: string[] = [];
  const cases = settle ? settleCases(given, tol, sup) : given;
  for (const p of plan.pallets) {
    const here = cases.filter((c) => c.pallet === p.id);
    const lim = limitsOf(rules, p.id);
    const loads = new Map(here.map((c) => [c.id, 0]));
    const share = (u: CaseSpec): [CaseSpec, number][] => {
      const B = caseBox(u);
      const base = (B.x1 - B.x0) * (B.y1 - B.y0);
      const under = here.filter((l) => l !== u && restsOn(u, l, tol, sup)).map((l) => [l, footprintOverlap(u, l, tol)] as [CaseSpec, number]);
      const onCases = under.reduce((s, [, a]) => s + a, 0);
      const all = onCases + (B.z0 <= sup ? Math.max(0, base - onCases) : 0);
      return all > 0 ? under.map(([l, a]) => [l, a / all]) : [];
    };
    // Push each case's own weight down every path, one path at a time.
    const push = (c: CaseSpec, kg: number, depth: number) => {
      if (depth > here.length) return;
      for (const [l, s] of share(c)) {
        loads.set(l.id, loads.get(l.id)! + kg * s);
        push(l, kg * s, depth + 1);
      }
    };
    for (const c of here) if (c.weight) push(c, c.weight, 0);
    let height = 0;
    let weight = 0;
    for (const c of here) (height = Math.max(height, caseBox(c).z1)), (weight += c.weight ?? 0);
    if (lim.maxHeight !== undefined && height > lim.maxHeight + tol) findings.push(`too-tall ${p.id}`);
    if (lim.maxWeight !== undefined && weight > lim.maxWeight + EPS) findings.push(`too-heavy ${p.id}`);
    for (const c of here) {
      const B = caseBox(c);
      const under = here.filter((l) => l !== c && restsOn(c, l, tol, sup));
      const contact = under.reduce((s, l) => s + footprintOverlap(c, l, tol), 0);
      const support = B.z0 <= sup ? 1 : Math.min(1, contact / ((B.x1 - B.x0) * (B.y1 - B.y0)));
      const load = loads.get(c.id)!;
      figures.set(c.id, { load, support, restsOn: under.map((l) => l.id) });
      if (c.maxLoad !== undefined && load > c.maxLoad + EPS) findings.push(`overloaded ${p.id} ${c.id}`);
      if (support < lim.supportFraction - EPS || support <= 0) findings.push(`poorly-supported ${p.id} ${c.id}`);
      if (under.some((l) => l.noStackOnTop)) findings.push(`on-no-stack ${p.id} ${c.id}`);
    }
  }
  return { cases: figures, findings };
}

/** Mismatches between a report and the plain count. */
export function compareStacking(report: Pick<StackingReport, 'cases' | 'findings'>, again: ReturnType<typeof recountStacking>): StackingCheck {
  const mismatches: string[] = [];
  const near = (a: number, b: number) => Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(b));
  if (report.cases.length !== again.cases.size) mismatches.push(`cases: the report has ${report.cases.length}, counting again gives ${again.cases.size}`);
  for (const c of report.cases) {
    const a = again.cases.get(c.case);
    if (!a) {
      mismatches.push(`case ${q(c.case)}: not found counting again`);
      continue;
    }
    if (!near(c.load, a.load)) mismatches.push(`case ${q(c.case)} load: the report has ${c.load}, counting again gives ${round(a.load)}`);
    if (!near(c.support, a.support)) mismatches.push(`case ${q(c.case)} support: the report has ${c.support}, counting again gives ${round(a.support)}`);
    if ([...c.restsOn].sort().join() !== [...a.restsOn].sort().join()) mismatches.push(`case ${q(c.case)} restsOn: the report has ${c.restsOn.join(', ') || '-'}, counting again gives ${a.restsOn.join(', ') || '-'}`);
  }
  const mine = report.findings.map((f) => `${f.code} ${f.pallet}${f.case === undefined ? '' : ` ${f.case}`}`).sort();
  const theirs = [...again.findings].sort();
  if (mine.join('\n') !== theirs.join('\n')) mismatches.push(`findings: the report has [${mine.join('; ')}], counting again gives [${theirs.join('; ')}]`);
  return { ok: !mismatches.length, mismatches };
}
