// openflow3d/xr: a FlowView in VR or AR (WebXR). Loaded on its own, on demand:
// nothing of it is in openflow3d.js or the page scripts. The session logic
// (moving, turning, the table, the clock, the menu) is in logic.ts, plain
// TypeScript without three.js or WebXR.
export { enterXR, exitXR, currentXR, xrSupport, type FlowXR, type XROptions, type XRRideOptions, type XRSupport, type XRSupportCode, type XRSupportOptions, type XRSystemLike } from './session.js';
export { type XRStrings, defaultXRStrings } from './strings.js';
export type { XRRig, XRVec, TablePlacement, RideMotion, XRMenuAction } from './logic.js';
