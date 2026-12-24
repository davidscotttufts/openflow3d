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

/** A plan point (metres) as latitude and longitude, degrees. */
export function planToLatLon(site: SiteFile, x: number, z: number): { lat: number; lon: number } {
  const { east, north } = planToEastNorth(site, x, z);
  const { m, n } = radii(site.lat);
  return { lat: site.lat + ((north / m) * 180) / Math.PI, lon: site.lon + ((east / (n * Math.cos((site.lat * Math.PI) / 180))) * 180) / Math.PI };
}

/** Latitude and longitude (degrees) as a plan point, metres. */
export function latLonToPlan(site: SiteFile, lat: number, lon: number): { x: number; z: number } {
  const { m, n } = radii(site.lat);
  const north = (((lat - site.lat) * Math.PI) / 180) * m;
  const east = (((lon - site.lon) * Math.PI) / 180) * n * Math.cos((site.lat * Math.PI) / 180);
  return eastNorthToPlan(site, east, north);
}

/** Metres of one degree of latitude and of longitude at the site (for scaling a map image). */
export function metresPerDegree(latDeg: number): { lat: number; lon: number } {
  const { m, n } = radii(latDeg);
  return { lat: (m * Math.PI) / 180, lon: (n * Math.cos((latDeg * Math.PI) / 180) * Math.PI) / 180 };
}
