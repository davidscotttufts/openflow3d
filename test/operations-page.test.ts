// `openflow3d build --operations`: one offline page that runs the scenario with its operations file.
// These need `npm run build` (skipped before it).
import { afterAll, describe, expect, it } from 'vitest';
import { distFresh } from './helpers/dist.js';
// Node modules through variables: the project has no Node type declarations.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mod = (m: string) => import(m) as Promise<any>;
const { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = await mod('node:fs');
const { tmpdir } = await mod('node:os');
const { join } = await mod('node:path');
const { spawnSync } = await mod('node:child_process');
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const execPath = (globalThis as any).process.execPath as string;

const site = 'examples/operations/person-to-goods.json';
const ops = 'examples/operations/person-to-goods-operations.json';

describe.skipIf(!distFresh())('a page with an operations file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'of3d-ops-page-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const build = (out: string, ...more: string[]) => spawnSync(execPath, ['bin/openflow3d.mjs', 'build', site, '-o', out, ...more], { encoding: 'utf8', timeout: 55_000 });

  it('holds the file and the script that runs it; a page without one does not', () => {
    const out = join(dir, 'site.html');
    const r = build(out, '--operations', ops);
    expect([r.status, r.stderr]).toEqual([0, '']);
    const html = readFileSync(out, 'utf8');
    expect(html).toContain("default-src 'none'");
    const data = JSON.parse(/<script[^>]*id="of3d-scene"[^>]*>([\s\S]*?)<\/script>/.exec(html)![1]!);
    expect(data.operations).toEqual(JSON.parse(readFileSync(ops, 'utf8')));
    const runtime = readFileSync('dist/standalone/scene-operations.js', 'utf8').slice(0, 2000);
    expect(html).toContain(runtime);
    const plain = join(dir, 'plain.html');
    expect(build(plain).status).toBe(0);
    expect(readFileSync(plain, 'utf8')).not.toContain('planned-paths');
  }, 60_000);

  it('carries a proof of both files, and refuses one of the scenario alone', () => {
    const proof = join(dir, 'proof.json');
    const alone = join(dir, 'alone.json');
    const cli = (...a: string[]) => spawnSync(execPath, ['bin/openflow3d.mjs', ...a], { encoding: 'utf8', timeout: 55_000 });
    const quick = ['--seeds', '1,2', '--duration', '600'];
    cli('prove', site, '--operations', ops, '-o', proof, ...quick);
    cli('prove', site, '-o', alone, ...quick);
    const out = join(dir, 'proved.html');
    const r = build(out, '--operations', ops, '--proof', proof);
    expect([r.status, r.stderr]).toEqual([0, '']);
    const data = JSON.parse(/<script[^>]*id="of3d-scene"[^>]*>([\s\S]*?)<\/script>/.exec(readFileSync(out, 'utf8'))![1]!);
    expect(data.proof.operations.digest).toMatch(/^[0-9a-f]{64}$/);
    expect(build(join(dir, 'no.html'), '--operations', ops, '--proof', alone).stderr).toMatch(/does not hold for .*person-to-goods\.json with .*operations\.json/);
    expect(build(join(dir, 'no.html'), '--proof', proof).stderr).toMatch(/does not hold/);
    expect(existsSync(join(dir, 'no.html'))).toBe(false);
  }, 60_000);

  it('carries a film, with the script that shows both', () => {
    const film = join(dir, 'film.json');
    writeFileSync(film, JSON.stringify({ cinema: 1, sky: { hour: 10 } }));
    const out = join(dir, 'film.html');
    const r = build(out, '--operations', ops, '--cinema', film);
    expect([r.status, r.stderr]).toEqual([0, '']);
    const html = readFileSync(out, 'utf8');
    expect(html).toContain(readFileSync('dist/standalone/scene-operations-cinema.js', 'utf8').slice(0, 2000));
    expect(html).toContain('"cinema":{');
  }, 60_000);

  it('refuses a file that does not fit, and writes nothing', () => {
    const out = join(dir, 'bad.html');
    const bad = join(dir, 'bad.json');
    writeFileSync(bad, JSON.stringify({ operations: 1, docks: { nowhere: {} } }));
    expect(build(out, '--operations', bad).stderr).toContain('nowhere');
    expect(build(out, '--operations', ops, '--cinema', ops).status).not.toBe(0);
    expect(build(out, '--operations', ops, '--proof', ops).status).not.toBe(0);
    expect(existsSync(out)).toBe(false);
  }, 60_000);

  it('never overwrites the operations file', () => {
    const own = join(dir, 'own.html');
    writeFileSync(own, readFileSync(ops, 'utf8'));
    expect(build(own, '--operations', own).stderr).toMatch(/is the input file/);
    expect(JSON.parse(readFileSync(own, 'utf8')).operations).toBe(1);
  }, 60_000);

});
