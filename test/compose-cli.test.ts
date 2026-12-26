// `openflow3d compose` and `openflow3d merge`: the example site composed from its
// fragment files, errors as a list, and merges with and without conflicts.
// Runs the built CLI (dist/).
import { describe, expect, it } from 'vitest';
import { distFresh } from './helpers/dist.js';
import { runNode } from './helpers/spawn.js';

const mod = (m: string) => import(m) as Promise<any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const { mkdtempSync, writeFileSync, readFileSync, existsSync } = await mod('node:fs');
const { tmpdir } = await mod('node:os');
const { join } = await mod('node:path');

const built = distFresh();
const bin = new URL('../bin/openflow3d.mjs', import.meta.url).pathname;
const dir: string = mkdtempSync(join(tmpdir(), 'of3d-compose-'));
const at = (f: string) => join(dir, f);
const example = (f: string) => new URL(`../examples/compose/${f}`, import.meta.url).pathname;
const cli = async (...args: string[]) => {
  const r = await runNode([bin, ...args], { timeout: 55_000 });
  return { code: r.code ?? -1, out: r.out, err: r.err };
};
const write = (f: string, v: unknown) => (writeFileSync(at(f), JSON.stringify(v)), at(f));

describe.skipIf(!built)('openflow3d compose', () => {
  it('composes the example site into a scenario that passes check, the same as written by hand', async () => {
    const r = await cli('compose', example('site.json'), '-o', at('line.json'));
    expect(r.code).toBe(0);
    expect(r.err).toContain('7 nodes');
    const composed = JSON.parse(readFileSync(at('line.json'), 'utf8'));
    const hand = JSON.parse(readFileSync(new URL('./fixtures/compose/packing-line-by-hand.json', import.meta.url), 'utf8'));
    expect(composed.nodes).toEqual(hand.nodes);
    const c = await cli('check', at('line.json'));
    expect(c.code).toBe(0);
    expect(c.out).toContain('connected');
    // Without -o it prints the scenario.
    const p = await cli('compose', example('site.json'));
    expect(JSON.parse(p.out)).toEqual(composed);
  }, 60_000);

  it('lists every problem and exits 1', async () => {
    const site = JSON.parse(readFileSync(example('site.json'), 'utf8'));
    site.use[1].at = [8.5, 0, 0];
    site.use.push({ id: 'x', fragment: 'dispach' });
    site.fragments.infeed = example('infeed.json');
    site.fragments.dispatch = example('dispatch.json');
    site.fragments['pack-cell'] = example('pack-cell.json');
    const r = await cli('compose', write('bad-site.json', site), '-o', at('never.json'));
    expect(r.code).toBe(1);
    expect(r.err).toContain('use[3].fragment: unknown fragment "dispach" (did you mean "dispatch"?)');
    expect(r.err).toContain('connect[0]: port mismatch: "in.out" ends at [8, 0.8, 0] heading 0°, "cell.in" starts at [8.5, 0.8, 0] heading 0°: a gap of 0.5 m (tolerance 0.01 m)');
    expect(existsSync(at('never.json'))).toBe(false);
    const missing = await cli('compose', write('missing.json', { compose: 1, kind: 'site', fragments: { f: 'nope.json' }, use: [{ id: 'a', fragment: 'f' }] }));
    expect(missing.code).toBe(1);
    expect(missing.err).toMatch(/fragments\.f: could not read "nope\.json": no such file .*nope\.json/);
  }, 60_000);
});

describe.skipIf(!built)('openflow3d compose, a site of bricks', () => {
  it('composes a site whose brick names a node of another brick, and names the field when the node is missing', async () => {
    const { bricksSite } = await import('./helpers/bricks-site.js');
    const r = await cli('compose', write('bricks.json', bricksSite('end:done')), '-o', at('bricks-scenario.json'));
    expect(r.err).toContain('4 nodes');
    expect(r.code).toBe(0);
    const scenario = JSON.parse(readFileSync(at('bricks-scenario.json'), 'utf8'));
    expect(scenario.nodes[0].load.dest).toBe('end:done');
    expect((await cli('check', at('bricks-scenario.json'))).code).toBe(0);
    const bad = await cli('compose', write('bricks-bad.json', bricksSite('end:don')));
    expect(bad.code).toBe(1);
    expect(bad.err).toMatch(/fragments\.feed-[^:]+\.nodes\[0\]\.load\.dest: "\/end:don" names a node the composed site does not have \(did you mean "\/end:done"\?\)/);
  }, 60_000);
});

describe.skipIf(!built)('openflow3d merge', () => {
  const base = { version: 1, nodes: [{ type: 'source', id: 's', output: 't', rate: 60 }, { type: 'track', id: 't', path: { start: [0, 0.8, 0], segments: [{ straight: 4 }] }, speed: 1, exits: ['k'] }, { type: 'sink', id: 'k' }] };
  const change = (f: (s: any) => void) => { // eslint-disable-line @typescript-eslint/no-explicit-any
    const s = JSON.parse(JSON.stringify(base));
    f(s);
    return s;
  };
  const b = write('base.json', base);

  it('merges different fields cleanly into -o', async () => {
    const o = write('ours.json', change((s) => (s.nodes[1].speed = 2)));
    const t = write('theirs.json', change((s) => (s.nodes[0].rate = 90)));
    const r = await cli('merge', b, o, t, '-o', at('merged.json'));
    expect(r.code).toBe(0);
    expect(r.err).toContain('Merged cleanly');
    const m = JSON.parse(readFileSync(at('merged.json'), 'utf8'));
    expect([m.nodes[0].rate, m.nodes[1].speed]).toEqual([90, 2]);
  }, 60_000);

  it('lists conflicts and writes nothing, unless --prefer takes a side', async () => {
    const o = write('ours2.json', change((s) => (s.nodes[1].speed = 2)));
    const t = write('theirs2.json', change((s) => (s.nodes[1].speed = 3)));
    const r = await cli('merge', b, o, t, '-o', at('merged2.json'));
    expect(r.code).toBe(1);
    expect(r.err).toContain('✗ nodes[id=t].speed: both-changed; ours 2, theirs 3, base 1');
    expect(r.err).toContain('1 conflict: nothing written');
    expect(existsSync(at('merged2.json'))).toBe(false);
    const p = await cli('merge', b, o, t, '-o', at('merged2.json'), '--prefer', 'theirs');
    expect(p.code).toBe(0);
    expect(p.err).toContain('(took theirs)');
    expect(JSON.parse(readFileSync(at('merged2.json'), 'utf8')).nodes[1].speed).toBe(3);
    const j = await cli('merge', b, o, t, '--json');
    expect(JSON.parse(j.out)).toMatchObject({ merged: null, clean: false, conflicts: [{ path: 'nodes[id=t].speed', kind: 'both-changed', base: 1, ours: 2, theirs: 3 }] });
    const bad = await cli('merge', b, o, t, '--prefer', 'mine');
    expect(bad.err).toContain('--prefer must be "ours" or "theirs", not "mine"');
    expect((await cli('merge', b, o)).err).toContain('give three scenario files');
  }, 60_000);
});
