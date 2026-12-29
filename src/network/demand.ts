// The demand generators of a scenario and its operations file, and how to set
// their volume: sources (by `rate` or `interval`), the scenario's order streams
// and the operations file's orders drawn at a `rate`. Only copies are changed.
import type { Dist } from '../core/dist.js';
import { RateProfile } from '../core/demand.js';
import type { AppointmentSpec, OperationsSpec } from '../operations/spec.js';
import type { ScenarioSpec } from '../scenario/spec.js';

/** One thing that makes work arrive, and what it offers per hour as it is. */
export interface DemandGenerator {
  /** The source's node id; an order stream's `id`, else "demand[i]" or "operations.orders[i]". */
  id: string;
  /** What it makes: a source's load `kind` (default "load"), "order" for order streams. */
  kind: string;
  /** Where it is: "source", "demand" (the scenario's orders) or "orders" (the operations file's). */
  from: 'source' | 'demand' | 'orders';
  /** Its index in that list. */
  index: number;
  /** Mean arrivals per hour over the measured window, as the files have it. */
  baseline: number;
}

/** The mean of a distribution, for the mean gap between arrivals. */
export function distMean(d: Dist): number {
  if (typeof d === 'number') return d;
  if ('const' in d) return d.const;
  if ('uniform' in d) return (d.uniform[0] + d.uniform[1]) / 2;
  if ('exp' in d) return d.exp;
  if ('normal' in d) return d.normal[0];
  if ('triangular' in d) return (d.triangular[0] + d.triangular[1] + d.triangular[2]) / 3;
  if ('lognormal' in d) return d.lognormal[0];
  if ('choice' in d) {
    const w = d.choice.reduce((s, c) => s + c[1], 0);
    return w > 0 ? d.choice.reduce((s, c) => s + c[0] * c[1], 0) / w : Number.NaN;
  }
  return Number.NaN;
}

/** A distribution with every value multiplied by `k` (so its mean is k times as long). */
function scaleDist(d: Dist, k: number): Dist {
  if (typeof d === 'number') return d * k;
  if ('const' in d) return { const: d.const * k };
  if ('uniform' in d) return { uniform: [d.uniform[0] * k, d.uniform[1] * k] };
  if ('exp' in d) return { exp: d.exp * k };
  if ('normal' in d) return { normal: [d.normal[0] * k, d.normal[1] * k] };
  if ('triangular' in d) return { triangular: [d.triangular[0] * k, d.triangular[1] * k, d.triangular[2] * k] };
  if ('lognormal' in d) return { lognormal: [d.lognormal[0] * k, d.lognormal[1] * k] };
  return { choice: d.choice.map(([v, w]) => [v * k, w] as [number, number]) };
}

/** The mean of a rate (constant or daily profile) over (from, to] seconds. */
export function meanRate(rate: number | [number, number][], from: number, to: number): number {
  if (typeof rate === 'number') return rate;
  const p = new RateProfile(rate);
  const span = to - from;
  if (!(span > 0)) return p.rateAt(from);
  // The profile is straight lines between points: the trapezium rule on a one-minute grid is exact
  // where no point falls inside a step, and close otherwise.
  const n = Math.max(1, Math.ceil(span / 60));
  const h = span / n;
  let sum = 0;
  for (let i = 0; i < n; i++) sum += (p.rateAt(from + i * h) + p.rateAt(from + (i + 1) * h)) / 2;
  return sum / n;
}

const scaleRate = (rate: number | [number, number][], k: number): number | [number, number][] => (typeof rate === 'number' ? rate * k : rate.map(([h, r]) => [h, r * k] as [number, number]));

/** Every generator whose volume can be set, with its mean rate over (from, to]. */
export function demandGenerators(scenario: ScenarioSpec, ops: OperationsSpec | undefined, from: number, to: number): DemandGenerator[] {
  const out: DemandGenerator[] = [];
  scenario.nodes.forEach((n, index) => {
    if (n.type !== 'source') return;
    const baseline = n.rate !== undefined ? meanRate(n.rate, from, to) : n.interval !== undefined ? 3600 / distMean(n.interval) : Number.NaN;
    out.push({ id: n.id, kind: n.load?.kind ?? 'load', from: 'source', index, baseline });
  });
  (scenario.demand ?? []).forEach((d, index) => out.push({ id: d.id ?? `demand[${index}]`, kind: 'order', from: 'demand', index, baseline: meanRate(d.rate, from, to) }));
  (ops?.orders ?? []).forEach((o, index) => {
    if (o.rate === undefined) return; // a fixed list of orders has no volume to set
    out.push({ id: o.id ?? `operations.orders[${index}]`, kind: 'order', from: 'orders', index, baseline: meanRate(o.rate, from, to) });
  });
  return out;
}

/**
 * Copies of both files with each generator's volume multiplied by its factor
 * (by generator id; others are left as they are). `gens` comes from
 * `demandGenerators` on the same files. Throws on a factor that is not a
 * finite number ≥ 0, or an id no generator has.
 */
export function scaleDemand(scenario: ScenarioSpec, ops: OperationsSpec | undefined, gens: readonly DemandGenerator[], factor: ReadonlyMap<string, number>): { scenario: ScenarioSpec; operations: OperationsSpec | undefined } {
  if (!(factor instanceof Map)) throw new TypeError('scaleDemand: factors must be a Map of generator id → factor');
  for (const [id, k] of factor) {
    if (!(typeof k === 'number' && Number.isFinite(k) && k >= 0)) throw new RangeError(`scaleDemand: the factor for "${id}" must be a finite number ≥ 0, not ${String(k)}`);
    if (!gens.some((g) => g.id === id)) throw new Error(`scaleDemand: no demand generator "${id}" (generators: ${gens.map((g) => g.id).join(', ') || 'none'})`);
  }
  // Generators listed for other files would scale whatever stands at their index.
  for (const g of gens) {
    if (!factor.has(g.id)) continue;
    const n = g.from === 'source' ? scenario.nodes[g.index] : undefined;
    const ok = g.from === 'source' ? n?.type === 'source' && n.id === g.id : g.from === 'demand' ? !!scenario.demand?.[g.index] : ops?.orders?.[g.index]?.rate !== undefined;
    if (!ok) throw new Error(`scaleDemand: generator "${g.id}" is not in these files; list the generators with demandGenerators(scenario, operations, from, to) on the same files`);
  }
  return scaleGenerators(scenario, ops, gens, factor);
}

/** `scaleDemand` without the checks, for factors this module made. @internal */
export function scaleGenerators(scenario: ScenarioSpec, ops: OperationsSpec | undefined, gens: readonly DemandGenerator[], factor: ReadonlyMap<string, number>): { scenario: ScenarioSpec; operations: OperationsSpec | undefined } {
  const nodes = [...scenario.nodes];
  const demand = scenario.demand ? [...scenario.demand] : undefined;
  const orders = ops?.orders ? [...ops.orders] : undefined;
  for (const g of gens) {
    const k = factor.get(g.id);
    if (k === undefined || k === 1) continue;
    if (g.from === 'source') {
      const n = nodes[g.index] as Extract<ScenarioSpec['nodes'][number], { type: 'source' }>;
      if (n.rate !== undefined) nodes[g.index] = { ...n, rate: scaleRate(n.rate, k) };
      else if (k === 0) {
        // No arrivals: a rate of 0 (a gap can't be infinitely long).
        const { interval: _, ...rest } = n;
        nodes[g.index] = { ...rest, rate: 0 };
      } else nodes[g.index] = { ...n, interval: scaleDist(n.interval!, 1 / k) };
    } else if (g.from === 'demand') demand![g.index] = { ...demand![g.index]!, rate: scaleRate(demand![g.index]!.rate, k) };
    else orders![g.index] = { ...orders![g.index]!, rate: scaleRate(orders![g.index]!.rate!, k) };
  }
  return {
    scenario: { ...scenario, nodes, ...(demand && { demand }) },
    operations: ops && { ...ops, ...(orders && { orders }) },
  };
}

/**
 * The factor for each generator that makes the total `volume` per hour, shared
 * by `mix` (shares by generator id or kind, adding up to 1) or else in the
 * proportions the files have.
 */
export function volumeFactors(gens: readonly DemandGenerator[], volume: number, mix: Readonly<Record<string, number>> | undefined, who: string): Map<string, number> {
  const out = new Map<string, number>();
  const total = gens.reduce((s, g) => s + g.baseline, 0);
  if (!mix) {
    for (const g of gens) out.set(g.id, volume / total);
    return out;
  }
  // Each generator goes to the mix key that names it, else the one that names its kind.
  const groups = new Map<string, DemandGenerator[]>();
  for (const g of gens) {
    const key = g.id in mix ? g.id : g.kind in mix ? g.kind : undefined;
    if (key === undefined) throw new Error(`${who}: the mix has no share for "${g.id}" (kind "${g.kind}"); give one for its id or its kind (mix keys: ${Object.keys(mix).join(', ')})`);
    groups.set(key, [...(groups.get(key) ?? []), g]);
  }
  for (const key of Object.keys(mix)) if (!groups.has(key)) throw new Error(`${who}: the mix names "${key}", which is no demand generator's id or kind (they are: ${gens.map((g) => `${g.id} (${g.kind})`).join(', ')})`);
  for (const [key, list] of groups) {
    const base = list.reduce((s, g) => s + g.baseline, 0);
    for (const g of list) out.set(g.id, (mix[key]! * volume) / base);
  }
  return out;
}

/** Booked trucks (at docks and yards) and listed orders in an operations file: demand no volume is set for. */
export function bookingsOf(ops: OperationsSpec | undefined): { trucks: number; orders: number } {
  let trucks = 0;
  for (const d of Object.values(ops?.docks ?? {})) trucks += d.appointments?.length ?? 0;
  for (const y of ops?.yards ?? []) trucks += y.appointments?.length ?? 0;
  return { trucks, orders: (ops?.orders ?? []).reduce((n, o) => n + (o.list?.length ?? 0), 0) };
}

/**
 * A copy of the operations with each list of booked trucks and of listed orders `k` times as long (rounded, at least
 * one): picked evenly, so above 1 some come twice, as "<name>~2" at the same time (or "~3" and on, a name no other truck in
 * the file, or order in the list, has), and below 1 some are left out. Every
 * truck keeps the name it had; a listed order whose truck is left out goes on the first that can take it. @internal
 */
export function scaleBookings(ops: OperationsSpec, k: number): OperationsSpec {
  const pick = <T>(list: T[], named: (x: T, j: number, c: number) => T): T[] => {
    const seen: number[] = [];
    return Array.from({ length: Math.max(1, Math.round(list.length * k)) }, (_, i) => {
      const j = Math.min(list.length - 1, Math.floor(i / k));
      seen[j] = (seen[j] ?? 0) + 1;
      return named(list[j]!, j, seen[j]!);
    });
  };
  // A copy's name is new against every truck in the file (an order's, every order in its list): with trucks "T" and
  // "T~2", the copy of "T" is "T~3".
  const truckNames = new Set<string>();
  for (const [d, o] of Object.entries(ops.docks ?? {})) o.appointments?.forEach((a, j) => truckNames.add(a.id ?? `${d}/${j + 1}`));
  for (const y of ops.yards ?? []) y.appointments?.forEach((a, j) => truckNames.add(a.id ?? `${y.id}/${j + 1}`));
  const fresh = (taken: Set<string>, name: string, c: number) => {
    if (c < 2) return name;
    while (taken.has(`${name}~${c}`)) c++;
    taken.add(`${name}~${c}`);
    return `${name}~${c}`;
  };
  const kept = new Set<string>();
  const trucks = (list: AppointmentSpec[] | undefined, owner: string) =>
    list?.length
      ? pick(list, (a, j, c) => {
          const id = fresh(truckNames, a.id ?? `${owner}/${j + 1}`, c);
          kept.add(id);
          return { ...a, id };
        })
      : list;
  const docks = ops.docks && Object.fromEntries(Object.entries(ops.docks).map(([d, o]) => [d, o.appointments ? { ...o, appointments: trucks(o.appointments, d) } : o]));
  const yards = ops.yards?.map((y) => (y.appointments ? { ...y, appointments: trucks(y.appointments, y.id) } : y));
  const orders = ops.orders?.map((o) => {
    if (!o.list?.length) return o;
    const names = new Set(o.list.map((l, j) => `${l.id ?? j + 1}`));
    return { ...o, list: pick(o.list, ({ truck, ...l }, j, c) => ({ ...l, id: fresh(names, `${l.id ?? j + 1}`, c), ...(truck !== undefined && kept.has(truck) && { truck }) })) };
  });
  return { ...ops, ...(docks && { docks }), ...(yards && { yards }), ...(orders && { orders }) };
}
