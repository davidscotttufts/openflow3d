// Layout checks the equipment and the scenario validator share. Kept apart from the equipment classes,
// so the validator doesn't take them in.
import type { Path } from '../path.js';

/** How far apart, in metres, a sorter loop's end may be from its start. */
const LOOP_GAP = 0.05;

/**
 * Carriers ride round and round: a path that doesn't end where it starts would make them jump the gap.
 * Returns how far apart its ends are (for a message), or null when it closes. The scenario validator uses it too.
 */
export function openLoop(path: Path): string | null {
  const a0 = path.pointAt(0, { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 });
  const a1 = path.pointAt(path.length, { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 });
  const gap = Math.hypot(a1.x - a0.x, a1.y - a0.y, a1.z - a0.z);
  return gap <= LOOP_GAP ? null : `ends ${gap.toFixed(2)} m from where it starts (at most ${LOOP_GAP} m)`;
}

/**
 * Two waypoints in one place (to the millimetre) would let two vehicles stand in the same spot.
 * Returns the first two found, or undefined. The scenario validator uses it too.
 */
export function samePlace(points: [string, { x: number; y: number; z: number }][]): [string, string] | undefined {
  const seen = new Map<string, string>();
  for (const [k, p] of points) {
    const key = [p.x, p.y, p.z].map((x) => Math.round(x * 1000)).join();
    const other = seen.get(key);
    if (other !== undefined) return [other, k];
    seen.set(key, k);
  }
}
