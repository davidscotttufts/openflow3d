import type { Dist } from '../core/dist.js';
import type { KpiSpec, LoadSpec, OrdersSpec, Point } from '../scenario/spec.js';
import type { FleetBattery, VehicleAway } from './managed-fleet.js';
import type { ServiceLevel } from './ship-plan.js';
import type { StagingOptions } from './staging.js';

/** A truck booked to come; times in seconds. `TruckAppointment` has the details. */
export interface AppointmentSpec {
  id?: string;
  /** Booked arrival. */
  at: number;
  /** Seconds it arrives after `at`; below 0 is early. Default 0. */
  late?: Dist;
  /** Chance that it never comes, 0 to 1. */
  noShow?: number;
  /** Seconds it comes after it would have, on top of `late`; its booking and `leaveBy` stay. Default 0. */
  delay?: number;
  /** Loads it brings (inbound) or leaves with (outbound). Default: the dock's capacity. */
  loads?: number;
  /** At a "both" door: loads it leaves with once unloaded. Default: the dock's capacity. */
  takes?: number;
  /** Inbound: what it brings, in place of the dock's `load`. */
  load?: LoadSpec;
  /** When it has to have left; later counts in `<id>.leftLate`. */
  leaveBy?: number;
  /** In a yard: the doors it may go to. Default any that can take it. */
  doors?: string[];
  /** Only unload it, only load it, or both; required in a yard whose doors differ. */
  direction?: 'inbound' | 'outbound' | 'both';
}

/** What changes at one of the scenario's docks. */
export interface DoorSpec {
  /** "both": each truck is unloaded and then loaded again. Default: the dock's own mode. */
  mode?: 'both';
  /** Trucks booked to come to this door. */
  appointments?: AppointmentSpec[];
  /** Times (seconds) the door takes no new truck, and why. */
  closures?: { from: number; to: number; reason?: string }[];
  /**
   * Seconds between trucks that aren't booked. Default: none if the door has
   * `appointments` or belongs to a yard, else the dock's own `interval`.
   */
  interval?: Dist;
  /** Outbound and "both" doors: a floor area where loads wait for their truck. Default: they wait on the conveyor. */
  staging?: StagingOptions;
}

/** What one of the scenario's fleets needs to run: drivers, charging or both. `ManagedFleet` has the details. */
export interface FleetNeedsSpec {
  /** One person from this crew to a vehicle. */
  drivers?: {
    /** Id of the scenario's crew. */
    crew: string;
    crewSkill?: string;
    crewPriority?: number;
    /** Seconds to get on and be ready to drive. Default 10. */
    boardTime?: number;
  };
  battery?: FleetBattery;
  /** Times a vehicle isn't used: maintenance, a daily check, or before it is hired. It finishes its job first. */
  away?: VehicleAway[];
}

/** More about one of the scenario's crews. */
export interface CrewNeedsSpec {
  /** Shifts of one person (from 0), in place of the crew's: [start, end] seconds of the day, as in the scenario. */
  hours?: { person: number; shifts: [number, number][] }[];
  /** Times one person (from 0) isn't there, on top of the crew's shifts: someone who comes later or leaves early. */
  away?: { person: number; from: number; to?: number; reason?: string }[];
}

/** Stock of one of the scenario's storage aisles that isn't to be picked from the start of the run. */
export interface HoldSpec {
  /** Such as "damaged" or "quality check". */
  reason: string;
  /** Share of the loads in stock at the start, drawn at random. */
  share?: number;
  /** Or all loads of these items. */
  skus?: string[];
  /** Seconds at which they can be picked again. Default: never. */
  until?: number;
}

/** Plans orders onto the trucks booked at some doors. `ShipPlan` has the details. */
export interface ShippingSpec {
  id: string;
  /** Ids of docks that load trucks, each with `staging` and booked trucks with a `leaveBy`. */
  doors: string[];
  services: ServiceLevel[];
  /** Release orders together every `every` seconds: those due to leave within `ahead` seconds. Default: each when it is placed. */
  waves?: { every: number; ahead: number };
  /** True: trucks wait for all their orders. Default false: they leave at `leaveBy`. */
  hold?: boolean;
}

/** One queue of trucks for several of the scenario's docks. */
export interface YardSpec {
  id: string;
  /** Ids of the docks. */
  doors: string[];
  appointments?: AppointmentSpec[];
  /** Seconds between trucks that aren't booked. Needs doors of one kind. */
  interval?: Dist;
  firstAt?: number;
  /** Which waiting truck goes first. Default "arrival". */
  serve?: 'arrival' | 'leaveBy';
  /** Which free door it gets: the first listed (default), or the one free the longest. */
  doorChoice?: 'listed' | 'idle';
}

/** Rack aisles that people walk with a pick list: person-to-goods picking. */
export interface PickAreaSpec {
  id: string;
  /** Where the front cross-aisle meets the first aisle's centre line. */
  position: Point;
  /** Degrees, as in a scenario. */
  yaw?: number;
  aisles: number;
  bays: number;
  levels?: number;
  bayPitch?: number;
  aislePitch?: number;
  crossAisle?: number;
  /** Id of the scenario's crew that picks. */
  crew: string;
  crewPriority?: number;
  /** A skill a picker must have. */
  crewSkill?: string;
  /** Seconds per line, at its place. Default 12. */
  pickTime?: Dist;
  /** Seconds at the desk before a tour. Default 180. */
  setupTime?: number;
  /** Seconds at the desk after a tour. Default 20. */
  dropTime?: number;
  /** [x, z] offset where tours start and end. Default [-2, 0]. */
  desk?: [number, number];
  /** Orders on one tour, at most. Default 1. */
  batch?: number;
  /** Seconds to wait for a full batch before a picker is called (from when the oldest order not on a tour came). Default 0. */
  batchWait?: number;
  route?: 'serpentine' | 'return' | 'short';
  slotting?: 'spread' | 'near';
  /** Id of the scenario's node each picked order goes to, as one load. */
  output?: string;
  load?: LoadSpec;
}

/** One order that is known beforehand, such as one from a warehouse system. */
export interface ListedOrder {
  /** Its number there; unique in the list. Default: its place in the list, from 1. */
  id?: string;
  /** Seconds at which it comes in. */
  at: number;
  /** The item of each line. */
  skus: string[];
  /** Id of the booked truck it goes on. If that can't take it (full, gone or never comes), the next one that can does. Default: the plan chooses. */
  truck?: string;
}

/** Orders picked by people in a pick area: drawn at random (`rate` and `skus`), or a `list`. */
export interface PickOrdersSpec extends Omit<OrdersSpec, 'type' | 'release' | 'rate' | 'skus'> {
  rate?: OrdersSpec['rate'];
  skus?: OrdersSpec['skus'];
  /** The orders themselves, in place of `rate`, `lines` and `skus`. */
  list?: ListedOrder[];
  /** Id of the pick area. */
  area: string;
  /** Id of the shipping plan that puts them on trucks. The area needs an `output` that leads to its doors. */
  shipping?: string;
}

/**
 * An operations file: how a scenario's site is run, kept beside the scenario,
 * which stays as it is and still runs alone. Experimental (v1.x).
 */
export interface OperationsSpec {
  $schema?: string;
  /** Format version. */
  operations: 1;
  name?: string;
  description?: string;
  /** By the id of a dock in the scenario. */
  docks?: Record<string, DoorSpec>;
  /** By the id of a fleet in the scenario. */
  fleets?: Record<string, FleetNeedsSpec>;
  /** By the id of a crew in the scenario. */
  crews?: Record<string, CrewNeedsSpec>;
  /** By the id of a storage aisle in the scenario. */
  stock?: Record<string, { hold: HoldSpec[] }>;
  yards?: YardSpec[];
  pickAreas?: PickAreaSpec[];
  shipping?: ShippingSpec[];
  orders?: PickOrdersSpec[];
  /** Added to the scenario's own KPIs. */
  kpis?: KpiSpec[];
}
