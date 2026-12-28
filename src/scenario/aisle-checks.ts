// The aisle modules' scenario checks, which they set when loaded (src/core/equipment/storage-front.ts, -bands.ts,
// -deep.ts) and the validator reads. Here, not in validate.ts, so the page scripts, which load the modules but run
// scenarios the page builder has already validated, leave the validator out.

/**
 * @internal The checks of an aisle's `front` lanes, set by the front-lane module (src/core/equipment/storage-front.ts)
 * when it is loaded; without it a scenario with front lanes is reported as not runnable in this script.
 */
export const frontLaneCheck: {
  fn?: (front: unknown, g: { levels: number; levelHeight: number; firstLevel: number; lifts: number; inSide: number; both?: boolean }, err: (at: string, m: string) => void) => void;
  /** The checks of banded shuttles' fields (`shuttle.levels`, `bands`, `change`, `changeTime`), set by src/core/equipment/storage-bands.ts. */
  bands?: (shuttle: Record<string, unknown>, levels: number, err: (at: string, m: string) => void) => void;
  /**
   * The checks of deep racks' fields (`depth` above 2, `placement`, `rehandleTo`, `shuttle.deepTime`), set by
   * src/core/equipment/storage-deep.ts; without it `depth` must be 1 or 2 and the others are refused when the aisle is built.
   */
  deep?: (aisle: Record<string, unknown>, err: (at: string, m: string) => void) => void;
} = {};
