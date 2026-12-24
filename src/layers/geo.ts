/**
 * Where the site is on the earth: a site file gives the latitude and longitude
 * of the plan's origin and the compass bearing of its +x axis, and these turn
 * plan metres into latitude and longitude and back (a local tangent plane on the
 * WGS 84 ellipsoid: within a few centimetres over a site of a few kilometres).
 * JSON Schema: schema/site-v1.json.
 */

/** `{ "site": 1, "lat": 52.3702, "lon": 4.8952, "bearingX": 90 }` */
export interface SiteFile {
  site: 1;
  name?: string;
  /** Latitude of the plan's origin, degrees (north positive). */
  lat: number;
  /** Longitude of the plan's origin, degrees (east positive). */
  lon: number;
  /** Compass bearing of the plan's +x axis, degrees clockwise from true north. Default 90 (+x east, so +z points south). */
  bearingX?: number;
  /** Height of the floor above sea level, metres. */
  altitude?: number;
}

const A = 6378137; // WGS 84 semi-major axis, m
const E2 = 6.69437999014e-3; // WGS 84 first eccentricity squared

/** Problems with a site file, empty when it is good. */
export function validateSite(f: unknown): { path: string; message: string }[] {
  const out: { path: string; message: string }[] = [];
  if (!f || typeof f !== 'object' || Array.isArray(f)) return [{ path: '', message: 'a site file is an object { site: 1, lat, lon }' }];
  const o = f as Record<string, unknown>;
  const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
  if (o.site !== 1) out.push({ path: 'site', message: 'must be 1 (the format version)' });
  for (const k of Object.keys(o)) if (!['site', 'name', 'lat', 'lon', 'bearingX', 'altitude', '$schema'].includes(k)) out.push({ path: k, message: 'is not a site key (site, name, lat, lon, bearingX, altitude)' });
  if (!num(o.lat) || o.lat < -89.9 || o.lat > 89.9) out.push({ path: 'lat', message: 'must be degrees from -89.9 to 89.9' });
  if (!num(o.lon) || o.lon < -180 || o.lon > 180) out.push({ path: 'lon', message: 'must be degrees from -180 to 180' });
  if (o.bearingX !== undefined && !num(o.bearingX)) out.push({ path: 'bearingX', message: 'must be degrees' });
  if (o.altitude !== undefined && !num(o.altitude)) out.push({ path: 'altitude', message: 'must be metres' });
  if (o.name !== undefined && typeof o.name !== 'string') out.push({ path: 'name', message: 'must be a string' });
  return out;
}

function radii(latDeg: number): { m: number; n: number } {
  const s = Math.sin((latDeg * Math.PI) / 180);
  const w = 1 - E2 * s * s;
  return { m: (A * (1 - E2)) / Math.pow(w, 1.5), n: A / Math.sqrt(w) };
}

/** Plan metres to metres east and north of the origin. */
export function planToEastNorth(site: SiteFile, x: number, z: number): { east: number; north: number } {
  const b = (((site.bearingX ?? 90) * Math.PI) / 180);
  return { east: x * Math.sin(b) + z * Math.cos(b), north: x * Math.cos(b) - z * Math.sin(b) };
}

/** Metres east and north of the origin to plan metres. */
export function eastNorthToPlan(site: SiteFile, east: number, north: number): { x: number; z: number } {
  const b = (((site.bearingX ?? 90) * Math.PI) / 180);
  return { x: east * Math.sin(b) + north * Math.cos(b), z: east * Math.cos(b) - north * Math.sin(b) };
}

// The plane touching the WGS 84 ellipsoid at the origin (east, north, up), by way of
// earth-centred coordinates, so it holds over a site of a few kilometres.
const D = Math.PI / 180;
function ecef(latDeg: number, lonDeg: number, h = 0): [number, number, number] {
  const la = latDeg * D, lo = lonDeg * D;
  const n = A / Math.sqrt(1 - E2 * Math.sin(la) ** 2);
  return [(n + h) * Math.cos(la) * Math.cos(lo), (n + h) * Math.cos(la) * Math.sin(lo), (n * (1 - E2) + h) * Math.sin(la)];
}
function frame(latDeg: number, lonDeg: number) {
  const la = latDeg * D, lo = lonDeg * D;
  const [sl, cl, so, co] = [Math.sin(la), Math.cos(la), Math.sin(lo), Math.cos(lo)];
  return { e: [-so, co, 0], n: [-sl * co, -sl * so, cl], u: [cl * co, cl * so, sl] };
}

/** A plan point (metres) as latitude and longitude, degrees (the point of the ground plane under it). */
export function planToLatLon(site: SiteFile, x: number, z: number): { lat: number; lon: number } {
  const { east, north } = planToEastNorth(site, x, z);
  const o = ecef(site.lat, site.lon);
  const f = frame(site.lat, site.lon);
  const p = [0, 1, 2].map((i) => o[i]! + east * f.e[i]! + north * f.n[i]!) as [number, number, number];
  // Earth-centred to latitude and longitude (a few rounds of the usual iteration; height is dropped).
  const lon = Math.atan2(p[1], p[0]);
  const r = Math.hypot(p[0], p[1]);
  let lat = Math.atan2(p[2], r * (1 - E2));
  for (let i = 0; i < 5; i++) {
    const n = A / Math.sqrt(1 - E2 * Math.sin(lat) ** 2);
    const h = r / Math.cos(lat) - n;
    lat = Math.atan2(p[2], r * (1 - (E2 * n) / (n + h)));
  }
  return { lat: lat / D, lon: lon / D };
}

/** Latitude and longitude (degrees) as a plan point, metres (on the ground plane). */
export function latLonToPlan(site: SiteFile, lat: number, lon: number): { x: number; z: number } {
  const o = ecef(site.lat, site.lon);
  const q = ecef(lat, lon);
  const f = frame(site.lat, site.lon);
  const d = [q[0] - o[0], q[1] - o[1], q[2] - o[2]];
  const dot = (v: number[]) => v[0]! * d[0]! + v[1]! * d[1]! + v[2]! * d[2]!;
  return eastNorthToPlan(site, dot(f.e), dot(f.n));
}

/** Metres of one degree of latitude and of longitude at the site (for scaling a map image). */
export function metresPerDegree(latDeg: number): { lat: number; lon: number } {
  const { m, n } = radii(latDeg);
  return { lat: (m * Math.PI) / 180, lon: (n * Math.cos((latDeg * Math.PI) / 180) * Math.PI) / 180 };
}
