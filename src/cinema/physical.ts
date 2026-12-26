// A physical camera for a shot: focal length, sensor, f-stop, focus distance,
// shutter angle and roll, and the optics that turn them into a field of view,
// a depth of field and an exposure time. No three.js, no DOM: every function
// here is plain arithmetic on its arguments.
//
// Lengths of the lens and sensor are millimetres (focal length, sensor size,
// circle of confusion); distances in the scene are metres; angles are degrees.
//
// The formulas are the standard thin-lens ones, as in S. F. Ray, "Applied
// Photographic Optics" (3rd ed., Focal Press, 2002), ch. 22, and R. Kingslake,
// "Optics in Photography" (SPIE, 1992), ch. 5:
//
//   angle of view      α = 2·atan(d / 2f)            d: the sensor's size that way
//   hyperfocal         H = f² / (N·c) + f            N: f-stop, c: circle of confusion
//   near limit         Dn = s·(H − f) / (H + s − 2f) s: focus distance
//   far limit          Df = s·(H − f) / (H − s)      (endless when s ≥ H)
//   blur circle        b = f²·|z − s| / (N·z·(s − f)) of a point at z, on the sensor
//   exposure time      t = (shutter angle / 360) / fps
import { type Keyed, type Vec3, keyedAt } from './math.js';

/** A named sensor format. */
export type SensorFormat = 'full-frame' | 'super35' | 'aps-c' | 'micro-four-thirds' | '1-inch';

/**
 * The size of each named sensor format, `[width, height]` in millimetres.
 * These are the usual nominal sizes of the formats: full frame 36 × 24
 * (ISO 1007, 135 film); Super 35 24.89 × 18.66 (the 4-perforation camera
 * aperture of SMPTE ST 59, style C); APS-C 23.6 × 15.7; Micro Four Thirds
 * 17.3 × 13.0 (the Four Thirds standard); 1-inch type 13.2 × 8.8.
 */
export const SENSOR_FORMATS: Readonly<Record<SensorFormat, readonly [number, number]>> = {
  'full-frame': [36, 24],
  super35: [24.89, 18.66],
  'aps-c': [23.6, 15.7],
  'micro-four-thirds': [17.3, 13],
  '1-inch': [13.2, 8.8],
};

/** Every named sensor format, for validation and menus. */
export const SENSOR_NAMES: readonly SensorFormat[] = ['full-frame', 'super35', 'aps-c', 'micro-four-thirds', '1-inch'];

/** A sensor: a named format, or its `[width, height]` in millimetres. */
export type Sensor = SensorFormat | readonly [number, number];

/** What a shot may say about its camera, with the range of each number (mm, f-number, m, degrees, degrees). */
export const PHYSICAL_RANGES = {
  focalLength: [1, 2000],
  fStop: [0.5, 128],
  focus: [0.01, 100000],
  shutterAngle: [1, 360],
  roll: [-360, 360],
  sensor: [1, 200],
} as const;

/** The physical camera fields of a shot, in the order the checks read them. */
export const PHYSICAL_FIELDS = ['focalLength', 'sensor', 'fStop', 'focus', 'shutterAngle', 'roll'] as const;

/**
 * The physical camera of a shot. Every field is optional, and a shot with
 * none of them is drawn as it always was. Numbers are constants or
 * `[time, value]` keys in absolute simulation time, like a shot's `fov`.
 */
export interface PhysicalCamera {
  /** Focal length, mm. Sets the field of view with `sensor`; it wins over `fov` when both are given. */
  focalLength?: Keyed;
  /** The sensor: a named format or `[widthMm, heightMm]`. Default 'full-frame'. */
  sensor?: Sensor;
  /** The f-stop (f-number). With `focalLength` it gives the depth of field, in place of the look's `blur`. */
  fStop?: Keyed;
  /** What is sharp: a distance from the camera in metres (a number or keys), or a point `[x, y, z]` or named target to focus on. Default: what the shot looks at. */
  focus?: Keyed | readonly [number, number, number] | string;
  /** Shutter angle, degrees (180 is the film standard): how long each frame is exposed, for motion blur. */
  shutterAngle?: Keyed;
  /** Roll about the viewing direction, degrees: positive turns the camera clockwise, seen from behind it. */
  roll?: Keyed;
}

const DEG = Math.PI / 180;
const positive = (fn: string, name: string, v: number) => {
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) throw new RangeError(`${fn}: ${name} must be a number > 0, got ${String(v)}`);
};

/** A sensor's `[width, height]` in millimetres. Default 'full-frame'. Throws on a name it does not know. */
export function sensorSize(sensor: Sensor = 'full-frame'): readonly [number, number] {
  const s = typeof sensor === 'string' ? SENSOR_FORMATS[sensor] : sensor;
  if (!Array.isArray(s) || s.length !== 2 || !(s[0] > 0 && s[1] > 0 && Number.isFinite(s[0] + s[1]))) throw new RangeError(`sensorSize: sensor must be one of ${SENSOR_NAMES.join(', ')}, or [widthMm, heightMm] with both > 0, got ${JSON.stringify(sensor)}`);
  return [s[0], s[1]];
}

/**
 * The part of a sensor a picture of `aspect` (width / height) uses,
 * `[width, height]` in millimetres: a wider picture keeps the sensor's width
 * and crops its height, a narrower one keeps the height and crops the width,
 * as a camera does when it records 16:9 on a 3:2 sensor. Without `aspect`,
 * the whole sensor.
 */
export function sensorArea(sensor: Sensor = 'full-frame', aspect?: number): readonly [number, number] {
  const [w, h] = sensorSize(sensor);
  if (aspect === undefined) return [w, h];
  positive('sensorArea', 'aspect', aspect);
  return aspect >= w / h ? [w, w / aspect] : [h * aspect, h];
}

/** The angle of view, degrees, of a lens of `focalLength` mm across `size` mm of sensor: 2·atan(size / 2f). */
export function angleOfView(focalLength: number, size: number): number {
  positive('angleOfView', 'focalLength', focalLength);
  positive('angleOfView', 'size', size);
  return (2 * Math.atan(size / (2 * focalLength))) / DEG;
}

/** The focal length, mm, that sees `angle` degrees across `size` mm of sensor: size / (2·tan(angle / 2)). */
export function focalLengthFor(angle: number, size: number): number {
  if (typeof angle !== 'number' || !(angle > 0 && angle < 180)) throw new RangeError(`focalLengthFor: angle must be between 0 and 180 degrees, got ${String(angle)}`);
  positive('focalLengthFor', 'size', size);
  return size / (2 * Math.tan((angle * DEG) / 2));
}

/** The vertical field of view, degrees (what a shot's `fov` is), of a lens on a sensor, for a picture of `aspect` (default: the sensor's own). */
export const verticalFov = (focalLength: number, sensor: Sensor = 'full-frame', aspect?: number): number => angleOfView(focalLength, sensorArea(sensor, aspect)[1]);

/** The horizontal field of view, degrees, of a lens on a sensor, for a picture of `aspect` (default: the sensor's own). */
export const horizontalFov = (focalLength: number, sensor: Sensor = 'full-frame', aspect?: number): number => angleOfView(focalLength, sensorArea(sensor, aspect)[0]);

/**
 * The circle of confusion of a sensor, mm: the largest blur that still looks
 * sharp. By the common convention it is the sensor's diagonal / 1500 (about
 * 0.029 mm on full frame, where 0.03 mm is the figure usually quoted).
 */
export function circleOfConfusion(sensor: Sensor = 'full-frame'): number {
  const [w, h] = sensorSize(sensor);
  return Math.hypot(w, h) / 1500;
}

/**
 * The hyperfocal distance, metres: focused there, everything from half that
 * distance to the horizon is sharp. H = f² / (N·c) + f, with the focal length
 * `focalLength` and the circle of confusion `coc` in mm.
 */
export function hyperfocal(focalLength: number, fStop: number, coc: number): number {
  positive('hyperfocal', 'focalLength', focalLength);
  positive('hyperfocal', 'fStop', fStop);
  positive('hyperfocal', 'coc', coc);
  return ((focalLength * focalLength) / (fStop * coc) + focalLength) / 1000;
}

/**
 * The nearest and farthest distances that are sharp, metres, with the lens
 * focused at `focus` metres: Dn = s·(H − f) / (H + s − 2f) and
 * Df = s·(H − f) / (H − s), and `far` is Infinity at or beyond the hyperfocal
 * distance. `focus` must be more than the focal length away.
 */
export function sharpLimits(focalLength: number, fStop: number, focus: number, coc: number): { near: number; far: number } {
  const H = hyperfocal(focalLength, fStop, coc);
  const f = focalLength / 1000;
  positive('sharpLimits', 'focus', focus);
  if (focus <= f) throw new RangeError(`sharpLimits: focus must be farther than the focal length (${f} m), got ${focus}`);
  return { near: (focus * (H - f)) / (H + focus - 2 * f), far: focus < H ? (focus * (H - f)) / (H - focus) : Infinity };
}

/**
 * The diameter, mm on the sensor, of the blur circle of a point `distance`
 * metres away when the lens is focused at `focus` metres:
 * b = f²·|z − s| / (N·z·(s − f)). 0 at the focus distance; towards the
 * horizon it grows to f² / (N·(s − f)).
 */
export function blurCircle(focalLength: number, fStop: number, focus: number, distance: number): number {
  positive('blurCircle', 'focalLength', focalLength);
  positive('blurCircle', 'fStop', fStop);
  positive('blurCircle', 'focus', focus);
  if (distance !== Infinity) positive('blurCircle', 'distance', distance);
  const s = focus * 1000;
  if (s <= focalLength) throw new RangeError(`blurCircle: focus must be farther than the focal length (${focalLength / 1000} m), got ${focus}`);
  if (distance === Infinity) return (focalLength * focalLength) / (fStop * (s - focalLength));
  const z = distance * 1000;
  return (focalLength * focalLength * Math.abs(z - s)) / (fStop * z * (s - focalLength));
}

/**
 * How the lens draws depth of field (src/cinema/lens.ts): a point at depth z
 * is blurred over a radius of `clamp((z − focus) / z × blur × STRENGTH, −1, 1)
 * × RADIUS × min(1, 0.4 + blur)` picture heights. So no blur is wider than
 * RADIUS (1.2 % of the height), and behind the focus that is reached once
 * `blur` passes 1 / STRENGTH (about 0.714).
 */
export const LENS_BLUR = { strength: 1.4, radius: 0.012 } as const;

/**
 * The look's depth-of-field numbers for a physical lens: the `blur` (0 to 1)
 * at which the lens draws the same blur as a thin lens of this focal length
 * and f-stop focused at `focus` metres, and that `focus`.
 *
 * Both blur a point at depth z in proportion to (z − s) / z, so one number
 * matches them. The thin lens blurs a point over a radius of K × |z − s| / z
 * picture heights, with K = f² / (2·N·(s − f)·h) and h the height of the
 * sensor in use (mm); the lens blurs it over blur × 1.4 × 0.012 × min(1, 0.4
 * + blur) × |z − s| / z. `blur` solves the two being equal, up to `blur` 1
 * (K = 0.0168).
 *
 * The lens has a limit the thin lens has not: it clamps every blur radius to
 * 1.2 % of the picture's height (0.012 × min(1, 0.4 + blur)), in front of
 * the focus and behind it. The blur towards the horizon is K itself, so it
 * matches only up to K = 0.012, where `blur` is 1 / 1.4, about 0.714. From
 * there to `blur` 1 the far background stays at 1.2 % and only the blur near
 * the focus still grows with the lens; a lens shallower than K = 0.0168 is
 * drawn at `blur` 1.
 */
export function depthOfFieldLook(camera: { focalLength: number; fStop: number; focus: number; sensorHeight: number }): { blur: number; focus: number } {
  const { focalLength: f, fStop: N, focus, sensorHeight: h } = camera;
  for (const k of ['focalLength', 'fStop', 'focus', 'sensorHeight'] as const) positive('depthOfFieldLook', k, camera[k]);
  // Closer than the lens can focus: as if focused just beyond the focal length.
  const s = Math.max(focus * 1000, f * 1.05);
  const K = (f * f) / (2 * N * (s - f) * h);
  const unit = LENS_BLUR.strength * LENS_BLUR.radius;
  // blur × (0.4 + blur) × unit = K up to blur 0.6, then blur × unit = K.
  const blur = K <= 0.6 * unit ? -0.2 + Math.sqrt(0.04 + K / unit) : K / unit;
  return { blur: Math.min(1, blur), focus };
}

/**
 * A look with a shot's physical camera put in: the shot's `focus` (metres) in
 * place of the look's, and with an `fStop` and a `focalLength` the blur of
 * that lens (`depthOfFieldLook`) in place of the look's `blur`. `distance` is
 * how far the shot's target is, used when the shot gives no `focus`; `aspect`
 * is the picture's width / height. The look is returned as it is when the
 * shot gives neither a focus nor an f-stop. Pure.
 */
export function physicalLook<L extends { blur: number; focus: number }>(look: L, shot: PhysicalState, distance: number, aspect?: number): L {
  if (shot.focus === undefined && shot.fStop === undefined) return look;
  const focus = shot.focus ?? (look.focus || distance);
  if (shot.fStop === undefined || shot.focalLength === undefined) return { ...look, focus };
  const { blur } = depthOfFieldLook({ focalLength: shot.focalLength, fStop: shot.fStop, focus: Math.max(focus, 1e-3), sensorHeight: sensorArea(shot.sensor, aspect)[1] });
  return { ...look, blur, focus };
}

/** How long each frame is exposed, seconds: (shutter angle / 360) / fps. 180 degrees at 24 frames a second is 1/48 s. */
export function exposureTime(shutterAngle: number, fps: number): number {
  const [lo, hi] = PHYSICAL_RANGES.shutterAngle;
  if (typeof shutterAngle !== 'number' || !(shutterAngle >= lo && shutterAngle <= hi)) throw new RangeError(`exposureTime: shutterAngle must be from ${lo} to ${hi} degrees (as a shot's is), got ${String(shutterAngle)}`);
  positive('exposureTime', 'fps', fps);
  return shutterAngle / 360 / fps;
}

/**
 * The camera's up direction for a roll, as a unit vector: the world's up
 * (+Y) leaned over about the viewing direction by `roll` degrees, clockwise
 * seen from behind the camera. With roll 0 it is exactly (0, 1, 0). Give it
 * to the camera as its up, then look at the target.
 */
export function rollUp(position: Vec3, target: Vec3, roll: number): Vec3 {
  if (!roll) return { x: 0, y: 1, z: 0 };
  let dx = target.x - position.x;
  let dy = target.y - position.y;
  let dz = target.z - position.z;
  const len = Math.hypot(dx, dy, dz);
  if (len < 1e-9) return { x: 0, y: 1, z: 0 };
  dx /= len;
  dy /= len;
  dz /= len;
  // Right of the view: forward × up. Looking straight up or down it has no direction: use +X.
  let rx = -dz;
  let rz = dx;
  const rl = Math.hypot(rx, rz);
  if (rl < 1e-9) {
    rx = 1;
    rz = 0;
  } else {
    rx /= rl;
    rz /= rl;
  }
  // The level camera's own up: right × forward.
  const ux = -rz * dy;
  const uy = rz * dx - rx * dz;
  const uz = rx * dy;
  const c = Math.cos(roll * DEG);
  const s = Math.sin(roll * DEG);
  return { x: ux * c + rx * s, y: uy * c, z: uz * c + rz * s };
}

/** A shot's physical camera at one time: its numbers, with the sensor as `[width, height]` in mm. A focus given as a point or a name is left for the path, which knows where the camera is. */
export interface PhysicalState {
  focalLength?: number;
  sensor?: readonly [number, number];
  fStop?: number;
  /** Focus distance, m, when the shot gives one as a number or keys. */
  focus?: number;
  shutterAngle?: number;
  roll?: number;
}

const isKeyed = (v: unknown): v is Keyed => typeof v === 'number' || (Array.isArray(v) && Array.isArray(v[0]));

/** The numbers of a shot's physical camera at time `t`, or null when the shot has none of the fields. Pure. */
export function physicalAt(camera: PhysicalCamera, t: number): PhysicalState | null {
  if (PHYSICAL_FIELDS.every((k) => camera[k] === undefined)) return null;
  const out: PhysicalState = {};
  if (camera.focalLength !== undefined) {
    out.focalLength = keyedAt(camera.focalLength, t);
    out.sensor = sensorSize(camera.sensor);
  }
  if (camera.fStop !== undefined) out.fStop = keyedAt(camera.fStop, t);
  if (camera.focus !== undefined && isKeyed(camera.focus)) out.focus = keyedAt(camera.focus, t);
  if (camera.shutterAngle !== undefined) out.shutterAngle = keyedAt(camera.shutterAngle, t);
  if (camera.roll !== undefined) out.roll = keyedAt(camera.roll, t);
  return out;
}

/** A problem with a shot's physical camera (or, from `physicalWarnings`, something that works but is probably not meant), with the path to the field. */
export interface PhysicalIssue {
  path: string;
  message: string;
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/**
 * Every problem with the physical camera fields of a shot (`o`, at `path`):
 * errors only, so an empty list means they are valid. What works but is
 * probably not meant is in `physicalWarnings`.
 */
export function physicalIssues(o: Record<string, unknown>, path: string): PhysicalIssue[] {
  const out: PhysicalIssue[] = [];
  const err = (field: string, message: string) => out.push({ path: `${path}.${field}`, message });
  const keyed = (field: 'focalLength' | 'fStop' | 'shutterAngle' | 'roll', what: string) => {
    const v = o[field];
    if (v === undefined) return;
    const [lo, hi] = PHYSICAL_RANGES[field];
    const ok = (x: unknown) => isNum(x) && x >= lo && x <= hi;
    if (!(ok(v) || (Array.isArray(v) && v.length > 0 && v.every((k) => Array.isArray(k) && k.length === 2 && isNum(k[0]) && ok(k[1]))))) err(field, `must be ${what} from ${lo} to ${hi}, or [time, value] pairs`);
  };
  keyed('focalLength', 'millimetres');
  if (o.sensor !== undefined) {
    const s = o.sensor;
    const [lo, hi] = PHYSICAL_RANGES.sensor;
    const ok = typeof s === 'string' ? (SENSOR_NAMES as readonly string[]).includes(s) : Array.isArray(s) && s.length === 2 && s.every((x) => isNum(x) && x >= lo && x <= hi);
    if (!ok) err('sensor', `must be one of ${SENSOR_NAMES.join(', ')}, or [widthMm, heightMm] with each from ${lo} to ${hi}, got ${JSON.stringify(s)}`);
  }
  keyed('fStop', 'an f-number');
  if (o.fStop !== undefined && o.focalLength === undefined) err('fStop', 'needs focalLength: the depth of field comes from the two together');
  if (o.focus !== undefined) {
    const v = o.focus;
    const [lo, hi] = PHYSICAL_RANGES.focus;
    const ok = (x: unknown) => isNum(x) && x >= lo && x <= hi;
    const point = Array.isArray(v) && v.length === 3 && v.every(isNum);
    const pairs = Array.isArray(v) && v.length > 0 && v.every((k) => Array.isArray(k) && k.length === 2 && isNum(k[0]) && ok(k[1]));
    if (!(ok(v) || point || pairs || (typeof v === 'string' && v.length > 0))) err('focus', `must be metres from ${lo} to ${hi}, [time, metres] pairs, a point [x, y, z] or the name of a target`);
  }
  keyed('shutterAngle', 'degrees');
  keyed('roll', 'degrees');
  return out;
}

/**
 * What works in a shot's physical camera but is probably not meant (`o`, at
 * `path`): a `fov` beside a `focalLength` (the focal length wins), and a
 * `sensor` without a `focalLength` (it then does nothing). These are not
 * problems: `physicalIssues`, `shotIssues` and `validateCinema` do not list them.
 */
export function physicalWarnings(o: Record<string, unknown>, path: string): PhysicalIssue[] {
  const out: PhysicalIssue[] = [];
  if (o.sensor !== undefined && o.focalLength === undefined) out.push({ path: `${path}.sensor`, message: 'does nothing without focalLength: the field of view comes from fov' });
  if (o.focalLength !== undefined && o.fov !== undefined) out.push({ path: `${path}.fov`, message: 'is not used: focalLength sets the field of view. Leave one of them out' });
  return out;
}
