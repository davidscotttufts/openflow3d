// The physical camera of a cinema shot: the optics against hand-computed
// values, the checks, poses that carry the derived field of view, focus and
// roll, and shots without one drawn exactly as before.
import { describe, expect, it } from 'vitest';
import { filmCentreScript } from '../examples/cinema/film.js';
import {
  type CameraPose,
  CameraPath,
  LENS_BLUR,
  LOOKS,
  PHYSICAL_FIELDS,
  SENSOR_FORMATS,
  SENSOR_NAMES,
  type Shot,
  angleOfView,
  assertCinema,
  blurCircle,
  cinemaJsonSchema,
  cinemaWarnings,
  circleOfConfusion,
  depthOfFieldLook,
  exposureTime,
  focalLengthFor,
  horizontalFov,
  hyperfocal,
  physicalAt,
  physicalIssues,
  physicalWarnings,
  physicalLook,
  rollUp,
  scriptShots,
  sensorArea,
  sensorSize,
  sharpLimits,
  shotIssues,
  shotWarnings,
  validateCinema,
  verticalFov,
} from '../src/cinema/index.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;
const { readFileSync } = (await import('node:fs' as string)) as Loose;
const read = (path: string): string => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

const hold = (more: Record<string, unknown> = {}): Shot => ({ kind: 'hold', start: 0, end: 10, position: [0, 2, 10], target: [0, 2, 0], ...more }) as Shot;

describe('the optics, against values worked by hand', () => {
  it('field of view: 2·atan(d / 2f)', () => {
    // 50 mm on full frame (36 × 24): 2·atan(0.36) = 39.598°, 2·atan(0.24) = 26.991°.
    expect(horizontalFov(50, 'full-frame')).toBeCloseTo(39.598, 3);
    expect(verticalFov(50, 'full-frame')).toBeCloseTo(26.991, 3);
    expect(verticalFov(50)).toBe(verticalFov(50, 'full-frame'));
    // 35 mm on Super 35 (24.89 wide): 2·atan(24.89 / 70) = 39.148°.
    expect(horizontalFov(35, 'super35')).toBeCloseTo(39.148, 3);
    // 25 mm on Micro Four Thirds (17.3 wide): 2·atan(0.346) = 38.171°.
    expect(horizontalFov(25, 'micro-four-thirds')).toBeCloseTo(38.171, 3);
    expect(angleOfView(12, 24)).toBeCloseTo(90, 10);
    expect(horizontalFov(50, [36, 24])).toBe(horizontalFov(50, 'full-frame'));
    // And back.
    expect(focalLengthFor(angleOfView(50, 24), 24)).toBeCloseTo(50, 10);
    expect(focalLengthFor(90, 24)).toBeCloseTo(12, 10);
  });

  it('a picture uses the part of the sensor that has its shape', () => {
    expect(sensorArea('full-frame')).toEqual([36, 24]);
    // 16:9 on 3:2: the full width, 36 / (16/9) = 20.25 mm of the height.
    expect(sensorArea('full-frame', 16 / 9)).toEqual([36, 20.25]);
    // 1:1 on 3:2: the full height, 24 mm of the width.
    expect(sensorArea('full-frame', 1)).toEqual([24, 24]);
    expect(sensorArea('full-frame', 1.5)).toEqual([36, 24]);
    expect(verticalFov(50, 'full-frame', 16 / 9)).toBeCloseTo(22.895, 3);
    expect(horizontalFov(50, 'full-frame', 16 / 9)).toBeCloseTo(39.598, 3);
    expect(horizontalFov(50, 'full-frame', 1)).toBeCloseTo(26.991, 3);
  });

  it('names the usual sensor formats', () => {
    expect(SENSOR_NAMES).toEqual(['full-frame', 'super35', 'aps-c', 'micro-four-thirds', '1-inch']);
    expect(Object.keys(SENSOR_FORMATS)).toEqual([...SENSOR_NAMES]);
    expect(sensorSize('full-frame')).toEqual([36, 24]);
    expect(sensorSize('super35')).toEqual([24.89, 18.66]);
    expect(sensorSize('aps-c')).toEqual([23.6, 15.7]);
    expect(sensorSize('micro-four-thirds')).toEqual([17.3, 13]);
    expect(sensorSize('1-inch')).toEqual([13.2, 8.8]);
    expect(sensorSize([30, 20])).toEqual([30, 20]);
    expect(() => sensorSize('imax' as never)).toThrow(/sensor must be one of full-frame, super35/);
    expect(() => sensorSize([36, 0])).toThrow(RangeError);
    expect(() => sensorSize([36, Infinity])).toThrow(RangeError);
    expect(() => sensorSize(['36', 24] as never)).toThrow(RangeError);
    expect(() => sensorSize([36] as never)).toThrow(RangeError);
  });

  it('hyperfocal distance: f² / (N·c) + f', () => {
    // 50 mm, f/8, c = 0.03 mm: 2500 / 0.24 = 10416.7 mm (about 10.4 m), plus the focal length: 10.467 m.
    expect(hyperfocal(50, 8, 0.03)).toBeCloseTo(10.4667, 4);
    expect(hyperfocal(50, 8, 0.03) - 0.05).toBeCloseTo(10.4167, 4);
    // 24 mm, f/11, c = 0.03 mm: 576 / 0.33 + 24 = 1769.45 mm.
    expect(hyperfocal(24, 11, 0.03)).toBeCloseTo(1.76945, 5);
    expect(() => hyperfocal(50, 0, 0.03)).toThrow(/fStop must be a number > 0/);
  });

  it('near and far limits of sharpness', () => {
    // 50 mm f/8 at 3 m, H = 10466.67 mm: near = 3000·10416.67 / 13366.67 = 2337.9 mm; far = 3000·10416.67 / 7466.67 = 4185.3 mm.
    const { near, far } = sharpLimits(50, 8, 3, 0.03);
    expect(near).toBeCloseTo(2.3379, 4);
    expect(far).toBeCloseTo(4.1853, 4);
    // Focused at the hyperfocal distance: sharp from half of it to the horizon.
    const H = hyperfocal(50, 8, 0.03);
    expect(sharpLimits(50, 8, H, 0.03).near).toBeCloseTo(H / 2, 9);
    expect(sharpLimits(50, 8, H, 0.03).far).toBe(Infinity);
    expect(sharpLimits(50, 8, 50, 0.03).far).toBe(Infinity);
    expect(sharpLimits(50, 8, H * 0.999, 0.03).far).toBeGreaterThan(1000);
    expect(() => sharpLimits(50, 8, 0.04, 0.03)).toThrow(/farther than the focal length/);
  });

  it('blur circle: f²·|z − s| / (N·z·(s − f))', () => {
    // 50 mm f/2 focused at 2 m, a point at 4 m: 2500·2000 / (2·4000·1950) = 0.32051 mm.
    expect(blurCircle(50, 2, 2, 4)).toBeCloseTo(0.32051, 5);
    // The same point 1 m away: 2500·1000 / (2·1000·1950) = 0.64103 mm.
    expect(blurCircle(50, 2, 2, 1)).toBeCloseTo(0.64103, 5);
    expect(blurCircle(50, 2, 2, 2)).toBe(0);
    // Towards the horizon: f² / (N·(s − f)) = 2500 / 3900.
    expect(blurCircle(50, 2, 2, Infinity)).toBeCloseTo(0.64103, 5);
    expect(blurCircle(50, 2, 2, 1e9)).toBeCloseTo(0.64103, 5);
    // At the limits of sharpness it is the circle of confusion.
    const { near, far } = sharpLimits(50, 8, 3, 0.03);
    expect(blurCircle(50, 8, 3, near)).toBeCloseTo(0.03, 12);
    expect(blurCircle(50, 8, 3, far)).toBeCloseTo(0.03, 12);
  });

  it('circle of confusion: the diagonal / 1500', () => {
    // Full frame: √(36² + 24²) = 43.267 mm; / 1500 = 0.02884 mm.
    expect(circleOfConfusion('full-frame')).toBeCloseTo(0.02884, 5);
    expect(circleOfConfusion()).toBe(circleOfConfusion('full-frame'));
    expect(circleOfConfusion([30, 40])).toBeCloseTo(50 / 1500, 12);
  });

  it('exposure time: (shutter angle / 360) / fps', () => {
    expect(exposureTime(180, 24)).toBeCloseTo(1 / 48, 15);
    expect(exposureTime(360, 25)).toBe(1 / 25);
    expect(exposureTime(90, 60)).toBe(1 / 240);
    expect(exposureTime(1, 24)).toBeCloseTo(1 / 8640, 15);
    // The same range as a shot's shutterAngle: what the checks refuse, this refuses.
    for (const angle of [0, 0.5, 361, 400, NaN]) {
      expect(() => exposureTime(angle, 24)).toThrow(/shutterAngle must be from 1 to 360 degrees/);
      expect(shotIssues([hold({ shutterAngle: angle })]).map((i) => i.path)).toEqual(['shots[0].shutterAngle']);
    }
    for (const angle of [1, 180, 360]) expect(shotIssues([hold({ shutterAngle: angle })])).toEqual([]);
    expect(() => exposureTime(180, 0)).toThrow(/fps must be a number > 0/);
  });
});

describe('the depth of field the lens draws', () => {
  // src/cinema/lens.ts blurs a point at depth z over clamp((z − s) / z × blur × 1.4, −1, 1) × 0.012 × min(1, 0.4 + blur)
  // picture heights. `slope` is that per unit of |z − s| / z before the clamp; `farthest` is what it comes to at the horizon.
  const widest = (blur: number) => LENS_BLUR.radius * Math.min(1, 0.4 + blur);
  const slope = (blur: number) => blur * LENS_BLUR.strength * widest(blur);
  const farthest = (blur: number) => Math.min(1, blur * LENS_BLUR.strength) * widest(blur);
  // The thin lens's blur radius per unit of |z − s| / z, as a share of the sensor's height: its radius at the horizon.
  const thin = (f: number, N: number, focus: number, h: number) => blurCircle(f, N, focus, Infinity) / 2 / h;

  it('matches the thin lens, horizon included, up to 1.2 % of the height', () => {
    for (const [f, N, focus, h] of [[50, 8, 3, 24], [35, 5.6, 6, 24], [24, 2.8, 10, 18.66], [50, 4, 8, 20.25], [85, 11, 12, 24], [18, 4, 2, 13]] as const) {
      const look = depthOfFieldLook({ focalLength: f, fStop: N, focus, sensorHeight: h });
      expect(look.focus).toBe(focus);
      expect(look.blur).toBeGreaterThan(0);
      expect(look.blur).toBeLessThan(1 / LENS_BLUR.strength);
      expect(slope(look.blur)).toBeCloseTo(thin(f, N, focus, h), 12);
      expect(farthest(look.blur)).toBeCloseTo(thin(f, N, focus, h), 12);
    }
  });

  it('past blur 0.714 the background stays at 1.2 %, and only the blur near the focus still follows the lens', () => {
    // 50 mm f/2 at 3 m on full frame: 2500 / (2·2·2950·24) = 0.88 % of the height: below the limit.
    expect(thin(50, 2, 3, 24)).toBeCloseTo(0.00883, 5);
    expect(depthOfFieldLook({ focalLength: 50, fStop: 2, focus: 3, sensorHeight: 24 }).blur).toBeLessThan(1 / 1.4);
    // 85 mm f/4 at 3 m on full frame: 7225 / (2·4·2915·24) = 1.29 % of the height: over the lens's 1.2 %.
    const K = thin(85, 4, 3, 24);
    expect(K).toBeCloseTo(0.01291, 5);
    const { blur } = depthOfFieldLook({ focalLength: 85, fStop: 4, focus: 3, sensorHeight: 24 });
    expect(blur).toBeGreaterThan(1 / LENS_BLUR.strength);
    expect(blur).toBeLessThan(1);
    expect(slope(blur)).toBeCloseTo(K, 12);
    expect(farthest(blur)).toBe(LENS_BLUR.radius);
    expect(farthest(blur)).toBeLessThan(K);
    // No blur the lens draws is wider than 1.2 % of the height, whatever the look's blur.
    for (const b of [0.2, 0.6, 1 / 1.4, 0.8, 1]) expect(farthest(b)).toBeLessThanOrEqual(LENS_BLUR.radius);
    expect(farthest(1 / 1.4)).toBeCloseTo(0.012, 12);
  });

  it('stops at blur 1 for a shallower lens', () => {
    // 85 mm f/1.4 at 2 m on full frame: 7225 / (2·1.4·1915·24) = 5.6 % of the height. The blur near the focus
    // follows the lens up to 1.68 % (blur 1); the lens draws no blur wider than 1.2 %.
    expect(thin(85, 1.4, 2, 24)).toBeCloseTo(0.0561, 4);
    expect(depthOfFieldLook({ focalLength: 85, fStop: 1.4, focus: 2, sensorHeight: 24 }).blur).toBe(1);
    expect(slope(1)).toBeCloseTo(0.0168, 12);
    expect(farthest(1)).toBe(0.012);
  });

  it('a smaller stop, a shorter lens and a farther focus are all sharper', () => {
    const blur = (f: number, N: number, focus: number) => depthOfFieldLook({ focalLength: f, fStop: N, focus, sensorHeight: 24 }).blur;
    expect(blur(50, 8, 5)).toBeLessThan(blur(50, 4, 5));
    expect(blur(35, 4, 5)).toBeLessThan(blur(50, 4, 5));
    expect(blur(50, 4, 9)).toBeLessThan(blur(50, 4, 5));
    // Closer than the lens can focus is still a number.
    expect(blur(50, 4, 0.01)).toBe(1);
  });

  it('uses the same numbers as the lens', () => {
    const lens = read('src/cinema/lens.ts');
    expect(lens).toContain('look.blur * LENS_BLUR.strength, h * LENS_BLUR.radius * Math.min(1, 0.4 + look.blur)');
    expect(LENS_BLUR).toEqual({ strength: 1.4, radius: 0.012 });
  });

  it('physicalLook puts a shot\'s focus and f-stop into a look', () => {
    const look = { ...LOOKS.natural, blur: 0.3, focus: 7 };
    expect(physicalLook(look, {}, 12)).toBe(look);
    expect(physicalLook(look, { roll: 3, shutterAngle: 180 }, 12)).toBe(look);
    // A focus alone moves the focus; the look's blur stays.
    expect(physicalLook(look, { focus: 4 }, 12)).toEqual({ ...look, focus: 4 });
    // An f-stop sets the blur; without a focus of its own it keeps the look's, or the target's distance.
    const stopped = physicalLook(look, { focalLength: 50, sensor: [36, 24], fStop: 8 }, 12, 16 / 9);
    expect(stopped.focus).toBe(7);
    expect(stopped.blur).toBe(depthOfFieldLook({ focalLength: 50, fStop: 8, focus: 7, sensorHeight: 20.25 }).blur);
    expect(physicalLook({ ...look, focus: 0 }, { focalLength: 50, sensor: [36, 24], fStop: 8 }, 12).focus).toBe(12);
    expect(physicalLook(look, { focalLength: 50, sensor: [36, 24], fStop: 8, focus: 3 }, 12)).toEqual({ ...look, focus: 3, blur: depthOfFieldLook({ focalLength: 50, fStop: 8, focus: 3, sensorHeight: 24 }).blur });
    expect(look).toEqual({ ...LOOKS.natural, blur: 0.3, focus: 7 });
  });
});

describe('roll', () => {
  const dot = (a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }) => a.x * b.x + a.y * b.y + a.z * b.z;

  it('level is exactly the world\'s up', () => {
    expect(rollUp({ x: 3, y: 4, z: 5 }, { x: 0, y: 0, z: 0 }, 0)).toEqual({ x: 0, y: 1, z: 0 });
  });

  it('leans the top of the camera to its right, clockwise from behind', () => {
    // Looking along −Z from (0, 0, 10): the camera's right is +X.
    const p = { x: 0, y: 0, z: 10 };
    const t = { x: 0, y: 0, z: 0 };
    const quarter = rollUp(p, t, 90);
    expect(quarter.x).toBeCloseTo(1, 12);
    expect(quarter.y).toBeCloseTo(0, 12);
    expect(quarter.z).toBeCloseTo(0, 12);
    expect(rollUp(p, t, -90).x).toBeCloseTo(-1, 12);
    expect(rollUp(p, t, 180).y).toBeCloseTo(-1, 12);
    const some = rollUp(p, t, 30);
    expect(some.x).toBeCloseTo(0.5, 12);
    expect(some.y).toBeCloseTo(Math.sqrt(3) / 2, 12);
  });

  it('is a unit vector across the view, at the roll\'s angle from level', () => {
    const p = { x: 7, y: 9, z: -3 };
    const t = { x: -2, y: 1, z: 4 };
    const d = { x: t.x - p.x, y: t.y - p.y, z: t.z - p.z };
    const level = rollUp(p, t, 1e-12);
    for (const roll of [-170, -45, 5, 30, 90, 135]) {
      const up = rollUp(p, t, roll);
      expect(Math.hypot(up.x, up.y, up.z)).toBeCloseTo(1, 12);
      expect(dot(up, d)).toBeCloseTo(0, 10);
      expect(dot(up, level)).toBeCloseTo(Math.cos((roll * Math.PI) / 180), 10);
    }
    // Straight down has no level: it still gives a unit vector across the view.
    const down = rollUp({ x: 0, y: 10, z: 0 }, { x: 0, y: 0, z: 0 }, 20);
    expect(Math.hypot(down.x, down.y, down.z)).toBeCloseTo(1, 12);
    expect(down.y).toBeCloseTo(0, 12);
    expect(rollUp(p, p, 20)).toEqual({ x: 0, y: 1, z: 0 });
  });
});

describe('checks', () => {
  const issues = (more: Record<string, unknown>) => shotIssues([hold(more)], 'camera.shots');

  it('accept a physical camera', () => {
    expect(issues({ focalLength: 50, sensor: 'super35', fStop: 2.8, focus: 4, shutterAngle: 180, roll: -3 })).toEqual([]);
    expect(issues({ focalLength: [[0, 35], [10, 85]], sensor: [36, 24], fStop: [[0, 2], [10, 8]], focus: [[0, 3], [10, 9]], shutterAngle: [[0, 180]], roll: [[0, 0], [10, 12]] })).toEqual([]);
    expect(issues({ focus: [1, 2, 3] })).toEqual([]);
    expect(issues({ focus: 'node:lift-1' })).toEqual([]);
    expect(issues({ roll: 10 })).toEqual([]);
    expect(issues({ shutterAngle: 90 })).toEqual([]);
  });

  it('give the path of each problem', () => {
    expect(issues({ focalLength: 0, sensor: 'imax', fStop: 0, focus: 0, shutterAngle: 0, roll: 400 }).map((i) => i.path)).toEqual([
      'camera.shots[0].focalLength',
      'camera.shots[0].sensor',
      'camera.shots[0].fStop',
      'camera.shots[0].focus',
      'camera.shots[0].shutterAngle',
      'camera.shots[0].roll',
    ]);
    expect(issues({ focalLength: '50mm' })[0]).toEqual({ path: 'camera.shots[0].focalLength', message: 'must be millimetres from 1 to 2000, or [time, value] pairs' });
    expect(issues({ focalLength: [[0, 35], [10, 5000]] }).map((i) => i.path)).toEqual(['camera.shots[0].focalLength']);
    expect(issues({ focalLength: 50, sensor: [36, 24, 1] }).map((i) => i.path)).toEqual(['camera.shots[0].sensor']);
    expect(issues({ focalLength: 50, sensor: [36, -24] })[0]!.message).toMatch(/must be one of full-frame, super35, aps-c, micro-four-thirds, 1-inch, or \[widthMm, heightMm\]/);
    expect(issues({ focus: [1, 2] }).map((i) => i.path)).toEqual(['camera.shots[0].focus']);
    expect(issues({ focus: '' }).map((i) => i.path)).toEqual(['camera.shots[0].focus']);
    expect(issues({ focus: [[0, -1]] }).map((i) => i.path)).toEqual(['camera.shots[0].focus']);
    expect(issues({ roll: NaN }).map((i) => i.path)).toEqual(['camera.shots[0].roll']);
    expect(issues({ fStop: 2.8 })).toEqual([{ path: 'camera.shots[0].fStop', message: 'needs focalLength: the depth of field comes from the two together' }]);
    expect(issues({ focallength: 50 })[0]!.path).toBe('camera.shots[0].focallength');
    expect(physicalIssues({ fStop: -1 }, 'x')).toHaveLength(2);
  });

  it('keep warnings out of the issues: a shot with both fov and focalLength is valid', () => {
    const fovToo = { path: 'camera.shots[0].fov', message: 'is not used: focalLength sets the field of view. Leave one of them out' };
    const shots = [hold({ focalLength: 50, fov: 40 })];
    const script = { cinema: 1, camera: { shots } };
    // In 1.x an empty list means valid: the lists hold errors only.
    expect(shotIssues(shots, 'camera.shots')).toEqual([]);
    expect(validateCinema(script)).toEqual([]);
    expect(physicalIssues(shots[0] as never, 'camera.shots[0]')).toEqual([]);
    expect(issues({ sensor: 'aps-c' })).toEqual([]);
    expect(() => assertCinema(script)).not.toThrow();
    // The warnings have their own functions.
    expect(shotWarnings(shots, 'camera.shots')).toEqual([fovToo]);
    expect(cinemaWarnings(script)).toEqual([fovToo]);
    expect(physicalWarnings(shots[0] as never, 'camera.shots[0]')).toEqual([fovToo]);
    expect(shotWarnings([hold({ sensor: 'aps-c' })])).toEqual([{ path: 'shots[0].sensor', message: 'does nothing without focalLength: the field of view comes from fov' }]);
    expect(shotWarnings([hold(), hold({ focalLength: 35 }), hold({ fov: 30 })])).toEqual([]);
    // Nothing to warn about in what is not a script, a tour, or the example film.
    for (const s of [null, 3, {}, { cinema: 1 }, { cinema: 1, camera: { tour: [{ at: [0, 0, 0] }] } }, { cinema: 1, camera: { shots: 'none' } }, { cinema: 1, camera: { shots: [null, 7] } }]) expect(cinemaWarnings(s)).toEqual([]);
    expect(cinemaWarnings(filmCentreScript())).toEqual([]);
    expect(shotWarnings(undefined)).toEqual([]);
    // No issue of either kind carries a severity: the two lists are the two kinds.
    for (const i of [...cinemaWarnings(script), ...validateCinema({ cinema: 1, camera: { shots: [hold({ fStop: 2 })] } })]) expect(Object.keys(i).sort()).toEqual(['message', 'path']);
    // The focal length wins.
    expect(new CameraPath(shots).at(5).fov).toBe(verticalFov(50));
    // An error is an error, with or without a warning beside it.
    const bad = { cinema: 1, camera: { shots: [hold({ focalLength: 50, fov: 40, fStop: -1 })] } };
    expect(validateCinema(bad).map((i) => i.path)).toEqual(['camera.shots[0].fStop']);
    expect(cinemaWarnings(bad)).toEqual([fovToo]);
    expect(() => assertCinema(bad)).toThrow(/camera\.shots\[0\]\.fStop/);
    expect(() => new CameraPath(bad.camera.shots)).toThrow(/shots\[0\]\.fStop/);
  });

  it('check a focus on a named target against the scenario', () => {
    const scenario = { nodes: [{ id: 'lift-1', type: 'station' }] };
    const script = (focus: string) => ({ cinema: 1, camera: { shots: [hold({ focus })] } });
    expect(validateCinema(script('node:lift-1'), { scenario })).toEqual([]);
    expect(validateCinema(script('node:lift-9'), { scenario })).toEqual([{ path: 'camera.shots[0].focus', message: 'no node "lift-9" in the scenario' }]);
  });

  it('the JSON Schema lists the same fields', () => {
    const shots = (cinemaJsonSchema as Loose).properties.camera.oneOf[0].properties.shots.items.oneOf as Loose[];
    expect(shots).toHaveLength(6);
    for (const s of shots) for (const f of PHYSICAL_FIELDS) expect(Object.keys(s.properties), `${s.properties.kind.const}.${f}`).toContain(f);
    expect(shots[0].properties.sensor.anyOf[0].enum).toEqual([...SENSOR_NAMES]);
    for (const s of shots) for (const f of PHYSICAL_FIELDS) expect(s.required).not.toContain(f);
    expect(JSON.parse(read('schema/cinema-v1.json'))).toEqual(JSON.parse(JSON.stringify(cinemaJsonSchema)));
  });
});

describe('poses carry the camera', () => {
  it('the field of view of the lens, for the picture\'s shape', () => {
    const path = new CameraPath([hold({ focalLength: 50 })]);
    expect(path.at(5).fov).toBe(verticalFov(50, 'full-frame'));
    expect(path.at(5, { aspect: 16 / 9 }).fov).toBe(verticalFov(50, 'full-frame', 16 / 9));
    expect(path.at(5, { aspect: 16 / 9 }).fov).toBeCloseTo(22.895, 3);
    expect(path.at(5)).toEqual({ position: { x: 0, y: 2, z: 10 }, target: { x: 0, y: 2, z: 0 }, fov: verticalFov(50), shot: 0, focalLength: 50, sensor: [36, 24] });
    expect(new CameraPath([hold({ focalLength: 35, sensor: 'super35' })]).at(5).fov).toBe(verticalFov(35, 'super35'));
    expect(new CameraPath([hold({ focalLength: 35, sensor: [30, 15] })]).at(5).sensor).toEqual([30, 15]);
  });

  it('numbers keyed in time, like fov', () => {
    const path = new CameraPath([hold({ focalLength: [[0, 35], [10, 85]], fStop: [[0, 2], [10, 8]], focus: [[2, 3], [6, 9]], shutterAngle: [[0, 90], [10, 270]], roll: [[0, -10], [10, 10]] })]);
    const a = path.at(0);
    expect([a.focalLength, a.fStop, a.focus, a.shutterAngle, a.roll]).toEqual([35, 2, 3, 90, -10]);
    const m = path.at(5);
    expect(m.focalLength).toBeCloseTo(60, 9);
    expect(m.fStop).toBeCloseTo(5, 9);
    expect(m.shutterAngle).toBeCloseTo(180, 9);
    expect(m.roll).toBeCloseTo(0, 9);
    expect(m.focus).toBeGreaterThan(3);
    expect(m.focus).toBeLessThan(9);
    expect(m.fov).toBe(verticalFov(m.focalLength!));
    const z = path.at(10);
    expect([z.focalLength, z.fStop, z.focus, z.shutterAngle, z.roll]).toEqual([85, 8, 9, 270, 10]);
  });

  it('the focus distance to a point or a named target', () => {
    expect(new CameraPath([hold({ focus: [0, 2, 4] })]).at(5).focus).toBe(6);
    expect(new CameraPath([hold({ focus: 7.5 })]).at(5).focus).toBe(7.5);
    const resolve = (name: string, t: number) => (name === 'load:1' ? { x: 0, y: 2, z: t } : null);
    const path = new CameraPath([hold({ focus: 'load:1', fallback: [0, 2, -5] })], { resolve });
    expect(path.at(4).focus).toBe(6);
    expect(path.at(7).focus).toBe(3);
    // Not there: the shot's fallback, as for a target.
    expect(new CameraPath([hold({ focus: 'load:2', fallback: [0, 2, -5] })], { resolve }).at(4).focus).toBe(15);
    // No focus given: the pose has none, and the lens focuses on what the shot looks at.
    expect(new CameraPath([hold({ focalLength: 50, fStop: 4 })]).at(5).focus).toBeUndefined();
    // On a moving camera the distance is from where the camera is.
    const dolly = new CameraPath([{ kind: 'dolly', start: 0, end: 10, ease: 'linear', from: [0, 0, 10], to: [0, 0, 4], target: [0, 0, 0], focus: [0, 0, 0] }]);
    expect(dolly.at(5).focus).toBeCloseTo(7, 12);
  });

  it('roll alone, with nothing else changed', () => {
    const plain = new CameraPath([hold({ fov: 40 })]).at(5);
    const rolled = new CameraPath([hold({ fov: 40, roll: 15 })]).at(5);
    expect(rolled).toEqual({ ...plain, roll: 15 });
  });

  it('blends between shots', () => {
    const path = new CameraPath([
      hold({ focalLength: 35, fStop: 2, focus: 4, roll: 10, shutterAngle: 90 }),
      { kind: 'hold', start: 10, end: 20, position: [10, 2, 10], target: [0, 2, 0], focalLength: 85, fStop: 8, focus: 12, shutterAngle: 270, transition: { blend: 4, ease: 'linear' } } as Shot,
      { kind: 'hold', start: 20, end: 30, position: [10, 2, 10], target: [0, 2, 0], fov: 30, transition: { blend: 4, ease: 'linear' } } as Shot,
    ]);
    const m = path.at(12); // half way through the first blend
    expect(m.fov).toBeCloseTo((verticalFov(35) + verticalFov(85)) / 2, 9);
    // The focal length is the one that gives that field of view: the two agree.
    expect(verticalFov(m.focalLength!, m.sensor)).toBeCloseTo(m.fov!, 9);
    expect(m.focalLength).toBeGreaterThan(35);
    expect(m.focalLength).toBeLessThan(85);
    expect(m.fStop).toBeCloseTo(5, 9);
    expect(m.focus).toBeCloseTo(8, 9);
    expect(m.shutterAngle).toBeCloseTo(180, 9);
    expect(m.roll).toBeCloseTo(5, 9); // the second shot has no roll: back to level
    expect(path.at(14).roll).toBeUndefined();
    expect(path.at(14).focalLength).toBe(85);
    // Into a shot with no physical camera: its own field of view, and nothing else.
    const out = path.at(22);
    expect(out.fov).toBeCloseTo((verticalFov(85) + 30) / 2, 9);
    expect(out.focalLength).toBeUndefined();
    expect(out.fStop).toBeUndefined();
    expect(out.roll).toBeUndefined();
    expect(path.at(25)).toEqual({ position: { x: 10, y: 2, z: 10 }, target: { x: 0, y: 2, z: 0 }, fov: 30, shot: 2 });
  });

  it('reduced motion keeps the camera of the shot\'s opening', () => {
    const path = new CameraPath([hold({ focalLength: [[0, 35], [10, 85]], roll: [[0, 5], [10, 25]] })]);
    const still = path.at(8, { reduced: true });
    expect(still.focalLength).toBe(35);
    expect(still.roll).toBe(5);
  });

  it('is a pure function of t: any order of calls gives the same poses', () => {
    const resolve = (name: string, t: number) => ({ x: (t * 0.7) % 9, y: name.length % 3, z: 4 - ((t * 0.3) % 5), yaw: t / 10 });
    const shots: Shot[] = [
      { kind: 'orbit', start: 0, end: 10, around: 'node:a', radius: 20, height: 8, from: 0, to: 90, focalLength: [[0, 24], [10, 50]], fStop: 4, focus: 'node:a', roll: [[0, 0], [10, 8]] },
      { kind: 'follow', start: 10, end: 20, target: 'load:1', focalLength: 85, sensor: 'super35', fStop: [[10, 2], [20, 5.6]], focus: [[10, 5], [20, 9]], shutterAngle: 172.8, transition: { blend: 3, arc: 2 } },
      { kind: 'crane', start: 20, end: 30, target: [1, 0, 1], distance: 9, azimuth: 40, fromHeight: 1, toHeight: 9, roll: -4, transition: { blend: 2 } },
    ];
    const path = new CameraPath(shots, { resolve });
    const times = Array.from({ length: 141 }, (_, k) => k / 4 - 2);
    const inOrder = times.map((t) => path.at(t, { aspect: 16 / 9 }));
    const again = new Array<CameraPose>(times.length);
    for (const i of times.map((_, k) => (k * 59) % times.length)) again[i] = path.at(times[i]!, { aspect: 16 / 9 });
    expect(again).toEqual(inOrder);
    expect(times.map((t) => new CameraPath(shots, { resolve }).at(t, { aspect: 16 / 9 }))).toEqual(inOrder);
    expect(physicalAt(shots[0]!, 5)).toEqual(physicalAt(shots[0]!, 5));
    expect(physicalAt(hold(), 5)).toBeNull();
  });
});

describe('a shot without a physical camera is drawn exactly as before', () => {
  // The poses of openflow3d 1.2.0, made from the code before shots had a physical camera (see the fixture's note).
  const before = JSON.parse(read('test/fixtures/cinema-poses-before.json')) as Record<'film' | 'everyKind', { from: number; to: number; step: number; poses: unknown[][]; reduced: unknown[][] }>;
  // The fixture's resolver for named targets: no trigonometry, so it is the same on every machine.
  const tri = (v: number) => Math.abs((((v % 2) + 2) % 2) - 1);
  const resolve = (name: string, t: number) => {
    let h = 0;
    for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) % 997;
    return { x: (h % 40) - 20 + 6 * tri(t / 17 + h / 7), y: h % 3, z: (h % 30) + 4 * tri(t / 23 + h / 11), yaw: (t / 40 + h) % 6 };
  };
  const everyKind = [
    { kind: 'orbit', start: 0, end: 10, around: [5, 0, 5], radius: 30, height: 12, from: 10, to: 80, lookUp: 1, fov: 40 },
    { kind: 'dolly', start: 10, end: 20, from: [0, 2, 30], to: [20, 4, 10], target: 'node:a', transition: { blend: 3, arc: 4 }, fov: [[10, 40], [20, 28]] },
    { kind: 'crane', start: 20, end: 30, target: 'load:7', distance: 14, azimuth: 30, fromHeight: 2, toHeight: 15, transition: { blend: 2, ease: 'in-out' }, ease: 'linear' },
    { kind: 'follow', start: 30, end: 45, target: 'vehicle:agv/0', back: 9, up: 4, side: 1, ahead: 3, smooth: 2, transition: { blend: 4 }, fov: 50 },
    { kind: 'follow', start: 45, end: 55, target: 'truck:out-1', azimuth: 120, smooth: 0, fallback: [1, 2, 3] },
    { kind: 'hold', start: 55, end: 60, position: [3, 3, 3], target: [0, 1, 0], transition: 'cut', fov: 35 },
    { kind: 'keys', start: 60, end: 80, ease: 'in-out', transition: { blend: 1 }, keys: [{ at: 0, position: [0, 5, 20], target: [0, 0, 0] }, { at: 5, position: [10, 6, 15], target: 'node:b' }, { at: 20, position: [25, 3, 0], target: [4, 1, 2] }] },
  ] as unknown as Shot[];
  const row = (p: CameraPose) => [p.position.x, p.position.y, p.position.z, p.target.x, p.target.y, p.target.z, p.fov ?? null, p.shot, Object.keys(p).sort().join()];

  const same = (shots: readonly Shot[], was: (typeof before)['film'], opts: { aspect?: number } = {}) => {
    const path = new CameraPath(shots, { resolve });
    const n = was.poses.length;
    expect(n).toBe(Math.floor((was.to - was.from) / was.step) + 1);
    let worst = 0;
    const check = (now: unknown[], then: unknown[]) => {
      // The same shot, the same fields on the pose (none new), the same field of view or none.
      expect(now.slice(6)).toEqual(then.slice(6));
      for (let j = 0; j < 6; j++) worst = Math.max(worst, Math.abs((now[j] as number) - (then[j] as number)));
    };
    for (let k = 0; k < n; k++) check(row(path.at(was.from + k * was.step, opts)), was.poses[k]!);
    for (let k = 0; k < was.reduced.length; k++) check(row(path.at(was.from + k * was.step * 10, { ...opts, reduced: true })), was.reduced[k]!);
    return worst;
  };

  it('the example film: every pose', () => {
    const film = scriptShots(filmCentreScript());
    expect(film).toHaveLength(14);
    expect(before.film.poses).toHaveLength(451);
    // Positions agree to a nanometre (on the machine that made the fixture, to the last bit: the
    // margin is for a platform whose sine or cosine differs in the last place).
    expect(same(film, before.film)).toBeLessThan(1e-9);
    // The picture's shape changes nothing for a shot with no focal length.
    expect(same(film, before.film, { aspect: 2.39 })).toBeLessThan(1e-9);
  });

  it('shots of every kind, with blends, arcs, follows and reduced motion', () => {
    expect(before.everyKind.poses).toHaveLength(173);
    expect(same(everyKind, before.everyKind)).toBeLessThan(1e-9);
    expect(same(everyKind, before.everyKind, { aspect: 16 / 9 })).toBeLessThan(1e-9);
  });

  it('the example film is valid with no issues, and its committed file has none of the new fields', () => {
    expect(validateCinema(filmCentreScript())).toEqual([]);
    const text = read('examples/cinema/distribution-centre-film.json');
    for (const f of PHYSICAL_FIELDS) if (f !== 'focus') expect(text).not.toContain(`"${f}"`);
    for (const s of scriptShots(JSON.parse(text))) expect(Object.keys(s).filter((k) => (PHYSICAL_FIELDS as readonly string[]).includes(k))).toEqual([]);
    expect(shotIssues(everyKind)).toEqual([]);
  });

  it('a look is left alone by a shot with no focus and no f-stop', () => {
    const look = { ...LOOKS.interior, blur: 0.5 };
    const pose = new CameraPath([hold({ fov: 40 })]).at(5);
    expect(physicalLook(look, pose, 10, 16 / 9)).toBe(look);
  });
});

describe('the optics hold no three.js', () => {
  it('physical.ts imports only the cinema\'s math', () => {
    const froms = [...read('src/cinema/physical.ts').matchAll(/from '([^']+)'/g)].map((m) => m[1]);
    expect(froms).toEqual(['./math.js']);
  });
});
