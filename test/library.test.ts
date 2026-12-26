import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { BundleTamperedError, BundleUntrustedError, createBundle, generateSigningKeys, publicKeyFile } from '../src/bundle/index.js';
import { composeScenario, validateComposeFile, type SiteSpec } from '../src/compose/index.js';
import { mover } from '../src/compose/transform.js';
import { Simulation, buildScenario, validateScenario } from '../src/core/index.js';
import { distFresh } from './helpers/dist.js';
import {
  BRICK_FIELDS,
  BRICK_FUNCTIONS,
  LIBRARY_BUNDLE_FILE,
  LIBRARY_FIELDS,
  LIBRARY_FORMAT,
  LIBRARY_LIMITS,
  LibraryError,
  PORT_KINDS,
  applyPlacement,
  brickDigest,
  brickWarnings,
  bundleLibrary,
  compatiblePorts,
  findBrick,
  instantiateBrick,
  joinPorts,
  libraryJsonSchema,
  libraryPath,
  libraryUrl,
  libraryWarnings,
  loadLibrary,
  meetingPorts,
  nearestSnap,
  openLibraryBundle,
  place,
  placeAt,
  placedBricks,
  portsFit,
  removeInstance,
  validateBrick,
  validateLibrary,
  type Brick,
  type BrickInstance,
  type InstantiatedBrick,
  type LoadedLibrary,
  type PlacedBrick,
  type Placement,
} from '../src/library/index.js';

const here = (p: string) => fileURLToPath(new URL(`../${p}`, import.meta.url));
const read = (p: string) => readFileSync(here(p), 'utf8');
type Loose = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const copy = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const tol = { distance: 0.01, angle: 1 };

/** An invented brick: a straight belt with a length and a speed. */
const straight = (): Brick => ({
  id: 'straight',
  version: '1.0.0',
  title: 'Straight conveyor',
  params: {
    type: 'object',
    properties: { length: { type: 'number', default: 4, minimum: 0.5, maximum: 30 }, speed: { type: 'number', default: 1, minimum: 0.1, maximum: 3 } },
  },
  fragment: { compose: 1, kind: 'fragment', nodes: [{ type: 'track', id: 'belt', path: { start: [0, 0.8, 0], segments: [{ straight: 4 }] }, speed: 1 }] },
  bind: [
    { pointer: '/fragment/nodes/0/path/segments/0/straight', param: 'length' },
    { pointer: '/fragment/nodes/0/speed', param: 'speed' },
    { pointer: '/ports/1/position/0', param: 'length' },
  ],
  ports: [
    { id: 'in', kind: 'flow-in', key: 'belt-600', position: [0, 0.8, 0], heading: 0, tolerance: tol, track: 'belt' },
    { id: 'out', kind: 'flow-out', key: 'belt-600', position: [4, 0.8, 0], heading: 0, tolerance: tol, track: 'belt' },
  ],
  models: [],
});
/** `straight()` changed by `f`. */
const withBrick = (f: (b: Loose) => void): Loose => {
  const b = straight() as Loose;
  f(b);
  return b;
};
const paths = (b: unknown) => validateBrick(b).map((i) => i.path);
const issuesOf = (f: () => unknown) => {
  try {
    f();
  } catch (e) {
    if (e instanceof LibraryError) return e.issues;
    throw e;
  }
  throw new Error('did not throw');
};
const rejected = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    if (e instanceof LibraryError) return e.issues;
    throw e;
  }
  throw new Error('did not throw');
};
const library = (bricks: unknown[] = [straight()]): Loose => ({ format: LIBRARY_FORMAT, version: 1, id: 'generic', title: 'Generic', bricks });

let cached: Promise<LoadedLibrary> | null = null;
const example = () => (cached ??= loadLibrary('examples/library/library.json', read));
const brickOf = async (id: string, values?: Record<string, number | boolean | string>) => instantiateBrick(findBrick(await example(), id)!, values);

/** KPIs and every counter of a run. */
function run(spec: Loose, duration: number) {
  const sim = new Simulation({ seed: spec.seed, dt: spec.dt, streams: spec.streams });
  const built = buildScenario(sim, spec as never);
  sim.run(duration);
  return { kpis: built.kpis.map((k) => [k.name, k.value(sim)]), metrics: sim.metrics.snapshot(), warnings: [...sim.warnings] };
}

describe('the example library', () => {
  it('loads through read, with every brick valid and nothing to warn about', async () => {
    const lib = await example();
    expect(lib.bricks.map((b) => b.id)).toEqual(['straight', 'curve-left', 'curve-right', 'merge', 'divert', 'work-spur', 'source', 'sink', 'platform']);
    expect(validateLibrary(lib)).toEqual([]);
    expect(libraryWarnings(lib)).toEqual([]);
    for (const b of lib.bricks) {
      expect(validateBrick(b), b.id).toEqual([]);
      expect(validateComposeFile(instantiateBrick(b).fragment), b.id).toEqual([]);
    }
    // The library file itself names its bricks by file.
    const file = JSON.parse(read('examples/library/library.json')) as Loose;
    expect(file.bricks.every((b: unknown) => typeof b === 'string')).toBe(true);
    expect(validateLibrary(file)).toEqual([]);
    expect(readdirSync(here('examples/library/bricks')).sort()).toEqual(file.bricks.map((b: string) => b.slice('bricks/'.length)).sort());
  });

  it('has its schema generated from the source', () => {
    expect(JSON.parse(read('schema/library-v1.json'))).toEqual(copy(libraryJsonSchema));
  });

  it('holds no three.js, no DOM and no file or network call', () => {
    for (const f of readdirSync(here('src/library'))) {
      const text = read(`src/library/${f}`);
      expect(text, f).not.toMatch(/from 'three|from "three|document\.|window\.|node:fs|fetch\(|XMLHttpRequest|\beval\(|new Function/);
    }
  });
});

describe('the built package', () => {
  it.skipIf(!distFresh())('has the entry point, and no page script holds it', async () => {
    const pkg = JSON.parse(read('package.json')) as Loose;
    expect(pkg.exports['./library']).toEqual({ types: './dist/library/index.d.ts', import: './dist/library/index.js' });
    const built = (await import(here('dist/library/index.js'))) as Loose;
    expect(built.LIBRARY_FORMAT).toBe(LIBRARY_FORMAT);
    expect(built.validateBrick(straight())).toEqual([]);
    const scripts = readdirSync(here('dist/standalone')).filter((f) => f.endsWith('.js'));
    expect(scripts.length).toBeGreaterThan(10);
    for (const f of scripts) expect(read(`dist/standalone/${f}`).includes(LIBRARY_FORMAT), f).toBe(false);
  }, 60_000);
});

describe('validateBrick', () => {
  it('takes the sample', () => {
    expect(validateBrick(straight())).toEqual([]);
    expect(brickWarnings(straight())).toEqual([]);
    expect(BRICK_FIELDS).toEqual(['$schema', 'id', 'version', 'title', 'description', 'category', 'tags', 'keywords', 'fragment', 'params', 'bind', 'ports', 'models', 'thumbnail', 'signature']);
    expect(PORT_KINDS).toEqual(['flow-in', 'flow-out', 'mount', 'signal']);
  });

  it('refuses what is not a brick, and names what is missing', () => {
    for (const [bad, word] of [[null, 'null'], [[], 'a list'], ['x', 'string'], [3, 'number'], [undefined, 'undefined']] as const) {
      expect(validateBrick(bad)).toEqual([{ path: '$', message: `a brick must be a JSON object, not ${word}` }]);
    }
    expect(paths({})).toEqual(['id', 'version', 'title', 'params', 'fragment', 'ports', 'models']);
    expect(validateBrick(withBrick((b) => (b.tittle = 'x')))).toEqual([{ path: 'tittle', message: `unknown field (did you mean "title"?). Fields: ${BRICK_FIELDS.join(', ')}` }]);
    // A value of any size is not copied into a message.
    expect(JSON.stringify(validateBrick(withBrick((b) => (b.id = 'X'.repeat(100_000))))).length).toBeLessThan(300);
    expect(JSON.stringify(validateBrick(withBrick((b) => (b['k'.repeat(100_000)] = 1)))).length).toBeLessThan(500);
  });

  it('checks ids, versions and catalogue words', () => {
    expect(paths(withBrick((b) => (b.id = 'Straight')))).toEqual(['id']);
    expect(paths(withBrick((b) => (b.id = '-a')))).toEqual(['id']);
    expect(paths(withBrick((b) => (b.id = '')))).toEqual(['id']);
    for (const v of ['1', '1.0', 'v1.0.0', '01.0.0', '1.0.0-', 1]) expect(paths(withBrick((b) => (b.version = v))), String(v)).toEqual(['version']);
    for (const v of ['0.0.1', '10.20.30', '2.0.0-beta.1']) expect(paths(withBrick((b) => (b.version = v))), v).toEqual([]);
    expect(paths(withBrick((b) => (b.title = '')))).toEqual(['title']);
    expect(paths(withBrick((b) => (b.tags = ['a', 'a', '', 7])))).toEqual(['tags[1]', 'tags[2]', 'tags[3]']);
    expect(paths(withBrick((b) => (b.keywords = 'belt')))).toEqual(['keywords']);
    expect(paths(withBrick((b) => Object.assign(b, { description: 'A belt.', category: 'conveyor', tags: ['a'], keywords: ['b'] })))).toEqual([]);
  });

  it('checks the parameters\' schema', () => {
    const p = (param: unknown, required?: string[]) => validateBrick(withBrick((b) => ((b.params.properties.extra = param), required && (b.params.required = required))));
    expect(p({ type: 'number', default: 1 })).toEqual([]);
    expect(p({ type: 'integer', default: 2, minimum: 0, maximum: 4, title: 'Count', description: 'How many.' })).toEqual([]);
    expect(p({ type: 'boolean', default: false })).toEqual([]);
    expect(p({ type: 'string', default: 'a', enum: ['a', 'b'], maxLength: 4 })).toEqual([]);
    expect(p({ type: 'number' }, ['extra'])).toEqual([]);
    expect(p({ type: 'number' })).toEqual([{ path: 'params.properties.extra', message: 'needs a "default", or to be in "required", or "optional": true' }]);
    expect(p({ type: 'float', default: 1 }).map((i) => i.path)).toEqual(['params.properties.extra.type']);
    expect(p({ type: 'number', default: '1' })).toEqual([{ path: 'params.properties.extra.default', message: 'must be a number, got "1"' }]);
    expect(p({ type: 'integer', default: 1.5 })).toEqual([{ path: 'params.properties.extra.default', message: 'must be a whole number, got 1.5' }]);
    expect(p({ type: 'number', default: 5, maximum: 4 })).toEqual([{ path: 'params.properties.extra.default', message: 'must be at most 4, got 5' }]);
    expect(p({ type: 'number', default: 1, minimum: 2 })).toEqual([{ path: 'params.properties.extra.default', message: 'must be at least 2, got 1' }]);
    expect(p({ type: 'number', default: 1, minimum: 3, maximum: 2 }).map((i) => i.path)).toEqual(['params.properties.extra.minimum']);
    expect(p({ type: 'string', default: 'c', enum: ['a', 'b'] })).toEqual([{ path: 'params.properties.extra.default', message: 'must be one of "a", "b", got "c"' }]);
    expect(p({ type: 'string', default: 'a', enum: ['a', 'a', 1] }).map((i) => i.path)).toEqual(['params.properties.extra.enum[1]', 'params.properties.extra.enum[2]']);
    expect(p({ type: 'string', default: 'a', enum: [] }).map((i) => i.path)).toEqual(['params.properties.extra.enum']);
    expect(p({ type: 'boolean', default: true, enum: [true] }).map((i) => i.path)).toEqual(['params.properties.extra.enum']);
    expect(p({ type: 'string', default: 'a', minimum: 0 }).map((i) => i.path)).toEqual(['params.properties.extra.minimum']);
    expect(p({ type: 'number', default: 1, maxLength: 3 }).map((i) => i.path)).toEqual(['params.properties.extra.maxLength']);
    expect(p({ type: 'string', default: 'abcd', maxLength: 3 })).toEqual([{ path: 'params.properties.extra.default', message: 'is 4 characters long: the most is 3' }]);
    expect(p({ type: 'number', default: 1, step: 0.1 }).map((i) => i.path)).toEqual(['params.properties.extra.step']);
    expect(p(7).map((i) => i.path)).toEqual(['params.properties.extra']);
    expect(p({ type: 'number', default: 1 }, ['nope']).map((i) => i.path)).toEqual(['params.required[0]']);
    expect(p({ type: 'number', default: 1 }, ['extra', 'extra']).map((i) => i.path)).toEqual(['params.required[1]']);
    // Names an expression can hold, and nothing that reaches a prototype.
    for (const name of ['2x', 'a-b', 'a b', '__proto__', 'constructor', 'min', 'if', '']) {
      const b = straight() as Loose;
      b.params.properties = Object.fromEntries([...Object.entries(b.params.properties), [name, { type: 'number', default: 1 }]]);
      Object.defineProperty(b.params.properties, name, { value: { type: 'number', default: 1 }, enumerable: true, configurable: true, writable: true });
      expect(validateBrick(b).length, name).toBeGreaterThan(0);
    }
    expect(paths(withBrick((b) => (b.params.type = 'array')))).toEqual(['params.type']);
    expect(paths(withBrick((b) => (b.params.additionalProperties = true)))).toEqual(['params.additionalProperties']);
    expect(paths(withBrick((b) => (b.params.additionalProperties = false)))).toEqual([]);
    expect(paths(withBrick((b) => (b.params.oneOf = [])))).toEqual(['params.oneOf']);
    expect(paths(withBrick((b) => (b.params = [])))).toEqual(['params']);
    expect(paths(withBrick((b) => (b.params.properties = [])))).toEqual(['params.properties']);
  });

  it('refuses a number that is not finite, anywhere', () => {
    expect(validateBrick(withBrick((b) => (b.fragment.nodes[0].speed = NaN)))).toEqual([{ path: 'fragment.nodes[0].speed', message: 'must be a finite number, got NaN' }]);
    expect(paths(withBrick((b) => (b.fragment.nodes[0].path.start[1] = Infinity)))).toEqual(['fragment.nodes[0].path.start[1]']);
    expect(paths(withBrick((b) => (b.ports[0].position[2] = -Infinity)))).toEqual(['ports[0].position']);
    expect(paths(withBrick((b) => (b.ports[0].heading = NaN)))).toEqual(['ports[0].heading']);
    expect(paths(withBrick((b) => (b.ports[0].tolerance = { distance: NaN, angle: Infinity })))).toEqual(['ports[0].tolerance.distance', 'ports[0].tolerance.angle']);
    expect(paths(withBrick((b) => (b.params.properties.length.default = NaN)))).toEqual(['params.properties.length.default']);
    expect(paths(withBrick((b) => (b.params.properties.length.maximum = Infinity)))).toEqual(['params.properties.length.maximum']);
    expect(issuesOf(() => instantiateBrick(straight(), { length: NaN }))).toEqual([{ path: 'values.length', message: 'must be a finite number, got NaN' }]);
    expect(issuesOf(() => instantiateBrick(straight(), { length: Infinity }))).toEqual([{ path: 'values.length', message: 'must be a finite number, got Infinity' }]);
  });

  it('checks the fragment', () => {
    expect(paths(withBrick((b) => (b.fragment = 'belt.json')))).toEqual(['fragment']);
    expect(paths(withBrick((b) => (b.fragment.kind = 'site')))).toContain('fragment.kind');
    expect(paths(withBrick((b) => (b.fragment.compose = 2)))).toEqual(['fragment.compose']);
    expect(paths(withBrick((b) => (b.fragment.use = [])))).toEqual(['fragment.use']);
    expect(paths(withBrick((b) => (b.fragment.connect = [])))).toEqual(['fragment.connect']);
    expect(paths(withBrick((b) => (b.fragment.nodse = [])))).toEqual(['fragment.nodse']);
    // What the scenario's own checks say of the nodes, by composing the fragment alone.
    const noExit = validateBrick(withBrick((b) => (b.fragment.nodes[0].exits = ['nope'])));
    expect(noExit.map((i) => i.path)).toEqual(['fragment.nodes[0].exits[0]']);
    expect(noExit[0]!.message).toMatch(/unknown node "nope"/);
    const badSpeed = validateBrick(withBrick((b) => ((b.fragment.nodes[0].speed = -1), (b.bind = b.bind.filter((x: Loose) => x.param !== 'speed')), delete b.params.properties.speed)));
    expect(badSpeed.map((i) => i.path)).toEqual(['fragment']);
    expect(badSpeed[0]!.message).toMatch(/^composed scenario: nodes\[0\]\.speed: .*\(from fragment\.nodes\[0\]\)$/);
    expect(paths(withBrick((b) => b.fragment.nodes.push(copy(b.fragment.nodes[0]))))).toEqual(['fragment.nodes[1].id']);
    // A key JSON may hold that would set a prototype when written to.
    const proto = straight() as Loose;
    proto.fragment.nodes[0] = JSON.parse('{ "type": "track", "id": "belt", "__proto__": { "speed": 9 }, "path": { "start": [0, 0.8, 0], "segments": [{ "straight": 4 }] }, "speed": 1 }');
    expect(validateBrick(proto)).toEqual([{ path: 'fragment.nodes[0]', message: 'may not have a field named "__proto__"' }]);
    // Nested without end (not JSON, but an object in memory may be): an issue, not a stack overflow.
    const loop = straight() as Loose;
    loop.fragment.nodes[0].self = loop.fragment;
    expect(validateBrick(loop)[0]!.message).toMatch(/nested more than 64 deep/);
  });

  it('checks every ${name} and bind entry', () => {
    const b1 = withBrick((b) => (b.fragment.name = 'Belt ${lenght} m'));
    expect(validateBrick(b1)).toEqual([{ path: 'fragment.name', message: '${lenght} names no parameter of the brick (did you mean "length"?) (write "$${" for a plain "${")' }]);
    expect(paths(withBrick((b) => (b.fragment.name = 'costs $${length}')))).toEqual([]);
    // A "${" that is never closed is an error, not a guess; and many of them cost no more than their length.
    expect(validateBrick(withBrick((b) => (b.fragment.name = 'Belt ${length')))).toEqual([{ path: 'fragment.name', message: 'has a "${" at character 6 with no "}" after a name (write "$${" for a plain "${")' }]);
    expect(validateBrick(withBrick((b) => (b.fragment.name = `\${${'x'.repeat(65)}}`)))[0]!.message).toMatch(/with no "}" after a name/);
    expect(validateBrick(withBrick((b) => (b.fragment.name = `\${${'x'.repeat(64)}}`)))[0]!.message).toMatch(/names no parameter/);
    const t0 = performance.now();
    const flood = validateBrick(withBrick((b) => (b.fragment.description = '${'.repeat(400_000))));
    expect(flood).toHaveLength(1);
    expect(flood[0]!.path).toBe('fragment.description');
    expect(validateBrick(withBrick((b) => (b.fragment.description = '$${|'.repeat(200_000))))).toEqual([]);
    expect(performance.now() - t0).toBeLessThan(5000);
    expect(issuesOf(() => instantiateBrick(withBrick((b) => (b.fragment.name = '${length} and ${')) as Brick)).map((i) => i.path)).toEqual(['fragment.name']);
    const bind = (entry: unknown) => validateBrick(withBrick((b) => b.bind.push(entry)));
    expect(bind({ pointer: '/fragment/nodes/0/path/start/0', expr: 'length * 0' })).toEqual([]);
    expect(bind({ pointer: '/fragment/nodes/0/spacing', param: 'length' })).toEqual([{ path: 'bind[3].pointer', message: '/fragment/nodes/0/spacing is not there: write a value there for the parameter to replace' }]);
    expect(bind({ pointer: '/fragment/nodes/4/speed', param: 'length' })).toEqual([{ path: 'bind[3].pointer', message: '/fragment/nodes/4 is not there: the list has 1 entry' }]);
    expect(bind({ pointer: '/fragment/nodes/0/speed', param: 'length' })[0]!.message).toBe('leads to the same value as bind[1]');
    expect(bind({ pointer: '/fragment/nodes/0/path', param: 'length' })[0]!.message).toMatch(/leads to an object or a list/);
    expect(bind({ pointer: 'fragment/name', param: 'length' })[0]!.message).toMatch(/must be a JSON pointer starting with "\/"/);
    expect(bind({ pointer: '/title', param: 'length' })[0]!.message).toBe('must lead into "/fragment" or "/ports"');
    expect(bind({ pointer: '/fragment/kind', param: 'length' })[0]!.message).toBe('may not replace the fragment\'s "kind"');
    expect(bind({ pointer: '/fragment/__proto__/x', param: 'length' })[0]!.message).toBe('may not go through "__proto__"');
    expect(bind({ pointer: '/fragment/constructor/prototype', param: 'length' })[0]!.message).toBe('may not go through "constructor"');
    expect(bind({ pointer: '/fragment/a~2b', param: 'length' })[0]!.message).toMatch(/"~"/);
    expect(bind({ pointer: '/ports/0/key', param: 'length' })[0]!.message).toMatch(/only a port's position/);
    expect(bind({ pointer: '/ports/0/heading', expr: 'length * 0' })).toEqual([]);
    expect(bind({ pointer: '/ports/0/position/3', param: 'length' }).map((i) => i.path)).toEqual(['bind[3].pointer']);
    expect(bind({ pointer: '/fragment/nodes/0/id', param: 'lenght' })).toEqual([{ path: 'bind[3].param', message: '"lenght" is not a parameter of the brick (did you mean "length"?)' }]);
    expect(bind({ pointer: '/fragment/nodes/0/id' }).map((i) => i.path)).toEqual(['bind[3]']);
    expect(bind({ pointer: '/fragment/nodes/0/id', param: 'length', expr: 'length' }).map((i) => i.path)).toEqual(['bind[3]']);
    expect(bind({ pointer: '/fragment/nodes/0/id', param: 'length', value: 3 }).map((i) => i.path)).toEqual(['bind[3].value']);
    expect(bind('x').map((i) => i.path)).toEqual(['bind[3]']);
    expect(paths(withBrick((b) => (b.bind = {})))).toEqual(['bind']);
    // A slash or a tilde in a key, escaped as RFC 6901 says.
    const odd = withBrick((b) => ((b.fragment.nodes[0]['a/b~c'] = 1), b.bind.push({ pointer: '/fragment/nodes/0/a~1b~0c', param: 'speed' })));
    expect(issuesOf(() => instantiateBrick(odd as Brick)).map((i) => i.path)).toEqual(['fragment']); // the pointer led there; the scenario refuses the made-up field
  });

  it('takes arithmetic and nothing else in an expression', () => {
    const expr = (e: unknown) => validateBrick(withBrick((b) => (b.bind[2] = { pointer: '/ports/1/position/0', expr: e })));
    expect(BRICK_FUNCTIONS).toEqual(['min', 'max', 'abs', 'sqrt', 'floor', 'ceil']);
    for (const ok of ['length', 'length * 1', '(length + 0) / 1', 'max(length, 0.5)', 'min(length, 30, 40)', 'abs(-length)', 'sqrt(length ^ 2)', 'floor(length) + (length - floor(length))', '-(-length)']) expect(expr(ok), ok).toEqual([]);
    const message = (e: unknown) => expr(e).map((i) => `${i.path}: ${i.message}`)[0];
    expect(message('lenght')).toBe('bind[2].expr: "lenght" is not a parameter of the brick (did you mean "length"?)');
    expect(message('length > 2')).toMatch(/">" at column 8 is not part of a brick expression/);
    expect(message('if length then 1 else 2')).toMatch(/"if" at column 1 is not part of a brick expression/);
    expect(message('not length')).toMatch(/"not"/);
    expect(message('length and speed')).toMatch(/"and"/);
    expect(message('exp(length)')).toMatch(/"exp" at column 1 is not a function of a brick expression: use min, max, abs, sqrt, floor, ceil/);
    expect(message('pulse(1, 2)')).toMatch(/"pulse"/);
    expect(message('abs(length, 2)')).toMatch(/abs at column 1 takes one value/);
    expect(message('length +')).toMatch(/column 9/);
    expect(message('constructor')).toMatch(/not a parameter/);
    expect(message('time')).toMatch(/not a parameter/);
    expect(message('length; process.exit()')).toMatch(/unexpected character ";"/);
    expect(message('')).toBe('bind[2].expr: must not be empty');
    expect(message(7)).toBe('bind[2].expr: must be text, got number');
    const text = withBrick((b) => ((b.params.properties.label = { type: 'string', default: 'a' }), (b.fragment.name = '${label}'), (b.bind[2] = { pointer: '/ports/1/position/0', expr: 'label' })));
    expect(validateBrick(text)).toEqual([{ path: 'bind[2].expr', message: '"label" is a string: an expression takes numbers' }]);
    expect(validateBrick(withBrick((b) => ((b.params.properties.label = { type: 'string', default: 'a' }), (b.fragment.name = '${label}'), (b.bind[2] = { pointer: '/ports/1/position/0', param: 'label' }))))).toEqual([
      { path: 'bind[2].param', message: 'a port\'s position and heading are numbers; "label" is a string' },
    ]);
    // The result must be a finite number with the values given.
    const divide = withBrick((b) => ((b.params.properties.n = { type: 'number', default: 1 }), (b.bind[2] = { pointer: '/ports/1/position/0', expr: 'length / n' })));
    expect(validateBrick(divide)).toEqual([]);
    expect(issuesOf(() => instantiateBrick(divide as Brick, { n: 0 }))).toEqual([{ path: 'bind[2].expr', message: 'gives Infinity with these values (length = 4, n = 0): it must give a finite number' }]);
  });

  it('checks ports', () => {
    const port = (f: (p: Loose) => void) => validateBrick(withBrick((b) => f(b.ports[0])));
    expect(port((p) => (p.id = 'in port')).map((i) => i.path)).toEqual(['ports[0].id']);
    expect(port((p) => (p.id = 'out'))).toEqual([{ path: 'ports[1].id', message: '"out" is also the id of ports[0]' }]);
    expect(port((p) => (p.kind = 'flow-inn'))[0]).toEqual({ path: 'ports[0].kind', message: 'must be one of flow-in, flow-out, mount, signal (did you mean "flow-in"?), got "flow-inn"' });
    expect(port((p) => (p.key = 'belt 600')).map((i) => i.path)).toEqual(['ports[0].key']);
    expect(port((p) => delete p.key).map((i) => i.path)).toEqual(['ports[0].key']);
    expect(port((p) => (p.position = [0, 0.8])).map((i) => i.path)).toEqual(['ports[0].position']);
    expect(port((p) => (p.heading = '0')).map((i) => i.path)).toEqual(['ports[0].heading']);
    expect(port((p) => delete p.tolerance).map((i) => i.path)).toEqual(['ports[0].tolerance']);
    expect(port((p) => (p.tolerance = { distance: -1, angle: 181 })).map((i) => i.path)).toEqual(['ports[0].tolerance.distance', 'ports[0].tolerance.angle']);
    expect(port((p) => (p.tolerance = { distance: 0.01, angle: 1, gap: 2 })).map((i) => i.path)).toEqual(['ports[0].tolerance.gap']);
    expect(port((p) => (p.colour = 'red')).map((i) => i.path)).toEqual(['ports[0].colour']);
    expect(port((p) => delete p.track)).toEqual([{ path: 'ports[0]', message: 'a flow port needs "track" (a track of the fragment) or "port" (a port of the fragment), so placing can join it' }]);
    expect(port((p) => (p.port = 'in'))).toEqual([{ path: 'ports[0]', message: 'has both "port" and "track": give one' }]);
    expect(port((p) => (p.track = 'blet'))).toEqual([{ path: 'ports[0].track', message: 'the fragment has no node "blet" (did you mean "belt"?)' }]);
    expect(port((p) => (p.kind = 'mount'))).toEqual([{ path: 'ports[0].track', message: 'is for a flow port: a mount port stands for no track' }]);
    expect(paths(withBrick((b) => (b.ports = {})))).toEqual(['ports']);
    expect(paths(withBrick((b) => b.ports.push(null)))).toEqual(['ports[2]']);
    // A port of the fragment, by name.
    const named = withBrick((b) => {
      b.fragment.ports = { entry: { direction: 'in', track: 'belt' } };
      delete b.ports[0].track;
      b.ports[0].port = 'entry';
    });
    expect(validateBrick(named)).toEqual([]);
    expect(instantiateBrick(named as Brick).ports[0]!.port).toBe('entry');
    expect(validateBrick({ ...named, ports: [{ ...named.ports[0], port: 'entr' }, named.ports[1]] })).toEqual([{ path: 'ports[0].port', message: 'the fragment has no port "entr" (did you mean "entry"?)' }]);
    expect(validateBrick({ ...named, ports: [{ ...named.ports[0], kind: 'flow-out' }, named.ports[1]] })[0]).toEqual({
      path: 'ports[0].port',
      message: 'the fragment\'s port "entry" is an in port; a flow-out port needs an out port',
    });
    const clash = withBrick((b) => (b.fragment.ports = { in: { direction: 'in', track: 'belt' } }));
    expect(validateBrick(clash)).toEqual([{ path: 'ports[0].track', message: 'the fragment already has a port "in": name it with "port", or give this port another id' }]);
    // What the fragment's own port says must be right too, or composing would refuse the site later.
    const drift = copy(named);
    drift.fragment.ports.entry.position = [0.5, 0.8, 0];
    drift.fragment.ports.entry.heading = 10;
    expect(paths(drift)).toEqual(['fragment.ports.entry.position', 'fragment.ports.entry.heading']);
  });

  it('checks each flow port against the real end of its track', () => {
    const off = validateBrick(withBrick((b) => (b.ports[1].position = [4, 0.8, 0.5])));
    expect(off).toEqual([{ path: 'ports[1].position', message: 'is 0.5 m from where track "belt" ends, [4, 0.8, 0] (tolerance 0.01 m)' }]);
    expect(validateBrick(withBrick((b) => (b.ports[0].heading = 90)))).toEqual([{ path: 'ports[0].heading', message: 'is 90° from the heading of track "belt" where it starts, 0° (tolerance 1°)' }]);
    // Within the tolerance it passes, and the instance holds the track's own end.
    const near = withBrick((b) => ((b.ports[0].position = [0.004, 0.8, 0.003]), (b.ports[0].heading = 0.5)));
    expect(validateBrick(near)).toEqual([]);
    expect(instantiateBrick(near as Brick).ports[0]).toMatchObject({ position: [0, 0.8, 0], heading: 0, port: 'in' });
    // A port that forgets to follow its parameter is caught when the value is not the default.
    const stuck = withBrick((b) => b.bind.pop());
    expect(validateBrick(stuck)).toEqual([]);
    expect(issuesOf(() => instantiateBrick(stuck as Brick, { length: 6 })).map((i) => i.path)).toEqual(['ports[1].position']);
    expect(paths(withBrick((b) => ((b.fragment.nodes[0].type = 'sink'), delete b.fragment.nodes[0].path, delete b.fragment.nodes[0].speed, (b.bind = []))))).toEqual(['ports[0].track', 'ports[1].track']);
  });

  it('takes models and a thumbnail by reference only', () => {
    const model = (m: unknown) => validateBrick(withBrick((b) => (b.models = [m])));
    expect(model({ path: 'models/belt.glb', node: 'belt', title: 'Belt' })).toEqual([]);
    expect(model({ url: 'https://example.com/models/belt.glb', slot: 'load:tote' })).toEqual([]);
    expect(model({ node: 'belt' })).toEqual([{ path: 'models[0]', message: 'needs a "path" (a file beside the library) or a "url": a model or picture is named, never held' }]);
    expect(model({ path: 'a.glb', url: 'https://example.com/a.glb' })).toEqual([{ path: 'models[0]', message: 'has both "path" and "url": give one' }]);
    expect(model({ path: '../secret/a.glb' })).toEqual([{ path: 'models[0].path', message: 'leaves the library\'s folder ("..")' }]);
    expect(model({ path: '/etc/passwd' }).map((i) => i.path)).toEqual(['models[0].path']);
    expect(model({ path: 'data:model/gltf-binary;base64,AAAA' })).toEqual([{ path: 'models[0].path', message: 'must be a relative path, not a URL (a file kept elsewhere goes in "url")' }]);
    expect(model({ url: 'data:model/gltf-binary;base64,AAAA' })).toEqual([{ path: 'models[0].url', message: 'must start with "https://" or "http://"' }]);
    expect(model({ url: 'https://me:secret@example.com/a.glb' })[0]!.message).not.toMatch(/secret/);
    expect(model({ url: 'file:///models/a.glb' }).map((i) => i.path)).toEqual(['models[0].url']);
    expect(model({ path: 'a.glb', bytes: 'AAAA' }).map((i) => i.path)).toEqual(['models[0].bytes']);
    expect(model({ path: 'a.glb', data: [0, 1, 2] }).map((i) => i.path)).toEqual(['models[0].data']);
    expect(model({ path: 'a.glb', node: 'blet' })).toEqual([{ path: 'models[0].node', message: 'the fragment has no node "blet" (did you mean "belt"?)' }]);
    expect(model({ path: 'a.glb', slot: '' }).map((i) => i.path)).toEqual(['models[0].slot']);
    expect(model('a.glb').map((i) => i.path)).toEqual(['models[0]']);
    expect(paths(withBrick((b) => (b.models = {})))).toEqual(['models']);
    expect(paths(withBrick((b) => (b.thumbnail = { path: 'thumbnails/straight.png' })))).toEqual([]);
    expect(paths(withBrick((b) => (b.thumbnail = { url: 'https://example.com/t.png' })))).toEqual([]);
    expect(paths(withBrick((b) => (b.thumbnail = 'data:image/png;base64,AAAA')))).toEqual(['thumbnail']);
    expect(paths(withBrick((b) => (b.thumbnail = { path: 'C:/t.png' })))).toEqual(['thumbnail.path']);
    expect(paths(withBrick((b) => (b.thumbnail = { path: 't.png', width: 64 })))).toEqual(['thumbnail.width']);
    expect(paths(withBrick((b) => (b.signature = { keyId: '0123456789abcdef', sha256: 'a'.repeat(64) })))).toEqual([]);
    expect(paths(withBrick((b) => (b.signature = { keyId: 'me', sha256: 'x', value: 'y' })))).toEqual(['signature.value', 'signature.keyId', 'signature.sha256']);
  });

  it('keeps warnings out of the errors', () => {
    const odd = withBrick((b) => {
      b.params.properties.unused = { type: 'number', default: 1 };
      b.models = [{ url: 'http://example.com/a.glb' }];
      b.thumbnail = { url: 'http://example.com/a.png' };
    });
    expect(validateBrick(odd)).toEqual([]);
    expect(brickWarnings(odd).map((i) => i.path)).toEqual(['params.properties.unused', 'models[0].url', 'thumbnail.url']);
    expect(brickWarnings(odd, 'bricks[3]').map((i) => i.path)).toEqual(['bricks[3].params.properties.unused', 'bricks[3].models[0].url', 'bricks[3].thumbnail.url']);
    expect(brickWarnings(withBrick((b) => ((b.ports = []), (b.bind = b.bind.slice(0, 2))))).map((i) => i.path)).toEqual(['ports']);
    // Nothing for a brick that is not valid: its errors come first.
    expect(brickWarnings(withBrick((b) => ((b.id = 'X'), (b.ports = []))))).toEqual([]);
  });
});

describe('instantiateBrick', () => {
  it('fills in the defaults, and the values given', () => {
    const a = instantiateBrick(straight());
    expect(a.values).toEqual({ length: 4, speed: 1 });
    expect(a.fragment).toEqual({
      compose: 1,
      kind: 'fragment',
      nodes: [{ type: 'track', id: 'belt', path: { start: [0, 0.8, 0], segments: [{ straight: 4 }] }, speed: 1 }],
      ports: { in: { direction: 'in', track: 'belt' }, out: { direction: 'out', track: 'belt' } },
    });
    const b = instantiateBrick(straight(), { length: 7.5, speed: 0.5 });
    expect(b.values).toEqual({ length: 7.5, speed: 0.5 });
    expect((b.fragment.nodes![0] as Loose).path.segments).toEqual([{ straight: 7.5 }]);
    expect((b.fragment.nodes![0] as Loose).speed).toBe(0.5);
    expect(b.ports.map((p) => [p.id, p.kind, p.position, p.heading, p.port])).toEqual([
      ['in', 'flow-in', [0, 0.8, 0], 0, 'in'],
      ['out', 'flow-out', [7.5, 0.8, 0], 0, 'out'],
    ]);
    expect(validateComposeFile(b.fragment)).toEqual([]);
  });

  it('is deterministic, and leaves the brick alone', () => {
    const deepFreeze = <T>(v: T): T => {
      if (v && typeof v === 'object') Object.values(v).forEach(deepFreeze), Object.freeze(v);
      return v;
    };
    const brick = deepFreeze(straight());
    const before = JSON.stringify(brick);
    const a = instantiateBrick(brick, { length: 6 });
    const b = instantiateBrick(brick, { length: 6 });
    expect(a).toEqual(b);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    expect(JSON.stringify(brick)).toBe(before);
    // Its own objects: changing one instance changes neither the brick nor the other.
    (a.fragment.nodes![0] as Loose).speed = 9;
    expect((b.fragment.nodes![0] as Loose).speed).toBe(1);
    // The fragment's name: the same for the same brick, version and values, whatever order they come in.
    expect(a.fragmentName).toBe(b.fragmentName);
    expect(a.fragmentName).toMatch(/^straight-1-0-0-[0-9a-f]{8}$/);
    expect(instantiateBrick(brick, { speed: 1, length: 6 }).fragmentName).toBe(a.fragmentName);
    expect(instantiateBrick(brick, { length: 6, speed: 1 }).fragmentName).toBe(a.fragmentName);
    expect(instantiateBrick(brick).fragmentName).not.toBe(a.fragmentName);
    expect(instantiateBrick({ ...straight(), version: '1.0.1' }, { length: 6 }).fragmentName).not.toBe(a.fragmentName);
  });

  it('refuses unknown, missing and out-of-range values, with paths', () => {
    const v = (values: unknown) => issuesOf(() => instantiateBrick(straight(), values as never));
    expect(v({ lenght: 5 })).toEqual([{ path: 'values.lenght', message: 'unknown parameter (did you mean "length"?). The brick has: length, speed' }]);
    expect(v({ length: 31 })).toEqual([{ path: 'values.length', message: 'must be at most 30, got 31' }]);
    expect(v({ length: 0.4 })).toEqual([{ path: 'values.length', message: 'must be at least 0.5, got 0.4' }]);
    expect(v({ length: '5' })).toEqual([{ path: 'values.length', message: 'must be a number, got "5"' }]);
    expect(v({ length: null })).toEqual([{ path: 'values.length', message: 'must be a number, got null' }]);
    expect(v({ length: 100, speed: 100, extra: 1 }).map((i) => i.path)).toEqual(['values.extra', 'values.length', 'values.speed']);
    expect(v([5])).toEqual([{ path: 'values', message: 'must be an object of parameter values by name, got a list' }]);
    // A value that is not the object's own is not taken: the default is used.
    expect(instantiateBrick(straight(), Object.create({ length: 99 }) as never).values.length).toBe(4);
    const needy = withBrick((b) => ((b.params.properties.count = { type: 'integer', minimum: 1, maximum: 9 }), (b.params.required = ['count']), (b.fragment.name = '${count} belts'))) as Brick;
    expect(validateBrick(needy)).toEqual([]);
    expect(issuesOf(() => instantiateBrick(needy))).toEqual([{ path: 'values.count', message: 'is required: the brick needs a value for it' }]);
    expect(issuesOf(() => instantiateBrick(needy, { count: 2.5 }))).toEqual([{ path: 'values.count', message: 'must be a whole number, got 2.5' }]);
    expect(instantiateBrick(needy, { count: 3 }).fragment.name).toBe('3 belts');
    // Required even with a default: "required" means a value must be given.
    const both = withBrick((b) => (b.params.required = ['length'])) as Brick;
    expect(issuesOf(() => instantiateBrick(both)).map((i) => i.path)).toEqual(['values.length']);
    expect(instantiateBrick(both, { length: 5 }).values).toEqual({ length: 5, speed: 1 });
    const picky = withBrick((b) => ((b.params.properties.kind = { type: 'string', default: 'tote', enum: ['tote', 'carton'] }), (b.params.properties.on = { type: 'boolean', default: true }), (b.fragment.name = '${kind} ${on}'))) as Brick;
    expect(issuesOf(() => instantiateBrick(picky, { kind: 'pallet' }))).toEqual([{ path: 'values.kind', message: 'must be one of "tote", "carton", got "pallet"' }]);
    expect(issuesOf(() => instantiateBrick(picky, { on: 'yes' }))).toEqual([{ path: 'values.on', message: 'must be true or false, got "yes"' }]);
    expect(instantiateBrick(picky, { kind: 'carton', on: false }).fragment.name).toBe('carton false');
    // A brick that is not valid is refused with its own problems.
    expect(issuesOf(() => instantiateBrick(withBrick((b) => (b.id = 'X')) as Brick)).map((i) => i.path)).toEqual(['id']);
    expect(() => instantiateBrick(null as never)).toThrow(LibraryError);
  });

  it('puts ${name} into texts and whole values where bind says', () => {
    const b = withBrick((x) => {
      x.params.properties.name = { type: 'string', default: 'A' };
      x.params.properties.loud = { type: 'boolean', default: false };
      x.fragment.name = 'Belt ${name}, ${length} m at ${speed} m/s, $${name} stays, ${name}${name}';
      x.fragment.description = 'no placeholders';
      x.fragment.nodes[0].curveSpacing = true;
      x.bind.push({ pointer: '/fragment/nodes/0/curveSpacing', param: 'loud' }, { pointer: '/fragment/description', param: 'name' });
    }) as Brick;
    const i = instantiateBrick(b, { name: 'B${length}', length: 2.5, loud: true });
    // A value is put in as it is: a "${…}" inside it is not filled in again.
    expect(i.fragment.name).toBe('Belt B${length}, 2.5 m at 1 m/s, ${name} stays, B${length}B${length}');
    expect(i.fragment.description).toBe('B${length}');
    expect((i.fragment.nodes![0] as Loose).curveSpacing).toBe(true);
    expect((instantiateBrick(b).fragment.nodes![0] as Loose).curveSpacing).toBe(false);
  });

  it('moves ports with the parameters', async () => {
    const curve = findBrick(await example(), 'curve-left')!;
    const c = instantiateBrick(curve, { radius: 2.5 });
    expect(c.ports[1]).toMatchObject({ id: 'out', position: [2.5, 0.8, -2.5], heading: -90 });
    expect(instantiateBrick(findBrick(await example(), 'curve-right')!, { radius: 0.5 }).ports[1]).toMatchObject({ position: [0.5, 0.8, 0.5], heading: 90 });
    const source = instantiateBrick(findBrick(await example(), 'source')!, { kind: 'carton', rate: 90 });
    expect((source.fragment.nodes![0] as Loose).load.kind).toBe('carton');
    expect((source.fragment.nodes![0] as Loose).rate).toBe(90);
    const merge = instantiateBrick(findBrick(await example(), 'merge')!, { policy: 'first-come' });
    expect((merge.fragment.nodes![2] as Loose).mergePolicy).toBe('first-come');
    // The scenario's checks see the filled-in value: one the brick's enum lets through, they may still refuse.
    const loose = copy(findBrick(await example(), 'merge')!) as Loose;
    loose.params.properties.policy.enum.push('nonsense');
    expect(issuesOf(() => instantiateBrick(loose as Brick, { policy: 'nonsense' })).map((i) => i.path)).toEqual(['fragment']);
  });
});

describe('limits', () => {
  const L = LIBRARY_LIMITS;
  const param = (i: number) => [`p${i}`, { type: 'number', default: 1 }] as const;
  const model = (i: number) => ({ path: `models/m${i}.glb` });
  const portN = (i: number) => ({ id: `m${i}`, kind: 'mount', key: 'frame', position: [0, 0, 0], heading: 0, tolerance: tol });
  /** Each cap: a brick exactly at it (valid) and one over (the path that is refused). */
  const cases: [string, (n: number) => Loose, number, string][] = [
    ['maxNodes', (n) => withBrick((b) => (b.fragment.nodes = [b.fragment.nodes[0], ...Array.from({ length: n - 1 }, (_, i) => ({ type: 'sink', id: `s${i}`, position: [0, 0, i] }))])), L.maxNodes, 'fragment.nodes'],
    ['maxParams', (n) => withBrick((b) => (b.params.properties = { ...b.params.properties, ...Object.fromEntries(Array.from({ length: n - 2 }, (_, i) => param(i))) })), L.maxParams, 'params.properties'],
    ['maxParams (required)', (n) => withBrick((b) => ((b.params.properties = { ...b.params.properties, ...Object.fromEntries(Array.from({ length: n - 2 }, (_, i) => param(i))) }), (b.params.required = Object.keys(b.params.properties)))), L.maxParams, 'params.required'],
    ['maxEnum', (n) => withBrick((b) => (b.params.properties.length.enum = [4, ...Array.from({ length: n - 1 }, (_, i) => 5 + i / 1000)])), L.maxEnum, 'params.properties.length.enum'],
    ['maxBind', (n) => withBrick((b) => ((b.fragment.nodes[0].extra = Array.from({ length: n }, () => 0)), (b.bind = [...b.bind, ...Array.from({ length: n - 3 }, (_, i) => ({ pointer: `/fragment/nodes/0/extra/${i}`, param: 'speed' }))]))), L.maxBind, 'bind'],
    ['maxPorts', (n) => withBrick((b) => b.ports.push(...Array.from({ length: n - 2 }, (_, i) => portN(i)))), L.maxPorts, 'ports'],
    ['maxModels', (n) => withBrick((b) => (b.models = Array.from({ length: n }, (_, i) => model(i)))), L.maxModels, 'models'],
    ['maxTags', (n) => withBrick((b) => (b.tags = Array.from({ length: n }, (_, i) => `t${i}`))), L.maxTags, 'tags'],
    ['maxKeywords', (n) => withBrick((b) => (b.keywords = Array.from({ length: n }, (_, i) => `k${i}`))), L.maxKeywords, 'keywords'],
    ['maxId (brick id)', (n) => withBrick((b) => (b.id = 'a'.repeat(n))), L.maxId, 'id'],
    ['maxId (port id)', (n) => withBrick((b) => b.ports.push({ ...portN(0), id: 'p'.repeat(n) })), L.maxId, 'ports[2].id'],
    ['maxId (port key)', (n) => withBrick((b) => b.ports.push({ ...portN(0), key: 'k'.repeat(n) })), L.maxId, 'ports[2].key'],
    ['maxId (category)', (n) => withBrick((b) => (b.category = 'c'.repeat(n))), L.maxId, 'category'],
    ['maxId (tag)', (n) => withBrick((b) => (b.tags = ['t'.repeat(n)])), L.maxId, 'tags[0]'],
    ['maxId (keyword)', (n) => withBrick((b) => (b.keywords = ['k'.repeat(n)])), L.maxId, 'keywords[0]'],
    ['maxId (parameter name)', (n) => withBrick((b) => (b.params.properties['p'.repeat(n)] = { type: 'number', default: 1 })), L.maxId, `params.properties.${'p'.repeat(60)}…`],
    ['maxId (model slot)', (n) => withBrick((b) => (b.models = [{ path: 'a.glb', slot: 's'.repeat(n) }])), L.maxId, 'models[0].slot'],
    ['maxId (a port\'s fragment port)', (n) => withBrick((b) => ((b.fragment.ports = { ['e'.repeat(n)]: { direction: 'in', track: 'belt' } }), delete b.ports[0].track, (b.ports[0].port = 'e'.repeat(n)))), L.maxId, 'ports[0].port'],
    ['maxVersion', (n) => withBrick((b) => (b.version = `1.0.0-${'a'.repeat(n - 6)}`)), L.maxVersion, 'version'],
    ['maxTitle (brick)', (n) => withBrick((b) => (b.title = 't'.repeat(n))), L.maxTitle, 'title'],
    ['maxTitle (port)', (n) => withBrick((b) => (b.ports[0].title = 't'.repeat(n))), L.maxTitle, 'ports[0].title'],
    ['maxTitle (parameter)', (n) => withBrick((b) => (b.params.properties.length.title = 't'.repeat(n))), L.maxTitle, 'params.properties.length.title'],
    ['maxTitle (model)', (n) => withBrick((b) => (b.models = [{ path: 'a.glb', title: 't'.repeat(n) }])), L.maxTitle, 'models[0].title'],
    ['maxTitle (model node)', (n) => withBrick((b) => ((b.fragment.nodes[0].id = 'n'.repeat(n)), (b.ports[0].track = b.ports[1].track = 'n'.repeat(n)), (b.models = [{ path: 'a.glb', node: 'n'.repeat(n) }]))), L.maxTitle, 'ports[0].track'],
    ['maxText (description)', (n) => withBrick((b) => (b.description = 'd'.repeat(n))), L.maxText, 'description'],
    ['maxText (parameter description)', (n) => withBrick((b) => (b.params.properties.length.description = 'd'.repeat(n))), L.maxText, 'params.properties.length.description'],
    ['maxString (default)', (n) => withBrick((b) => ((b.params.properties.s = { type: 'string', default: 's'.repeat(n) }), (b.fragment.name = '${s}'))), L.maxString, 'params.properties.s.default'],
    ['maxString (enum)', (n) => withBrick((b) => ((b.params.properties.s = { type: 'string', default: 'a', enum: ['a', 's'.repeat(n)] }), (b.fragment.name = '${s}'))), L.maxString, 'params.properties.s.enum[1]'],
    ['maxString (maxLength)', (n) => withBrick((b) => ((b.params.properties.s = { type: 'string', default: 'a', maxLength: n }), (b.fragment.name = '${s}'))), L.maxString, 'params.properties.s.maxLength'],
    ['maxExpr', (n) => withBrick((b) => (b.bind[2] = { pointer: '/ports/1/position/0', expr: `length${' '.repeat(n - 6)}` })), L.maxExpr, 'bind[2].expr'],
    ['maxPointer', (n) => withBrick((b) => ((b.fragment.nodes[0]['k'.repeat(n - 18)] = 1), b.bind.push({ pointer: `/fragment/nodes/0/${'k'.repeat(n - 18)}`, param: 'speed' }))), L.maxPointer, 'bind[3].pointer'],
    ['maxPath (model)', (n) => withBrick((b) => (b.models = [{ path: `${'m'.repeat(n - 4)}.glb` }])), L.maxPath, 'models[0].path'],
    ['maxPath (thumbnail)', (n) => withBrick((b) => (b.thumbnail = { path: `${'t'.repeat(n - 4)}.png` })), L.maxPath, 'thumbnail.path'],
    ['maxUrl (model)', (n) => withBrick((b) => (b.models = [{ url: `https://example.com/${'m'.repeat(n - 20)}` }])), L.maxUrl, 'models[0].url'],
    ['maxUrl ($schema)', (n) => withBrick((b) => (b.$schema = 's'.repeat(n))), L.maxUrl, '$schema'],
  ];

  it.each(cases)('%s: at the limit it is valid, one over is an error', (_name, make, limit, path) => {
    // maxNodes, maxBind and the two made-up fields trip the scenario's own checks of the nodes: only this module's limit is under test here.
    const mine = (b: Loose) => validateBrick(b).filter((i) => !(i.path === 'fragment' && i.message.startsWith('composed scenario:')));
    expect(mine(make(limit))).toEqual([]);
    const over = mine(make(limit + 1));
    expect(over.map((i) => i.path)).toContain(path);
    expect(over.find((i) => i.path === path)!.message).toMatch(/the most|at most|from 0 to/);
  });

  it('caps the size of a fragment, a filled-in text, a port\'s reach and tolerance, and a library', () => {
    const big = (chars: number) => withBrick((b) => (b.fragment.description = 'd'.repeat(chars - JSON.stringify({ ...b.fragment, description: '' }).length)));
    expect(JSON.stringify(big(L.maxFragmentChars).fragment).length).toBe(L.maxFragmentChars);
    expect(validateBrick(big(L.maxFragmentChars))).toEqual([]);
    expect(validateBrick(big(L.maxFragmentChars + 1))).toEqual([{ path: 'fragment', message: `is ${L.maxFragmentChars + 1} characters of JSON: the most is ${L.maxFragmentChars}` }]);
    // A text grown by its parameters: 20 copies of a 1000-character value.
    const grow = withBrick((b) => ((b.params.properties.s = { type: 'string', default: 'a' }), (b.fragment.name = '${s}'.repeat(L.maxText / L.maxString)))) as Brick;
    expect(instantiateBrick(grow, { s: 's'.repeat(L.maxString) }).fragment.name!.length).toBe(L.maxText);
    const grown = withBrick((b) => ((b.params.properties.s = { type: 'string', default: 'a' }), (b.fragment.name = '${s}'.repeat(L.maxText / L.maxString + 1)))) as Brick;
    expect(issuesOf(() => instantiateBrick(grown, { s: 's'.repeat(L.maxString) }))).toEqual([{ path: 'fragment.name', message: `is ${L.maxText + L.maxString} characters long once its parameters are filled in: the most is ${L.maxText}` }]);
    expect(issuesOf(() => instantiateBrick(grow, { s: 's'.repeat(L.maxString + 1) }))).toEqual([{ path: 'values.s', message: `is ${L.maxString + 1} characters long: the most is ${L.maxString}` }]);
    const far = (x: number) => withBrick((b) => b.ports.push({ id: 'm', kind: 'mount', key: 'frame', position: [x, 0, 0], heading: 0, tolerance: tol }));
    expect(validateBrick(far(L.maxExtent))).toEqual([]);
    expect(paths(far(L.maxExtent + 1))).toEqual(['ports[2].position']);
    const wide = (d: number, a: number) => withBrick((b) => b.ports.push({ id: 'm', kind: 'mount', key: 'frame', position: [0, 0, 0], heading: 0, tolerance: { distance: d, angle: a } }));
    expect(validateBrick(wide(L.maxDistance, 180))).toEqual([]);
    expect(paths(wide(L.maxDistance + 0.001, 180.001))).toEqual(['ports[2].tolerance.distance', 'ports[2].tolerance.angle']);
    const many = (n: number) => library(Array.from({ length: n }, (_, i) => `bricks/b${i}.json`));
    expect(validateLibrary(many(L.maxBricks))).toEqual([]);
    expect(validateLibrary(many(L.maxBricks + 1))).toEqual([{ path: 'bricks', message: `has ${L.maxBricks + 1} bricks: the most is ${L.maxBricks}` }]);
    for (const [field, limit] of [['id', L.maxId], ['title', L.maxTitle], ['description', L.maxText], ['$schema', L.maxUrl]] as const) {
      expect(validateLibrary({ ...library(), [field]: 'a'.repeat(limit) }), field).toEqual([]);
      expect(validateLibrary({ ...library(), [field]: 'a'.repeat(limit + 1) }).map((i) => i.path), field).toEqual([field]);
    }
    expect(validateLibrary(library([`${'b'.repeat(L.maxPath - 5)}.json`]))).toEqual([]);
    expect(validateLibrary(library([`${'b'.repeat(L.maxPath - 4)}.json`])).map((i) => i.path)).toEqual(['bricks[0]']);
  });

  it('has the same caps in the schema', () => {
    const s = copy(libraryJsonSchema) as Loose;
    const lib = s.oneOf[0].properties;
    const brick = s.$defs.brick.properties;
    const port = brick.ports.items.properties;
    const par = brick.params.properties.properties.additionalProperties.properties;
    const mod = brick.models.items.properties;
    const got = {
      maxBricks: lib.bricks.maxItems,
      maxNodes: brick.fragment.properties.nodes.maxItems,
      maxParams: [brick.params.properties.properties.maxProperties, brick.params.properties.required.maxItems],
      maxEnum: par.enum.maxItems,
      maxBind: brick.bind.maxItems,
      maxPorts: brick.ports.maxItems,
      maxModels: brick.models.maxItems,
      maxTags: brick.tags.maxItems,
      maxKeywords: brick.keywords.maxItems,
      maxId: [lib.id.maxLength, brick.id.maxLength, port.id.maxLength, port.key.maxLength, port.port.maxLength, brick.category.maxLength, brick.tags.items.maxLength, brick.keywords.items.maxLength, mod.slot.maxLength, brick.params.properties.properties.propertyNames.maxLength, brick.bind.items.properties.param.maxLength],
      maxVersion: brick.version.maxLength,
      maxTitle: [lib.title.maxLength, brick.title.maxLength, port.title.maxLength, port.track.maxLength, par.title.maxLength, mod.title.maxLength, mod.node.maxLength],
      maxText: [lib.description.maxLength, brick.description.maxLength, par.description.maxLength],
      maxString: [par.default.maxLength, par.enum.items.maxLength, par.maxLength.maximum],
      maxExpr: brick.bind.items.properties.expr.maxLength,
      maxPointer: brick.bind.items.properties.pointer.maxLength,
      maxPath: [mod.path.maxLength, brick.thumbnail.properties.path.maxLength, lib.bricks.items.oneOf[0].maxLength],
      maxUrl: [mod.url.maxLength, brick.thumbnail.properties.url.maxLength, lib.$schema.maxLength, brick.$schema.maxLength],
      maxExtent: [port.position.items.maximum, -port.position.items.minimum],
      maxDistance: port.tolerance.properties.distance.maximum,
    };
    for (const [name, value] of Object.entries(got)) for (const v of [value].flat()) expect(v, name).toBe((L as Loose)[name]);
    // Every limit but the fragment's size in characters (a schema can't count those) has its cap in the schema.
    expect(Object.keys(L).filter((k) => !(k in got))).toEqual(['maxFragmentChars']);
    expect(brick.fragment.description).toContain(String(L.maxFragmentChars));
    // Every list and every text in the schema is capped.
    const uncapped: string[] = [];
    const walk = (node: unknown, at: string) => {
      if (!node || typeof node !== 'object') return;
      const n = node as Loose;
      const types = [n.type].flat();
      if (types.includes('array') && n.maxItems === undefined) uncapped.push(at);
      if (types.includes('string') && n.maxLength === undefined && n.pattern === undefined && n.const === undefined && n.enum === undefined) uncapped.push(at);
      for (const [k, v] of Object.entries(n)) walk(v, `${at}/${k}`);
    };
    walk(s, '');
    expect(uncapped).toEqual([]);
  });
});

describe('paths and URLs', () => {
  it('keeps every path relative and inside the folder', () => {
    for (const bad of ['/etc/passwd', '../a.glb', 'a/../../b.glb', 'C:/a.glb', 'a\\b.glb', 'https://example.com/a.glb', 'file:///a', 'data:x,y', 'a//b', 'a/', '.', '', '%2e%2e/a', 'a/..%2f..%2fx.json', '..%2fsecret.json', '%2e%2e%2fsecret.json', 'a%5c..%5cx.json', '%252e%252e/x', '50%.json', 'a/.../b', 'a. /b', ' a', 'a\u0000b', 7, null]) {
      expect(() => libraryPath(bad), JSON.stringify(bad)).toThrow(RangeError);
    }
    expect(libraryPath('./models//x/../belt.glb'.replace('//', '/'))).toBe('models/belt.glb');
    expect(libraryPath('a/b/../c.json')).toBe('a/c.json');
    expect(libraryPath('.hidden/..a/b.c.json')).toBe('.hidden/..a/b.c.json');
  });

  it('takes http and https URLs without credentials', () => {
    for (const bad of ['ftp://example.com/a', 'example.com/a', 'https://', 'https://me@example.com/a', 'https://me:pw@example.com/a', 'https://@example.com/a', 'https://example.com/a b', 'javascript:alert(1)', 'data:text/plain,a', '', 7]) {
      expect(() => libraryUrl(bad), JSON.stringify(bad)).toThrow(RangeError);
    }
    expect(libraryUrl('https://example.com/models/a.glb?v=2#x')).toBe('https://example.com/models/a.glb?v=2#x');
    expect(libraryUrl('http://localhost:8080/a.glb')).toBe('http://localhost:8080/a.glb');
    let message = '';
    try {
      libraryUrl('https://me:hunter2@example.com/a');
    } catch (e) {
      message = String(e);
    }
    expect(message).toMatch(/user name or password/);
    expect(message).not.toMatch(/hunter2/);
  });
});

describe('the placement solver', () => {
  const at = (brick: InstantiatedBrick, instance: string, x = 0, y = 0, z = 0, rotate = 0, taken?: string[]): PlacedBrick => ({ instance, brick, at: [x, y, z], rotate, ...(taken && { taken }) });
  /** A port of a placed brick in the site, by compose's own arithmetic. */
  const inSite = (b: PlacedBrick, id: string) => {
    const p = b.brick.ports.find((x) => x.id === id)!;
    const m = mover({ at: b.at, rotate: b.rotate });
    return { position: m.point(p.position) as number[], heading: (((p.heading + b.rotate) % 360) + 360) % 360 };
  };

  it('pairs ports by key and kind', async () => {
    const s = await brickOf('straight');
    const merge = await brickOf('merge');
    const work = await brickOf('work-spur');
    const platform = await brickOf('platform');
    expect(compatiblePorts(s, s)).toEqual([
      { portA: 'in', portB: 'out' },
      { portA: 'out', portB: 'in' },
    ]);
    expect(compatiblePorts(s, merge)).toEqual([
      { portA: 'in', portB: 'out' },
      { portA: 'out', portB: 'in' },
      { portA: 'out', portB: 'side' },
    ]);
    expect(compatiblePorts(work, platform)).toEqual([{ portA: 'operator', portB: 'station' }]);
    expect(compatiblePorts(platform, s)).toEqual([]);
    expect(compatiblePorts(work, work)).toEqual([
      { portA: 'in', portB: 'out' },
      { portA: 'out', portB: 'in' },
      { portA: 'operator', portB: 'operator' },
      { portA: 'busy', portB: 'busy' },
    ]);
    const p = (kind: string, key = 'k') => ({ id: 'p', kind, key, position: [0, 0, 0], heading: 0, tolerance: tol }) as never;
    const fits = PORT_KINDS.map((a) => PORT_KINDS.filter((b) => portsFit(p(a), p(b))));
    expect(fits).toEqual([['flow-out'], ['flow-in'], ['mount'], ['signal']]);
    expect(portsFit(p('mount', 'a'), p('mount', 'b'))).toBe(false);
  });

  it('places a brick so two flow ports meet, heading the same way', async () => {
    const s = await brickOf('straight', { length: 6 });
    const curve = await brickOf('curve-right', { radius: 1.5 });
    const a = at(s, 'a', 2, 0.1, 3, 90);
    const pl = place(a, 'out', { instance: 'b', brick: curve }, 'in');
    expect(pl.transform).toEqual({ at: [2, 0.1, 9], rotate: 90 });
    expect(pl.edits).toEqual({ fragment: { name: curve.fragmentName, fragment: curve.fragment }, use: { id: 'b', fragment: curve.fragmentName, at: [2, 0.1, 9], rotate: 90 }, connect: [{ from: 'a.out', to: 'b.in' }] });
    const b = at(curve, 'b', ...pl.transform.at, pl.transform.rotate);
    expect(inSite(b, 'in')).toEqual(inSite(a, 'out'));
    // The other way round: the new brick feeds the placed one, so the join runs from it.
    const back = place(a, 'in', { instance: 'c', brick: curve }, 'out');
    expect(back.edits.connect).toEqual([{ from: 'c.out', to: 'a.in' }]);
    const c = at(curve, 'c', ...back.transform.at, back.transform.rotate);
    expect(inSite(c, 'out')).toEqual(inSite(a, 'in'));
    expect(back.transform).toEqual({ at: [0.5, 0.1, 1.5], rotate: 0 });
    // Any angle: the ports meet to a nanometre, and no -0 or 360 comes out.
    for (const rotate of [0, 17.25, 45, 123.4, 180, 270, 359.9, -30, 725]) {
      const base = at(s, 'a', -3.3, 0, 7.7, rotate);
      const t = place(base, 'out', { instance: 'b', brick: curve }, 'in').transform;
      const placed = at(curve, 'b', ...t.at, t.rotate);
      const p = inSite(placed, 'in');
      const q = inSite(base, 'out');
      expect(Math.hypot(p.position[0]! - q.position[0]!, p.position[1]! - q.position[1]!, p.position[2]! - q.position[2]!), String(rotate)).toBeLessThan(2e-9);
      expect(Math.abs(p.heading - q.heading) % 360, String(rotate)).toBeLessThan(1e-6);
      expect(t.rotate).toBeGreaterThanOrEqual(0);
      expect(t.rotate).toBeLessThan(360);
      expect(t.at.some((v) => Object.is(v, -0))).toBe(false);
    }
  });

  it('places mount ports face to face, and refuses what does not fit', async () => {
    const work = await brickOf('work-spur');
    const platform = await brickOf('platform');
    const s = await brickOf('straight');
    const a = at(work, 'w', 8, 0, 4, 90);
    const pl = place(a, 'operator', { instance: 'plat', brick: platform }, 'station');
    expect(pl.transform).toEqual({ at: [7.4, 0, 6.6], rotate: 90 });
    expect(pl.edits.connect).toEqual([]);
    const b = at(platform, 'plat', ...pl.transform.at, pl.transform.rotate);
    expect(inSite(b, 'station').position).toEqual(inSite(a, 'operator').position);
    expect(Math.abs(inSite(b, 'station').heading - inSite(a, 'operator').heading)).toBe(180);
    const why = (f: () => unknown) => issuesOf(f).map((i) => `${i.path}: ${i.message}`);
    expect(why(() => place(a, 'busy', { instance: 'w2', brick: work }, 'busy'))).toEqual(['portA: signal ports place nothing: a signal joins no geometry. Place the brick by a flow or mount port, or with placeAt']);
    expect(joinPorts(a, 'busy', { instance: 'w2', brick: work }, 'busy')).toEqual([]);
    expect(why(() => place(a, 'operator', { instance: 's', brick: s }, 'in'))).toEqual(['portB: the ports do not fit: "work-spur.operator" has key "platform-1200" and "straight.in" has key "belt-600"']);
    expect(why(() => place(a, 'out', { instance: 's', brick: s }, 'out'))).toEqual(['portB: the ports do not fit: a flow-out port and a flow-out port do not pair up (flow-out with flow-in, mount with mount, signal with signal)']);
    expect(why(() => place(a, 'outt', { instance: 's', brick: s }, 'in'))).toEqual(['portA: brick "work-spur" has no port "outt"; its ports: in, out, operator, busy']);
    expect(why(() => place(a, 'out', { instance: 's', brick: s }, 'inn'))).toEqual(['portB: brick "straight" has no port "inn"; its ports: in, out']);
    expect(why(() => place(a, 'out', { instance: 'w', brick: s }, 'in'))).toEqual(['b.instance: "w" is the first brick\'s id too: each placed brick needs its own']);
    expect(why(() => place(a, 'out', { instance: 'a:b', brick: s }, 'in'))[0]).toMatch(/^b\.instance: must be letters, digits/);
    expect(why(() => place({ ...a, at: [0, NaN, 0] }, 'out', { instance: 's', brick: s }, 'in'))).toEqual(['a.at: must be [x, y, z] in metres, three finite numbers']);
    expect(why(() => place({ ...a, rotate: Infinity }, 'out', { instance: 's', brick: s }, 'in'))).toEqual(['a.rotate: must be degrees, a finite number']);
    expect(why(() => placeAt({ instance: 's', brick: s }, { at: [0, 0, Infinity], rotate: 0 }))).toEqual(['transform.at: must be [x, y, z] in metres, three finite numbers']);
    expect(placeAt({ instance: 's', brick: s }, { at: [1, 2, 3], rotate: -90 })).toEqual({
      transform: { at: [1, 2, 3], rotate: 270 },
      edits: { fragment: { name: s.fragmentName, fragment: s.fragment }, use: { id: 's', fragment: s.fragmentName, at: [1, 2, 3], rotate: 270 }, connect: [] },
    });
  });

  it('finds the nearest snap of a dragged brick', async () => {
    const s = await brickOf('straight');
    const curve = await brickOf('curve-left');
    const a = at(s, 'a');
    const far = at(s, 'far', 0, 0, 50);
    // Dragged near a's out end, turned a little: it clicks onto it.
    const snap = nearestSnap([far, a], curve, { at: [4.3, 0, 0.2], rotate: 10 }, 1);
    expect(snap).toEqual({ a, portA: 'out', portB: 'in', distance: expect.closeTo(Math.hypot(0.3, 0.2), 12), transform: { at: [4, 0, 0], rotate: 0 } });
    expect(snap!.a).toBe(a);
    expect(snap!.transform).toEqual(place(a, 'out', { instance: 'x', brick: curve }, 'in').transform);
    // Out of reach, and exactly at the reach.
    expect(nearestSnap([far, a], curve, { at: [4.3, 0, 0.2], rotate: 10 }, 0.3)).toBeNull();
    expect(nearestSnap([a], curve, { at: [4.5, 0, 0], rotate: 0 }, 0.5)!.distance).toBe(0.5);
    expect(nearestSnap([a], curve, { at: [4.5, 0, 0], rotate: 0 }, 0.499)).toBeNull();
    expect(nearestSnap([a], curve, { at: [4, 0, 0], rotate: 0 }, 0)).toMatchObject({ portA: 'out', portB: 'in', distance: 0 });
    expect(nearestSnap([], curve, { at: [0, 0, 0], rotate: 0 }, 5)).toBeNull();
    // The candidate's out port nearer a's in port: it snaps that way round.
    const before = nearestSnap([a], curve, { at: [-1.2, 0, 1.1], rotate: 0 }, 1)!;
    expect(before).toMatchObject({ portA: 'in', portB: 'out' });
    expect(before.transform).toEqual({ at: [-1, 0, -1], rotate: 90 });
    // Height counts: a belt on the floor above is not near.
    expect(nearestSnap([a], curve, { at: [4, 3, 0], rotate: 0 }, 1)).toBeNull();
    // A port already joined is left out.
    expect(nearestSnap([at(s, 'a', 0, 0, 0, 0, ['out'])], curve, { at: [4.3, 0, 0.2], rotate: 0 }, 1)).toBeNull();
    expect(nearestSnap([at(s, 'a', 0, 0, 0, 0, ['in'])], curve, { at: [4.3, 0, 0.2], rotate: 0 }, 1)).toMatchObject({ portA: 'out' });
    // maxAngle: only a snap that turns the brick little.
    expect(nearestSnap([a], curve, { at: [4.3, 0, 0.2], rotate: 10 }, 1, { maxAngle: 15 })).toMatchObject({ portA: 'out' });
    expect(nearestSnap([a], curve, { at: [4.3, 0, 0.2], rotate: 40 }, 1, { maxAngle: 15 })).toBeNull();
    expect(nearestSnap([a], curve, { at: [4.3, 0, 0.2], rotate: 350 }, 1, { maxAngle: 15 })).toMatchObject({ portA: 'out' });
    // Two equally near: the first placed brick wins, whatever else is in the list.
    const twin = at(s, 'twin');
    expect(nearestSnap([a, twin], curve, { at: [4.2, 0, 0], rotate: 0 }, 1)!.a).toBe(a);
    expect(nearestSnap([twin, a], curve, { at: [4.2, 0, 0], rotate: 0 }, 1)!.a).toBe(twin);
    // Signal ports snap nothing, mount ports do.
    const work = await brickOf('work-spur');
    const platform = await brickOf('platform');
    const w = at(work, 'w');
    expect(nearestSnap([w], platform, { at: [2.5, 0, 0.9], rotate: 0 }, 1)).toMatchObject({ portA: 'operator', portB: 'station', transform: { at: [2.6, 0, 0.6], rotate: 0 } });
    const lamp = { ...platform, ports: [{ ...work.ports[3]!, id: 'lamp' }] };
    expect(compatiblePorts(work, lamp)).toEqual([{ portA: 'busy', portB: 'lamp' }]);
    expect(nearestSnap([w], lamp, { at: [2.6, 1.6, 0], rotate: 0 }, 5)).toBeNull();
    // Arguments that are not numbers are refused.
    expect(() => nearestSnap([a], curve, { at: [0, 0, 0], rotate: 0 }, NaN)).toThrow(RangeError);
    expect(() => nearestSnap([a], curve, { at: [0, 0, 0], rotate: 0 }, -1)).toThrow(RangeError);
    expect(() => nearestSnap([a], curve, { at: [0, NaN, 0], rotate: 0 }, 1)).toThrow(RangeError);
    expect(() => nearestSnap([a], curve, { at: [0, 0, 0], rotate: Infinity }, 1)).toThrow(RangeError);
    expect(() => nearestSnap([a], curve, { at: [0, 0, 0], rotate: 0 }, 1, { maxAngle: NaN })).toThrow(RangeError);
  });

  it('snaps among several hundred placed bricks as a search of every pair would, and quickly', async () => {
    const kinds = [await brickOf('straight', { length: 3 }), await brickOf('curve-right'), await brickOf('merge'), await brickOf('divert'), await brickOf('work-spur')];
    // 600 bricks on a 30 × 20 grid, 8 m apart, each turned a quarter turn more than the last.
    const placed: PlacedBrick[] = [];
    for (let i = 0; i < 600; i++) placed.push(at(kinds[i % kinds.length]!, `b${i}`, (i % 30) * 8, 0, Math.floor(i / 30) * 8, (i % 4) * 90, i % 7 === 0 ? ['out'] : undefined));
    const candidate = await brickOf('curve-left');
    /** The same answer the slow way: every pair, through place. */
    const brute = (t: { at: [number, number, number]; rotate: number }, reach: number) => {
      const moved = at(candidate, 'cand', ...t.at, t.rotate);
      let best: { a: PlacedBrick; portA: string; portB: string; distance: number } | null = null;
      for (const a of placed)
        for (const p of a.brick.ports)
          for (const q of candidate.ports) {
            if (p.kind === 'signal' || a.taken?.includes(p.id) || !portsFit(p, q)) continue;
            const pa = inSite(a, p.id).position;
            const pq = inSite(moved, q.id).position;
            const d = Math.hypot(pa[0]! - pq[0]!, pa[1]! - pq[1]!, pa[2]! - pq[2]!);
            if (d <= reach && (!best || d < best.distance)) best = { a, portA: p.id, portB: q.id, distance: d };
          }
      return best;
    };
    // A fixed scatter of pointer positions (no Math.random: the same every run).
    let seed = 12345;
    const next = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff), seed / 0x7fffffff);
    let hits = 0;
    for (let k = 0; k < 300; k++) {
      const t = { at: [next() * 240, 0, next() * 160] as [number, number, number], rotate: Math.floor(next() * 360) };
      const got = nearestSnap(placed, candidate, t, 1.5);
      const want = brute(t, 1.5);
      if (!want) {
        expect(got, String(k)).toBeNull();
        continue;
      }
      hits++;
      expect(got, String(k)).not.toBeNull();
      expect(got!.a.instance).toBe(want.a.instance);
      expect([got!.portA, got!.portB]).toEqual([want.portA, want.portB]);
      expect(got!.distance).toBeCloseTo(want.distance, 6);
      expect(got!.transform).toEqual(place(got!.a, got!.portA, { instance: 'cand', brick: candidate }, got!.portB).transform);
    }
    expect(hits).toBeGreaterThan(20);
    // The same question twice gives the same answer (the remembered port positions change nothing).
    const t = { at: [41, 0, 17] as [number, number, number], rotate: 30 };
    expect(nearestSnap(placed, candidate, t, 3)).toEqual(nearestSnap(placed, candidate, t, 3));
    // A pointer move's worth: 2000 calls over 600 bricks. Far under a frame each, even on a loaded machine.
    const t0 = performance.now();
    let found = 0;
    for (let k = 0; k < 2000; k++) if (nearestSnap(placed, candidate, { at: [(k * 0.12) % 240, 0, (k * 0.08) % 160], rotate: k % 360 }, 1.5)) found++;
    const perCall = (performance.now() - t0) / 2000;
    expect(found).toBeGreaterThan(0);
    expect(perCall).toBeLessThan(4);
  }, 60_000);

  it('lists the ports a placed brick already meets', async () => {
    const s = await brickOf('straight');
    const a = at(s, 'a');
    const c = at(s, 'c', 8, 0, 0);
    // A straight dropped between two others meets both.
    const b = at(s, 'b', 4, 0, 0);
    expect(meetingPorts([a, c], b)).toEqual([
      { a, portA: 'out', portB: 'in' },
      { a: c, portA: 'in', portB: 'out' },
    ]);
    expect(meetingPorts([a, c], b).flatMap((m) => joinPorts(m.a, m.portA, b, m.portB))).toEqual([
      { from: 'a.out', to: 'b.in' },
      { from: 'b.out', to: 'c.in' },
    ]);
    // Within the tolerance, in distance and in angle; not beyond.
    expect(meetingPorts([a], at(s, 'b', 4.009, 0, 0, 0.9))).toHaveLength(1);
    expect(meetingPorts([a], at(s, 'b', 4.011, 0, 0))).toEqual([]);
    expect(meetingPorts([a], at(s, 'b', 4, 0, 0, 1.1))).toEqual([]);
    expect(meetingPorts([a], at(s, 'b', 4, 0.02, 0))).toEqual([]);
    // Head to head (the two out ends at one point) is not a meeting: the kinds do not pair up.
    expect(meetingPorts([a], at(s, 'b', 8, 0, 0, 180))).toEqual([]);
    expect(meetingPorts([at(s, 'a', 0, 0, 0, 0, ['out'])], b)).toEqual([]);
    expect(meetingPorts([a, b], b)).toEqual([{ a, portA: 'out', portB: 'in' }]);
    // Mount ports meet face to face.
    const work = await brickOf('work-spur');
    const platform = await brickOf('platform');
    const w = at(work, 'w');
    expect(meetingPorts([w], at(platform, 'p', 2.6, 0, 0.6, 0))).toEqual([{ a: w, portA: 'operator', portB: 'station' }]);
    expect(meetingPorts([w], at(platform, 'p', 2.6, 0, 0.6, 180))).toEqual([]);
  });

  it('applies a placement to a site without changing the site', async () => {
    const deepFreeze = <T>(v: T): T => {
      if (v && typeof v === 'object' && !Object.isFrozen(v)) Object.freeze(v), Object.values(v).forEach(deepFreeze);
      return v;
    };
    const s = await brickOf('straight');
    const curve = await brickOf('curve-right');
    const empty: SiteSpec = deepFreeze({ compose: 1, kind: 'site', name: 'Line', seed: 4 });
    const first = placeAt({ instance: 'a', brick: s }, { at: [0, 0, 0], rotate: 0 });
    const one = deepFreeze(applyPlacement(empty, first));
    expect(empty).toEqual({ compose: 1, kind: 'site', name: 'Line', seed: 4 });
    expect(one).toEqual({ compose: 1, kind: 'site', name: 'Line', seed: 4, fragments: { [s.fragmentName]: s.fragment }, use: [{ id: 'a', fragment: s.fragmentName, at: [0, 0, 0], rotate: 0 }] });
    const a: PlacedBrick = { instance: 'a', brick: s, ...first.transform };
    const second = place(a, 'out', { instance: 'b', brick: s }, 'in');
    const two = deepFreeze(applyPlacement(one, second));
    // The same brick and values: one fragment, used twice.
    expect(Object.keys(two.fragments!)).toEqual([s.fragmentName]);
    expect(two.fragments).toBe(one.fragments);
    expect(two.use!.map((u) => u.id)).toEqual(['a', 'b']);
    expect(two.connect).toEqual([{ from: 'a.out', to: 'b.in' }]);
    expect(one.use).toHaveLength(1);
    expect(one.connect).toBeUndefined();
    const b: PlacedBrick = { instance: 'b', brick: s, ...second.transform };
    const three = applyPlacement(two, place(b, 'out', { instance: 'c', brick: curve }, 'in'));
    expect(Object.keys(three.fragments!)).toEqual([s.fragmentName, curve.fragmentName]);
    expect(validateComposeFile(three)).toEqual([]);
    // A join given twice is added once.
    const again = place(a, 'out', { instance: 'b2', brick: s }, 'in');
    again.edits.connect.push({ from: 'a.out', to: 'b2.in' }, { from: 'a.out', to: 'b.in' });
    expect(applyPlacement(two, again).connect).toEqual([
      { from: 'a.out', to: 'b.in' },
      { from: 'a.out', to: 'b2.in' },
    ]);
    const why = (f: () => unknown) => issuesOf(f).map((i) => `${i.path}: ${i.message}`);
    expect(why(() => applyPlacement(two, second))).toEqual(['placement.edits.use.id: "b" is already placed in the site: each placed brick needs its own id']);
    expect(why(() => applyPlacement({ ...empty, nodes: [{ type: 'sink', id: 'a' }] } as SiteSpec, first))).toEqual(['placement.edits.use.id: "a" is also the id of one of the site\'s own nodes']);
    expect(why(() => applyPlacement({ ...empty, fragments: { [s.fragmentName]: curve.fragment } }, first))).toEqual([`placement.edits.fragment.name: the site already has another fragment named "${s.fragmentName}"`]);
    expect(why(() => applyPlacement({ ...empty, fragments: { [s.fragmentName]: 'belt.json' } }, first))[0]).toMatch(/already has another fragment/);
    // The same fragment under that name, as another object (a site read back from a file): used as it is.
    expect(Object.keys(applyPlacement({ ...empty, fragments: { [s.fragmentName]: copy(s.fragment) } }, first).fragments!)).toEqual([s.fragmentName]);
    expect(why(() => applyPlacement({ compose: 1, kind: 'fragment' } as never, first))).toEqual(['site: must be a compose site: { "compose": 1, "kind": "site" }']);
    expect(why(() => applyPlacement(empty, { transform: first.transform } as never))[0]).toMatch(/^placement: must be what place or placeAt gave/);
    expect(why(() => applyPlacement(empty, { ...first, edits: { ...first.edits, use: { ...first.edits.use, fragment: 'other' } } }))[0]).toMatch(/^placement\.edits\.fragment\.name/);
  });

  it('removes a placed brick, its joins and its fragment when unused', async () => {
    const s = await brickOf('straight');
    const curve = await brickOf('curve-right');
    let site: SiteSpec = { compose: 1, kind: 'site' };
    const placed: PlacedBrick[] = [];
    const add = (pl: Placement, inst: BrickInstance) => ((site = applyPlacement(site, pl)), placed.push({ ...inst, ...pl.transform }));
    add(placeAt({ instance: 'a', brick: s }, { at: [0, 0, 0], rotate: 0 }), { instance: 'a', brick: s });
    add(place(placed[0]!, 'out', { instance: 'b', brick: curve }, 'in'), { instance: 'b', brick: curve });
    add(place(placed[1]!, 'out', { instance: 'c', brick: s }, 'in'), { instance: 'c', brick: s });
    const before = JSON.stringify(site);
    // What a site read from a file gives back: the bricks, where they are, and the ports already joined.
    expect(placedBricks(site, [s, curve])).toEqual([
      { instance: 'a', brick: s, at: [0, 0, 0], rotate: 0, taken: ['out'] },
      { instance: 'b', brick: curve, at: [4, 0, 0], rotate: 0, taken: ['in', 'out'] },
      { instance: 'c', brick: s, at: [5, 0, 1], rotate: 90, taken: ['in'] },
    ]);
    expect(placedBricks(site, [curve]).map((p) => p.instance)).toEqual(['b']);
    expect(placedBricks({ compose: 1, kind: 'site', fragments: { [s.fragmentName]: s.fragment }, use: [{ id: 'a', fragment: s.fragmentName }] }, [s])).toEqual([{ instance: 'a', brick: s, at: [0, 0, 0], rotate: 0, taken: [] }]);

    const noB = removeInstance(site, 'b');
    expect(JSON.stringify(site)).toBe(before);
    expect(noB.use!.map((u) => u.id)).toEqual(['a', 'c']);
    expect(noB.connect).toEqual([]);
    expect(Object.keys(noB.fragments!)).toEqual([s.fragmentName]);
    // The straight's fragment stays while another brick uses it, and goes with the last.
    const noA = removeInstance(site, 'a');
    expect(Object.keys(noA.fragments!)).toEqual([s.fragmentName, curve.fragmentName]);
    expect(noA.connect).toEqual([{ from: 'b.out', to: 'c.in' }]);
    expect(Object.keys(removeInstance(noA, 'c').fragments!)).toEqual([curve.fragmentName]);
    expect(removeInstance(removeInstance(noA, 'c'), 'b')).toEqual({ compose: 1, kind: 'site', fragments: {}, use: [], connect: [] });
    // An id that is the start of another's is not mistaken for it.
    const ab = applyPlacement(site, place(placed[2]!, 'out', { instance: 'a-2', brick: s }, 'in'));
    expect(removeInstance(ab, 'a').connect).toEqual([
      { from: 'b.out', to: 'c.in' },
      { from: 'c.out', to: 'a-2.in' },
    ]);
    expect(issuesOf(() => removeInstance(site, 'z'))).toEqual([{ path: 'instance', message: 'no placed fragment "z" in the site; "use" has "a", "b", "c"' }]);
    expect(composeScenario({ ...noB, nodes: [{ type: 'sink', id: 'end' }] } as SiteSpec).nodes.map((n) => n.id)).toEqual(['end', 'a:belt', 'c:belt']);
  });
});

describe('bricks snapped into a line', () => {
  /** A source, a 6 m straight, a curve, a merge with a second source on its side, and a sink: each clicked onto the last. */
  async function line() {
    let site: SiteSpec = { compose: 1, kind: 'site', name: 'Snapped line', seed: 11, duration: 1800 };
    const placed = new Map<string, PlacedBrick>();
    const add = (inst: BrickInstance, pl: Placement) => {
      site = applyPlacement(site, pl);
      placed.set(inst.instance, { ...inst, ...pl.transform });
    };
    const first = { instance: 'infeed', brick: await brickOf('source', { rate: 300 }) };
    add(first, placeAt(first, { at: [0, 0, 0], rotate: 0 }));
    const steps: [string, string, Record<string, number | string> | undefined, string, string, string][] = [
      ['belt', 'straight', { length: 6 }, 'infeed', 'out', 'in'],
      ['bend', 'curve-right', { radius: 1.5 }, 'belt', 'out', 'in'],
      ['join', 'merge', undefined, 'bend', 'out', 'in'],
      ['end', 'sink', undefined, 'join', 'out', 'in'],
      ['side', 'source', { rate: 120, kind: 'carton' }, 'join', 'side', 'out'],
    ];
    for (const [instance, id, values, onto, portA, portB] of steps) {
      const inst = { instance, brick: await brickOf(id, values) };
      // As an editor would: dropped roughly near the port, snapped, then placed.
      const target = placed.get(onto)!;
      const rough = place(target, portA, inst, portB).transform;
      const snap = nearestSnap([...placed.values()], inst.brick, { at: [rough.at[0] + 0.3, rough.at[1], rough.at[2] - 0.2], rotate: rough.rotate + 8 }, 1)!;
      expect([snap.a.instance, snap.portA, snap.portB], instance).toEqual([onto, portA, portB]);
      add(inst, place(snap.a, snap.portA, inst, snap.portB));
    }
    return site;
  }

  it('composes into a scenario that validates', async () => {
    const site = await line();
    expect(validateComposeFile(site)).toEqual([]);
    expect(site.use).toEqual([
      { id: 'infeed', fragment: expect.stringMatching(/^source-1-0-0-/), at: [0, 0, 0], rotate: 0 },
      { id: 'belt', fragment: expect.stringMatching(/^straight-1-0-0-/), at: [1, 0, 0], rotate: 0 },
      { id: 'bend', fragment: expect.stringMatching(/^curve-right-1-0-0-/), at: [7, 0, 0], rotate: 0 },
      { id: 'join', fragment: expect.stringMatching(/^merge-1-0-0-/), at: [8.5, 0, 1.5], rotate: 90 },
      { id: 'end', fragment: expect.stringMatching(/^sink-1-0-0-/), at: [8.5, 0, 4.5], rotate: 90 },
      { id: 'side', fragment: expect.stringMatching(/^source-1-0-0-/), at: [11, 0, 3], rotate: 180 },
    ]);
    expect(site.connect).toEqual([
      { from: 'infeed.out', to: 'belt.in' },
      { from: 'belt.out', to: 'bend.in' },
      { from: 'bend.out', to: 'join.in' },
      { from: 'join.out', to: 'end.in' },
      { from: 'side.out', to: 'join.side' },
    ]);
    // Two sources with different values are two fragments.
    expect(new Set(site.use!.map((u) => u.fragment)).size).toBe(6);
    const scenario = composeScenario(site);
    expect(validateScenario(scenario)).toEqual([]);
    const byId = new Map(scenario.nodes.map((n) => [n.id, n as Loose]));
    expect([...byId.keys()]).toEqual(['infeed:arrivals', 'infeed:belt', 'belt:belt', 'bend:belt', 'join:main-in', 'join:side-in', 'join:out', 'end:belt', 'end:out', 'side:arrivals', 'side:belt']);
    expect(byId.get('belt:belt')!.path.segments).toEqual([{ straight: 6 }]);
    expect(byId.get('bend:belt')!.path.segments).toEqual([{ arc: [1.5, 90] }]);
    expect(byId.get('infeed:belt')!.exits).toEqual(['belt:belt']);
    expect(byId.get('bend:belt')!.exits).toEqual(['join:main-in']);
    expect(byId.get('side:belt')!.exits).toEqual(['join:side-in']);
    expect(byId.get('join:out')!.exits).toEqual(['end:belt']);
    expect(byId.get('side:arrivals')!.load.kind).toBe('carton');
    expect(byId.get('infeed:arrivals')!.rate).toBe(300);
  });

  it('runs, and the same seed gives the same run', async () => {
    const scenario = composeScenario(await line()) as unknown as Loose;
    const a = run(scenario, 1800);
    const b = run(composeScenario(await line()) as unknown as Loose, 1800);
    expect(a).toEqual(b);
    expect(a.warnings).toEqual([]);
    expect(a.kpis.map((k) => k[0])).toEqual(['end: Out / h']);
    // 300 + 120 loads an hour offered; what leaves is most of that, from both sources.
    expect(a.kpis[0]![1]).toBeGreaterThan(300);
    expect(a.metrics['end:out.consumed']).toBeGreaterThan(150);
  }, 60_000);
});

describe('libraries', () => {
  it('checks the library file', () => {
    expect(validateLibrary(library())).toEqual([]);
    expect(LIBRARY_FIELDS).toEqual(['$schema', 'format', 'version', 'id', 'title', 'description', 'bricks']);
    for (const [bad, word] of [[null, 'null'], [[], 'a list'], ['x', 'string']] as const) expect(validateLibrary(bad)).toEqual([{ path: '$', message: `a library must be a JSON object, not ${word}` }]);
    expect(validateLibrary({}).map((i) => i.path)).toEqual(['format', 'version', 'id', 'title', 'bricks']);
    expect(validateLibrary({ ...library(), format: 'openflow3d-libary' })).toEqual([{ path: 'format', message: 'must be "openflow3d-library", got "openflow3d-libary"' }]);
    expect(validateLibrary({ ...library(), version: 2 })).toEqual([{ path: 'version', message: 'must be 1 (the library format version), got 2: a newer openflow3d wrote this file' }]);
    expect(validateLibrary({ ...library(), id: 'My Library' }).map((i) => i.path)).toEqual(['id']);
    expect(validateLibrary({ ...library(), briks: [] })).toEqual([{ path: 'briks', message: `unknown field (did you mean "bricks"?). Fields: ${LIBRARY_FIELDS.join(', ')}` }]);
    expect(validateLibrary({ ...library(), bricks: {} }).map((i) => i.path)).toEqual(['bricks']);
    expect(validateLibrary(library([]))).toEqual([]);
    // A brick written in the library is checked where it is.
    expect(validateLibrary(library([straight(), withBrick((b) => ((b.id = 'other'), (b.ports[0].key = '')))]))).toEqual([{ path: 'bricks[1].ports[0].key', message: 'must not be empty' }]);
    expect(validateLibrary(library([7, null])).map((i) => i.path)).toEqual(['bricks[0]', 'bricks[1]']);
  });

  it('refuses the same brick and version twice, and takes two versions of one brick', () => {
    expect(validateLibrary(library([straight(), straight()]))).toEqual([{ path: 'bricks[1].version', message: 'brick "straight" version "1.0.0" is also bricks[0]: a library holds each version of a brick once' }]);
    expect(validateLibrary(library([straight(), { ...straight(), version: '1.1.0' }, { ...straight(), id: 'straight-wide' }]))).toEqual([]);
    expect(validateLibrary(library(['bricks/a.json', 'bricks/./a.json', 'bricks/x/../a.json']))).toEqual([
      { path: 'bricks[1]', message: 'is the same file as bricks[0]: list a brick once' },
      { path: 'bricks[2]', message: 'is the same file as bricks[0]: list a brick once' },
    ]);
  });

  it('names a brick file by a relative .json path only', () => {
    const ref = (r: string) => validateLibrary(library([r]));
    expect(ref('bricks/straight.json')).toEqual([]);
    expect(ref('bricks/straight.JSON')).toEqual([]);
    expect(ref('bricks/straight.yaml')).toEqual([{ path: 'bricks[0]', message: 'must be a brick, or the relative path of its .json file' }]);
    expect(ref('../other/straight.json')).toEqual([{ path: 'bricks[0]', message: 'leaves the library\'s folder ("..")' }]);
    expect(ref('/abs/straight.json').map((i) => i.path)).toEqual(['bricks[0]']);
    expect(ref('https://example.com/straight.json')).toEqual([{ path: 'bricks[0]', message: 'must be a relative path, not a URL (a file kept elsewhere goes in "url")' }]);
  });

  it('loads bricks through the caller\'s read, and opens nothing itself', async () => {
    const files: Record<string, unknown> = {
      'libs/generic/library.json': JSON.stringify(library(['bricks/straight.json', { ...straight(), id: 'inline' }, './bricks/x/../wide.json'])),
      'libs/generic/bricks/straight.json': JSON.stringify(straight()), // text
      'libs/generic/bricks/wide.json': { ...straight(), id: 'wide' }, // parsed
    };
    const asked: string[] = [];
    const reader = (path: string) => (asked.push(path), files[path]);
    const lib = await loadLibrary('libs/generic/library.json', reader);
    expect(asked).toEqual(['libs/generic/library.json', 'libs/generic/bricks/straight.json', 'libs/generic/bricks/wide.json']);
    expect(lib.bricks.map((b) => b.id)).toEqual(['straight', 'inline', 'wide']);
    expect(lib).toMatchObject({ format: LIBRARY_FORMAT, version: 1, id: 'generic', title: 'Generic' });
    expect(validateLibrary(lib)).toEqual([]);
    // A promise works the same, and so does a library given as an object (its bricks are then beside the caller's root).
    const slow = await loadLibrary('libs/generic/library.json', async (p) => files[p]);
    expect(slow).toEqual(lib);
    const given = await loadLibrary(library(['libs/generic/bricks/straight.json']), reader);
    expect(given.bricks.map((b) => b.id)).toEqual(['straight']);
    expect((await loadLibrary(library())).bricks).toHaveLength(1);
    // The path of the library is cleaned up and may not leave the root either.
    expect((await loadLibrary('./libs/x/../generic/library.json', reader)).bricks).toHaveLength(3);
    expect(await rejected(loadLibrary('../library.json', reader))).toEqual([{ path: '$', message: 'the library\'s path leaves the library\'s folder ("..")' }]);
    expect(await rejected(loadLibrary('https://example.com/library.json', reader))).toEqual([{ path: '$', message: 'the library\'s path must be a relative path, not a URL (a file kept elsewhere goes in "url")' }]);
    expect(asked.some((p) => /^\.\.|^https?:|^\//.test(p))).toBe(false);
    // Many files: a few are open at a time, and the bricks come back in the library's order.
    const many: Record<string, unknown> = Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`b/${i}.json`, { ...straight(), id: `b${i}` }]));
    let open = 0;
    let most = 0;
    const counted = async (p: string) => {
      most = Math.max(most, ++open);
      await new Promise((r) => setTimeout(r, (p.length * 7) % 3));
      open--;
      return many[p];
    };
    const big = await loadLibrary(library(Object.keys(many)), counted);
    expect(big.bricks.map((b) => b.id)).toEqual(Array.from({ length: 100 }, (_, i) => `b${i}`));
    expect(most).toBeGreaterThan(1);
    expect(most).toBeLessThanOrEqual(16);
  });

  it('reports what read could not give, and what is wrong in a file, with paths', async () => {
    const files: Record<string, unknown> = {
      'library.json': library(['a.json', 'missing.json', 'broken.json', 'bad.json', 'thrown.json', 'a-copy.json']),
      'a.json': straight(),
      'a-copy.json': straight(),
      'broken.json': '{ "id": ',
      'bad.json': withBrick((b) => ((b.id = 'bad'), (b.ports[1].position = [4, 0.8, 5]))),
    };
    const reader = (path: string) => {
      if (path === 'thrown.json') throw new Error('permission denied');
      return files[path];
    };
    const issues = await rejected(loadLibrary('library.json', reader));
    expect(issues.map((i) => i.path)).toEqual(['bricks[1]', 'bricks[2]', 'bricks[3].ports[1].position', 'bricks[4]', 'bricks[5].version']);
    expect(issues[0]!.message).toBe('could not read "missing.json": no such file');
    expect(issues[1]!.message).toBe('could not read "broken.json": is not JSON');
    expect(issues[2]!.message).toBe('is 5 m from where track "belt" ends, [4, 0.8, 0] (tolerance 0.01 m) (in bad.json)');
    expect(issues[3]!.message).toBe('could not read "thrown.json": permission denied');
    expect(issues[4]!.message).toBe('brick "straight" version "1.0.0" is also bricks[0]: a library holds each version of a brick once');
    // A file that is not JSON is never quoted, whoever parses it.
    const secret = 'SECRET-PASSWORD=hunter2 {';
    for (const read of [() => secret, () => JSON.parse(secret)]) {
      expect(await rejected(loadLibrary('b.json', read))).toEqual([{ path: '$', message: 'could not read "b.json": is not JSON' }]);
      expect(await rejected(loadLibrary({ format: 'openflow3d-library', version: 1, id: 'x', title: 'X', bricks: ['b.json'] }, read))).toEqual([{ path: 'bricks[0]', message: 'could not read "b.json": is not JSON' }]);
    }
    expect(await rejected(loadLibrary('nope.json', reader))).toEqual([{ path: '$', message: 'could not read "nope.json": no such file' }]);
    expect(await rejected(loadLibrary('thrown.json', reader))).toEqual([{ path: '$', message: 'could not read "thrown.json": permission denied' }]);
    expect(await rejected(loadLibrary('library.json'))).toEqual([{ path: '$', message: 'is a path: give a read function to read it with' }]);
    expect(await rejected(loadLibrary(library(['a.json'])))).toEqual([{ path: 'bricks[0]', message: 'is a file ("a.json"): give a read function to read it with, or write the brick in the library' }]);
    expect((await rejected(loadLibrary({ format: 'x' }))).map((i) => i.path)).toEqual(['format', 'version', 'id', 'title', 'bricks']);
    expect(await rejected(loadLibrary(null))).toEqual([{ path: '$', message: 'a library must be a JSON object, not null' }]);
    // A read that fails with a very long message does not flood the issue.
    const long = await rejected(loadLibrary('x.json', () => Promise.reject(new Error('e'.repeat(100_000)))));
    expect(long[0]!.message.length).toBeLessThan(400);
  });

  it('finds a brick by id, the highest version unless one is asked for', () => {
    const lib = library([{ ...straight(), version: '1.9.0' }, { ...straight(), version: '1.10.0' }, { ...straight(), version: '2.0.0-beta.1' }, { ...straight(), id: 'other', version: '9.0.0' }, 'bricks/straight.json']) as never;
    expect(findBrick(lib, 'straight')!.version).toBe('2.0.0-beta.1');
    expect(findBrick(lib, 'straight', '1.9.0')!.version).toBe('1.9.0');
    expect(findBrick(lib, 'straight', '3.0.0')).toBeUndefined();
    expect(findBrick(lib, 'nope')).toBeUndefined();
    const released = library([{ ...straight(), version: '2.0.0-beta.1' }, { ...straight(), version: '2.0.0' }, { ...straight(), version: '2.0.0-rc.1' }]) as never;
    expect(findBrick(released, 'straight')!.version).toBe('2.0.0');
  });

  it('warns of a port nothing in the library fits', () => {
    const lonely = withBrick((b) => ((b.id = 'lonely'), b.ports.push({ id: 'm', kind: 'mount', key: 'frame-80', position: [0, 0, 0], heading: 0, tolerance: tol }), (b.ports[1].key = 'belt-800')));
    expect(validateLibrary(library([straight(), lonely]))).toEqual([]);
    expect(libraryWarnings(library([straight(), lonely]))).toEqual([
      { path: 'bricks[1].ports[1].key', message: 'no flow-in port in the library has the key "belt-800": nothing here fits this port' },
      { path: 'bricks[1].ports[2].key', message: 'no mount port in the library has the key "frame-80": nothing here fits this port' },
    ]);
    // Two mounts with one key fit each other; a single straight fits itself end to end.
    const pair = withBrick((b) => ((b.id = 'pair'), b.ports.push({ id: 'm', kind: 'mount', key: 'frame-80', position: [0, 0, 0], heading: 0, tolerance: tol })));
    expect(libraryWarnings(library([lonely, pair])).map((i) => i.path)).toEqual(['bricks[0].ports[1].key']);
    expect(libraryWarnings(library([straight()]))).toEqual([]);
    expect(libraryWarnings({ ...library(), id: 'Bad Id' })).toEqual([]);
  });
});

describe('a library in a signed bundle', () => {
  it('is carried and verified by the bundle\'s own signature', async () => {
    const keys = await generateSigningKeys({ owner: 'Example maker' });
    const lib = await example();
    const { bundle } = await bundleLibrary(lib, { sign: keys, author: 'Example maker', version: '1.0.0', created: '2026-01-01T00:00:00Z' });
    expect(bundle.meta.title).toBe('Generic conveyor bricks');
    expect(bundle.meta.files.map((f) => [f.name, f.kind])).toEqual([[LIBRARY_BUNDLE_FILE, 'other']]);
    const text = JSON.stringify(bundle);
    const opened = await openLibraryBundle(text, { trustedKeys: [publicKeyFile(keys)] });
    expect(opened.signer.keyId).toBe(keys.keyId);
    expect(opened.meta).toMatchObject({ title: 'Generic conveyor bricks', author: 'Example maker', version: '1.0.0' });
    expect(opened.library.bricks.map((b) => b.id)).toEqual(lib.bricks.map((b) => b.id));
    // Every brick says who signed it and what it was when signed; the rest is the library as it went in.
    for (const [i, b] of opened.library.bricks.entries()) {
      expect(b.signature).toEqual({ keyId: keys.keyId, sha256: brickDigest(lib.bricks[i]!) });
      const { signature: _signature, ...rest } = b;
      expect(rest).toEqual(lib.bricks[i]);
      expect(validateBrick(b)).toEqual([]);
      expect(brickDigest(b)).toBe(b.signature!.sha256);
    }
    // A brick changed after opening no longer matches its digest.
    const changed = { ...opened.library.bricks[0]!, title: 'Straight conveyor (edited)' };
    expect(brickDigest(changed)).not.toBe(changed.signature!.sha256);
    // The same library and options give the same bundle but for the signature's random part... Ed25519 is deterministic: the same bytes.
    const twice = await bundleLibrary(lib, { sign: keys, author: 'Example maker', version: '1.0.0', created: '2026-01-01T00:00:00Z' });
    expect(JSON.stringify(twice.bundle)).toBe(text);
  }, 60_000);

  it('refuses another signer, a changed file, and a bundle that holds no library', async () => {
    const keys = await generateSigningKeys();
    const other = await generateSigningKeys();
    const lib = await loadLibrary(library([straight()]));
    const { bundle } = await bundleLibrary(lib, { sign: keys });
    await expect(openLibraryBundle(bundle, { trustedKeys: [publicKeyFile(other)] })).rejects.toBeInstanceOf(BundleUntrustedError);
    const tampered = copy(bundle) as Loose;
    tampered.payload.files[LIBRARY_BUNDLE_FILE] = tampered.payload.files[LIBRARY_BUNDLE_FILE].replace('Straight conveyor', 'Straight conveyor!');
    await expect(openLibraryBundle(tampered, { trustedKeys: [publicKeyFile(keys)] })).rejects.toBeInstanceOf(BundleTamperedError);
    const notOne = await createBundle([{ name: 'notes.txt', content: 'hello' }], { sign: keys });
    expect(await rejected(openLibraryBundle(notOne.bundle, { trustedKeys: [publicKeyFile(keys)] }))).toEqual([{ path: '$', message: 'the bundle holds no library.json: it is not a library bundle (it has notes.txt)' }]);
    // Signed, but not a valid library: refused all the same.
    const bad = await createBundle([{ name: LIBRARY_BUNDLE_FILE, content: { ...library(), id: 'Bad Id' } }], { sign: keys });
    expect((await rejected(openLibraryBundle(bad.bundle, { trustedKeys: [publicKeyFile(keys)] }))).map((i) => i.path)).toEqual(['id']);
    // Only a whole, valid library goes in.
    expect(await rejected(bundleLibrary(library(['a.json']) as never, { sign: keys }))).toEqual([{ path: 'bricks[0]', message: 'is named by file: read the library with loadLibrary first, so the bundle holds the brick' }]);
    expect((await rejected(bundleLibrary({ ...lib, id: 'Bad Id' }, { sign: keys }))).map((i) => i.path)).toEqual(['id']);
  }, 60_000);

  it('opens an encrypted bundle with its key, and reads bricks kept as files in the bundle', async () => {
    const keys = await generateSigningKeys();
    const lib = await loadLibrary(library([straight()]));
    const { bundle, key } = await bundleLibrary(lib, { sign: keys, encrypt: true });
    expect(JSON.stringify(bundle)).not.toContain('Straight conveyor');
    expect((await openLibraryBundle(bundle, { trustedKeys: [keys], key })).library.bricks[0]!.title).toBe('Straight conveyor');
    await expect(openLibraryBundle(bundle, { trustedKeys: [keys] })).rejects.toThrow(/key/);
    // A bundle made by hand with createBundle, the bricks as their own files.
    const split = await createBundle(
      [
        { name: LIBRARY_BUNDLE_FILE, content: library(['bricks/straight.json']) },
        { name: 'bricks/straight.json', content: straight() },
      ],
      { sign: keys },
    );
    const opened = await openLibraryBundle(split.bundle, { trustedKeys: [keys] });
    expect(opened.library.bricks.map((b) => [b.id, b.signature!.keyId])).toEqual([['straight', keys.keyId]]);
  }, 60_000);

  it('drops a signature found in a plain file, and bundles without the old one', async () => {
    const claimed = { ...straight(), signature: { keyId: '0123456789abcdef', sha256: 'a'.repeat(64) } };
    expect(validateBrick(claimed)).toEqual([]);
    const lib = await loadLibrary(library([claimed]));
    expect(lib.bricks[0]!.signature).toBeUndefined();
    expect((await loadLibrary('l.json', (p) => (p === 'l.json' ? library(['b.json']) : claimed))).bricks[0]!.signature).toBeUndefined();
    // The digest does not depend on the signature, the $schema hint or the order of the keys.
    const reordered = Object.fromEntries(Object.entries(straight()).reverse()) as unknown as Brick;
    expect(brickDigest(claimed)).toBe(brickDigest(straight()));
    expect(brickDigest({ ...straight(), $schema: '../x.json' })).toBe(brickDigest(straight()));
    expect(brickDigest(reordered)).toBe(brickDigest(straight()));
    expect(brickDigest({ ...straight(), title: 'Other' })).not.toBe(brickDigest(straight()));
    const keys = await generateSigningKeys();
    const { bundle } = await bundleLibrary({ ...lib, bricks: [claimed] }, { sign: keys });
    expect(JSON.stringify(bundle)).not.toContain('0123456789abcdef');
  }, 60_000);
});
