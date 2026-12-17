// Regrade 7: sizeLine keeps the busy limit on every seed, as docs/sizing.md and
// the size_line tool say (it averaged the busiest station's share over the
// seeds), and a line whose infeed turns arrivals away does not take the demand.
import { describe, expect, it } from 'vitest';
import { sizeLine } from '../src/ai/sizing.js';

describe('sizeLine', () => {
  it('keeps the busy limit on every seed, not on the mean over seeds', () => {
    // 275/h × 40 s: with 4 stations the mean busiest is 83.8%, but on seed 2 it is 85.6% (> 85%).
    const r = sizeLine({ demandPerHour: 275, processTime: 40 });
    expect(r.trials[0]).toMatchObject({ stations: 4, meets: false });
    expect(r.trials[0]!.busiest).toBeLessThan(0.85);
    expect(r.trials[0]!.reason).toMatch(/^on seed 2 the busiest station is busy 85\.\d+% of the time, above the 85% allowed$/);
    expect(r.stations).toBe(5);
  }, 60_000);

  it('a line whose infeed turns arrivals away does not take the demand, and says so', () => {
    const r = sizeLine({ demandPerHour: 4000, processTime: 2, hours: 0.5, maxStations: 3, seeds: [1] });
    expect(r.stations).toBeNull();
    expect(r.trials.at(-1)!.reason).toMatch(/^arrivals found the line full/);
  }, 60_000);
});
