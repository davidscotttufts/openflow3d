// Cameras as OpenUSD camera prims: text (USDA) for a stage of their own or to
// put into another export, time-sampled for cameras carried by equipment, and
// a USDZ of the scene with the cameras in it. Sensitive cameras are left out
// unless `includeSensitive`.
import type { Object3D, Scene } from 'three';
import type { Timeline } from '../core/timeline.js';
import type { Simulation } from '../core/simulation.js';
import { flattenForExport, type UsdzOptions } from '../three/usd.js';
import { type CameraLens, type CameraPose, cameraName, cameraPose, isSensitive, lensOf, poseAxes } from './model.js';
import type { CameraSpec, CamerasFile } from './spec.js';
import { cameraObject } from './three.js';

/** Film width used for the lens attributes, mm; only the ratios matter for what the camera sees. */
const FILM = 36;

export interface CameraUsdOptions {
  /** Keep sensitive cameras. Default false. */
  includeSensitive?: boolean;
  /** Where attached cameras' equipment is (a still). */
  sim?: Simulation | null;
  /** Prim path of the scope the cameras go in. Default "/World/Cameras". */
  scope?: string;
}

const num = (v: number) => {
  const r = Math.round(v * 1e6) / 1e6;
  return String(Object.is(r, -0) ? 0 : r);
};
const safeName = (id: string) => {
  const s = id.replace(/[^A-Za-z0-9_]/g, '_');
  return /^[A-Za-z_]/.test(s) ? s : `_${s}`;
};
const str = (s: string) => JSON.stringify(s);

/** Prim names for the cameras, in order: cleaned up, and made unique with _2, _3, … where two clean up the same. */
function primNames(cams: readonly CameraSpec[]): string[] {
  const used = new Map<string, number>();
  const taken = new Set(cams.map((c) => safeName(c.id)));
  return cams.map((c) => {
    const base = safeName(c.id);
    let n = used.get(base) ?? 0;
    used.set(base, n + 1);
    if (!n) return base;
    let name: string;
    do name = `${base}_${++n}`;
    while (taken.has(name));
    used.set(base, n);
    taken.add(name);
    return name;
  });
}

/** The scope path as prim names: each part cleaned up as a prim name. */
const scopeParts = (scope: string | undefined) => (scope ?? '/World/Cameras').split('/').filter(Boolean).map(safeName);

/** A pose as a USD transform (row vectors: right, up, back, position; USD cameras look down −Z). */
export function poseMatrixUsd(p: CameraPose): string {
  const { right: r, up: u, forward: f } = poseAxes(p);
  const [x, y, z] = p.position;
  return `( (${num(r[0])}, ${num(r[1])}, ${num(r[2])}, 0), (${num(u[0])}, ${num(u[1])}, ${num(u[2])}, 0), (${num(-f[0])}, ${num(-f[1])}, ${num(-f[2])}, 0), (${num(x)}, ${num(y)}, ${num(z)}, 1) )`;
}

/** The lens as UsdGeomCamera attributes (apertures and focal length in mm on a 36 mm film; offsets for the principal point). */
export function lensAttributesUsd(lens: CameraLens): Record<string, number> {
  const s = FILM / lens.width; // mm a pixel, across
  const focal = lens.fx * s;
  return {
    focalLength: focal,
    horizontalAperture: FILM,
    verticalAperture: (focal * lens.height) / lens.fy,
    horizontalApertureOffset: (lens.width / 2 - lens.cx) * s,
    verticalApertureOffset: ((lens.cy - lens.height / 2) * focal) / lens.fy,
  };
}

function cameraPrim(c: CameraSpec, name: string, transform: string, indent: string): string {
  const lens = lensOf(c);
  const a = lensAttributesUsd(lens);
  const lines = [
    `${indent}def Camera ${str(name)} (`,
    `${indent}    customData = { string openflow3dId = ${str(c.id)} }`,
    `${indent})`,
    `${indent}{`,
    `${indent}    token projection = "perspective"`,
    ...Object.entries(a).map(([k, v]) => `${indent}    float ${k} = ${num(v)}`),
    `${indent}    float2 clippingRange = (${num(lens.near)}, 2000)`,
    `${indent}    string openflow3d:name = ${str(cameraName(c))}`,
    `${indent}    token openflow3d:kind = ${str(c.kind)}`,
    `${indent}    int2 openflow3d:resolution = (${lens.width}, ${lens.height})`,
  ];
  if (lens.distortion) {
    lines.push(`${indent}    token openflow3d:distortion:model = ${str(lens.distortion.model)}`);
    for (const [k, v] of Object.entries(lens.distortion)) if (k !== 'model') lines.push(`${indent}    float openflow3d:distortion:${k} = ${num(v as number)}`);
  }
  lines.push(transform, `${indent}    uniform token[] xformOpOrder = ["xformOp:transform"]`, `${indent}}`);
  return lines.join('\n');
}

const pick = (file: CamerasFile, include: boolean) => file.list.filter((c) => include || !isSensitive(c));

/**
 * The cameras as a USD scope of `def Camera` prims (USDA text, no stage
 * header): place it in a stage that is Y up in metres. Attached cameras are
 * placed where their equipment is in `sim`.
 */
export function cameraPrimsUsda(file: CamerasFile, opts: CameraUsdOptions = {}): string {
  const scope = scopeParts(opts.scope);
  const cams = pick(file, opts.includeSensitive === true);
  const names = primNames(cams);
  const ind = (n: number) => '    '.repeat(n);
  const depth = scope.length;
  const body = cams.map((c, i) => cameraPrim(c, names[i]!, `${ind(depth)}    matrix4d xformOp:transform = ${poseMatrixUsd(cameraPose(c, opts.sim ?? null))}`, ind(depth))).join('\n');
  let text = body;
  for (let i = depth - 1; i >= 0; i--) text = `${ind(i)}def Scope ${str(scope[i]!)}\n${ind(i)}{\n${text}\n${ind(i)}}`;
  return text;
}

/** A whole USDA stage (Y up, metres) with only the cameras. */
export function camerasStageUsda(file: CamerasFile, opts: CameraUsdOptions = {}): string {
  return `#usda 1.0\n(\n    defaultPrim = "World"\n    metersPerUnit = 1\n    upAxis = "Y"\n)\n\n${cameraPrimsUsda(file, opts)}\n`;
}

export interface AnimatedCameraUsdOptions {
  includeSensitive?: boolean;
  /** Simulated seconds of the first frame. Default 0. */
  start?: number;
  /** Simulated seconds of the last frame. */
  end: number;
  /** Frames a second. Default 10. */
  fps?: number;
  scope?: string;
}

/**
 * A USDA stage with the cameras time-sampled over a run: cameras carried by
 * equipment (`mount.type: "attached"`) get one transform sample a frame
 * (time code k is simulated time start + k / fps, as openflow3d's animated
 * export); fixed and PTZ cameras one value. The timeline is seeked (and left
 * at the last frame).
 */
export function animatedCamerasUsda(file: CamerasFile, timeline: Pick<Timeline<unknown>, 'seek'>, opts: AnimatedCameraUsdOptions): string {
  const start = opts.start ?? 0;
  const fps = opts.fps ?? 10;
  if (!(Number.isFinite(opts?.end) && opts.end >= start)) throw new RangeError(`animatedCamerasUsda: end must be seconds, at or after start (${start}), got ${String(opts?.end)}`);
  if (!(fps > 0 && fps <= 240)) throw new RangeError(`animatedCamerasUsda: fps must be above 0 and at most 240, got ${opts.fps}`);
  const frames = Math.floor((opts.end - start) * fps + 1e-9) + 1;
  if (frames > 100_000) throw new RangeError(`animatedCamerasUsda: ${frames} frames is over the limit of 100,000; lower fps or the time span`);
  const cams = pick(file, opts.includeSensitive === true);
  const moving = cams.filter((c) => c.mount?.type === 'attached');
  const samples = new Map<string, string[]>(moving.map((c) => [c.id, []]));
  for (let k = 0; k < frames && moving.length; k++) {
    const sim = timeline.seek(start + k / fps);
    for (const c of moving) samples.get(c.id)!.push(`${k}: ${poseMatrixUsd(cameraPose(c, sim))}`);
  }
  const scope = scopeParts(opts.scope);
  const names = primNames(cams);
  const depth = scope.length;
  const ind = (n: number) => '    '.repeat(n);
  const body = cams
    .map((c, i) => {
      const s = samples.get(c.id);
      const t = s ? `${ind(depth)}    matrix4d xformOp:transform.timeSamples = {\n${s.map((x) => `${ind(depth)}        ${x},`).join('\n')}\n${ind(depth)}    }` : `${ind(depth)}    matrix4d xformOp:transform = ${poseMatrixUsd(cameraPose(c, null))}`;
      return cameraPrim(c, names[i]!, t, ind(depth));
    })
    .join('\n');
  let text = body;
  for (let i = depth - 1; i >= 0; i--) text = `${ind(i)}def Scope ${str(scope[i]!)}\n${ind(i)}{\n${text}\n${ind(i)}}`;
  return `#usda 1.0\n(\n    defaultPrim = "World"\n    endTimeCode = ${frames - 1}\n    framesPerSecond = ${num(fps)}\n    metersPerUnit = 1\n    startTimeCode = 0\n    timeCodesPerSecond = ${num(fps)}\n    upAxis = "Y"\n    customLayerData = { double simulationStart = ${num(start)} }\n)\n\n${text}\n`;
}

/**
 * The scene as a USDZ file (as `exportUSDZ`), with each camera as a USD
 * camera prim instead of its drawn body and cone. Sensitive cameras are left
 * out unless `includeSensitive`.
 */
export async function exportUSDZWithCameras(scene: Scene | Object3D, file: CamerasFile, opts: UsdzOptions & { includeSensitive?: boolean; sim?: Simulation | null } = {}): Promise<Uint8Array> {
  const { includeSensitive, sim, ...usdz } = opts;
  const extra = /^camera:|^cameras$|^camera-coverage$/;
  const exclude = usdz.exclude ? new RegExp(`(?:${usdz.exclude.source})|(?:${extra.source})`, usdz.exclude.flags.replace(/[gy]/g, '')) : extra;
  const flat = flattenForExport(scene, { ...usdz, exclude });
  for (const c of pick(file, includeSensitive === true)) flat.add(cameraObject(c, cameraPose(c, sim ?? null)));
  const { USDZExporter } = await import('three/examples/jsm/exporters/USDZExporter.js');
  return new USDZExporter().parseAsync(flat, { quickLookCompatible: false } as never);
}
