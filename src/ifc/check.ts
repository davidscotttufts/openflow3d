// Checking a scenario against the building it stands in: conveyors that run
// through a wall or a column, machines placed on top of one, docks that are
// not at a dock door. The issues have the layout editor's shape (path,
// message, node id, field, severity), so they can be listed with its own.
import { assertKnownKeys } from '../core/keys.js';
import { footprint, corners, tracePath } from '../editor/geometry.js';
import type { ScenarioSpec } from '../scenario/spec.js';
import { assertScenario } from '../scenario/validate.js';
import { insidePolygon, type Pt } from './outline.js';
import type { BuildingObstacle, BuildingPlan } from './read.js';

/** A problem with where something stands in the building (the layout editor's `EditorIssue` shape). */
export interface BuildingIssue {
  /** The path in the scenario ("nodes[3].path"). */
  path: string;
  message: string;
  /** The node it is about. */
  id: string | null;
  field: string | null;
  severity: 'warning';
}

export interface BuildingIssueOptions {
  /** A dock further than this (m) from every dock door is reported. Default 3. */
  dockReach?: number;
}

const cross = (o: Pt, a: Pt, b: Pt) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);

/** True when segments ab and cd cross or touch. */
function segmentsMeet(a: Pt, b: Pt, c: Pt, d: Pt): boolean {
  const d1 = cross(c, d, a);
  const d2 = cross(c, d, b);
  const d3 = cross(a, b, c);
  const d4 = cross(a, b, d);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return true;
  const on = (p: Pt, q: Pt, r: Pt) => Math.min(p[0], q[0]) - 1e-9 <= r[0] && r[0] <= Math.max(p[0], q[0]) + 1e-9 && Math.min(p[1], q[1]) - 1e-9 <= r[1] && r[1] <= Math.max(p[1], q[1]) + 1e-9;
  return (d1 === 0 && on(c, d, a)) || (d2 === 0 && on(c, d, b)) || (d3 === 0 && on(a, b, c)) || (d4 === 0 && on(a, b, d));
}

/** Where segment ab first meets the polygon (going from a), or null. */
function segmentHits(a: Pt, b: Pt, poly: readonly Pt[]): Pt | null {
  if (insidePolygon(a, poly)) return a;
  let best = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const c = poly[j]!;
    const d = poly[i]!;
    if (!segmentsMeet(a, b, c, d)) continue;
    const den = (b[0] - a[0]) * (d[1] - c[1]) - (b[1] - a[1]) * (d[0] - c[0]);
    // Parallel and touching: the nearer end of the edge.
    const t = den ? ((c[0] - a[0]) * (d[1] - c[1]) - (c[1] - a[1]) * (d[0] - c[0])) / den : 0;
    best = Math.min(best, Math.max(0, Math.min(1, t)));
  }
  if (best !== Infinity) return [a[0] + best * (b[0] - a[0]), a[1] + best * (b[1] - a[1])];
  return insidePolygon(b, poly) ? b : null;
}

/** True when two polygons overlap (share any area or touch). */
function polygonsMeet(p: readonly Pt[], q: readonly Pt[]): boolean {
  if (p.some((v) => insidePolygon(v, q)) || q.some((v) => insidePolygon(v, p))) return true;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) for (let k = 0, l = q.length - 1; k < q.length; l = k++) if (segmentsMeet(p[j]!, p[i]!, q[l]!, q[k]!)) return true;
  return false;
}

const label = (o: BuildingObstacle) => `${o.kind} ${o.name ? `"${o.name}" ` : ''}(${o.id})`;
const at = (p: Pt) => `(${p[0].toFixed(2)}, ${p[1].toFixed(2)})`;

function checkBuilding(b: unknown): asserts b is BuildingPlan {
  const ok = b && typeof b === 'object' && Array.isArray((b as BuildingPlan).obstacles) && Array.isArray((b as BuildingPlan).doors);
  if (!ok) throw new TypeError('buildingIssues: give the building from importIfc (layout.building, with obstacles and doors)');
  (b as BuildingPlan).obstacles.forEach((o, i) => {
    if (!o || !Array.isArray(o.outlines) || !o.outlines.every((l) => Array.isArray(l) && l.every((p) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite))))
      throw new TypeError(`buildingIssues: building.obstacles[${i}].outlines must be a list of polygons of [x, y] points`);
    if (!Number.isFinite(o.bottom) || !Number.isFinite(o.top)) throw new TypeError(`buildingIssues: building.obstacles[${i}] needs bottom and top (m)`);
  });
}

/**
 * Where a scenario clashes with the building: a conveyor or sorter that runs
 * through a wall, column, rack or other obstacle at its height; a station,
 * aisle, workstation, palletiser or dock whose footprint overlaps one; a dock
 * further than `dockReach` from every dock door. Scenario x, −z is the plan's
 * x, y (as `layoutToScenario` turns it). Warnings, in the layout editor's
 * issue shape.
 */
export function buildingIssues(scenario: ScenarioSpec, building: BuildingPlan, opts: BuildingIssueOptions = {}): BuildingIssue[] {
  assertKnownKeys(opts, ['dockReach'], 'buildingIssues');
  const reach = opts.dockReach ?? 3;
  if (!(typeof reach === 'number' && Number.isFinite(reach) && reach >= 0)) throw new RangeError(`buildingIssues: dockReach must be metres ≥ 0, not ${JSON.stringify(reach)}`);
  const spec = assertScenario(scenario);
  checkBuilding(building);
  const out: BuildingIssue[] = [];
  const plan = (x: number, z: number): Pt => [x, -z];
  const atHeight = (y0: number, y1: number) => building.obstacles.filter((o) => o.bottom <= y1 && o.top >= y0);
  spec.nodes.forEach((n, i) => {
    if (n.type === 'track' || n.type === 'sorter') {
      const t = tracePath(n.path);
      if (!t) return;
      const pts = t.points.map((p) => plan(p[0], p[1]));
      for (const o of atHeight(t.y - 0.1, t.y + 0.1)) {
        let hit: Pt | null = null;
        for (let k = 1; k < pts.length && !hit; k++) for (const poly of o.outlines) if ((hit = segmentHits(pts[k - 1]!, pts[k]!, poly))) break;
        if (hit) out.push({ path: `nodes[${i}].path`, message: `runs through ${label(o)} near ${at(hit)}`, id: n.id, field: 'path', severity: 'warning' });
      }
      return;
    }
    const f = footprint(n);
    if (!f || !('position' in n) || !Array.isArray(n.position)) return;
    const box = corners(f).map((c) => plan(c[0], c[1]));
    const y = n.position[1];
    for (const o of atHeight(y, y + 1)) if (o.outlines.some((poly) => polygonsMeet(box, poly))) out.push({ path: `nodes[${i}].position`, message: `stands on ${label(o)}`, id: n.id, field: 'position', severity: 'warning' });
    if (n.type === 'dock') {
      const docks = building.doors.filter((d) => d.dock);
      if (!docks.length) return;
      const p = plan(n.position[0], n.position[2]);
      let best = docks[0]!;
      let bestD = Infinity;
      for (const d of docks) {
        const dd = Math.hypot(d.at[0] - p[0], d.at[1] - p[1]);
        if (dd < bestD) [best, bestD] = [d, dd];
      }
      if (bestD > reach) out.push({ path: `nodes[${i}].position`, message: `is ${bestD.toFixed(1)} m from the nearest dock door, ${best.name ? `"${best.name}" ` : ''}(${best.id}) at ${at(best.at)}`, id: n.id, field: 'position', severity: 'warning' });
    }
  });
  return out;
}
