// A simple heuristic to lower the rehandles of a load plan: restack each
// pallet's identical cases so later stops go lower, then swap pallets' floor
// places so pallets needed early stand nearer the door. Greedy, not optimal.
import { type BlockRule, blockingCases, caseBox } from './geometry.js';
import { type CaseSpec, type LoadPlan, type LoadPlanOptions, assertLoadPlan, supportToleranceOf, toleranceOf } from './plan.js';
import { type AccessModel, palletPlaces } from './unload.js';

/** Options for `improveLoadPlan`. */
export interface ImproveOptions extends LoadPlanOptions {
  /** Restack identical cases on each pallet. Default true. */
  restack?: boolean;
  /** Swap pallets' floor places within each compartment. Default true. */
  trailer?: boolean;
  /** The rehandle rule (see `BlockRule`). Default 'above'. */
  rule?: BlockRule;
  /** The access model the pallet moves are counted with (see `DeliveryOptions.access`). Default 'rear'. */
  access?: AccessModel;
  /** Most rounds of pallet swaps. Default 20. */
  passes?: number;
}

/** What `improveLoadPlan` changed, and the counts before and after. */
export interface PlanImprovement {
  /** Says what was tried: this is a heuristic, not an optimum. */
  heuristic: string;
  /** The changed plan (a copy; the input is not changed). */
  plan: LoadPlan;
  /** Case rehandles, and pallet moves counted as with `access: true`, before and after. */
  before: { rehandled: number; palletMoves: number };
  after: { rehandled: number; palletMoves: number };
  /** Pallets whose cases were restacked, with how many cases moved and their rehandles before and after. */
  restacked: { pallet: string; casesMoved: number; rehandledBefore: number; rehandledAfter: number }[];
  /** Pallets that stand somewhere else in the trailer. */
  palletsMoved: string[];
}

/** Rehandles of one pallet's cases over the whole route. */
function palletRehandles(cases: readonly CaseSpec[], stops: readonly string[], tol: number, rule: BlockRule, support: number): number {
  let left = cases;
  let n = 0;
  for (const s of stops) {
    if (!left.some((c) => c.stop === s)) continue;
    n += blockingCases(left, stops, s, tol, rule, support).length;
    left = left.filter((c) => c.stop !== s);
  }
  return n;
}

/** Pallet moves over the whole route with access counting (as `simulateDelivery` with that `access`; default 'rear'). */
export function accessMoves(plan: LoadPlan, access: AccessModel = 'rear'): number {
  const places = palletPlaces(plan);
  const rank = new Map(plan.stops.map((s, i) => [s, i]));
  const stopsOf = new Map<string, Set<number>>(plan.pallets.map((p) => [p.id, new Set()]));
  for (const c of plan.cases) stopsOf.get(c.pallet)?.add(rank.get(c.stop)!);
  const last = new Map([...stopsOf].map(([p, s]) => [p, s.size ? Math.max(...s) : -1]));
  let moves = 0;
  for (let k = 0; k < plan.stops.length; k++) {
    const needed = plan.pallets.filter((p) => stopsOf.get(p.id)!.has(k)).map((p) => places.get(p.id)!);
    for (const p of plan.pallets) {
      if (stopsOf.get(p.id)!.has(k) || last.get(p.id)! < k) continue;
      const at = places.get(p.id)!;
      if (needed.some((n) => n.lane === at.lane && at.row > n.row && (access === 'rear' || n.compartment === at.compartment))) moves++;
    }
  }
  return moves;
}

/**
 * Try to lower a plan's rehandles, and report the counts before and after.
 * A heuristic in two greedy steps:
 * 1. Restack: on each pallet, cases of the same size and turn trade places
 *    so the latest stops take the lowest places (the geometry stays the
 *    same, so the plan stays valid). Kept only where the pallet's rehandles go down.
 * 2. Trailer: swap two places (pallets or an empty place) within a
 *    compartment whenever that lowers the pallet moves counted with
 *    `access`, so pallets needed early end up nearer the door; repeated
 *    until no swap helps or `passes` rounds.
 * Neither step can make its count worse. Deterministic.
 */
export function improveLoadPlan(plan: LoadPlan, opts: ImproveOptions = {}): PlanImprovement {
  assertLoadPlan(plan, opts);
  const tol = toleranceOf(opts);
  const support = supportToleranceOf(opts);
  const passes = opts.passes ?? 20;
  if (!(Number.isInteger(passes) && passes >= 0 && passes <= 1000)) throw new RangeError(`improveLoadPlan: passes must be a whole number from 0 to 1000, got ${passes}`);
  const out = JSON.parse(JSON.stringify(plan)) as LoadPlan;
  const restacked: PlanImprovement['restacked'] = [];
  const rank = new Map(plan.stops.map((s, i) => [s, i]));
  let before = 0;
  let after = 0;
  for (const p of out.pallets) {
    const cases = out.cases.filter((c) => c.pallet === p.id);
    const was = palletRehandles(cases, out.stops, tol, opts.rule ?? 'above', support);
    before += was;
    if (opts.restack === false || !was) {
      after += was;
      continue;
    }
    const saved = cases.map((c) => ({ position: c.position, rotated: c.rotated }));
    const groups = new Map<string, CaseSpec[]>();
    for (const c of cases) {
      const key = `${c.size.join(',')}|${c.rotated ? 1 : 0}`;
      groups.set(key, [...(groups.get(key) ?? []), c]);
    }
    let moved = 0;
    for (const g of groups.values()) {
      if (g.length < 2) continue;
      const slots = g.map((c) => c.position).sort((a, b) => a[2] - b[2] || a[1] - b[1] || a[0] - b[0]);
      const byStop = [...g].sort((a, b) => rank.get(b.stop)! - rank.get(a.stop)! || caseBox(a).z0 - caseBox(b).z0);
      byStop.forEach((c, i) => {
        if (c.position !== slots[i]) moved++;
        c.position = slots[i]!;
      });
    }
    const now = moved ? palletRehandles(cases, out.stops, tol, opts.rule ?? 'above', support) : was;
    if (now < was) {
      after += now;
      restacked.push({ pallet: p.id, casesMoved: cases.filter((c, i) => c.position !== saved[i]!.position).length, rehandledBefore: was, rehandledAfter: now });
    } else {
      after += was;
      cases.forEach((c, i) => (c.position = saved[i]!.position));
    }
  }
  for (const c of out.cases) c.position = [...c.position];

  const model = opts.access ?? 'rear';
  if (model !== 'rear' && model !== 'doors') throw new RangeError(`improveLoadPlan: access must be 'rear' or 'doors', got ${JSON.stringify(model)}`);
  const movesBefore = accessMoves(out, model);
  let moves = movesBefore;
  const home = palletPlaces(out);
  if (opts.trailer !== false) {
    for (let pass = 0; pass < passes; pass++) {
      let better = false;
      for (const comp of out.trailer.compartments) {
        const slots: [number, number][] = [];
        comp.rows.forEach((r, ri) => r.forEach((_, li) => slots.push([ri, li])));
        for (let a = 0; a < slots.length; a++)
          for (let b = a + 1; b < slots.length; b++) {
            const [ra, la] = slots[a]!;
            const [rb, lb] = slots[b]!;
            const A = comp.rows[ra]![la]!;
            const B = comp.rows[rb]![lb]!;
            if (A === B) continue; // both empty
            comp.rows[ra]![la] = B;
            comp.rows[rb]![lb] = A;
            const m = accessMoves(out, model);
            if (m < moves) {
              moves = m;
              better = true;
            } else {
              comp.rows[ra]![la] = A;
              comp.rows[rb]![lb] = B;
            }
          }
      }
      if (!better) break;
    }
  }
  const now = palletPlaces(out);
  const palletsMoved = out.pallets.map((p) => p.id).filter((id) => {
    const a = home.get(id)!;
    const b = now.get(id)!;
    return a.row !== b.row || a.lane !== b.lane;
  });
  assertLoadPlan(out, opts);
  return {
    heuristic: 'greedy: restack identical cases so later stops go lower, then swap floor places within a compartment to lower pallet moves; not an optimum',
    plan: out,
    before: { rehandled: before, palletMoves: movesBefore },
    after: { rehandled: after, palletMoves: moves },
    restacked,
    palletsMoved,
  };
}
