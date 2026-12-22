import { type Order, OrderStream } from '../core/demand.js';
import type { TruckDock } from '../core/equipment/dock.js';
import { Crew } from '../core/equipment/crew.js';
import { Fleet } from '../core/equipment/fleet.js';
import type { StorageAisle } from '../core/equipment/storage.js';
import type { Load } from '../core/load.js';
import { assertKnownKeys } from '../core/keys.js';
import { DEG, vec3 } from '../core/math.js';
import { Rng, streamSeed } from '../core/rng.js';
import { SIM_OPTIONS, Simulation, type SimulationOptions } from '../core/simulation.js';
import { Timeline, type TimelineOptions } from '../core/timeline.js';
import { loadInit } from '../scenario/assemble.js';
import { type BuildOptions, type BuiltScenario, buildScenario, kpiDef } from '../scenario/build.js';
import { ScenarioError, type ScenarioIssue } from '../scenario/error.js';
import { validateKpis } from '../scenario/kpicheck.js';
import { checkDuration } from '../scenario/options.js';
import type { ScenarioSpec } from '../scenario/spec.js';
import { type FloorLog, type RecordFloorOptions, recordFloor } from './floor-log.js';
import { type ActivityLog, type RecordActivitiesOptions, recordActivities } from './activities.js';
import { DockDoor } from './dock-door.js';
import { ManagedFleet } from './managed-fleet.js';
import { PickArea } from './pick-area.js';
import { ShipPlan } from './ship-plan.js';
import type { AppointmentSpec, OperationsSpec } from './spec.js';
import type { StockStart } from './stock-scan.js';
import type { TruckAppointment, TruckNews } from './truck.js';
import { assertOperations } from './validate.js';
import { TruckYard } from './yard.js';

/** What building a scenario with its operations gives back. `orders` and `kpis` hold the scenario's and then the operations'. */
export interface BuiltOperations extends BuiltScenario {
  operations: OperationsSpec;
  /** The docks the operations change, or that a yard sends trucks to. */
  doors: DockDoor[];
  /** The fleets that need drivers or charging. */
  fleets: ManagedFleet[];
  yards: TruckYard[];
  pickAreas: PickArea[];
  shipping: ShipPlan[];
  /** With the option `activities`: a record of every task. */
  activities?: ActivityLog;
  /** With the option `floor`: where people and vehicles went. */
  floor?: FloorLog;
  /** With the option `startStock`: the run began from that stock, not the scenario's. Show `label` with it. */
  startStock?: { label: string; aisles: string[]; loads: number };
}

/** Options for `buildOperations`. */
export interface OperationsBuildOptions extends BuildOptions {
  /** Record every task, as `recordActivities` does; the result has it as `activities`. Default false. */
  activities?: boolean | RecordActivitiesOptions;
  /** Keep count of where people and vehicles go, as `recordFloor` does; the result has it as `floor`. Default false. */
  floor?: boolean | RecordFloorOptions;
  /**
   * Begin with this stock in the aisles it names, in place of their `fill`
   * (`adoptScan` makes one from an inventory scan): a what-if, labelled as such
   * in the result's `startStock`. Default: the scenario's stock.
   */
  startStock?: StockStart;
  /** What is really known of each booked truck (`truckNews`). @internal */
  news?: (at: string, id: string) => TruckNews | undefined;
}

/** Booked trucks; each load is made anew, so a list of destinations draws one per load. */
const booked = (list: AppointmentSpec[] | undefined, sim: Simulation, at: string, news: OperationsBuildOptions['news']): TruckAppointment[] | undefined =>
  list?.map(({ load, ...a }, i) => ({ ...a, ...(news && { news: news(at, a.id ?? `${at}/${i + 1}`) }), ...(load && { load: loadInit({ ...load, dest: undefined }), make: () => loadInit(load, sim) }) }));

/**
 * Build a scenario and its operations into a simulation. Throws a
 * ScenarioError if either is invalid. The scenario file is not changed.
 */
export function buildOperations(sim: Simulation, scenario: unknown, operations: unknown, options: OperationsBuildOptions = {}): BuiltOperations {
  const ops = assertOperations(operations, scenario);
  const start = options.startStock === undefined ? undefined : checkStart(options.startStock, scenario as ScenarioSpec);
  const inYard = new Set((ops.yards ?? []).flatMap((y) => y.doors));
  const doors: DockDoor[] = [];
  const fleets: ManagedFleet[] = [];
  // The aisles started from other stock aren't filled first.
  const spec0 = scenario as ScenarioSpec;
  const built = buildScenario(sim, start ? { ...spec0, nodes: spec0.nodes.map((n) => {
          if (n.type !== 'aisle' || !Object.hasOwn(start.aisles, n.id)) return n;
          const { fill: _, ...rest } = n;
          return rest;
        }) } : scenario, {
    ...options,
    dock: (s, o): TruckDock | undefined => {
      const own = options.dock?.(s, o);
      const d = ops.docks && Object.hasOwn(ops.docks, o.id) ? ops.docks[o.id]! : undefined;
      if (own || (!d && !inYard.has(o.id))) return own;
      const door = new DockDoor(s, {
        ...o,
        mode: d?.mode ?? o.mode,
        interval: d?.interval ?? (d?.appointments || inYard.has(o.id) ? undefined : o.interval),
        appointments: booked(d?.appointments, s, o.id, options.news),
        closures: d?.closures,
        staging: d?.staging,
      });
      doors.push(door);
      return door;
    },
    crew: (id) => ({ ...options.crew?.(id), ...(ops.crews && Object.hasOwn(ops.crews, id) && { hours: ops.crews[id]!.hours, away: ops.crews[id]!.away?.map(({ reason: _, ...a }) => a) }) }),
    fleet: (s, o) => {
      const own = options.fleet?.(s, o);
      const f = ops.fleets && Object.hasOwn(ops.fleets, o.id) ? ops.fleets[o.id]! : undefined;
      if (own || !f) return own;
      const fleet = new ManagedFleet(s, { ...o, battery: f.battery, away: f.away });
      fleets.push(fleet);
      return fleet;
    },
  });
  const node = (id: string) => built.nodes.get(id)!;
  const at = <T>(path: string, fn: () => T): T => {
    try {
      return fn();
    } catch (e) {
      // A layout problem that only building shows, such as a load too big for the trailer.
      throw e instanceof ScenarioError ? e : new ScenarioError([{ path, message: e instanceof Error ? e.message : String(e) }]);
    }
  };
  if (start)
    for (const [id, list] of Object.entries(start.aisles)) {
      const aisle = node(id) as StorageAisle;
      const n = spec0.nodes.find((x) => x.id === id);
      const base = loadInit(n?.type === 'aisle' ? n.fill?.load : undefined);
      list.forEach((l, i) =>
        at(`startStock.aisles.${id}[${i}]`, () => {
          assertKnownKeys(l, ['slot', 'sku', 'quantity', 'lpn'], 'startStock', 'key');
          if (typeof l.sku !== 'string' || !l.sku || (l.quantity !== undefined && !(l.quantity >= 0 && l.quantity < Infinity)) || (l.lpn !== undefined && typeof l.lpn !== 'string')) throw new Error('must be { slot, sku, quantity?, lpn? }: an item as text, a quantity of 0 or more');
          const data: Record<string, unknown> = { ...base.data, sku: l.sku };
          if (l.quantity !== undefined && l.quantity !== 1) data.quantity = l.quantity;
          if (l.lpn !== undefined) data.lpn = l.lpn;
          aisle.place(sim.createLoad({ kind: 'tote', ...base, data }), l.slot);
        }),
      );
    }
  for (const f of fleets) {
    const d = ops.fleets![f.id]!.drivers;
    if (d) f.drivers = { crew: node(d.crew) as Crew, needs: d.crewSkill, priority: d.crewPriority, boardTime: d.boardTime };
  }
  for (const [id, { hold }] of Object.entries(ops.stock ?? {})) {
    const aisle = node(id) as StorageAisle;
    // Its own draws, so that everything else in the run stays the same.
    const rng = new Rng(streamSeed(sim.seed, `${id}.hold`));
    // Every hold on each load: one that ends frees a load only once no other keeps it.
    const holds = new Map<Load, { reason: string }[]>();
    for (const h of hold) {
      const free = aisle.available();
      const entry = { reason: h.reason };
      // Items: all their loads, also ones an earlier hold has. A share: of all the stock, from what earlier holds left.
      const loads = h.skus
        ? [...new Set([...free, ...holds.keys()])].filter((l) => h.skus!.includes(l.data.sku as string))
        : Array.from({ length: Math.min(free.length, Math.round(h.share! * aisle.stored)) }, () => free.splice(rng.int(0, free.length - 1), 1)[0]!);
      for (const l of loads) {
        holds.set(l, [...(holds.get(l) ?? []), entry]);
        aisle.hold(l, h.reason);
      }
      if (h.until !== undefined)
        sim.at(h.until, () => {
          for (const l of loads) {
            const left = holds.get(l)!.filter((x) => x !== entry);
            holds.set(l, left);
            if (left.length) aisle.hold(l, left[left.length - 1]!.reason);
            else aisle.unhold(l);
          }
        });
    }
  }
  const yards = (ops.yards ?? []).map((y, i) => at(`yards[${i}]`, () => new TruckYard(sim, { ...y, doors: y.doors.map((d) => node(d) as DockDoor), appointments: booked(y.appointments, sim, y.id, options.news) })));
  const shipping = (ops.shipping ?? []).map((s, i) => at(`shipping[${i}]`, () => new ShipPlan(sim, { ...s, doors: s.doors.map((d) => node(d) as DockDoor) })));
  /** The plan an order ships by, if it has one. */
  const shipsBy = new Map<Order, ShipPlan>();
  const pickAreas = (ops.pickAreas ?? []).map((a, i) =>
    at(`pickAreas[${i}]`, () => {
      const { crew, crewPriority, crewSkill, output, load, position, yaw, ...o } = a;
      const area = new PickArea(sim, {
        ...o,
        position: vec3(...position),
        yaw: (yaw ?? 0) * DEG,
        crew: node(crew) as Crew,
        priority: crewPriority,
        needs: crewSkill,
        output: output === undefined ? undefined : node(output),
        load: (order) => {
          const own = load ? loadInit(load, sim) : {};
          const label = shipsBy.get(order)?.label(order);
          shipsBy.delete(order);
          return label ? { ...own, ...label, data: { ...own.data, ...label.data } } : own;
        },
      });
      built.nodes.set(a.id, area);
      return area;
    }),
  );
  for (const [i, { area, shipping: by, id = 'orders', list, rate, skus, lines }] of (ops.orders ?? []).entries())
    at(`orders[${i}]`, () => {
      const to = node(area) as PickArea;
      const plan = shipping.find((s) => s.id === by);
      const onOrder = (order: Order, truck?: string) => {
        if (!plan) return to.add(order);
        shipsBy.set(order, plan);
        if (!plan.add(order, (x) => to.add(x), truck)) shipsBy.delete(order);
      };
      if (!list) {
        built.orders.push(new OrderStream(sim, { rate: rate!, skus: skus!, lines, id, onOrder: (order) => onOrder(order) }));
        return;
      }
      list.forEach((l, n) => {
        if (l.truck !== undefined) plan?.expect(l.truck);
        sim.at(l.at, () => {
          const order: Order = { id: n + 1, stream: id, ...(l.id !== undefined && { ref: l.id }), createdAt: sim.time, lines: [] };
          for (const sku of l.skus) order.lines.push({ order, sku });
          // The counters an OrderStream keeps.
          sim.metrics.mark(`${id}.created`, sim.time);
          sim.metrics.inc(`${id}.lines`, l.skus.length);
          sim.emit('ordered', order);
          onOrder(order, l.truck);
        });
      });
    });
  for (const k of ops.kpis ?? []) built.kpis.push(kpiDef(k, built.nodes));
  const { activities, floor } = options;
  const all = [...built.nodes.values()];
  return {
    ...built,
    operations: ops,
    doors,
    fleets,
    yards,
    pickAreas,
    shipping,
    ...(activities && { activities: recordActivities(sim, activities === true ? {} : activities) }),
    ...(floor && { floor: recordFloor(sim, { crews: all.filter((n): n is Crew => n instanceof Crew), fleets: all.filter((n): n is Fleet => n instanceof Fleet) }, floor === true ? {} : floor) }),
    ...(start && { startStock: { label: start.label, aisles: Object.keys(start.aisles), loads: Object.values(start.aisles).reduce((n, l) => n + l.length, 0) } }),
  };
}

/** The option startStock, checked against the scenario; each load is checked as it is put in its place. */
function checkStart(s: StockStart, spec: ScenarioSpec): StockStart {
  const bad = (path: string, message: string) => {
    throw new ScenarioError([{ path: `startStock${path}`, message }]);
  };
  if (!s || typeof s !== 'object' || Array.isArray(s)) bad('', 'must be { label, aisles } (adoptScan gives one)');
  assertKnownKeys(s, ['label', 'aisles'], 'startStock', 'key');
  if (typeof s.label !== 'string' || !s.label.trim()) bad('.label', 'must say where the stock came from, such as "What-if: stock as scanned"');
  if (!s.aisles || typeof s.aisles !== 'object' || Array.isArray(s.aisles)) bad('.aisles', 'must be an object of aisle id → loads');
  for (const [id, list] of Object.entries(s.aisles)) {
    const n = spec.nodes.find((x) => x.id === id);
    if (n?.type !== 'aisle') bad(`.aisles.${id}`, n ? `"${id}" is a ${n.type}, not a storage aisle` : `there is no node "${id}" in the scenario`);
    if (!Array.isArray(list)) bad(`.aisles.${id}`, 'must be a list of { slot, sku, quantity?, lpn? }');
  }
  return s;
}

/** A seekable timeline of a scenario with its operations, as `scenarioTimeline` gives for a scenario alone. */
export function operationsTimeline(scenario: unknown, operations: unknown, opts: TimelineOptions & Pick<OperationsBuildOptions, 'activities' | 'floor' | 'startStock'> = {}): Timeline<BuiltOperations> {
  assertOperations(operations, scenario);
  const spec = scenario as ScenarioSpec;
  const { activities, floor, startStock, ...rest } = opts;
  return new Timeline((sim) => buildOperations(sim, spec, operations, { activities, floor, ...(startStock !== undefined && { startStock }) }), { seed: spec.seed, dt: spec.dt, streams: spec.streams, ...rest });
}

/** Build and run a scenario with its operations, headless, as `runScenario` does for a scenario alone. */
export function runOperations(scenario: unknown, operations: unknown, opts: SimulationOptions & Pick<OperationsBuildOptions, 'activities' | 'floor' | 'startStock'> & { duration?: number } = {}): { sim: Simulation; built: BuiltOperations } {
  assertKnownKeys(opts, [...SIM_OPTIONS, 'duration', 'activities', 'floor', 'startStock'], 'runOperations');
  checkDuration(opts?.duration, 'runOperations');
  assertOperations(operations, scenario);
  const spec = scenario as ScenarioSpec;
  const { duration, activities, floor, startStock, ...simOpts } = opts;
  const sim = new Simulation({ seed: spec.seed, dt: spec.dt, streams: spec.streams, ...simOpts });
  const built = buildOperations(sim, spec, operations, { activities, floor, ...(startStock !== undefined && { startStock }) });
  sim.run(duration ?? spec.duration ?? 3600);
  return { sim, built };
}

const DOOR_COUNTS = ['noShows', 'leftLate', 'loaded'];
const YARD_COUNTS = ['arrivals', 'trucks', 'noShows', 'leftLate'];

/**
 * `validateKpis` for a scenario with its operations: one issue per KPI, of
 * either file, that reads something nothing records and so stays 0. Paths of
 * the scenario's KPIs start with "scenario".
 */
export function validateOperationsKpis(sim: Simulation, built: BuiltOperations): ScenarioIssue[] {
  const counts = new Set<string>();
  const stats = new Set<string>();
  const add = (to: Set<string>, id: string, names: string[]) => names.forEach((n) => to.add(`${id}.${n}`));
  for (const d of built.doors) {
    add(counts, d.id, DOOR_COUNTS);
    add(stats, d.id, ['lateness']);
    if (d.staging?.pallets) {
      add(counts, d.id, ['pallets']);
      add(stats, d.id, ['palletOrders']);
    }
  }
  for (const f of built.fleets) {
    if (!built.operations.fleets![f.id]!.battery) continue;
    add(counts, f.id, ['charges', 'flat']);
    add(stats, f.id, ['chargeTime']);
    if (built.operations.fleets![f.id]!.battery!.swap) {
      add(counts, f.id, ['swaps']);
      add(stats, f.id, ['swapWait']);
    }
  }
  for (const y of built.yards) {
    add(counts, y.id, YARD_COUNTS);
    add(stats, y.id, ['wait', 'yardMax', 'lateness']);
  }
  for (const a of built.pickAreas) {
    add(counts, a.id, ['lines', 'tours']);
    add(stats, a.id, ['tourTime', 'tourDistance', 'tourLines']);
  }
  for (const p of built.operations.shipping ?? []) {
    add(counts, p.id, ['orders', 'unplanned', 'shipped', 'late', 'moved', 'stranded', ...(p.waves ? ['waves'] : []), ...p.services.flatMap((s) => [`${s.name}.shipped`, `${s.name}.late`])]);
    add(stats, p.id, ['lateness']);
  }
  for (const o of built.operations.orders ?? []) add(counts, o.id ?? 'orders', ['created', 'lines']);
  const known = (k: { count?: string; rate?: string; mean?: string }) => counts.has(k.count ?? k.rate ?? '') || stats.has(k.mean ?? '');
  const check = (kpis: ScenarioSpec['kpis'], prefix: string) => {
    const left = (kpis ?? []).map((k, i) => ({ k, i })).filter(({ k }) => !known(k));
    const found = validateKpis(sim, { ...built, spec: { ...built.spec, kpis: left.map(({ k }) => k) } });
    return found.map((f) => ({ ...f, path: `${prefix}${f.path.replace(/\d+/, (n) => String(left[Number(n)]!.i))}` }));
  };
  return [...check(built.spec.kpis, 'scenario.'), ...check(built.operations.kpis, '')];
}
