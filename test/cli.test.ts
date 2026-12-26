import { describe, expect, it } from 'vitest';
import { distFresh } from './helpers/dist.js';
import { runNode } from './helpers/spawn.js';
import { goodsToPersonSpec } from '../examples/scenarios/goods-to-person.js';

// Node modules through variables: the project has no Node type declarations.
const mod = (m: string) => import(m) as Promise<any>;
const { mkdtempSync, writeFileSync, readFileSync } = await mod('node:fs');
const { tmpdir } = await mod('node:os');
const { join } = await mod('node:path');

// The CLI runs the built library (dist/); CI runs this file again after `npm run build`.
const built = distFresh(); // the built library, up to date (see helpers/dist.ts)
const bin = new URL('../bin/openflow3d.mjs', import.meta.url).pathname;
const dir: string = mkdtempSync(join(tmpdir(), 'of3d-cli-'));
const file = (name: string, content: unknown) => {
  const p = join(dir, name);
  writeFileSync(p, typeof content === 'string' ? content : JSON.stringify(content));
  return p;
};
// Not spawnSync: that stops the test worker for as long as the CLI runs, seconds under load,
// long enough for Vitest's own messages to it to time out (test/helpers/spawn.ts).
const cli = async (...args: string[]): Promise<{ code: number; out: string; err: string }> => {
  const r = await runNode([bin, ...args], { timeout: 55_000 });
  return { code: r.code ?? -1, out: r.out, err: r.err };
};
const fixture = (f: string) => new URL(`./fixtures/dxf/${f}`, import.meta.url).pathname;

const line = (kpis: unknown[]) => ({
  version: 1,
  name: 'Line',
  duration: 600,
  nodes: [
    { type: 'source', id: 'src', output: 'belt', interval: 5 },
    { type: 'track', id: 'belt', path: { start: [0, 0.8, 0], segments: [{ straight: 6 }] }, exits: ['snk'] },
    { type: 'sink', id: 'snk' },
  ],
  kpis,
});

describe.skipIf(!built)('openflow3d CLI', () => {
  const good = file('good.json', goodsToPersonSpec());
  const typo = file('typo.json', line([{ name: 'Out / h', rate: 'snk.in' }]));
  const invalid = file('invalid.json', { version: 1, nodes: [{ type: 'sink' }, { type: 'track', id: 't', speed: -1 }] });
  const notJson = file('broken.json', '{ "version": 1, ');

  it('help, unknown commands and unknown options', async () => {
    expect((await cli('--help')).code).toBe(0);
    expect((await cli('--help')).out).toMatch(/Usage:/);
    expect((await cli('frobnicate')).code).toBe(1);
    const r = await cli('run', good, '--frob', '1');
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/unknown option --frob/);
    expect((await cli('run', good, '--duration', 'abc')).err).toMatch(/--duration must be/);
  }, 60_000);

  it('validate: good, invalid, not JSON, missing file', async () => {
    expect((await cli('validate', good))).toMatchObject({ code: 0, out: expect.stringMatching(/✓/) });
    const bad = await cli('validate', invalid);
    expect(bad.code).toBe(1);
    expect(bad.out).toMatch(/nodes\[0\]\.id/);
    expect(bad.out).toMatch(/nodes\[1\]\.path/);
    expect((await cli('validate', notJson))).toMatchObject({ code: 1, err: expect.stringMatching(/not valid JSON/) });
    expect((await cli('validate', join(dir, 'nope.json'))).code).toBe(1);
  }, 60_000);

  it('warns about a KPI that reads a counter nothing records; --strict makes it an error', async () => {
    const v = await cli('validate', typo);
    expect(v.code).toBe(0);
    expect(v.err).toMatch(/kpis\[0\]\.rate: .*snk\.in.*snk\.consumed/);
    expect((await cli('validate', typo, '--strict')).code).toBe(1);
    const r = await cli('run', typo, '--duration', '60');
    expect(r.code).toBe(0);
    expect(r.err).toMatch(/snk\.consumed/);
    expect((await cli('run', typo, '--strict')).code).toBe(1);
  }, 60_000);

  it('run: text and JSON output, CSV, and a bad scenario', async () => {
    const r = await cli('run', good, '--duration', '600', '--seed', '3');
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/600 s simulated/);
    expect(r.out).toMatch(/Lines picked \/ h/);
    const j = JSON.parse((await cli('run', good, '--duration', '600', '--seed', '3', '--json')).out);
    expect(Object.keys(j.kpis)).toContain('Orders completed');
    const csv = join(dir, 'k.csv');
    expect((await cli('run', good, '--duration', '300', '--csv', csv, '--every', '60')).code).toBe(0);
    expect(readFileSync(csv, 'utf8').trim().split('\n')).toHaveLength(6);
    // A run that ends between samples still gets its final figures, in an end-of-run row.
    expect((await cli('run', good, '--duration', '330', '--csv', csv, '--every', '60')).code).toBe(0);
    const rows = readFileSync(csv, 'utf8').trim().split('\n');
    expect(rows).toHaveLength(7);
    expect(rows.at(-2)!.split(',')[0]).toBe('300');
    expect(rows.at(-1)!.split(',')[0]).toBe('330');
    expect((await cli('run', invalid)).code).toBe(1);
  }, 60_000);

  it('run --limits: what limits each aisle, added to --json and nothing else changed', async () => {
    const plain = (await cli('run', good, '--duration', '300', '--json')).out;
    const r = await cli('run', good, '--duration', '300', '--json', '--limits');
    expect(r.code).toBe(0);
    const j = JSON.parse(r.out);
    const { aisles, ...rest } = j;
    expect(JSON.stringify(rest, null, 2)).toBe(plain.trim());
    const a = aisles.aisle;
    expect(a.limitedBy.length).toBeGreaterThan(0);
    expect(Object.keys(a.groups)).toEqual(['shuttles', 'lifts', 'front']);
    expect(a.perShuttle.storagesPerHour).toEqual(a.perLevel.storagesPerHour);
    const text = await cli('run', good, '--duration', '300', '--limits');
    expect(text.out).toMatch(/aisle aisle limited by .+; storages \+ retrievals \/h per level/);
  }, 60_000);

  it('run --limits: each lift group, added to --json as "liftGroups" and nothing else changed', async () => {
    const f = new URL('../docs/cookbook/lift-groups.json', import.meta.url).pathname;
    const plain = (await cli('run', f, '--duration', '600', '--json')).out;
    const r = await cli('run', f, '--duration', '600', '--json', '--limits');
    expect(r.code).toBe(0);
    const { liftGroups, aisles, ...rest } = JSON.parse(r.out);
    expect(JSON.stringify(rest, null, 2)).toBe(plain.trim());
    expect(aisles).toEqual({});
    expect(liftGroups).toHaveLength(1);
    expect(liftGroups[0]).toMatchObject({ group: 'down', rule: 'shortestQueue', reassigned: 0 });
    expect(liftGroups[0].members.map((m: { id: string }) => m.id)).toEqual(['lift-a.L2.in', 'lift-b.L2.in']);
    expect(liftGroups[0].assigned).toBe(rest.counters['down.assigned']);
    const text = await cli('run', f, '--duration', '600', '--limits');
    expect(text.out).toMatch(/lift group down \(shortestQueue\): \d+ loads given, 0 chosen again, wait for the carriage [\d.]+ s; lift-a\.L2\.in \d+ given, \d+ waiting, \d+% busy; lift-b\.L2\.in \d+ given/);
    expect(text.out).not.toMatch(/no storage aisles/);
  }, 60_000);

  it('compare: one seed by default, paired replications with --seeds', async () => {
    const b = file('b.json', goodsToPersonSpec({ stations: 4 }));
    const one = await cli('compare', good, b, '--duration', '600');
    expect(one.code).toBe(0);
    expect(one.out).toMatch(/\(baseline\)/);
    const many = await cli('compare', good, b, '--duration', '600', '--seeds', '1-3');
    expect(many.code).toBe(0);
    expect(many.out).toMatch(/3 seeds \(1–3\), paired by seed/);
    expect(many.out).toMatch(/±/);
    const j = JSON.parse((await cli('compare', good, b, '--duration', '600', '--seeds', '3', '--json')).out);
    expect(j.seeds).toEqual([1, 2, 3]);
    expect(j.variants[0].diffs[0]).toHaveProperty('significant');
    expect((await cli('compare', good, b, '--seeds', '1')).code).toBe(1);
    expect((await cli('compare', good, b, '--seeds', '1-3', '--seed', '2')).code).toBe(1);
    expect((await cli('compare', good)).code).toBe(1);
    expect((await cli('compare', good, invalid)).code).toBe(1);
  }, 60_000);

  it('import: a DXF plan, a DWG, and a layout that does not make a valid scenario', async () => {
    const out = join(dir, 'imported.json');
    const r = await cli('import', fixture('r12-polyline.dxf'), '-o', out);
    expect(r.code).toBe(0);
    expect((await cli('validate', out)).code).toBe(0);
    const dwg = await cli('import', fixture('drawing.dwg'), '-o', out);
    expect(dwg.code).toBe(1);
    expect(dwg.err).toMatch(/DWG is not supported/);
    const layout = file('layout.json', { conveyors: [{ points: [[0, 0], [5, 0]] }], stations: [{ at: [6, 0], processTime: -1 }] });
    const bad = await cli('import', layout, '-o', join(dir, 'bad.json'));
    expect(bad.code).toBe(1);
    expect(bad.err).toMatch(/not a valid scenario/);
  }, 60_000);

  it('schema prints the JSON Schema', async () => {
    const r = await cli('schema');
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out).properties.nodes).toBeDefined();
  }, 60_000);
});
