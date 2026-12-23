// The openflow3d metadata on a stage's node prims, shared by the exporter
// (animated.ts) and the importer (import/read.ts). No three.js.

/**
 * Where a scenario node stands, as the stage tags it (`openflow3d:position`):
 * its position, else its home (a crew), its path's start (a track or sorter)
 * or its first waypoint (a fleet). Undefined for nodes that stand nowhere
 * (a source, a sink without a position).
 */
export function nodeAnchor(n: Record<string, unknown>): [number, number, number] | undefined {
  const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
  const p3 = (v: unknown) => (Array.isArray(v) && v.length === 3 && v.every(fin) ? ([v[0], v[1], v[2]] as [number, number, number]) : undefined);
  const path = n.path && typeof n.path === 'object' ? (n.path as { start?: unknown }) : undefined;
  const wp = n.waypoints && typeof n.waypoints === 'object' && !Array.isArray(n.waypoints) ? Object.values(n.waypoints as object)[0] : undefined;
  return p3(n.position) ?? p3(n.home) ?? p3(path?.start) ?? p3(wp);
}
