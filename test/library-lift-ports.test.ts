// openflow3d/library: a brick's flow port on a lift level's end or an aisle front lane's.
// What such a port does when composing is in compose.test.ts and scenario-lift.test.ts.
import { describe, expect, it } from 'vitest';
import type { SiteSpec } from '../src/compose/index.js';
import { Simulation, buildScenario, validateScenario } from '../src/core/index.js';
import { LibraryError, applyPlacement, composeBricks, instantiateBrick, place, placeAt, validateBrick, type Brick, type BrickInstance } from '../src/library/index.js';

type Loose = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const SITE: SiteSpec = { compose: 1, kind: 'site' };
const tolerance = { distance: 0.01, angle: 180 };
const flow = (id: string, kind: 'flow-in' | 'flow-out', position: [number, number, number], track: string, heading = 0) => ({ id, kind, key: 'tote', position, heading, tolerance, track });
const plain = (id: string, nodes: Loose[], ports: Loose[], extra: Loose = {}): Brick =>
  ({ id, version: '1.0.0', title: id, params: { type: 'object', properties: {} }, fragment: { compose: 1, kind: 'fragment', nodes }, ports, models: [], ...extra }) as never;

/** A lift of three levels; the top level's height is a parameter. */
const lift = (over: Loose = {}): Brick =>
  plain('lift', [{ type: 'lift', id: 'vl', position: [0, 0, 0], levels: [{ height: 0.8 }, { height: 2.8 }, { height: 4.8 }], speed: 1, accel: 1, transferTime: 2 }], [flow('in1', 'flow-in', [0, 0.8, 0], 'vl.L1.in'), flow('out3', 'flow-out', [0, 4.8, 0], 'vl.L3.out')], {
    params: { type: 'object', properties: { top: { type: 'number', default: 4.8, minimum: 3 } } },
    bind: [
      { node: 'vl', pointer: '/levels/2/height', param: 'top' },
      { port: 'out3', pointer: '/position/1', param: 'top' },
    ],
    ...over,
  });
const infeed = plain('infeed', [{ type: 'source', id: 'src', output: 'belt', rate: 120, load: { kind: 'tote' } }, { type: 'track', id: 'belt', path: { start: [0, 0.8, 0], segments: [{ to: [3, 0.8, 0] }] } }], [flow('out', 'flow-out', [3, 0.8, 0], 'belt')]);
const outfeed = plain('outfeed', [{ type: 'track', id: 'belt', path: { start: [0, 0.8, 0], segments: [{ to: [3, 0.8, 0] }] }, exits: ['end'] }, { type: 'sink', id: 'end' }], [flow('in', 'flow-in', [0, 0.8, 0], 'belt')]);

const issues = (brick: Brick): { path: string; message: string }[] => {
  try {
    instantiateBrick(brick);
  } catch (e) {
    if (e instanceof LibraryError) return e.issues;
    throw e;
  }
  return [];
};
const port1 = (over: Loose): Brick => { const b = lift() as Loose; b.ports[0] = { ...b.ports[0], ...over }; return b as Brick; };

describe('a lift as a brick', () => {
  it('instantiates, snaps, composes and carries loads up; two runs are equal', () => {
    expect(validateBrick(lift())).toEqual([]);
    const up = instantiateBrick(lift(), { top: 5.3 });
    expect(up.ports.map((p) => [p.id, p.position, p.port])).toEqual([['in1', [0, 0.8, 0], 'in1'], ['out3', [0, 5.3, 0], 'out3']]);
    expect((up.fragment as Loose).ports).toEqual({ in1: { direction: 'in', track: 'vl.L1.in' }, out3: { direction: 'out', track: 'vl.L3.out' } });

    const a: BrickInstance = { instance: 'infeed', brick: instantiateBrick(infeed) };
    const b: BrickInstance = { instance: 'lift', brick: up };
    const c: BrickInstance = { instance: 'outfeed', brick: instantiateBrick(outfeed) };
    const first = placeAt(a, { at: [0, 0, 0], rotate: 0 });
    const second = place({ ...a, ...first.transform }, 'out', b, 'in1');
    const third = place({ ...b, ...second.transform }, 'out3', c, 'in');
    // The outfeed is lifted to the top level.
    expect(third.transform.at.map((v) => Math.round(v * 1000) / 1000)).toEqual([3, 4.5, 0]);
    const site = [first, second, third].reduce((s, p) => applyPlacement(s, p), SITE);
    const scenario = composeBricks(site, [a.brick, b.brick, c.brick]);
    expect(validateScenario(scenario).filter((i) => (i as Loose).severity !== 'warning')).toEqual([]);
    expect(((scenario.nodes as Loose[]).find((n) => n.id === 'infeed:belt') as Loose).exits).toEqual(['lift:vl.L1.in']);
    expect(((scenario.nodes as Loose[]).find((n) => n.id === 'lift:vl') as Loose).levels[2].output).toBe('outfeed:belt');
    const run = (): Loose => {
      const sim = new Simulation({ seed: 3 });
      buildScenario(sim, scenario);
      sim.run(600);
      return sim.metrics.snapshot() as Loose;
    };
    const got = run();
    expect(got['outfeed:end.consumed']).toBeGreaterThan(5);
    expect(run()).toEqual(got);
  });

  it('refuses a level, a direction, a height and a node that do not fit, each at its field', () => {
    expect(issues(port1({ track: 'vl.L5.in' }))).toEqual([{ path: 'ports[0].track', message: 'lift "vl" has levels L1 to L3, not L5' }]);
    expect(issues(port1({ track: 'vl.L1.out' }))).toEqual([{ path: 'ports[0].kind', message: '"vl.L1.out" is an out end: the port must be flow-out' }]);
    expect(issues(port1({ position: [0, 1, 0] }))).toEqual([{ path: 'ports[0].position', message: 'is 0.2 m from the height of L1 of "vl", 0.8 m (tolerance 0.01 m)' }]);
    const notLift = plain('belt', [{ type: 'track', id: 'belt', path: { start: [0, 0.8, 0], segments: [{ to: [3, 0.8, 0] }] } }], [flow('in', 'flow-in', [0, 0.8, 0], 'belt.L1.in')]);
    expect(issues(notLift)).toEqual([{ path: 'ports[0].track', message: '"belt.L1.in": "belt" is not a lift (type "track")' }]);
    expect(issues(port1({ track: 'vx.L1.in' }))[0]).toMatchObject({ path: 'ports[0].track', message: expect.stringContaining('the fragment has no node "vx.L1.in"') });
  });

  it('a port may name a port of the fragment that is a level', () => {
    const b = lift() as Loose;
    b.fragment.ports = { low: { direction: 'in', track: 'vl.L1.in' } };
    const { track: _track, ...rest } = b.ports[0];
    b.ports[0] = { ...rest, port: 'low' };
    expect(instantiateBrick(b as Brick).ports[0]!.port).toBe('low');
    b.fragment.ports.low.track = 'vl.L9.in';
    expect(issues(b as Brick)[0]!.path).toBe('ports[0].port');
  });
});

describe('an aisle front lane as a brick port', () => {
  const aisle = (track: string, kind: 'flow-in' | 'flow-out', height: number): Brick =>
    plain('store', [{ type: 'aisle', id: 'store', position: [0, 0, 0], levels: 4, bays: 10, front: [{ height: 0.8, role: 'in' }, { height: 2.4, role: 'out' }] }], [flow('p', kind, [-2, height, 0], track)]);
  it('is accepted at its height, with the rest of the position the author gave', () => {
    expect(instantiateBrick(aisle('store.F1.in', 'flow-in', 0.8)).ports[0]!.position).toEqual([-2, 0.8, 0]);
    expect(instantiateBrick(aisle('store.F2.out', 'flow-out', 2.4)).ports[0]!.position).toEqual([-2, 2.4, 0]);
  });
  it('is refused on a lane without that end', () => {
    expect(issues(aisle('store.F2.in', 'flow-in', 2.4))).toEqual([{ path: 'ports[0].track', message: 'F2 of aisle "store" is an out lane, so it has no in end' }]);
  });
});
