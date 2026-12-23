import { describe, expect, it } from 'vitest';
import { distFresh } from './helpers/dist.js';
import { runAsync, runNode } from './helpers/spawn.js';

// Node modules through variables: the project has no Node type declarations.
const mod = (m: string) => import(m) as Promise<any>;
const { readFileSync, existsSync } = await mod('node:fs');
const { dirname, join, normalize } = await mod('node:path');

const built = distFresh(); // the built library, up to date (see helpers/dist.ts)
const root = new URL('..', import.meta.url).pathname;
const bin = (name: string) => new URL(`../bin/${name}.mjs`, import.meta.url).pathname;
const cli = async (...args: string[]) => {
  const r = await runNode([bin('openflow3d'), ...args], { timeout: 55_000 });
  return { code: r.code ?? -1, out: r.out, err: r.err };
};

describe('openflow3d <command> --help', () => {
  it.each([
    ['run', '--help'],
    ['check', '--help'],
    ['prove', '-h'],
    ['try-changes', '--help'],
    ['delay-impact', '--help'],
    ['plan-capacity', '--help'],
    ['studio', '-h'],
    ['usd', '--help'],
  ])('%s %s prints that command’s usage and exits 0', async (cmd, flag) => {
    const r = await cli(cmd, flag);
    expect(r.err).toBe('');
    expect(r.code).toBe(0);
    expect(r.out.startsWith(`Usage:\n  openflow3d ${cmd} `)).toBe(true);
    // Only this command's usage lines, not the whole help.
    const usageLines = r.out.split('\n').filter((l) => /^ {2}openflow3d /.test(l));
    expect(usageLines.length).toBeGreaterThan(0);
    for (const l of usageLines) expect(l.startsWith(`  openflow3d ${cmd} `)).toBe(true);
    expect(r.out).toContain('openflow3d --help');
  });

  it('plan-capacity --help says what --hours stands in for (it stopped mid-sentence)', async () => {
    const r = await cli('plan-capacity', '--help');
    expect(r.code).toBe(0);
    expect(r.out.replace(/\s+/g, ' ')).toContain('--hours: operating hours of a period without its own `hours` column;');
  });

  it('--help after other arguments, and the multi-line usage of bundle', async () => {
    const r = await cli('prove', 'missing.json', '--seeds', '1-3', '--help');
    expect(r.code).toBe(0);
    expect(r.out).toContain('openflow3d prove <scenario.json>');
    const b = await cli('bundle', '--help');
    expect(b.code).toBe(0);
    for (const sub of ['keys', 'create', 'verify', 'open']) expect(b.out).toContain(`openflow3d bundle ${sub} `);
  });

  it('an unknown option is still an error', async () => {
    const r = await cli('run', '--bogus');
    expect(r.code).toBe(1);
    expect(r.err).toContain('unknown option --bogus');
  });

  it.each(['openflow3d-mcp', 'openflow3d-env'])('%s --help prints its usage and exits 0', async (name) => {
    const r = await runNode([bin(name), '--help'], { timeout: 55_000 });
    expect(r.code).toBe(0);
    expect(r.out).toContain(`Usage: ${name}`);
  });
});

describe('a missing three', () => {
  const peer: string = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).peerDependencies.three;

  it('openflow3d usd says to install three, with the supported range', async () => {
    expect(built).toBe(true);
    const scenario = join(root, 'examples/scenarios/goods-to-person.json');
    const noThree = new URL('./fixtures/no-three.mjs', import.meta.url).pathname;
    const r = await runNode(['--import', noThree, bin('openflow3d'), 'usd', scenario, '--animate', '--end', '5', '--estimate'], { timeout: 55_000 });
    expect(r.code).toBe(1);
    expect(r.err).toContain(`openflow3d usd needs three.js`);
    expect(r.err).toContain(`npm install "three@${peer}"`);
    expect(r.err).not.toContain('Cannot find package');
  });

  it('only a missing three itself gets the hint; other errors pass through', async () => {
    const { importNeedingThree, isMissingThree, THREE_RANGE } = await mod(bin('need-three'));
    expect(THREE_RANGE).toBe(peer);
    const missing = (name: string) => Object.assign(new Error(`Cannot find package '${name}' imported from /x.js`), { code: 'ERR_MODULE_NOT_FOUND' });
    expect(isMissingThree(missing('three'))).toBe(true);
    expect(isMissingThree(missing('three/examples/jsm/loaders/GLTFLoader.js'))).toBe(true);
    expect(isMissingThree(missing('three-gpu-pathtracer'))).toBe(false);
    expect(isMissingThree(new Error("Cannot find package 'three'"))).toBe(false); // no code: not a resolution error
    const fail = (msg: string) => {
      throw new Error(`FAIL ${msg}`);
    };
    await expect(importNeedingThree('x', () => Promise.reject(missing('three')), fail)).rejects.toThrow(`FAIL x needs three.js, an optional peer dependency that is not installed: npm install "three@${peer}"`);
    await expect(importNeedingThree('x', () => Promise.reject(new SyntaxError('bad')), fail)).rejects.toThrow('bad');
    await expect(importNeedingThree('x', async () => 42, fail)).resolves.toBe(42);
  });
});

describe('published source maps', () => {
  it('every .map in the package carries its sources or points at shipped files', async () => {
    expect(built).toBe(true);
    const r = await runAsync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { cwd: root, timeout: 120_000 });
    expect(r.code).toBe(0);
    const files = new Set<string>(JSON.parse(r.out)[0].files.map((f: { path: string }) => f.path));
    const maps = [...files].filter((f) => f.endsWith('.map'));
    expect(maps.length).toBeGreaterThan(0);
    const unresolved: string[] = [];
    for (const m of maps) {
      const map = JSON.parse(readFileSync(join(root, m), 'utf8')) as { sources: string[]; sourcesContent?: (string | null)[]; sourceRoot?: string };
      map.sources.forEach((s, i) => {
        if (typeof map.sourcesContent?.[i] === 'string') return;
        const shipped = normalize(join(dirname(m), map.sourceRoot ?? '', s));
        if (!files.has(shipped) || !existsSync(join(root, shipped))) unresolved.push(`${m}: ${s}`);
      });
    }
    expect(unresolved.slice(0, 5)).toEqual([]);
  }, 150_000);
});
