// Checks of a crew's shifts shared by `new Crew` and the scenario validator.
// Internal: not exported from the package.

/** The parts of the day a shift covers, as [from, to) seconds within 0–86400 (a shift past midnight is two parts). */
function parts([a, b]: readonly [number, number]): [number, number][] {
  const out: [number, number][] = a < b ? [[a, b]] : [[a, 86400], [0, b]];
  return out.filter(([x, y]) => y > x);
}

/** True if the shift starts and ends at the same time of day (86400 is midnight, as 0 is), so it covers no time. */
export const noLength = ([a, b]: readonly [number, number]): boolean => a === b || (a === 86400 && b === 0);

/** What is wrong with a list of shifts, or null. */
export function badShifts(list: unknown): string | null {
  if (!(Array.isArray(list) && list.length && list.every((x) => Array.isArray(x) && x.length === 2 && x.every((v) => typeof v === 'number' && v >= 0 && v <= 86400) && !noLength(x as [number, number])))) return 'must be a list of [start, end] seconds of the day, each from 0 to 86400 and not the same time of day';
  return overlappingShifts(list as [number, number][]) ? 'must not cover the same time of day twice' : null;
}

/**
 * The first pair of shifts that cover the same time of day, as indices, or
 * null. Shifts that only touch (one ends as the next starts) do not overlap.
 */
export function overlappingShifts(shifts: readonly (readonly [number, number])[]): [number, number] | null {
  for (let i = 0; i < shifts.length; i++)
    for (let j = i + 1; j < shifts.length; j++)
      for (const [a0, a1] of parts(shifts[i]!)) for (const [b0, b1] of parts(shifts[j]!)) if (a0 < b1 && b0 < a1) return [i, j];
  return null;
}
