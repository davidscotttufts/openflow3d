// Round-5 fixes in the data helpers: a misspelt key or option is an error, not
// a silent default (event matches, VDA 5050 options, log options, ID-pass
// options), and the M/M/c reference stays finite for large queues.
import { describe, expect, it } from 'vitest';
import { Simulation, vda5050Report } from '../src/core/index.js';
import { buildScenario } from '../src/scenario/build.js';
import { mmcReference } from '../src/ai/checks.js';
import { durations, eventLog, interarrivals, toOcel, toXes } from '../src/data/index.js';
import { cocoDataset, regionsFromIds } from '../src/synth/index.js';

const queue = {
  version: 1,
  dt: 0.5,
  nodes: [
    { type: 'source', id: 'in', output: 'q', interval: { exp: 60 } },
    { type: 'track', id: 'q', path: { start: [-40, 0.8, 0], segments: [{ straight: 39.4 }] }, speed: 2, exits: ['srv'] },
    { type: 'station', id: 'srv', position: [0, 0.8, 0], capacity: 3, processTime: { exp: 150 }, output: 'out' },
    { type: 'sink', id: 'out' },
  ],
};

function log() {
  const sim = new Simulation({ seed: 1, recordHistory: true });
  buildScenario(sim, queue as any);
  sim.run(3600);
  return eventLog(sim);
}

describe('interarrivals and durations: the match is checked', () => {
  it('a misspelt key throws naming it, instead of matching every event', () => {
    const ev = log();
    expect(() => interarrivals(ev, { att: 'srv' } as any)).toThrow(/interarrivals: unknown key "att" \(did you mean "at"\?\)/);
    expect(() => interarrivals(ev, { at: 'srv', evnt: 'enter' } as any)).toThrow(/unknown key "evnt" \(did you mean "event"\?\)/);
    expect(() => durations(ev, { at: 'srv', event: 'enter' }, { at: 'srv', evnet: 'processed' } as any)).toThrow(/durations: to: unknown key "evnet"/);
    expect(() => durations(ev, null as any, {})).toThrow(/durations: from: expected a match \{ at, event \}, got null/);
    expect(() => interarrivals(ev, { at: 5 } as any)).toThrow(/at must be a string/);
    // The right keys still work, and an empty match is every event (as documented).
    const ok = interarrivals(ev, { at: 'srv', event: 'enter' });
    expect(ok.length).toBeGreaterThan(10);
    expect(interarrivals(ev, {}).length).toBe(ev.length - 1);
    expect(durations(ev, { at: 'srv', event: 'enter' }, { at: 'srv', event: 'processed' }).every((d) => d > 0)).toBe(true);
  });
});

describe('vda5050Report: options are checked', () => {
  const msg = { serialNumber: 'b', manufacturer: 'a', headerId: 1, agvPosition: { x: 1, y: 1, theta: 0, mapId: 'hall2', positionInitialized: true } };
  it('a misspelt mapId throws rather than turning the map filter off', () => {
    expect(() => vda5050Report(msg, { mapid: 'hall1' } as any)).toThrow(/vda5050Report: unknown option "mapid" \(did you mean "mapId"\?\)/);
    expect(vda5050Report(msg, { mapId: 'hall1' })).toBeNull();
    expect(vda5050Report(msg, { mapId: 'hall2' })).not.toBeNull();
    expect(() => vda5050Report(msg, { origin: { x: 1, rotaton: 90 } } as any)).toThrow(/origin: unknown key "rotaton" \(did you mean "rotation"\?\)/);
    expect(() => vda5050Report(msg, { warnings: 'yes' } as any)).toThrow(/warnings must be true or false/);
  });
});

describe('event log options', () => {
  it('toOcel and toXes refuse an unknown option', () => {
    const ev = log().slice(0, 5);
    expect(() => toOcel(ev, { strat: 0 } as any)).toThrow(/toOcel: unknown option "strat" \(did you mean "start"\?\)/);
    expect(() => toXes(ev, { strat: 0 } as any)).toThrow(/toXes: unknown option "strat"/);
    expect(() => toOcel(ev, { start: 'yesterday' })).toThrow(/toOcel: start "yesterday" is not a date/);
    expect(toOcel(ev, { start: '2026-01-01T00:00:00Z' }).events).toHaveLength(5);
  });
});

describe('ID-pass helpers: options and file names are checked', () => {
  const px = new Uint8Array(4 * 3 * 4); // 4 × 3, all background
  it('regionsFromIds refuses an unknown option and a negative minArea', () => {
    expect(() => regionsFromIds(px, 4, 3, { minAre: 2 } as any)).toThrow(/regionsFromIds: unknown option "minAre" \(did you mean "minArea"\?\)/);
    expect(() => regionsFromIds(px, 4, 3, { minArea: -1 })).toThrow(/minArea must be a number of pixels, 0 or more, got -1/);
    expect(() => regionsFromIds(px, 4, 3, { bottomUp: 1 } as any)).toThrow(/bottomUp must be true or false/);
    expect(regionsFromIds(px, 4, 3, { minArea: 0, bottomUp: true })).toEqual([]);
  });
  it('cocoDataset refuses two frames with the same file name', () => {
    const f = { file: 'a.png', width: 4, height: 3, objects: [] };
    expect(() => cocoDataset([f, { ...f, file: 'b.png' }, f])).toThrow(/frames\[2\]\.file "a\.png" is also frames\[0\]\.file/);
    expect(cocoDataset([f, { ...f, file: 'b.png' }]).images).toHaveLength(2);
  });
});

/** Erlang C computed independently, in log space. */
function erlangC(a: number, c: number): number {
  const logTerms: number[] = [];
  let lf = 0; // log k!
  for (let k = 0; k < c; k++) {
    if (k > 0) lf += Math.log(k);
    logTerms.push(k * Math.log(a) - lf);
  }
  lf += Math.log(c);
  const logLast = c * Math.log(a) - lf - Math.log(1 - a / c);
  const m = Math.max(logLast, ...logTerms);
  const sum = logTerms.reduce((s, t) => s + Math.exp(t - m), 0);
  return Math.exp(logLast - m) / (sum + Math.exp(logLast - m));
}

describe('mmcReference', () => {
  it('stays finite for a large stable queue (offered load past about 709 overflowed before)', () => {
    const r = mmcReference(1000, 1.9, 2000);
    expect(r.utilisation).toBeCloseTo(0.95, 12);
    for (const v of Object.values(r)) expect(Number.isFinite(v)).toBe(true);
    expect(r.pWait).toBeCloseTo(erlangC(1900, 2000), 10);
    expect(r.Wq).toBeCloseTo((r.pWait * 1.9) / (2000 * 0.05), 10);
    expect(r.L).toBeCloseTo(r.Lq + 1900, 6);
    // Small queues agree with the closed form (M/M/1: pWait = ρ, Wq = ρ s / (1 − ρ)).
    const one = mmcReference(1 / 120, 60, 1);
    expect(one.pWait).toBeCloseTo(0.5, 12);
    expect(one.Wq).toBeCloseTo(60, 9);
    expect(mmcReference(1 / 60, 150, 3).pWait).toBeCloseTo(erlangC(2.5, 3), 12);
    expect(mmcReference(0, 10, 2)).toMatchObject({ utilisation: 0, pWait: 0, Wq: 0, L: 0 });
  });

  it('refuses impossible inputs, naming the argument', () => {
    expect(() => mmcReference(-1, 1, 2)).toThrow(/mmcReference: rate must be a finite number of arrivals per second, 0 or more, got -1/);
    expect(() => mmcReference(NaN, 1, 2)).toThrow(/rate must be .* got NaN/);
    expect(() => mmcReference(0.1, 0, 2)).toThrow(/service must be .* greater than 0, got 0/);
    expect(() => mmcReference(0.1, -1, 2)).toThrow(/service must be/);
    expect(() => mmcReference(0.1, 1, 2.5)).toThrow(/servers must be a whole number, at least 1, got 2\.5/);
    expect(() => mmcReference(0.1, 1, 0)).toThrow(/servers must be a whole number/);
    expect(() => mmcReference(0.1, 1, -2)).toThrow(/servers must be a whole number/);
    expect(() => mmcReference(1, 3, 2)).toThrow(/Unstable queue: utilisation 1\.5 ≥ 1/);
  });
});
