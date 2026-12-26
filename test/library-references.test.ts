// openflow3d/library: `node` parameters (a brick names a node of the site),
// optional parameters, `bind` pointers by node or port id, and `place` joining
// every pair of ports that meets. And what they stand on in openflow3d/compose:
// "/id" where a load is sent or orders are released.
import { describe, expect, it } from 'vitest';
import { ComposeError, composeScenario, type SiteSpec } from '../src/compose/index.js';
import { Simulation, buildScenario, validateScenario } from '../src/core/index.js';
import {
  LibraryError,
  PARAM_TYPES,
  applyPlacement,
  brickWarnings,
  composeBricks,
  instantiateBrick,
  libraryJsonSchema,
  nodeRefIssues,
  place,
  placeAt,
  placedBricks,
  validateBrick,
  type Brick,
  type InstantiatedBrick,
  type PlacedBrick,
} from '../src/library/index.js';

type Loose = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const copy = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const tol = { distance: 0.01, angle: 1 };
const SITE: SiteSpec = { compose: 1, kind: 'site' };
const belt = (id: string, x0: number, x1: number, z = 0, extra: Loose = {}) => ({ type: 'track', id, path: { start: [x0, 0.8, z], segments: [{ to: [x1, 0.8, z] }] }, speed: 1, ...extra });
const flow = (id: string, kind: 'flow-in' | 'flow-out', x: number, track: string, z = 0, heading = 0) => ({ id, kind, key: 'belt', position: [x, 0.8, z] as [number, number, number], heading, tolerance: tol, track });

/** An invented infeed whose loads may be bound for a node of the site. */
const source = (): Brick => ({
  id: 'source',
  version: '1.0.0',
  title: 'Infeed',
  params: { type: 'object', properties: { rate: { type: 'number', default: 240, minimum: 1, maximum: 3600 }, dest: { type: 'node', title: 'Send loads to', optional: true } } },
  fragment: { compose: 1, kind: 'fragment', nodes: [{ type: 'source', id: 'arrivals', output: 'belt', rate: 240, load: { dest: 'anywhere' } }, belt('belt', 0, 2)] } as never,
  bind: [
    { node: 'arrivals', pointer: '/rate', param: 'rate' },
    { node: 'arrivals', pointer: '/load/dest', param: 'dest' },
  ],
  ports: [flow('out', 'flow-out', 2, 'belt')],
  models: [],
});

const sink = (): Brick => ({
  id: 'sink',
  version: '1.0.0',
  title: 'Outfeed',
  params: { type: 'object', properties: {} },
  fragment: { compose: 1, kind: 'fragment', nodes: [belt('belt', 0, 2, 0, { exits: ['end'] }), { type: 'sink', id: 'end', position: [2.6, 0.8, 0] }], kpis: [{ name: 'Out', count: 'end.consumed' }] } as never,
  ports: [flow('in', 'flow-in', 0, 'belt')],
  models: [],
});

/** A divert: straight on, or off to the side at 45°. */
const divert = (): Brick => ({
  id: 'divert',
  version: '1.0.0',
  title: 'Divert',
  params: { type: 'object', properties: {} },
  fragment: {
    compose: 1,
    kind: 'fragment',
    nodes: [belt('main', 0, 2, 0, { exits: ['on', 'side'] }), belt('on', 2, 4), { type: 'track', id: 'side', path: { start: [2, 0.8, 0], heading: 45, segments: [{ straight: 2 }] }, speed: 1 }],
  } as never,
  ports: [flow('in', 'flow-in', 0, 'main'), flow('out', 'flow-out', 4, 'on'), flow('side', 'flow-out', 2 + Math.SQRT2, 'side', Math.SQRT2, 45)],
  models: [],
});

/** A station with two lines through it, 0.8 m apart. */
const twoLines = (): Brick => ({
  id: 'two-lines',
  version: '1.0.0',
  title: 'Two lines',
  params: { type: 'object', properties: {} },
  fragment: { compose: 1, kind: 'fragment', nodes: [belt('left', 0, 3, -0.4), belt('right', 0, 3, 0.4)] } as never,
  ports: [flow('left-in', 'flow-in', 0, 'left', -0.4), flow('right-in', 'flow-in', 0, 'right', 0.4), flow('left-out', 'flow-out', 3, 'left', -0.4), flow('right-out', 'flow-out', 3, 'right', 0.4)],
  models: [],
});

const messages = (f: () => unknown): string[] => {
  try {
    f();
  } catch (e) {
    if (e instanceof LibraryError || e instanceof ComposeError) return e.issues.map((i) => `${i.path}: ${i.message}`);
    throw e;
  }
  throw new Error('nothing was thrown');
};
const issuesOf = (b: unknown) => validateBrick(b).map((i) => `${i.path}: ${i.message}`);

/** A site of an infeed, a divert and a sink on each of its two lines. */
function plant(dest?: string) {
  const bricks = { infeed: instantiateBrick(source(), dest === undefined ? {} : { dest }), split: instantiateBrick(divert()), ahead: instantiateBrick(sink()), aside: instantiateBrick(sink()) };
  const first: PlacedBrick = { instance: 'infeed', brick: bricks.infeed, at: [0, 0, 0], rotate: 0 };
  let site = applyPlacement(SITE, placeAt(first, first));
  const split = place(first, 'out', { instance: 'split', brick: bricks.split }, 'in');
  site = applyPlacement(site, split);
  const at: PlacedBrick = { instance: 'split', brick: bricks.split, ...split.transform };
  site = applyPlacement(site, place(at, 'out', { instance: 'ahead', brick: bricks.ahead }, 'in'));
  site = applyPlacement(site, place(at, 'side', { instance: 'aside', brick: bricks.aside }, 'in'));
  return { site, bricks: Object.values(bricks) as InstantiatedBrick[] };
}

function run(scenario: Loose, seed = 4, duration = 1200) {
  const sim = new Simulation({ seed });
  const built = buildScenario(sim, scenario as never);
  sim.run(duration);
  return JSON.stringify({ kpis: built.kpis.map((k) => [k.name, k.value(sim)]), metrics: sim.metrics.snapshot() });
}

describe('compose: a node of the whole site', () => {
  const fragments = {
    feed: { compose: 1, kind: 'fragment', ports: { out: { direction: 'out', track: 'belt' } }, nodes: [{ type: 'source', id: 'in', output: 'belt', rate: 60, load: { dest: '/end:done' } }, belt('belt', 0, 2)] },
    end: { compose: 1, kind: 'fragment', ports: { in: { direction: 'in', track: 'belt' } }, nodes: [belt('belt', 2, 4, 0, { exits: ['done'] }), { type: 'sink', id: 'done' }] },
  };
  const site = (): Loose => ({ compose: 1, kind: 'site', fragments: copy(fragments), use: [{ id: 'feed', fragment: 'feed' }, { id: 'end', fragment: 'end' }], connect: [{ from: 'feed.out', to: 'end.in' }] });

  it('"/id" in a destination becomes the plain id of the composed scenario', () => {
    const scenario = composeScenario(site()) as Loose;
    expect(scenario.nodes.find((n: Loose) => n.id === 'feed:in').load.dest).toBe('end:done');
    expect(validateScenario(scenario)).toEqual([]);
  });

  it('works in a list of destinations and in an order release', () => {
    const s = site();
    s.fragments.feed.nodes[0].load.dest = ['/end:done', '/end:belt'];
    expect((composeScenario(s) as Loose).nodes[0].load.dest).toEqual(['end:done', 'end:belt']);
    const store = {
      compose: 1,
      kind: 'fragment',
      nodes: [{ type: 'aisle', id: 'aisle', position: [0, 0, 0], levels: 2, bays: 4, fill: { share: 0.5, skus: 4 } }],
      demand: [{ type: 'orders', rate: 30, lines: 1, skus: { count: 4 }, release: { from: ['aisle'], to: ['/bench'] } }],
    };
    const withStore: Loose = { compose: 1, kind: 'site', fragments: { store }, use: [{ id: 's', fragment: 'store' }], nodes: [{ type: 'station', id: 'bench', position: [-6, 0.8, 0], processTime: 5 }] };
    expect((composeScenario(withStore) as Loose).demand[0].release).toEqual({ from: ['s:aisle'], to: ['bench'] });
  });

  it('refuses a node the site does not have, naming the fragment it came from', () => {
    const s = site();
    s.fragments.feed.nodes[0].load.dest = '/end:nowhere';
    expect(messages(() => composeScenario(s))).toEqual(['composed scenario: nodes[0].load.dest: unknown node "end:nowhere" (from fragments.feed.nodes[0])']);
  });

  it('still joins tracks only through ports: "/id" as an exit is refused', () => {
    const s = site();
    s.fragments.feed.nodes[1].exits = ['/end:belt'];
    expect(messages(() => composeScenario(s))[0]).toContain('unknown node "/end:belt" in fragment "feed"');
  });
});

describe('a node parameter', () => {
  it('is a parameter type, in the schema too', () => {
    expect(PARAM_TYPES).toContain('node');
    expect(JSON.stringify(libraryJsonSchema)).toContain('"node"');
    expect(issuesOf(source())).toEqual([]);
    expect(brickWarnings(source())).toEqual([]);
  });

  it('puts "/id" where the brick sends its loads, and lists it in nodeRefs', () => {
    const made = instantiateBrick(source(), { dest: 'pack:bench' });
    expect((made.fragment.nodes![0] as Loose).load).toEqual({ dest: '/pack:bench' });
    expect(made.nodeRefs).toEqual([{ param: 'dest', node: 'pack:bench', path: 'nodes[0].load.dest' }]);
    expect(made.values).toEqual({ rate: 240, dest: 'pack:bench' });
    // Another destination is another fragment of the site.
    expect(instantiateBrick(source(), { dest: 'pack:other' }).fragmentName).not.toBe(made.fragmentName);
    expect(instantiateBrick(source(), { dest: 'pack:bench' })).toEqual(made);
  });

  it('is exempt from the check of the brick alone: the node is not there yet', () => {
    // Composing the fragment alone would refuse "pack:bench"; instantiating does not.
    const made = instantiateBrick(source(), { dest: 'pack:bench' });
    expect(messages(() => composeScenario(applyPlacement(SITE, placeAt({ instance: 'a', brick: made }, { at: [0, 0, 0], rotate: 0 }))))[0]).toContain('unknown node "pack:bench"');
    // The rest of the brick is still checked: a port off its track's end.
    const off = source();
    off.ports[0]!.position = [3, 0.8, 0];
    expect(messages(() => instantiateBrick(off, { dest: 'pack:bench' }))[0]).toContain('ports[0].position: is 1 m from where track "belt" ends');
  });

  it('must be required or optional, and has no default and no enum', () => {
    const b = source() as Loose;
    delete b.params.properties.dest.optional;
    expect(issuesOf(b)).toEqual(['params.properties.dest: a node parameter has no default: put it in "required", or give it "optional": true']);
    b.params.required = ['dest'];
    expect(issuesOf(b)).toEqual([]);
    expect(messages(() => instantiateBrick(b as Brick))).toEqual(['values.dest: is required: the brick needs a value for it']);
    b.params.properties.dest.default = 'pack:bench';
    expect(issuesOf(b)).toEqual(['params.properties.dest.default: a node parameter has no default: a library cannot know the ids of a site']);
    delete b.params.properties.dest.default;
    b.params.properties.dest.enum = ['a', 'b'];
    expect(issuesOf(b)).toEqual(['params.properties.dest.enum: is for numbers and text: a library cannot know the ids of a site']);
  });

  it('takes a node id as its value and nothing else', () => {
    for (const [value, part] of [
      [7, 'must be the id of a node of the site, like "pack:bench", got 7'],
      ['', 'must be the id of a node of the site'],
      ['/pack:bench', 'must be a node\'s id as it is in the composed site, with no "/" in front'],
      [' pack:bench', 'must be a node\'s id as it is in the composed site'],
      ['x'.repeat(201), 'is 201 characters long: the most is 200'],
    ] as const) {
      expect(messages(() => instantiateBrick(source(), { dest: value as never }))[0]).toContain(`values.dest: ${part}`);
    }
  });

  it('goes only where a load is sent or orders are released, through a bind entry', () => {
    const exit = source() as Loose;
    exit.bind[1] = { node: 'belt', pointer: '/exits/0', param: 'dest' };
    exit.fragment.nodes[1].exits = ['x'];
    expect(issuesOf(exit)[0]).toContain('bind[1].pointer: "dest" is a node parameter: it goes only where a load is sent');
    const text = source() as Loose;
    text.fragment.nodes[0].load.dest = '${dest}';
    expect(issuesOf(text)[0]).toBe('fragment.nodes[0].load.dest: ${dest} is a node parameter: it goes in through a "bind" entry, whole, not inside a text');
    const expr = source() as Loose;
    expr.bind[1] = { node: 'arrivals', pointer: '/load/dest', expr: 'dest' };
    expect(issuesOf(expr)[0]).toContain('"dest" is a node: an expression takes numbers');
    // A list of destinations, and an order release.
    const list = source() as Loose;
    list.fragment.nodes[0].load.dest = ['x'];
    list.bind[1] = { node: 'arrivals', pointer: '/load/dest/0', param: 'dest' };
    // Left out, the list would be empty, and the scenario's own check refuses that.
    expect(issuesOf(list)).toEqual(['fragment: composed scenario: nodes[0].load.dest: must list at least one node id (from fragment.nodes[0])']);
    delete list.params.properties.dest.optional;
    list.params.required = ['dest'];
    expect(issuesOf(list)).toEqual([]);
    expect((instantiateBrick(list as Brick, { dest: 'a:b' }).fragment.nodes![0] as Loose).load.dest).toEqual(['/a:b']);
  });
});

describe('nodeRefIssues and composeBricks', () => {
  it('compose a site whose brick names a node of another brick', () => {
    const { site, bricks } = plant('aside:end');
    expect(nodeRefIssues(site, bricks)).toEqual([]);
    const scenario = composeBricks(site, bricks) as Loose;
    expect(scenario.nodes.find((n: Loose) => n.id === 'infeed:arrivals').load.dest).toBe('aside:end');
    expect(validateScenario(scenario)).toEqual([]);
    // A site of bricks is a plain compose site: composeScenario gives the same.
    expect(composeScenario(site)).toEqual(scenario);
  });

  it('name the brick, the parameter and the missing id', () => {
    const { site, bricks } = plant('aside:ends');
    const want = 'use[0]: brick "source", placed as "infeed": parameter "dest" names the node "aside:ends", which the site does not have (did you mean "aside:end"?)';
    expect(nodeRefIssues(site, bricks).map((i) => `${i.path}: ${i.message}`)).toEqual([want]);
    expect(messages(() => composeBricks(site, bricks))).toEqual([want]);
    expect(() => composeBricks(site, bricks)).toThrow(LibraryError);
    // Without the bricks the site still does not compose; the message then names the fragment.
    expect(messages(() => composeScenario(site))[0]).toContain('unknown node "aside:ends"');
  });

  it('refuse a placed brick where a node is meant: it does not say which node', () => {
    const { site, bricks } = plant('aside');
    expect(messages(() => composeBricks(site, bricks))).toEqual(['use[0]: brick "source", placed as "infeed": parameter "dest" names "aside", which is a placed brick, not a node: say which of its nodes ("aside:belt", "aside:end")']);
  });

  it('know the site\'s own nodes, a sorter\'s inducts and a workstation\'s ports', () => {
    const made = instantiateBrick(source(), { dest: 'own' });
    const first = { instance: 'infeed', brick: made, at: [0, 0, 0] as [number, number, number], rotate: 0 };
    const site = { ...applyPlacement(SITE, placeAt(first, first)), nodes: [{ type: 'sink', id: 'own' }, { type: 'workstation', id: 'ws', position: [9, 0.8, 0] }] } as SiteSpec;
    expect(nodeRefIssues(site, [made])).toEqual([]);
    const toPort = instantiateBrick(source(), { dest: 'ws.order' });
    const site2 = { ...applyPlacement(SITE, placeAt({ ...first, brick: toPort }, first)), nodes: (site as Loose).nodes } as SiteSpec;
    expect(nodeRefIssues(site2, [toPort])).toEqual([]);
    expect(() => nodeRefIssues({} as never, [])).toThrow(LibraryError);
  });

  it('send loads by destination at a divert, the same on every run', () => {
    const count = (dest?: string) => {
      const { site, bricks } = plant(dest);
      const scenario = composeBricks(site, bricks);
      const once = run(scenario);
      expect(run(scenario)).toBe(once);
      const { metrics } = JSON.parse(once) as { metrics: Record<string, number> };
      return [metrics['ahead:end.consumed'] ?? 0, metrics['aside:end.consumed'] ?? 0];
    };
    const [ahead, aside] = count();
    expect(ahead).toBeGreaterThan(50);
    expect(aside).toBe(0);
    const [ahead2, aside2] = count('aside:end');
    expect(ahead2).toBe(0);
    expect(aside2).toBeGreaterThan(50);
  }, 60_000);
});

describe('an optional parameter', () => {
  it('left out leaves out the field it would fill', () => {
    const made = instantiateBrick(source());
    expect((made.fragment.nodes![0] as Loose).load).toEqual({});
    expect(made.values).toEqual({ rate: 240 });
    expect(made.nodeRefs).toEqual([]);
  });

  it('works for any type: a bound value, an expression, a text, an entry of a list', () => {
    const b: Loose = {
      id: 'lane',
      version: '1.0.0',
      title: 'Lane',
      params: { type: 'object', properties: { gap: { type: 'number', optional: true, minimum: 0, maximum: 1 }, look: { type: 'string', optional: true, enum: ['roller', 'belt'] }, note: { type: 'string', optional: true } } },
      fragment: { compose: 1, kind: 'fragment', description: 'A lane: ${note}', nodes: [belt('lane', 0, 4, 0, { spacing: 0.05, width: 0.6, style: '${look}' })] },
      bind: [
        { node: 'lane', pointer: '/spacing', param: 'gap' },
        { node: 'lane', pointer: '/width', expr: '0.5 + gap' },
      ],
      ports: [flow('in', 'flow-in', 0, 'lane'), flow('out', 'flow-out', 4, 'lane')],
      models: [],
    };
    expect(issuesOf(b)).toEqual([]);
    const bare = instantiateBrick(b as Brick);
    expect(bare.fragment.nodes![0]).toEqual(belt('lane', 0, 4));
    expect(bare.fragment.description).toBeUndefined();
    const full = instantiateBrick(b as Brick, { gap: 0.2, look: 'belt', note: 'slow' });
    expect(full.fragment.nodes![0]).toEqual(belt('lane', 0, 4, 0, { spacing: 0.2, style: 'belt', width: 0.7 }));
    expect(full.fragment.description).toBe('A lane: slow');
    // An entry of a list: the entries after it move up.
    const two = source() as Loose;
    two.params.properties.other = { type: 'node', optional: true };
    two.fragment.nodes[0].load.dest = ['a', 'b'];
    two.bind = [
      { node: 'arrivals', pointer: '/load/dest/0', param: 'dest' },
      { node: 'arrivals', pointer: '/load/dest/1', param: 'other' },
    ];
    expect((instantiateBrick(two as Brick, { other: 'k:end' }).fragment.nodes![0] as Loose).load.dest).toEqual(['/k:end']);
    expect((instantiateBrick(two as Brick, { dest: 'k:a', other: 'k:end' }).fragment.nodes![0] as Loose).load.dest).toEqual(['/k:a', '/k:end']);
  });

  it('has no default, is not required, and cannot be a port\'s position', () => {
    const b = source() as Loose;
    b.params.properties.rate.optional = true;
    expect(issuesOf(b)).toEqual(['params.properties.rate.default: an optional parameter has no default: with one it would never be left out']);
    delete b.params.properties.rate.default;
    b.params.required = ['rate'];
    expect(issuesOf(b)).toEqual(['params.properties.rate.optional: is true, and the parameter is in "required": it is one or the other']);
    delete b.params.required;
    b.params.properties.rate.optional = 'yes';
    expect(issuesOf(b)[0]).toBe('params.properties.rate.optional: must be true or false, got "yes"');
    b.params.properties.rate.optional = true;
    b.bind.push({ port: 'out', pointer: '/position/0', param: 'rate' });
    expect(issuesOf(b)).toEqual(['bind[2].param: "rate" is optional, and a port\'s position and heading can\'t be left out']);
    b.bind[2] = { port: 'out', pointer: '/heading', expr: 'rate * 0' };
    expect(issuesOf(b)).toEqual(['bind[2].expr: "rate" is optional, and a port\'s position and heading can\'t be left out']);
  });

  it('still lets validateBrick fill the brick in to check it', () => {
    const b = source();
    b.ports[0]!.position = [3, 0.8, 0];
    expect(issuesOf(b)[0]).toContain('ports[0].position: is 1 m from where track "belt" ends');
    // What is left must still be a scenario: a source needs its rate.
    const gone = source() as Loose;
    gone.params.properties.rate = { type: 'number', optional: true };
    expect(issuesOf(gone).join('\n')).toContain('fragment.nodes[0]');
  });
});

describe('a bind entry by node or port id', () => {
  const byId = (): Loose => ({
    ...source(),
    fragment: { compose: 1, kind: 'fragment', nodes: [{ type: 'source', id: 'arrivals', output: 'belt', rate: 240 }, belt('belt', 0, 2)] },
    params: { type: 'object', properties: { length: { type: 'number', default: 2, minimum: 1, maximum: 9 } } },
    bind: [
      { node: 'belt', pointer: '/path/segments/0/to/0', param: 'length' },
      { port: 'out', pointer: '/position/0', param: 'length' },
    ],
  });

  it('starts its pointer at that node or port, wherever it is in the list', () => {
    const b = byId();
    expect(issuesOf(b)).toEqual([]);
    const moved = copy(b);
    moved.fragment.nodes.reverse(); // the belt is now nodes[0]
    for (const brick of [b, moved]) {
      const made = instantiateBrick(brick as Brick, { length: 5 });
      expect((made.fragment.nodes!.find((n) => n.id === 'belt') as Loose).path.segments[0].to).toEqual([5, 0.8, 0]);
      expect(made.ports[0]!.position).toEqual([5, 0.8, 0]);
    }
  });

  it('takes a whole pointer too, when it leads into the same node or port', () => {
    const b = byId();
    b.bind = [
      { node: 'belt', pointer: '/fragment/nodes/1/path/segments/0/to/0', param: 'length' },
      { port: 'out', pointer: '/ports/0/position/0', param: 'length' },
    ];
    expect(issuesOf(b)).toEqual([]);
    expect(instantiateBrick(b as Brick, { length: 5 }).ports[0]!.position).toEqual([5, 0.8, 0]);
  });

  it('refuses an id and an index that disagree', () => {
    const b = byId();
    b.bind[0] = { node: 'belt', pointer: '/fragment/nodes/0/rate', param: 'length' };
    expect(issuesOf(b)).toEqual(['bind[0].pointer: leads into nodes[0], "arrivals", but "node" says "belt", which is nodes[1]']);
    b.bind[0] = { node: 'belt', pointer: '/fragment/name', param: 'length' };
    expect(issuesOf(b)[0]).toContain('bind[0].pointer: starts with "/fragment", so it must be a whole pointer into "/fragment/nodes/<index>" to go with "node": "belt"');
    const p = byId();
    p.ports.push(flow('in', 'flow-in', 0, 'belt'));
    p.bind[1] = { port: 'out', pointer: '/ports/1/position/0', param: 'length' };
    expect(issuesOf(p)).toEqual(['bind[1].pointer: leads into ports[1], "in", but "port" says "out", which is ports[0]']);
  });

  it('refuses an id that is not there, is there twice, or both a node and a port', () => {
    const b = byId();
    b.bind[0].node = 'belts';
    expect(issuesOf(b)).toEqual(['bind[0].pointer: the fragment has no node "belts" (did you mean "belt"?)']);
    b.bind[0].node = 7;
    expect(issuesOf(b)[0]).toContain('"node" must be the id of a node of the fragment, got 7');
    b.bind[0] = { node: 'belt', port: 'out', pointer: '/speed', param: 'length' };
    expect(issuesOf(b)).toEqual(['bind[0]: has both "node" and "port": give one']);
    b.bind[0] = { port: 'exit', pointer: '/position/0', param: 'length' };
    expect(issuesOf(b)).toEqual(['bind[0].pointer: the brick has no port "exit"']);
    // The same value reached by id and by index is still bound twice.
    const twice = byId();
    twice.bind.push({ pointer: '/fragment/nodes/1/path/segments/0/to/0', param: 'length' });
    expect(issuesOf(twice)).toEqual(['bind[2].pointer: leads to the same value as bind[0]']);
  });

  it('must still lead to a value that is there, and to a port\'s position or heading', () => {
    const b = byId();
    b.bind.push({ node: 'belt', pointer: '/spacing', expr: 'length / 20' });
    expect(issuesOf(b)).toEqual(['bind[2].pointer: /fragment/nodes/1/spacing is not there: write a value there for the parameter to replace']);
    b.bind[2] = { port: 'out', pointer: '/title', param: 'length' };
    expect(issuesOf(b)[0]).toContain('may replace only a port\'s position');
  });
});

describe('place with every pair of ports that meets', () => {
  const two = instantiateBrick(twoLines());
  const first: PlacedBrick = { instance: 'a', brick: two, at: [1, 0, 2], rotate: 90 };

  it('joins only the pair asked for without the option', () => {
    const p = place(first, 'left-out', { instance: 'b', brick: two }, 'left-in');
    expect(p.edits.connect).toEqual([{ from: 'a.left', to: 'b.left' }].map((c) => ({ from: `${c.from}-out`, to: `${c.to}-in` })));
    expect(p.joined).toBeUndefined();
  });

  it('joins the other pair too, and says which', () => {
    const plain = place(first, 'left-out', { instance: 'b', brick: two }, 'left-in');
    const p = place(first, 'left-out', { instance: 'b', brick: two }, 'left-in', { meeting: true });
    expect(p.transform).toEqual(plain.transform);
    expect(p.joined).toEqual([
      { a: 'a', portA: 'left-out', portB: 'left-in' },
      { a: 'a', portA: 'right-out', portB: 'right-in' },
    ]);
    expect(p.edits.connect).toEqual([
      { from: 'a.left-out', to: 'b.left-in' },
      { from: 'a.right-out', to: 'b.right-in' },
    ]);
    const site = applyPlacement(applyPlacement(SITE, placeAt(first, first)), p);
    const scenario = composeScenario(site) as Loose;
    expect(scenario.nodes.find((n: Loose) => n.id === 'a:left').exits).toEqual(['b:left']);
    expect(scenario.nodes.find((n: Loose) => n.id === 'a:right').exits).toEqual(['b:right']);
  });

  it('looks at the other placed bricks of a list, and leaves taken ports alone', () => {
    // An infeed already stands where b's right line will start.
    const feed = instantiateBrick(source());
    const b = place(first, 'left-out', { instance: 'b', brick: two }, 'left-in');
    let site = applyPlacement(applyPlacement(SITE, placeAt(first, first)), b);
    const bAt: PlacedBrick = { instance: 'b', brick: two, ...b.transform };
    const feedAt = place(bAt, 'right-in', { instance: 'feed', brick: feed }, 'out');
    site = applyPlacement(SITE, placeAt(first, first));
    site = applyPlacement(site, placeAt({ instance: 'feed', brick: feed }, feedAt.transform));
    const placed = placedBricks(site, [two, feed]);
    const only = place(placed[0]!, 'left-out', { instance: 'b', brick: two }, 'left-in', { meeting: true });
    expect(only.joined).toEqual([
      { a: 'a', portA: 'left-out', portB: 'left-in' },
      { a: 'a', portA: 'right-out', portB: 'right-in' },
    ]);
    // b's right-in is where a's right-out and the infeed's out both end: `a` is looked at first.
    const all = place(placed[0]!, 'left-out', { instance: 'b', brick: two }, 'left-in', { meeting: placed });
    expect(all.joined).toEqual(only.joined);
    const feedFirst = place({ ...placed[0]!, taken: ['right-out'] }, 'left-out', { instance: 'b', brick: two }, 'left-in', { meeting: placed });
    expect(feedFirst.joined).toEqual([
      { a: 'a', portA: 'left-out', portB: 'left-in' },
      { a: 'feed', portA: 'out', portB: 'right-in' },
    ]);
    expect(feedFirst.edits.connect).toEqual([
      { from: 'a.left-out', to: 'b.left-in' },
      { from: 'feed.out', to: 'b.right-in' },
    ]);
    expect(() => place(first, 'left-out', { instance: 'b', brick: two }, 'left-in', { meeting: 'all' as never })).toThrow(LibraryError);
  });
});
