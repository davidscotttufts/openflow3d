// Step into a camera in VR: stand where the camera is, facing where it looks.
import type { FlowXR } from '../xr/session.js';
import type { CameraLayer } from './three.js';

/**
 * In a VR session (openflow3d/xr), put the viewer's eyes at a camera's place,
 * facing the way it looks (its pan; a headset keeps its own tilt and roll),
 * with the comfort fade. Returns false at table scale or after the session.
 *
 * ```ts
 * const xr = await enterXR(view);
 * stepIntoCamera(xr, cams, 'dock-north');
 * ```
 */
export function stepIntoCamera(xr: Pick<FlowXR, 'standAt'>, layer: Pick<CameraLayer, 'poseOf'>, id: string): boolean {
  if (!xr || typeof xr.standAt !== 'function') throw new TypeError('stepIntoCamera: xr must be a session from enterXR (openflow3d/xr)');
  const p = layer.poseOf(id);
  return xr.standAt({ x: p.position[0], y: p.position[1], z: p.position[2], heading: (p.pan * Math.PI) / 180 });
}
