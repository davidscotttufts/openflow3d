// The stop order of a round: every order when there are few enough to score
// them all within the cap (the optimum), else a small, bounded heuristic of
// swaps and 2-opt reversals of the stops that may move, each order scored by
// the round's cost. Changing the order changes which cases block which, so every order
// tried is unloaded again with `simulateDelivery` and its rehandles counted.
import type { LoadPlan } from './plan.js';
import { type DeliveryRound, type RoundTimeline, assertRound } from './round.js';
import { type DeliveryOptions, simulateDelivery } from './unload.js';

/** Options for `suggestRoundOrder`: the unload's options (`timing` gives the service times), and a cap. */
export interface RoundOrderOptions extends Omit<DeliveryOptions, 'round' | 'stacking' | 'vehicle'> {
  /** The round; the plan's own `round` when left out. */
  round?: DeliveryRound;
  /** Most orders scored, the given one included. Default 200, at most 10000. */
  maxEvaluations?: number;
}

/** One order scored. */
export interface RoundOrderScore {
  order: string[];
  /** The round's cost total with your rates. */
  cost: number;
  /** Cases rehandled and pallets moved (with `access`) unloading in this order. */
  rehandled: number;
  palletMoves: number;
  late: number;
  missed: number;
  /** Back at the depot, clock seconds. */
  returnTime: number;
  ok: boolean;
}

/** What `suggestRoundOrder` found. */
export interface RoundOrderSuggestion {
  /** Says what was tried: every order (the optimum), or a heuristic (not an optimum). */
  heuristic: string;
  /** True when every order of the free stops was scored, so `after` is the cheapest order there is. */
  exhaustive: boolean;
  before: RoundOrderScore;
  /** The best order found (the given one if nothing scored lower). */
  after: RoundOrderScore;
  improved: boolean;
  /** Orders scored, the given one included. */
  evaluations: number;
  /** The stops that kept their place (`fixedPosition`, or all with `fixedOrder`). */
  fixed: string[];
  /** The best order's timeline. */
  timeline: RoundTimeline;
}

/**
 * Try other stop orders and report the cheapest found. Stops with
 * `fixedPosition` keep their place; with `fixedOrder` nothing moves. When
 * the orders of the free stops number at most `maxEvaluations` (n! for n
 * free stops), it scores every one and returns the cheapest: the optimum
 * (`exhaustive: true`; on a tie within 1e-9, the given order, else the first
 * in lexicographic order of the free places). Otherwise, from the given
 * order, it scores every swap of two free stops and every 2-opt
 * reversal of the free stops between two places, moves to the best that
 * lowers the cost, and repeats until none does or `maxEvaluations` orders
 * have been scored. Each order is unloaded again, so its rehandles and its
 * service times (with `timing`) are its own. Deterministic: no random draws
 * (the score uses the round without `variability`). Needs a travel matrix and
 * cost rates.
 */
export function suggestRoundOrder(plan: LoadPlan, opts: RoundOrderOptions = {}): RoundOrderSuggestion {
  const given = opts.round ?? plan.round;
  if (!given) throw new RangeError('suggestRoundOrder: give a round (opts.round or the plan\'s round)');
  const round = assertRound(given, plan);
  if (!round.travel.seconds) throw new RangeError('suggestRoundOrder: other orders need travel times between every pair of stops: give travel as a matrix { ids, seconds }, not legs');
  if (!round.cost) throw new RangeError('suggestRoundOrder: orders are scored by cost: give round.cost with your rates');
  const cap = opts.maxEvaluations ?? 200;
  if (!(Number.isInteger(cap) && cap >= 1 && cap <= 10_000)) throw new RangeError(`suggestRoundOrder: maxEvaluations must be a whole number from 1 to 10000, got ${String(cap)}`);
  const scoring: DeliveryRound = { ...round, variability: undefined };
  const { round: _r, maxEvaluations: _m, ...unloadOpts } = opts;
  const bare: LoadPlan = { ...plan, round: undefined, vehicle: undefined };
  let evaluations = 0;
  const seen = new Map<string, { score: RoundOrderScore; timeline: RoundTimeline }>();
  const score = (order: string[]) => {
    const key = JSON.stringify(order);
    const had = seen.get(key);
    if (had) return had;
    evaluations++;
    const r = simulateDelivery({ ...bare, stops: order }, { ...unloadOpts, round: scoring });
    const tl = r.round!;
    const s = {
      score: { order, cost: tl.cost!.total, rehandled: r.totals.rehandled, palletMoves: r.totals.palletMoves, late: tl.stops.filter((x) => x.status === 'late').length, missed: tl.stops.filter((x) => x.status === 'missed').length, returnTime: tl.return.arrival, ok: tl.ok },
      timeline: { order: tl.order, depart: tl.depart, stops: tl.stops, return: tl.return, breaks: tl.breaks, totals: tl.totals, findings: tl.findings, ok: tl.ok, cost: tl.cost } as RoundTimeline,
    };
    seen.set(key, s);
    return s;
  };
  const cfg = new Map((round.stops ?? []).map((s) => [s.stop, s]));
  const free = round.fixedOrder ? [] : plan.stops.map((s, i) => (cfg.get(s)?.fixedPosition ? -1 : i)).filter((i) => i >= 0);
  const fixed = plan.stops.filter((_, i) => !free.includes(i));
  let best = score([...plan.stops]);
  const start = best;
  let orders = 1;
  for (let k = 2; k <= free.length && orders <= cap; k++) orders *= k;
  const exhaustive = orders <= cap;
  if (exhaustive) {
    // Every order of the values at the free places, lexicographic in the places (the given order first).
    const vals = free.map((i) => plan.stops[i]!);
    const used = free.map(() => false);
    const pick: number[] = [];
    const walk = () => {
      if (pick.length === free.length) {
        const order = [...plan.stops];
        pick.forEach((v, k) => (order[free[k]!] = vals[v]!));
        const s = score(order);
        if (s.score.cost < best.score.cost - 1e-9) best = s;
        return;
      }
      for (let v = 0; v < vals.length; v++) {
        if (used[v]) continue;
        used[v] = true;
        pick.push(v);
        walk();
        pick.pop();
        used[v] = false;
      }
    };
    walk();
    return {
      heuristic: `every order of the ${free.length} stops free to move (${orders}), scored by the round's cost: the optimum`,
      exhaustive: true,
      before: start.score,
      after: best.score,
      improved: best !== start,
      evaluations,
      fixed,
      timeline: best.timeline,
    };
  }
  // Neighbours of an order: swap two free places; reverse the free stops between two free places.
  const neighbours = function* (order: string[]) {
    for (let a = 0; a < free.length; a++)
      for (let b = a + 1; b < free.length; b++) {
        const swap = [...order];
        [swap[free[a]!], swap[free[b]!]] = [order[free[b]!]!, order[free[a]!]!];
        yield swap;
        if (b - a >= 2) {
          const rev = [...order];
          const places = free.slice(a, b + 1);
          const vals = places.map((p) => order[p]!).reverse();
          places.forEach((p, i) => (rev[p] = vals[i]!));
          yield rev;
        }
      }
  };
  for (let improved = true; improved && evaluations < cap; ) {
    improved = false;
    let next = best;
    for (const n of neighbours(best.score.order)) {
      if (evaluations >= cap && !seen.has(JSON.stringify(n))) break;
      const s = score(n);
      if (s.score.cost < next.score.cost - 1e-9) next = s;
    }
    if (next !== best) {
      best = next;
      improved = true;
    }
  }
  return {
    exhaustive: false,
    heuristic: `best-improvement swaps and 2-opt reversals of the ${free.length} stops free to move, scored by the round's cost; ${evaluations} orders scored (cap ${cap}); not an optimum`,
    before: start.score,
    after: best.score,
    improved: best !== start,
    evaluations,
    fixed,
    timeline: best.timeline,
  };
}
