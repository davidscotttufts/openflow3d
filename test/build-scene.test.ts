import { afterAll, describe, expect, it } from 'vitest';
import { distFresh } from './helpers/dist.js';
// Node modules through variables: the project has no Node type declarations.
const mod_ = (m: string) => import(m) as Promise<any>;
const fsMod = await mod_('node:fs');
const { mkdirSync, mkdtempSync, rmSync, writeFileSync } = fsMod;
const { tmpdir } = await mod_('node:os');
const { join } = await mod_('node:path');
const { spawnSync } = await mod_('node:child_process');
const execPath = (globalThis as any).process.execPath as string;
import { goodsToPersonSpec } from '../examples/scenarios/goods-to-person.js';
import { boxMesh, writeGlb } from '../src/assets/index.js';
import { LIGHTING_PRESETS } from '../src/three/lighting.js';
import { VIEW_MODES } from '../src/three/view.js';
import { formatKpi } from '../src/standalone/mount.js';
import { kpiDef } from '../src/scenario/build.js';

describe('KPI units', () => {
  it('standalone page shows percent only for KPIs with unit percent, never by guessing from the value', () => {
    expect(formatKpi(0.5)).toBe('0.5'); // a rate of 0.5/h is not 50%
    expect(formatKpi(0.5, 'perHour')).toBe('0.5');
    expect(formatKpi(0.25, 'percent')).toBe('25%');
    expect(formatKpi(1, 'percent')).toBe('100%');
    expect(formatKpi(0, 'percent')).toBe('0%');
    expect(formatKpi(3.6, 'count')).toBe('4');
    expect(formatKpi(1234.4)).toBe('1,234');
    expect(formatKpi(Number.NaN)).toBe('—');
  });

  it('scenario KPIs carry their unit: count, perHour, percent; mean has none', () => {
    const nodes = new Map();
    expect(kpiDef({ name: 'a', count: 'x' }, nodes).unit).toBe('count');
    expect(kpiDef({ name: 'b', rate: 'x' }, nodes).unit).toBe('perHour');
    expect(kpiDef({ name: 'c', mean: 'x' }, nodes).unit).toBeUndefined();
    expect(kpiDef({ name: 'd', utilisation: 'st' }, nodes).unit).toBe('percent');
  });
});

describe('scene builder', async () => {
  // These need `npm run build` (dist/ and the standalone runtime); skipped before it.
  const mod = await import(/* @vite-ignore */ '../bin/build-scene.mjs' as string).catch(() => null);
  const built = (() => {
    if (!mod || !distFresh()) return false;
    try {
      mod.buildScenePage({ scenario: goodsToPersonSpec() });
      return true;
    } catch {
      return false;
    }
  })();
  const dir = mkdtempSync(join(tmpdir(), 'of3d-build-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it.skipIf(!built)('keeps the lists it checks equal to the renderer’s', () => {
    expect(mod.LIGHTING_PRESETS).toEqual([...LIGHTING_PRESETS]);
    expect(mod.HEAT_KINDS).toEqual(['congestion', 'utilisation']);
    // Every camera view FlowView takes: a page can start in any of them.
    expect(mod.VIEW_MODES).toEqual([...VIEW_MODES]);
    for (const view of VIEW_MODES) expect(() => mod.checkViewOptions({ view })).not.toThrow();
  });

  it.skipIf(!built)('two model files with the same name in different folders both get embedded', () => {
    const glb = (size: number) => writeGlb([boxMesh('b', [0, 0, 0], [size, size, size])]);
    mkdirSync(join(dir, 'a'), { recursive: true });
    mkdirSync(join(dir, 'b'), { recursive: true });
    writeFileSync(join(dir, 'a/tote.glb'), glb(1));
    writeFileSync(join(dir, 'b/tote.glb'), glb(2));
    writeFileSync(join(dir, 'models.json'), JSON.stringify({ 'load:small': 'a/tote.glb', 'load:big': { src: 'b/tote.glb' } }));
    const { html } = mod.buildScenePage({ scenario: goodsToPersonSpec(), modelsFile: join(dir, 'models.json') });
    const json = html.slice(html.indexOf('id="of3d-scene">') + 16, html.indexOf('</script>', html.indexOf('id="of3d-scene">')));
    const data = JSON.parse(json);
    expect(Object.keys(data.files).sort()).toEqual(['a/tote.glb', 'b/tote.glb']);
    expect(data.files['a/tote.glb']).not.toBe(data.files['b/tote.glb']);
    expect(data.models['load:small'].src).toBe('a/tote.glb');
    expect(data.models['load:big'].src).toBe('b/tote.glb');
  });

  it.skipIf(!built)('a name with "<!--<script" stays text: the page keeps its two scripts and its JSON parses', async () => {
    // Without "<" escaped, "<!--<script" puts the parser in script-data-escaped
    // mode, the data script's "</script>" no longer closes it, and the JSON breaks.
    const { JSDOM } = await mod_('jsdom');
    const evil = 'a<!--<script x';
    const spec = { ...goodsToPersonSpec(), name: evil };
    const { html } = mod.buildScenePage({ scenario: spec, title: evil, strings: { paused: evil } });
    const d = new JSDOM(html).window.document;
    expect(d.querySelectorAll('script').length).toBe(2);
    const data = JSON.parse(d.getElementById('of3d-scene')!.textContent!);
    expect(data.scenario.name).toBe(evil);
    expect(data.strings.paused).toBe(evil);
    expect(d.title).toBe(evil);
  });

  // A real Draco GLB (a box from boxMesh, compressed with gltf-transform's `draco` command).
  const dracoGlb = new URL('./fixtures/draco-box.glb', import.meta.url).pathname;
  const cli = new URL('../bin/openflow3d.mjs', import.meta.url).pathname;
  const dracoSays = /slot "load:tote" \(tote\.glb\): the model is Draco-compressed \(KHR_draco_mesh_compression\), which a built page can't decode \(it loads no decoder files\)\. Recompress it with meshopt: openflow3d assets optimize <in\.glb> <out\.glb> \(runs gltfpack\), or gltfpack -cc/;
  const dracoDir = () => {
    const d = mkdtempSync(join(dir, 'draco-'));
    writeFileSync(join(d, 'tote.glb'), fsMod.readFileSync(dracoGlb));
    writeFileSync(join(d, 'scen.json'), JSON.stringify(goodsToPersonSpec()));
    return d;
  };
  const run = (cwd: string, ...args: string[]) => spawnSync(execPath, [cli, ...args], { cwd, encoding: 'utf8', timeout: 55_000 });

  it.skipIf(!built)('a Draco model fails the page build, never the page: builder API', () => {
    const d = dracoDir();
    writeFileSync(join(d, 'models.json'), JSON.stringify({ 'load:tote': 'tote.glb' }));
    expect(() => mod.buildScenePage({ scenario: goodsToPersonSpec(), modelsFile: join(d, 'models.json') })).toThrow(dracoSays);
  }, 60_000);

  it.skipIf(!built)('a Draco model fails the page build, never the page: openflow3d build --models', () => {
    const d = dracoDir();
    writeFileSync(join(d, 'models.json'), JSON.stringify({ 'load:tote': 'tote.glb' }));
    const r = run(d, 'build', 'scen.json', '-o', 'scene.html', '--models', 'models.json');
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(dracoSays);
    expect(fsMod.existsSync(join(d, 'scene.html'))).toBe(false);
  }, 60_000);

  it.skipIf(!built)('a Draco model fails the page build, never the page: models add warns, then build refuses', () => {
    const d = dracoDir();
    const add = run(d, 'models', 'add', 'load:tote', 'tote.glb', '--models', 'models.json');
    expect(add.status).toBe(0); // loadModels can still use it, with a dracoDecoderPath
    expect(add.stderr).toMatch(/warning: tote\.glb: the model is Draco-compressed .*Recompress it with meshopt.*openflow3d build refuses it; loadModels needs \{ dracoDecoderPath \} for it\./);
    const r = run(d, 'build', 'scen.json', '-o', 'scene.html', '--models', 'models.json');
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(dracoSays);
    expect(fsMod.existsSync(join(d, 'scene.html'))).toBe(false);
  }, 60_000);

  it.skipIf(!built)('rejects unknown view settings at build time', () => {
    const scenario = goodsToPersonSpec();
    expect(() => mod.buildScenePage({ scenario, view: { heat: 'hot' } })).toThrow(/heat must be one of congestion, utilisation, not "hot"/);
    expect(() => mod.buildScenePage({ scenario, view: { lighting: 'neon' } })).toThrow(/lighting must be one of daylight, studio, warehouse, flat/);
    expect(() => mod.buildScenePage({ scenario, view: { speed: -1 } })).toThrow(/speed must be a finite number >= 0/);
    expect(() => mod.buildScenePage({ scenario, view: { heat: 'utilisation', lighting: 'studio', speed: 5 } })).not.toThrow();
  });

  it.skipIf(!built)('the CLI rejects --heat and --lighting values the view does not know', () => {
    const file = join(dir, 'scenario.json');
    writeFileSync(file, JSON.stringify(goodsToPersonSpec()));
    const run = (...args: string[]) => spawnSync(execPath, ['bin/openflow3d.mjs', 'build', file, '-o', join(dir, 'out.html'), ...args], { encoding: 'utf8' });
    const heat = run('--heat', 'hot');
    expect(heat.status).toBe(1);
    expect(heat.stderr).toMatch(/--heat must be one of congestion, utilisation, not "hot"/);
    const light = run('--lighting', 'neon');
    expect(light.status).toBe(1);
    expect(light.stderr).toMatch(/--lighting must be one of daylight, studio, warehouse, flat/);
    expect(run('--speed', 'fast').status).toBe(1);
  }, 60_000);

  it.skipIf(!built)('the page does not hide the interactive view inside role="img"', () => {
    const { html } = mod.buildScenePage({ scenario: goodsToPersonSpec() });
    expect(html).toContain('<main id="view"></main>'); // the scene is the page's main landmark
    expect(html).not.toMatch(/id="view"[^>]*role=/);
  });

  it.skipIf(!built)('the standalone scripts leave the KTX2 loader and its zstd decoder out, with a clear error', () => {
    const { readFileSync } = fsMod;
    for (const f of ['openflow3d.js', 'scene.js']) {
      const code: string = readFileSync(new URL(`../dist/standalone/${f}`, import.meta.url), 'utf8');
      expect(code).not.toMatch(/ZSTDDecoder/);
      expect(code).toContain('KTX2 textures need the npm package');
    }
  });
});
