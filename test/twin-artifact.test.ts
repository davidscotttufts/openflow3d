// The twin artifact (openflow3d/twin): its type ids, its JSON Schema
// (schema/twin-artifact-v1.json) and validateTwinArtifact, with paths. Every
// example scenario, equipment-extra's included, is a valid artifact.
import { describe, expect, it } from 'vitest';
import { TWIN_ARTIFACT_TYPE, TWIN_ARTIFACT_TYPES, isTwinArtifactType, twinArtifactJsonSchema, validateTwinArtifact } from '../src/twin/index.js';
import { registerNodeKind } from '../src/scenario/kinds.js';
import { validateScenario } from '../src/scenario/validate.js';
import { LIGHTING_PRESETS } from '../src/three/lighting.js';
import { checkSchema } from './helpers/json-schema-lite.js';
import { line } from './helpers/assistant.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;
const mod = (m: string): Promise<Loose> => import(/* @vite-ignore */ m);
const { readFileSync, readdirSync } = await mod('node:fs');
const { join } = await mod('node:path');
const { fileURLToPath } = await mod('node:url');
const root: string = fileURLToPath(new URL('../', import.meta.url));
const json = (f: string) => JSON.parse(readFileSync(join(root, f), 'utf8'));

/** Every .json file under examples/ that is a scenario (version 1 with nodes). */
function exampleScenarios(dir = 'examples'): string[] {
  const out: string[] = [];
  for (const e of readdirSync(join(root, dir), { withFileTypes: true })) {
    const p = `${dir}/${e.name}`;
    if (e.isDirectory()) out.push(...exampleScenarios(p));
    else if (e.name.endsWith('.json')) {
      const v = json(p);
      if (v && v.version === 1 && Array.isArray(v.nodes)) out.push(p);
    }
  }
  return out.sort();
}

describe('twin artifact type ids', () => {
  it('has the current id first, and the legacy one', () => {
    expect(TWIN_ARTIFACT_TYPES).toEqual(['community.openflow3d.canvas.twin3d', 'canvas.twin3d']);
    expect(TWIN_ARTIFACT_TYPE).toBe('community.openflow3d.canvas.twin3d');
    for (const t of TWIN_ARTIFACT_TYPES) expect(isTwinArtifactType(t)).toBe(true);
    expect(isTwinArtifactType('twin3d')).toBe(false);
    expect(isTwinArtifactType(undefined)).toBe(false);
  });

  it('accepts both as the host type and in the payload; anything else is reported at `type`', () => {
    for (const type of TWIN_ARTIFACT_TYPES) {
      expect(validateTwinArtifact({ scenario: line() }, { type })).toEqual([]);
      expect(validateTwinArtifact({ scenario: line(), type })).toEqual([]);
    }
    expect(validateTwinArtifact({ scenario: line() }, { type: 'canvas.twin2d' })).toEqual([{ path: 'type', message: expect.stringMatching(/community\.openflow3d\.canvas\.twin3d" or "canvas\.twin3d/) }]);
    expect(validateTwinArtifact({ scenario: line(), type: 'x' }).map((i) => i.path)).toEqual(['type']);
  });
});

describe('validateTwinArtifact', () => {
  const scenarios = exampleScenarios();

  it('finds the example scenarios, equipment-extra among them', () => {
    expect(scenarios.length).toBeGreaterThan(15);
    for (const f of ['examples/equipment-extra/stacker-crane.json', 'examples/equipment-extra/cube-grid.json', 'examples/equipment-extra/tugger-milk-run.json']) expect(scenarios).toContain(f);
  });

  it('every example scenario, wrapped as an artifact, is valid', () => {
    for (const f of scenarios) expect(validateTwinArtifact({ scenario: json(f), title: f, view: { autoplay: false } }), f).toEqual([]);
  });

  it('an equipment-extra scenario is valid (openflow3d/twin registers those kinds)', () => {
    const s = json('examples/equipment-extra/stacker-crane.json');
    expect(s.nodes.some((n: Loose) => n.type === 'stacker')).toBe(true);
    expect(validateTwinArtifact({ scenario: s }, { type: 'canvas.twin3d' })).toEqual([]);
  });

  it('accepts line-wrapped base64, as atob does; refuses what atob refuses', () => {
    const files = (b64: string) => validateTwinArtifact({ scenario: line(), files: { 'a.glb': b64 } }).map((i) => i.path);
    for (const ok of ['YWJjZA==', 'YW Jj\nZA==', 'QUJD\r\nREVG\n', 'YWI', 'YQ==']) {
      expect(atob(ok).length, ok).toBeGreaterThan(0);
      expect(files(ok), ok).toEqual([]);
    }
    for (const bad of ['Y', 'YWJjZ', 'YQ=', '=YQ', 'Y*Q=']) {
      expect(() => atob(bad), bad).toThrow();
      expect(files(bad), bad).toEqual(['files["a.glb"]']);
    }
  });

  it('gives a path to each problem', () => {
    const paths = (p: unknown) => validateTwinArtifact(p).map((i) => i.path);
    expect(paths(null)).toEqual(['$']);
    expect(paths([])).toEqual(['$']);
    expect(paths({})).toEqual(['scenario']);
    expect(paths({ scenario: 'x' })).toEqual(['scenario']);
    const bad = line();
    bad.nodes[1].speed = -1;
    expect(paths({ scenario: bad })).toEqual(['scenario.nodes[1].speed']);
    expect(paths({ scenario: line(), title: 3, meshopt: 'yes' })).toEqual(['title', 'meshopt']);
    expect(paths({ scenario: line(), view: { heat: 'bogus', lighting: 'night', speed: 0, view: 'top', dark: 1, colour: 'red' } })).toEqual(['view.colour', 'view.lighting', 'view.heat', 'view.speed', 'view.view', 'view.dark']);
    expect(paths({ scenario: line(), view: { heat: null, lighting: 'studio', speed: 50, view: 'plan', dark: true, bottlenecks: false, autoplay: true } })).toEqual([]);
    expect(paths({ scenario: line(), view: 'plan' })).toEqual(['view']);
    expect(paths({ scenario: line(), models: { load: { src: 'box.glb' } } })).toEqual(['models.load.src']);
    expect(paths({ scenario: line(), models: { load: { src: 'box.glb', lod: [{ distance: 20, src: 'far.glb' }, { distance: -1, src: null }] } }, files: { 'box.glb': 'AAAA' } })).toEqual(['models.load.lod[0].src', 'models.load.lod[1].distance']);
    expect(paths({ scenario: line(), models: { load: { src: 'box.glb' } }, files: { 'box.glb': 'not base64!' } })).toEqual(['files["box.glb"]']);
    expect(paths({ scenario: line(), models: 'x', files: 1 })).toEqual(['files', 'models']);
    // A host may add its own top-level fields: they are ignored.
    expect(paths({ scenario: line(), hostMeta: { by: 'me' } })).toEqual([]);
  });

  it('an unknown node kind is an error at its type, never skipped; a kind registered in this process passes', () => {
    const s = { ...line(), nodes: [...line().nodes, { type: 'robodog', id: 'dog' }] };
    expect(validateScenario(s)).toEqual([{ path: 'nodes[4].type', message: expect.stringMatching(/^must be one of track, /) }]);
    expect(validateTwinArtifact({ scenario: s })).toEqual([{ path: 'scenario.nodes[4].type', message: expect.stringMatching(/^must be one of track, /) }]);
    registerNodeKind({ type: 'robodog', check: () => {}, build: () => ({}) as never });
    expect(validateTwinArtifact({ scenario: s })).toEqual([]);
  });

  it('checks model settings as the viewer does (round 17)', () => {
    const files = { 'a.glb': 'AAAA' };
    const issues = validateTwinArtifact({ scenario: line(), models: { bogus: { src: 'a.glb', scale: 'big' } }, files });
    expect(issues).toEqual([{ path: 'models.bogus.scale', message: expect.stringMatching(/^scale must be a number > 0/) }]);
    expect(validateTwinArtifact({ scenario: line(), models: { load: { src: 'a.glb', colour: 'red', up: 'x' } }, files }).map((i) => i.path)).toEqual(['models.load.colour', 'models.load.up']);
    expect(validateTwinArtifact({ scenario: line(), models: { load: { src: 'a.glb', lod: [{ distance: 5, src: null, extra: 1 }] } }, files }).map((i) => i.path)).toEqual(['models.load.lod[0].extra']);
    expect(validateTwinArtifact({ scenario: line(), models: { load: { src: 'a.glb', scale: [1, 2, 1], rotateY: 90, up: 'z', fit: 'unit', tint: true } }, files })).toEqual([]);
  });

  it('files must be base64 a browser decodes: not empty, whole groups or a valid tail (round 17)', () => {
    const bad = (b64: unknown) => validateTwinArtifact({ scenario: line(), files: { a: b64 } }).map((i) => i.path);
    for (const b of ['', 'A', 'AAAAA', 'AAA==', 'A===', '====', 'AA=A', 'AAAA=', 'not base64!', 5]) expect(bad(b), JSON.stringify(b)).toEqual(['files["a"]']);
    for (const b of ['AAAA', 'AA', 'AA==', 'AAA', 'AAA=', 'aGVsbG8=', 'aGVsbG8']) {
      expect(bad(b), b).toEqual([]);
      expect(() => atob(b)).not.toThrow();
    }
    const pattern = (twinArtifactJsonSchema as Loose).properties.files.additionalProperties;
    for (const b of ['', 'AAAAA', 'AAA==']) expect(b.length >= pattern.minLength && new RegExp(pattern.pattern).test(b), b).toBe(false);
  });

  it('a top-level scenario problem is at scenario.<field>, not scenario.$.<field> (round 17)', () => {
    expect(validateTwinArtifact({ scenario: { ...line(), name: 5 } }).map((i) => i.path)).toEqual(['scenario.name']);
  });

  it('with hostedViewer, equipment-extra nodes are errors (the hosted viewer refuses them); by default they pass (round 17)', () => {
    const s = json('examples/equipment-extra/stacker-crane.json');
    const i = s.nodes.findIndex((n: Loose) => n.type === 'stacker');
    expect(validateTwinArtifact({ scenario: s })).toEqual([]);
    const issues = validateTwinArtifact({ scenario: s }, { hostedViewer: true });
    expect(issues[0]).toEqual({ path: `scenario.nodes[${i}].type`, message: expect.stringMatching(/openwop-viewer\.js does not draw "stacker" nodes/) });
    expect(validateTwinArtifact({ scenario: line() }, { hostedViewer: true })).toEqual([]);
  });

  it("the view's lighting presets are FlowView's", () => {
    expect((twinArtifactJsonSchema as Loose).properties.view.properties.lighting.enum).toEqual([...LIGHTING_PRESETS]);
    for (const lighting of LIGHTING_PRESETS) expect(validateTwinArtifact({ scenario: line(), view: { lighting } })).toEqual([]);
  });
});

describe('schema/twin-artifact-v1.json', () => {
  const file = json('schema/twin-artifact-v1.json');

  it('is the schema the library exports, shipped in the package', () => {
    expect(file).toEqual(JSON.parse(JSON.stringify(twinArtifactJsonSchema)));
    expect(json('package.json').files).toContain('schema');
    expect(json('package.json').exports['./twin']).toEqual({ types: './dist/twin/index.d.ts', import: './dist/twin/index.js' });
  });

  it('takes the scenario from the scenario schemas, which cover every node kind the engine has', () => {
    expect(file.properties.scenario.anyOf).toEqual([{ $ref: 'scenario-v1.json' }, { $ref: 'scenario-extra-v1.json' }]);
    const kindsOf = (f: string) => json(f).properties.nodes.items.oneOf.map((n: Loose) => n.properties.type.const).sort();
    // The core's kinds, as the validator lists them for an unknown type, and equipment-extra's.
    const core = validateScenario({ version: 1, nodes: [{ type: 'zzz', id: 'a' }] })[0]!.message.replace('must be one of ', '').split(', ');
    expect(kindsOf('schema/scenario-v1.json')).toEqual([...core].sort());
    expect(kindsOf('schema/scenario-extra-v1.json')).toEqual([...core, 'stacker', 'cubegrid', 'tugger'].sort());
    expect(file.description).toMatch(/Unknown node kinds are errors, never skipped/);
    expect(file.properties.type.enum).toEqual([...TWIN_ARTIFACT_TYPES]);
  });

  it('matches what validateTwinArtifact accepts, outside the scenario', () => {
    const shell = { ...file, properties: { ...file.properties, scenario: true } };
    const good = { scenario: {}, title: 't', view: { heat: null, lighting: 'flat', speed: 5, view: 'walk', dark: false }, models: { load: { src: 'a.glb', lod: [{ distance: 9, src: null }] } }, files: { 'a.glb': 'AAAA' }, meshopt: true, type: 'canvas.twin3d' };
    expect(checkSchema(shell, good)).toEqual([]);
    expect(checkSchema(shell, { ...good, view: { colour: 'red' } })).toEqual(['$.view: unknown field colour']);
    expect(checkSchema(shell, { title: 't' })).toEqual(['$: missing scenario']);
  });
});

describe('openflow3d/twin', () => {
  it('has no three.js and no DOM', async () => {
    const { build } = await mod('esbuild');
    const r = await build({ entryPoints: [join(root, 'src/twin/index.ts')], bundle: true, write: false, metafile: true, format: 'esm', platform: 'neutral', logLevel: 'silent' });
    const inputs = Object.keys(r.metafile.inputs);
    expect(inputs.some((i) => i.includes('node_modules/three'))).toBe(false);
    expect(inputs.some((i) => i.includes('src/three/'))).toBe(false);
  });
});
