// LiveSite.planAgainstActual: the work done up to now is what the feed reported, and the forecast
// starts from the site as it is (a truck at a door goes on with the loads it has left).
import { describe, expect, it } from 'vitest';
import { LiveSite } from '../src/operations/index.js';
import { breathe } from './helpers/yielding.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mod = (m: string) => import(m) as Promise<any>;
const { readFileSync } = await mod('node:fs');
const read = (f: string): string => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const SCENARIO = JSON.parse(read('examples/operations/forklift-dock.json'));
const OPS = JSON.parse(read('examples/operations/forklift-dock-operations.json'));

describe('LiveSite.planAgainstActual', () => {
  it('counts the loads the feed reported, at the times it told them, and forecasts on from there', async () => {
    const live = new LiveSite(SCENARIO, OPS);
    let seq = 0;
    const feed = (m: Record<string, unknown>) => expect(live.feed({ source: 'wms', seq: seq++, ...m })).toEqual(['applied']);
    feed({ t: 1250, kind: 'truck.arrived', truck: 'R01' });
    feed({ t: 1300, kind: 'truck.at-door', truck: 'R01', door: 'door-1' });
    feed({ t: 1500, kind: 'truck.progress', truck: 'R01', unloaded: 5 });
    feed({ t: 1800, kind: 'truck.progress', truck: 'R01', unloaded: 12 });
    expect(live.now).toBe(1800);
    await breathe(); // the plan runs seconds of simulation: let the worker answer first
    const plan = live.planAgainstActual({ seeds: [1, 2, 3], every: 300 });
    const at = (t: number) => plan.points.find((p) => p.t === t)!;
    expect(at(1200).done).toBe(0);
    expect(at(1500).done).toBe(5);
    expect(at(1800).done).toBe(12);
    // From now: the 12 loads done, then the 10 left on R01 and the trucks still to come.
    expect(at(1800).forecast).toEqual({ low: 12, middle: 12, high: 12 });
    expect(at(3900).forecast!.middle).toBeGreaterThanOrEqual(22);
    expect(plan.behind).toBe(at(1800).booked - 12);
    // The forecast never falls below the work already done, and never falls over time.
    for (const p of plan.points) if (p.forecast) expect(p.forecast.low).toBeGreaterThanOrEqual(12);
    const mids = plan.points.filter((p) => p.forecast).map((p) => p.forecast!.middle);
    expect(mids).toEqual([...mids].sort((a, b) => a - b));
  }, 60_000);
});
