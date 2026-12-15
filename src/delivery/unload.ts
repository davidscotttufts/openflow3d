// The stop-by-stop unload of a load plan: what comes off at each stop, what
// has to be moved out of the way and put back (rehandles), how full each
// pallet and compartment is before and after, and a check that every case
// comes off exactly once.
import { type Dist, sample } from '../core/dist.js';
import { Rng } from '../core/rng.js';
import { blockingCases, buildOrder, caseBox } from './geometry.js';
import { type CaseSpec, type LoadPlan, type LoadPlanOptions, assertLoadPlan, toleranceOf } from './plan.js';

/** Handling times, seconds: a number or a distribution (see `Dist`). */
export interface DeliveryTiming {
  /** Time to unload one case. Default 0. */
  handle?: Dist;
  /** Time to move one blocking case off and put it back. Default 0. */
  rehandle?: Dist;
  /** Time to take one blocking pallet out of the trailer and put it back (with `access`). Default 0. */
  palletMove?: Dist;
  /** Seed of the random draws. Default 1. */
  seed?: number;
}

/** Options for `simulateDelivery`. */
export interface DeliveryOptions extends LoadPlanOptions {
  /**
   * Also count access blockers: at each stop, a pallet that has cases for
   * the stop must come to the door, so every pallet still holding cases in
   * the same lane nearer the door (in a later row, in any compartment) must
   * be taken out and put back first, unless it has cases for the stop too.
   * Each such pallet counts once per stop in `palletMoves`. Default false.
   */
  access?: boolean;
  /** Per-case and per-rehandle times; gives each stop a `time`. Without it there are no times. */
  timing?: DeliveryTiming;
}

/** How a pallet is built, bottom up, and how full it is when loaded. */
export interface PalletBuild {
  pallet: string;
  compartment: string;
  /** Case ids in the order to build the pallet: each after every case it rests on. */
  order: string[];
  /** Volume of its cases, m³. */
  volume: number;
  /** Footprint × maxHeight, m³. */
  capacity: number;
  /** volume ÷ capacity. */
  fill: number;
  /** Top of the highest case above the deck, m. */
  height: number;
}

/** Counts for one pallet or compartment at one stop. */
export interface DeliveryCount {
  unloaded: number;
  rehandled: number;
  /** volume ÷ capacity before the stop's unload and after it. */
  fillBefore: number;
  fillAfter: number;
  /** Totals from the first stop up to and including this one. */
  running: { unloaded: number; rehandled: number };
}

/** What happened at one stop. */
export interface StopResult {
  stop: string;
  /** Place in the sequence, 0 = first. */
  index: number;
  unloaded: number;
  rehandled: number;
  /** Pallets taken out and put back to reach the needed ones (0 unless `access`). */
  palletMoves: number;
  /** Seconds at this stop (only with `timing`). */
  time?: number;
  /** Whole-trailer fill (cases' volume over every pallet's capacity) before and after. */
  fillBefore: number;
  fillAfter: number;
  /** Ids of the cases unloaded, of the cases moved off and put back, and of the pallets moved. */
  unloadedIds: string[];
  rehandledIds: string[];
  movedPallets: string[];
  pallets: (DeliveryCount & { pallet: string; compartment: string })[];
  compartments: (DeliveryCount & { compartment: string })[];
  /** Totals from the first stop up to and including this one. */
  running: { unloaded: number; rehandled: number; palletMoves: number; time?: number };
}

/** Whether every case came off exactly once. */
export interface DeliveryConservation {
  ok: boolean;
  /** Cases in the plan. */
  planned: number;
  /** Unload events. */
  unloaded: number;
  /** Cases unloaded more than once, never unloaded, unloaded at a stop that is not theirs, or not in the plan. */
  unloadedTwice: string[];
  neverUnloaded: string[];
  wrongStop: string[];
  unknown: string[];
}

/** The result of `simulateDelivery`: plain JSON. */
export interface DeliveryResult {
  name?: string;
  options: { access: boolean; tolerance: number; timing: boolean };
  stops: StopResult[];
  pallets: PalletBuild[];
  totals: { cases: number; unloaded: number; rehandled: number; palletMoves: number; time?: number; fill: number; compartments: { compartment: string; cases: number; unloaded: number; rehandled: number }[] };
  conservation: DeliveryConservation;
}

/**
 * Check a list of unload events against the plan: every case unloaded
 * exactly once, at its own stop, and nothing left over. The unload in
 * `simulateDelivery` ends with this check; it is here on its own so the
 * events of another unload (a real one, say) can be checked the same way.
 */
export function deliveryConservation(plan: Pick<LoadPlan, 'cases'>, events: readonly { case: string; stop: string }[]): DeliveryConservation {
  const stopOf = new Map(plan.cases.map((c) => [c.id, c.stop]));
  const count = new Map<string, number>();
  const wrongStop: string[] = [];
  const unknown: string[] = [];
  for (const e of events) {
    if (!stopOf.has(e.case)) {
      unknown.push(e.case);
      continue;
    }
    count.set(e.case, (count.get(e.case) ?? 0) + 1);
    if (stopOf.get(e.case) !== e.stop) wrongStop.push(e.case);
  }
  const unloadedTwice = plan.cases.filter((c) => (count.get(c.id) ?? 0) > 1).map((c) => c.id);
  const neverUnloaded = plan.cases.filter((c) => !count.has(c.id)).map((c) => c.id);
  return { ok: !unloadedTwice.length && !neverUnloaded.length && !wrongStop.length && !unknown.length && events.length === plan.cases.length, planned: plan.cases.length, unloaded: events.length, unloadedTwice, neverUnloaded, wrongStop, unknown };
}

const vol = (c: CaseSpec) => c.size[0] * c.size[1] * c.size[2];
const round = (v: number, d = 6) => Math.round(v * 10 ** d) / 10 ** d;

/** Where each pallet stands: its compartment, row counted over the whole trailer from the nose, and lane. */
export function palletPlaces(plan: Pick<LoadPlan, 'trailer'>): Map<string, { compartment: string; row: number; lane: number }> {
  const out = new Map<string, { compartment: string; row: number; lane: number }>();
  let row = 0;
  for (const c of plan.trailer.compartments)
    for (const r of c.rows) {
      r.forEach((id, lane) => {
        if (id !== null) out.set(id, { compartment: c.id, row, lane });
      });
      row++;
    }
  return out;
}

/** Per-pallet build order and fill (each pallet's cases ordered by support, bottom up). */
export function buildPallets(plan: LoadPlan, opts?: LoadPlanOptions): PalletBuild[] {
  assertLoadPlan(plan, opts);
  const tol = toleranceOf(opts);
  const places = palletPlaces(plan);
  return plan.pallets.map((p) => {
    const cases = plan.cases.filter((c) => c.pallet === p.id);
    const volume = cases.reduce((s, c) => s + vol(c), 0);
    const capacity = p.size[0] * p.size[1] * p.maxHeight;
    return {
      pallet: p.id,
      compartment: places.get(p.id)!.compartment,
      order: buildOrder(cases, tol).map((i) => cases[i]!.id),
      volume: round(volume),
      capacity: round(capacity),
      fill: round(volume / capacity, 4),
      height: round(cases.reduce((m, c) => Math.max(m, caseBox(c).z1), 0)),
    };
  });
}

/**
 * Unload a load plan stop by stop. At each stop every case for that stop
 * comes off; the cases resting on them (transitively) for later stops are
 * moved off and put back, and counted as rehandles (`blockingCases`). With
 * `access`, pallets in the way at the door are counted too. Reports each
 * stop, pallet and compartment, running totals, and the conservation check.
 * Validates the plan first (throws a `LoadPlanError`). Deterministic: the
 * same plan and options give the same result.
 */
export function simulateDelivery(plan: LoadPlan, opts: DeliveryOptions = {}): DeliveryResult {
  if (!opts || typeof opts !== 'object') throw new TypeError('simulateDelivery: options must be an object');
  const tol = toleranceOf(opts);
  const pallets = buildPallets(plan, opts);
  const timing = opts.timing;
  const rng = timing ? new Rng(timing.seed ?? 1) : null;
  const draw = (d: Dist | undefined) => (d === undefined || !rng ? 0 : sample(d, rng));
  const places = palletPlaces(plan);
  const compartments = plan.trailer.compartments.map((c) => c.id);
  const capacity = new Map(pallets.map((p) => [p.pallet, p.capacity]));
  const compCapacity = new Map(compartments.map((c) => [c, pallets.filter((p) => p.compartment === c).reduce((s, p) => s + p.capacity, 0)]));
  const totalCapacity = pallets.reduce((s, p) => s + p.capacity, 0);

  // What is still on board, per pallet in plan order.
  const onBoard = new Map(plan.pallets.map((p) => [p.id, plan.cases.filter((c) => c.pallet === p.id)]));
  const palletVolume = new Map(pallets.map((p) => [p.pallet, p.volume]));
  const compVolume = () => new Map(compartments.map((c) => [c, pallets.filter((p) => p.compartment === c).reduce((s, p) => s + palletVolume.get(p.pallet)!, 0)]));
  const lastStop = new Map(plan.pallets.map((p) => [p.id, -1]));
  const rank = new Map(plan.stops.map((s, i) => [s, i]));
  const palletStops = new Map(plan.pallets.map((p) => [p.id, new Set<string>()]));
  for (const c of plan.cases) {
    lastStop.set(c.pallet, Math.max(lastStop.get(c.pallet)!, rank.get(c.stop)!));
    palletStops.get(c.pallet)!.add(c.stop);
  }

  const events: { case: string; stop: string }[] = [];
  const runPallet = new Map(plan.pallets.map((p) => [p.id, { unloaded: 0, rehandled: 0 }]));
  const runComp = new Map(compartments.map((c) => [c, { unloaded: 0, rehandled: 0 }]));
  const running: StopResult['running'] = { unloaded: 0, rehandled: 0, palletMoves: 0 };
  if (timing) running.time = 0;
  const stops: StopResult[] = [];

  plan.stops.forEach((stop, k) => {
    const compBefore = compVolume();
    const fillBefore = [...palletVolume.values()].reduce((a, b) => a + b, 0) / totalCapacity;
    const unloadedIds: string[] = [];
    const rehandledIds: string[] = [];
    let time = 0;
    const palletRows: StopResult['pallets'] = [];
    const compCount = new Map(compartments.map((c) => [c, { unloaded: 0, rehandled: 0 }]));
    for (const p of plan.pallets) {
      const cases = onBoard.get(p.id)!;
      const before = palletVolume.get(p.id)!;
      const needed = cases.filter((c) => c.stop === stop);
      const blockers = needed.length ? blockingCases(cases, plan.stops, stop, tol) : [];
      for (const c of needed) {
        unloadedIds.push(c.id);
        events.push({ case: c.id, stop });
        time += draw(timing?.handle);
      }
      for (const id of blockers) {
        rehandledIds.push(id);
        time += draw(timing?.rehandle);
      }
      if (needed.length) {
        onBoard.set(p.id, cases.filter((c) => c.stop !== stop));
        palletVolume.set(p.id, Math.max(0, before - needed.reduce((s, c) => s + vol(c), 0)));
      }
      const comp = places.get(p.id)!.compartment;
      const run = runPallet.get(p.id)!;
      run.unloaded += needed.length;
      run.rehandled += blockers.length;
      const cc = compCount.get(comp)!;
      cc.unloaded += needed.length;
      cc.rehandled += blockers.length;
      palletRows.push({ pallet: p.id, compartment: comp, unloaded: needed.length, rehandled: blockers.length, fillBefore: round(before / capacity.get(p.id)!, 4), fillAfter: round(palletVolume.get(p.id)! / capacity.get(p.id)!, 4), running: { ...run } });
    }

    // Access: pallets nearer the door, in the same lane, still holding cases and not needed here.
    const movedPallets: string[] = [];
    if (opts.access) {
      const needed = new Set(plan.pallets.filter((p) => palletStops.get(p.id)!.has(stop)).map((p) => p.id));
      for (const p of plan.pallets) {
        if (needed.has(p.id) || lastStop.get(p.id)! < k) continue;
        const at = places.get(p.id)!;
        const blocks = [...needed].some((n) => {
          const np = places.get(n)!;
          return np.lane === at.lane && at.row > np.row;
        });
        if (blocks) {
          movedPallets.push(p.id);
          time += draw(timing?.palletMove);
        }
      }
    }

    const compAfter = compVolume();
    const compRows = compartments.map((c) => {
      const cc = compCount.get(c)!;
      const run = runComp.get(c)!;
      run.unloaded += cc.unloaded;
      run.rehandled += cc.rehandled;
      const cap = compCapacity.get(c)!;
      return { compartment: c, unloaded: cc.unloaded, rehandled: cc.rehandled, fillBefore: cap ? round(compBefore.get(c)! / cap, 4) : 0, fillAfter: cap ? round(compAfter.get(c)! / cap, 4) : 0, running: { ...run } };
    });
    running.unloaded += unloadedIds.length;
    running.rehandled += rehandledIds.length;
    running.palletMoves += movedPallets.length;
    if (timing) running.time = round(running.time! + time, 3);
    const row: StopResult = {
      stop,
      index: k,
      unloaded: unloadedIds.length,
      rehandled: rehandledIds.length,
      palletMoves: movedPallets.length,
      fillBefore: round(fillBefore, 4),
      fillAfter: round([...palletVolume.values()].reduce((a, b) => a + b, 0) / totalCapacity, 4),
      unloadedIds,
      rehandledIds,
      movedPallets,
      pallets: palletRows,
      compartments: compRows,
      running: { ...running },
    };
    if (timing) row.time = round(time, 3);
    stops.push(row);
  });

  const conservation = deliveryConservation(plan, events);
  // Nothing may be left on board, and the stop totals must add up to the plan.
  const left = [...onBoard.values()].flat().map((c) => c.id);
  for (const id of left) if (!conservation.neverUnloaded.includes(id)) conservation.neverUnloaded.push(id);
  if (left.length || running.unloaded !== plan.cases.length) conservation.ok = false;

  const result: DeliveryResult = {
    options: { access: !!opts.access, tolerance: tol, timing: !!timing },
    stops,
    pallets,
    totals: {
      cases: plan.cases.length,
      unloaded: running.unloaded,
      rehandled: running.rehandled,
      palletMoves: running.palletMoves,
      fill: round(pallets.reduce((s, p) => s + p.volume, 0) / totalCapacity, 4),
      compartments: compartments.map((c) => ({ compartment: c, cases: plan.cases.filter((x) => places.get(x.pallet)!.compartment === c).length, ...runComp.get(c)! })),
    },
    conservation,
  };
  if (timing) result.totals.time = running.time;
  if (plan.name !== undefined) result.name = plan.name;
  return result;
}

/** One CSV row per stop and pallet: stop, stop_seq, pallet, compartment, unloaded, rehandled, fill_before, fill_after, running_unloaded, running_rehandled. */
export function deliveryCsv(result: DeliveryResult): string {
  const esc = (v: string) => (/[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const lines = ['stop,stop_seq,pallet,compartment,unloaded,rehandled,fill_before,fill_after,running_unloaded,running_rehandled'];
  for (const s of result.stops)
    for (const p of s.pallets) lines.push([esc(s.stop), s.index + 1, esc(p.pallet), esc(p.compartment), p.unloaded, p.rehandled, p.fillBefore, p.fillAfter, p.running.unloaded, p.running.rehandled].join(','));
  return `${lines.join('\n')}\n`;
}
