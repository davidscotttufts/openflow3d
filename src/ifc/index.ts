// openflow3d/ifc: building import from IFC (IFC2x3 and IFC4) into a plan-level
// skeleton beside a Layout, and a 3D backdrop. Needs the optional package web-ifc.
import '../core/aisle-stages.js';
export {
  importIfc,
  IFC_KINDS,
  IFC_LIMITS,
  type IfcImport,
  type IfcImportOptions,
  type IfcLayout,
  type IfcKind,
  type IfcSource,
  type IfcChunkReader,
  type IfcProgress,
  type IfcGeoreference,
  type BuildingPlan,
  type BuildingStorey,
  type BuildingObstacle,
  type BuildingDoor,
  type BuildingZone,
} from './read.js';
export { backdropGlb, backdropObject, type IfcBackdrop, type IfcBackdropMesh, type IfcBackdropOptions, type BackdropThree } from './backdrop.js';
export { IfcReaderMissingError, IfcReaderVersionError, WEB_IFC_RANGE, WEB_IFC_VERSION, type WebIfcModule } from './load.js';
export { buildingIssues, type BuildingIssue, type BuildingIssueOptions } from './check.js';
