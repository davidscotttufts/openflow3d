// openflow3d/delivery: multi-stop delivery load plans. Validates a plan of
// mixed-case pallets, builds each pallet bottom up, unloads it stop by stop
// counting rehandles, checks stacking rules (heights, weights, support), and
// draws it in three.js (with three passed in). Not part of openflow3d.js or
// any page bundle.
export {
  validateLoadPlan,
  assertLoadPlan,
  loadPlanFromCsv,
  LoadPlanError,
  DELIVERY_TOLERANCE,
  DELIVERY_SUPPORT_TOLERANCE,
  LOAD_PLAN_LIMITS,
  LOAD_PLAN_CSV_COLUMNS,
  type LoadPlan,
  type PalletSpec,
  type CaseSpec,
  type CompartmentSpec,
  type TrailerSpec,
  type LoadPlanIssue,
  type LoadPlanOptions,
} from './plan.js';
export { caseBox, footprintOverlap, restsOn, blockingCases, buildOrder, type Box, type BlockRule } from './geometry.js';
export {
  simulateDelivery,
  buildPallets,
  deliveryConservation,
  deliveryCsv,
  checkDelivery,
  DEFAULT_DELIVERY_TIMING,
  type DeliveryTrips,
  type DeliveryEvent,
  type AccessModel,
  type DeliveryCheck,
  palletPlaces,
  type DeliveryOptions,
  type DeliveryTiming,
  type DeliveryResult,
  type StopResult,
  type DeliveryCount,
  type PalletBuild,
  type DeliveryConservation,
  type StopStacking,
} from './unload.js';
export {
  checkStacking,
  recheckStacking,
  stackingRulesIssues,
  DEFAULT_SUPPORT_FRACTION,
  type StackingRules,
  type PalletStackingRule,
  type StackingCode,
  type StackingFinding,
  type StackingCase,
  type StackingPallet,
  type StackingReport,
  type StackingCheck,
} from './stacking.js';
export { DELIVERY_TIMING_PRESETS } from './timing-presets.js';
export { improveLoadPlan, accessMoves, type ImproveOptions, type PlanImprovement } from './improve.js';
export { deliveryObjects, type DeliveryThree, type DeliveryObjects, type DeliveryObjectsOptions, type DeliveryHighlight } from './three.js';
