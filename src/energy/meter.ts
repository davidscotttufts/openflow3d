// The energy meter: watches a simulation, step by step, and adds up the
// electricity each piece of equipment uses. It only reads: a run gives the same
// results with it or without it.
import { Crew } from '../core/equipment/crew.js';
import { TruckDock } from '../core/equipment/dock.js';
import { Fleet, type Vehicle } from '../core/equipment/fleet.js';
import { VerticalLift } from '../core/equipment/lift.js';
import { Depalletizer, Palletizer } from '../core/equipment/palletizer.js';
import { Sink } from '../core/equipment/sink.js';
import { LoopSorter } from '../core/equipment/sorter.js';
import { Station } from '../core/equipment/station.js';
import { StorageAisle } from '../core/equipment/storage.js';
import { Workstation } from '../core/equipment/workstation.js';
import { failures } from '../core/failures.js';
import { editDistance } from '../core/keys.js';
import type { BusySource } from '../core/load.js';
import type { Vec3 } from '../core/math.js';
import type { Simulation } from '../core/simulation.js';
import type { Track } from '../core/track.js';
import { ManagedFleet } from '../operations/managed-fleet.js';
import { PickArea } from '../operations/pick-area.js';
import { ENERGY_KINDS, EXTRA_ENERGY_KINDS, EnergyModelError, VEHICLE_ENERGY_KINDS, checkHourly, figuresFor, hourly, validateEnergyModel, type EnergyIssue, type EnergyKind, type EnergyModel, type HourlyFigure, type PowerFigures, type ResolvedFigures, type VehicleEnergyKind, type ExtraEnergyKind } from './model.js';

/** Where energy went: watts in each state, the energy of each thing done (`work`), and charging batteries. */
export interface EnergyByState {
  busy: number;
  travel: number;
  idle: number;
  standby: number;
  /** Energy per load, per metre and per lift. */
  work: number;
  /** Batteries charged from the grid (vehicles of an operations fleet with `battery`). */
  charging: number;
}

type Mode = 'busy' | 'travel' | 'idle' | 'standby';
type Bucket = keyof EnergyByState;

export interface RecordEnergyOptions {
  /** Figures by kind and by equipment over the defaults (`DEFAULT_ENERGY_FIGURES`). Default: the defaults. */
  model?: EnergyModel;
  /** Seconds in each point of the power curve. At least the time step. Default 900 (15 minutes). */
  interval?: number;
  /** The clock hour at simulated time 0, 0 to under 24 (6.5 is 06:30), for profiles by hour of day. Default 0, midnight. */
  startHour?: number;
  /** Grid carbon intensity in g CO₂ per kWh: one figure, or 24 by hour of day from midnight. Default: no CO₂ figures. */
  carbon?: HourlyFigure;
  /** Price of a kWh, one figure or 24 by hour of day. Default: no cost. */
  price?: HourlyFigure;
  /** The currency of `price`, for people to read ("EUR"). */
  currency?: string;
  /**
   * Counters to divide by. `loads`: default, every sink's `<id>.consumed` (loads that left).
   * `lines`: order lines done; default, every workstation's and pick area's `<id>.lines`
   * (`energyOfScenario` adds the scenario's pick releases).
   */
  counts?: { loads?: readonly string[]; lines?: readonly string[] };
  /**
   * The vehicle kind of a fleet, by fleet id: `{ forklifts: 'vehicle.forklift' }`.
   * Its vehicles then use that kind's figures (`VEHICLE_ENERGY_FIGURES`, then
   * `model.vehicleKinds`) in place of the `vehicle` ones. Fleets not listed
   * keep the `vehicle` figures. Default: none, every fleet uses `vehicle`.
   */
  fleetKinds?: Record<string, VehicleEnergyKind>;
}

/** Options of `EnergyMeter.report`: another carbon intensity or price for the same run. */
export interface EnergyReportOptions {
  carbon?: HourlyFigure;
  price?: HourlyFigure;
  currency?: string;
}

/** The energy of one piece of equipment. */
export interface EquipmentEnergy {
  /** Its key, spelled as a failure target: "pick1", "aisle1/lift/0", "amr/vehicle/2", "crew/person/0", a conveyor's id. */
  id: string;
  /** The node it belongs to. */
  node: string;
  kind: EnergyKind;
  /** kWh from the grid. */
  kWh: number;
  /** kWh by state. */
  byState: EnergyByState;
  /** Seconds in each state. */
  seconds: Record<Mode, number>;
  /** Loads moved or worked on (conveyors: loads carried onto it). */
  loads: number;
  /** Metres driven or walked. */
  metres: number;
  /** Loads a vehicle picked up or set down. */
  lifts: number;
  /** A vehicle of a fleet given a vehicle kind (`fleetKinds`): that kind. Its `kind` stays "vehicle". */
  vehicleKind?: VehicleEnergyKind;
  /** A stacker crane, cube-grid robot or tugger train (openflow3d/equipment-extra): its kind. Its `kind` stays "other". */
  extraKind?: ExtraEnergyKind;
  /** A vehicle with a battery: kWh it used from its battery by its own figures. Not in `kWh`, which counts the charging instead. */
  fromBatteryKWh?: number;
  /** A vehicle with a battery: kWh the operations fleet's battery model took out of its battery (drops in charge × `batteryKWh`). */
  batteryDrainKWh?: number;
}

/** One point of the power curve. */
export interface EnergyPoint {
  from: number;
  to: number;
  kWh: number;
  /** Mean power over the point. */
  kW: number;
  kgCO2?: number;
  cost?: number;
}

export interface EnergyReport {
  /** Start and end of the measured period, simulated seconds. */
  from: number;
  to: number;
  /** kWh from the grid. */
  kWh: number;
  byKind: Partial<Record<EnergyKind, number>>;
  byState: EnergyByState;
  /** Share of the energy used while nothing was being done (idle and standby), 0 to 1. */
  standbyShare: number;
  /** Loads that left (or the `counts.loads` counters) over the period, and kWh for each; null with no such counter. */
  loads: number | null;
  kWhPerLoad: number | null;
  /** Order lines done over the period, and kWh for each; null with no such counter. */
  lines: number | null;
  kWhPerLine: number | null;
  /** Seconds in each point of the curve. */
  interval: number;
  curve: EnergyPoint[];
  /** The point with the highest mean power. */
  peak: { kW: number; from: number; to: number } | null;
  /** With a carbon intensity: kg CO₂, and the mean g per kWh. */
  co2?: { kg: number; gPerKWh: number };
  /** With a price: the cost, and the mean price of a kWh. */
  cost?: { total: number; perKWh: number; currency?: string };
  /** Every piece of equipment, in build order. */
  equipment: EquipmentEnergy[];
  /** Kinds in this run whose figures are all defaults: assumptions to replace with your own. */
  defaults: EnergyKind[];
  /** Figures that disagree with each other, in sentences (see `BATTERY_MISMATCH`). Empty when there are none. */
  warnings: string[];
}

/**
 * A battery fleet's two measures of the energy its vehicles use: what the
 * operations file's battery model takes out of the batteries (from `runtime`
 * and `batteryKWh`) and what the vehicles' own figures say they use. The
 * report warns when one is more than `factor` times the other, once either
 * comes to at least `minBatteries` full batteries over the fleet.
 *
 * Why 2×: the battery model drains at one mean rate whenever a vehicle moves or
 * handles, while the figures split that into driving, lifting and handling, so
 * honest figures for the same truck still differ by some tens of percent with
 * the mix of work. Twice or half is beyond that, and means a figure is wrong
 * (a battery size, a runtime or the vehicle watts). Why one battery: before a
 * full battery's worth is used, a fleet that started part charged, or a short
 * stretch of unusual work, can make the two differ by chance.
 */
export const BATTERY_MISMATCH = Object.freeze({ factor: 2, minBatteries: 1 });

interface Probe {
  key: string;
  node: string;
  kind: EnergyKind;
  /** A vehicle of a fleet given a vehicle kind. */
  vehicleKind?: VehicleEnergyKind;
  extraKind?: ExtraEnergyKind;
  f: ResolvedFigures;
  /** Watts scale: a conveyor's length in metres, a station's places, else 1. */
  scale: number;
  mode: () => Mode;
  /** Cumulative busy seconds, for a share of each step. */
  busy?: () => number;
  lastBusy: number;
  /** Cumulative metres (people). */
  walked?: () => number;
  lastWalked: number;
  /** Cumulative metres climbed upwards (shuttles that climb the rack). */
  climbed?: () => number;
  lastClimbed: number;
  vehicle?: Vehicle;
  lastPos?: Vec3;
  lastState?: string;
  /** Battery charge 0–1, for a vehicle with a battery. */
  charge?: () => number;
  lastCharge: number;
  /** Joules the battery model took out of the battery. */
  drain: number;
  track?: Track;
  J: EnergyByState;
  battery: number;
  secs: Record<Mode, number>;
  loads: number;
  metres: number;
  lifts: number;
}

/** The counters a meter divides by when not told: sinks' loads that left, and workstations' and pick areas' lines. Internal. */
export function defaultCounters(sim: Simulation): { loads: string[]; lines: string[] } {
  return {
    loads: [...sim.nodes].filter((n) => n instanceof Sink).map((n) => `${n.id}.consumed`),
    lines: [...new Set([...sim.nodes, ...sim.busySources].filter((n) => n instanceof Workstation || n instanceof PickArea).map((n) => `${(n as { id: string }).id}.lines`))],
  };
}

/** Ids that count but are not in the simulation's ids (a scenario's pick releases), by simulation. Internal: not exported from the entry point. */
export const counterOwners = new WeakMap<Simulation, ReadonlySet<string>>();

const zero = (): EnergyByState => ({ busy: 0, travel: 0, idle: 0, standby: 0, work: 0, charging: 0 });
const J_PER_KWH = 3.6e6;
/** The figures that set energy (watts and joules), beside the battery's size and efficiency. */
const POWER_KEYS = ['busy', 'travel', 'idle', 'standby', 'perLoad', 'perMetre', 'perLift', 'perMetreUp'] as const;
const OPTION_KEYS = ['model', 'interval', 'startHour', 'carbon', 'price', 'currency', 'counts', 'fleetKinds'];

/** Check the options of `recordEnergy` (those that need no simulation). */
export function validateEnergyOptions(opts: unknown): EnergyIssue[] {
  if (opts === undefined) return [];
  if (!opts || typeof opts !== 'object' || Array.isArray(opts)) return [{ path: '$', message: 'options must be an object, { model?, interval?, startHour?, carbon?, price?, currency?, counts?, fleetKinds? }' }];
  const o = opts as Record<string, unknown>;
  const out: EnergyIssue[] = [];
  for (const k of Object.keys(o)) {
    if (o[k] === undefined || OPTION_KEYS.includes(k)) continue;
    const n = OPTION_KEYS.find((x) => editDistance(k.toLowerCase(), x.toLowerCase()) <= Math.max(1, k.length / 3));
    out.push({ path: `$.${k}`, message: `is not an option${n ? ` (did you mean "${n}"?)` : ''}; options are ${OPTION_KEYS.join(', ')}` });
  }
  if (o.model !== undefined) out.push(...validateEnergyModel(o.model).map((i) => ({ path: i.path.replace(/^\$/, '$.model'), message: i.message })));
  if (o.interval !== undefined && !(typeof o.interval === 'number' && Number.isFinite(o.interval) && o.interval > 0)) out.push({ path: '$.interval', message: `must be a finite number of seconds above 0, got ${String(o.interval)}` });
  if (o.startHour !== undefined && !(typeof o.startHour === 'number' && o.startHour >= 0 && o.startHour < 24)) out.push({ path: '$.startHour', message: `must be a clock hour from 0 to under 24 (6.5 is 06:30), got ${String(o.startHour)}` });
  if (o.carbon !== undefined) out.push(...checkHourly(o.carbon, '$.carbon'));
  if (o.price !== undefined) out.push(...checkHourly(o.price, '$.price'));
  if (o.currency !== undefined && typeof o.currency !== 'string') out.push({ path: '$.currency', message: `must be a string ("EUR"), got ${typeof o.currency}` });
  if (o.counts !== undefined) {
    const c = o.counts as Record<string, unknown>;
    if (!c || typeof c !== 'object' || Array.isArray(c)) out.push({ path: '$.counts', message: 'must be an object, { loads?, lines? }' });
    else
      for (const k of Object.keys(c)) {
        if (k !== 'loads' && k !== 'lines') out.push({ path: `$.counts.${k}`, message: 'is not a count; counts are loads and lines' });
        else if (!(Array.isArray(c[k]) && (c[k] as unknown[]).every((x) => typeof x === 'string' && x))) out.push({ path: `$.counts.${k}`, message: 'must be a list of counter names ("out.consumed")' });
      }
  }
  if (o.fleetKinds !== undefined) {
    const f = o.fleetKinds as Record<string, unknown>;
    if (!f || typeof f !== 'object' || Array.isArray(f)) out.push({ path: '$.fleetKinds', message: `must be an object of vehicle kinds by fleet id ({ "forklifts": "vehicle.forklift" }), got ${f === null ? 'null' : Array.isArray(f) ? 'a list' : typeof f}` });
    else
      for (const [id, k] of Object.entries(f))
        if (!(VEHICLE_ENERGY_KINDS as readonly unknown[]).includes(k)) {
          // The nearest kind, not the first one close enough ("vehicle.forklft" is one edit from "vehicle.forklift").
          const near = typeof k === 'string' ? VEHICLE_ENERGY_KINDS.map((x) => [x, editDistance(k.toLowerCase(), x.toLowerCase())] as const).filter(([, d]) => d <= Math.max(1, k.length / 3)).sort((a, b) => a[1] - b[1])[0] : undefined;
          const n = near?.[0];
          out.push({ path: `$.fleetKinds[${JSON.stringify(id)}]`, message: `must be a vehicle kind, ${VEHICLE_ENERGY_KINDS.map((x) => `"${x}"`).join(' or ')}, got ${typeof k === 'string' ? JSON.stringify(k) : String(k)}${n ? ` (did you mean "${n}"?)` : ''}` });
        }
  }
  return out;
}

/** What an energy file holds: the model (`kinds`, `equipment`) and the options that go with it. */
export interface EnergyFile extends EnergyModel {
  interval?: number;
  startHour?: number;
  carbon?: HourlyFigure;
  price?: HourlyFigure;
  currency?: string;
  /** As `RecordEnergyOptions.fleetKinds`. */
  fleetKinds?: Record<string, VehicleEnergyKind>;
}

const FILE_KEYS = ['kinds', 'equipment', 'vehicleKinds', 'extraKinds', 'interval', 'startHour', 'carbon', 'price', 'currency', 'fleetKinds'];

/**
 * The `recordEnergy` options in an energy file (energy.json): `kinds`,
 * `equipment`, `vehicleKinds` and `extraKinds` as in a model, beside `interval`,
 * `startHour`, `carbon`, `price`, `currency` and `fleetKinds`. Throws an `EnergyModelError` naming every problem,
 * at its path in the file.
 */
export function energyOptionsFromFile(file: unknown): RecordEnergyOptions {
  if (!file || typeof file !== 'object' || Array.isArray(file)) throw new EnergyModelError([{ path: '$', message: `an energy file must be an object, { kinds?, equipment?, carbon?, price?, currency?, startHour?, interval? }` }], 'energy file');
  const f = file as Record<string, unknown>;
  const issues: EnergyIssue[] = [];
  for (const k of Object.keys(f)) {
    if (FILE_KEYS.includes(k)) continue;
    const n = FILE_KEYS.find((x) => editDistance(k.toLowerCase(), x.toLowerCase()) <= Math.max(1, k.length / 3));
    issues.push({ path: `$.${k}`, message: `is not part of an energy file${n ? ` (did you mean "${n}"?)` : ''}; it has ${FILE_KEYS.join(', ')}` });
  }
  const { kinds, equipment, vehicleKinds, extraKinds, ...others } = f;
  const rest = Object.fromEntries(Object.entries(others).filter(([k]) => FILE_KEYS.includes(k)));
  const opts = { ...rest, model: { ...(kinds !== undefined && { kinds }), ...(equipment !== undefined && { equipment }), ...(vehicleKinds !== undefined && { vehicleKinds }), ...(extraKinds !== undefined && { extraKinds }) } } as RecordEnergyOptions;
  issues.push(...validateEnergyOptions(opts).map((i) => ({ path: i.path.replace(/^\$\.model/, '$'), message: i.message })));
  if (issues.length) throw new EnergyModelError(issues, 'energy file');
  return opts;
}

/**
 * Watches a simulation and adds up the electricity each piece of equipment
 * uses; from `recordEnergy`. Read `report()` while the run goes on or after it.
 */
export class EnergyMeter {
  readonly since: number;
  readonly interval: number;
  readonly startHour: number;
  private readonly probes: Probe[] = [];
  private readonly byKey = new Map<string, Probe>();
  private readonly tracks: Probe[] = [];
  /** The track each load was last seen on, to count loads carried. */
  private readonly onTrack = new WeakMap<object, Track>();
  /** Joules by curve point, then by clock hour counted from the day the run starts. */
  private readonly cells = new Map<number, Map<number, number>>();
  private readonly loadCounters: string[];
  private readonly lineCounters: string[];
  private readonly countsAt = new Map<string, number>();
  private readonly opts: RecordEnergyOptions;
  private readonly off: () => void;
  private end: number | null = null;
  private readonly isDown: (key: string, id: string) => boolean;

  constructor(
    readonly sim: Simulation,
    opts: RecordEnergyOptions = {},
  ) {
    const issues = validateEnergyOptions(opts);
    if (issues.length) throw new EnergyModelError(issues, 'recordEnergy options');
    this.opts = opts;
    const model = opts.model ?? {};
    this.interval = opts.interval ?? 900;
    if (this.interval < sim.dt - 1e-12) throw new EnergyModelError([{ path: '$.interval', message: `must be at least the time step (dt = ${sim.dt} s), got ${this.interval}` }], 'recordEnergy options');
    this.startHour = opts.startHour ?? 0;
    this.since = sim.time;
    const fl = failures(sim);
    this.isDown = (key, id) => fl.isDown(key) || fl.isDown(id);

    const fleetKinds = opts.fleetKinds ?? {};
    const add = (key: string, node: string, kind: EnergyKind, p: Partial<Probe> & { mode: () => Mode }) => {
      const probe: Probe = { key, node, kind, f: figuresFor(model, kind, node, key, p.vehicleKind, p.extraKind), scale: 1, lastBusy: 0, lastWalked: 0, lastClimbed: 0, lastCharge: 0, drain: 0, J: zero(), battery: 0, secs: { busy: 0, travel: 0, idle: 0, standby: 0 }, loads: 0, metres: 0, lifts: 0, ...p };
      if (probe.busy) probe.lastBusy = probe.busy();
      if (probe.walked) probe.lastWalked = probe.walked();
      if (probe.climbed) probe.lastClimbed = probe.climbed();
      if (probe.charge) probe.lastCharge = probe.charge();
      this.probes.push(probe);
      this.byKey.set(key, probe);
      return probe;
    };
    const down = (n: object) => !!(n as { down?: boolean }).down;
    const seen = new Set<object>();
    const trackSet = new Set<object>(sim.tracks);
    const visit = (n: object) => {
      if (seen.has(n)) return;
      seen.add(n);
      const id = (n as { id: string }).id;
      if (trackSet.has(n)) return;
      if (n instanceof Station) {
        const servers = Number.isFinite(n.capacity) ? n.capacity : 1;
        add(id, id, 'station', { mode: () => (n.down || this.isDown(id, id) || !n.open ? 'standby' : 'idle'), busy: Number.isFinite(n.capacity) ? () => n.serverBusyTime() / servers : () => n.busy.busyTime(sim.time), scale: servers });
      } else if (n instanceof StorageAisle) {
        for (let l = 0; l < n.levels; l++) {
          const key = `${id}/shuttle/${l}`;
          const up = n.climbedTo;
          add(key, id, 'shuttle', { mode: () => (n.isShuttleDown(l) || this.isDown(key, id) ? 'standby' : 'idle'), busy: () => n.shuttleBusyTime(l), ...(up && { climbed: () => up(l) }) });
        }
        for (let i = 0; i < n.liftCount; i++) {
          const key = `${id}/lift/${i}`;
          add(key, id, 'lift', { mode: () => (n.isLiftDown(i) || this.isDown(key, id) ? 'standby' : 'idle'), busy: () => n.liftBusyTime(i) });
        }
      } else if (n instanceof Fleet) {
        // Private to the fleet: whether its vehicles run on a battery (an operations fleet with `battery`).
        const battery = n instanceof ManagedFleet && (n as unknown as { battery?: unknown }).battery !== undefined ? n : null;
        for (const v of n.vehicles) {
          const key = `${id}/vehicle/${v.index}`;
          const w = v as Vehicle & { waitingSince: number | null; moving: boolean };
          // Where it was at the end of the last step (step() moves it on after asking the mode).
          const last = { x: v.pos.x, y: v.pos.y, z: v.pos.z };
          // Driving only while on a lane or moved this step: one held at a full drop-off, with no route left, stands.
          const drove = () => w.moving || v.pos.x !== last.x || v.pos.y !== last.y || v.pos.z !== last.z;
          add(key, id, 'vehicle', {
            ...(Object.hasOwn(fleetKinds, id) && { vehicleKind: fleetKinds[id] }),
            mode: () => (v.down || this.isDown(key, id) ? 'standby' : v.state === 'loading' || v.state === 'unloading' ? 'busy' : v.state === 'idle' ? 'idle' : w.waitingSince === null && drove() ? 'travel' : 'idle'),
            vehicle: v,
            lastPos: last,
            lastState: v.state,
            ...(battery && { charge: () => battery.charge(v.index) }),
          });
        }
      } else if (n instanceof Crew) {
        for (const m of n.members) {
          const key = `${id}/person/${m.index}`;
          add(key, id, 'person', { mode: () => (this.isDown(key, id) || m.state === 'off' || m.state === 'break' ? 'standby' : m.state === 'walking' ? 'travel' : m.state === 'working' ? 'busy' : 'idle'), walked: () => m.walked });
        }
      } else if (typeof (n as Partial<BusySource>).busyTimes === 'function') {
        const kind: EnergyKind = n instanceof TruckDock ? 'dock' : n instanceof VerticalLift ? 'lift' : n instanceof Palletizer || n instanceof Depalletizer ? 'palletizer' : n instanceof LoopSorter ? 'sorter' : n instanceof Workstation ? 'workstation' : 'other';
        const src = n as BusySource;
        const keys = [...src.busyTimes(sim.time)].map(([k]) => k);
        // Equipment that names its own kind (openflow3d/equipment-extra: "stacker", "cubegrid", "tugger").
        const own = (n as { energyKind?: unknown }).energyKind;
        const extraKind = kind === 'other' && (EXTRA_ENERGY_KINDS as readonly unknown[]).includes(own) ? (own as ExtraEnergyKind) : undefined;
        for (const key of keys)
          add(key, id, kind, {
            ...(extraKind && { extraKind }),
            mode: () => (down(n) || this.isDown(key, id) ? 'standby' : 'idle'),
            busy: () => {
              for (const [k, t] of src.busyTimes(sim.time)) if (k === key) return t;
              return 0;
            },
          });
      }
    };
    for (const t of sim.tracks) {
      const p = add(t.id, t.id, 'conveyor', { mode: () => (t.down || !t.running || this.isDown(t.id, t.id) ? 'standby' : t.loads.length ? 'busy' : 'idle'), track: t, scale: t.length });
      this.tracks.push(p);
      for (const l of t.loads) this.onTrack.set(l, t);
    }
    for (const n of sim.nodes) visit(n);
    for (const s of sim.busySources) visit(s);

    // Figures for equipment that isn't there are a typo, not a silent default.
    const nodes = new Set(this.probes.map((p) => p.node));
    const unknown = Object.keys(model.equipment ?? {}).filter((k) => !this.byKey.has(k) && !nodes.has(k));
    if (unknown.length) {
      const known = [...nodes, ...this.byKey.keys()];
      throw new EnergyModelError(
        unknown.map((k) => {
          const n = known.find((x) => editDistance(k.toLowerCase(), x.toLowerCase()) <= Math.max(1, k.length / 3));
          return { path: `$.model.equipment[${JSON.stringify(k)}]`, message: `names no equipment in this simulation${n ? ` (did you mean "${n}"?)` : ''}; give a node id, or a part such as "aisle1/lift/0"` };
        }),
        'recordEnergy options',
      );
    }

    // A fleet kind for a fleet that isn't there is a typo too.
    const fleets = new Set(this.probes.filter((p) => p.kind === 'vehicle').map((p) => p.node));
    const noFleet = Object.keys(fleetKinds).filter((k) => !fleets.has(k));
    if (noFleet.length)
      throw new EnergyModelError(
        noFleet.map((k) => {
          const n = [...fleets].find((x) => editDistance(k.toLowerCase(), x.toLowerCase()) <= Math.max(1, k.length / 3));
          return { path: `$.fleetKinds[${JSON.stringify(k)}]`, message: `names no fleet in this simulation${n ? ` (did you mean "${n}"?)` : ''}; ${fleets.size ? `its fleets are ${[...fleets].join(', ')}` : 'it has no fleet'}` };
        }),
        'recordEnergy options',
      );

    const dflt = defaultCounters(sim);
    this.loadCounters = [...new Set(opts.counts?.loads ?? dflt.loads)];
    this.lineCounters = [...new Set(opts.counts?.lines ?? dflt.lines)];
    for (const c of [...this.loadCounters, ...this.lineCounters]) this.countsAt.set(c, sim.metrics.count(c));

    this.off = sim.on('activity', (a) => {
      if (this.end !== null) return;
      const p = this.byKey.get(a.actor);
      if (!p) return;
      p.loads++;
      this.work(p, p.f.perLoad, sim.time);
    });
    sim.add(this);
  }

  /** Energy of a thing done, at time t. */
  private work(p: Probe, joules: number, t: number): void {
    if (!joules) return;
    if (p.charge) {
      p.battery += joules;
      return;
    }
    p.J.work += joules;
    this.put(t, joules);
  }

  private put(t: number, joules: number): void {
    const bin = Math.max(0, Math.floor((t - this.since) / this.interval + 1e-9));
    const hour = Math.floor((this.startHour * 3600 + t) / 3600 + 1e-9);
    let m = this.cells.get(bin);
    if (!m) this.cells.set(bin, (m = new Map()));
    m.set(hour, (m.get(hour) ?? 0) + joules);
  }

  /** Called by the simulation every step. */
  step(): void {
    if (this.end !== null) return;
    const sim = this.sim;
    const dt = sim.dt;
    const mid = sim.time - dt / 2;
    let stepJ = 0;
    for (const p of this.probes) {
      const f = p.f;
      const mode = p.mode();
      let share = 0;
      if (p.busy) {
        const b = p.busy();
        share = Math.min(1, Math.max(0, (b - p.lastBusy) / dt));
        p.lastBusy = b;
      }
      const restMode: Mode = p.busy && mode !== 'standby' ? 'idle' : mode;
      const busyJ = share * dt * f.busy * p.scale;
      const restJ = (1 - share) * dt * f[restMode] * p.scale;
      p.secs.busy += share * dt;
      p.secs[restMode] += (1 - share) * dt;
      let thingsJ = 0;
      if (p.walked) {
        const w = p.walked();
        const d = Math.max(0, w - p.lastWalked);
        p.lastWalked = w;
        p.metres += d;
        thingsJ += d * f.perMetre;
      }
      if (p.climbed) {
        const c = p.climbed();
        thingsJ += Math.max(0, c - p.lastClimbed) * f.perMetreUp;
        p.lastClimbed = c;
      }
      if (p.vehicle && p.lastPos) {
        const v = p.vehicle;
        const d = Math.hypot(v.pos.x - p.lastPos.x, v.pos.y - p.lastPos.y, v.pos.z - p.lastPos.z);
        p.lastPos.x = v.pos.x;
        p.lastPos.y = v.pos.y;
        p.lastPos.z = v.pos.z;
        p.metres += d;
        thingsJ += d * f.perMetre;
        if ((v.state === 'loading' || v.state === 'unloading') && v.state !== p.lastState) {
          p.lifts++;
          thingsJ += f.perLift;
        }
        p.lastState = v.state;
      }
      if (p.track) {
        for (const l of p.track.loads)
          if (this.onTrack.get(l) !== p.track) {
            this.onTrack.set(l, p.track);
            p.loads++;
            thingsJ += f.perLoad;
          }
      }
      if (p.charge) {
        // On a battery: the vehicle's own use comes out of it; the grid pays when it is charged.
        p.battery += busyJ + restJ + thingsJ;
        const c = p.charge();
        if (c > p.lastCharge) {
          const j = ((c - p.lastCharge) * f.batteryKWh * J_PER_KWH) / f.chargeEfficiency;
          p.J.charging += j;
          stepJ += j;
        } else if (c < p.lastCharge) p.drain += (p.lastCharge - c) * f.batteryKWh * J_PER_KWH;
        p.lastCharge = c;
        continue;
      }
      if (share > 0) p.J.busy += busyJ;
      p.J[restMode] += restJ;
      p.J.work += thingsJ;
      stepJ += busyJ + restJ + thingsJ;
    }
    if (stepJ) this.put(mid, stepJ);
  }

  /** Stop measuring: the report keeps what it has, ending now. */
  stop(): void {
    if (this.end !== null) return;
    this.end = this.sim.time;
    this.off();
  }

  /** True once `stop()` has been called. */
  get stopped(): boolean {
    return this.end !== null;
  }

  /** The energy so far. Give `carbon` or `price` to see the same run with other figures. */
  report(opts: EnergyReportOptions = {}): EnergyReport {
    const issues: EnergyIssue[] = [];
    if (!opts || typeof opts !== 'object' || Array.isArray(opts)) issues.push({ path: '$', message: 'report options must be an object, { carbon?, price?, currency? }' });
    else {
      for (const k of Object.keys(opts)) if (!['carbon', 'price', 'currency'].includes(k) && (opts as Record<string, unknown>)[k] !== undefined) issues.push({ path: `$.${k}`, message: 'is not a report option; they are carbon, price and currency' });
      if (opts.carbon !== undefined) issues.push(...checkHourly(opts.carbon, '$.carbon'));
      if (opts.price !== undefined) issues.push(...checkHourly(opts.price, '$.price'));
      if (opts.currency !== undefined && typeof opts.currency !== 'string') issues.push({ path: '$.currency', message: 'must be a string ("EUR")' });
    }
    if (issues.length) throw new EnergyModelError(issues, 'energy report options');
    const carbon = opts.carbon ?? this.opts.carbon;
    const price = opts.price ?? this.opts.price;
    const currency = opts.currency ?? this.opts.currency;
    const to = this.end ?? this.sim.time;
    const from = this.since;
    const kwh = (j: number) => j / J_PER_KWH;

    const equipment: EquipmentEnergy[] = this.probes.map((p) => {
      const byState = Object.fromEntries(Object.entries(p.J).map(([k, v]) => [k, kwh(v)])) as unknown as EnergyByState;
      const total = (Object.keys(p.J) as Bucket[]).reduce((s, k) => s + p.J[k], 0);
      return {
        id: p.key,
        node: p.node,
        kind: p.kind,
        ...(p.vehicleKind && { vehicleKind: p.vehicleKind }),
        ...(p.extraKind && { extraKind: p.extraKind }),
        kWh: kwh(total),
        byState,
        seconds: { ...p.secs },
        loads: p.loads,
        metres: p.metres,
        lifts: p.lifts,
        ...(p.charge && { fromBatteryKWh: kwh(p.battery), batteryDrainKWh: kwh(p.drain) }),
      };
    });
    const byState = zero();
    for (const p of this.probes) for (const k of Object.keys(byState) as Bucket[]) byState[k] += p.J[k];
    for (const k of Object.keys(byState) as Bucket[]) byState[k] = kwh(byState[k]);
    const totalJ = this.probes.reduce((s, p) => s + (Object.keys(p.J) as Bucket[]).reduce((a, k) => a + p.J[k], 0), 0);
    const total = kwh(totalJ);
    const byKind: Partial<Record<EnergyKind, number>> = {};
    for (const k of ENERGY_KINDS) {
      const e = equipment.filter((x) => x.kind === k);
      if (e.length) byKind[k] = e.reduce((s, x) => s + x.kWh, 0);
    }

    const points = to > from ? Math.ceil((to - from) / this.interval - 1e-9) : 0;
    const curve: EnergyPoint[] = [];
    let co2 = 0;
    let cost = 0;
    for (let i = 0; i < points; i++) {
      // Both ends from i, so a point starts exactly where the one before ends.
      const a = from + i * this.interval;
      const b = Math.min(to, from + (i + 1) * this.interval);
      let j = 0;
      let g = 0;
      let c = 0;
      for (const [hour, x] of this.cells.get(i) ?? []) {
        j += x;
        if (carbon !== undefined) g += kwh(x) * hourly(carbon, hour);
        if (price !== undefined) c += kwh(x) * hourly(price, hour);
      }
      co2 += g;
      cost += c;
      curve.push({ from: a, to: b, kWh: kwh(j), kW: b > a ? kwh(j) / ((b - a) / 3600) : 0, ...(carbon !== undefined && { kgCO2: g / 1000 }), ...(price !== undefined && { cost: c }) });
    }
    let peak: EnergyReport['peak'] = null;
    for (const p of curve) if (!peak || p.kW > peak.kW) peak = { kW: p.kW, from: p.from, to: p.to };

    const counted = (names: string[]) => (names.length ? names.reduce((s, n) => s + this.sim.metrics.count(n) - (this.countsAt.get(n) ?? 0), 0) : null);
    const loads = counted(this.loadCounters);
    const lines = counted(this.lineCounters);
    const per = (n: number | null) => (n ? total / n : null);
    const model = this.opts.model ?? {};
    const kinds = new Set(this.probes.map((p) => p.kind));
    // Own figures: any watts or joules given (a battery size alone, or {}, leaves them all defaults).
    const own = (f: PowerFigures | undefined) => !!f && POWER_KEYS.some((x) => f[x] !== undefined);
    const defaults = ENERGY_KINDS.filter((k) => kinds.has(k) && !own(model.kinds?.[k]) && !this.probes.some((p) => p.kind === k && (own(model.equipment?.[p.key]) || own(model.equipment?.[p.node]) || (p.vehicleKind && own(model.vehicleKinds?.[p.vehicleKind])) || (p.extraKind && own(model.extraKinds?.[p.extraKind])))));
    const warnings: string[] = [];
    const ids = new Set([...this.sim.busySources.map((n) => (n as { id?: string }).id), ...(counterOwners.get(this.sim) ?? [])]);
    for (const [what, names] of [['loads', this.opts.counts?.loads], ['lines', this.opts.counts?.lines]] as const)
      for (const n of new Set(names ?? [])) {
        // A counter of no node in the run that never counted is most likely a typo: it would give 0 without a word.
        const owner = n.includes('.') ? n.slice(0, n.lastIndexOf('.')) : n;
        if (this.sim.metrics.count(n) || this.sim.hasId(owner) || ids.has(owner) || this.byKey.has(owner)) continue;
        const known = [...new Set([...Object.keys(this.sim.metrics.snapshot()), ...defaultCounters(this.sim)[what]])];
        const near = known.find((x) => editDistance(n.toLowerCase(), x.toLowerCase()) <= Math.max(1, n.length / 3));
        warnings.push(`counts.${what}: "${n}" was never counted in this run, and "${owner}" is no equipment in it${near ? ` (did you mean "${near}"?)` : ''}; a counter is "<node id>.<name>", such as "out.consumed"`);
      }
    for (const node of [...new Set(this.probes.filter((p) => p.charge).map((p) => p.node))]) {
      const ps = this.probes.filter((p) => p.charge && p.node === node);
      const drained = ps.reduce((s, p) => s + p.drain, 0);
      const used = ps.reduce((s, p) => s + p.battery, 0);
      const battery = ps.reduce((s, p) => s + p.f.batteryKWh, 0) / ps.length;
      // Too little used to judge yet: less than a full battery's worth either way.
      if (Math.max(drained, used) < BATTERY_MISMATCH.minBatteries * battery * J_PER_KWH) continue;
      const ratio = Math.min(drained, used) > 0 ? Math.max(drained, used) / Math.min(drained, used) : Infinity;
      if (ratio <= BATTERY_MISMATCH.factor) continue;
      const times = Number.isFinite(ratio) ? `${ratio.toFixed(1)} times` : 'far';
      warnings.push(
        `fleet "${node}": its battery model took ${kwh(drained).toFixed(2)} kWh out of the batteries (from battery.runtime in the operations file and batteryKWh ${+battery.toFixed(3)}), but the vehicles' own figures use ${kwh(used).toFixed(2)} kWh, ${times} ${drained > used ? 'less' : 'more'}. The grid figure counts what was charged, so it follows the battery model: set batteryKWh, or battery.runtime, or the vehicle watts and joules, so that the two agree (docs/energy.md)`,
      );
    }
    return {
      from,
      to,
      kWh: total,
      byKind,
      byState,
      standbyShare: total > 0 ? (byState.idle + byState.standby) / total : 0,
      loads,
      kWhPerLoad: per(loads),
      lines,
      kWhPerLine: per(lines),
      interval: this.interval,
      curve,
      peak,
      ...(carbon !== undefined && { co2: { kg: co2 / 1000, gPerKWh: total > 0 ? co2 / total : 0 } }),
      ...(price !== undefined && { cost: { total: cost, perKWh: total > 0 ? cost / total : 0, ...(currency !== undefined && { currency }) } }),
      equipment,
      defaults,
      warnings,
    };
  }
}

/**
 * Measure the electricity a run uses, from now on. Make it after the scenario
 * is built and before running; read `report()` at any time. It only watches:
 * the run's results are the same with it or without it.
 *
 * ```ts
 * const meter = recordEnergy(sim, { carbon: 300 });
 * sim.run(3600);
 * meter.report().kWh;
 * ```
 */
export function recordEnergy(sim: Simulation, opts?: RecordEnergyOptions): EnergyMeter {
  return new EnergyMeter(sim, opts);
}
