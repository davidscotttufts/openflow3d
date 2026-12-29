// openflow3d/plan (experimental): a 2D top-down plan of a running plant, for film renderers and other places with
// no GPU and no DOM. recordPlan runs a scenario once and keeps what the plan draws; drawPlan draws it at any time
// onto a 2D context, as a pure function of the time; describePlan says it in words. No three.js, no DOM, no
// validator, no clock. docs/plan.md
// The aisle's stages 2 to 5 and lift groups register themselves on import, as in the worker scripts.
import '../core/equipment/storage-front.js';
import '../core/equipment/storage-bands.js';
import '../core/equipment/storage-deep.js';
import '../core/lift-groups.js';

export { recordPlan, estimatePlan, checkPlanScenario, PLAN_MAX_LOAD_STEPS, PLAN_MAX_SAMPLES, type PlanEstimate, type RecordPlanOptions } from './record.js';
export { drawPlan, planBounds, planView, planBusyShare, PLAN_PALETTE, type DrawPlanOptions, type PlanContext, type PlanPalette } from './draw.js';
export { describePlan } from './describe.js';
export { encodePlanTrack, decodePlanTrack } from './codec.js';
export { PLAN_STATES, type PlanNode, type PlanState, type PlanStyle, type PlanTrack } from './track.js';
