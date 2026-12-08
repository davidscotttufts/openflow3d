// Model slot names, shared by the renderer (openflow3d/three) and the tools that
// check a models.json against a scenario (openflow3d build, openflow3d models).
// No three.js here, so Node tools can use it.

/** Slot names the built-in renderers look up. */
export const MODEL_SLOTS: readonly string[] = [
  'load',
  'station',
  'operator',
  'vehicle',
  'aisle.shuttle',
  'aisle.lift',
  'lift.vertical',
  'track.roller',
  'track.support',
];
/** Slot name prefixes: `load:<kind>`, `node:<id>`, `vehicle:<kind>`. */
export const MODEL_SLOT_PREFIXES: readonly string[] = ['load:', 'node:', 'vehicle:'];

/** True if a renderer looks up this slot name (a misspelt slot is never used). */
export function isKnownSlot(slot: string): boolean {
  return MODEL_SLOTS.includes(slot) || MODEL_SLOT_PREFIXES.some((p) => slot.startsWith(p) && slot.length > p.length);
}

/** A model slot that will never be drawn. */
export interface ModelSlotIssue {
  slot: string;
  message: string;
  /** The slot it probably should be, when one is close. */
  suggestion?: string;
}

/**
 * Slots that will never be drawn: names no renderer looks up (`opertor`), and
 * `node:<id>` slots for ids that are not in `nodeIds` (pass the scenario's node
 * ids; leave it out to check names only). Each issue says what the slot
 * probably should be when one is close.
 */
export function checkModelSlots(slots: Iterable<string>, nodeIds?: Iterable<string>): ModelSlotIssue[] {
  const ids = nodeIds ? [...nodeIds] : null;
  const issues: ModelSlotIssue[] = [];
  for (const slot of slots) {
    if (!isKnownSlot(slot)) {
      const options = [...MODEL_SLOTS, ...(ids ?? []).map((id) => `node:${id}`)];
      const near = closest(slot, options);
      issues.push({
        slot,
        message: `unknown model slot "${slot}" is never drawn${near ? ` (did you mean "${near}"?)` : ''}. Known slots: ${MODEL_SLOTS.join(', ')}, and ${MODEL_SLOT_PREFIXES.map((p) => `${p}<…>`).join(', ')}.`,
        ...(near ? { suggestion: near } : {}),
      });
    } else if (ids && slot.startsWith('node:') && !ids.includes(slot.slice(5))) {
      const id = slot.slice(5);
      const near = closest(id, ids);
      issues.push({
        slot,
        message: `model slot "${slot}" names node "${id}", which is not in the scenario${near ? ` (did you mean "node:${near}"?)` : ''}: it is never drawn.`,
        ...(near ? { suggestion: `node:${near}` } : {}),
      });
    }
  }
  return issues;
}

/** The closest option within a few edits, or null. */
export function closest(word: string, options: string[]): string | null {
  let best: string | null = null;
  let bestD = Infinity;
  for (const o of options) {
    const d = lev(word.toLowerCase(), o.toLowerCase());
    if (d < bestD) {
      bestD = d;
      best = o;
    }
  }
  return best !== null && bestD <= Math.max(2, Math.floor(word.length / 3)) ? best : null;
}

/** Edit distance where swapping two neighbouring letters counts as one edit. */
function lev(a: string, b: string): number {
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, d[i - 2]![j - 2]! + 1);
      d[i]![j] = v;
    }
  }
  return d[a.length]![b.length]!;
}
