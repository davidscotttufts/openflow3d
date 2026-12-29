// openflow3d/network (experimental): capacity curves of a building for
// network-planning tools, and their demand forecasts read back. No DOM.
import '../core/aisle-stages.js';
export {
  capacityCurve,
  runCurveJob,
  shiftSeconds,
  type CapacityCurveOptions,
  type CapacityCurveResult,
  type CurveCosts,
  type CurveJob,
  type CurveMetadata,
  type CurveOption,
  type CurvePoint,
  type CurveSample,
  type CurveSite,
  type ShiftPattern,
} from './curve.js';
export { demandGenerators, scaleDemand, type DemandGenerator } from './demand.js';
export {
  CapacityCurveError,
  capacityCurveCsv,
  capacityCurveFile,
  capacityCurveJson,
  curveBands,
  curveRows,
  readCapacityCurve,
  type CapacityBand,
  type CapacityCurveFile,
  type CapacityRow,
} from './format.js';
export {
  ForecastError,
  capacityPlanCsv,
  forecastArrivals,
  planCapacity,
  readDemandForecast,
  type CapacityPlan,
  type DemandForecast,
  type ForecastPeriod,
  type PeriodPlan,
  type PlanCapacityOptions,
  type ReadForecastOptions,
} from './forecast.js';
export { capacityCurveJsonSchema } from './schema.js';
export { curveWorkers, handleCurveJob, type CurveReply, type CurveRequest, type CurveWorker } from './workers.js';
