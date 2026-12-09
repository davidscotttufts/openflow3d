// The MCP server says where its files are: `instructions` and the show_scenario
// description name its working folder, and list_scenarios lists the valid
// scenario files there (paths only), so an assistant need not ask the user.
import { describe, expect, it } from 'vitest';
import { distFresh } from './helpers/dist.js';

const built = distFresh();
const mod = (m: string) => import(m) as Promise<any>;
const proc = (globalThis as any).process;
const root = new URL('..', import.meta.url).pathname.replace(/\/$/, '');

describe.skipIf(!built)('MCP: discoverable scenario files', () => {
  it('instructions and show_scenario name the working folder and point to list_scenarios', async () => {
    const { spawn } = await mod('node:child_process');
    const { createInterface } = await mod('node:readline');
    const { realpathSync } = await mod('node:fs');
    const p = spawn(proc.execPath, [`${root}/bin/openflow3d-mcp.mjs`], { cwd: root, stdio: ['pipe', 'pipe', 'pipe'] });
    const lines: any[] = [];
    createInterface({ input: p.stdout }).on('line', (l: string) => lines.push(JSON.parse(l)));
    const wait = (n: number) => new Promise<void>((res) => { const t = setInterval(() => lines.length >= n && (clearInterval(t), res()), 10); });
    try {
      p.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } } })}\n`);
      p.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' })}\n`);
      await wait(2);
      const cwd = realpathSync(root);
      const instructions = lines.find((m) => m.id === 1).result.instructions as string;
      expect(instructions).toContain(`relative to its working folder, ${cwd}`);
      expect(instructions).toMatch(/list_scenarios/);
      const tools = lines.find((m) => m.id === 2).result.tools as any[];
      const show = tools.find((t) => t.name === 'show_scenario');
      expect(show.description).toContain(cwd);
      expect(show.description).toMatch(/list_scenarios/);
      expect(show.inputSchema.properties.path.description).toContain(cwd);
      expect(tools.find((t) => t.name === 'list_scenarios')).toBeDefined();
    } finally {
      p.kill();
    }
  }, 60_000);

  it('list_scenarios lists valid scenarios as paths (no content), skips invalid ones and other JSON, and stays in the folder', async () => {
    const { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, realpathSync } = await mod('node:fs');
    const { tmpdir } = await mod('node:os');
    const { join } = await mod('node:path');
    const { spawnSync } = await mod('node:child_process');
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'of3d-list-')));
    const good = { version: 1, nodes: [{ type: 'source', id: 'in', output: 'out', interval: 5 }, { type: 'sink', id: 'out' }] };
    mkdirSync(join(dir, 'plants'));
    mkdirSync(join(dir, 'node_modules'));
    mkdirSync(join(dir, '.hidden'));
    writeFileSync(join(dir, 'plants', 'a.json'), JSON.stringify(good));
    writeFileSync(join(dir, 'b.json'), JSON.stringify({ ...good, name: 'secret-name' }));
    writeFileSync(join(dir, 'bad.json'), JSON.stringify({ version: 1, nodes: [{ type: 'nope', id: 'x' }] }));
    writeFileSync(join(dir, 'package.json'), '{"name":"x"}');
    writeFileSync(join(dir, 'notjson.json'), '{');
    writeFileSync(join(dir, 'node_modules', 'c.json'), JSON.stringify(good));
    writeFileSync(join(dir, '.hidden', 'd.json'), JSON.stringify(good));
    symlinkSync(join(dir, 'b.json'), join(dir, 'link.json'));
    // A folder inside whose name only starts with two dots is inside, not "..".
    mkdirSync(join(dir, '..dots'));
    writeFileSync(join(dir, '..dots', 'g.json'), JSON.stringify(good));
    const script = `import('${root}/bin/mcp-tools.mjs').then(async (m) => {
      const out = [await m.handlers.list_scenarios({}), await m.handlers.list_scenarios({ folder: 'plants' }), await m.handlers.list_scenarios({ folder: '..dots' })];
      out.push(await m.handlers.validate_scenario({ path: '..dots/g.json' }));
      for (const f of ['..', '/', 'b.json', 'missing']) out.push(await m.handlers.list_scenarios({ folder: f }).catch((e) => e.message));
      m.LIST_LIMITS.listed = 1;
      out.push(await m.handlers.list_scenarios({}));
      console.log(JSON.stringify(out));
    })`;
    const r = spawnSync(proc.execPath, ['-e', script], { cwd: dir, encoding: 'utf8' });
    expect(r.stderr).toBe('');
    const [all, plants, dots, dotsValid, ...rest] = JSON.parse(r.stdout);
    expect(dots.scenarios).toEqual(['..dots/g.json']);
    expect(dotsValid).toMatchObject({ valid: true });
    const capped = rest.pop();
    const refused = rest;
    expect(capped.scenarios).toEqual(['b.json']);
    expect(capped.truncated).toBe(true);
    expect(all.folder).toBe(dir);
    expect(all.scenarios).toEqual(['b.json', 'plants/a.json']);
    expect(all.skipped).toBe(1); // bad.json is JSON shaped like a scenario but invalid
    expect(all.truncated).toBe(false);
    expect(JSON.stringify(all)).not.toContain('secret-name');
    expect(plants.scenarios).toEqual(['plants/a.json']);
    for (const m of refused) expect(m).toMatch(/no such folder under the server's working folder/);
  }, 60_000);
});
