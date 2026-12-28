// openflow3d/interop: equipment records (OpenEBF) as an Asset Administration
// Shell environment (AAS metamodel 3.0, JSON) and as NGSI-LD entities, and
// back; scenario nodes and their connections as NGSI-LD. No DOM: Node and
// browser. docs/interop.md
import '../core/aisle-stages.js';
export { toAas, fromAas, validateAas, type AasEnvironment, type AasShell, type AasSubmodel, type AasSubmodelElement, type AasConceptDescription, type AasReference, type AasKey, type AasLangString, type AasOptions } from './aas.js';
export { toNgsiLd, fromNgsiLd, validateNgsiLd, NGSI_LD_CORE_CONTEXT, type NgsiLdEntity, type NgsiLdOptions } from './ngsi-ld.js';
export { INTEROP_NAMESPACE, type InteropIssue } from './common.js';
