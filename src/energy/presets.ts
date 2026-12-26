// Low and high ends for the default figures, so the same run can be reported
// as a band instead of one figure. The ends come from the published ranges in
// docs/defaults.md; where none was found they are the default halved and
// doubled, and that page says so. The defaults themselves don't change.
import { assertKnownKeys } from '../core/keys.js';
import { ENERGY_KINDS, EXTRA_ENERGY_KINDS, EnergyModelError, VEHICLE_ENERGY_KINDS, assertEnergyModel, type EnergyKind, type EnergyModel, type ExtraEnergyKind, type PowerFigures, type VehicleEnergyKind } from './model.js';
import { energyOfScenario, type EnergyRun, type EnergyRunOptions } from './run.js';

/** One end of the band: `low` uses less energy than the defaults, `high` more. */
export type EnergyEnd = 'low' | 'high';

type Figures = Readonly<Required<Omit<PowerFigures, 'batteryKWh' | 'chargeEfficiency'>> & Pick<PowerFigures, 'batteryKWh' | 'chargeEfficiency'>>;

const f = (busy: number, travel: number, idle: number, standby: number, perLoad: number, perMetre: number, perLift: number, perMetreUp = 0): Figures => ({ busy, travel, idle, standby, perLoad, perMetre, perLift, perMetreUp });

/**
 * The default figures at the low and the high end of their published ranges
 * (docs/defaults.md lists each with its source; where none was found, about
 * half and double the default). An end never crosses the default: where a
 * default lies outside every published range, that end stays at the default.
 * Every kind has every figure, so a preset used as a model replaces all the
 * defaults. `vehicle` spans small robots to forklifts, so its band is wide;
 * `VEHICLE_ENERGY_PRESETS` has narrower ends for the vehicle kinds.
 * At the `high` end a battery vehicle's charging uses more grid energy: a
 * lower `chargeEfficiency`. The battery's size stays 24 kWh at both ends.
 *
 * ```ts
 * recordEnergy(sim, { model: ENERGY_PRESETS.low });
 * ```
 */
export const ENERGY_PRESETS: Readonly<Record<EnergyEnd, Readonly<{ kinds: Readonly<Record<EnergyKind, Figures>> }>>> = Object.freeze({
  low: Object.freeze({
    kinds: Object.freeze({
      conveyor: f(20, 0, 20, 0.5, 25, 0, 0),
      shuttle: f(750, 0, 50, 45, 1000, 0, 0, 600),
      lift: f(3000, 0, 150, 60, 10000, 0, 0),
      vehicle: { ...f(150, 100, 74, 15, 0, 200, 3000), batteryKWh: 24, chargeEfficiency: 0.95 },
      person: f(0.3, 0.3, 0.07, 0, 0, 0, 0),
      station: f(250, 0, 50, 10, 0, 0, 0),
      workstation: f(400, 0, 100, 15, 0, 0, 0),
      sorter: f(4000, 0, 2000, 100, 250, 0, 0),
      palletizer: f(2500, 0, 250, 50, 150, 0, 0),
      dock: f(750, 0, 50, 25, 0, 0, 0),
      other: f(500, 0, 50, 25, 0, 0, 0),
    }),
  }),
  high: Object.freeze({
    kinds: Object.freeze({
      conveyor: f(80, 0, 37, 2, 100, 0, 0),
      shuttle: f(3000, 0, 200, 180, 4000, 0, 0, 2400),
      lift: f(12000, 0, 600, 240, 12000, 0, 0),
      vehicle: { ...f(10000, 10000, 200, 60, 0, 800, 12000), batteryKWh: 24, chargeEfficiency: 0.7 },
      person: f(1.5, 1.5, 1.5, 0, 0, 0, 0),
      station: f(1000, 0, 200, 40, 0, 0, 0),
      workstation: f(1600, 0, 400, 60, 0, 0, 0),
      sorter: f(16000, 0, 8000, 400, 1000, 0, 0),
      palletizer: f(10000, 0, 1000, 200, 600, 0, 0),
      dock: f(3000, 0, 200, 100, 0, 0, 0),
      other: f(2000, 0, 200, 100, 0, 0, 0),
    }),
  }),
});

/**
 * The vehicle kinds' figures (`VEHICLE_ENERGY_FIGURES`) at the low and the
 * high end, as `ENERGY_PRESETS` has them for the other kinds. Narrower than
 * the `vehicle` band, since each kind is one class of vehicle: a forklift's
 * watts span the published 4 to 10 kW, a robot's are about half and double
 * the one measured robot's. `energyModelAt` and `energyRange` use them for
 * every fleet given a vehicle kind (`fleetKinds`).
 *
 * ```ts
 * energyRange(scenario, { operations, fleetKinds: { forklifts: 'vehicle.forklift' } });
 * ```
 */
export const VEHICLE_ENERGY_PRESETS: Readonly<Record<EnergyEnd, Readonly<{ vehicleKinds: Readonly<Record<VehicleEnergyKind, Readonly<Required<PowerFigures>>>> }>>> = Object.freeze({
  low: Object.freeze({
    vehicleKinds: Object.freeze({
      'vehicle.robot': Object.freeze({ ...f(75, 50, 37, 15, 0, 0, 0), batteryKWh: 1.5, chargeEfficiency: 0.95 }),
      'vehicle.forklift': Object.freeze({ ...f(4000, 4000, 100, 15, 0, 0, 0), batteryKWh: 24, chargeEfficiency: 0.95 }),
    }),
  }),
  high: Object.freeze({
    vehicleKinds: Object.freeze({
      'vehicle.robot': Object.freeze({ ...f(300, 200, 148, 60, 0, 0, 0), batteryKWh: 1.5, chargeEfficiency: 0.7 }),
      'vehicle.forklift': Object.freeze({ ...f(10000, 10000, 400, 60, 0, 0, 0), batteryKWh: 24, chargeEfficiency: 0.7 }),
    }),
  }),
});

/**
 * The extra kinds' figures (`EXTRA_ENERGY_FIGURES`: stacker cranes, cube-grid
 * robots and tugger trains of openflow3d/equipment-extra) at the low and the
 * high end, as `ENERGY_PRESETS` has them for the other kinds (docs/defaults.md
 * gives each with its source). `energyModelAt` and `energyRange` use them.
 */
export const EXTRA_ENERGY_PRESETS: Readonly<Record<EnergyEnd, Readonly<{ extraKinds: Readonly<Record<ExtraEnergyKind, Figures>> }>>> = Object.freeze({
  low: Object.freeze({
    extraKinds: Object.freeze({
      stacker: f(2200, 0, 317, 25, 0, 0, 0),
      cubegrid: f(75, 0, 37, 15, 0, 0, 0),
      tugger: f(1500, 0, 100, 15, 0, 0, 0),
    }),
  }),
  high: Object.freeze({
    extraKinds: Object.freeze({
      stacker: f(12000, 0, 1000, 100, 0, 0, 0),
      cubegrid: f(300, 0, 148, 60, 0, 0, 0),
      tugger: f(7000, 0, 400, 60, 0, 0, 0),
    }),
  }),
});

const END = (end: unknown, who: string): EnergyEnd => {
  if (end !== 'low' && end !== 'high') throw new RangeError(`${who}: end must be "low" or "high", got ${JSON.stringify(end)}`);
  return end;
};

/**
 * A model with one end of the band in place of the defaults: your own figures
 * (by kind or by equipment) stay as they are, and only the figures you left to
 * the defaults move. Without a model, the preset itself.
 */
export function energyModelAt(end: EnergyEnd, model: EnergyModel = {}): EnergyModel {
  const who = 'energyModelAt';
  END(end, who);
  assertEnergyModel(model);
  const preset = ENERGY_PRESETS[end].kinds;
  const kinds = Object.fromEntries(ENERGY_KINDS.map((k) => [k, { ...preset[k], ...model.kinds?.[k] }])) as Record<EnergyKind, PowerFigures>;
  const vehicles = VEHICLE_ENERGY_PRESETS[end].vehicleKinds;
  const vehicleKinds = Object.fromEntries(VEHICLE_ENERGY_KINDS.map((k) => [k, { ...vehicles[k], ...model.vehicleKinds?.[k] }])) as Record<VehicleEnergyKind, PowerFigures>;
  const extras = EXTRA_ENERGY_PRESETS[end].extraKinds;
  const extraKinds = Object.fromEntries(EXTRA_ENERGY_KINDS.map((k) => [k, { ...extras[k], ...model.extraKinds?.[k] }])) as Record<ExtraEnergyKind, PowerFigures>;
  return { kinds, vehicleKinds, extraKinds, ...(model.equipment && { equipment: model.equipment }) };
}

/** A run at each end of the band and at the defaults, from `energyRange`. */
export interface EnergyRange {
  low: EnergyRun;
  default: EnergyRun;
  high: EnergyRun;
}

/**
 * Run a scenario three times with the same seed: with the low ends of the
 * published ranges, with the defaults, and with the high ends. Your own
 * figures in `model` stay fixed in all three. The KPIs are the same in each:
 * the energy model changes no result. Report the energy as a band from
 * `low.report.kWh` to `high.report.kWh`.
 *
 * ```ts
 * const r = energyRange(scenario, { carbon: 250 });
 * console.log(`${r.low.report.kWh} to ${r.high.report.kWh} kWh (defaults: ${r.default.report.kWh})`);
 * ```
 */
export function energyRange(scenario: unknown, opts: EnergyRunOptions = {}): EnergyRange {
  const who = 'energyRange';
  if (!opts || typeof opts !== 'object' || Array.isArray(opts)) throw new TypeError(`${who}: options must be an object`);
  assertKnownKeys(opts, ['operations', 'seed', 'duration', 'streams', 'model', 'interval', 'startHour', 'carbon', 'price', 'currency', 'counts', 'fleetKinds'], who);
  if (opts.model !== undefined) {
    try {
      assertEnergyModel(opts.model);
    } catch (e) {
      if (e instanceof EnergyModelError) throw new EnergyModelError(e.issues, `${who} model`);
      throw e;
    }
  }
  return {
    low: energyOfScenario(scenario, { ...opts, model: energyModelAt('low', opts.model) }),
    default: energyOfScenario(scenario, opts),
    high: energyOfScenario(scenario, { ...opts, model: energyModelAt('high', opts.model) }),
  };
}
