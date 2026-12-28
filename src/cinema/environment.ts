// Sky, sun and weather as pure functions of simulation time and a seed: the
// same t and seed always give the same sky. The three.js side (src/cinema/sky.ts)
// turns these numbers into lights, a sky dome, fog and rain.
import { type Keyed, type Vec3, hash01, keyedAt, lerp, noise1 } from './math.js';

/** Weather, each part 0..1: a constant or [time, value] keys in simulation seconds. */
export interface WeatherSpec {
  /** Cloud cover: dims and greys the sun and sky. Default 0. */
  cloud?: Keyed;
  /** Rain: streaks round the camera, and a darker, wetter look. Default 0. */
  rain?: Keyed;
  /** Fog or haze: brings the fog in. Default 0. */
  fog?: Keyed;
  /** Lightning flashes while rain is 0.7 or more. Default false. */
  lightning?: boolean;
  /** How much the weather wanders round its keyed values (0..1). Default 0.3. */
  variation?: number;
}

/** The sky and sun over a scene, by time of day and weather. */
export interface EnvironmentSpec {
  /** Hour of the day (0–24) at simulation time t: a constant, or [time, hour] keys (time-lapse). Default 13. */
  hour?: Keyed;
  /** Latitude in degrees (north positive). Default 50. */
  latitude?: number;
  /** Day of the year, 1–366. Default 172 (around midsummer in the north). */
  day?: number;
  /** Compass bearing of the scene's −Z axis, degrees (0: −Z is north, +X east). Default 0. */
  north?: number;
  weather?: WeatherSpec;
  /** Seed for the weather's variation, lightning and rain. Default 1. */
  seed?: number;
  /** Pole lamps, lit while the sun is down: for a plant with no building round it. true for the defaults. Default none. */
  lamps?: boolean | LampsSpec;
}

/** Pole lamps round a plant in the open, lit from dusk to dawn. */
export interface LampsSpec {
  /** Where the poles stand, [x, z] each (on y = 0). Default: round the plant's bounds. */
  at?: [number, number][];
  /** Metres between poles round the bounds. Default 24. */
  spacing?: number;
  /** How far outside the bounds the poles stand, m. Default 4. */
  margin?: number;
  /** Pole height, m. Default 8. */
  height?: number;
  /** Lamp colour, 0xRRGGBB. Default 0xffd2a0 (warm white). */
  color?: number;
  /** Lamps with a real light, at most; the others glow and light a pool on the ground. Default 6. */
  lights?: number;
}

/**
 * Where the lamps' poles stand: `lamps.at`, or round a plant's bounds,
 * `margin` outside them and about `spacing` apart (4 to 400 poles).
 */
export function lampPoints(lamps: LampsSpec, bounds?: { x0: number; x1: number; z0: number; z1: number } | null): [number, number][] {
  if (lamps.at) return lamps.at.map(([x, z]) => [x, z]);
  if (!bounds) return [];
  const m = lamps.margin ?? 4;
  const [x0, z0, w, d] = [bounds.x0 - m, bounds.z0 - m, bounds.x1 - bounds.x0 + 2 * m, bounds.z1 - bounds.z0 + 2 * m];
  const n = Math.min(400, Math.max(4, Math.round((2 * (w + d)) / (lamps.spacing ?? 24))));
  const out: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    // Walk the outline from the (x0, z0) corner.
    let p = (i / n) * 2 * (w + d);
    if (p < w) out.push([x0 + p, z0]);
    else if ((p -= w) < d) out.push([x0 + w, z0 + p]);
    else if ((p -= d) < w) out.push([x0 + w - p, z0 + d]);
    else out.push([x0, z0 + d - (p - w)]);
  }
  return out;
}

/** Where the sun is. */
export interface SunPosition {
  /** Above the horizon, radians (negative at night). */
  elevation: number;
  /** Compass bearing, radians clockwise from north. */
  azimuth: number;
  /** Unit vector from the ground toward the sun, in scene axes (+Y up). */
  direction: Vec3;
}

const DEG = Math.PI / 180;

/**
 * The sun's position for an hour of the day (local solar time), latitude and
 * day of the year. A textbook approximation (declination and hour angle), good
 * to a degree or two: enough for light and shadows, not for navigation.
 */
export function sunPosition(hour: number, latitude = 50, day = 172, north = 0): SunPosition {
  for (const [k, v] of Object.entries({ hour, latitude, day, north })) if (!Number.isFinite(v)) throw new RangeError(`sunPosition: ${k} must be a finite number, got ${String(v)}`);
  const phi = Math.max(-90, Math.min(90, latitude)) * DEG;
  const decl = 23.44 * DEG * Math.sin((2 * Math.PI * (284 + day)) / 365);
  const H = 15 * DEG * (hour - 12);
  // East, north and up components of the direction to the sun.
  const E = -Math.cos(decl) * Math.sin(H);
  const N = Math.sin(decl) * Math.cos(phi) - Math.cos(decl) * Math.cos(H) * Math.sin(phi);
  const U = Math.sin(decl) * Math.sin(phi) + Math.cos(decl) * Math.cos(H) * Math.cos(phi);
  const elevation = Math.asin(Math.max(-1, Math.min(1, U)));
  const azimuth = (Math.atan2(E, N) + 2 * Math.PI) % (2 * Math.PI);
  // Scene axes: −Z is north and +X east, turned by `north` about +Y.
  const r = north * DEG;
  const x0 = E;
  const z0 = -N;
  const direction = { x: x0 * Math.cos(r) + z0 * Math.sin(r), y: U, z: -x0 * Math.sin(r) + z0 * Math.cos(r) };
  return { elevation, azimuth, direction };
}

/** The weather at time t: each part 0..1, plus `flash`, a lightning flash's brightness (0 most of the time). */
export interface WeatherState {
  cloud: number;
  rain: number;
  fog: number;
  flash: number;
}

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

/**
 * The weather at simulation time t: the keyed values, wandering a little by
 * seeded noise (one change a minute or so), and lightning flashes at seeded
 * times while the rain is heavy. Pure: same t and seed, same weather.
 */
export function weatherAt(spec: WeatherSpec | undefined, t: number, seed = 1): WeatherState {
  const w = spec ?? {};
  const v = clamp01(w.variation ?? 0.3);
  const wander = (k: Keyed | undefined, stream: number) => {
    const base = keyedAt(k ?? 0, t);
    if (base <= 0) return 0;
    return clamp01(base + (noise1(seed * 31 + stream, t / 70) - 0.5) * 0.4 * v * Math.min(1, base * 2));
  };
  const rain = wander(w.rain, 2);
  let flash = 0;
  if (w.lightning && rain >= 0.7) {
    // One chance of a strike in each 9-second window, at a seeded moment in it; a strike flickers twice.
    const span = 9;
    for (const b of [Math.floor(t / span), Math.floor(t / span) - 1]) {
      if (hash01(seed, b, 101) > 0.45) continue;
      const at = b * span + hash01(seed, b, 102) * (span - 1);
      const dt = t - at;
      if (dt >= 0 && dt < 0.45) flash = Math.max(flash, dt < 0.08 ? 1 : dt < 0.16 ? 0.25 : dt < 0.24 ? 0.8 : 0.8 * (1 - (dt - 0.24) / 0.21));
    }
  }
  return { cloud: Math.max(wander(w.cloud, 1), rain * 0.8), rain, fog: wander(w.fog, 3), flash };
}

/** Colours (0xRRGGBB) and intensities for a sky. */
export interface SkyState {
  sun: SunPosition;
  zenith: number;
  horizon: number;
  ground: number;
  sunColor: number;
  /** Sun light intensity (three.js units, as the lighting presets use). */
  sunIntensity: number;
  /** Hemisphere (sky) light colour and intensity. */
  skyColor: number;
  skyIntensity: number;
  /** Fog colour and how far it reaches, as a share of the scene's size (smaller is thicker). */
  fogColor: number;
  fogReach: number;
  /** Tone-mapping exposure. */
  exposure: number;
  weather: WeatherState;
  /** The hour shown (0–24). */
  hour: number;
  /** Rain streaks' colour: darker and bluish grey by day, pale at night. */
  rainColor?: number;
  /** How far pole lamps are on: 0 in daylight, rising as the sun nears the horizon (from 1° up), 1 once it is 3° below. */
  lamps?: number;
}

/** Mix two 0xRRGGBB colours. */
export function mixColor(a: number, b: number, u: number): number {
  u = clamp01(u);
  const ch = (c: number, s: number) => (c >> s) & 255;
  const m = (s: number) => Math.round(lerp(ch(a, s), ch(b, s), u)) << s;
  return (m(16) | m(8) | m(0)) >>> 0;
}

const smooth = (e0: number, e1: number, x: number) => {
  const u = clamp01((x - e0) / (e1 - e0));
  return u * u * (3 - 2 * u);
};

/**
 * The sky at simulation time t: the sun's position from the keyed hour, and
 * colours that go from night through dawn and dusk to day, greyed by cloud and
 * rain, with lightning brightening it. Pure: same spec, t and seed, same sky.
 */
export function skyAt(spec: EnvironmentSpec | undefined, t: number): SkyState {
  const s = spec ?? {};
  const hour = ((keyedAt(s.hour ?? 13, t, 'linear') % 24) + 24) % 24;
  const sun = sunPosition(hour, s.latitude ?? 50, s.day ?? 172, s.north ?? 0);
  const weather = weatherAt(s.weather, t, s.seed ?? 1);
  const el = sun.elevation / DEG;
  const day = smooth(-4, 12, el); // 0 at night, 1 in full day
  const golden = smooth(-6, 2, el) * (1 - smooth(4, 16, el)); // dawn and dusk glow
  const night = 1 - smooth(-12, -2, el);
  let zenith = mixColor(0x0a1230, 0x3f7bd6, day);
  let horizon = mixColor(mixColor(0x18223d, 0xb9d3ef, day), 0xf2995a, golden * 0.8);
  let sunColor = mixColor(0xffd9a8, 0xfff6ea, smooth(5, 30, el));
  zenith = mixColor(zenith, 0x05070f, night * 0.5);
  horizon = mixColor(horizon, 0x0b1020, night * 0.6);
  const grey = clamp01(weather.cloud * 0.85);
  const greyDay = mixColor(0x5d6670, 0xa9b1ba, day);
  zenith = mixColor(zenith, greyDay, grey);
  horizon = mixColor(horizon, mixColor(greyDay, 0xc2c8ce, 0.4), grey);
  sunColor = mixColor(sunColor, 0xd8dde2, grey);
  const sunUp = smooth(-2, 8, el);
  let sunIntensity = 2.4 * sunUp * (1 - 0.75 * weather.cloud);
  let skyIntensity = 0.25 + 1.35 * day * (1 - 0.3 * weather.cloud);
  let skyColor = mixColor(mixColor(0x3a4870, 0xdfeaff, day), 0xffd2a8, golden * 0.4);
  if (weather.flash > 0) {
    skyIntensity += 3 * weather.flash;
    skyColor = mixColor(skyColor, 0xe6eeff, weather.flash);
    zenith = mixColor(zenith, 0xbfcbe6, weather.flash * 0.6);
    horizon = mixColor(horizon, 0xd5def0, weather.flash * 0.6);
  }
  sunIntensity = Math.max(0, sunIntensity);
  const fogColor = mixColor(horizon, 0x8f979f, weather.fog * 0.5 + weather.rain * 0.3);
  // Clear air reaches far; fog and rain bring it in.
  const fogReach = lerp(6, 0.35, clamp01(weather.fog * 0.9 + weather.rain * 0.35));
  const exposure = lerp(0.55, 1, day) * (1 - 0.1 * weather.cloud);
  // Rain by day is dark against the sky, a shade of the air's own grey; at night it stays pale.
  const rainColor = mixColor(0xc4d0dc, mixColor(fogColor, 0x34404e, 0.6), day);
  return { sun, zenith, horizon, ground: mixColor(0x1b1d22, 0x6f6a60, day), sunColor, sunIntensity, skyColor, skyIntensity, fogColor, fogReach, exposure, weather, hour, rainColor, lamps: 1 - smooth(-3, 1, el) };
}
