// What may leave the page: sensitive cameras are left out of every export,
// page bundle, shared session and assistant answer unless the host says so.
// No DOM and no three.js.
import { isSensitive } from './model.js';
import type { CamerasFile } from './spec.js';

/** Options for anything that sends cameras out of the page. */
export interface CameraExportOptions {
  /** Keep sensitive cameras (security cameras by default). Default false. */
  includeSensitive?: boolean;
  /** Keep each camera's `stream` reference. Default true (a saved file needs them); page bundles pass false, since a built page plays no video. */
  includeStreams?: boolean;
}

/**
 * A copy of the cameras file for export: sensitive cameras are left out
 * unless `includeSensitive` is true. Zones and occluders are kept. Use it
 * wherever a cameras file is saved, bundled into a page or sent on.
 */
export function camerasForExport(file: CamerasFile, opts: CameraExportOptions = {}): CamerasFile {
  if (!file || typeof file !== 'object' || !Array.isArray(file.list)) throw new TypeError('camerasForExport: file must be a cameras file { cameras: 1, list: [...] }');
  if (opts.includeSensitive !== undefined && typeof opts.includeSensitive !== 'boolean') throw new TypeError(`camerasForExport: includeSensitive must be true or false, got ${String(opts.includeSensitive)}`);
  if (opts.includeStreams !== undefined && typeof opts.includeStreams !== 'boolean') throw new TypeError(`camerasForExport: includeStreams must be true or false, got ${String(opts.includeStreams)}`);
  const copy = JSON.parse(JSON.stringify(file)) as CamerasFile;
  if (!opts.includeSensitive) copy.list = copy.list.filter((c) => !isSensitive(c));
  if (opts.includeStreams === false) for (const c of copy.list) delete c.stream;
  return copy;
}

/** The cameras file as JSON text for saving (sensitive cameras left out unless allowed), with a trailing newline. */
export function exportCameras(file: CamerasFile, opts: CameraExportOptions = {}): string {
  return `${JSON.stringify(camerasForExport(file, opts), null, 2)}\n`;
}

/** How many cameras in the file are sensitive. */
export const sensitiveCount = (file: Pick<CamerasFile, 'list'>): number => file.list.filter((c) => isSensitive(c)).length;
