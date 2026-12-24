/**
 * Areas on the plan: polygons on the floor, each with figures (OEE, scrap,
 * yield, first-time pass, counts…) and thresholds that say when a figure is
 * good, a warning or bad. JSON Schema: schema/areas-v1.json.
 */

/** A figure an area shows, and when it is good or bad. */
export interface AreaFigure {
  label?: string;
  /** Unit shown after the value, such as "%" or "/h". */
  unit?: string;
  /** Whether a higher value is better (the default) or worse. */
  better?: 'higher' | 'lower';
  /** At or past this (in the better direction) the figure is good. */
  good?: number;
  /** Past this (in the worse direction) the figure is bad; between the two it is a warning. */
  bad?: number;
  /** Seconds after the last value before it counts as out of date. Default 300. */
  staleAfter?: number;
}

export interface Area {
  id: string;
  name?: string;
  /** Corners on the floor, [x, z] metres, in order (at least 3; closed automatically). */
  polygon: [x: number, z: number][];
  /** CSS colour for its outline when no figure colours it. */
  color?: string;
  /** Figures by key (such as "oee"). */
  figures?: Record<string, AreaFigure>;
}

/** `{ "areas": 1, "list": [ { "id": "packing", "polygon": [[0,0],[10,0],[10,8],[0,8]], "figures": { "oee": { "unit": "%", "good": 85, "bad": 65 } } } ] }` */
export interface AreasFile {
  areas: 1;
  name?: string;
  list: Area[];
}

/** How a figure stands against its thresholds. */
export type FigureStatus = 'good' | 'warning' | 'bad' | 'none';

const LIMITS = { maxAreas: 2000, maxCorners: 2000, maxFigures: 64, maxIdLength: 128 } as const;
export const AREA_LIMITS = LIMITS;

const isId = (v: unknown) => typeof v === 'string' && v.length > 0 && v.length <= LIMITS.maxIdLength;
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Twice the signed area of a polygon (positive when its corners run counter-clockwise in x–z). */
function signed2(p: readonly [number, number][]): number {
  let s = 0;
  for (let i = 0; i < p.length; i++) {
    const [x1, z1] = p[i]!;
    const [x2, z2] = p[(i + 1) % p.length]!;
    s += x1 * z2 - x2 * z1;
  }
  return s;
}

/** Problems with an areas file, empty when it is good. */
export function validateAreas(f: unknown): { path: string; message: string }[] {
  const out: { path: string; message: string }[] = [];
  if (!f || typeof f !== 'object' || Array.isArray(f)) return [{ path: '', message: 'an areas file is an object { areas: 1, list: [ … ] }' }];
  const o = f as Record<string, unknown>;
  if (o.areas !== 1) out.push({ path: 'areas', message: 'must be 1 (the format version)' });
  for (const k of Object.keys(o)) if (!['areas', 'name', 'list', '$schema'].includes(k)) out.push({ path: k, message: 'is not an areas file key (areas, name, list)' });
  if (o.name !== undefined && typeof o.name !== 'string') out.push({ path: 'name', message: 'must be a string' });
  if (!Array.isArray(o.list)) return [...out, { path: 'list', message: 'must be a list of areas' }];
  if (o.list.length > LIMITS.maxAreas) out.push({ path: 'list', message: `more than ${LIMITS.maxAreas} areas` });
  const ids = new Set<string>();
  o.list.forEach((a, i) => {
    const at = `list[${i}]`;
    if (!a || typeof a !== 'object') return void out.push({ path: at, message: 'must be an object' });
    const r = a as Record<string, unknown>;
    for (const k of Object.keys(r)) if (!['id', 'name', 'polygon', 'color', 'figures'].includes(k)) out.push({ path: `${at}.${k}`, message: 'is not an area key (id, name, polygon, color, figures)' });
    if (!isId(r.id)) out.push({ path: `${at}.id`, message: `must be a non-empty string of at most ${LIMITS.maxIdLength} characters` });
    else if (ids.has(r.id as string)) out.push({ path: `${at}.id`, message: `"${r.id}" is used by another area` });
    else ids.add(r.id as string);
    for (const k of ['name', 'color'] as const) if (r[k] !== undefined && typeof r[k] !== 'string') out.push({ path: `${at}.${k}`, message: 'must be a string' });
    const p = r.polygon;
    if (!Array.isArray(p) || p.length < 3 || p.length > LIMITS.maxCorners || !p.every((c) => Array.isArray(c) && c.length === 2 && isNum(c[0]) && isNum(c[1]))) out.push({ path: `${at}.polygon`, message: `must be 3 to ${LIMITS.maxCorners} corners [x, z]` });
    else if (Math.abs(signed2(p as [number, number][])) < 1e-9) out.push({ path: `${at}.polygon`, message: 'has no area (its corners are on one line)' });
    if (r.figures !== undefined) {
      if (!r.figures || typeof r.figures !== 'object' || Array.isArray(r.figures)) out.push({ path: `${at}.figures`, message: 'must be an object of figure key → { label?, unit?, better?, good?, bad?, staleAfter? }' });
      else {
        const fs = Object.entries(r.figures as Record<string, unknown>);
        if (fs.length > LIMITS.maxFigures) out.push({ path: `${at}.figures`, message: `more than ${LIMITS.maxFigures} figures` });
        for (const [k, v] of fs) {
          const fa = `${at}.figures.${k}`;
          if (!v || typeof v !== 'object') {
            out.push({ path: fa, message: 'must be an object' });
            continue;
          }
          const g = v as Record<string, unknown>;
          for (const key of Object.keys(g)) if (!['label', 'unit', 'better', 'good', 'bad', 'staleAfter'].includes(key)) out.push({ path: `${fa}.${key}`, message: 'is not a figure key (label, unit, better, good, bad, staleAfter)' });
          for (const key of ['label', 'unit'] as const) if (g[key] !== undefined && typeof g[key] !== 'string') out.push({ path: `${fa}.${key}`, message: 'must be a string' });
          if (g.better !== undefined && g.better !== 'higher' && g.better !== 'lower') out.push({ path: `${fa}.better`, message: 'must be "higher" or "lower"' });
          for (const key of ['good', 'bad'] as const) if (g[key] !== undefined && !isNum(g[key])) out.push({ path: `${fa}.${key}`, message: 'must be a number' });
          if (g.staleAfter !== undefined && !(isNum(g.staleAfter) && g.staleAfter > 0)) out.push({ path: `${fa}.staleAfter`, message: 'must be a number of seconds above 0' });
          if (isNum(g.good) && isNum(g.bad)) {
            const lower = g.better === 'lower';
            if (lower ? g.good > g.bad : g.good < g.bad) out.push({ path: fa, message: lower ? 'good must be at or below bad when lower is better' : 'good must be at or above bad when higher is better' });
          }
        }
      }
    }
  });
  return out;
}

/** Whether a point is inside a polygon (on an edge counts as inside). */
export function insidePolygon(x: number, z: number, p: readonly [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
    const [xi, zi] = p[i]!;
    const [xj, zj] = p[j]!;
    // On the edge from j to i?
    const cross = (x - xj) * (zi - zj) - (z - zj) * (xi - xj);
    if (Math.abs(cross) < 1e-9 && x >= Math.min(xi, xj) - 1e-9 && x <= Math.max(xi, xj) + 1e-9 && z >= Math.min(zi, zj) - 1e-9 && z <= Math.max(zi, zj) + 1e-9) return true;
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

/** The ids of the areas a point is in (areas may overlap), in file order. */
export function areasAt(f: AreasFile, x: number, z: number): string[] {
  return f.list.filter((a) => insidePolygon(x, z, a.polygon)).map((a) => a.id);
}

/** Floor area in square metres. */
export function polygonArea(p: readonly [number, number][]): number {
  return Math.abs(signed2(p)) / 2;
}

/** The centre of a polygon's area (where a label goes). */
export function polygonCentroid(p: readonly [number, number][]): { x: number; z: number } {
  const a2 = signed2(p);
  if (Math.abs(a2) < 1e-12) return { x: p.reduce((s, c) => s + c[0], 0) / p.length, z: p.reduce((s, c) => s + c[1], 0) / p.length };
  let cx = 0;
  let cz = 0;
  for (let i = 0; i < p.length; i++) {
    const [x1, z1] = p[i]!;
    const [x2, z2] = p[(i + 1) % p.length]!;
    const k = x1 * z2 - x2 * z1;
    cx += (x1 + x2) * k;
    cz += (z1 + z2) * k;
  }
  return { x: cx / (3 * a2), z: cz / (3 * a2) };
}

/**
 * How a value stands against a figure's thresholds ("none" without thresholds or value).
 * Higher better: good at or above `good`, bad below `bad`, a warning between. Lower better: the
 * other way round. With only `good`, short of it is a warning; with only `bad`, short of it is good.
 */
export function figureStatus(fig: AreaFigure | undefined, value: number | undefined): FigureStatus {
  if (!fig || value === undefined || !Number.isFinite(value) || (fig.good === undefined && fig.bad === undefined)) return 'none';
  const lower = fig.better === 'lower';
  if (fig.good !== undefined && (lower ? value <= fig.good : value >= fig.good)) return 'good';
  if (fig.bad !== undefined && (lower ? value > fig.bad : value < fig.bad)) return 'bad';
  return fig.good === undefined ? 'good' : 'warning';
}
