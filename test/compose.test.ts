// openflow3d/compose: fragments with ports placed in a site make one ordinary
// scenario (the same run as one written by hand), and errors that name the problem.
import { describe, expect, it } from 'vitest';
import { Simulation, buildScenario, validateScenario } from '../src/core/index.js';
import { COMPOSE_LIMITS, ComposeError, composeJsonSchema, composeScenario, validateComposeFile } from '../src/compose/index.js';
import { pathEnds, placeNode } from '../src/compose/transform.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const { readFileSync } = await ((m: string) => import(m) as Promise<any>)('node:fs');
type Loose = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const read = (f: string): Loose => JSON.parse(readFileSync(new URL(`../${f}`, import.meta.url), 'utf8'));
const exampleSite = () => read('examples/compose/site.json');
const load = (f: string) => read(`examples/compose/${f}`);

/** KPIs and every counter of a run. */
function run(spec: Loose, duration = 3600) {
  const sim = new Simulation({ seed: spec.seed, dt: spec.dt, streams: spec.streams });
  const built = buildScenario(sim, spec as never);
  sim.run(duration);
  return { kpis: built.kpis.map((k) => [k.name, k.value(sim)]), metrics: sim.metrics.snapshot() };
}

/** The issues of a compose that must fail. */
function problems(site: Loose, options = {}): { path: string; message: string }[] {
  try {
    composeScenario(site, options);
  } catch (e) {
    if (e instanceof ComposeError) return e.issues;
    throw e;
  }
  throw new Error('composed without an error');
}

const track = (id: string, start: number[], segments: Loose[], more: Loose = {}) => ({ type: 'track', id, path: { start, segments }, speed: 1, ...more });
/** A fragment: one belt from [0, 0.8, 0], 2 m along +x, with an in and an out port. */
const belt = (more: Loose = {}): Loose => ({
  compose: 1,
  kind: 'fragment',
  ports: { in: { direction: 'in', track: 'b' }, out: { direction: 'out', track: 'b' } },
  nodes: [track('b', [0, 0.8, 0], [{ straight: 2 }])],
  ...more,
});
/** A site: a source, belts placed by `use`, joined by `connect`, and a sink after the last. */
const siteOf = (use: Loose[], connect: Loose[], fragments: Loose = { belt: belt() }, more: Loose = {}): Loose => ({
  compose: 1,
  kind: 'site',
  seed: 1,
  fragments,
  nodes: [
    { type: 'source', id: 'src', output: `${use[0]!.id}:b`, rate: 120, load: { length: 0.4, width: 0.3, height: 0.2 } },
    { type: 'sink', id: 'end' },
  ],
  use,
  connect,
  ...more,
});

describe('composeScenario', () => {
  it('a site of three fragment files runs exactly as the same plant written by hand (same seed, same KPIs and counters)', () => {
    const composed = composeScenario(exampleSite(), { load });
    expect(validateScenario(composed)).toEqual([]);
    const hand = read('test/fixtures/compose/packing-line-by-hand.json');
    const a = run(composed);
    const b = run(hand);
    expect(a.kpis).toEqual(b.kpis);
    expect(a.metrics).toEqual(b.metrics);
    // Loads went all the way through, so the comparison is not of two empty runs.
    expect(a.kpis[1]![1]).toBeGreaterThan(200);
    expect(a.kpis[0]![1]).toBeGreaterThan(0.5);
    // Same site, same scenario: composing is deterministic.
    expect(composeScenario(exampleSite(), { load })).toEqual(composed);
  }, 60_000);

  it('namespaces ids and rewrites references, failures, KPIs, demand and equipment notes', () => {
    const frag: Loose = {
      compose: 1,
      kind: 'fragment',
      ports: { in: { direction: 'in', track: 'feed' } },
      nodes: [
        track('feed', [0, 0.8, 0], [{ straight: 2 }], { exits: ['ws.source'] }),
        { type: 'workstation', id: 'ws', position: [3, 0.8, 0], sourceOutput: 'away', orderOutput: 'away' },
        { type: 'aisle', id: 'aisle', position: [0, 0, 5], output: 'feed', fill: { count: 5, load: { dest: 'away' } } },
        { type: 'station', id: 'st', position: [9, 0.8, 0], processTime: 5, output: 'away' },
        { type: 'sink', id: 'away' },
      ],
      demand: [{ type: 'orders', id: 'o', rate: 60, skus: { count: 10 }, release: { from: ['aisle'], to: ['st'] } }],
      failures: [{ target: 'aisle/lift/0', at: 10, duration: 5 }, { target: 'st', at: 20, duration: 5 }],
      kpis: [
        { name: 'Away', count: 'away.consumed' },
        { name: 'Orders', count: 'orders.completed' },
        { name: 'Lift', utilisation: 'aisle/lift/0' },
      ],
      equipment: [{ node: 'st', id: 'rec', version: '1', digest: 'x' }],
    };
    const s = composeScenario({ compose: 1, kind: 'site', fragments: { f: frag }, use: [{ id: 'p', fragment: 'f' }] }) as Loose;
    expect(s.nodes.map((n: Loose) => n.id)).toEqual(['p:feed', 'p:ws', 'p:aisle', 'p:st', 'p:away']);
    expect(s.nodes[0].exits).toEqual(['p:ws.source']);
    expect(s.nodes[1].sourceOutput).toBe('p:away');
    expect(s.nodes[2].output).toBe('p:feed');
    expect(s.nodes[2].fill.load.dest).toBe('p:away');
    expect(s.demand).toEqual([{ type: 'orders', id: 'p:o', rate: 60, skus: { count: 10 }, release: { from: ['p:aisle'], to: ['p:st'] } }]);
    expect(s.failures.map((f: Loose) => f.target)).toEqual(['p:aisle/lift/0', 'p:st']);
    expect(s.kpis).toEqual([
      { name: 'p: Away', count: 'p:away.consumed' },
      { name: 'p: Orders', count: 'orders.completed' },
      { name: 'p: Lift', utilisation: 'p:aisle/lift/0' },
    ]);
    expect(s.equipment[0].node).toBe('p:st');
    expect(validateScenario(s)).toEqual([]);
  });

  it('moves positions, paths, headings, yaws and offsets by the placement, and leaves values in a node\'s own frame', () => {
    const n: Loose = {
      type: 'fleet',
      id: 'f',
      waypoints: { a: [1, 0, 0], b: [0, 0, 2] },
      pickups: [{ id: 'p', at: 'a', place: [1, 0] }, { id: 'q', at: 'b', queueHeading: 10 }],
      dropoffs: [{ id: 'd', at: 'b', output: 'x', place: [0, 1] }],
    };
    placeNode(n, { at: [10, 1, 20], rotate: 90 });
    expect(n.waypoints).toEqual({ a: [10, 1, 21], b: [8, 1, 20] });
    expect(n.pickups[0].place).toEqual([0, 1]);
    // Without a queue heading loads queue along −x (180°), which turns too.
    expect(n.pickups[0].queueHeading).toBe(270);
    expect(n.pickups[1].queueHeading).toBe(100);
    expect(n.dropoffs[0].place).toEqual([-1, 0]);

    const st: Loose = { type: 'station', id: 's', position: [2, 0.8, 0], operatorAt: [0.5, 1] };
    placeNode(st, { at: [0, 0, 0], rotate: 180 });
    expect(st).toEqual({ type: 'station', id: 's', position: [-2, 0.8, 0], yaw: 180, operatorAt: [0.5, 1] });
    const dock: Loose = { type: 'dock', id: 'd', position: [0, 0, 3], yaw: 30, unloadTo: [2, 0] };
    placeNode(dock, { at: [1, 0, 1], rotate: -90 });
    expect(dock).toEqual({ type: 'dock', id: 'd', position: [4, 0, 1], yaw: -60, unloadTo: [2, 0] });
    const crew: Loose = { type: 'crew', id: 'c', home: [1, 0, 1], walkGraph: { waypoints: { w: [2, 0, 0] }, lanes: [] } };
    placeNode(crew, { at: [0, 0, 0], rotate: 90 });
    expect(crew.home).toEqual([-1, 0, 1]);
    expect(crew.walkGraph.waypoints.w).toEqual([0, 0, 2]);
    const sorter: Loose = { type: 'sorter', id: 'so', path: { start: [0, 1, 0], segments: [{ arc: [2, 360] }] }, inducts: [{ id: 'i', at: 1, place: [0, -1] }], chutes: [] };
    placeNode(sorter, { at: [5, 0, 0], rotate: 90 });
    expect(sorter.path).toEqual({ start: [5, 1, 0], heading: 90, segments: [{ arc: [2, 360] }] });
    expect(sorter.inducts[0].place).toEqual([1, 0]);
    // A shift only: values copied as they are, headings untouched.
    const t: Loose = track('t', [0.1, 0.8, 0.2], [{ to: [1, 0.8, 0.2] }], { path: { start: [0.1, 0.8, 0.2], heading: 33.33333333333333, segments: [{ to: [1, 0.8, 0.2] }] } });
    placeNode(t, { at: [0.2, 0, 0], rotate: 0 });
    expect(t.path).toEqual({ start: [0.3, 0.8, 0.2], heading: 33.33333333333333, segments: [{ to: [1.2, 0.8, 0.2] }] });
  });

  it('turns a path so that its ends are the turned ends, at any angle, with straights, arcs, climbs and points', () => {
    const local = { start: [1, 0.8, -2], heading: 20, segments: [{ straight: 3 }, { arc: [2, -75] }, { climb: [2, 0.5] }, { to: [9, 1.3, 4] }, { arc: [1.5, 130, 0.2] }] };
    for (const rotate of [0, 37, 90, -135, 200, 360 + 45]) {
      const at: [number, number, number] = [12.5, 0.4, -7];
      const n: Loose = track('t', [], [], { path: JSON.parse(JSON.stringify(local)) });
      placeNode(n, { at, rotate });
      const before = pathEnds(local as never);
      const after = pathEnds(n.path);
      const r = (rotate * Math.PI) / 180;
      const turn = (p: number[]) => [p[0]! * Math.cos(r) - p[2]! * Math.sin(r) + at[0], p[1]! + at[1], p[0]! * Math.sin(r) + p[2]! * Math.cos(r) + at[2]];
      for (const [x, y] of [[after.start, turn(before.start)], [after.end, turn(before.end)]] as const) for (let i = 0; i < 3; i++) expect(x[i]).toBeCloseTo(y[i]!, 6);
      const d = (((after.endHeading - before.endHeading - rotate) % 360) + 360) % 360;
      expect(Math.min(d, 360 - d)).toBeCloseTo(0, 6);
    }
  });

  it('places fragments inside fragments: ids nest ("line:a:b") and placements add up', () => {
    // A line is two belts end to end; its ports are its first belt's in and its second belt's out.
    const line = {
      compose: 1,
      kind: 'fragment',
      ports: { in: { direction: 'in', track: 'a:b', position: [0, 0.8, 0], heading: 0 }, out: { direction: 'out', track: 'z:b', position: [4, 0.8, 0], heading: 0 } },
      use: [{ id: 'a', fragment: 'belt' }, { id: 'z', fragment: 'belt', at: [2, 0, 0] }],
      connect: [{ from: 'a.out', to: 'z.in' }],
    };
    const site = siteOf(
      [{ id: 'l1', fragment: 'line', at: [0, 0, 0] }, { id: 'l2', fragment: 'line', at: [4, 0, 0], rotate: 90 }],
      [{ from: 'l1.out', to: 'l2.in' }],
      { belt: belt(), line },
      { tolerance: { angle: 90 } },
    );
    site.nodes[0].output = 'l1:a:b';
    const s = composeScenario(site) as Loose;
    const ids = s.nodes.map((n: Loose) => n.id);
    expect(ids).toEqual(['src', 'end', 'l1:a:b', 'l1:z:b', 'l2:a:b', 'l2:z:b']);
    const at = (id: string) => s.nodes.find((n: Loose) => n.id === id);
    expect(at('l1:a:b').exits).toEqual(['l1:z:b']);
    expect(at('l1:z:b').exits).toEqual(['l2:a:b']);
    // l2 is turned a quarter turn about its origin at [4, 0, 0]: its second belt starts 2 m along +z.
    expect(at('l2:z:b').path).toEqual({ start: [4, 0.8, 2], heading: 90, segments: [{ straight: 2 }] });
    expect(validateScenario(s)).toEqual([]);
  });

  it('joins an out port to an in port within the tolerance, and adds to exits already there', () => {
    const f = belt({ nodes: [track('b', [0, 0.8, 0], [{ straight: 2 }], { exits: [] })] });
    const s = composeScenario(siteOf([{ id: 'x', fragment: 'belt' }, { id: 'y', fragment: 'belt', at: [2.005, 0, 0], rotate: 0.5 }], [{ from: 'x.out', to: 'y.in' }], { belt: f })) as Loose;
    expect(s.nodes[2].exits).toEqual(['y:b']);
    expect(s.nodes[3].exits).toEqual([]);
  });

  it('checks the schema file is the one generated, and names the site and fragment shapes', () => {
    expect(JSON.parse(readFileSync(new URL('../schema/compose-v1.json', import.meta.url), 'utf8'))).toEqual(composeJsonSchema);
    expect((composeJsonSchema.oneOf as Loose[]).map((x) => x.title)).toEqual(['site', 'fragment']);
  });
});

describe('composeScenario errors', () => {
  const paths = (site: Loose, options = {}) => problems(site, options).map((i) => `${i.path}: ${i.message}`);

  it('an unknown fragment, with the close name', () => {
    expect(paths(siteOf([{ id: 'x', fragment: 'blet' }], []))).toEqual(['use[0].fragment: unknown fragment "blet" (did you mean "belt"?); the site has "belt"']);
  });

  it('a gap or an angle between joined ports beyond the tolerance', () => {
    const gap = paths(siteOf([{ id: 'x', fragment: 'belt' }, { id: 'y', fragment: 'belt', at: [2.5, 0, 0] }], [{ from: 'x.out', to: 'y.in' }]));
    expect(gap).toEqual(['connect[0]: port mismatch: "x.out" ends at [2, 0.8, 0] heading 0°, "y.in" starts at [2.5, 0.8, 0] heading 0°: a gap of 0.5 m (tolerance 0.01 m)']);
    const angle = paths(siteOf([{ id: 'x', fragment: 'belt' }, { id: 'y', fragment: 'belt', at: [2, 0, 0], rotate: 30 }], [{ from: 'x.out', to: 'y.in' }]));
    expect(angle).toEqual(['connect[0]: port mismatch: "x.out" ends at [2, 0.8, 0] heading 0°, "y.in" starts at [2, 0.8, 0] heading 30°: an angle of 30° (tolerance 1°)']);
    // A wider tolerance lets the same join through.
    expect(() => composeScenario(siteOf([{ id: 'x', fragment: 'belt' }, { id: 'y', fragment: 'belt', at: [2, 0, 0], rotate: 30 }], [{ from: 'x.out', to: 'y.in' }], undefined, { tolerance: { angle: 45 } }))).not.toThrow();
  });

  it('a declared port position or heading that is not where the track ends', () => {
    const f = belt({ ports: { in: { direction: 'in', track: 'b', heading: 180 }, out: { direction: 'out', track: 'b', position: [3, 0.8, 0] } } });
    expect(paths(siteOf([{ id: 'x', fragment: 'belt' }], [], { belt: f }))).toEqual([
      'fragments.belt.ports.in.heading: port mismatch: the track heads 0° at its start, 180° from 180° (tolerance 1°)',
      'fragments.belt.ports.out.position: port mismatch: the track ends at [2, 0.8, 0], 1 m from [3, 0.8, 0] (tolerance 0.01 m)',
    ]);
  });

  it('unknown ports, instances, wrong directions and ports that are not tracks', () => {
    const site = siteOf([{ id: 'x', fragment: 'belt' }, { id: 'y', fragment: 'belt', at: [2, 0, 0] }], [
      { from: 'x.outt', to: 'y.in' },
      { from: 'q.out', to: 'y.in' },
      { from: 'x.in', to: 'y.out' },
    ]);
    expect(paths(site)).toEqual([
      'connect[0].from: "x" (fragment "belt") has no port "outt" (did you mean "out"?); its ports: in, out',
      'connect[1].from: no placed fragment "q" here (did you mean "x"?); "use" has "x", "y"',
      'connect[2].from: "x.in" is an in port; "from" must be an out port',
      'connect[2].to: "y.out" is an out port; "to" must be an in port',
    ]);
    const f = belt({ ports: { in: { direction: 'in', track: 'snk' }, out: { direction: 'out', track: 'bb' } }, nodes: [...belt().nodes, { type: 'sink', id: 'snk' }] });
    expect(paths(siteOf([{ id: 'x', fragment: 'belt' }], [], { belt: f }))).toEqual([
      'fragments.belt.ports.in.track: "snk" is a sink; a port is the end of a track',
      'fragments.belt.ports.out.track: fragment "belt" has no node "bb" (did you mean "b"?)',
    ]);
  });

  it('id collisions: two placed fragments with one id, a fragment id that is a node id, a node id twice, a ":" in an id', () => {
    expect(paths(siteOf([{ id: 'x', fragment: 'belt' }, { id: 'x', fragment: 'belt' }], []))).toEqual(['use[1].id: "x" is already the id of use[0]; each placed fragment needs its own id']);
    expect(paths(siteOf([{ id: 'src', fragment: 'belt' }], []))).toEqual(['use[0].id: "src" is also the id of nodes[0].id; a placed fragment\'s id must differ from the node ids beside it']);
    const twice = belt({ nodes: [track('b', [0, 0.8, 0], [{ straight: 2 }]), { type: 'sink', id: 'b' }] });
    expect(paths(siteOf([{ id: 'x', fragment: 'belt' }], [], { belt: twice }))).toEqual(['fragments.belt.nodes[1].id: duplicate id "b" (also nodes[0].id)']);
    const colon = belt({ nodes: [track('b', [0, 0.8, 0], [{ straight: 2 }]), { type: 'sink', id: 'a:b' }] });
    expect(paths(siteOf([{ id: 'x', fragment: 'belt' }], [], { belt: colon }))).toEqual(['fragments.belt.nodes[1].id: must not contain ":": it separates a placed fragment\'s id from the ids inside it']);
    // A site node can't take a composed id: ":" is refused in the site too.
    const site = siteOf([{ id: 'x', fragment: 'belt' }], []);
    site.nodes.push({ type: 'sink', id: 'x:b' });
    expect(paths(site)).toEqual(['nodes[2].id: must not contain ":": it separates a placed fragment\'s id from the ids inside it']);
    // A KPI name the site and a fragment both end up with is found by the scenario validator.
    const named = siteOf([{ id: 'x', fragment: 'belt' }], [], { belt: belt({ kpis: [{ name: 'Busy', count: 'b.out' }] }) }, { kpis: [{ name: 'x: Busy', count: 'end.consumed' }] });
    expect(paths(named)).toEqual(['composed scenario: kpis[1].name: duplicate KPI name "x: Busy" (also kpis[0])']);
  });

  it('fragments that use each other in a loop, and one that uses itself', () => {
    const a = belt({ use: [{ id: 'in', fragment: 'b' }] });
    const b = belt({ use: [{ id: 'in', fragment: 'a' }] });
    expect(paths(siteOf([{ id: 'x', fragment: 'a' }], [], { a, b }))).toEqual(['fragments.b.use[0].fragment: fragments use each other in a loop: a → b → a']);
    expect(paths(siteOf([{ id: 'x', fragment: 'a' }], [], { a: belt({ use: [{ id: 'me', fragment: 'a' }] }) }))).toEqual(['fragments.a.use[0].fragment: fragments use each other in a loop: a → a']);
  });

  it('too deep, too many placed fragments, too many nodes, too many fragments', () => {
    // 17 fragments, each placing the next.
    const deep: Loose = {};
    for (let i = 0; i <= COMPOSE_LIMITS.maxDepth; i++) deep[`f${i}`] = belt(i < COMPOSE_LIMITS.maxDepth ? { use: [{ id: 'n', fragment: `f${i + 1}` }] } : {});
    const d = paths(siteOf([{ id: 'x', fragment: 'f0' }], [], deep));
    expect(d).toHaveLength(1);
    expect(d[0]).toMatch(/^fragments\.f15\.use\[0\]\.fragment: fragments are nested more than 16 deep \(COMPOSE_LIMITS\.maxDepth\): f0 → f1 → .* → f16$/);
    // Each fragment places the next twice: 2^14 placements, stopped at the limit rather than expanded.
    const wide: Loose = {};
    for (let i = 0; i < 14; i++) wide[`w${i}`] = belt(i < 13 ? { use: [{ id: 'l', fragment: `w${i + 1}` }, { id: 'r', fragment: `w${i + 1}` }] } : {});
    const t0 = Date.now();
    const w = paths(siteOf([{ id: 'x', fragment: 'w0' }, { id: 'y', fragment: 'w0' }], [], wide));
    expect(w).toHaveLength(1);
    expect(w[0]).toMatch(/: the site places more than 10000 fragments in all \(COMPOSE_LIMITS\.maxInstances\)$/);
    expect(Date.now() - t0).toBeLessThan(10_000);
    // 100 copies of a fragment of 1,001 nodes.
    const many = { compose: 1, kind: 'fragment', nodes: Array.from({ length: 1001 }, (_, i) => ({ type: 'sink', id: `s${i}` })) };
    const holder = { compose: 1, kind: 'fragment', use: Array.from({ length: 100 }, (_, i) => ({ id: `m${i}`, fragment: 'many' })) };
    const n = paths(siteOf([{ id: 'x', fragment: 'belt' }, { id: 'h', fragment: 'holder' }], [], { belt: belt(), many, holder }));
    expect(n).toEqual(['fragments.holder.use[99]: the composed scenario would have more than 100000 nodes (COMPOSE_LIMITS.maxNodes)']);
    const lots = Object.fromEntries(Array.from({ length: COMPOSE_LIMITS.maxFragments + 1 }, (_, i) => [`f${i}`, belt()]));
    expect(paths(siteOf([{ id: 'x', fragment: 'f0' }], [], lots))).toEqual(['$.fragments: has 1001 fragments; at most 1000 (COMPOSE_LIMITS.maxFragments)']);
  });

  it('a fragment that names a node it does not have', () => {
    const f = belt({ nodes: [track('b', [0, 0.8, 0], [{ straight: 2 }], { exits: ['nowhere'] })], failures: [{ target: 'bb', at: 1 }] });
    expect(paths(siteOf([{ id: 'x', fragment: 'belt' }], [], { belt: f }))).toEqual([
      'fragments.belt.nodes[0].exits[0]: unknown node "nowhere" in fragment "belt"; a fragment names only its own nodes, and reaches others through its ports',
      'fragments.belt.failures[0].target: unknown node "bb" in fragment "belt" (did you mean "b"?); a fragment names only its own nodes, and reaches others through its ports',
    ]);
  });

  it('fragment files: one not given a reader, one that can\'t be read', () => {
    const site = siteOf([{ id: 'x', fragment: 'belt' }], [], { belt: 'belt.json' });
    expect(paths(site)).toEqual(['fragments.belt: is a file ("belt.json"); give options.load to read it, or put the fragment in the site']);
    expect(
      paths(site, {
        load: () => {
          throw new Error('no such file');
        },
      }),
    ).toEqual(['fragments.belt: could not read "belt.json": no such file']);
    expect(paths(site, { load: () => ({ compose: 1, kind: 'site' }) })).toEqual(['fragments.belt.kind: must be "fragment": a site cannot be placed in a site']);
  });

  it('a composed scenario that is not valid is refused, with the fragment each node came from', () => {
    const f = belt({ nodes: [...belt().nodes, { type: 'station', id: 'st', position: [0, 0, 0] }] });
    expect(paths(siteOf([{ id: 'x', fragment: 'belt' }], [], { belt: f }))).toEqual(['composed scenario: nodes[3].processTime: is required (seconds per load) (from fragments.belt.nodes[1])']);
  });

  it('checks the shape of a compose file', () => {
    expect(validateComposeFile([])).toEqual([{ path: '$', message: 'a compose file must be a JSON object, not a list' }]);
    expect(validateComposeFile({ version: 1, nodes: [] }).map((i) => i.path)).toEqual(['$.compose', '$.kind']);
    const issues = validateComposeFile({
      compose: 1,
      kind: 'site',
      fragmnets: {},
      use: [{ id: 'a b', fragment: '', at: [0, 0], rotate: '90', size: 2 }],
      connect: [{ from: 'a', to: 'b.in.x' }],
      tolerance: { gap: -1, angel: 2 },
    });
    expect(issues.map((i) => `${i.path}: ${i.message}`)).toEqual([
      '$.fragmnets: unknown field for a site (did you mean "fragments"?)',
      'use[0].size: unknown field (expected id, fragment, at, rotate)',
      'use[0].id: must be a name of letters, digits, "_" and "-" (it becomes the prefix of the fragment\'s ids), not "a b"',
      'use[0].fragment: must be the name of a fragment in the site\'s "fragments"',
      'use[0].at: must be [x, y, z] in metres, each within ±100000',
      'use[0].rotate: must be degrees (a number)',
      'connect[0].from: must be "<instance>.<port>", like "infeed.out", not "a"',
      'connect[0].to: must be "<instance>.<port>", like "infeed.out", not "b.in.x"',
      'tolerance.angel: unknown field (did you mean "angle"?) (expected gap, angle)',
      'tolerance.gap: must be metres from 0 to 10',
    ]);
    expect(validateComposeFile({ compose: 1, kind: 'fragment', ports: { p: { direction: 'up', track: 1 } } }).map((i) => i.path)).toEqual(['ports.p.direction', 'ports.p.track']);
    expect(problems({ compose: 1, kind: 'fragment' })).toEqual([{ path: '$.kind', message: 'must be "site" to compose: a fragment is placed in a site' }]);
  });
});

describe('a node of the whole site, named from a fragment as "/id"', () => {
  const belt = (id: string, x0: number, x1: number, extra: Loose = {}) => ({ type: 'track', id, path: { start: [x0, 0.8, 0], segments: [{ to: [x1, 0.8, 0] }] }, speed: 1, ...extra });
  const site = (): Loose => ({
    compose: 1,
    kind: 'site',
    fragments: {
      feed: { compose: 1, kind: 'fragment', ports: { out: { direction: 'out', track: 'belt' } }, nodes: [{ type: 'source', id: 'in', output: 'belt', rate: 60, load: { dest: '/end:done' } }, belt('belt', 0, 2)] },
      end: { compose: 1, kind: 'fragment', ports: { in: { direction: 'in', track: 'belt' } }, nodes: [belt('belt', 2, 4, { exits: ['done'] }), { type: 'sink', id: 'done' }] },
    },
    use: [{ id: 'feed', fragment: 'feed' }, { id: 'end', fragment: 'end' }],
    connect: [{ from: 'feed.out', to: 'end.in' }],
  });
  const messages = (s: Loose) => problems(s).map((i) => `${i.path}: ${i.message}`);

  it('becomes the plain id in a destination, a list of destinations and an order release', () => {
    const scenario = composeScenario(site()) as Loose;
    expect(scenario.nodes.find((n: Loose) => n.id === 'feed:in').load.dest).toBe('end:done');
    expect(validateScenario(scenario)).toEqual([]);
    const list = site();
    list.fragments.feed.nodes[0].load.dest = ['/end:done', '/end:belt', 'belt'];
    expect((composeScenario(list) as Loose).nodes[0].load.dest).toEqual(['end:done', 'end:belt', 'feed:belt']);
    const store = {
      compose: 1,
      kind: 'fragment',
      nodes: [{ type: 'aisle', id: 'aisle', position: [0, 0, 0], levels: 2, bays: 4, fill: { share: 0.5, skus: 4 } }],
      demand: [{ type: 'orders', rate: 30, lines: 1, skus: { count: 4 }, release: { from: ['aisle'], to: ['/bench'] } }],
    };
    const withStore: Loose = { compose: 1, kind: 'site', fragments: { store }, use: [{ id: 's', fragment: 'store' }], nodes: [{ type: 'station', id: 'bench', position: [-6, 0.8, 0], processTime: 5 }] };
    expect((composeScenario(withStore) as Loose).demand[0].release).toEqual({ from: ['s:aisle'], to: ['bench'] });
    // Through a fragment that places another: the id is the whole chain.
    const nested = site();
    nested.fragments.outer = { compose: 1, kind: 'fragment', use: [{ id: 'inner', fragment: 'end' }], ports: { in: { direction: 'in', track: 'inner:belt' } } };
    nested.use[1] = { id: 'far', fragment: 'outer' };
    nested.connect = [{ from: 'feed.out', to: 'far.in' }];
    nested.fragments.feed.nodes[0].load.dest = '/far:inner:done';
    expect((composeScenario(nested) as Loose).nodes[0].load.dest).toBe('far:inner:done');
  });

  it('sends no load to a lift level end of the site, "/<id>.L<k>.in": to the lift, "/<id>"', () => {
    const s = site();
    s.nodes = [...(s.nodes ?? []), { type: 'lift', id: 'up', position: [8, 0, 0], levels: [{ height: 0.8 }, { height: 3.8, output: 'top' }] }, { type: 'sink', id: 'top' }];
    s.fragments.feed.nodes[0].load.dest = '/up';
    expect((composeScenario(s) as Loose).nodes.find((n: Loose) => n.load)?.load.dest).toBe('up');
    // The engine routes to nodes: a level's in end is none, so 1.3 composed it and the run ignored it.
    s.fragments.feed.nodes[0].load.dest = '/up.L1.in';
    expect(messages(s)).toEqual(['fragments.feed.nodes[0].load.dest: "/up.L1.in" is a lift level\'s in end, which a load can\'t be sent to: send it to the lift, "/up"']);
    s.fragments.feed.nodes[0].load.dest = '/up.L3.in';
    expect(messages(s)).toEqual(['fragments.feed.nodes[0].load.dest: "/up.L3.in" names a node the composed site does not have (did you mean "/up.L1.in"?)']);
  });

  it('refuses a node the site does not have, with the fragment field it came from', () => {
    const s = site();
    s.fragments.feed.nodes[0].load.dest = '/end:don';
    expect(messages(s)).toEqual(['fragments.feed.nodes[0].load.dest: "/end:don" names a node the composed site does not have (did you mean "/end:done"?)']);
    const d = site();
    d.fragments.end.demand = [{ type: 'orders', rate: 30, lines: 1, skus: { count: 4 }, release: { from: ['/store:aisle'], to: ['/nowhere'] } }];
    expect(messages(d)).toEqual([
      'fragments.end.demand[0].release.from[0]: "/store:aisle" names a node the composed site does not have',
      'fragments.end.demand[0].release.to[0]: "/nowhere" names a node the composed site does not have',
    ]);
    // A fragment by itself in a site still names only what the site has.
    const lone = { compose: 1, kind: 'site', fragments: { feed: site().fragments.feed }, use: [{ id: 'feed', fragment: 'feed' }] };
    expect(messages(lone)).toEqual(['fragments.feed.nodes[0].load.dest: "/end:done" names a node the composed site does not have']);
  });

  it('a route\'s stops are read as `dest` is: its own nodes get the instance in front, "/id" is a node of the site', () => {
    const s = site();
    s.fragments.feed.nodes[0].load = { route: ['bench', ['/end:bench', 'bench'], '/end:done'] };
    s.fragments.feed.nodes.push({ type: 'station', id: 'bench', position: [1, 0.8, 2], processTime: 1, output: 'belt' });
    s.fragments.end.nodes.push({ type: 'station', id: 'bench', position: [3, 0.8, 2], processTime: 1, output: 'belt' });
    const scenario = composeScenario(s) as Loose;
    expect(scenario.nodes.find((n: Loose) => n.id === 'feed:in').load.route).toEqual(['feed:bench', ['end:bench', 'feed:bench'], 'end:done']);
    expect(validateScenario(scenario)).toEqual([]);
    s.fragments.feed.nodes[0].load = { route: ['end:bench', '/end:dne'] };
    const hint = (at: string, id: string) => `fragments.feed.nodes[0].load.${at}: unknown node "${id}" in fragment "feed": a node of the whole site, by its composed id, is written with a "/" first (did you mean "/${id}"?)`;
    expect(messages(s)).toEqual([hint('route[0]', 'end:bench')]);
    s.fragments.feed.nodes[0].load = { route: [['bench', 'end:bench']] };
    expect(messages(s)).toEqual([hint('route[0][1]', 'end:bench')]);
    s.fragments.feed.nodes[0].load = { dest: 'end:done' };
    expect(messages(s)).toEqual([hint('dest', 'end:done')]);
    s.fragments.feed.nodes[0].load = { route: ['bench', '/end:dne'] };
    expect(messages(s)).toEqual(['fragments.feed.nodes[0].load.route[1]: "/end:dne" names a node the composed site does not have (did you mean "/end:done"?)']);
  });

  it('refuses what is not "/" and a composed id', () => {
    for (const bad of ['/', '//end:done', '/end/done', '/end::done', '/:done', '/end:', '/ end:done', '/a b:done']) {
      const s = site();
      s.fragments.feed.nodes[0].load.dest = bad;
      expect(messages(s), bad).toEqual([`fragments.feed.nodes[0].load.dest: "${bad}" must be "/" and a node's id in the composed site, like "/pack:bench": the ids of the placed fragments joined by ":", then the node's id`]);
    }
  });

  it('is read nowhere else: exits, outputs, failures, KPIs and equipment name the fragment\'s own nodes', () => {
    const where = 'starts with "/", which names a node of the whole site: that is read only where a load is sent ("dest", "route"), orders are released ("release.from", "release.to") or lifts share traffic ("liftGroups" members). A fragment reaches other tracks through its ports';
    const exit = site();
    exit.fragments.feed.nodes[1].exits = ['/end:belt'];
    expect(messages(exit)).toEqual([`fragments.feed.nodes[1].exits[0]: "/end:belt" ${where}`]);
    const output = site();
    output.fragments.feed.nodes[0].output = '/end:belt';
    expect(messages(output)).toEqual([`fragments.feed.nodes[0].output: "/end:belt" ${where}`]);
    const station = site();
    station.fragments.end.nodes.push({ type: 'station', id: 'st', position: [9, 0.8, 0], processTime: 1, output: '/feed:belt', crew: '/feed:in' });
    expect(messages(station)).toEqual([`fragments.end.nodes[2].output: "/feed:belt" ${where}`, `fragments.end.nodes[2].crew: "/feed:in" ${where}`]);
    const chute = site();
    chute.fragments.end.nodes.push({ type: 'sorter', id: 'so', path: { start: [0, 0.8, 9], segments: [{ straight: 6 }] }, chutes: [{ at: 2, to: '/end:done' }] });
    expect(messages(chute)).toEqual([`fragments.end.nodes[2].chutes[0].to: "/end:done" ${where}`]);
    const rest = site();
    rest.fragments.feed.failures = [{ target: '/end:belt', mtbf: 100, mttr: 10 }];
    rest.fragments.feed.kpis = [{ name: 'Busy', utilisation: '/end:done' }];
    rest.fragments.feed.equipment = [{ node: '/end:belt', id: 'x', version: '1', digest: 'y' }];
    const found = messages(rest);
    expect(found).toHaveLength(3);
    expect(found.map((m) => m.split(':')[0])).toEqual(['fragments.feed.failures[0].target', 'fragments.feed.kpis[0].utilisation', 'fragments.feed.equipment[0].node']);
  });

  it('leaves the example site and the fragments without it exactly as they were', () => {
    // Written by the build before "/id" was read (the same call, the same files).
    const before = readFileSync(new URL('./fixtures/compose/site-composed.json', import.meta.url), 'utf8');
    expect(`${JSON.stringify(composeScenario(exampleSite(), { load }), null, 2)}\n`).toBe(before);
  });
});

describe('lift groups in fragments', () => {
  /** The lift-groups cookbook as a fragment: two lifts sharing the traffic down, its group "down" and KPIs. */
  const twoLifts = (more: Loose = {}): Loose => {
    const c = read('docs/cookbook/lift-groups.json');
    return { compose: 1, kind: 'fragment', nodes: c.nodes, kpis: c.kpis, liftGroups: c.liftGroups, ...more };
  };
  const siteWith = (fragments: Loose, use: Loose[], more: Loose = {}): Loose => ({ compose: 1, kind: 'site', seed: 1, duration: 3600, fragments, use, ...more });
  const messages = (s: Loose) => problems(s).map((i) => `${i.path}: ${i.message}`);

  it('come into the site with the instance in front of their ids, members and counters', () => {
    const scenario = composeScenario(siteWith({ lifts: twoLifts() }, [{ id: 'a', fragment: 'lifts' }, { id: 'b', fragment: 'lifts', at: [0, 0, 20] }])) as Loose;
    expect(scenario.liftGroups).toEqual([
      { id: 'a:down', members: ['a:lift-a.L2.in', 'a:lift-b.L2.in'], rule: 'shortestQueue' },
      { id: 'b:down', members: ['b:lift-a.L2.in', 'b:lift-b.L2.in'], rule: 'shortestQueue' },
    ]);
    // A KPI on the group's counters follows the group, as one on a node's does.
    expect(scenario.kpis.filter((k: Loose) => k.name.startsWith('a: '))).toEqual([
      { name: 'a: Shipped', count: 'a:ship.consumed' },
      { name: 'a: Lift a', utilisation: 'a:lift-a' },
      { name: 'a: Lift b', utilisation: 'a:lift-b' },
      { name: 'a: Given to the group', count: 'a:down.assigned' },
      { name: 'a: Wait for the carriage, s', mean: 'a:down.wait' },
    ]);
    expect(validateScenario(scenario)).toEqual([]);
    // Placed inside another fragment: the whole chain.
    const nested = composeScenario(siteWith({ lifts: twoLifts(), hall: { compose: 1, kind: 'fragment', use: [{ id: 'in', fragment: 'lifts' }] } }, [{ id: 'h', fragment: 'hall' }])) as Loose;
    expect(nested.liftGroups).toEqual([{ id: 'h:in:down', members: ['h:in:lift-a.L2.in', 'h:in:lift-b.L2.in'], rule: 'shortestQueue' }]);
    expect(nested.kpis.find((k: Loose) => k.mean)).toEqual({ name: 'h: in: Wait for the carriage, s', mean: 'h:in:down.wait' });
    // A site without groups composes as before: no liftGroups key.
    expect('liftGroups' in (composeScenario(exampleSite(), { load }) as Loose)).toBe(false);
  });

  it('rename a KPI on one member of a group, member and all', () => {
    const kpis = [{ name: 'To b', count: 'down.assigned.lift-b.L2.in' }];
    const scenario = composeScenario(siteWith({ lifts: twoLifts({ kpis }) }, [{ id: 'a', fragment: 'lifts' }])) as Loose;
    expect(scenario.kpis).toEqual([{ name: 'a: To b', count: 'a:down.assigned.a:lift-b.L2.in' }]);
    expect(validateScenario(scenario)).toEqual([]);
    const sim = new Simulation({ seed: 1 });
    buildScenario(sim, scenario as never);
    sim.run(300);
    expect(sim.metrics.count('a:down.assigned.a:lift-b.L2.in')).toBeGreaterThan(0);
  });

  it('share the traffic in the composed run as in the scenario written by hand', () => {
    const shares = (rule: string) => {
      const scenario = composeScenario(siteWith({ lifts: twoLifts() }, [{ id: 'a', fragment: 'lifts' }])) as Loose;
      scenario.liftGroups[0].rule = rule;
      const sim = new Simulation({ seed: 1 });
      buildScenario(sim, scenario as never);
      sim.run(300);
      return { given: sim.metrics.count('a:down.assigned'), toB: sim.metrics.count('a:down.assigned.a:lift-b.L2.in') };
    };
    const shared = shares('shortestQueue');
    expect(shared.given).toBeGreaterThan(0);
    expect(shared.toB).toBeGreaterThan(0);
    expect(shares('nearest').toB).toBe(0);
  });

  it('a fragment\'s member may name an in end of the whole site as "/id"; a site names them by their composed ids', () => {
    const plain = twoLifts();
    delete plain.liftGroups;
    const group = (members: string[]) => ({ compose: 1, kind: 'fragment', liftGroups: [{ id: 'share', members }] });
    const s = siteWith({ lifts: plain, g: group(['/a:lift-a.L2.in', '/a:lift-b.L2.in']) }, [{ id: 'a', fragment: 'lifts' }, { id: 'g', fragment: 'g' }]);
    expect((composeScenario(s) as Loose).liftGroups).toEqual([{ id: 'g:share', members: ['a:lift-a.L2.in', 'a:lift-b.L2.in'] }]);
    // A KPI on one member named site-wide keeps its "/" in the fragment and reads the counter the run records.
    const kpis = { ...group(['/a:lift-a.L2.in', '/a:lift-b.L2.in']), kpis: [{ name: 'To b', count: 'share.assigned./a:lift-b.L2.in' }] };
    const withKpi = composeScenario(siteWith({ lifts: plain, g: kpis }, [{ id: 'a', fragment: 'lifts' }, { id: 'g', fragment: 'g' }])) as Loose;
    expect(withKpi.kpis.filter((k: Loose) => k.name.startsWith('g: '))).toEqual([{ name: 'g: To b', count: 'g:share.assigned.a:lift-b.L2.in' }]);
    const sim = new Simulation({ seed: 1 });
    buildScenario(sim, withKpi as never);
    sim.run(300);
    expect(sim.metrics.count('g:share.assigned.a:lift-b.L2.in')).toBeGreaterThan(0);
    const own = siteWith({ lifts: plain }, [{ id: 'a', fragment: 'lifts' }], { liftGroups: [{ id: 'share', members: ['a:lift-a.L2.in', '/a:lift-b.L2.in'] }] });
    expect((composeScenario(own) as Loose).liftGroups).toEqual([{ id: 'share', members: ['a:lift-a.L2.in', 'a:lift-b.L2.in'] }]);
    // A composed id written without the "/": the hint, as for a route.
    s.fragments.g = group(['a:lift-a.L2.in', '/a:lift-b.L2.in']);
    expect(messages(s)).toEqual(['fragments.g.liftGroups[0].members[0]: unknown node "a:lift-a.L2.in" in fragment "g": a node of the whole site, by its composed id, is written with a "/" first (did you mean "/a:lift-a.L2.in"?)']);
    // A "/id" the site does not have, with the closest it does.
    s.fragments.g = group(['/a:lift-a.L2.in', '/a:lift-b.L2.ni']);
    expect(messages(s)).toEqual(['fragments.g.liftGroups[0].members[1]: "/a:lift-b.L2.ni" names a node the composed site does not have (did you mean "/a:lift-b.L2.in"?)']);
    // A fragment's own member that it does not have.
    const typo = twoLifts();
    typo.liftGroups = [{ id: 'down', members: ['lift-a.L2.in', 'lift-c.L2.in'] }];
    expect(messages(siteWith({ lifts: typo }, [{ id: 'a', fragment: 'lifts' }]))).toEqual([
      'fragments.lifts.liftGroups[0].members[1]: unknown node "lift-c.L2.in" in fragment "lifts" (did you mean "lift-a.L2.in"?); a fragment names only its own nodes, and reaches others through its ports',
    ]);
  });

  it('a group the scenario refuses names the fragment it came from', () => {
    const one = twoLifts({ liftGroups: [{ id: 'down', members: ['lift-a.L2.in'] }] });
    const found = messages(siteWith({ lifts: one }, [{ id: 'a', fragment: 'lifts' }]));
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(/^composed scenario: liftGroups\[0\]\.members: .* \(from fragments\.lifts\.liftGroups\[0\]\)$/);
    // The same fragment placed twice: its group and members are each instance's own, so nothing is in two groups.
    expect(() => composeScenario(siteWith({ lifts: twoLifts() }, [{ id: 'a', fragment: 'lifts' }, { id: 'b', fragment: 'lifts' }]))).not.toThrow();
  });

  it('checks their shape in a compose file, and the schema has them', () => {
    expect(validateComposeFile({ compose: 1, kind: 'fragment', liftGroups: {} }).map((i) => `${i.path}: ${i.message}`)).toEqual(['$.liftGroups: must be a list of { id, members, rule? }']);
    expect(validateComposeFile({ compose: 1, kind: 'fragment', liftGroups: [3, { id: 'a:b', members: 'x' }] }).map((i) => `${i.path}: ${i.message}`)).toEqual([
      'liftGroups[0]: must be { id, members, rule? }',
      'liftGroups[1].id: must not contain ":": it separates a placed fragment\'s id from the ids inside it',
      'liftGroups[1].members: must be a list of in ends, "<lift>.L<k>.in" or "<aisle>.F<k>.in"',
    ]);
    for (const kind of composeJsonSchema.oneOf as Loose[]) expect(kind.properties.liftGroups.$ref).toBe('scenario-v1.json#/properties/liftGroups');
  });
});
