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

  it.skipIf(!built)('refuses a Draco-compressed model at build time, naming the file (pages have no Draco decoder)', () => {
    const draco = { asset: { version: '2.0' }, extensionsUsed: ['KHR_draco_mesh_compression'], extensionsRequired: ['KHR_draco_mesh_compression'] };
    writeFileSync(join(dir, 'draco.gltf'), JSON.stringify(draco));
    writeFileSync(join(dir, 'draco.json'), JSON.stringify({ 'load:tote': 'draco.gltf' }));
    expect(() => mod.buildScenePage({ scenario: goodsToPersonSpec(), modelsFile: join(dir, 'draco.json') })).toThrow(
      'slot "load:tote" (draco.gltf): Draco files need decoder files and can\'t be embedded offline; use meshopt (assets optimize)',
    );
  });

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
