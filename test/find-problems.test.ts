import { describe, expect, it, vi } from 'vitest';
import { type Problem, findProblems, whyLate } from '../src/operations/index.js';
import { showProblem } from '../src/operations/three.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;
const { readFileSync } = await ((m: string) => import(m) as Promise<Loose>)('node:fs');
const read = (n: string) => JSON.parse(readFileSync(new URL(`../examples/operations/${n}.json`, import.meta.url), 'utf8')) as Loose;
const of = (list: Problem[], kind: Problem['kind']) => list.filter((p) => p.kind === kind);

describe('findProblems', () => {
  it('finds a late truck and the full way out behind it', () => {
    const scenario = {
      version: 1,
      duration: 7200,
      nodes: [
        { type: 'dock', id: 'd', position: [0, 0, 5], mode: 'inbound', interval: 3600, capacity: 24, handlingTime: 60, output: 'check' },
        { type: 'station', id: 'check', position: [3, 0, 5], processTime: 180, output: 'out' },
        { type: 'sink', id: 'out' },
      ],
    };
    const { problems } = findProblems(scenario, { operations: 1, docks: { d: { appointments: [{ id: 'A', at: 0, loads: 10, leaveBy: 900 }, { id: 'B', at: 5000, loads: 1, leaveBy: 7000 }] } } });
    expect(problems.map((p) => [p.level, p.kind, p.what])).toEqual([[1, 'late', 'A'], [2, 'blocked', 'd']]);
    const [late, blocked] = problems as [Problem, Problem];
    expect(late).toMatchObject({ from: 900, place: 'd', position: [0, 0, 5] });
    expect(late.seconds).toBeCloseTo(late.evidence.left! - 900, 6);
    expect(blocked.seconds).toBeGreaterThan(600);
    expect(blocked.evidence.share).toBeGreaterThan(0.5);
  });

  it('finds a station that cannot hand its loads on', () => {
    const { problems } = findProblems({
      version: 1,
      duration: 3600,
      nodes: [
        { type: 'source', id: 's', output: 'fast', interval: 30 },
        { type: 'station', id: 'fast', position: [0, 0, 0], processTime: 10, output: 'slow' },
        { type: 'station', id: 'slow', position: [2, 0, 0], processTime: 60, output: 'out' },
        { type: 'sink', id: 'out' },
      ],
    });
    expect(problems.map((p) => [p.kind, p.what])).toEqual([['blocked', 'fast']]);
    expect(problems[0]!.evidence.share).toBeGreaterThan(0.6);
  });

  it('puts orders that never shipped first, and finds the one picker who could not keep up', () => {
    const [s, o] = [read('ship-waves'), read('ship-waves-operations')];
    s.nodes.find((n: Loose) => n.type === 'crew').size = 1;
    const { problems } = findProblems(s, o, { seed: 1 });
    const behind = of(problems, 'left behind');
    expect(behind.length).toBeGreaterThan(2);
    const stuck = behind.map((p) => p.evidence.stillHere! > 0);
    expect(stuck).toEqual([...stuck].sort((a, b) => Number(b) - Number(a)));
    for (const p of behind.filter((x) => !x.evidence.stillHere)) expect(p.seconds).toBeGreaterThan(0);
    const [short] = of(problems, 'short-handed');
    expect(short).toMatchObject({ what: 'pickers', place: 'picks', position: [0, 0, 0] });
    expect(short!.evidence.needed).toBeGreaterThan(short!.evidence.possible!);
    expect(problems.map((p) => p.level)).toEqual(problems.map((p) => p.level).sort());
  }, 60_000);

  it('finds idle teams, and a fleet that gets in its own way', () => {
    const [s, o] = [read('forklift-crew'), read('forklift-crew-operations')];
    const idle = of(findProblems(s, o, { seed: 1, duration: 7200 }).problems, 'idle');
    expect(idle.map((p) => p.what).sort()).toEqual(['floor', 'forklifts']);
    for (const p of idle) expect(p.evidence.share).toBeGreaterThanOrEqual(0.5);
    // Six vehicles on one line of waypoints, to and fro.
    const waypoints = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`w${i}`, [i * 3, 0, 0]]));
    const { problems } = findProblems({
      version: 1,
      duration: 3600,
      nodes: [
        { type: 'source', id: 's', output: 'in', interval: 20 },
        { type: 'fleet', id: 'f', waypoints, lanes: [...Array.from({ length: 8 }, (_, i) => [`w${i}`, `w${i + 1}`])], vehicles: 5, speed: 1, handlingTime: 10, pickups: [{ id: 'in', at: 'w0' }], dropoffs: [{ id: 'off', at: 'w8', output: 'out' }] },
        { type: 'sink', id: 'out' },
      ],
    });
    const [jam] = of(problems, 'congested');
    expect(jam).toMatchObject({ what: 'f', level: 2 });
    expect(jam!.position![0]).toBe(Number(jam!.place!.slice(1)) * 3);
  }, 60_000);

  it('looks at the same run as whyLate', () => {
    const [s, o] = [read('truck-yard'), read('truck-yard-operations')];
    const late = of(findProblems(s, o, { seed: 5 }).problems, 'late')[0]!;
    const why = whyLate(s, o, { seed: 5, fixes: false })!.chain[0]!;
    expect([late.what, late.seconds]).toEqual([why.id, why.late]);
  }, 60_000);

  it('finds nothing where all goes well', () => {
    // With the 180 s setup a tour (the default since it was cited), the example's pickers are short-handed from 2:00.
    const ops = read('person-to-goods-operations');
    expect(findProblems(read('person-to-goods'), ops, { seed: 1 }).problems.map((p: Loose) => [p.kind, p.place, p.from])).toEqual([['short-handed', 'picks', 7200]]);
    // With a 20 s setup there is nothing to find.
    for (const p of ops.pickAreas) p.setupTime = 20;
    expect(findProblems(read('person-to-goods'), ops, { seed: 1 }).problems).toEqual([]);
    expect(() => findProblems(read('person-to-goods'), undefined, { seeds: 3 } as Loose)).toThrow(/seeds/);
  }, 60_000);
});

describe('showProblem', () => {
  it('seeks to the worst moment and looks at the place', () => {
    const view = { seek: vi.fn(), setCamera: vi.fn() };
    const p: Problem = { kind: 'late', level: 1, what: 'A', seconds: 5, from: 900, to: 905, place: 'd', position: [1, 0, 5], evidence: {} };
    showProblem(view as Loose, p, { distance: 10 });
    expect(view.seek).toHaveBeenCalledWith(900);
    expect(view.setCamera).toHaveBeenCalledWith({ x: 7, y: 6, z: 10.5 }, { x: 1, y: 1, z: 5 });
    const { position: _, ...nowhere } = p;
    showProblem(view as Loose, nowhere);
    expect(view.setCamera).toHaveBeenCalledTimes(1);
    expect(() => showProblem(view as Loose, p, { distance: 0 })).toThrow(/distance/);
  });
});
