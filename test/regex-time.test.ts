// Readers of user and network input whose patterns took time growing with the square of a
// crafted input's length (code scanning, polynomial ReDoS): each crafted input below took
// seconds before and is now read, or refused, at once; ordinary inputs read as before.
import { describe, expect, it } from 'vitest';
import { Crew, Simulation, vec3 } from '../src/core/index.js';
import { checkVariables } from '../src/ai/optimize.js';
import { readEventLog } from '../src/data/eventlog.js';
import { readCapacityCurve } from '../src/network/format.js';
import { moment } from '../src/operations/csv-table.js';
import { PickArea, validateScanMap } from '../src/operations/index.js';
import { fromSite } from '../src/operations/wms-map.js';
import { formatFromName } from '../src/splat/data.js';

const N = 50_000;
/** Milliseconds a call takes (its throw, if any, is the caller's to check). */
const ms = (f: () => unknown): number => {
  const t = performance.now();
  try {
    f();
  } catch {
    // timed either way
  }
  return performance.now() - t;
};
const QUICK = 250;

describe('patterns over crafted input take time linear in its length', () => {
  it('a splat file name: many ".0#" before a line break', () => {
    expect(ms(() => formatFromName(`${'.0#'.repeat(N)}\n`))).toBeLessThan(QUICK);
    expect(formatFromName('scene.ply')).toBe('ply');
    expect(formatFromName('https://x.invalid/a/scene.SPLAT?v=2#top')).toBe('splat');
    expect(formatFromName('scene.txt')).toBeUndefined();
  });

  it('a stock scan location pattern: many "{" and no "}"', () => {
    expect(ms(() => validateScanMap({ location: { pattern: '{{|'.repeat(N) } }))).toBeLessThan(QUICK);
    // Parts run from a "{" to the next "}", as before.
    expect(validateScanMap({ location: { pattern: '{a{bay}-{aisle}-{level}-{position}' } }).join()).toMatch(/\{a\{bay\} is not a part of a location/);
    expect(validateScanMap({ location: { pattern: '{aisle}-{bay}-{level}-{position}-{' } })).toEqual([]);
  });

  it('a pick area item code: a long run of digits, then a letter and a digit', () => {
    const sim = new Simulation({ seed: 1 });
    const crew = new Crew(sim, { id: 'c', home: vec3(-2, 0, 0), speed: 1 });
    const area = new PickArea(sim, { id: 'p', position: vec3(0, 0, 0), aisles: 4, bays: 10, bayPitch: 1, aislePitch: 4, crossAisle: 1, crew, pickTime: 10, setupTime: 20, dropTime: 30 });
    expect(ms(() => area.locate(`${'0'.repeat(N)}a0`))).toBeLessThan(QUICK);
    // The last run of digits places the item: "x12-007b" as item 7.
    expect(area.locate('x12-007b')).toEqual(area.locate('7'));
    expect(area.locate('SKU-0042')).toEqual(area.locate('42'));
  });

  it('a plain number in a CSV time, a warehouse export and an event log: many digits, then a letter', () => {
    const digits = `${'0'.repeat(N)}x`;
    expect(ms(() => moment(digits))).toBeLessThan(QUICK);
    expect(moment('12.5')).toEqual({ seconds: 12.5 });
    expect(moment('12.')).toEqual({ seconds: 12 });
    expect(moment('.5')).toEqual({ seconds: 0.5 });
    expect(ms(() => fromSite({ t: digits }, { version: 1 }))).toBeLessThan(QUICK);
    expect(fromSite({ t: '-3.25' }, { version: 1 }).t).toBe(-3.25);
    const log = (time: string) => JSON.stringify({ objectTypes: [], eventTypes: [], objects: [], events: [{ id: 'e1', type: 'arrive', time, relationships: [] }] });
    expect(ms(() => readEventLog(log(digits)))).toBeLessThan(QUICK);
    expect(() => readEventLog(log('1767225600.5'))).toThrow(/is a number; OCEL times are dates/);
  });

  it('a capacity curve CSV metadata line: many spaces before a stray line break', () => {
    expect(ms(() => readCapacityCurve(`#a:${' '.repeat(N)}x\ry`))).toBeLessThan(QUICK);
    expect(() => readCapacityCurve(`#a:${' '.repeat(N)}x\ry`)).toThrow(/no "# capacity_curve: 1" line/);
    // A value with a line break in it is still no metadata line; spaces before a value are still trimmed.
    expect(() => readCapacityCurve('# capacity_curve: 1\r2\nx')).toThrow(/no "# capacity_curve: 1" line/);
    const err = (f: () => unknown) => {
      try {
        f();
      } catch (e) {
        return (e as Error).message;
      }
      return '';
    };
    expect(err(() => readCapacityCurve('# capacity_curve:   1\nfoo\n'))).not.toMatch(/no "# capacity_curve: 1" line/);
  });

  it('an optimizer variable path: many "[id=" with no "]" is refused by its length', () => {
    const path = `[id=${'[id=!'.repeat(40_000)}`;
    expect(ms(() => checkVariables([{ name: 'x', path }]))).toBeLessThan(QUICK);
    expect(() => checkVariables([{ name: 'x', path }])).toThrow(/200004 characters; at most 1000/);
    expect(() => checkVariables([{ name: 'x', path: 'nodes[id=a[b].capacity' }])).not.toThrow();
  });
});
