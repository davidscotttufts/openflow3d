// Where a brick's figures come from: a parameter's `basis` and a brick's `figures` (docs/library.md).
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  BRICK_BASIS_LIMITS,
  BRICK_CONFIDENCE,
  brickProvenance,
  brickWarnings,
  instantiateBrick,
  libraryJsonSchema,
  libraryProvenance,
  libraryWarnings,
  loadLibrary,
  validateBrick,
  validateLibrary,
  LIBRARY_FORMAT,
  type Brick,
} from '../src/library/index.js';
import type { EquipmentConfidence } from '../src/scenario/equipment.js';

const here = (p: string) => fileURLToPath(new URL(`../${p}`, import.meta.url));
const read = (p: string) => readFileSync(here(p), 'utf8');
type Loose = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const tol = { distance: 0.01, angle: 1 };
const B = BRICK_BASIS_LIMITS;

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
const withBrick = (f: (b: Loose) => void): Loose => {
  const b = straight() as Loose;
  f(b);
  return b;
};
const sourced = () =>
  withBrick((b) => {
    b.params.properties.speed.basis = { confidence: 'datasheet', source: 'Belt data sheet BX-1, table 2', date: '2026-03-01', url: 'https://example.com/bx-1.pdf', note: 'a maximum' };
    b.figures = [
      { id: 'rate', title: 'Throughput', value: 1800, unit: 'totes/h', basis: { confidence: 'measured', source: 'Site trial, week 9' } },
      { id: 'height', title: 'Top of belt', value: 0.8, unit: 'm', basis: { confidence: 'model' } as never },
    ];
    b.figures[1].basis.source = 'Read from belt.glb';
  });
const library = (bricks: unknown[]): Loose => ({ format: LIBRARY_FORMAT, version: 1, id: 'generic', title: 'Generic', bricks });
const issues = (b: unknown) => validateBrick(b).map((i) => `${i.path}: ${i.message}`);

describe('a brick says where its figures come from', () => {
  it('takes the equipment records\' confidence words and "model", and no others', () => {
    // Every EquipmentConfidence word is in the list (this fails to compile if one is added there and not here).
    const equipment: EquipmentConfidence[] = ['measured', 'datasheet', 'estimate'];
    expect([...BRICK_CONFIDENCE].sort()).toEqual([...equipment, 'model'].sort());
    for (const confidence of BRICK_CONFIDENCE) {
      expect(validateBrick(withBrick((b) => (b.params.properties.speed.basis = { confidence, source: 'A' }))), confidence).toEqual([]);
      expect(validateBrick(withBrick((b) => (b.figures = [{ id: 'f', title: 'F', value: 1, basis: { confidence, source: 'A' } }]))), confidence).toEqual([]);
    }
    expect(validateBrick(sourced())).toEqual([]);
  });

  it('refuses an unknown word with the field path, for a parameter and a figure, and in a library', () => {
    expect(issues(withBrick((b) => (b.params.properties.speed.basis = { confidence: 'guess', source: 'A' })))).toEqual([
      'params.properties.speed.basis.confidence: "guess" is not one of "measured", "datasheet", "estimate", "model"',
    ]);
    expect(issues(withBrick((b) => (b.figures = [{ id: 'f', title: 'F', value: 1, basis: { confidence: 'Measured', source: 'A' } }])))).toEqual([
      'figures[0].basis.confidence: "Measured" is not one of "measured", "datasheet", "estimate", "model"',
    ]);
    const bad = withBrick((b) => (b.figures = [{ id: 'f', title: 'F', value: 1, basis: { confidence: 'guess', source: 'A' } }]));
    expect(validateLibrary(library([withBrick(() => undefined), { ...bad, id: 'other' }, { ...bad, id: 'third' }])).map((i) => i.path)).toEqual(['bricks[1].figures[0].basis.confidence', 'bricks[2].figures[0].basis.confidence']);
    expect(issues(withBrick((b) => (b.params.properties.speed.basis = { source: 'A' })))).toEqual(['params.properties.speed.basis.confidence: is missing: one of "measured", "datasheet", "estimate", "model"']);
  });

  it('needs a source unless the figure is an estimate', () => {
    for (const confidence of ['measured', 'datasheet', 'model']) {
      expect(issues(withBrick((b) => (b.params.properties.speed.basis = { confidence })))).toEqual(['params.properties.speed.basis.source: is missing: say where the figure comes from (only an estimate may leave it out)']);
      expect(validateBrick(withBrick((b) => (b.figures = [{ id: 'f', title: 'F', value: 1, basis: { confidence } }]))).map((i) => i.path)).toEqual(['figures[0].basis.source']);
    }
    expect(validateBrick(withBrick((b) => (b.params.properties.speed.basis = { confidence: 'estimate' })))).toEqual([]);
    expect(validateBrick(withBrick((b) => (b.params.properties.speed.basis = { confidence: 'estimate', source: '' }))).map((i) => i.path)).toEqual(['params.properties.speed.basis.source']);
  });

  it('refuses each limit with its path', () => {
    const at = (basis: Loose) => validateBrick(withBrick((b) => (b.params.properties.speed.basis = { confidence: 'datasheet', source: 'A', ...basis }))).map((i) => i.path);
    expect(at({ source: 'a'.repeat(B.maxSource) })).toEqual([]);
    expect(at({ source: 'a'.repeat(B.maxSource + 1) })).toEqual(['params.properties.speed.basis.source']);
    expect(at({ note: 'a'.repeat(B.maxSource) })).toEqual([]);
    expect(at({ note: 'a'.repeat(B.maxSource + 1) })).toEqual(['params.properties.speed.basis.note']);
    const long = `https://example.com/${'a'.repeat(B.maxUrl - 20)}`;
    expect(at({ url: long })).toEqual([]);
    expect(at({ url: `${long}a` })).toEqual(['params.properties.speed.basis.url']);
    for (const url of ['http://example.com/a', 'ftp://example.com/a', 'https://me@example.com/a', 'example.com', 'https://', 7]) expect(at({ url }), String(url)).toEqual(['params.properties.speed.basis.url']);
    for (const date of ['2026-02-30', '2026-13-01', '26-01-01', '2026-1-1', '2026-01-01T00:00', 20260101]) expect(at({ date }), String(date)).toEqual(['params.properties.speed.basis.date']);
    expect(at({ date: '2028-02-29' })).toEqual([]);
    expect(at({ where: 'x' })).toEqual(['params.properties.speed.basis.where']);
    expect(validateBrick(withBrick((b) => (b.params.properties.speed.basis = 'datasheet'))).map((i) => i.path)).toEqual(['params.properties.speed.basis']);
  });

  it('checks the figures list', () => {
    const fig = (f: Loose) => ({ id: 'f', title: 'F', value: 1, basis: { confidence: 'estimate' }, ...f });
    const at = (figures: unknown) => validateBrick(withBrick((b) => (b.figures = figures))).map((i) => i.path);
    expect(at(Array.from({ length: B.maxFigures }, (_, i) => fig({ id: `f${i}` })))).toEqual([]);
    expect(at(Array.from({ length: B.maxFigures + 1 }, (_, i) => fig({ id: `f${i}` })))).toEqual(['figures']);
    expect(at([fig({}), fig({})])).toEqual(['figures[1].id']);
    expect(at([fig({ value: 'about 2 s' })])).toEqual([]);
    expect(at([fig({ value: Number.NaN })])).toEqual(['figures[0].value']);
    expect(at([fig({ value: true })])).toEqual(['figures[0].value']);
    expect(at([fig({ basis: undefined })])).toEqual(['figures[0].basis']);
    expect(at([fig({ title: '' })])).toEqual(['figures[0].title']);
    expect(at([fig({ id: 'a b' })])).toEqual(['figures[0].id']);
    expect(at([fig({ colour: 'red' })])).toEqual(['figures[0].colour']);
    expect(at({})).toEqual(['figures']);
    expect(at([])).toEqual([]);
  });
});

describe('a library without basis or figures', () => {
  const h = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex');
  it('gives exactly what it gave before', async () => {
    // Hashes taken from the code before basis and figures existed.
    const lib = await loadLibrary('examples/library/library.json', read);
    const file = JSON.parse(read('examples/library/library.json')) as Loose;
    const outputs = {
      validate: validateLibrary(lib),
      validateFile: validateLibrary(file),
      warnings: libraryWarnings(lib),
      bricks: lib.bricks.map((b: Loose) => ({
        v: validateBrick(b),
        w: brickWarnings(b),
        i: b.params.required?.length || (Object.values(b.params.properties) as Loose[]).some((p) => p.default === undefined) ? null : instantiateBrick(b as Brick),
      })),
    };
    expect(h(outputs)).toBe('ea474453d435f670ede93f9ff42e50b7c89d12a82f9657f9ef6d0d96c5120c6b');
    for (const b of lib.bricks) {
      const out = instantiateBrick(b) as Loose;
      expect('figures' in out || 'basis' in out, b.id).toBe(false);
    }
  });

  it('has a schema that only adds', () => {
    const s = JSON.parse(JSON.stringify(libraryJsonSchema)) as Loose;
    delete s.$defs.brick.properties.figures;
    delete s.$defs.brick.properties.params.properties.properties.additionalProperties.properties.basis;
    expect(h(s)).toBe('4bc84d211ff26cbc1648868efa8b188efa695b0a2a0edec469abe855f54af852');
    expect(JSON.parse(read('schema/library-v1.json'))).toEqual(JSON.parse(JSON.stringify(libraryJsonSchema)));
  });
});

describe('the schema says the same', () => {
  const brick = (libraryJsonSchema as Loose).$defs.brick.properties;
  const basis = brick.params.properties.properties.additionalProperties.properties.basis;
  const figure = brick.figures.items;
  it('has the same words, requirements and caps', () => {
    expect(basis.properties.confidence.enum).toEqual([...BRICK_CONFIDENCE]);
    expect(figure.properties.basis.properties.confidence.enum).toEqual([...BRICK_CONFIDENCE]);
    expect(basis.required).toEqual(['confidence']);
    expect(basis.additionalProperties).toBe(false);
    expect(Object.keys(basis.properties)).toEqual(['confidence', 'source', 'date', 'url', 'note']);
    // "source" is needed unless the confidence is "estimate".
    expect(basis.if).toEqual({ properties: { confidence: { const: 'estimate' } } });
    expect(basis.else).toEqual({ required: ['source'] });
    expect([basis.properties.source.maxLength, basis.properties.note.maxLength]).toEqual([B.maxSource, B.maxSource]);
    expect(basis.properties.source.minLength).toBe(1);
    expect(basis.properties.url.maxLength).toBe(B.maxUrl);
    expect(brick.figures.maxItems).toBe(B.maxFigures);
    expect(figure.required).toEqual(['id', 'title', 'value', 'basis']);
    expect(figure.additionalProperties).toBe(false);
  });

  it('accepts and refuses the same dates and URLs by its patterns (a real calendar date aside)', () => {
    const date = new RegExp(basis.properties.date.pattern);
    const url = new RegExp(basis.properties.url.pattern);
    for (const d of ['2026-03-01', '2028-02-29']) expect(date.test(d), d).toBe(true);
    for (const d of ['2026-13-01', '26-01-01', '2026-1-1', '2026-01-01T00:00']) expect(date.test(d), d).toBe(false);
    expect(url.test('https://example.com/bx-1.pdf')).toBe(true);
    for (const u of ['http://example.com/a', 'ftp://example.com/a', 'https://me@example.com/a', 'example.com', 'https://']) expect(url.test(u), u).toBe(false);
  });
});

describe('provenance', () => {
  it('carries figures and each parameter\'s basis into the instantiated brick', () => {
    const b = sourced() as Brick;
    const out = instantiateBrick(b, { speed: 2 });
    expect(out.figures).toEqual(b.figures);
    expect(out.basis).toEqual({ speed: b.params.properties.speed!.basis });
    // A copy: changing the result leaves the brick alone.
    out.figures![0]!.value = 0;
    expect(b.figures![0]!.value).toBe(1800);
    // The rest is what it would be without them.
    const plain = straight();
    const { figures: _f, basis: _b, ...rest } = out;
    expect(rest).toEqual(instantiateBrick(plain, { speed: 2 }));
  });

  it('gives a brick\'s provenance by brick and by library', () => {
    const b = sourced() as Brick;
    const want = { id: 'straight', version: '1.0.0', figures: b.figures, params: { speed: b.params.properties.speed!.basis }, unsourced: ['length'] };
    expect(brickProvenance(b)).toEqual(want);
    expect(libraryProvenance(library([b]) as never, 'straight')).toEqual(want);
    expect(libraryProvenance(library([b]) as never, 'nothing')).toBeNull();
    expect(brickProvenance(straight())).toEqual({ id: 'straight', version: '1.0.0', figures: [], params: {}, unsourced: ['length', 'speed'] });
    expect(brickProvenance(withBrick((x) => (x.figures = 'x')) as Brick)).toBeNull();
  });

  it('warns once for a brick that sources some parameters and not others', () => {
    const plain = straight();
    expect(libraryWarnings(library([plain]))).toEqual([]);
    const partly = sourced();
    expect(libraryWarnings(library([partly]))).toEqual([{ path: 'bricks[0].params', message: '1 of the 2 parameters have no basis (length): say where their figures come from' }]);
    const figuresOnly = withBrick((x) => (x.figures = [{ id: 'f', title: 'F', value: 1, basis: { confidence: 'estimate' } }]));
    expect(libraryWarnings(library([figuresOnly])).map((i) => i.path)).toEqual(['bricks[0].params']);
    const all = withBrick((x) => {
      for (const p of Object.values(x.params.properties) as Loose[]) p.basis = { confidence: 'estimate' };
    });
    expect(libraryWarnings(library([all]))).toEqual([]);
  });
});
