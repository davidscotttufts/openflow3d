// MCP server: show_scenario returns a summary, a link to the hosted viewer that
// carries the exact scenario, and a sentence that follows the client's declared
// MCP Apps support; the scene itself is in structuredContent only. And the
// site build (npm run demo) writes the viewer page with its policy.
import { describe, expect, it } from 'vitest';
import { distFresh } from './helpers/dist.js';
import { VIEWER_URL, decodeSceneLink } from '../src/standalone/link.js';
import { VERSION } from '../src/core/index.js';

const built = distFresh();
const mod = (m: string) => import(m) as Promise<any>;
const proc = (globalThis as any).process;
const root = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const fs = await mod('node:fs');
const { spawn, spawnSync } = await mod('node:child_process');
const { createInterface } = await mod('node:readline');
const UI = 'io.modelcontextprotocol/ui';

function server() {
  const p = spawn(proc.execPath, [`${root}/bin/openflow3d-mcp.mjs`], { cwd: `${root}/examples/scenarios`, stdio: ['pipe', 'pipe', 'inherit'] });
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
  const init = (capabilities: unknown) => call('initialize', { protocolVersion: '2025-11-25', capabilities, clientInfo: { name: 't', version: '0' } });
  const show = async (args: object, extra: object = {}) => (await call('tools/call', { name: 'show_scenario', arguments: args, ...extra })).result;
  return { init, show, close: () => p.kill() };
}

describe.skipIf(!built)('MCP: show_scenario link and hint', () => {
  it('links to the viewer with the exact scenario and tells the assistant whether the user sees the view', async () => {
    const plain = server();
    const apps = server();
    try {
      await plain.init({});
      await apps.init({ extensions: { [UI]: { mimeTypes: ['text/html;profile=mcp-app'] } } });
      const a = await plain.show({ path: 'goods-to-person.json', seed: 3, title: 'G2P' });
      const out = a.structuredContent;
      expect(out.link.startsWith(`${VIEWER_URL}#s1=`)).toBe(true);
      // The link carries exactly the scene the view gets.
      expect(await decodeSceneLink(new URL(out.link).hash)).toEqual({ title: 'G2P', scenario: out.scene.scenario, version: VERSION });
      expect(out.scene.scenario.seed).toBe(3);
      // The text: summary, the link, the hint, and no scene JSON.
      const text = a.content[0].text as string;
      expect(text).toMatch(/^Goods-to-person, 3 stations: .*seed 3\./);
      expect(text).toContain(out.link);
      expect(text).toMatch(/did not declare MCP Apps support.*Give them this link.*Don't write an approximate 3D version/s);
      expect(text).not.toContain('"nodes"');
      const b = await apps.show({ path: 'goods-to-person.json', seed: 3, title: 'G2P' });
      expect(b.content[0].text).toMatch(/The user sees this scenario as an interactive 3D simulation in the chat.*Don't recreate it.*full-size in a browser or share it: https:/s);
      expect(b.structuredContent).toEqual(out);
      // A stateless request's own capabilities win over initialize's, either way.
      const meta = (ext: object) => ({ _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': { extensions: ext } } });
      expect((await plain.show({ path: 'goods-to-person.json' }, meta({ [UI]: {} }))).content[0].text).toMatch(/The user sees/);
      expect((await apps.show({ path: 'goods-to-person.json' }, meta({ [UI]: { mimeTypes: ['text/x-other'] } }))).content[0].text).toMatch(/did not declare/);

      // A scenario too big for a link: no link, and the text says what to do instead.
      const goods = JSON.parse(fs.readFileSync(`${root}/examples/scenarios/goods-to-person.json`, 'utf8'));
      const bytes = (globalThis as any).crypto.getRandomValues(new Uint8Array(30_000)) as Uint8Array;
      const big = { ...goods, name: [...bytes].map((x) => x.toString(16).padStart(2, '0')).join('') };
      const c = await plain.show({ scenario: big });
      expect(c.isError).toBeUndefined();
      expect(c.structuredContent.link).toBeNull();
      expect(c.structuredContent.linkProblem).toMatch(/over the 32768/);
      expect(c.content[0].text).toMatch(/can't be given as a link.*Call build_scene_page with the same scenario instead/s);

      // A scenario over the viewer's work budget (a 30-day warm-up at dt 0.001): no link the viewer would
      // refuse, and no claim that the chat's view shows it, with or without MCP Apps.
      const heavy = { ...goods, dt: 0.001, duration: 2592000, warmup: 2591999 };
      for (const s of [plain, apps]) {
        const d = await s.show({ scenario: heavy });
        expect(d.isError).toBeUndefined();
        expect(d.structuredContent).toMatchObject({ link: null, overBudget: true, linkProblem: expect.stringMatching(/too big to open from a link: a warm-up of 2590 million steps/) });
        expect(d.content[0].text).toMatch(/can't be shown in the chat or given as a link.*Call build_scene_page/s);
        expect(d.content[0].text).not.toMatch(/The user sees/);
      }
    } finally {
      plain.close();
      apps.close();
    }
  }, 60_000);

  it('npm run demo writes site/view.html with the viewer and its policy', () => {
    expect(JSON.parse(fs.readFileSync(`${root}/package.json`, 'utf8')).scripts.demo).toBe('node scripts/build-demo.mjs');
    const r = spawnSync(proc.execPath, [`${root}/scripts/build-demo.mjs`], { cwd: root, encoding: 'utf8' });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain('site/view.html');
    const html = fs.readFileSync(`${root}/site/view.html`, 'utf8') as string;
    expect(html).toContain(`<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; connect-src data: blob:">`);
    // One inline runtime, nothing fetched, and the link reader inside.
    expect(html).not.toMatch(/<script[^>]+src=/);
    expect(html).not.toMatch(/https?:\/\/(?!www\.w3\.org)[^"'\s]*\.(js|json|glb)\b/);
    expect(html).toContain('DecompressionStream');
    expect(html).toContain('of3d-link-');
  }, 120_000);
});
