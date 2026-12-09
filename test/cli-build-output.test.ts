import { describe, expect, it } from 'vitest';
import { distFresh } from './helpers/dist.js';

// `openflow3d build` must never write its page over one of its inputs.
// The CLI runs in a child process, awaited (not spawnSync), so the Vitest worker stays free.
const mod = (m: string) => import(m) as Promise<any>;
const { execFile } = await mod('node:child_process');
const { mkdtempSync, writeFileSync, readFileSync, existsSync } = await mod('node:fs');
const { tmpdir } = await mod('node:os');
const { join } = await mod('node:path');
const node = (globalThis as any).process.execPath as string;

const built = distFresh();
const bin = new URL('../bin/openflow3d.mjs', import.meta.url).pathname;
const dir: string = mkdtempSync(join(tmpdir(), 'of3d-build-out-'));
const cli = (...args: string[]): Promise<{ code: number; out: string; err: string }> =>
  new Promise((done) =>
    execFile(node, [bin, ...args], { encoding: 'utf8', timeout: 55_000 }, (e: { code?: number } | null, out: string, err: string) => done({ code: e ? (e.code ?? 1) : 0, out, err })),
  );

const scenario = JSON.stringify({
  version: 1,
  name: 'Line',
  duration: 60,
  nodes: [
    { type: 'source', id: 'src', output: 'belt', interval: 5 },
    { type: 'track', id: 'belt', path: { start: [0, 0.8, 0], segments: [{ straight: 6 }] }, exits: ['snk'] },
    { type: 'sink', id: 'snk' },
  ],
});

describe.skipIf(!built)('openflow3d build output path', () => {
  it('refuses -o naming the input scenario, and leaves the scenario as it was', async () => {
    const p = join(dir, 'line.json');
    writeFileSync(p, scenario);
    const r = await cli('build', p, '-o', p);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/the output is the input file .*line\.json; write the page to another file/);
    expect(readFileSync(p, 'utf8')).toBe(scenario);
  }, 60_000);

  it('refuses the same file under another spelling of its path, and an output that is not .html', async () => {
    const p = join(dir, 'line2.json');
    writeFileSync(p, scenario);
    const r = await cli('build', p, '-o', join(dir, '.', 'line2.json'));
    expect(r.code).toBe(1);
    expect(readFileSync(p, 'utf8')).toBe(scenario);
    const txt = join(dir, 'page.txt');
    const r2 = await cli('build', p, '-o', txt);
    expect(r2.code).toBe(1);
    expect(r2.err).toMatch(/page\.txt: the output must end in \.html \(it is a web page\)/);
    expect(existsSync(txt)).toBe(false);
  }, 60_000);

  it('still writes a page to an .html output', async () => {
    const p = join(dir, 'line3.json');
    writeFileSync(p, scenario);
    const out = join(dir, 'line3.html');
    const r = await cli('build', p, '-o', out);
    expect(r.code).toBe(0);
    expect(readFileSync(out, 'utf8')).toMatch(/^<!DOCTYPE html>/i);
  }, 60_000);
});
