// Plan geometry for the layout editor: points on the floor as [x, z] in metres,
// where tracks start and end, footprints of equipment, and moving and turning
// a node. No DOM and no three.js.
import { DEG } from '../core/math.js';
import { Path } from '../core/path.js';
import type { LiftSpec, NodeSpec, PathSpec, Point, ScenarioSpec, Segment } from '../scenario/spec.js';
import { extraPaletteKind } from './palette.js';

/** A point on the floor, [x, z] in metres (x to the right, z down the screen in the plan). */
export type XZ = [x: number, z: number];

/** A rectangle on the floor: centre, size along its heading (`length`) and across it (`width`), heading in degrees. */
export interface Footprint {
  centre: XZ;
  length: number;
  width: number;
  /** Degrees from +x toward +z. */
  heading: number;
}

/** Round away float noise (1e-6 m), so a moved point reads 1.5, not 1.4999999999999998. */
export const tidy = (v: number): number => {
  const r = Math.round(v * 1e6) / 1e6;
  return Object.is(r, -0) ? 0 : r;
};

/** Degrees into [0, 360). */
export const normDeg = (d: number): number => tidy(((d % 360) + 360) % 360) % 360;

export const dist = (a: XZ, b: XZ): number => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** The unit direction of a heading in degrees. */
export const dir = (deg: number): XZ => [Math.cos(deg * DEG), Math.sin(deg * DEG)];

/** `p` turned by `deg` (from +x toward +z) about `about`. */
export function rotateXZ(p: XZ, deg: number, about: XZ): XZ {
  const c = Math.cos(deg * DEG);
  const s = Math.sin(deg * DEG);
  const x = p[0] - about[0];
  const z = p[1] - about[1];
  return [tidy(about[0] + x * c - z * s), tidy(about[1] + x * s + z * c)];
}

/** Distance from `p` to the segment a–b. */
export function distToSegment(p: XZ, a: XZ, b: XZ): number {
  const dx = b[0] - a[0];
  const dz = b[1] - a[1];
  const len2 = dx * dx + dz * dz;
  const t = len2 > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / len2)) : 0;
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dz));
}

/** Where a path goes, or null if it can't be built (a half-typed segment). */
export function tracePath(path: PathSpec | undefined): { points: XZ[]; y: number; start: XZ; end: XZ; startHeading: number; endHeading: number; length: number } | null {
  if (!path || !Array.isArray(path.start) || !Array.isArray(path.segments) || !path.segments.length) return null;
  try {
    const [x, y, z] = path.start;
    const b = Path.from({ x, y, z }, path.heading ?? 0);
    for (const seg of path.segments) {
      if ('straight' in seg) b.straight(seg.straight);
      else if ('arc' in seg) b.arc(seg.arc[0], seg.arc[1], seg.arc[2] ?? 0);
      else if ('climb' in seg) b.climb(seg.climb[0], seg.climb[1]);
      else if ('to' in seg) b.to({ x: seg.to[0], y: seg.to[1], z: seg.to[2] });
      else return null;
    }
    const endHeading = b.headingDeg;
    const p = b.build();
    const points = p.points.map((q) => [q.x, q.z] as XZ);
    const first = p.pointAt(0);
    return {
      points,
      y,
      start: points[0]!,
      end: points[points.length - 1]!,
      startHeading: path.segments[0] && 'to' in path.segments[0] ? first.yaw / DEG : (path.heading ?? 0),
      endHeading,
      length: p.length,
    };
  } catch {
    return null;
  }
}

/** The position and heading after the first `n` segments of a path (the builder's own state). */
export function pathStateAfter(path: PathSpec, n: number): { at: Point; heading: number } {
  const [x, y, z] = path.start;
  const b = Path.from({ x, y, z }, path.heading ?? 0);
  path.segments.slice(0, n).forEach((seg) => {
    if ('straight' in seg) b.straight(seg.straight);
    else if ('arc' in seg) b.arc(seg.arc[0], seg.arc[1], seg.arc[2] ?? 0);
    else if ('climb' in seg) b.climb(seg.climb[0], seg.climb[1]);
    else b.to({ x: seg.to[0], y: seg.to[1], z: seg.to[2] });
  });
  const q = b.position;
  return { at: [q.x, q.y, q.z], heading: b.headingDeg };
}

/**
 * The arc that leaves `from` heading `heading` (degrees) and passes through
 * `to`, as [radius, degrees] (positive turns from +x toward +z), or null when
 * `to` is straight ahead or behind (no arc does it).
 */
export function arcThrough(from: XZ, heading: number, to: XZ): [radius: number, degrees: number] | null {
  const [dx, dz] = dir(heading);
  const vx = to[0] - from[0];
  const vz = to[1] - from[1];
  const cross = dx * vz - dz * vx;
  const along = dx * vx + dz * vz;
  if (Math.abs(cross) < 1e-9) return null;
  const r = (vx * vx + vz * vz) / (2 * Math.abs(cross));
  const deg = (2 * Math.atan2(Math.abs(cross), along)) / DEG;
  return [r, Math.sign(cross) * deg];
}

/** The ends of a placed node's work area, `ahead` metres before and after it along its yaw. */
export function placedPorts(position: Point, yaw = 0, ahead = 0.6): { in: XZ; out: XZ } {
  const [dx, dz] = dir(yaw);
  return { in: [tidy(position[0] - dx * ahead), tidy(position[2] - dz * ahead)], out: [tidy(position[0] + dx * ahead), tidy(position[2] + dz * ahead)] };
}

const box = (position: Point, yaw: number | undefined, length: number, width: number, forward = 0): Footprint => {
  const [dx, dz] = dir(yaw ?? 0);
  return { centre: [position[0] + dx * forward, position[2] + dz * forward], length, width, heading: yaw ?? 0 };
};

/**
 * A rough footprint of a placed node in the plan, for picking and drawing it
 * (the 3D view under the editor shows the real shape). Null for nodes drawn
 * as lines or points (tracks, sorters, fleets, crews, sources, sinks).
 */
export function footprint(n: NodeSpec): Footprint | null {
  switch (n.type) {
    case 'station': {
      const rows = Math.ceil((n.capacity ?? 1) / (n.columns ?? 1));
      return box(n.position, n.yaw, Math.max(1, rows * (n.slotPitch ?? 0.7)), Math.max(1, (n.columns ?? 1) * 0.7));
    }
    case 'aisle': {
      const len = (n.frontLength ?? 3) + (n.bays ?? 20) * (n.bayPitch ?? 0.75);
      return box(n.position, n.yaw, len, 1.2 + 2 * (n.depth ?? 1) * (n.slotDepth ?? 0.65), len / 2);
    }
    case 'workstation':
      return box(n.position, n.yaw, 2, 2);
    case 'palletizer':
    case 'depalletizer':
      return box(n.position, n.yaw, 2.4, 2.4);
    case 'dock':
      return box(n.position, n.yaw, 3, 3.5);
    default: {
      const l = n as unknown as LiftSpec;
      if (l.type === 'lift') return box(l.position, l.yaw, 1.6, 1.4);
      // A registered palette kind (openflow3d/equipment-extra's): its size at its position.
      const o = n as unknown as { type: string; position?: Point; yaw?: number };
      const k = extraPaletteKind(o.type);
      const size = k?.size?.(n);
      if (!size || !Array.isArray(o.position)) return null;
      const [along, across] = k!.offset?.(n) ?? [0, 0];
      const [sx, sz] = dir((o.yaw ?? 0) + 90);
      const f = box(o.position, o.yaw, size[0], size[1], along);
      return { ...f, centre: [f.centre[0] + sx * across, f.centre[1] + sz * across] };
    }
  }
}

/** Whether `p` is inside a footprint, grown by `pad` metres. */
export function inFootprint(p: XZ, f: Footprint, pad = 0): boolean {
  const [dx, dz] = dir(f.heading);
  const vx = p[0] - f.centre[0];
  const vz = p[1] - f.centre[1];
  return Math.abs(vx * dx + vz * dz) <= f.length / 2 + pad && Math.abs(-vx * dz + vz * dx) <= f.width / 2 + pad;
}

/** The four corners of a footprint, for drawing. */
export function corners(f: Footprint): XZ[] {
  const [dx, dz] = dir(f.heading);
  const l = f.length / 2;
  const w = f.width / 2;
  return [
    [l, w],
    [l, -w],
    [-l, -w],
    [-l, w],
  ].map(([a, b]) => [f.centre[0] + dx * a! - dz * b!, f.centre[1] + dz * a! + dx * b!] as XZ);
}

/** A copy of `n` with every floor point passed through `f` (x, z only; heights stay), and headings and yaws turned by `turn` degrees. */
export function mapNode(n: NodeSpec, f: (p: XZ) => XZ, turn = 0): NodeSpec {
  const pt = (p: Point): Point => {
    const [x, z] = f([p[0], p[2]]);
    return [tidy(x), p[1], tidy(z)];
  };
  const yaw = (v: number | undefined): number | undefined => {
    if (!turn) return v;
    // Turned back to 0: left out, as the format's default.
    const r = normDeg((v ?? 0) + turn);
    return r === 0 ? undefined : r;
  };
  const withYaw = <T extends { yaw?: number }>(o: T): T => {
    const y = yaw(o.yaw);
    const out = { ...o };
    if (y === undefined) delete out.yaw;
    else out.yaw = y;
    return out;
  };
  const path = (p: PathSpec): PathSpec => {
    const out: PathSpec = { ...p, start: pt(p.start), segments: p.segments.map((s): Segment => ('to' in s ? { to: pt(s.to) } : s)) };
    const h = turn ? normDeg((p.heading ?? 0) + turn) : p.heading;
    if (h === undefined || (turn && h === 0)) delete out.heading;
    else out.heading = h;
    return out;
  };
  const waypoints = (w: Record<string, Point>): Record<string, Point> => Object.fromEntries(Object.entries(w).map(([k, v]) => [k, pt(v)]));
  switch (n.type) {
    case 'track':
    case 'sorter':
      return { ...n, path: path(n.path) };
    case 'station':
    case 'aisle':
    case 'workstation':
    case 'palletizer':
    case 'depalletizer':
    case 'dock':
      return withYaw({ ...n, position: pt(n.position) });
    case 'crew':
      return { ...n, home: pt(n.home), ...(n.walkGraph && { walkGraph: { ...n.walkGraph, waypoints: waypoints(n.walkGraph.waypoints) } }) };
    case 'fleet':
      return { ...n, waypoints: waypoints(n.waypoints) };
    case 'sink':
      return n.position ? { ...n, position: pt(n.position) } : n;
    default: {
      // Other node types (openflow3d/equipment-extra's): a position and yaw, or a route of floor points.
      const o = n as unknown as { position?: unknown; route?: unknown; yaw?: number };
      if (Array.isArray(o.position) && o.position.length === 3) return withYaw({ ...o, position: pt(o.position as Point) }) as unknown as NodeSpec;
      if (Array.isArray(o.route)) return { ...o, route: o.route.map((q) => (Array.isArray(q) && q.length === 2 ? f(q as XZ).map(tidy) : q)) } as unknown as NodeSpec;
      return n;
    }
  }
}

/** Where a node is in the plan: the point it is moved and turned about. Null for a source (drawn at the track it feeds). */
export function anchorOf(n: NodeSpec, spec?: ScenarioSpec): XZ | null {
  switch (n.type) {
    case 'track':
    case 'sorter':
      return Array.isArray(n.path?.start) ? [n.path.start[0], n.path.start[2]] : null;
    case 'crew':
      return Array.isArray(n.home) ? [n.home[0], n.home[2]] : null;
    case 'fleet': {
      const pts = Object.values(n.waypoints ?? {}).filter(Array.isArray);
      if (!pts.length) return null;
      return [tidy(pts.reduce((s, p) => s + p[0], 0) / pts.length), tidy(pts.reduce((s, p) => s + p[2], 0) / pts.length)];
    }
    case 'sink': {
      if (Array.isArray(n.position)) return [n.position[0], n.position[2]];
      // Drawn just past the end of the first track that leads into it.
      const feed = spec?.nodes.find((m) => m.type === 'track' && m.exits?.includes(n.id));
      const t = feed && feed.type === 'track' ? tracePath(feed.path) : null;
      if (!t) return null;
      const [dx, dz] = dir(t.endHeading);
      return [tidy(t.end[0] + dx * 0.6), tidy(t.end[1] + dz * 0.6)];
    }
    case 'source': {
      const out = spec?.nodes.find((m) => m.id === n.output);
      if (!out) return null;
      if (out.type === 'track') {
        const t = tracePath(out.path);
        if (!t) return null;
        const [dx, dz] = dir(t.startHeading);
        return [tidy(t.start[0] - dx * 0.8), tidy(t.start[1] - dz * 0.8)];
      }
      const a = anchorOf(out, spec);
      return a && [tidy(a[0] - 1.2), a[1]];
    }
    default: {
      const o = n as unknown as { position?: unknown; route?: unknown };
      if (Array.isArray(o.position)) return [o.position[0] as number, o.position[2] as number];
      // A route (a tugger train's): its first point.
      const first = Array.isArray(o.route) ? (o.route[0] as unknown) : undefined;
      return Array.isArray(first) && first.length === 2 ? [first[0] as number, first[1] as number] : null;
    }
  }
}
