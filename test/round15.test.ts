// Round 15 grading fixes: tracks, areas, building, layers, the divert counter, sources,
// LiveSite, the capacity worker's error and the assistant's schema cache.
import { describe, expect, it } from 'vitest';
import { LiveTracks, readTagMessage, trackGrid, type TracksRecording } from '../src/tracks/index.js';
import { tracksSummaryAnswer } from '../src/tracks/tool.js';
import { TracksLayer } from '../src/tracks/three.js';
import { LiveAreas, type AreasFile } from '../src/areas/index.js';
import { areaStatusAnswer } from '../src/areas/tool.js';
import { BuildingRules, type BuildingFile } from '../src/building/index.js';
import { latLonToPlan, planToLatLon } from '../src/layers/index.js';
import { Simulation } from '../src/core/index.js';
import { buildScenario } from '../src/scenario/index.js';
import { runState } from '../src/scenario/fingerprint.js';
import { handleCurveJob } from '../src/network/workers.js';
import { breathe } from './helpers/yielding.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mod = (m: string) => import(m) as Promise<any>;
const { readFileSync } = await mod('node:fs');
const SPUR = JSON.parse(readFileSync(new URL('../docs/cookbook/spur-station.json', import.meta.url), 'utf8'));

describe('tracks', () => {
  it('turns an omlox course into a heading the same way as the position, for either zFrom', () => {
    const epoch = 0;
    const loc = (course: number) => ({ position: { type: 'Point', coordinates: [0, 0] }, provider_id: 'F1', timestamp_generated: '1970-01-01T00:00:01Z', crs: 'local', course });
    const heading = (course: number, zFrom?: 'y' | '-y') => (readTagMessage(loc(course), { epoch, ...(zFrom && { zFrom }) }) as { positions: { heading: number }[] }).positions[0]!.heading;
    // Moving +y (course 0): with zFrom 'y' that is +z, heading 270; with '-y' it is -z, heading 90.
    expect(heading(0)).toBe(270);
    expect(heading(0, 'y')).toBe(270);
    expect(heading(0, '-y')).toBe(90);
    // Moving +x (course 90) is heading 0 either way.
    expect(heading(90, 'y')).toBe(0);
    expect(heading(90, '-y')).toBe(0);
  });

  it('keeps a tag\'s colour whichever tags are drawn at the moment', () => {
    const layer = new TracksLayer();
    layer.setTags(['A', 'B']);
    expect(layer.colorOf('B', ['B'])).toBe(layer.colorOf('B', ['A', 'B']));
  });

  it('takes a source\'s messages again after resetSource', () => {
    const live = new LiveTracks();
    const m = (seq: number) => ({ positions: 1, source: 'gw', seq, tags: [{ tag: 'P1', t: seq + 100, x: 1, z: 1 }] });
    expect(live.apply(m(50)).result).toBe('applied');
    expect(live.apply(m(0)).result).toBe('outOfOrder');
    live.resetSource('gw');
    expect(live.apply(m(0)).result).toBe('applied');
  });

  it('refuses a summary window outside the recording, and grid bounds that are not numbers', () => {
    const rec: TracksRecording = { tracks: 1, points: { P1: [[0, 0, 0], [30, 10, 0]] } } as unknown as TracksRecording;
    expect(() => tracksSummaryAnswer({ from: 1000 }, { recording: rec })).toThrow(/outside the recording \(0–30 s\)/);
    expect(() => trackGrid(rec, { bounds: { x0: 0, z0: 0, x1: NaN, z1: 1 } })).toThrow(/bounds x0, z0, x1 and z1 must be numbers/);
  });
});

describe('areas', () => {
  const file: AreasFile = { areas: 1, list: [{ id: 'line', polygon: [[0, 0], [4, 0], [4, 4], [0, 4]], figures: { oee: { good: 85, bad: 65 } } }] };
  it('reports a figure as it was at `now`, not a value from after it', () => {
    const live = new LiveAreas(file);
    live.apply({ areaFigures: 1, source: 'mes', values: [{ area: 'line', figure: 'oee', t: 100, value: 90 }, { area: 'line', figure: 'oee', t: 200, value: 50 }] });
    expect(live.figure('line', 'oee', 150)).toMatchObject({ value: 90, status: 'good', age: 50 });
    const a = areaStatusAnswer({ now: 150 }, { areas: file, messages: [{ areaFigures: 1, source: 'mes', values: [{ area: 'line', figure: 'oee', t: 100, value: 90 }, { area: 'line', figure: 'oee', t: 200, value: 50 }] }] });
    expect(a.areas[0]!.figures[0]).toMatchObject({ value: 90, status: 'good', ageSeconds: 50 });
    expect(areaStatusAnswer({}, { areas: file, messages: [] }).now).toBeNull();
  });
  it('takes a source\'s messages again after resetSource', () => {
    const live = new LiveAreas(file);
    const m = (seq: number, t: number) => ({ areaFigures: 1, source: 'mes', seq, values: [{ area: 'line', figure: 'oee', t, value: 80 }] });
    live.apply(m(9, 1));
    expect(live.apply(m(0, 2)).result).toBe('outOfOrder');
    live.resetSource('mes');
    expect(live.apply(m(0, 2)).result).toBe('applied');
  });
});

describe('building', () => {
  const file: BuildingFile = {
    building: 1,
    sensors: { d3: { kind: 'door', states: ['open', 'closed'] }, zone2: { kind: 'heating', states: ['on', 'off'] } },
    rules: [{ id: 'door-heat', when: { all: [{ sensor: 'd3', is: 'open' }, { sensor: 'zone2', is: 'on' }] }, alert: { level: 'warning', text: 'Door open while heating' } }],
  };
  const run = (order: 'heat-first' | 'door-first') => {
    const r = new BuildingRules(file);
    r.apply({ buildingReadings: 1, source: 's', readings: [{ sensor: 'd3', t: 0, value: 'open' }, { sensor: 'zone2', t: 0, value: 'off' }] });
    const heat = { sensor: 'zone2', t: 1000, value: 'on' };
    const door = { sensor: 'd3', t: 1000, value: 'closed' };
    r.apply({ buildingReadings: 1, source: 's', readings: order === 'heat-first' ? [heat, door] : [door, heat] });
    return [r.activeAlerts().length, r.pastAlerts().length];
  };
  it('takes readings of the same moment together, whatever their order in the message', () => {
    expect(run('heat-first')).toEqual([0, 0]);
    expect(run('door-first')).toEqual([0, 0]);
  });
  it('checks keep, and takes a source again after resetSource', () => {
    expect(() => new BuildingRules(file, { keep: 'x' as never })).toThrow(/keep must be a whole number above 0/);
    const r = new BuildingRules(file);
    r.apply({ buildingReadings: 1, source: 's', seq: 5, readings: [] });
    expect(r.apply({ buildingReadings: 1, source: 's', seq: 0, readings: [] }).result).toBe('outOfOrder');
    r.resetSource('s');
    expect(r.apply({ buildingReadings: 1, source: 's', seq: 0, readings: [] }).result).toBe('applied');
  });
});

describe('layers: the site on the earth', () => {
  it('matches an exact conversion through the tangent plane over kilometres', () => {
    const site = { site: 1, lat: 52, lon: 5 } as const;
    // 1 km east at 52° N: the ground plane's point is 0.10 m south of the parallel a flat approximation keeps it on.
    const g = planToLatLon(site as never, 1000, 0);
    expect(g.lon).toBeCloseTo(5.0145607, 6);
    expect(g.lat).toBeCloseTo(51.9999991, 6);
    for (const [x, z] of [[3000, 3000], [-2500, 1200]] as const) {
      const p = planToLatLon(site as never, x, z);
      const back = latLonToPlan(site as never, p.lat, p.lon);
      expect(Math.abs(back.x - x) + Math.abs(back.z - z)).toBeLessThan(0.002);
    }
  });
});

describe('divert counter and proofs', () => {
  const runSpur = (s: unknown) => {
    const sim = new Simulation({ seed: 3 });
    buildScenario(sim, s as never);
    sim.run(3600);
    return sim;
  };
  it('is left out of the run fingerprint, so proofs made by 1.0 still verify', async () => {
    const s = structuredClone(SPUR);
    s.nodes.find((n: { id: string }) => n.id === 'pack').processTime = { uniform: [40, 50] };
    const sim = runSpur(s);
    expect(sim.metrics.count('main1.divertBlocked')).toBeGreaterThan(0);
    expect(Object.keys(runState(sim).counters).some((k) => k.endsWith('.divertBlocked'))).toBe(false);
    await breathe();
  });
  it('does not count an exit that is broken down as full', async () => {
    const s = structuredClone(SPUR);
    s.nodes.find((n: { id: string }) => n.id === 'pack').processTime = 1;
    s.failures = [{ target: 'spur', at: 0, duration: 3600 }];
    const sim = runSpur(s);
    expect(sim.metrics.count('main1.divertBlocked')).toBe(0);
    await breathe();
  });
});

describe('Source.setRate', () => {
  it('never draws a gap below 1e-6 s', async () => {
    const sim = new Simulation({ seed: 1 });
    const built = buildScenario(sim, { version: 1, nodes: [{ type: 'source', id: 'in', output: 'out', interval: 1 }, { type: 'sink', id: 'out' }] } as never);
    (built.nodes.get('in') as unknown as { setRate(f: number): void }).setRate(1e9);
    sim.run(0.01);
    expect(sim.loadsCreated).toBeLessThanOrEqual(10_002);
    await breathe();
  });
  it('still refuses a negative gap, and still stops on zero gaps, with a factor set', async () => {
    const mk = (interval: () => number) => {
      const sim = new Simulation({ seed: 1 });
      const built = buildScenario(sim, { version: 1, nodes: [{ type: 'source', id: 'in', output: 'out', interval: 1 }, { type: 'sink', id: 'out' }] } as never);
      const src = built.nodes.get('in') as unknown as { setRate(f: number): void; override(o: { interval: () => number }): void };
      src.override({ interval });
      src.setRate(2);
      return sim;
    };
    expect(() => mk(() => -1).run(1)).toThrow(/interval must be/);
    expect(() => mk(() => 0).run(1)).toThrow(/returned 0/);
    await breathe();
  });
});

describe('capacity worker', () => {
  it('names the worker with the extra equipment when a node type is missing', () => {
    const r = handleCurveJob({ of3dCurve: 1, id: 1, job: { scenario: { version: 1, nodes: [{ type: 'stacker', id: 's' }] }, seed: 1, duration: 10 } });
    expect(r && 'error' in r && r.error).toMatch(/openflow3d\/network\/worker-extra/);
  });
});
