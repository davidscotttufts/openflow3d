/**
 * openflow3d/building: a building's sensors (doors, heating and cooling,
 * lighting, weather) and rules over them in a small JSON language with
 * conditions that hold over time, checked on the clock to the second, each alert
 * with the energy, CO₂ and cost it wasted (docs/building.md). Experimental (v1.x).
 */
export { validateBuilding, SENSOR_KINDS, BUILDING_LIMITS, type BuildingFile, type Sensor, type SensorKind, type Rule, type Condition, type ReadingValue, type AlertLevel } from './model.js';
export { BuildingRules, MAX_READINGS_PER_MESSAGE, type BuildingAlert, type BuildingRulesOptions, type BuildingReadingsMessage, type ReadingsApplyResult } from './rules.js';
export { buildingJsonSchema, buildingReadingsJsonSchema } from './schema.js';
