// The energy model: what each kind of equipment draws, with generic default
// figures, and the checks on a model given as plain data (an energy.json file).
import { editDistance } from '../core/keys.js';

/** The kinds of equipment the energy model knows, each with its own default figures. */
export type EnergyKind = 'conveyor' | 'shuttle' | 'lift' | 'vehicle' | 'person' | 'station' | 'workstation' | 'sorter' | 'palletizer' | 'dock' | 'other';

/** Every kind, in the order reports list them. */
export const ENERGY_KINDS: readonly EnergyKind[] = ['conveyor', 'shuttle', 'lift', 'vehicle', 'person', 'station', 'workstation', 'sorter', 'palletizer', 'dock', 'other'];

/**
 * What one piece of equipment draws. Watts are while in that state; joules
 * are for each thing it does. Conveyors give their watts per metre of conveyor.
 * A station's watts are for each of its places (its `capacity`). Every figure is 0 or more.
 */
export interface PowerFigures {
  /** Watts while working: processing, handling, a shuttle or lift moving, a conveyor carrying a load. */
  busy?: number;
  /** Watts while a vehicle drives or a person walks (on top of `perMetre`). */
  travel?: number;
  /** Watts while switched on with nothing to do: idle, waiting for a load, blocked, a conveyor running empty. */
  idle?: number;
  /** Watts while off: outside a shift, closed, on a break, or down. */
  standby?: number;
  /** Joules for each load it moves or works on: a shuttle or lift trip, a vehicle's move, a station's process, a sorter ride, a person's task, each load carried onto a conveyor. */
  perLoad?: number;
  /** Joules for each metre driven or walked (vehicles and people). */
  perMetre?: number;
  /** Joules for each time a vehicle picks a load up or sets one down. */
  perLift?: number;
  /**
   * Joules for each metre a shuttle climbs upwards (shuttles that climb the rack, `shuttle.change: "climb"`; since 1.4),
   * on top of its `busy` watts while it climbs.
   */
  perMetreUp?: number;
  /** Vehicles with a battery (an operations fleet with `battery`): the battery's size in kWh. */
  batteryKWh?: number;
  /** Vehicles with a battery: the share of the energy from the grid that ends up in the battery, above 0 and at most 1. */
  chargeEfficiency?: number;
}

/**
 * Narrower kinds of vehicle, each with its own cited default figures
 * (`VEHICLE_ENERGY_FIGURES`). A fleet uses one only when the energy options
 * name it (`RecordEnergyOptions.fleetKinds`); otherwise its vehicles use the
 * `vehicle` figures. Reports still count these vehicles under `vehicle`.
 */
export type VehicleEnergyKind = 'vehicle.robot' | 'vehicle.forklift';

/** Every vehicle kind a fleet can be given, in the order docs list them. */
export const VEHICLE_ENERGY_KINDS: readonly VehicleEnergyKind[] = ['vehicle.robot', 'vehicle.forklift'];

/**
 * The equipment of openflow3d/equipment-extra (experimental), each with its own
 * cited default figures (`EXTRA_ENERGY_FIGURES`): `stacker` (a stacker crane),
 * `cubegrid` (each cube-grid robot) and `tugger` (each tugger train). Reports
 * count them under `other`, with `extraKind` on each piece of equipment.
 */
export type ExtraEnergyKind = 'stacker' | 'cubegrid' | 'tugger';

/** Every extra kind, in the order docs list them. */
export const EXTRA_ENERGY_KINDS: readonly ExtraEnergyKind[] = ['stacker', 'cubegrid', 'tugger'];

/** A model as given: figures by kind and by equipment, each overriding the default figures field by field. */
export interface EnergyModel {
  /** Figures for every piece of equipment of a kind. */
  kinds?: Partial<Record<EnergyKind, PowerFigures>>;
  /**
   * Figures for the vehicles of every fleet given a vehicle kind in
   * `fleetKinds`, over that kind's defaults (`VEHICLE_ENERGY_FIGURES`). Those
   * vehicles don't use `kinds.vehicle`; `equipment` still wins over both.
   */
  vehicleKinds?: Partial<Record<VehicleEnergyKind, PowerFigures>>;
  /**
   * Figures for every stacker crane, cube-grid robot or tugger train
   * (openflow3d/equipment-extra), over that kind's defaults
   * (`EXTRA_ENERGY_FIGURES`); `kinds.other` doesn't apply to them, and
   * `equipment` still wins.
   */
  extraKinds?: Partial<Record<ExtraEnergyKind, PowerFigures>>;
  /**
   * Figures for one piece of equipment, by its id: a node id ("pick1", "aisle1": all its shuttles and lifts)
   * or one part, spelled as a failure target ("aisle1/lift/0", "amr/vehicle/2", "crew/person/0").
   * A part's figures win over its node's, which win over its kind's.
   */
  equipment?: Record<string, PowerFigures>;
}

/** Grams of CO₂ per kWh, or a price per kWh: one figure, or 24, one for each hour of the day from midnight. */
export type HourlyFigure = number | readonly number[];

/** A problem with an energy model or its options, at a JSON path ("$.kinds.lift.busy"). */
export interface EnergyIssue {
  path: string;
  message: string;
}

const FIGURES = ['busy', 'travel', 'idle', 'standby', 'perLoad', 'perMetre', 'perLift', 'perMetreUp', 'batteryKWh', 'chargeEfficiency'] as const;
const BATTERY = new Set(['batteryKWh', 'chargeEfficiency']);

/**
 * The default figures, by kind. They are generic assumptions, rounded, for a
 * first look only: they describe no real product. Replace them with the
 * figures of your own equipment (`EnergyModel.kinds` or `.equipment`).
 * Conveyor watts are per metre of conveyor.
 */
export const DEFAULT_ENERGY_FIGURES: Readonly<Record<EnergyKind, Readonly<Required<Omit<PowerFigures, 'batteryKWh' | 'chargeEfficiency'>> & Pick<PowerFigures, 'batteryKWh' | 'chargeEfficiency'>>>> = Object.freeze({
  conveyor: { busy: 40, travel: 0, idle: 20, standby: 1, perLoad: 50, perMetre: 0, perLift: 0, perMetreUp: 0 },
  shuttle: { busy: 1500, travel: 0, idle: 100, standby: 90, perLoad: 2000, perMetre: 0, perLift: 0, perMetreUp: 1200 },
  lift: { busy: 6000, travel: 0, idle: 300, standby: 120, perLoad: 11000, perMetre: 0, perLift: 0, perMetreUp: 0 },
  vehicle: { busy: 300, travel: 150, idle: 100, standby: 30, perLoad: 0, perMetre: 400, perLift: 6000, perMetreUp: 0, batteryKWh: 24, chargeEfficiency: 0.85 },
  person: { busy: 1, travel: 1, idle: 0.3, standby: 0, perLoad: 0, perMetre: 0, perLift: 0, perMetreUp: 0 },
  station: { busy: 500, travel: 0, idle: 100, standby: 20, perLoad: 0, perMetre: 0, perLift: 0, perMetreUp: 0 },
  workstation: { busy: 800, travel: 0, idle: 200, standby: 30, perLoad: 0, perMetre: 0, perLift: 0, perMetreUp: 0 },
  sorter: { busy: 8000, travel: 0, idle: 4000, standby: 200, perLoad: 500, perMetre: 0, perLift: 0, perMetreUp: 0 },
  palletizer: { busy: 5000, travel: 0, idle: 500, standby: 100, perLoad: 300, perMetre: 0, perLift: 0, perMetreUp: 0 },
  dock: { busy: 1500, travel: 0, idle: 100, standby: 50, perLoad: 0, perMetre: 0, perLift: 0, perMetreUp: 0 },
  other: { busy: 1000, travel: 0, idle: 100, standby: 50, perLoad: 0, perMetre: 0, perLift: 0, perMetreUp: 0 },
});

/**
 * The default figures of each vehicle kind (docs/defaults.md gives the source
 * of each). Rounded, generic, and for a first look only. The watts are measured
 * whole-vehicle draws, so the per-metre and per-lift figures are 0: driving and
 * lifting are already in `travel` and `busy`.
 *
 * - `vehicle.robot`: a small automated guided vehicle or mobile robot carrying a
 *   tote or a shelf, with a battery of 1.5 kWh.
 * - `vehicle.forklift`: a battery counterbalance forklift with a 24 kWh battery.
 */
export const VEHICLE_ENERGY_FIGURES: Readonly<Record<VehicleEnergyKind, Readonly<Required<PowerFigures>>>> = Object.freeze({
  'vehicle.robot': Object.freeze({ busy: 150, travel: 100, idle: 74, standby: 30, perLoad: 0, perMetre: 0, perLift: 0, perMetreUp: 0, batteryKWh: 1.5, chargeEfficiency: 0.85 }),
  'vehicle.forklift': Object.freeze({ busy: 7000, travel: 7000, idle: 200, standby: 30, perLoad: 0, perMetre: 0, perLift: 0, perMetreUp: 0, batteryKWh: 24, chargeEfficiency: 0.85 }),
});

/**
 * The default figures of each extra kind (docs/defaults.md gives the source of
 * each). Rounded, generic, and for a first look only. Their busy watts hold the
 * whole draw while working (a crane's travel and lift, a robot's driving and
 * lifting, a train's round), so their per-load figures are 0.
 */
export const EXTRA_ENERGY_FIGURES: Readonly<Record<ExtraEnergyKind, Readonly<Required<Omit<PowerFigures, 'batteryKWh' | 'chargeEfficiency'>>>>> = Object.freeze({
  stacker: Object.freeze({ busy: 6000, travel: 0, idle: 500, standby: 50, perLoad: 0, perMetre: 0, perLift: 0, perMetreUp: 0 }),
  cubegrid: Object.freeze({ busy: 150, travel: 0, idle: 74, standby: 30, perLoad: 0, perMetre: 0, perLift: 0, perMetreUp: 0 }),
  tugger: Object.freeze({ busy: 3000, travel: 0, idle: 200, standby: 30, perLoad: 0, perMetre: 0, perLift: 0, perMetreUp: 0 }),
});

/** Figures with every field set, as the meter uses them. */
export type ResolvedFigures = Required<Omit<PowerFigures, 'batteryKWh' | 'chargeEfficiency'>> & { batteryKWh: number; chargeEfficiency: number };

const typeName = (v: unknown): string => (v === null ? 'null' : Array.isArray(v) ? 'a list' : typeof v === 'number' && !Number.isFinite(v) ? String(v) : typeof v);
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const near = (k: string, known: readonly string[]): string => {
  const n = known.find((x) => editDistance(k.toLowerCase(), x.toLowerCase()) <= Math.max(1, k.length / 3));
  return n ? ` (did you mean "${n}"?)` : '';
};

function checkFigures(f: unknown, path: string, kind: EnergyKind | undefined, out: EnergyIssue[]): void {
  if (!isObject(f)) {
    out.push({ path, message: `must be an object of figures (${FIGURES.join(', ')}), got ${typeName(f)}` });
    return;
  }
  for (const [k, v] of Object.entries(f)) {
    const at = `${path}.${k}`;
    if (!(FIGURES as readonly string[]).includes(k)) {
      out.push({ path: at, message: `is not a figure${near(k, FIGURES)}; figures are ${FIGURES.join(', ')}` });
      continue;
    }
    if (kind && kind !== 'vehicle' && BATTERY.has(k)) {
      out.push({ path: at, message: `is for vehicles with a battery, not for the kind "${kind}"` });
      continue;
    }
    if (!(typeof v === 'number' && Number.isFinite(v) && v >= 0)) {
      out.push({ path: at, message: `must be a finite number, 0 or more, got ${typeof v === 'string' ? JSON.stringify(v) : typeName(v)}` });
      continue;
    }
    if (k === 'chargeEfficiency' && !(v > 0 && v <= 1)) out.push({ path: at, message: `must be above 0 and at most 1 (a share, 0.85 for 85%), got ${v}` });
    if (k === 'batteryKWh' && v === 0) out.push({ path: at, message: 'must be above 0 (the battery\'s size in kWh)' });
  }
}

/** Problems with an energy model given as plain data; empty when it is fine. */
export function validateEnergyModel(model: unknown): EnergyIssue[] {
  const out: EnergyIssue[] = [];
  if (!isObject(model)) return [{ path: '$', message: `an energy model must be an object, { kinds?, equipment?, vehicleKinds?, extraKinds? }, got ${typeName(model)}` }];
  for (const k of Object.keys(model)) if (k !== 'kinds' && k !== 'equipment' && k !== 'vehicleKinds' && k !== 'extraKinds') out.push({ path: `$.${k}`, message: `is not part of an energy model${near(k, ['kinds', 'equipment', 'vehicleKinds', 'extraKinds'])}; it has kinds, equipment, vehicleKinds and extraKinds` });
  if (model.kinds !== undefined) {
    if (!isObject(model.kinds)) out.push({ path: '$.kinds', message: `must be an object of figures by kind, got ${typeName(model.kinds)}` });
    else
      for (const [k, f] of Object.entries(model.kinds)) {
        if (!(ENERGY_KINDS as readonly string[]).includes(k)) out.push({ path: `$.kinds.${k}`, message: `is not a kind of equipment${near(k, ENERGY_KINDS)}; kinds are ${ENERGY_KINDS.join(', ')}` });
        else checkFigures(f, `$.kinds.${k}`, k as EnergyKind, out);
      }
  }
  if (model.vehicleKinds !== undefined) {
    if (!isObject(model.vehicleKinds)) out.push({ path: '$.vehicleKinds', message: `must be an object of figures by vehicle kind (${VEHICLE_ENERGY_KINDS.join(', ')}), got ${typeName(model.vehicleKinds)}` });
    else
      for (const [k, f] of Object.entries(model.vehicleKinds)) {
        const at = `$.vehicleKinds[${JSON.stringify(k)}]`;
        if (!(VEHICLE_ENERGY_KINDS as readonly string[]).includes(k)) out.push({ path: at, message: `is not a vehicle kind${near(k, VEHICLE_ENERGY_KINDS)}; vehicle kinds are ${VEHICLE_ENERGY_KINDS.join(', ')}` });
        else checkFigures(f, at, 'vehicle', out);
      }
  }
  if (model.extraKinds !== undefined) {
    if (!isObject(model.extraKinds)) out.push({ path: '$.extraKinds', message: `must be an object of figures by extra kind (${EXTRA_ENERGY_KINDS.join(', ')}), got ${typeName(model.extraKinds)}` });
    else
      for (const [k, f] of Object.entries(model.extraKinds)) {
        const at = `$.extraKinds.${k}`;
        if (!(EXTRA_ENERGY_KINDS as readonly string[]).includes(k)) out.push({ path: at, message: `is not an extra kind${near(k, EXTRA_ENERGY_KINDS)}; extra kinds are ${EXTRA_ENERGY_KINDS.join(', ')}` });
        else checkFigures(f, at, 'other', out);
      }
  }
  if (model.equipment !== undefined) {
    if (!isObject(model.equipment)) out.push({ path: '$.equipment', message: `must be an object of figures by equipment id, got ${typeName(model.equipment)}` });
    else for (const [id, f] of Object.entries(model.equipment)) checkFigures(f, `$.equipment[${JSON.stringify(id)}]`, undefined, out);
  }
  return out;
}

/** An energy model or its options that are not valid; `issues` lists every problem. */
export class EnergyModelError extends Error {
  constructor(
    readonly issues: EnergyIssue[],
    what = 'energy model',
  ) {
    super(`Invalid ${what}:\n${issues.map((i) => `  ${i.path}: ${i.message}`).join('\n')}`);
    this.name = 'EnergyModelError';
  }
}

/** The model, checked: throws an `EnergyModelError` listing every problem. */
export function assertEnergyModel(model: unknown): EnergyModel {
  const issues = validateEnergyModel(model);
  if (issues.length) throw new EnergyModelError(issues);
  return model as EnergyModel;
}

/**
 * The figures one piece of equipment uses: the default for its kind, then the kind's, its node's and its own.
 * A vehicle of a fleet given a vehicle kind starts from that kind's defaults and figures instead.
 */
export function figuresFor(model: EnergyModel, kind: EnergyKind, node: string, key: string, vehicleKind?: VehicleEnergyKind, extraKind?: ExtraEnergyKind): ResolvedFigures {
  const d = vehicleKind ? VEHICLE_ENERGY_FIGURES[vehicleKind] : extraKind ? EXTRA_ENERGY_FIGURES[extraKind] : DEFAULT_ENERGY_FIGURES[kind];
  return {
    batteryKWh: DEFAULT_ENERGY_FIGURES.vehicle.batteryKWh as number,
    chargeEfficiency: DEFAULT_ENERGY_FIGURES.vehicle.chargeEfficiency as number,
    ...d,
    ...(vehicleKind ? model.vehicleKinds?.[vehicleKind] : extraKind ? model.extraKinds?.[extraKind] : model.kinds?.[kind]),
    ...(node !== key ? model.equipment?.[node] : undefined),
    ...model.equipment?.[key],
  } as ResolvedFigures;
}

/** Problems with a carbon intensity or a price: one figure, 0 or more, or 24 of them. */
export function checkHourly(v: unknown, path: string): EnergyIssue[] {
  const ok = (x: unknown) => typeof x === 'number' && Number.isFinite(x) && x >= 0;
  if (typeof v === 'number') return ok(v) ? [] : [{ path, message: `must be a finite number, 0 or more, got ${v}` }];
  if (Array.isArray(v)) {
    if (v.length !== 24) return [{ path, message: `must have 24 figures, one for each hour of the day from midnight, got ${v.length}` }];
    const bad = v.findIndex((x) => !ok(x));
    return bad < 0 ? [] : [{ path: `${path}[${bad}]`, message: `must be a finite number, 0 or more, got ${typeName(v[bad])}` }];
  }
  return [{ path, message: `must be a number, or a list of 24 (one for each hour of the day from midnight), got ${typeName(v)}` }];
}

/** The figure for a clock hour (0–23) of a profile. */
export function hourly(v: HourlyFigure, hour: number): number {
  return typeof v === 'number' ? v : (v[((hour % 24) + 24) % 24] as number);
}
