/**
 * Fit tools (`openflow3d/fit`, experimental): measure a plant's 3D model
 * against a simulated layout, on plain numbers and triangles. Rest on a
 * surface, centre in guides, fit heights, and a gap report with suggested
 * changes as data. No three.js, no DOM. See docs/fit.md.
 */
export { FIT_ITEM_KINDS, FIT_LIMITS, type FitBounds, type FitItem, type FitItemKind, type FitMesh, type FitVec3 } from './spec.js';
export { fitMesh, joinMeshes, meshBounds, meshFromGlb, meshFromParts, placeMesh, type FitPart, type FitPlacement, type GlbTriangles } from './mesh.js';
export { SurfaceIndex, buildSurfaceIndex, type RayHit, type SurfaceIndexOptions } from './surface.js';
export { restAlong, restHeight, type RestAlongOptions, type RestOptions, type RestResult, type RestSample } from './rest.js';
export { centreAlong, guideCentre, type CentreAlongOptions, type CentreOptions, type CentreResult, type CentreSample } from './centre.js';
export { fitHeights, heightAt, simplifyHeights, type FitHeightsOptions, type FitHeightsResult, type FittedPoint, type HeightPoint } from './heights.js';
export { conveyorLikeSurfaces, type ConveyorLikeOptions, type ConveyorLikeResult, type ConveyorLikeSurface } from './surfaces.js';
export { gapReport, type FitGap, type FitItemSummary, type FitSuggestion, type FitUncovered, type GapReport, type GapReportOptions } from './report.js';
export { scenarioItems } from './scenario.js';
