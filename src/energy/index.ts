// openflow3d/energy (experimental): the electricity a run uses and the CO₂ that
// goes with it. A meter watches a simulation and adds up each piece of
// equipment's energy from what the engine already records (states, busy time,
// distance driven, the tasks begun); it changes no result. Not part of
// openflow3d.js or any page bundle.
import '../core/aisle-stages.js';
export {
  DEFAULT_ENERGY_FIGURES,
  ENERGY_KINDS,
  VEHICLE_ENERGY_FIGURES,
  VEHICLE_ENERGY_KINDS,
  EXTRA_ENERGY_FIGURES,
  EXTRA_ENERGY_KINDS,
  EnergyModelError,
  assertEnergyModel,
  validateEnergyModel,
  type EnergyIssue,
  type EnergyKind,
  type EnergyModel,
  type HourlyFigure,
  type PowerFigures,
  type VehicleEnergyKind,
  type ExtraEnergyKind,
} from './model.js';
export {
  BATTERY_MISMATCH,
  EnergyMeter,
  energyOptionsFromFile,
  type EnergyFile,
  recordEnergy,
  validateEnergyOptions,
  type EnergyByState,
  type EnergyPoint,
  type EnergyReport,
  type EnergyReportOptions,
  type EquipmentEnergy,
  type RecordEnergyOptions,
} from './meter.js';
export { compareEnergy, energyCSV, energyFigures, energyOfScenario, replicateEnergy, type EnergyRun, type EnergyRunOptions } from './run.js';
export { ENERGY_PRESETS, VEHICLE_ENERGY_PRESETS, EXTRA_ENERGY_PRESETS, energyModelAt, energyRange, type EnergyEnd, type EnergyRange } from './presets.js';
