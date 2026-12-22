// Domain randomisation for synthetic frames: a seed and a frame number give the
// lights, material jitter, camera and distractor objects of that frame. Pure
// (no three.js): the values come out as plain numbers, are written into each
// frame's metadata, and `applyRandomisation` (render side) sets them on a view.

import { assertKnownKeys } from '../core/keys.js';
import { Rng } from '../core/rng.js';

type Range = [number, number];
type Vec = { x: number; y: number; z: number };
/** A box in world metres (y up). */
export interface Volume {
  min: Vec;
  max: Vec;
}

/** How much a material may change: each value is drawn evenly between −x and +x. */
export interface MaterialJitter {
  /** Hue shift, degrees. Default 10. */
  hue?: number;
  /** Saturation change (HSL, 0 to 1 scale). Default 0.1. */
  saturation?: number;
  /** Lightness change (HSL, 0 to 1 scale). Default 0.1. */
  lightness?: number;
  /** Roughness change (0 to 1 scale, the result kept within 0 to 1). Default 0.2. */
  roughness?: number;
}

/** What to randomise, and within which ranges. Leave a group out to keep that part of the scene as it is. */
export interface RandomiseSpec {
  /** Directional lights added to the scene, plus a scale on the scene's own lights. */
  lights?: {
    /** How many lights to add: [min, max], whole numbers. Default [1, 3]. */
    count?: Range;
    /** Intensity of each added light: [min, max]. Default [0.5, 2.5]. */
    intensity?: Range;
    /** Colour temperature in kelvin: [min, max], within 1000 to 40000. Default [2700, 6500]. */
    kelvin?: Range;
    /** Height of each light above the horizon, degrees: [min, max] within 0 to 90. Default [20, 80]. */
    elevation?: Range;
    /** Compass direction, degrees: [min, max]. Default [0, 360]. */
    azimuth?: Range;
    /** Factor on the scene's own lights: [min, max]. Default [1, 1] (unchanged). */
    existing?: Range;
  };
  /** Colour and roughness jitter, drawn separately for every material of the loads and of the equipment. */
  materials?: { loads?: MaterialJitter; equipment?: MaterialJitter };
  /** Camera placed in `volume`, looking at a point in `target`, with a roll and a field of view. */
  camera?: {
    volume: Volume;
    target: Volume;
    /** Roll about the line of sight, ± degrees. Default 0. */
    roll?: number;
    /** Vertical field of view, degrees: [min, max] within 1 to 179. Default: the view's own. */
    fov?: Range;
  };
  /** Objects that are not labelled (they hide what is behind them, like equipment). */
  distractors?: {
    /** How many: [min, max], whole numbers. */
    count: Range;
    volume: Volume;
    /** Edge length or diameter, metres: [min, max]. Default [0.2, 1]. */
    size?: Range;
    /** Default all three. */
    shapes?: ('box' | 'cylinder' | 'sphere')[];
  };
}

/** One frame's randomised values: everything needed to set the frame up again exactly. */
export interface FrameParams {
  seed: number;
  frame: number;
  lights?: {
    existingScale: number;
    added: { azimuth: number; elevation: number; direction: [number, number, number]; intensity: number; kelvin: number; colour: [number, number, number] }[];
  };
  materials?: {
    loads: { hue: number; saturation: number; lightness: number; roughness: number }[];
    equipment: { hue: number; saturation: number; lightness: number; roughness: number }[];
  };
  camera?: { position: [number, number, number]; target: [number, number, number]; roll: number; fov: number | null };
  distractors?: { shape: 'box' | 'cylinder' | 'sphere'; position: [number, number, number]; size: [number, number, number]; yaw: number; colour: [number, number, number]; roughness: number }[];
}

const SHAPES = ['box', 'cylinder', 'sphere'] as const;

function range(v: unknown, where: string, def: Range, lo = -Infinity, hi = Infinity, whole = false): Range {
  if (v === undefined) return def;
  if (!Array.isArray(v) || v.length !== 2 || !v.every((n) => typeof n === 'number' && Number.isFinite(n)) || v[0] > v[1])
    throw new Error(`randomiseFrame: ${where} must be [min, max] with min ≤ max, got ${JSON.stringify(v)}`);
  if (v[0] < lo || v[1] > hi) throw new Error(`randomiseFrame: ${where} must lie within ${lo} to ${hi}, got ${JSON.stringify(v)}`);
  if (whole && !v.every(Number.isInteger)) throw new Error(`randomiseFrame: ${where} must be whole numbers, got ${JSON.stringify(v)}`);
  return [v[0], v[1]];
}

function volume(v: unknown, where: string): Volume {
  const ok = (p: unknown) => !!p && typeof p === 'object' && ['x', 'y', 'z'].every((k) => typeof (p as Record<string, unknown>)[k] === 'number' && Number.isFinite((p as Record<string, number>)[k]));
  if (!v || typeof v !== 'object' || !ok((v as Volume).min) || !ok((v as Volume).max)) throw new Error(`randomiseFrame: ${where} must be { min: { x, y, z }, max: { x, y, z } } in metres`);
  const { min, max } = v as Volume;
  for (const k of ['x', 'y', 'z'] as const) if (min[k] > max[k]) throw new Error(`randomiseFrame: ${where}.min.${k} (${min[k]}) is more than max.${k} (${max[k]})`);
  return { min, max };
}

function jitter(v: unknown, where: string): Required<MaterialJitter> {
  if (v === undefined) v = {};
  if (!v || typeof v !== 'object') throw new Error(`randomiseFrame: ${where} must be an object { hue, saturation, lightness, roughness }`);
  assertKnownKeys(v, ['hue', 'saturation', 'lightness', 'roughness'], `randomiseFrame: ${where}`);
  const out = { hue: 10, saturation: 0.1, lightness: 0.1, roughness: 0.2, ...(v as MaterialJitter) };
  for (const [k, n] of Object.entries(out)) if (!(typeof n === 'number' && Number.isFinite(n) && n >= 0)) throw new Error(`randomiseFrame: ${where}.${k} must be a number, 0 or more, got ${String(n)}`);
  return out;
}

/** Check a randomisation spec, naming the first problem. */
export function checkRandomiseSpec(spec: RandomiseSpec): void {
  if (!spec || typeof spec !== 'object') throw new Error('randomiseFrame: spec must be an object { lights, materials, camera, distractors }');
  assertKnownKeys(spec, ['lights', 'materials', 'camera', 'distractors'], 'randomiseFrame');
  const { lights, materials, camera, distractors } = spec;
  if (lights !== undefined) {
    if (!lights || typeof lights !== 'object') throw new Error('randomiseFrame: lights must be an object');
    assertKnownKeys(lights, ['count', 'intensity', 'kelvin', 'elevation', 'azimuth', 'existing'], 'randomiseFrame: lights');
    range(lights.count, 'lights.count', [1, 3], 0, 16, true);
    range(lights.intensity, 'lights.intensity', [0.5, 2.5], 0);
    range(lights.kelvin, 'lights.kelvin', [2700, 6500], 1000, 40000);
    range(lights.elevation, 'lights.elevation', [20, 80], 0, 90);
    range(lights.azimuth, 'lights.azimuth', [0, 360]);
    range(lights.existing, 'lights.existing', [1, 1], 0);
  }
  if (materials !== undefined) {
    if (!materials || typeof materials !== 'object') throw new Error('randomiseFrame: materials must be an object { loads, equipment }');
    assertKnownKeys(materials, ['loads', 'equipment'], 'randomiseFrame: materials');
    jitter(materials.loads, 'materials.loads');
    jitter(materials.equipment, 'materials.equipment');
  }
  if (camera !== undefined) {
    if (!camera || typeof camera !== 'object') throw new Error('randomiseFrame: camera must be an object { volume, target, roll, fov }');
    assertKnownKeys(camera, ['volume', 'target', 'roll', 'fov'], 'randomiseFrame: camera');
    volume(camera.volume, 'camera.volume');
    volume(camera.target, 'camera.target');
    if (camera.roll !== undefined && !(typeof camera.roll === 'number' && camera.roll >= 0 && camera.roll <= 180)) throw new Error(`randomiseFrame: camera.roll must be degrees from 0 to 180, got ${String(camera.roll)}`);
    if (camera.fov !== undefined) range(camera.fov, 'camera.fov', [45, 45], 1, 179);
  }
  if (distractors !== undefined) {
    if (!distractors || typeof distractors !== 'object') throw new Error('randomiseFrame: distractors must be an object { count, volume, size, shapes }');
    assertKnownKeys(distractors, ['count', 'volume', 'size', 'shapes'], 'randomiseFrame: distractors');
    if (distractors.count === undefined) throw new Error('randomiseFrame: distractors.count is missing ([min, max])');
    range(distractors.count, 'distractors.count', [0, 0], 0, 1000, true);
    volume(distractors.volume, 'distractors.volume');
    range(distractors.size, 'distractors.size', [0.2, 1], 0.001);
    const s = distractors.shapes;
    if (s !== undefined && (!Array.isArray(s) || !s.length || !s.every((x) => (SHAPES as readonly string[]).includes(x))))
      throw new Error(`randomiseFrame: distractors.shapes must be a non-empty list of ${SHAPES.join(', ')}, got ${JSON.stringify(s)}`);
  }
}

/** A 32-bit seed for one part of one frame, mixed from the run seed, the frame number and the part. */
function streamSeed(seed: number, frame: number, part: number): number {
  let h = 0x811c9dc5;
  for (const v of [seed >>> 0, Math.floor(seed / 4294967296) >>> 0, frame >>> 0, part]) {
    h = Math.imul(h ^ v, 0x01000193);
    h ^= h >>> 13;
    h = Math.imul(h, 0x5bd1e995);
    h ^= h >>> 15;
  }
  return h >>> 0;
}

/**
 * RGB (0 to 1, brightest channel 1) of a black body at `kelvin`, after Tanner
 * Helland's fit, good to a few per cent from 1000 K to 40000 K.
 */
export function colourTemperature(kelvin: number): [number, number, number] {
  if (!(typeof kelvin === 'number' && kelvin >= 1000 && kelvin <= 40000)) throw new Error(`colourTemperature: kelvin must be from 1000 to 40000, got ${String(kelvin)}`);
  const t = kelvin / 100;
  const clamp = (v: number) => Math.min(255, Math.max(0, v));
  const r = t <= 66 ? 255 : clamp(329.698727446 * (t - 60) ** -0.1332047592);
  const g = t <= 66 ? clamp(99.4708025861 * Math.log(t) - 161.1195681661) : clamp(288.1221695283 * (t - 60) ** -0.0755148492);
  const b = t >= 66 ? 255 : t <= 19 ? 0 : clamp(138.5177312231 * Math.log(t - 10) - 305.0447927307);
  const m = Math.max(r, g, b);
  return [r / m, g / m, b / m];
}

/**
 * The randomised values of frame `frame` of a run with `seed`. Each group
 * (lights, materials, camera, distractors) draws from its own stream, so
 * changing one group's ranges leaves the others' values as they were.
 * `materialCounts` says how many load and equipment materials to draw jitter
 * for (renderSynthFrame counts them in the view).
 */
export function randomiseFrame(spec: RandomiseSpec, seed: number, frame: number, materialCounts: { loads: number; equipment: number } = { loads: 0, equipment: 0 }): FrameParams {
  checkRandomiseSpec(spec);
  if (!Number.isSafeInteger(seed)) throw new Error(`randomiseFrame: seed must be a whole number, got ${String(seed)}`);
  if (!(Number.isInteger(frame) && frame >= 0 && frame < 2 ** 32)) throw new Error(`randomiseFrame: frame must be a whole number, 0 or more, got ${String(frame)}`);
  if (!materialCounts || !Number.isInteger(materialCounts.loads) || !Number.isInteger(materialCounts.equipment) || materialCounts.loads < 0 || materialCounts.equipment < 0)
    throw new Error(`randomiseFrame: materialCounts must be { loads, equipment }, whole numbers 0 or more, got ${JSON.stringify(materialCounts)}`);
  const out: FrameParams = { seed, frame };
  const between = (r: Rng, [a, b]: Range) => (a === b ? a : r.range(a, b));
  const inVolume = (r: Rng, v: Volume): [number, number, number] => [between(r, [v.min.x, v.max.x]), between(r, [v.min.y, v.max.y]), between(r, [v.min.z, v.max.z])];
  const L = spec.lights;
  if (L) {
    const r = new Rng(streamSeed(seed, frame, 1));
    const [c0, c1] = range(L.count, '', [1, 3]);
    const n = r.int(c0, c1);
    const existingScale = between(r, range(L.existing, '', [1, 1]));
    const added: NonNullable<FrameParams['lights']>['added'] = [];
    for (let i = 0; i < n; i++) {
      const azimuth = between(r, range(L.azimuth, '', [0, 360]));
      const elevation = between(r, range(L.elevation, '', [20, 80]));
      const intensity = between(r, range(L.intensity, '', [0.5, 2.5]));
      const kelvin = between(r, range(L.kelvin, '', [2700, 6500]));
      const a = (azimuth * Math.PI) / 180;
      const e = (elevation * Math.PI) / 180;
      added.push({ azimuth, elevation, direction: [Math.cos(e) * Math.cos(a), Math.sin(e), Math.cos(e) * Math.sin(a)], intensity, kelvin, colour: colourTemperature(kelvin) });
    }
    out.lights = { existingScale, added };
  }
  if (spec.materials) {
    const r = new Rng(streamSeed(seed, frame, 2));
    const draw = (j: Required<MaterialJitter>, n: number) =>
      Array.from({ length: n }, () => ({ hue: between(r, [-j.hue, j.hue]), saturation: between(r, [-j.saturation, j.saturation]), lightness: between(r, [-j.lightness, j.lightness]), roughness: between(r, [-j.roughness, j.roughness]) }));
    out.materials = {
      loads: spec.materials.loads ? draw(jitter(spec.materials.loads, ''), materialCounts.loads) : [],
      equipment: spec.materials.equipment ? draw(jitter(spec.materials.equipment, ''), materialCounts.equipment) : [],
    };
  }
  if (spec.camera) {
    const r = new Rng(streamSeed(seed, frame, 3));
    const c = spec.camera;
    const position = inVolume(r, c.volume);
    const target = inVolume(r, c.target);
    if (position.every((v, i) => v === target[i])) throw new Error('randomiseFrame: camera.volume and camera.target gave the same point; the camera needs a direction to look in');
    const roll = c.roll ? r.range(-c.roll, c.roll) : 0;
    out.camera = { position, target, roll, fov: c.fov ? between(r, c.fov) : null };
  }
  if (spec.distractors) {
    const r = new Rng(streamSeed(seed, frame, 4));
    const d = spec.distractors;
    const shapes = d.shapes ?? [...SHAPES];
    const size = range(d.size, '', [0.2, 1]);
    const n = r.int(d.count[0], d.count[1]);
    out.distractors = Array.from({ length: n }, () => {
      const shape = r.pick(shapes);
      const s = between(r, size);
      const tall = shape === 'sphere' ? s : between(r, size);
      const wide = shape === 'box' ? between(r, size) : s;
      return { shape, position: inVolume(r, d.volume), size: [s, tall, wide] as [number, number, number], yaw: r.range(0, 360), colour: [r.next(), r.next(), r.next()] as [number, number, number], roughness: r.next() };
    });
  }
  return out;
}
