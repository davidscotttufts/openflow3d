// The CLI for bringing your own plant: check, run's sanity warnings, import's
// layer listing and stable ids, assets inspect's units advice, build's slot
// checks, and models add.
import { describe, expect, it } from 'vitest';
import { boxMesh, writeGlb } from '../src/assets/index.js';
import { distFresh } from './helpers/dist.js';
import { runNode } from './helpers/spawn.js';

const mod = (m: string) => import(m) as Promise<any>;
const { mkdtempSync, writeFileSync, readFileSync } = await mod('node:fs');
const { tmpdir } = await mod('node:os');
const { join } = await mod('node:path');

const built = distFresh();
const bin = new URL('../bin/openflow3d.mjs', import.meta.url).pathname;
const dir: string = mkdtempSync(join(tmpdir(), 'of3d-porting-'));
const file = (name: string, content: unknown) => {
  const p = join(dir, name);
  writeFileSync(p, typeof content === 'string' || content instanceof Uint8Array ? content : JSON.stringify(content));
  return p;
};
// Not spawnSync: that stops the test worker for as long as the CLI runs, seconds under load,
// long enough for Vitest's own messages to it to time out (test/helpers/spawn.ts).
const cli = async (...args: string[]): Promise<{ code: number; out: string; err: string }> => {
  const r = await runNode([bin, ...args], { timeout: 55_000, cwd: dir });
  return { code: r.code ?? -1, out: r.out, err: r.err };
};
const cookbook = (f: string) => new URL(`../docs/cookbook/${f}`, import.meta.url).pathname;

const P = (x: number, z: number) => [x, 0.8, z];
const twoStations = (dest: string, kpis = true) => ({
  version: 1,
  duration: 1800,
  nodes: [
    { type: 'source', id: 'in', output: 'main', interval: 20, load: { dest } },
    { type: 'track', id: 'main', path: { start: P(0, 0), segments: [{ to: P(10, 0) }] }, exits: ['pack1', 'pack2'] },
    { type: 'station', id: 'pack1', position: P(10.6, 0), processTime: 15, output: 'out' },
    { type: 'station', id: 'pack2', position: P(10.6, 2), processTime: 15, output: 'out' },
    { type: 'sink', id: 'out' },
    { type: 'sink', id: 'ship' },
  ],
  kpis: kpis ? [{ name: 'Out', rate: 'out.consumed' }] : [],
});

const dxf = (entities: string[]) =>
  ['0', 'SECTION', '2', 'HEADER', '9', '$INSUNITS', '70', '4', '0', 'ENDSEC', '0', 'SECTION', '2', 'ENTITIES', ...entities.flatMap((e) => e.split('|')), '0', 'ENDSEC', '0', 'EOF'].join('\n');

describe.skipIf(!built)('openflow3d CLI: porting a plant', () => {
  it('check: fail (unreachable) exits 1; warn exits 0, or 1 with --strict; JSON; a cookbook scenario passes', async () => {
    const bad = await cli('check', file('unreachable.json', twoStations('ship')));
    expect(bad.code).toBe(1);
    expect(bad.out).toMatch(/✗ fail\s+reachable\s+Loads were sent where they cannot get to: main/);
    expect(bad.out).toMatch(/⚠ warn\s+stations used\s+No load reached pack2/);
    const warn = file('nokpis.json', { ...twoStations('pack1', false), nodes: twoStations('pack1').nodes.map((n) => (n.id === 'main' ? { ...n, exits: ['pack1'] } : n)).filter((n) => n.id !== 'pack2') });
    const w = await cli('check', warn);
    expect(w.code).toBe(0);
    expect(w.out).toMatch(/⚠ warn\s+KPIs\s+The scenario defines no KPIs/);
    expect((await cli('check', warn, '--strict')).code).toBe(1);
    const j = JSON.parse((await cli('check', warn, '--json')).out);
    expect(j.status).toBe('warn');
    expect(j.checks.find((c: { name: string }) => c.name === 'KPIs').status).toBe('warn');
    expect((await cli('check', file('invalid.json', { version: 1, nodes: [{ type: 'sink' }] }))).code).toBe(1);
    const ok = await cli('check', cookbook('stations-along-line.json'), cookbook('spur-station.json'));
    expect(ok.code).toBe(0);
    expect(ok.out).not.toMatch(/✗/);
  }, 60_000);

  it('run prints sanity findings after the KPIs, on stderr; --json carries them', async () => {
    const r = await cli('run', file('unreachable2.json', twoStations('ship')));
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/Out/);
    expect(r.err).toMatch(/✗ reachable: .*main/);
    expect(JSON.parse((await cli('run', file('unreachable3.json', twoStations('ship')), '--json')).out).checks.map((c: { name: string }) => c.name)).toContain('reachable');
  }, 60_000);

  it('import: lists layers, --list-layers, exits 1 with the layers when the filter matches nothing, stable ids by default', async () => {
    const plan = file('plan.dxf', dxf(['0|LINE|5|2A|8|FOERDER|10|0|20|0|11|8000|21|0', '0|INSERT|5|3C|8|ARBEITSPLATZ|2|S|10|8600|20|0|50|0', '0|LINE|5|4D|8|WAND|10|0|20|0|11|1|21|1']));
    const none = await cli('import', plan, '-o', join(dir, 'plan.json'));
    expect(none.code).toBe(1);
    expect(none.err).toMatch(/no conveyor lines found/);
    expect(none.err).toMatch(/FOERDER\s+1\s+1 LINE/);
    expect(none.err).toMatch(/ARBEITSPLATZ\s+1\s+1 INSERT/);
    const nope = await cli('import', plan, '-o', join(dir, 'plan.json'), '--conveyor-layer', '^NOPE$');
    expect(nope.code).toBe(1);
    expect(nope.err).toMatch(/--conveyor-layer \/\^NOPE\$\/i matches no layer/);
    const list = await cli('import', plan, '--list-layers', '--conveyor-layer', 'foerder', '--station-layer', 'arbeit');
    expect(list.code).toBe(0);
    expect(list.out).toMatch(/FOERDER\s+1\s+1 LINE\s+→ conveyors/);
    expect(list.out).toMatch(/ARBEITSPLATZ\s+1\s+1 INSERT\s+→ stations/);
    const ok = await cli('import', plan, '-o', join(dir, 'plan.json'), '--conveyor-layer', 'foerder', '--station-layer', 'arbeit');
    expect(ok.code).toBe(0);
    expect(ok.err).toMatch(/FOERDER.*→ conveyors/);
    const spec = JSON.parse(readFileSync(join(dir, 'plan.json'), 'utf8'));
    expect(spec.nodes.map((n: { id: string }) => n.id)).toEqual(['conveyor-2A', 'conveyor-2A-in', 'station-3C', 'sink']);
    expect((await cli('import', plan, '-o', join(dir, 'plan2.json'), '--conveyor-layer', 'foerder', '--station-layer', 'arbeit', '--ids', 'index')).code).toBe(0);
    expect(JSON.parse(readFileSync(join(dir, 'plan2.json'), 'utf8')).nodes[0].id).toBe('conveyor1');
    expect((await cli('import', plan, '-o', join(dir, 'x.json'), '--ids', 'nope')).code).toBe(1);
  }, 60_000);

  it('assets inspect: a 1200 mm Z-up bench gets scale 0.001 and up z, not 0.01', async () => {
    const bench = file('bench.glb', writeGlb([boxMesh('bench', [0, 0, 0], [1200, 800, 900])]));
    const r = await cli('assets', 'inspect', bench);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/assumed mm, Z-up/);
    expect(r.out).toMatch(/1\.20 × 0\.90 × 0\.80 m/);
    expect(r.out).toMatch(/Suggested models.json entry: \{"src":"<file>","scale":0\.001,"up":"z","offset":\[-0\.6,0,0\.4\]\}/);
    expect(r.out).not.toMatch(/scale 0\.01\b/);
  }, 60_000);

  it('build --models: unknown slots and node:<id> for missing nodes warn with did-you-mean; --strict fails', async () => {
    const scenario = file('line.json', twoStations('pack1'));
    const box = file('box.glb', writeGlb([boxMesh('b', [-0.5, 0, -0.5], [0.5, 1, 0.5])]));
    const models = file('models.json', { opertor: 'box.glb', 'node:pakc1': 'box.glb', 'node:pack2': { src: 'box.glb', up: 'z', rotation: [0, 90, 0] } });
    const r = await cli('build', scenario, '-o', join(dir, 'line.html'), '--models', models);
    expect(r.code).toBe(0);
    expect(r.err).toMatch(/unknown model slot "opertor" is never drawn \(did you mean "operator"\?\)/);
    expect(r.err).toMatch(/"node:pakc1" names node "pakc1", which is not in the scenario \(did you mean "node:pack1"\?\)/);
    expect(r.err).not.toMatch(/pack2/);
    const s = await cli('build', scenario, '-o', join(dir, 'line2.html'), '--models', models, '--strict');
    expect(s.code).toBe(1);
    expect(s.err).toMatch(/opertor/);
  }, 60_000);

  it('models add: writes the inspected fix into models.json, keeps other settings, checks the slot', async () => {
    const bench = file('bench2.glb', writeGlb([boxMesh('bench', [0, 0, 0], [1200, 800, 900])]));
    const scenario = file('line3.json', twoStations('pack1'));
    const r = await cli('models', 'add', 'node:pack1', bench, '--scenario', scenario);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/1\.2 × 0\.9 × 0\.8 m/);
    expect(JSON.parse(readFileSync(join(dir, 'models.json'), 'utf8'))['node:pack1']).toEqual({ src: 'bench2.glb', scale: 0.001, up: 'z', offset: [-0.6, 0, 0.4] });
    // Units and axis given by hand win over the guesses; other settings are kept.
    writeFileSync(join(dir, 'm2.json'), JSON.stringify({ operator: { src: 'old.glb', tint: false } }));
    expect((await cli('models', 'add', 'operator', bench, '--models', 'm2.json', '--units', 'cm', '--up', 'y')).code).toBe(0);
    expect(JSON.parse(readFileSync(join(dir, 'm2.json'), 'utf8')).operator).toEqual({ src: 'bench2.glb', scale: 0.01, offset: [-6, 0, -4.5], tint: false });
    const typo = await cli('models', 'add', 'node:pakc1', bench, '--scenario', scenario);
    expect(typo.code).toBe(1);
    expect(typo.err).toMatch(/did you mean "node:pack1"/);
    expect((await cli('models', 'add', 'opertor', bench)).err).toMatch(/did you mean "operator"/);
  }, 60_000);
});
