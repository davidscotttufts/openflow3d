// Regrade 8 fixes for the CLI and MCP: an option missing its value doesn't take
// the next option; build --target openwop-plugin refuses the flags it doesn't
// read; check reads every file before it reports; a proof's settings are held
// to SCENARIO_LIMITS by build --proof, verify and MCP build_scene_page.
import { describe, expect, it } from 'vitest';
import { proofDigest, proveScenario } from '../src/ai/proof.js';
import { distFresh } from './helpers/dist.js';
import { runNode } from './helpers/spawn.js';

const mod = (m: string) => import(m) as Promise<any>;
const proc = (globalThis as any).process;
const { mkdtempSync, writeFileSync, readFileSync, readdirSync, realpathSync } = await mod('node:fs');
const { tmpdir } = await mod('node:os');
const { join } = await mod('node:path');
const { spawn } = await mod('node:child_process');
const { createInterface } = await mod('node:readline');

const root = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const bin = `${root}/bin/openflow3d.mjs`;
const dir: string = realpathSync(mkdtempSync(join(tmpdir(), 'of3d-r8c-')));
const at = (name: string) => join(dir, name);
/** The CLI run in `dir`, so a stray output file would land there. */
const cli = (...args: string[]) => runNode([bin, ...args], { cwd: dir, timeout: 60_000 });

const P = (x: number, z: number) => [x, 0.8, z];
const line = {
  version: 1,
  name: 'cli line',
  duration: 300,
  nodes: [
    { type: 'source', id: 'src', output: 'belt', interval: { exp: 20 } },
    { type: 'track', id: 'belt', path: { start: P(0, 0), segments: [{ straight: 6 }] }, exits: ['pack'] },
    { type: 'station', id: 'pack', position: P(7, 0), processTime: 12, output: 'out' },
    { type: 'sink', id: 'out' },
  ],
  kpis: [{ name: 'Shipped / h', rate: 'out.consumed' }],
};
writeFileSync(at('s.json'), JSON.stringify(line));
/** An honest proof with its duration set to 1e9 s (31 years) and a new digest: what anyone can make. */
const long = (() => {
  const p = JSON.parse(JSON.stringify(proveScenario(line, { seeds: [1, 2], duration: 300, selfTest: false })));
  p.settings.duration = 1e9;
  p.digest = proofDigest(p);
  return p;
})();
writeFileSync(at('long.json'), JSON.stringify(long));

describe.skipIf(!distFresh())('CLI: an option missing its value is an error, not the next option (finding 4)', () => {
  it('run --csv --json and --history --strict: "needs a value", and no file named after the option', async () => {
    for (const [flag, next] of [['--csv', '--json'], ['--history', '--strict'], ['-o', '--json']] as const) {
      const r = await cli(...(flag === '-o' ? ['prove', 's.json', '--seeds', '1'] : ['run', 's.json', '--duration', '60']), flag, next);
      expect(r.code, `${flag} ${next}: ${r.out}`).toBe(1);
      expect(r.err).toContain(`${flag} needs a value`);
    }
    expect(readdirSync(dir).filter((f: string) => f.startsWith('-'))).toEqual([]);
  }, 120_000);

  it('a value that is not an option still works, and a negative number is still a value (then checked)', async () => {
    const r = await cli('run', 's.json', '--duration', '60', '--csv', 'k.csv');
    expect(r.code, r.err).toBe(0);
    expect(readFileSync(at('k.csv'), 'utf8')).toMatch(/^t,Shipped \/ h\n60,/);
    expect((await cli('run', 's.json', '--warmup', '-5')).err).not.toMatch(/needs a value/);
  }, 120_000);
});

describe.skipIf(!distFresh())('CLI: build --target openwop-plugin reads only -o (finding 6)', () => {
  it('--dark and --proof are errors, as --help says of every unread flag', async () => {
    for (const extra of [['--dark'], ['--proof', 'long.json'], ['--title', 'x']]) {
      const r = await cli('build', '--target', 'openwop-plugin', '-o', 'wop.html', ...extra);
      expect(r.code, extra.join(' ')).toBe(1);
      expect(r.err).toContain(`${extra[0]} does not apply to build --target openwop-plugin`);
    }
    expect(readdirSync(dir)).not.toContain('wop.html');
    expect((await cli('--help')).out).toMatch(/Every flag is checked, and one a command does not read/);
  }, 120_000);
});

describe.skipIf(!distFresh())('CLI: check reads every file first (nit)', () => {
  it('a missing second file is an error before the first file is reported', async () => {
    const r = await cli('check', 's.json', 'missing.json', '--duration', '60');
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/missing\.json/);
    expect(r.out).toBe('');
  }, 120_000);
});

describe.skipIf(!distFresh())("a proof's settings are held to SCENARIO_LIMITS (finding 2)", () => {
  it('build --proof and verify refuse a duration of 1e9 s at once (build ran for ever)', async () => {
    for (const args of [['build', 's.json', '-o', 'p.html', '--proof', 'long.json'], ['verify', 's.json', '--proof', 'long.json'], ['verify', 's.json', '--proof', 'long.json', '--quick']]) {
      const t0 = Date.now();
      const r = await cli(...args);
      expect(r.code, args.join(' ')).toBe(1);
      expect(r.err + r.out).toMatch(/its duration must be more than 0 and at most 2592000 s \(30 days\), not 1000000000/);
      expect(Date.now() - t0).toBeLessThan(30_000);
    }
  }, 120_000);

  it('MCP build_scene_page refuses it too', async () => {
    const work = realpathSync(mkdtempSync(join(tmpdir(), 'of3d-r8m-')));
    const p = spawn(proc.execPath, [`${root}/bin/openflow3d-mcp.mjs`], { cwd: work, stdio: ['pipe', 'pipe', 'inherit'] });
    const waiting = new Map<number, (m: any) => void>();
    createInterface({ input: p.stdout }).on('line', (l: string) => {
      const m = JSON.parse(l);
      waiting.get(m.id)?.(m);
    });
    let next = 1;
    const call = (method: string, params: unknown = {}) =>
      new Promise<any>((resolve) => {
        const id = next++;
        waiting.set(id, resolve);
        p.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      });
    const tool = async (name: string, args: unknown) => (await call('tools/call', { name, arguments: args })).result;
    try {
      await call('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 't', version: '0' } });
      const t0 = Date.now();
      const r = await tool('build_scene_page', { scenario: line, proof: long, name: 'long' });
      expect(r.isError).toBe(true);
      expect(r.content[0].text).toMatch(/its duration must be more than 0 and at most 2592000 s/);
      expect(Date.now() - t0).toBeLessThan(30_000);
    } finally {
      p.kill();
    }
  }, 120_000);
});
