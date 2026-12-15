// The stacking rules of a load plan: a case's box, the top-down overlap test,
// "rests on", the cases that block an unload (the rehandle rule), and the
// order a pallet is built in.
import type { CaseSpec } from './plan.js';

/** Default slack for touching faces, metres (1 mm). */
export const DELIVERY_TOLERANCE = 0.001;

/**
 * Default support gap, metres (5 mm): a case is held up by the cases under
 * it whose tops are at most this far below its base. Layer-built pallets
 * leave such gaps: a layer goes at the height of its tallest case.
 */
export const DELIVERY_SUPPORT_TOLERANCE = 0.005;

/** A case as an axis-aligned box on its pallet, metres: lowest corner (x0, y0, z0), highest (x1, y1, z1). */
export interface Box {
  x0: number;
  y0: number;
  z0: number;
  x1: number;
  y1: number;
  z1: number;
}

/** The box a case fills on its pallet. `rotated` swaps its length and width. */
export function caseBox(c: Pick<CaseSpec, 'size' | 'position' | 'rotated'>): Box {
  const [l, w, h] = c.size;
  const [x, y, z] = c.position;
  const [dx, dy] = c.rotated ? [w, l] : [l, w];
  return { x0: x, y0: y, z0: z, x1: x + dx, y1: y + dy, z1: z + h };
}

const boxOf = (c: Box | Pick<CaseSpec, 'size' | 'position' | 'rotated'>): Box => ('x0' in c ? c : caseBox(c));

/**
 * The top-down overlap test: the area two cases share seen from above, in
 * m². Each direction must overlap by more than `tolerance`, so cases that
 * only touch side by side (or overlap by a sliver within the tolerance)
 * share nothing and give 0. Heights are ignored.
 */
export function footprintOverlap(a: Box | Pick<CaseSpec, 'size' | 'position' | 'rotated'>, b: Box | Pick<CaseSpec, 'size' | 'position' | 'rotated'>, tolerance = DELIVERY_TOLERANCE): number {
  const A = boxOf(a);
  const B = boxOf(b);
  const dx = Math.min(A.x1, B.x1) - Math.max(A.x0, B.x0);
  const dy = Math.min(A.y1, B.y1) - Math.max(A.y0, B.y0);
  return dx > tolerance && dy > tolerance ? dx * dy : 0;
}

/**
 * Whether `upper` rests on `lower`: their footprints overlap
 * (`footprintOverlap` > 0) and `lower`'s top is under `upper`'s base by at
 * most `supportTolerance` (and not above it by more than `tolerance`). So
 * with layer-built pallets a case rests on every case under it within the
 * support gap, the highest included. Both must be on the same pallet; the
 * caller checks that.
 */
export function restsOn(upper: Box | Pick<CaseSpec, 'size' | 'position' | 'rotated'>, lower: Box | Pick<CaseSpec, 'size' | 'position' | 'rotated'>, tolerance = DELIVERY_TOLERANCE, supportTolerance = DELIVERY_SUPPORT_TOLERANCE): boolean {
  const U = boxOf(upper);
  const L = boxOf(lower);
  const gap = U.z0 - L.z1;
  return gap >= -tolerance && gap <= supportTolerance && footprintOverlap(U, L, tolerance) > 0;
}

/**
 * Which cases count as "on top of" a case, for the rehandle rule:
 * - 'above' (default): every case whose bottom is at or above its top (less
 *   the tolerance) with an overlapping footprint, touching or not; then
 *   theirs. Whatever is above a case must come off before it can.
 * - 'rests-on': only cases resting on it (`restsOn`): bottom at most the
 *   support tolerance above its top, footprints overlapping; then theirs.
 *   It leaves out a case held up by a taller neighbour that hangs over it.
 */
export type BlockRule = 'rests-on' | 'above';

/**
 * The rehandle rule. Given the cases still on one pallet, the cases that
 * must be moved off and put back to unload every case for `stop`: each case
 * above a case for `stop` with an overlapping footprint (`rule` 'above', the
 * default; or only resting on it, 'rests-on'), directly or through other
 * cases (transitively), whose own stop comes later in `stops`. Cases for `stop` in
 * that pile are unloaded, not rehandled; a case for an earlier stop is not
 * counted (it should be gone already). Ids come in the order of `cases`.
 */
export function blockingCases(cases: readonly CaseSpec[], stops: readonly string[], stop: string, tolerance = DELIVERY_TOLERANCE, rule: BlockRule = 'above', supportTolerance = DELIVERY_SUPPORT_TOLERANCE): string[] {
  if (rule !== 'rests-on' && rule !== 'above') throw new RangeError(`blockingCases: rule must be 'rests-on' or 'above', got ${JSON.stringify(rule)}`);
  const rank = new Map(stops.map((s, i) => [s, i]));
  const at = rank.get(stop);
  if (at === undefined) throw new RangeError(`blockingCases: stop ${JSON.stringify(stop)} is not in the stop list`);
  const boxes = cases.map(caseBox);
  const above = rule === 'above' ? aboveGraph(boxes, tolerance) : supportGraph(boxes, tolerance, supportTolerance).above;
  const seen = new Uint8Array(cases.length);
  const queue: number[] = [];
  cases.forEach((c, i) => {
    if (c.stop === stop) (seen[i] = 1), queue.push(i);
  });
  while (queue.length) {
    const i = queue.pop()!;
    for (const j of above[i]!) if (!seen[j]) (seen[j] = 1), queue.push(j);
  }
  const out: string[] = [];
  cases.forEach((c, i) => {
    if (seen[i] && (rank.get(c.stop) ?? Infinity) > at) out.push(c.id);
  });
  return out;
}

/** For each box, every box above it with an overlapping footprint (bottom ≥ its top − tolerance), by index. */
function aboveGraph(boxes: readonly Box[], tolerance: number): number[][] {
  return boxes.map((l, i) => boxes.map((_, u) => u).filter((u) => u !== i && boxes[u]!.z0 >= l.z1 - tolerance && footprintOverlap(boxes[u]!, l, tolerance) > 0));
}

/** For each box, the boxes resting on it (`above`) and the boxes it rests on (`below`), by index (see `restsOn`). */
export function supportGraph(boxes: readonly Box[], tolerance = DELIVERY_TOLERANCE, supportTolerance = DELIVERY_SUPPORT_TOLERANCE): { above: number[][]; below: number[][] } {
  const above: number[][] = boxes.map(() => []);
  const below: number[][] = boxes.map(() => []);
  // Sorted by top and bottom, so each pair whose faces meet is found without testing every pair.
  const byTop = boxes.map((_, i) => i).sort((a, b) => boxes[a]!.z1 - boxes[b]!.z1);
  const tops = byTop.map((i) => boxes[i]!.z1);
  for (let u = 0; u < boxes.length; u++) {
    const z = boxes[u]!.z0;
    let lo = 0;
    let hi = tops.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (tops[mid]! < z - supportTolerance) lo = mid + 1;
      else hi = mid;
    }
    for (let k = lo; k < tops.length && tops[k]! <= z + tolerance; k++) {
      const l = byTop[k]!;
      if (l !== u && footprintOverlap(boxes[u]!, boxes[l]!, tolerance) > 0) {
        above[l]!.push(u);
        below[u]!.push(l);
      }
    }
  }
  for (const list of [...above, ...below]) list.sort((a, b) => a - b);
  return { above, below };
}

/**
 * The order to build a pallet in, bottom up: a case comes after every case
 * it rests on. Among cases that are free to go next, the lowest goes first,
 * then the one listed first. Returns indices into `cases`.
 */
export function buildOrder(cases: readonly CaseSpec[], tolerance = DELIVERY_TOLERANCE, supportTolerance = DELIVERY_SUPPORT_TOLERANCE): number[] {
  const boxes = cases.map(caseBox);
  const { above, below } = supportGraph(boxes, tolerance, supportTolerance);
  const waiting = below.map((b) => b.length);
  const ready = cases.map((_, i) => i).filter((i) => waiting[i] === 0);
  const before = (a: number, b: number) => boxes[a]!.z0 - boxes[b]!.z0 || a - b;
  const out: number[] = [];
  const done = new Uint8Array(cases.length);
  while (ready.length) {
    ready.sort((a, b) => before(b, a)); // the next to take is last
    const i = ready.pop()!;
    done[i] = 1;
    out.push(i);
    for (const j of above[i]!) if (--waiting[j]! === 0) ready.push(j);
  }
  // Supports that go round in a circle (only with a tolerance near a case's height): lowest first.
  if (out.length < cases.length) out.push(...cases.map((_, i) => i).filter((i) => !done[i]).sort(before));
  return out;
}
