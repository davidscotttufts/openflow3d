// attachCameras: check the cameras file and the options, then draw the
// cameras in a FlowView. Apart from three.ts so that pages whose cameras were
// checked when they were built (scene-cameras.js) carry no validator.
import type { FlowView } from '../three/view.js';
import { ScenarioError } from '../scenario/error.js';
import type { CamerasFile } from './spec.js';
import { CameraLayer, type CameraLayerOptions } from './three.js';
import { validateCameras } from './validate.js';

/**
 * Draw a cameras file's cameras in a FlowView and make them clickable: a
 * click on a camera (or its button in the keyboard list) glides into its
 * view. The file is checked first (`validateCameras`, against `scenario` if
 * given); a `ScenarioError` lists its problems.
 *
 * ```ts
 * const cams = attachCameras(view, camerasFile, { scenario });
 * await cams.enter('dock-north');
 * await cams.back();
 * ```
 */
export function attachCameras(view: FlowView, file: CamerasFile, opts: CameraLayerOptions = {}): CameraLayer {
  if (!view || typeof view.on !== 'function' || !view.perspective) throw new TypeError('attachCameras: view must be a FlowView');
  if (!opts || typeof opts !== 'object') throw new TypeError('attachCameras: options must be an object');
  const known = ['scenario', 'visibility', 'glide', 'coneLength', 'labels', 'list', 'bar', 'barPosition', 'clicks', 'hideSensitive', 'describe', 'strings', 'clock'];
  if (opts.clicks !== undefined && typeof opts.clicks !== 'boolean') throw new TypeError(`attachCameras: clicks must be true or false, got ${JSON.stringify(opts.clicks)}`);
  for (const k of Object.keys(opts)) if (!known.includes(k)) throw new RangeError(`attachCameras: unknown option "${k}" (options: ${known.join(', ')})`);
  if (opts.glide !== undefined && !(typeof opts.glide === 'number' && opts.glide >= 0 && opts.glide <= 10)) throw new RangeError(`attachCameras: glide must be seconds from 0 to 10, got ${String(opts.glide)}`);
  if (opts.barPosition !== undefined && opts.barPosition !== 'top' && opts.barPosition !== 'bottom') throw new RangeError(`attachCameras: barPosition must be 'top' or 'bottom', got ${JSON.stringify(opts.barPosition)}`);
  if (opts.coneLength !== undefined && !(typeof opts.coneLength === 'number' && opts.coneLength > 0 && opts.coneLength <= 100)) throw new RangeError(`attachCameras: coneLength must be metres above 0 (at most 100), got ${String(opts.coneLength)}`);
  const issues = validateCameras(file, opts.scenario === undefined ? null : opts.scenario);
  if (issues.length) throw new ScenarioError(issues);
  return new CameraLayer(view, file, opts);
}
