// Strict checks of option keys, for options where a misspelling must be an
// error rather than a silent default (a call budget, a policy's weights, a
// reward). Internal: not exported from the package.

/**
 * Edit distance, with swapping two neighbouring letters ("laod" for "load") as
 * one edit. Shared by every "did you mean" hint in the library.
 */
export function editDistance(a: string, b: string): number {
  const d = [...Array(a.length + 1)].map((_, i) => [i]);
  for (let j = 1; j <= b.length; j++) d[0]![j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++) {
      d[i]![j] = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + +(a[i - 1] !== b[j - 1]));
      if (a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i]![j] = Math.min(d[i]![j]!, d[i - 2]![j - 2]! + 1);
    }
  return d[a.length]![b.length]!;
}

/**
 * Throw if `opts` has a key not in `known`, naming the key, `where`, and the
 * nearest known key. Keys whose value is undefined are skipped. `what` is what
 * the keys are ("option", "param", "key").
 */
export function assertKnownKeys(opts: unknown, known: readonly string[], where: string, what = 'option'): void {
  if (!opts || typeof opts !== 'object') return;
  for (const [k, v] of Object.entries(opts)) {
    if (v === undefined || known.includes(k)) continue;
    const near = known.find((x) => editDistance(k.toLowerCase(), x.toLowerCase()) <= Math.max(1, k.length / 3));
    throw new Error(`${where}: unknown ${what} "${k}"${near ? ` (did you mean "${near}"?)` : ''}; known ${what}s: ${known.join(', ') || 'none'}`);
  }
}

/** Only the keys of `opts` that are in `keys` (to pass a subset of options on). */
export function pickKeys<T extends object>(opts: T, keys: readonly string[]): Partial<T> {
  return Object.fromEntries(Object.entries(opts).filter(([k]) => keys.includes(k))) as Partial<T>;
}
