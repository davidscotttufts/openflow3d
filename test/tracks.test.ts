// openflow3d/tracks: messages, live cards, recordings and their checks, and the analyses, on small cases worked by hand.
import { describe, expect, it } from 'vitest';
import { LiveTracks, compareMovement, positionAt, positionsAt, readTagMessage, readTracksCsv, recordSimTracks, recordingSpan, simPositions, trackGrid, trackIssues, trackMovement, trackPaths, validateRecording, validateTagMap, type TagMap, type TracksRecording } from '../src/tracks/index.js';
import { TracksLayer } from '../src/tracks/three.js';
import { Simulation } from '../src/core/index.js';
import { buildScenario } from '../src/scenario/index.js';
import { breathe } from './helpers/yielding.js';

const msg = (seq: number, tags: unknown[], source = 'uwb') => ({ positions: 1, source, seq, tags });
const map: TagMap = { tagMap: 1, tags: { P1: { kind: 'person', name: 'Ana', team: 'pickers' }, F1: { kind: 'forklift', color: '#ff0000' } } };

describe('tag messages', () => {
  it('reads the generic message and refuses bad ones with a reason', () => {
    expect(readTagMessage(msg(1, [{ tag: 'P1', t: 1, x: 2, z: 3, battery: 0.5 }]))).toEqual({ ok: true, source: 'uwb', seq: 1, positions: [{ tag: 'P1', t: 1, x: 2, z: 3, battery: 0.5 }] });
    const bad = (m: unknown) => (readTagMessage(m) as { reason: string }).reason;
    expect(bad({ positions: 2, source: 'a', tags: [] })).toMatch(/format version/);
    expect(bad(msg(1, [{ tag: 'P1', t: 1, x: 'a', z: 3 }]))).toMatch(/tags\[0\]\.x must be a number/);
    expect(bad(msg(1, [{ tag: 'P1', t: 1, x: 1, z: 1, battery: 2 }]))).toMatch(/battery must be from 0 to 1/);
    expect(bad({ hello: 1 })).toMatch(/not a tag-positions message/);
  });

  it('reads omlox Locations: provider_id, local coordinates, timestamp from the epoch', () => {
    const epoch = Date.parse('2026-12-24T08:00:00Z');
    const loc = { position: { type: 'Point', coordinates: [5, 7, 1.2] }, source: 'zone-a', provider_type: 'uwb', provider_id: 'F1', timestamp_generated: '2026-12-24T08:00:10.5Z', crs: 'local', speed: 1.5 };
    expect(readTagMessage(loc, { epoch })).toEqual({ ok: true, source: 'zone-a', positions: [{ tag: 'F1', t: 10.5, x: 5, z: 7, y: 1.2, speed: 1.5 }] });
    expect(readTagMessage([loc, { ...loc, provider_id: 'F2' }], { epoch, zFrom: '-y' })).toMatchObject({ ok: true, positions: [{ tag: 'F1', z: -7 }, { tag: 'F2' }] });
    expect(readTagMessage(loc)).toMatchObject({ ok: false, reason: expect.stringMatching(/needs the omlox option/) });
    expect(readTagMessage({ ...loc, crs: 'EPSG:4326' }, { epoch })).toMatchObject({ ok: false, reason: expect.stringMatching(/only "local"/) });
  });
});

describe('LiveTracks', () => {
  it('checks sequence numbers, drops late positions, and gives a card per tag', () => {
    const live = new LiveTracks({ tagMap: map, staleAfter: 20 });
    expect(live.apply(msg(1, [{ tag: 'P1', t: 0, x: 0, z: 0 }, { tag: 'F1', t: 0, x: 10, z: 0 }])).result).toBe('applied');
    expect(live.apply(msg(1, [{ tag: 'P1', t: 1, x: 1, z: 0 }])).result).toBe('duplicate');
    expect(live.apply(msg(2, [{ tag: 'P1', t: 2, x: 2, z: 0 }])).result).toBe('applied');
    expect(live.apply(msg(0, [{ tag: 'P1', t: 3, x: 3, z: 0 }])).result).toBe('outOfOrder');
    // A late position (before the tag's last) is dropped, the rest of the message kept.
    expect(live.apply(msg(3, [{ tag: 'P1', t: 1, x: 9, z: 9 }, { tag: 'F1', t: 30, x: 10, z: 0 }]))).toEqual({ result: 'applied', applied: 1 });
    expect(live.late).toBe(1);
    expect(live.results).toEqual({ applied: 3, duplicate: 1, outOfOrder: 1, invalid: 0, tooMany: 0 });
    const [f1, p1] = live.cards();
    expect(p1).toMatchObject({ tag: 'P1', kind: 'person', name: 'Ana', team: 'pickers', x: 2, z: 0, speed: 1, lastSeen: 2, status: 'stale' });
    expect(f1).toMatchObject({ tag: 'F1', color: '#ff0000', status: 'still', stillFor: 30, speed: 0 });
    expect(live.apply({ positions: 1, source: 'uwb', tags: 'x' })).toMatchObject({ result: 'invalid', reason: 'tags must be a list' });
  });

  it('counts jumps faster than the tag can move, keeps a history and makes a recording', () => {
    const live = new LiveTracks({ tagMap: map, keep: 10 });
    const seen: string[][] = [];
    live.onUpdate((c) => void seen.push([...c]));
    live.apply(msg(1, [{ tag: 'P1', t: 0, x: 0, z: 0 }]));
    live.apply(msg(2, [{ tag: 'P1', t: 1, x: 20, z: 0 }])); // 20 m/s for a person: a jump
    for (let i = 3; i <= 20; i++) live.apply(msg(i, [{ tag: 'P1', t: i, x: 20, z: 0 }]));
    expect(live.card('P1')!.jumps).toBe(1);
    expect(seen.length).toBe(20);
    const r = live.recording({ name: 'test' });
    expect(validateRecording(r)).toEqual([]);
    // Kept: the last 10 s (from t = 10).
    expect(r.points.P1![0]![0]).toBe(10);
    expect(r.tagMap).toBe(map);
  });

  it('refuses bad options', () => {
    expect(() => new LiveTracks({ keep: 0 })).toThrow(/keep must be a number of seconds above 0/);
    expect(() => new LiveTracks({ tagMap: { tagMap: 1, tags: { X: { kind: 'cat' } } } as never })).toThrow(/tags\.X\.kind/);
    expect(validateTagMap({ tagMap: 1, tags: { A: { kind: 'person', maxSpeed: -1, hat: 1 } } }).map((i) => i.path)).toEqual(['tags.A.hat', 'tags.A.maxSpeed']);
  });
});

// One person: walks 0→10 m along x in 10 s, stands 10 s, walks back in 5 s; unseen 20 s (a gap); then stands 5 s.
const walk: TracksRecording = {
  tracks: 1,
  tagMap: map,
  points: { P1: [[0, 0, 0], [10, 10, 0], [20, 10, 0], [25, 0, 0], [45, 0, 0], [50, 0, 0]] },
};

describe('recordings and their checks', () => {
  it('positions between points, and none in a gap', () => {
    expect(recordingSpan(walk)).toEqual([0, 50]);
    expect(positionAt(walk.points.P1!, 5)).toEqual({ x: 5, z: 0 });
    expect(positionAt(walk.points.P1!, 22.5)).toEqual({ x: 5, z: 0 });
    expect(positionAt(walk.points.P1!, 30, 10)).toBeUndefined();
    expect(positionsAt(walk, 60)).toEqual({});
    expect(validateRecording({ tracks: 1, points: { A: [[2, 0, 0], [1, 0, 0]] } })).toEqual([{ path: 'points.A[1]', message: expect.stringMatching(/time order/) }]);
  });

  it('finds gaps, jumps and stale tags', () => {
    const r: TracksRecording = { tracks: 1, tagMap: map, points: { P1: [[0, 0, 0], [1, 30, 0], [40, 30, 0]], F1: [[0, 0, 0], [5, 1, 0]] } };
    expect(trackIssues(r).map((i) => `${i.kind} ${i.tag} ${i.t} ${i.value.toFixed(0)}`)).toEqual(['jump P1 0 30', 'gap P1 1 39', 'stale F1 5 35']);
  });
});

describe('analyses', () => {
  it('distance, moving, still and unseen time, by hand', () => {
    const [m] = trackMovement(walk);
    // 10 + 10 m moved in 15 s; still 10 s + 5 s; unseen 20 s (the gap from 25 to 45).
    expect(m).toEqual({ tag: 'P1', kind: 'person', team: 'pickers', metres: 20, moving: 15, still: 15, unseen: 20, movingShare: 0.5 });
    // A window clips the segments.
    expect(trackMovement(walk, { from: 5, to: 15 })[0]).toMatchObject({ metres: 5, moving: 5, still: 5 });
  });

  it('paths split where unseen; grids count seconds per cell, dwell only standing', () => {
    const [p] = trackPaths(walk);
    expect(p!.metres).toBe(20);
    expect(p!.lines.length).toBe(2); // before and after the gap
    // Half-second steps, each counted where its middle is: exact here.
    const g = trackGrid(walk, { cell: 5, step: 0.5 });
    expect([g.cols, g.rows, g.x0, g.z0]).toEqual([3, 1, 0, 0]);
    // Cell 0 (x 0–5): 5 s out, 2.5 s back, 5 s standing at the end = 12.5; cell 1: 5 + 2.5; cell 2 (x 10): the 10 s stood there.
    expect(g.seconds).toEqual([12.5, 7.5, 10]);
    // With 1 s steps the walk back (2 m a step) puts the step centred on x = 5 in cell 1.
    expect(trackGrid(walk, { cell: 5 }).seconds).toEqual([12, 8, 10]);
    expect(trackGrid(walk, { cell: 5, dwell: true }).seconds).toEqual([5, 0, 10]);
    expect(() => trackGrid(walk, { cell: 0 })).toThrow(/above 0/);
  });

  it('compares planned with real by kind', () => {
    const real: TracksRecording = { tracks: 1, tagMap: map, points: { P1: [[0, 0, 0], [10, 20, 0], [20, 20, 0]] } };
    const [c] = compareMovement(walk, real);
    expect(c).toEqual({ group: 'person', planned: { tags: 1, metresPerHour: 2400, movingShare: 0.5 }, real: { tags: 1, metresPerHour: 3600, movingShare: 0.5 } });
  });
});

describe('a simulation recorded as tracks', () => {
  const spec = () => ({
    version: 1 as const,
    duration: 600,
    nodes: [
      { type: 'source', id: 'in', output: 'belt', rate: 120 },
      { type: 'track', id: 'belt', path: { start: [0, 0.8, 0], segments: [{ to: [5, 0.8, 0] }] }, speed: 1, exits: ['st'] },
      { type: 'station', id: 'st', position: [5.6, 0.8, 0], processTime: 20, output: 'out', crew: 'crew' },
      { type: 'crew', id: 'crew', home: [10, 0, 5], size: 2, returnHome: true },
      { type: 'sink', id: 'out' },
    ],
  });
  it('records people as they walk, without changing the run', async () => {
    const a = new Simulation({ seed: 4 });
    buildScenario(a, spec() as never);
    const rec = recordSimTracks(a, { every: 2 });
    a.run(600);
    await breathe();
    const b = new Simulation({ seed: 4 });
    buildScenario(b, spec() as never);
    b.run(600);
    expect(a.metrics.snapshot()).toEqual(b.metrics.snapshot());
    const r = rec.recording('sim');
    expect(validateRecording(r)).toEqual([]);
    expect(Object.keys(r.points)).toEqual(['crew/person/0', 'crew/person/1']);
    expect(r.points['crew/person/0']!.length).toBe(301);
    expect(r.tagMap!.tags['crew/person/0']).toEqual({ kind: 'person', team: 'crew' });
    const [m] = trackMovement(r);
    expect(m!.metres).toBeGreaterThan(50);
    expect(() => recordSimTracks(a, { only: ['nope'] })).toThrow(/not a crew or fleet/);
  });
});

describe('where people and vehicles are now', () => {
  it('lists each with the tags recordSimTracks gives, at the last point a recording would have, and only reads', () => {
    const spec = {
      version: 1 as const,
      nodes: [
        { type: 'source', id: 'in', output: 'belt', rate: 120 },
        { type: 'track', id: 'belt', path: { start: [0, 0.8, 0], segments: [{ to: [5, 0.8, 0] }] }, speed: 1, exits: ['st'] },
        { type: 'station', id: 'st', position: [5.6, 0.8, 0], processTime: 20, output: 'out', crew: 'crew' },
        { type: 'crew', id: 'crew', home: [10, 0, 5], size: 2, returnHome: true },
        { type: 'sink', id: 'out' },
      ],
    };
    const a = new Simulation({ seed: 4 });
    buildScenario(a, spec as never);
    const rec = recordSimTracks(a, { every: 1 });
    a.run(301);
    const now = simPositions(a);
    expect(now.map((p) => [p.tag, p.kind, p.team])).toEqual([['crew/person/0', 'person', 'crew'], ['crew/person/1', 'person', 'crew']]);
    const r = rec.recording();
    for (const p of now) {
      const last = r.points[p.tag]!.at(-1)!;
      expect([p.x, p.z]).toEqual([last[1], last[2]]);
    }
    expect(simPositions(a, { only: ['crew'] })).toEqual(now);
    expect(() => simPositions(a, { only: ['nope'] })).toThrow(/not a crew or fleet/);
    const b = new Simulation({ seed: 4 });
    buildScenario(b, spec as never);
    b.run(301);
    expect(a.metrics.snapshot()).toEqual(b.metrics.snapshot());
  });
});

describe('a table of positions (CSV)', () => {
  it('reads time, tag, x and y into a recording, in time order per tag, and counts the rows left out', () => {
    const csv = 'Time,Tag,X,Y\n0,F1,0,0\n2,F1,2000,1000\n1,F1,1000,500\n0,P7,500,500\n1,P7,,3\nnot,F1,1,1\n\n3,P7,600,600\n';
    const { recording, rows, skipped, problems } = readTracksCsv(csv, { unit: 'mm', origin: [10, 20], mirror: true });
    expect(validateRecording(recording)).toEqual([]);
    expect(recording.points).toEqual({
      F1: [[0, 10, 20], [1, 11, 19.5], [2, 12, 19]],
      P7: [[0, 10.5, 19.5], [3, 10.6, 19.4]],
    });
    expect([rows, skipped]).toEqual([5, 2]);
    expect(problems).toEqual([{ line: 6, message: 'x, y or z is not a number' }, { line: 7, message: 'time "not" is not seconds or an ISO 8601 date-time' }]);
  });

  it('reads semicolons with decimal commas, a height column, and date-times from the earliest row', () => {
    const csv = 'timestamp;id;x;y;z\n2026-12-28T10:00:01Z;A;1,5;2;0,5\n2026-12-28T10:00:00Z;A;1;2;0\n';
    const { recording } = readTracksCsv(csv, { name: 'uwb' });
    expect(recording).toEqual({ tracks: 1, name: 'uwb', points: { A: [[0, 1, 2, 0], [1, 1.5, 2, 0.5]] } });
  });

  it('says what is missing from the header and refuses bad options', () => {
    expect(() => readTracksCsv('time,tag,x\n0,a,1')).toThrow(/no y column/);
    expect(() => readTracksCsv('')).toThrow(/empty/);
    expect(() => readTracksCsv('time,tag,x,y', { unit: 'yd' as never })).toThrow(/unit must be/);
    expect(() => readTracksCsv('time,tag,x,y', { orign: [0, 0] } as never)).toThrow(/orign/);
  });
});

describe('drawing', () => {
  it('draws paths, a grid and markers, and frees them', () => {
    const layer = new TracksLayer();
    layer.setPaths(trackPaths(walk), map);
    layer.setGrid(trackGrid(walk, { cell: 5 }));
    layer.setMarkers(positionsAt(walk, 5), map);
    const names: string[] = [];
    layer.group.traverse((o) => void (o.name && names.push(o.name)));
    expect(names).toEqual(expect.arrayContaining(['tracks', 'path:P1', 'track-grid', 'tag:P1']));
    layer.setMarkers({});
    layer.dispose();
    const left: string[] = [];
    layer.group.traverse((o) => void (o.name && o !== layer.group && left.push(o.name)));
    expect(left).toEqual([]);
  });
});

describe('the invented warehouse example and the schema files', () => {
  it('is a valid recording with paths, dwell at the desk and racks, and no jumps', async () => {
    const { warehouseTracks } = await import('../examples/tracks/warehouse.js');
    const r = warehouseTracks();
    expect(validateRecording(r)).toEqual([]);
    expect(Object.keys(r.points).length).toBe(12);
    expect(recordingSpan(r)).toEqual([0, 1800]);
    expect(trackIssues(r).filter((i) => i.kind === 'jump')).toEqual([]);
    const people = trackMovement(r, { kind: 'person' });
    expect(people.length).toBe(8);
    for (const p of people) expect(p.movingShare).toBeGreaterThan(0.2);
    expect(warehouseTracks()).toEqual(r);
  });

  it('schema files are up to date (npm run scenarios)', async () => {
    const { tagPositionsJsonSchema, tagMapJsonSchema, tracksJsonSchema } = await import('../src/tracks/schema.js');
    const { readFileSync } = await ((m: string) => import(m) as Promise<{ readFileSync: (u: URL, e: string) => string }>)('node:fs');
    const read = (f: string) => JSON.parse(readFileSync(new URL(`../schema/${f}`, import.meta.url), 'utf8'));
    expect(read('tag-positions-v1.json')).toEqual(JSON.parse(JSON.stringify(tagPositionsJsonSchema)));
    expect(read('tag-map-v1.json')).toEqual(JSON.parse(JSON.stringify(tagMapJsonSchema)));
    expect(read('tracks-v1.json')).toEqual(JSON.parse(JSON.stringify(tracksJsonSchema)));
  });
});
