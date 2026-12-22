import { describe, expect, it } from 'vitest';
import { Crew } from '../src/core/index.js';
import { runOperations, workByHour } from '../src/operations/index.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;
const { readFileSync } = await ((m: string) => import(m) as Promise<Loose>)('node:fs');
const read = (n: string) => JSON.parse(readFileSync(new URL(`../examples/operations/${n}.json`, import.meta.url), 'utf8')) as Loose;
const pickers = (change: Loose) => {
  const s = read('person-to-goods');
  const c = s.nodes.find((n: Loose) => n.type === 'crew');
  delete c.breaks;
  Object.assign(c, change);
  return s;
};
// The cases below were set up with a 20 s setup a tour (the default until it became 180 s).
const ops = () => {
  const o = read('person-to-goods-operations');
  for (const p of o.pickAreas) p.setupTime = 20;
  return o;
};
/** What comes in, less what is done, is what is left. */
const addsUp = (hours: Loose[]) => {
  let left = 0;
  for (const h of hours) {
    left += h.needed - h.done;
    expect(h.carried).toBeCloseTo(left, 6);
    expect(h.carried).toBeGreaterThanOrEqual(0);
    expect(h.done).toBeLessThanOrEqual(h.possible + 0.01);
  }
};

describe('workByHour', () => {
  it('has all the work the crew did, and no backlog when there are people enough', () => {
    const w = workByHour(pickers({ size: 6 }), ops(), { seeds: [1] });
    const { sim, built } = runOperations(pickers({ size: 6 }), ops(), { seed: 1 });
    let busy = 0;
    for (const [, t] of (built.nodes.get('pickers') as Crew).busyTimes(sim.time)) busy += t / 3600;
    const [t] = w.teams;
    expect([t!.id, t!.kind, t!.size, t!.hours.length]).toEqual(['pickers', 'crew', 6, 4]);
    expect(t!.hours.reduce((s, h) => s + h.done, 0)).toBeCloseTo(busy, 6);
    for (const h of t!.hours) {
      expect(h.possible).toBeCloseTo(6, 3);
      expect(h.carried).toBeLessThan(0.1);
      expect(h.short.share).toBe(0);
    }
    addsUp(t!.hours);
  }, 60_000);

  it('shows the shortage and the growing backlog with too few people', () => {
    const { hours } = workByHour(pickers({ size: 1 }), ops(), { seeds: [1, 2, 3] }).teams[0]!;
    addsUp(hours);
    for (const h of hours) {
      expect(h.needed).toBeGreaterThan(1.2);
      expect(h.done).toBeLessThanOrEqual(1.001);
      expect(h.short.share).toBe(1);
    }
    for (let i = 1; i < hours.length; i++) expect(hours[i]!.carried).toBeGreaterThan(hours[i - 1]!.carried);
  }, 60_000);

  it('carries the work of an hour without a shift into the next one', () => {
    // On from 0 to 1 h, and again from 2 h.
    const { hours } = workByHour(pickers({ size: 6, shifts: [[0, 3600], [7200, 14400]] }), ops(), { seeds: [1, 2] }).teams[0]!;
    addsUp(hours);
    expect(hours[1]!.possible).toBeLessThan(0.5); // they finish what they were doing
    expect(hours[1]!.needed).toBeGreaterThan(1);
    expect(hours[1]!.carried).toBeGreaterThan(1);
    expect(hours[1]!.short.share).toBe(1);
    expect(hours[2]!.done).toBeGreaterThan(hours[2]!.needed);
    expect(hours[3]!.carried).toBeLessThan(hours[1]!.carried);
  }, 60_000);

  it('counts vehicles, with loads that wait for one', () => {
    const s = read('forklift-crew');
    const few = structuredClone(s);
    few.nodes.find((n: Loose) => n.type === 'fleet').vehicles = 1;
    const o = read('forklift-crew-operations');
    const opts = { seeds: [1, 2], duration: 7200, every: 1800 };
    const [enough, short] = [s, few].map((x) => workByHour(x, o, opts).teams.find((t) => t.kind === 'fleet')!);
    for (const t of [enough!, short!]) {
      expect(t.hours).toHaveLength(4);
      addsUp(t.hours);
    }
    expect([enough!.size, short!.size]).toEqual([3, 1]);
    expect(short!.hours[3]!.carried).toBeGreaterThan(enough!.hours[3]!.carried);
  }, 60_000);

  it('works without operations, and refuses what makes no sense', () => {
    const s = { version: 1, dt: 0.5, nodes: [{ type: 'source', id: 'in', output: 'desk', interval: 60 }, { type: 'station', id: 'desk', position: [0, 0, 0], processTime: 30, crew: 'team', output: 'out' }, { type: 'crew', id: 'team', home: [2, 0, 0], size: 1 }, { type: 'sink', id: 'out' }] };
    const { hours } = workByHour(s, undefined, { duration: 5400, seeds: [1] }).teams[0]!;
    expect(hours.map((h) => [h.from, h.to])).toEqual([[0, 3600], [3600, 5400]]);
    expect(hours[0]!.needed).toBeGreaterThan(0.4);
    expect(hours[1]!.possible).toBeCloseTo(0.5, 3);
    expect(() => workByHour({ version: 1, nodes: [{ type: 'sink', id: 'out' }] })).toThrow(/no crew and no fleet/);
    expect(() => workByHour(s, undefined, { every: 5 })).toThrow(/every/);
    expect(() => workByHour(s, undefined, { seeds: [2, 2] })).toThrow(/twice/);
    expect(() => workByHour(s, undefined, { hours: 2 } as Loose)).toThrow(/hours/);
  });
});
