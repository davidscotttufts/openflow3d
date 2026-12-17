/** A share of the runs, with the 95% range (Wilson) the true chance is in. What is already known at `now` has no range: `low` and `high` are the share. */
export interface Chance {
  share: number;
  low: number;
  high: number;
}

/** Wilson's interval: sensible for 0 and for all of the runs too. */
export function chance(k: number, n: number): Chance {
  if (!n) return { share: 0, low: 0, high: 1 };
  const z = 1.959964;
  const p = k / n;
  const mid = p + (z * z) / (2 * n);
  const half = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  const d = 1 + (z * z) / n;
  return { share: p, low: k === 0 ? 0 : Math.max(0, (mid - half) / d), high: k === n ? 1 : Math.min(1, (mid + half) / d) };
}
