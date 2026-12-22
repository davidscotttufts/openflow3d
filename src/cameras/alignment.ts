// Saving how a camera was lined up with its real picture into the cameras
// file, the picture's delay, and reading a camera's `stream` reference. No
// DOM and no three.js.
import type { PoseSolution } from './align-pose.js';
import type { LensCalibration } from './align-lens.js';
import type { AlignmentSpec, CameraSpec, CamerasFile, LensSpec } from './spec.js';

/** The kinds of live picture a `stream` reference can name. */
export type StreamKind = 'whep' | 'hls' | 'mjpeg' | 'file';

/**
 * What a camera's `stream` names: `{ kind, url }` for `whep:<url>`,
 * `hls:<url>`, `mjpeg:<url>` or `file:<url>`, or `{ id }` for anything else
 * (an id the host turns into a source with `hostSource`).
 */
export function parseStream(stream: string): { kind: StreamKind; url: string } | { id: string } {
  if (typeof stream !== 'string' || !stream) throw new TypeError('parseStream: stream must be a non-empty string');
  const m = /^(whep|hls|mjpeg|file):(.+)$/i.exec(stream);
  return m ? { kind: m[1]!.toLowerCase() as StreamKind, url: m[2]! } : { id: stream };
}

/** What to save with `applyAlignment`: a solved pose, a measured lens, a delay, or any of them. */
export interface AlignmentUpdate {
  /** From `solveCameraPose`, with the point pairs it was solved from. */
  pose?: PoseSolution & { points: NonNullable<AlignmentSpec['points']> };
  /** From `calibrateLens` (the lens is then marked as from a checkerboard). */
  lens?: LensCalibration;
  /** Seconds the picture runs behind the plant (from the delay setting or `delayFromEvent`). */
  delay?: number;
  /** When; default now. */
  at?: string;
}

/**
 * A copy of the cameras file with a camera lined up: a solved pose goes into
 * its position, pan, tilt and roll (a `target` is replaced by them); a
 * measured lens into its lens (the near distance is kept); the points, the
 * error, the lens's source and the delay into its `alignment`. An attached
 * camera's pose rides its equipment, so only its lens and delay can be
 * saved here.
 */
export function applyAlignment(file: CamerasFile, cameraId: string, update: AlignmentUpdate): CamerasFile {
  const W = 'applyAlignment';
  if (!file || typeof file !== 'object' || !Array.isArray(file.list)) throw new TypeError(`${W}: file must be a cameras file { cameras: 1, list: [...] }`);
  if (!update || typeof update !== 'object') throw new TypeError(`${W}: update must be { pose?, lens?, delay? }`);
  for (const k of Object.keys(update)) if (!['pose', 'lens', 'delay', 'at'].includes(k)) throw new RangeError(`${W}: unknown field "${k}" (fields: pose, lens, delay, at)`);
  const copy = JSON.parse(JSON.stringify(file)) as CamerasFile;
  const cam = copy.list.find((c) => c.id === cameraId);
  if (!cam) throw new RangeError(`${W}: no camera "${cameraId}" (cameras: ${copy.list.map((c) => c.id).join(', ')})`);
  const a: AlignmentSpec = { ...cam.alignment };
  if (update.pose) {
    if (cam.mount?.type === 'attached') throw new RangeError(`${W}: camera "${cameraId}" is attached to "${cam.mount.to}"; its pose rides the equipment, so only its lens and delay can be saved`);
    const p = update.pose.pose;
    if (!p || !Array.isArray(p.position) || ![...p.position, p.pan, p.tilt, p.roll].every(Number.isFinite)) throw new TypeError(`${W}: pose must be a solveCameraPose result`);
    if (!Array.isArray(update.pose.points) || update.pose.points.length < 4) throw new RangeError(`${W}: pose.points must be the 4 or more point pairs it was solved from`);
    const r = (x: number, k = 1e6) => Math.round(x * k) / k;
    cam.position = [r(p.position[0]), r(p.position[1]), r(p.position[2])];
    delete cam.target;
    cam.pan = r(wrap(p.pan));
    cam.tilt = r(p.tilt);
    cam.roll = r(wrap(p.roll));
    // A PTZ head keeps its limits: the solved pan and tilt are its home.
    a.points = update.pose.points.map((q) => ({ image: [q.image[0], q.image[1]], world: [q.world[0], q.world[1], q.world[2]] }));
    a.error = Math.round(update.pose.rms * 1000) / 1000;
  }
  if (update.lens) {
    const l = update.lens.lens;
    if (!l || !(l.fx > 0 && l.fy > 0)) throw new TypeError(`${W}: lens must be a calibrateLens result`);
    const lens: LensSpec = { fx: l.fx, fy: l.fy, cx: l.cx, cy: l.cy, width: l.width, height: l.height, distortion: l.distortion };
    if (cam.lens?.near !== undefined) lens.near = cam.lens.near;
    cam.lens = lens;
    a.lens = 'checkerboard';
  } else if (update.pose && a.lens === undefined) a.lens = 'spec';
  if (update.delay !== undefined) {
    if (!(typeof update.delay === 'number' && Number.isFinite(update.delay) && Math.abs(update.delay) <= 86400)) throw new RangeError(`${W}: delay must be seconds from -86400 to 86400, got ${String(update.delay)}`);
    a.delay = update.delay;
  }
  a.at = update.at ?? new Date().toISOString();
  cam.alignment = a;
  return copy;
}

const wrap = (deg: number) => ((((deg + 180) % 360) + 360) % 360) - 180;

/** Seconds a camera's picture runs behind the plant, from its alignment (default 0). */
export const cameraDelay = (cam: Pick<CameraSpec, 'alignment'>): number => cam.alignment?.delay ?? 0;

/**
 * The twin's time (seconds) that a frame shows: its wall-clock time (ms
 * since 1970) less the delay, counted from `epoch`, the wall-clock time at
 * which the twin's time was 0.
 */
export const frameSimTime = (frameWallMs: number, epoch: number, delay: number): number => (frameWallMs - epoch) / 1000 - delay;

/**
 * "Sync on this event": the delay that makes a moment picked in the video
 * (its frame's wall-clock time) and the same moment in the twin (its time)
 * line up. Pick something easy to see in both, such as a tote passing a
 * photo-eye.
 */
export function delayFromEvent(frameWallMs: number, simTime: number, epoch: number): number {
  if (![frameWallMs, simTime, epoch].every((x) => typeof x === 'number' && Number.isFinite(x))) throw new TypeError('delayFromEvent: frameWallMs, simTime and epoch must be numbers');
  return (frameWallMs - epoch) / 1000 - simTime;
}
