import { describe, expect, it } from 'vitest';
import { durations, fitDistribution, interarrivals, readEventLog } from '../src/data/index.js';

// Invented fixtures in the shapes met in published logs (docs/real-data.md);
// no real data is used or needed.

describe('readEventLog: OCEL 1.0 JSON ("jsonocel")', () => {
  const log = {
    'ocel:global-log': { 'ocel:version': '1.0', 'ocel:object-types': ['order', 'equipment'] },
    'ocel:events': {
      '7': { 'ocel:activity': 'pack', 'ocel:timestamp': '2026-03-02T10:05:00', 'ocel:omap': ['o1', 'st2'], 'ocel:vmap': {} },
      '5': { 'ocel:activity': 'pick', 'ocel:timestamp': '2026-03-02T10:00:00', 'ocel:omap': ['o1', 'st1'], 'ocel:vmap': {} },
      '9': { 'ocel:activity': 'pick', 'ocel:timestamp': '2026-03-02T10:02:30+00:00', 'ocel:omap': ['o2'], 'ocel:vmap': {} },
    },
    'ocel:objects': {
      o1: { 'ocel:type': 'order', 'ocel:ovmap': {} },
      o2: { 'ocel:type': 'order', 'ocel:ovmap': {} },
      st1: { 'ocel:type': 'equipment', 'ocel:ovmap': {} },
      st2: { 'ocel:type': 'equipment', 'ocel:ovmap': {} },
    },
  };

  it('reads events and objects keyed by id, sorted by time, the load being the non-equipment object', () => {
    const ev = readEventLog(JSON.stringify(log));
    expect(ev).toEqual([
      { t: 0, load: 'o1', kind: 'order', at: 'st1', event: 'pick' },
      { t: 150, load: 'o2', kind: 'order', at: '', event: 'pick' },
      { t: 300, load: 'o1', kind: 'order', at: 'st2', event: 'pack' },
    ]);
    expect(interarrivals(ev, { event: 'pick' })).toEqual([150]);
    expect(durations(ev, { event: 'pick' }, { event: 'pack' })).toEqual([300]);
  });

  it('a malformed event or map is an error naming it, not an empty log', () => {
    expect(() => readEventLog(JSON.stringify({ 'ocel:events': [] }))).toThrow(/OCEL 1\.0 "ocel:events" must be an object keyed by id, got a list/);
    expect(() => readEventLog(JSON.stringify({ 'ocel:events': { e1: 3 } }))).toThrow(/OCEL 1\.0 event "e1" is not an object/);
    expect(() => readEventLog(JSON.stringify({ 'ocel:events': { e1: { 'ocel:activity': 'a', 'ocel:timestamp': '2026-01-01T00:00:00Z', 'ocel:omap': [1] } } }))).toThrow(/event "e1": "ocel:omap" must be a list of object ids/);
    expect(() => readEventLog(JSON.stringify({ 'ocel:events': { e1: { 'ocel:timestamp': '2026-01-01T00:00:00Z' } } }))).toThrow(/\(e1\) has no "type"/);
    expect(() => readEventLog(JSON.stringify({ 'ocel:events': { e1: { 'ocel:activity': 'a', 'ocel:timestamp': 'soon' } } }))).toThrow(/\(e1\): time "soon" is not a date/);
  });
});

describe('fitDistribution: gaps of exactly 0 from batch-logged events', () => {
  it('warns when 5% or more of the samples are 0', () => {
    // 30 events logged together (gap 0) among 70 exponential-looking gaps.
    const gaps = [...Array(30).fill(0), ...Array.from({ length: 70 }, (_, i) => -60 * Math.log(1 - (i + 0.5) / 70))];
    const f = fitDistribution(gaps);
    expect(f.warnings.some((w) => /30 of 100 samples \(30%\) are exactly 0/.test(w))).toBe(true);
    expect(fitDistribution(gaps.filter((x) => x > 0)).warnings).toEqual([]);
    // A constant 0 is a { const: 0 } fit, not a warning about zeros.
    expect(fitDistribution([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]).warnings).toEqual([]);
  });
});
