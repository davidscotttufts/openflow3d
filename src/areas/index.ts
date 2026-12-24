/**
 * openflow3d/areas: areas drawn on the plan, each with live figures (OEE, scrap,
 * yield, first-time pass, counts) checked against thresholds, with a history and
 * a "last updated" age, and the time people and vehicles spent in each from
 * tracks (docs/areas.md). Experimental (v1.x).
 */
export { validateAreas, insidePolygon, areasAt, polygonArea, polygonCentroid, figureStatus, AREA_LIMITS, type Area, type AreaFigure, type AreasFile, type FigureStatus } from './areas.js';
export { LiveAreas, MAX_VALUES_PER_MESSAGE, type AreaFiguresMessage, type AreaApplyResult, type FigureNow, type LiveAreasOptions } from './live.js';
export { timeInAreas, type AreaTime, type AreaTimeOptions } from './time.js';
export { AreasEditor } from './edit.js';
export { areaPanel, sparkline } from './panel.js';
export { areasJsonSchema, areaFiguresJsonSchema } from './schema.js';
export { AREA_STATUS_TOOL, areaStatusAnswer, checkAreaStatusArgs, type AreaStatusArgs } from './tool.js';
