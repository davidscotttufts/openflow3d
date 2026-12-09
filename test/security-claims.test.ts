// SECURITY.md, claim by claim, for what no other test covers: each count limit
// of the MCP server names its variable, a page over the size cap is refused,
// and the environment server never quotes a file it reads. (The path sandbox,
// write fence, size, depth and wall-clock limits are in mcp-*.test.ts,
// line-reader.test.ts and env-*.test.ts.)
import { describe, expect, it } from 'vitest';
import { distFresh } from './helpers/dist.js';

const mod = (m: string) => import(m) as Promise<any>;
const proc = (globalThis as any).process;
const root = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const { spawn, spawnSync } = await mod('node:child_process');
const fs = await mod('node:fs');
const { join } = await mod('node:path');
const { tmpdir } = await mod('node:os');

/** Send lines to a server and resolve with its first `n` replies. */
function exchange(bin: string, lines: object[], n: number, opts: { env?: Record<string, string>; cwd?: string } = {}) {
  const p = spawn(proc.execPath, [`${root}/bin/${bin}`], { cwd: opts.cwd ?? root, env: { ...proc.env, ...opts.env }, stdio: ['pipe', 'pipe', 'pipe'] });
  let out = '';
  return new Promise<any[]>((resolve) => {
    p.stdout.on('data', (d: unknown) => {
      out += d;
      const got = out.trim().split('\n').filter(Boolean);
      if (got.length >= n) {
        p.kill();
        resolve(got.map((l) => JSON.parse(l)));
      }
    });
    p.stdin.write(lines.map((l) => `${JSON.stringify(l)}\n`).join(''));
  });
}

const queue = {
  version: 1,
  nodes: [
    { type: 'source', id: 'in', output: 'srv', interval: { exp: 30 } },
    { type: 'station', id: 'srv', position: [0, 0, 0], capacity: 1, processTime: { exp: 20 }, output: 'out' },
    { type: 'sink', id: 'out' },
  ],
};

describe.skipIf(!distFresh())('SECURITY.md: the MCP server', () => {
  it('each count limit is enforced with a tool error naming its variable', async () => {
    const call = (id: number, name: string, args: object) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });
    const dc = 'examples/scenarios/distribution-centre.json';
    const r = await exchange(
      'openflow3d-mcp.mjs',
      [
        call(1, 'run_scenario', { scenario: queue, duration: 101 }),
        call(2, 'sweep_parameters', { scenario: queue, variables: [{ name: 'c', path: 'nodes[id=srv].capacity', type: 'int', min: 1, max: 3 }], candidates: [{ c: 1 }], seeds: [1, 2, 3] }),
        call(3, 'sweep_parameters', { scenario: queue, variables: [{ name: 'c', path: 'nodes[id=srv].capacity', type: 'int', min: 1, max: 3 }], candidates: [{ c: 1 }, { c: 2 }], seeds: [1, 2] }),
        call(4, 'sweep_parameters', { scenario: queue, variables: [{ name: 'c', path: 'nodes[id=srv].capacity', type: 'int', min: 1, max: 3 }], candidates: [{ c: 1 }, { c: 2 }, { c: 3 }], seeds: [1] }),
        call(5, 'agent_step', { path: dc, drive: ['forklifts'], actions: [0, 0, 0], horizon: 100 }),
      ],
      5,
      { env: { OPENFLOW3D_MCP_MAX_DURATION: '100', OPENFLOW3D_MCP_MAX_SEEDS: '2', OPENFLOW3D_MCP_MAX_RUNS: '3', OPENFLOW3D_MCP_MAX_POINTS: '2', OPENFLOW3D_MCP_MAX_ACTIONS: '2' } },
    );
    const text = (id: number) => {
      const m = r.find((x) => x.id === id);
      expect(m.result.isError).toBe(true);
      return m.result.content[0].text as string;
    };
    expect(text(1)).toMatch(/duration: 101 s is over this server's limit of 100 \(set OPENFLOW3D_MCP_MAX_DURATION/);
    expect(text(2)).toMatch(/seeds: 3 seeds is over this server's limit of 2 \(set OPENFLOW3D_MCP_MAX_SEEDS/);
    expect(text(3)).toMatch(/4 runs is over this server's limit of 3 runs per call \(set OPENFLOW3D_MCP_MAX_RUNS/);
    expect(text(4)).toMatch(/candidates: 3 candidates is over this server's limit of 2 \(set OPENFLOW3D_MCP_MAX_POINTS/);
    expect(text(5)).toMatch(/actions: 3 actions is over this server's limit of 2 \(set OPENFLOW3D_MCP_MAX_ACTIONS/);
  }, 60_000);

  it('a page over the size cap is refused and nothing is written', () => {
    const dir = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'of3d-cap-')));
    try {
      fs.copyFileSync(`${root}/examples/scenarios/goods-to-person.json`, join(dir, 'g.json'));
      const script = `import('${root}/bin/mcp-tools.mjs').then(async (m) => {
        m.PAGE_LIMITS.maxBytes = 100 * 1024;
        try { await m.handlers.build_scene_page({ path: 'g.json' }); console.log('no error'); } catch (e) { console.log(e.message); }
      })`;
      const r = spawnSync(proc.execPath, ['-e', script], { cwd: dir, encoding: 'utf8' });
      expect(r.stdout).toMatch(/^The page would be \d+ KiB, over the 100 KiB limit for build_scene_page\./);
      expect(fs.existsSync(join(dir, 'scenes'))).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});

describe.skipIf(!distFresh())('SECURITY.md: the environment server', () => {
  it('counts a request line in bytes of UTF-8 and answers one over the limit, carrying on', async () => {
    // 400 000 "€" is under 1 MB in UTF-16 units but 1.2 MB of UTF-8.
    const r = await exchange('openflow3d-env.mjs', [{ id: 1, method: 'policies', params: { x: '€'.repeat(400_000) } }, { id: 2, method: 'policies' }], 2, { env: { OPENFLOW3D_ENV_MAX_REQUEST_MB: '1' } });
    expect(r[0]).toEqual({ id: null, error: { message: expect.stringMatching(/over this server's limit of 1 MB/) } });
    expect(r[1].id).toBe(2);
  }, 60_000);

  it('names a file it reads but never quotes its text', async () => {
    const dir = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'of3d-envfiles-')));
    try {
      fs.writeFileSync(join(dir, 'keys.json'), '{"password":"hunter2-secret"}');
      fs.writeFileSync(join(dir, 'typed.json'), '{"version":1,"nodes":[{"type":"hunter2-secret","id":"hunter2-id"}]}');
      fs.writeFileSync(join(dir, 'text.json'), 'hunter2-secret is not JSON');
      const create = (id: number, scenario: string) => ({ id, method: 'create', params: { scenario, drive: ['f'] } });
      const r = await exchange('openflow3d-env.mjs', [create(1, 'keys.json'), create(2, 'typed.json'), create(3, 'text.json'), create(4, 'missing.json')], 4, { cwd: dir });
      for (const m of r) {
        expect(m.error.message).not.toMatch(/hunter2/);
      }
      expect(r[2].error.message).toBe('scenario "text.json": the file is not valid JSON');
      expect(r[3].error.message).toBe('scenario "missing.json": the file could not be read (ENOENT)');
      expect(r[0].error.message).toMatch(/\$\.password: unknown field/);
      expect(fs.readdirSync(dir).sort()).toEqual(['keys.json', 'text.json', 'typed.json']); // it writes nothing
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});
