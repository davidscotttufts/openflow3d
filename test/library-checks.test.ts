// openflow3d/library: the checks a brick with node parameters gets alone,
// composeBricks's errors, values that are not what a function takes, bind
// targets, filled-in paths, basis warnings and URLs.
import { describe, expect, it } from 'vitest';
import { ComposeError, type SiteSpec } from '../src/compose/index.js';
import {
  LibraryError,
  applyPlacement,
  brickWarnings,
  composeBricks,
  instantiateBrick,
  isNodeParam,
  libraryWarnings,
  nodeParam,
  nodeRefIssues,
  place,
  placeAt,
  validateBrick,
  validateLibrary,
  type Brick,
  type BrickParam,
  type PlacedBrick,
} from '../src/library/index.js';

type Loose = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const tol = { distance: 0.01, angle: 1 };
const belt = (id: string, x0: number, x1: number, extra: Loose = {}) => ({ type: 'track', id, path: { start: [x0, 0.8, 0], segments: [{ to: [x1, 0.8, 0] }] }, speed: 1, ...extra });
const flow = (id: string, kind: 'flow-in' | 'flow-out', x: number, track: string) => ({ id, kind, key: 'belt', position: [x, 0.8, 0] as [number, number, number], heading: 0, tolerance: tol, track });

/** An infeed that must be told where its loads go. */
const feed = (): Loose => ({
  id: 'feed',
  version: '1.0.0',
  title: 'Infeed',
  params: { type: 'object', properties: { dest: nodeParam({ title: 'Send loads to' }) }, required: ['dest'] },
  fragment: { compose: 1, kind: 'fragment', nodes: [{ type: 'source', id: 'arrivals', output: 'belt', interval: 20, load: { dest: 'x' } }, belt('belt', 0, 2)] },
  bind: [{ node: 'arrivals', pointer: '/load/dest', param: 'dest' }],
  ports: [flow('out', 'flow-out', 2, 'belt')],
  models: [],
});
const bench = (): Loose => ({
  id: 'bench',
  version: '1.0.0',
  title: 'Bench',
  params: { type: 'object', properties: {} },
  fragment: { compose: 1, kind: 'fragment', nodes: [belt('belt', 0, 2, { exits: ['done'] }), { type: 'sink', id: 'done' }] },
  ports: [flow('in', 'flow-in', 0, 'belt')],
  models: [],
});
const library = (bricks: unknown[]) => ({ format: 'openflow3d-library', version: 1, id: 'g', title: 'G', bricks });
const issues = (list: { path: string; message: string }[]) => list.map((i) => `${i.path}: ${i.message}`);
const thrown = (f: () => unknown): string[] => {
  try {
    f();
  } catch (e) {
    if (e instanceof LibraryError || e instanceof ComposeError) return issues(e.issues);
    throw e;
  }
  throw new Error('nothing was thrown');
};

describe('a brick with a required node parameter', () => {
  const BAD = 'fragment: composed scenario: nodes[0].interval: exp must be a non-negative finite number (from fragment.nodes[0])';

  it('gets the scenario checks alone, a sink standing in for the node, with the brick\'s paths', () => {
    const b = feed();
    b.fragment.nodes[0].interval = { exp: -40 };
    expect(issues(validateBrick(b))).toEqual([BAD]);
    expect(issues(validateLibrary(library([b])))).toEqual([`bricks[0].${BAD}`]);
    expect(thrown(() => instantiateBrick(b as Brick, { dest: 'pack:done' }))).toEqual([BAD]);
    // Sound, it is valid, and the value is what the fragment holds.
    const ok = feed();
    expect(validateBrick(ok)).toEqual([]);
    expect((instantiateBrick(ok as Brick, { dest: 'pack:done' }).fragment.nodes![0] as Loose).load.dest).toBe('/pack:done');
  });

  it('is checked where orders are released too: the stand-in is no aisle or station, and that is the site\'s to say', () => {
    const b = feed();
    b.params.properties.to = nodeParam();
    b.params.required.push('to');
    b.fragment.demand = [{ type: 'orders', rate: 30, lines: 1, skus: { count: 4 }, release: { from: ['/x:a'], to: ['y'] } }];
    b.bind.push({ pointer: '/fragment/demand/0/release/to/0', param: 'to' }, { pointer: '/fragment/demand/0/release/from/0', param: 'dest' });
    expect(validateBrick(b)).toEqual([]);
    b.fragment.demand[0].lines = -1;
    expect(issues(validateBrick(b))).toEqual([expect.stringMatching(/^fragment: composed scenario: demand\[0\]\.lines/)]);
  });
});

describe('isNodeParam', () => {
  it('tells a node parameter from the rest, from TypeScript or JSON', () => {
    const p: BrickParam = nodeParam({ optional: true });
    expect(isNodeParam(p)).toBe(true);
    expect(isNodeParam({ type: 'node' })).toBe(true);
    expect(isNodeParam({ type: 'number', default: 1 })).toBe(false);
    for (const x of [undefined, null, 'node', ['node']]) expect(isNodeParam(x)).toBe(false);
  });
});

describe('composeBricks', () => {
  const two = () => {
    const toBench = instantiateBrick(feed() as Brick, { dest: 'pack:gone' });
    const at: PlacedBrick = { instance: 'feed', brick: toBench, at: [0, 0, 0], rotate: 0 };
    const end = instantiateBrick(bench() as Brick);
    const site = applyPlacement(applyPlacement({ compose: 1, kind: 'site' }, placeAt(at, at)), place(at, 'out', { instance: 'pack', brick: end }, 'in'));
    return { site, bricks: [toBench, end] };
  };

  it('reports every other compose error beside a missing node', () => {
    const { site, bricks } = two();
    expect(thrown(() => composeBricks(site, bricks))).toEqual(['use[0]: brick "feed", placed as "feed": parameter "dest" names the node "pack:gone", which the site does not have (did you mean "pack:done"?)']);
    const worse = { ...site, connect: [...site.connect!, { from: 'feed.nowhere', to: 'pack.in' }] } as SiteSpec;
    const found = thrown(() => composeBricks(worse, bricks));
    expect(found[0]).toMatch(/^use\[0\]: brick "feed"/);
    expect(found.slice(1)).toEqual([expect.stringMatching(/^connect\[1\]\.from: .*nowhere/)]);
  });

  it('names a bad list or entry instead of failing with a TypeError', () => {
    const { site } = two();
    expect(thrown(() => nodeRefIssues(site, null as never))).toEqual(['bricks: must be a list of bricks from instantiateBrick, got null']);
    expect(thrown(() => composeBricks({ compose: 1, kind: 'site' }, [null] as never))).toEqual(['bricks[0]: must be a brick from instantiateBrick, got null']);
    expect(thrown(() => nodeRefIssues(site, [{ fragmentName: 'x', id: 'y', nodeRefs: [7] }] as never))).toEqual(['bricks[0]: must be a brick from instantiateBrick, got an object without its fragmentName, id or nodeRefs']);
  });
});

describe('place with meeting', () => {
  it('names an entry that is not a placed brick', () => {
    const b = instantiateBrick(bench() as Brick);
    const a: PlacedBrick = { instance: 'a', brick: instantiateBrick({ ...feed(), params: { type: 'object', properties: { dest: nodeParam({ optional: true }) } } } as unknown as Brick), at: [0, 0, 0], rotate: 0 };
    expect(thrown(() => place(a, 'out', { instance: 'b', brick: b }, 'in', { meeting: [null] as never }))).toEqual(['options.meeting[0]: must be { instance, brick }, with a brick from instantiateBrick']);
    expect(thrown(() => place(a, 'out', { instance: 'b', brick: b }, 'in', { meeting: [{ ...a, instance: 'c', at: null }] as never }))).toEqual(['options.meeting[0].at: must be [x, y, z] in metres, three finite numbers']);
  });
});

describe('a node parameter bound to "dest"', () => {
  it('is refused on a node whose type sends no load from there', () => {
    const b = feed();
    b.fragment.nodes[1].dest = 'x';
    b.bind.push({ node: 'belt', pointer: '/dest', param: 'dest' });
    expect(issues(validateBrick(b))).toContain('bind[1].pointer: "dest" is a node parameter, and track "belt" sends no load from "/dest": it goes only into a load\'s "dest" or "route" (a source\'s "load", a dock\'s "load", an aisle\'s "fill.load", a palletizer\'s "pallet", a depalletizer\'s "case")');
    const order = feed();
    order.fragment.nodes[0].release = { to: ['x'] };
    order.bind.push({ node: 'arrivals', pointer: '/release/to/0', param: 'dest' });
    expect(issues(validateBrick(order))).toContain('bind[1].pointer: "dest" is a node parameter, and source "arrivals" sends no load from "/release/to/0": it goes only into a load\'s "dest" or "route" (a source\'s "load", a dock\'s "load", an aisle\'s "fill.load", a palletizer\'s "pallet", a depalletizer\'s "case")');
  });
});

describe('an optional parameter left out', () => {
  it('that takes a needed field says what the path lacks, not an internal message', () => {
    const b = bench();
    b.params.properties.end = { type: 'string', optional: true };
    b.fragment.nodes[0].path.segments = [{ to: '${end}' }];
    expect(thrown(() => instantiateBrick(b as Brick))).toEqual([
      'fragment.nodes[0].path.segments[0]: must be one of { straight }, { arc: [r, deg] }, { climb: [len, rise] }, { to: [x, y, z] } (with these values)',
      'ports[0].track: the path of track "belt" can\'t be followed',
    ]);
  });
});

describe('brickWarnings', () => {
  it('gives the line for parameters without a basis, as the docs say, not counting node parameters', () => {
    const b = feed();
    b.params.properties.rate = { type: 'number', default: 1, basis: { confidence: 'estimate' } };
    b.params.properties.size = { type: 'number', default: 1 };
    b.bind.push({ node: 'arrivals', pointer: '/interval', param: 'rate' });
    b.fragment.nodes[1].speed = 1;
    b.bind.push({ node: 'belt', pointer: '/speed', param: 'size' });
    const line = 'params: 1 of the 2 parameters have no basis (size): say where their figures come from';
    expect(issues(brickWarnings(b))).toEqual([line]);
    expect(issues(brickWarnings(b, 'bricks[0]'))).toEqual([`bricks[0].${line}`]);
    expect(issues(libraryWarnings(library([b])))).toEqual([`bricks[0].${line}`, 'bricks[0].ports[0].key: no flow-in port in the library has the key "belt": nothing here fits this port']);
  });
});

describe('a basis', () => {
  const withBasis = (basis: Loose) => ({ ...bench(), figures: [{ id: 'f', title: 'F', value: 1, basis: { confidence: 'estimate', ...basis } }] });
  it('refuses a URL with a control or bidirectional character, or a port out of range', () => {
    for (const url of ['https://example.com/a\u0000b', 'https://example.com/‮gpj.exe', 'https://example.com/\u0085', 'https://example.com/⁦x'])
      expect(issues(validateBrick(withBasis({ url }))), JSON.stringify(url)).toEqual(['figures[0].basis.url: must not hold a control character or a bidirectional-text mark']);
    expect(issues(validateBrick(withBasis({ url: 'https://example.com:99999/x' })))).toEqual(['figures[0].basis.url: has port "99999": a port is a number from 1 to 65535']);
    expect(issues(validateBrick(withBasis({ url: 'https://example.com:0/x' })))).toEqual(['figures[0].basis.url: has port "0": a port is a number from 1 to 65535']);
    for (const url of ['https://example.com:8443/x', 'https://example.com/a?b=1#c', 'https://[::1]/x']) expect(validateBrick(withBasis({ url })), url).toEqual([]);
  });

  it('refuses the year 0000', () => {
    expect(issues(validateBrick(withBasis({ date: '0000-01-01' })))).toEqual(['figures[0].basis.date: must be a date YYYY-MM-DD, got "0000-01-01"']);
    expect(validateBrick(withBasis({ date: '0001-01-01' }))).toEqual([]);
  });
});
