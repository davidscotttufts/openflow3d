// Checks of a crew's shifts shared by `new Crew` and the scenario validator.
// Internal: not exported from the package.

/** The parts of the day a shift covers, as [from, to) seconds within 0–86400 (a shift past midnight is two parts). */
function parts([a, b]: readonly [number, number]): [number, number][] {
  const out: [number, number][] = a < b ? [[a, b]] : [[a, 86400], [0, b]];
  return out.filter(([x, y]) => y > x);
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
