// The stop-by-stop unload of a load plan: what comes off at each stop, what
// has to be moved out of the way and put back (rehandles), how full each
// pallet and compartment is before and after, and a check that every case
// comes off exactly once.
import { type Dist, sample } from '../core/dist.js';
import { Rng } from '../core/rng.js';
import { type BlockRule, blockingCases, buildOrder, caseBox, footprintOverlap, restsOn } from './geometry.js';
import { type CaseSpec, type LoadPlan, type LoadPlanOptions, assertLoadPlan, supportToleranceOf, toleranceOf } from './plan.js';
import { type BalanceState, type VehicleSpec, assertVehicle, balanceOf, floorPlaces } from './balance.js';
import { type DeliveryRound, type RoundReport, assertRound, roundReport, timingVaries } from './round.js';
import { type StackingFinding, type StackingReport, type StackingRules, resolveStackingRules, settleCases, stackingOf } from './stacking.js';

/** Where pallets come out: one rear door, or a door per compartment. */
export type AccessModel = 'rear' | 'doors';

/** Hand-truck trips from the truck to the customer's door. */
export interface DeliveryTrips {
  /** Most cases on one trip. Default 8. */
  cases?: number;
  /** Most kilograms on one trip (needs case `weight`s; a heavier case goes alone). Default no limit. */
  kg?: number;
  /** Walk from the truck to the drop point, m (each trip walks it there and back). Default 20. */
  distance?: number;
  /** Walking speed, m/s. Default 1. */
  speed?: number;
  /** Time at the drop point per trip, s. Default 0. */
  drop?: Dist;
}

/**
 * Handling times, seconds: each a number or a distribution (see `Dist`).
 * A part left out takes no time. `DEFAULT_DELIVERY_TIMING` fills them all.
 */
export interface DeliveryTiming {
  /** Arrive and park at the stop. */
  park?: Dist;
  /** Open and close one door (the rear door, or each compartment's door that is used, with `access: 'doors'`). */
  door?: Dist;
  /** Take one case off its pallet for the stop. */
  handle?: Dist;
  /** Move one blocking case off and put it back. */
  rehandle?: Dist;
  /** Take one blocking pallet out and put it back (with `access`). */
  palletMove?: Dist;
  /**
   * The same through a side door, if it takes longer: with `access: 'doors'`,
   * every compartment's door but the last compartment's (the rear door)
   * counts as a side door. A side opening is narrow and a pallet jack cannot
   * turn in it, so a pallet often has to be turned on the floor first or
   * broken down. Default: `palletMove`, so results do not change.
   */
  palletMoveSide?: Dist;
  /** Carry the stop's cases to the customer in hand-truck trips. Without it, there are no trips. */
  trips?: DeliveryTrips;
  /** Seed of the random draws. Default 1. */
  seed?: number;
}

/**
 * Invented, round figures to start from, not measurements: park 120 s, a
 * door 20 s, 5 s a case, 10 s a rehandle, 45 s a pallet moved, trips of up
 * to 8 cases and 120 kg over 20 m at 1 m/s with 15 s at the drop point.
 * Replace them with your own.
 */
export const DEFAULT_DELIVERY_TIMING = {
  park: 120,
  door: 20,
  handle: 5,
  rehandle: 10,
  palletMove: 45,
  trips: { cases: 8, kg: 120, distance: 20, speed: 1, drop: 15 },
  seed: 1,
} as const satisfies DeliveryTiming;

/** One step of the work at a stop, in seconds from arrival (with `timing`), for an animation. */
export interface DeliveryEvent {
  kind: 'park' | 'door-open' | 'shift-out' | 'move-off' | 'pick' | 'move-on' | 'shift-in' | 'trip' | 'door-close';
  t0: number;
  t1: number;
  /** The pallet worked or moved, the case picked or moved, the compartment whose door, the trip's number and its cases. */
  pallet?: string;
  case?: string;
  compartment?: string;
  trip?: number;
  cases?: string[];
}

/** Options for `simulateDelivery`. */
export interface DeliveryOptions extends LoadPlanOptions {
  /**
   * Also count access blockers: at each stop, a pallet that has cases for
   * the stop must come to the door, so every pallet still holding cases in
   * the same lane nearer the door (in a later row, in any compartment) must
   * be taken out and put back first, unless it has cases for the stop too.
   * Each such pallet counts once per stop in `palletMoves`. Default false.
   * - `true` or 'rear': one door at the back of the trailer; a pallet in any
   *   compartment nearer the door, in the same lane, blocks.
   * - 'doors': each compartment opens at its own door at its back end, and
   *   only pallets in the same compartment and lane, nearer that door, block.
   */
  access?: boolean | AccessModel;
  /** Which cases count as on top of a case (`BlockRule`). Default 'above'. */
  rule?: BlockRule;
  /** Per-case and per-rehandle times; gives each stop a `time`. Without it there are no times. */
  timing?: DeliveryTiming;
  /**
   * Stacking rules (see `checkStacking`). With them, the result has the
   * loaded plan's `stacking` report, and each stop a `stacking` summary of
   * what is still on board after its unload: the rehandled cases put back
   * where they were, then any case left hanging settled straight down onto
   * what is under it (the unload's counts are not affected). Their tolerances default to the unload's. Without them
   * nothing changes.
   */
  stacking?: StackingRules;
  /**
   * The truck, for the weight and balance check (see `checkBalance`); the
   * plan's own `vehicle` when left out. With one, the result has the
   * departure state as `balance` and each stop the state after its unload.
   * Without one nothing changes.
   */
  vehicle?: VehicleSpec;
  /**
   * The round (see `DeliveryRound`); the plan's own `round` when left out.
   * With one, the result has `round`: each stop's arrival, wait, service
   * (this unload's stop time, with `timing`, plus the round's fixed time) and
   * departure against its time windows, breaks and duty-hour findings, the
   * cost from your rates, and with `variability` the seeded runs. Without
   * one nothing changes.
   */
  round?: DeliveryRound;
}

/** The stacking check after one stop (only with `stacking` rules). */
export interface StopStacking {
  /** No finding on what is still on board. */
  ok: boolean;
  /** Every finding on what is still on board after the stop. */
  findings: StackingFinding[];
  /** The findings that were not there before the stop: what this stop's unload made worse. */
  appeared: StackingFinding[];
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
  /** Pallets holding this stop's cases. */
  spread: number;
  /** Pallets handled at this stop: those worked (cases unloaded) and those moved out of the way. */
  palletsTouched: number;
  /** Seconds at this stop (only with `timing`). */
  time?: number;
  /** Seconds by part (only with `timing`). */
  timeParts?: { park: number; doors: number; shifts: number; moves: number; picks: number; trips: number };
  /** Hand-truck trips (only with `timing.trips`). */
  trips?: number;
  /** The work in order, for an animation (only with `timing`); the last ends at `time`. */
  events?: DeliveryEvent[];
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
  /** Weight and balance after the stop's unload (only with a vehicle). */
  balance?: BalanceState;
  /** The stacking check of what is left after the stop (only with `stacking` rules). */
  stacking?: StopStacking;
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
  options: { access: false | AccessModel; rule: BlockRule; tolerance: number; supportTolerance: number; timing: boolean };
  stops: StopResult[];
  pallets: PalletBuild[];
  totals: { cases: number; unloaded: number; rehandled: number; palletMoves: number; time?: number; fill: number; compartments: { compartment: string; cases: number; unloaded: number; rehandled: number }[] };
  conservation: DeliveryConservation;
  /** The stacking check of the loaded plan (only with `stacking` rules). */
  stacking?: StackingReport;
  /** Weight and balance leaving the depot (only with a vehicle). */
  balance?: BalanceState;
  /** The round's timeline, findings and cost (only with a round). */
  round?: RoundReport;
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
  const support = supportToleranceOf(opts);
  const places = palletPlaces(plan);
  return plan.pallets.map((p) => {
    const cases = plan.cases.filter((c) => c.pallet === p.id);
    const volume = cases.reduce((s, c) => s + vol(c), 0);
    const capacity = p.size[0] * p.size[1] * p.maxHeight;
    return {
      pallet: p.id,
      compartment: places.get(p.id)!.compartment,
      order: buildOrder(cases, tol, support).map((i) => cases[i]!.id),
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
  const support = supportToleranceOf(opts);
  const pallets = buildPallets(plan, opts);
  const timing = opts.timing;
  const access = accessModel(opts.access);
  const rule = opts.rule ?? 'above';
  if (rule !== 'rests-on' && rule !== 'above') throw new RangeError(`simulateDelivery: rule must be 'rests-on' or 'above', got ${JSON.stringify(rule)}`);
  if (timing) checkTiming(timing);
  const stackRules = opts.stacking === undefined ? null : resolveStackingRules(plan, opts.stacking, { tolerance: tol, supportTolerance: support });
  if (stackRules && (stackRules.supportTolerance !== support || stackRules.tolerance !== tol)) assertLoadPlan(plan, { tolerance: stackRules.tolerance, supportTolerance: stackRules.supportTolerance });
  const findingKey = (f: StackingFinding) => `${f.code} ${f.pallet} ${f.case ?? ''}`;
  let stacked = stackRules ? stackingOf(plan, plan.cases, stackRules.rules, stackRules.tolerance, stackRules.supportTolerance) : null;
  const loadedStacking = stacked;
  const vehicle = opts.vehicle === undefined ? plan.vehicle : assertVehicle(opts.vehicle, plan);
  const floor = vehicle ? floorPlaces(plan, vehicle) : null;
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
    const work: { pallet: string; needed: CaseSpec[]; blockers: string[] }[] = [];
    const palletRows: StopResult['pallets'] = [];
    const compCount = new Map(compartments.map((c) => [c, { unloaded: 0, rehandled: 0 }]));
    for (const p of plan.pallets) {
      const cases = onBoard.get(p.id)!;
      const before = palletVolume.get(p.id)!;
      const needed = cases.filter((c) => c.stop === stop);
      const blockers = needed.length ? blockingCases(cases, plan.stops, stop, tol, rule, support) : [];
      for (const c of needed) {
        unloadedIds.push(c.id);
        events.push({ case: c.id, stop });
      }
      rehandledIds.push(...blockers);
      if (needed.length) work.push({ pallet: p.id, needed, blockers });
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
    const neededPallets = new Set(plan.pallets.filter((p) => palletStops.get(p.id)!.has(stop)).map((p) => p.id));
    if (access) {
      const needed = neededPallets;
      for (const p of plan.pallets) {
        if (needed.has(p.id) || lastStop.get(p.id)! < k) continue;
        const at = places.get(p.id)!;
        const blocks = [...needed].some((n) => {
          const np = places.get(n)!;
          return np.lane === at.lane && at.row > np.row && (access === 'rear' || np.compartment === at.compartment);
        });
        if (blocks) movedPallets.push(p.id);
      }
    }

    const timed = timing ? timeStop(work, movedPallets, places, access, timing, draw, compartments[compartments.length - 1]!) : null;
    const time = timed?.time ?? 0;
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
      spread: neededPallets.size,
      palletsTouched: neededPallets.size + movedPallets.length,
      fillBefore: round(fillBefore, 4),
      fillAfter: round([...palletVolume.values()].reduce((a, b) => a + b, 0) / totalCapacity, 4),
      unloadedIds,
      rehandledIds,
      movedPallets,
      pallets: palletRows,
      compartments: compRows,
      running: { ...running },
    };
    if (stackRules && stacked) {
      // What is left, the rehandled cases back where they were, then settled: a case left
      // hanging drops straight down onto what is under it. Only the pallets worked here change.
      const before = new Set(stacked.findings.map(findingKey));
      stacked = stackingOf(plan, settleCases([...onBoard.values()].flat(), stackRules.tolerance, stackRules.supportTolerance), stackRules.rules, stackRules.tolerance, stackRules.supportTolerance, stacked, new Set(work.map((w) => w.pallet)));
      row.stacking = { ok: stacked.ok, findings: stacked.findings, appeared: stacked.findings.filter((f) => !before.has(findingKey(f))) };
    }
    if (vehicle) row.balance = balanceOf(vehicle, floor!, [...onBoard.values()].flat(), stop, k);
    if (timed) {
      row.time = round(time, 3);
      row.timeParts = timed.parts;
      if (timing!.trips) row.trips = timed.trips;
      row.events = timed.events;
    }
    stops.push(row);
  });

  const conservation = deliveryConservation(plan, events);
  // Nothing may be left on board, and the stop totals must add up to the plan.
  const left = [...onBoard.values()].flat().map((c) => c.id);
  for (const id of left) if (!conservation.neverUnloaded.includes(id)) conservation.neverUnloaded.push(id);
  if (left.length || running.unloaded !== plan.cases.length) conservation.ok = false;

  const result: DeliveryResult = {
    options: { access, rule, tolerance: tol, supportTolerance: support, timing: !!timing },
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
  if (loadedStacking) result.stacking = loadedStacking;
  if (vehicle) result.balance = balanceOf(vehicle, floor!, plan.cases, 'depot', -1);
  if (plan.name !== undefined) result.name = plan.name;
  const deliveryRound = opts.round === undefined ? plan.round : assertRound(opts.round, plan);
  if (deliveryRound) {
    const unload = new Map(stops.map((s) => [s.stop, s.time ?? 0]));
    // With distributions in the timing, each run unloads again with its own seed.
    const bare: LoadPlan = { ...plan, round: undefined, vehicle: undefined };
    const again = timing && timingVaries(timing as unknown as Record<string, unknown>)
      ? (seed: number) => new Map(simulateDelivery(bare, { access, rule, tolerance: tol, supportTolerance: support, timing: { ...timing, seed } }).stops.map((s) => [s.stop, s.time!]))
      : undefined;
    result.round = roundReport(deliveryRound, plan.stops, unload, again);
  }
  return result;
}

/**
 * The work at one stop, timed: park; open the doors used; shift the blocking
 * pallets out; on each pallet worked, move the blockers off, pick the
 * stop's cases, put the blockers back; shift the pallets back in; carry the
 * cases in hand-truck trips; close the doors.
 */
function timeStop(work: { pallet: string; needed: CaseSpec[]; blockers: string[] }[], moved: string[], places: Map<string, { compartment: string; row: number; lane: number }>, access: false | AccessModel, timing: DeliveryTiming, draw: (d: Dist | undefined) => number, rearCompartment: string) {
  const events: DeliveryEvent[] = [];
  const parts = { park: 0, doors: 0, shifts: 0, moves: 0, picks: 0, trips: 0 };
  let t = 0;
  const step = (part: keyof typeof parts, e: Omit<DeliveryEvent, 't0' | 't1'>, d: number) => {
    events.push({ ...e, t0: round(t, 3), t1: round(t + d, 3) });
    t += d;
    parts[part] += d;
  };
  step('park', { kind: 'park' }, draw(timing.park));
  const doors = access === 'doors' ? [...new Set(work.map((w) => places.get(w.pallet)!.compartment))] : [undefined];
  const doorTimes = doors.map(() => draw(timing.door));
  doors.forEach((c, i) => step('doors', c === undefined ? { kind: 'door-open' } : { kind: 'door-open', compartment: c }, doorTimes[i]! / 2));
  // With a door per compartment, all but the last compartment's open at the side.
  const side = (p: string) => access === 'doors' && places.get(p)!.compartment !== rearCompartment;
  const shiftTimes = moved.map((p) => draw(side(p) && timing.palletMoveSide !== undefined ? timing.palletMoveSide : timing.palletMove));
  moved.forEach((p, i) => step('shifts', { kind: 'shift-out', pallet: p }, shiftTimes[i]! / 2));
  for (const w of work) {
    const moveTimes = w.blockers.map(() => draw(timing.rehandle));
    w.blockers.forEach((c, i) => step('moves', { kind: 'move-off', pallet: w.pallet, case: c }, moveTimes[i]! / 2));
    for (const c of w.needed) step('picks', { kind: 'pick', pallet: w.pallet, case: c.id }, draw(timing.handle));
    [...w.blockers].reverse().forEach((c, i) => step('moves', { kind: 'move-on', pallet: w.pallet, case: c }, moveTimes[w.blockers.length - 1 - i]! / 2));
  }
  [...moved].reverse().forEach((p, i) => step('shifts', { kind: 'shift-in', pallet: p }, shiftTimes[moved.length - 1 - i]! / 2));
  let trips = 0;
  if (timing.trips) {
    const tr = timing.trips;
    const most = tr.cases ?? 8;
    const kg = tr.kg ?? Infinity;
    const walk = (2 * (tr.distance ?? 20)) / (tr.speed ?? 1);
    let load: CaseSpec[] = [];
    let mass = 0;
    const go = () => {
      if (!load.length) return;
      trips++;
      step('trips', { kind: 'trip', trip: trips, cases: load.map((c) => c.id) }, walk + draw(tr.drop));
      load = [];
      mass = 0;
    };
    for (const c of work.flatMap((w) => w.needed)) {
      const m = c.weight ?? 0;
      if (load.length >= most || (load.length && mass + m > kg)) go();
      load.push(c);
      mass += m;
    }
    go();
  }
  [...doors].reverse().forEach((c, i) => step('doors', c === undefined ? { kind: 'door-close' } : { kind: 'door-close', compartment: c }, doorTimes[doors.length - 1 - i]! / 2));
  for (const k of Object.keys(parts) as (keyof typeof parts)[]) parts[k] = round(parts[k], 3);
  return { time: t, events, parts, trips };
}

/** Check the hand-truck settings once, before any stop. */
function checkTiming(t: DeliveryTiming): void {
  if (!t || typeof t !== 'object') throw new TypeError('timing must be an object (see DEFAULT_DELIVERY_TIMING)');
  const tr = t.trips;
  if (tr === undefined) return;
  const pos = (v: unknown, name: string, whole = false) => {
    if (v !== undefined && !(typeof v === 'number' && Number.isFinite(v) && v > 0 && (!whole || Number.isInteger(v)))) throw new RangeError(`timing.trips.${name} must be ${whole ? 'a whole number' : 'a number'} > 0, got ${String(v)}`);
  };
  pos(tr.cases, 'cases', true);
  pos(tr.kg, 'kg');
  pos(tr.speed, 'speed');
  if (tr.distance !== undefined && !(typeof tr.distance === 'number' && Number.isFinite(tr.distance) && tr.distance >= 0)) throw new RangeError(`timing.trips.distance must be a number ≥ 0, got ${String(tr.distance)}`);
}

/** The access model of an `access` option: false, 'rear' or 'doors'. */
function accessModel(a: DeliveryOptions['access']): false | AccessModel {
  if (a === undefined || a === false) return false;
  if (a === true || a === 'rear') return 'rear';
  if (a === 'doors') return 'doors';
  throw new RangeError(`access must be true, false, 'rear' or 'doors', got ${JSON.stringify(a)}`);
}

/** What `checkDelivery` found: each figure of the result that its own count does not match. */
export interface DeliveryCheck {
  ok: boolean;
  mismatches: string[];
}

/**
 * Check a `simulateDelivery` result by counting again, independently: it
 * re-derives each stop's unloaded cases, rehandles and pallet moves with
 * plain pairwise loops (not the support graph the unload uses), checks the
 * running totals add up, and checks conservation from the result's own
 * unloaded ids. Give the options the result was made with.
 */
export function checkDelivery(plan: LoadPlan, result: DeliveryResult, opts: DeliveryOptions = {}): DeliveryCheck {
  const tol = toleranceOf(opts);
  const support = supportToleranceOf(opts);
  const rule = opts.rule ?? 'above';
  const access = accessModel(opts.access);
  const mismatches: string[] = [];
  const diff = (what: string, got: unknown, want: unknown) => {
    if (JSON.stringify(got) !== JSON.stringify(want)) mismatches.push(`${what}: the result has ${JSON.stringify(got)}, counting again gives ${JSON.stringify(want)}`);
  };
  const rank = new Map(plan.stops.map((s, i) => [s, i]));
  const on = (u: CaseSpec, l: CaseSpec) => (rule === 'above' ? caseBox(u).z0 >= caseBox(l).z1 - tol && footprintOverlap(u, l, tol) > 0 : restsOn(u, l, tol, support));
  let left = [...plan.cases];
  const place = new Map<string, { compartment: string; row: number; lane: number }>();
  let row = 0;
  for (const c of plan.trailer.compartments) for (const r of c.rows) (r.forEach((id, lane) => id !== null && place.set(id, { compartment: c.id, row, lane })), row++);
  let run = { unloaded: 0, rehandled: 0, palletMoves: 0 };
  if (result.stops.length !== plan.stops.length) mismatches.push(`stops: the result has ${result.stops.length}, the plan ${plan.stops.length}`);
  plan.stops.forEach((stop, k) => {
    const s = result.stops[k];
    if (!s) return;
    diff(`stops[${k}].stop`, s.stop, stop);
    const mine = left.filter((c) => c.stop === stop);
    // Blockers: grow the pile upward from this stop's cases until nothing new joins.
    const pile = new Set(mine);
    for (let grew = true; grew; ) {
      grew = false;
      for (const u of left) if (!pile.has(u) && [...pile].some((l) => l.pallet === u.pallet && on(u, l))) (pile.add(u), (grew = true));
    }
    const blockers = left.filter((c) => pile.has(c) && rank.get(c.stop)! > k);
    diff(`stops[${k}].unloadedIds`, [...s.unloadedIds].sort(), mine.map((c) => c.id).sort());
    diff(`stops[${k}].rehandledIds`, [...s.rehandledIds].sort(), blockers.map((c) => c.id).sort());
    const needed = new Set(mine.map((c) => c.pallet));
    const holding = new Set(left.map((c) => c.pallet));
    const moved = access
      ? plan.pallets
          .map((p) => p.id)
          .filter((id) => holding.has(id) && !needed.has(id) && [...needed].some((n) => place.get(n)!.lane === place.get(id)!.lane && place.get(id)!.row > place.get(n)!.row && (access === 'rear' || place.get(n)!.compartment === place.get(id)!.compartment)))
      : [];
    diff(`stops[${k}].movedPallets`, [...s.movedPallets].sort(), [...moved].sort());
    diff(`stops[${k}].spread`, s.spread, needed.size);
    diff(`stops[${k}].palletsTouched`, s.palletsTouched, needed.size + moved.length);
    diff(`stops[${k}] counts`, [s.unloaded, s.rehandled, s.palletMoves], [s.unloadedIds.length, s.rehandledIds.length, s.movedPallets.length]);
    run = { unloaded: run.unloaded + mine.length, rehandled: run.rehandled + blockers.length, palletMoves: run.palletMoves + moved.length };
    diff(`stops[${k}].running`, { unloaded: s.running.unloaded, rehandled: s.running.rehandled, palletMoves: s.running.palletMoves }, run);
    left = left.filter((c) => c.stop !== stop);
  });
  diff('totals', [result.totals.unloaded, result.totals.rehandled, result.totals.palletMoves], [run.unloaded, run.rehandled, run.palletMoves]);
  const c = deliveryConservation(plan, result.stops.flatMap((s) => s.unloadedIds.map((id) => ({ case: id, stop: s.stop }))));
  if (!c.ok) mismatches.push(`conservation: twice ${c.unloadedTwice.join(', ') || '-'}; never ${c.neverUnloaded.join(', ') || '-'}; wrong stop ${c.wrongStop.join(', ') || '-'}; unknown ${c.unknown.join(', ') || '-'}`);
  if (left.length) mismatches.push(`left on board: ${left.map((x) => x.id).join(', ')}`);
  return { ok: !mismatches.length, mismatches };
}

/** One CSV row per stop and pallet: stop, stop_seq, pallet, compartment, unloaded, rehandled, fill_before, fill_after, running_unloaded, running_rehandled. */
export function deliveryCsv(result: DeliveryResult): string {
  const esc = (v: string) => (/[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const lines = ['stop,stop_seq,pallet,compartment,unloaded,rehandled,fill_before,fill_after,running_unloaded,running_rehandled'];
  for (const s of result.stops)
    for (const p of s.pallets) lines.push([esc(s.stop), s.index + 1, esc(p.pallet), esc(p.compartment), p.unloaded, p.rehandled, p.fillBefore, p.fillAfter, p.running.unloaded, p.running.rehandled].join(','));
  return `${lines.join('\n')}\n`;
}
