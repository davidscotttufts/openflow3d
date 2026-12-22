// The stop-by-stop unload's handling times at the fast and the slow end of
// their published ranges (docs/defaults.md has the sources), beside
// `DEFAULT_DELIVERY_TIMING`, so one load plan can be timed as a band.
import type { DeliveryTiming } from './unload.js';

/**
 * `DEFAULT_DELIVERY_TIMING` at its fast end (short times, a faster walk) and
 * its slow end. The size of a trip (`cases`, `kg`) and its `distance` belong
 * to the stop, not to how fast people work, so they stay as in the defaults. Use either as `timing` in `simulateDelivery`, beside the
 * defaults, to report each stop's time as a band.
 */
export const DELIVERY_TIMING_PRESETS = Object.freeze({
  fast: Object.freeze({
    park: 40,
    door: 6,
    handle: 5,
    rehandle: 10,
    palletMove: 25,
    trips: Object.freeze({ cases: 8, kg: 120, distance: 20, speed: 1.3, drop: 11 }),
    seed: 1,
  }),
  slow: Object.freeze({
    park: 175,
    door: 75,
    handle: 10,
    rehandle: 20,
    palletMove: 90,
    trips: Object.freeze({ cases: 8, kg: 120, distance: 20, speed: 0.9, drop: 57 }),
    seed: 1,
  }),
} as const satisfies Record<'fast' | 'slow', DeliveryTiming>);
