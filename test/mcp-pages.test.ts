// MCP server, for hosts without MCP Apps: show_scenario's text says whether the
// user sees the view (from the client's declared capability) and carries no
// scene JSON; build_scene_page writes a real-engine page under scenes/, fenced
// (no other folder, no link followed, never a file it did not make, a cap per
// session) and returns its path and a resource_link.
import { describe, expect, it } from 'vitest';
import { distFresh } from './helpers/dist.js';

const built = distFresh();
const mod = (m: string) => import(m) as Promise<any>;
const proc = (globalThis as any).process;
const root = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const fs = await mod('node:fs');
const { join } = await mod('node:path');
const { tmpdir } = await mod('node:os');
const { spawn } = await mod('node:child_process');
const { createInterface } = await mod('node:readline');

const UI = 'io.modelcontextprotocol/ui';
const MIME = 'text/html;profile=mcp-app';
const MARK = '<meta name="generator" content="openflow3d build">';

/** A fresh working folder holding goods-to-person.json. */
function folder(): string {
  const dir = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'of3d-pages-')));
  fs.copyFileSync(`${root}/examples/scenarios/goods-to-person.json`, join(dir, 'goods-to-person.json'));
  return dir;
}

function server(cwd: string, env: Record<string, string> = {}) {
  const p = spawn(proc.execPath, [`${root}/bin/openflow3d-mcp.mjs`], { cwd, env: { ...proc.env, ...env }, stdio: ['pipe', 'pipe', 'inherit'] });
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
  const init = (capabilities: unknown = {}, protocolVersion = '2025-11-25') => call('initialize', { protocolVersion, capabilities, clientInfo: { name: 't', version: '0' } });
  const tool = async (name: string, args: unknown, extra: object = {}) => (await call('tools/call', { name, arguments: args, ...extra })).result;
  return { call, init, tool, close: () => p.kill() };
}

describe.skipIf(!built)('MCP: show_scenario text and build_scene_page', () => {
  it('show_scenario tells the assistant whether the user sees the view, and keeps the scene out of the text', async () => {
    const dir = folder();
    const plain = server(dir);
    const apps = server(dir);
    try {
      await plain.init({});
      await apps.init({ extensions: { [UI]: { mimeTypes: [MIME] } } });
      const a = await plain.tool('show_scenario', { path: 'goods-to-person.json' });
      expect(a.content).toHaveLength(1);
      expect(a.content[0].text).toMatch(/^Goods-to-person, 3 stations: .*seed 7\./);
      // The viewer link is the default; build_scene_page is named for a local file that works offline.
      expect(a.content[0].text).toMatch(/did not declare MCP Apps support.*Give them this link.*\nhttps:\/\/\S+#s1=\S+\nFor a local file that works offline, call build_scene_page\. Don't write an approximate 3D version/s);
      // The scene is for the view only: in structuredContent, not in the text the assistant reads.
      expect(a.content[0].text).not.toMatch(/"nodes"/);
      expect(a.content[0].text.length).toBeLessThan(800 + a.structuredContent.link.length);
      expect(a.structuredContent.scene.scenario.nodes.length).toBeGreaterThan(5);
      const b = await apps.tool('show_scenario', { path: 'goods-to-person.json' });
      expect(b.content[0].text).toMatch(/The user sees this scenario as an interactive 3D simulation in the chat.*Don't recreate it/s);
      expect(b.structuredContent).toEqual(a.structuredContent);

      // A stateless request's own capabilities win over initialize's.
      const meta = (ext: object) => ({ _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': { extensions: ext } } });
      expect((await plain.tool('show_scenario', { path: 'goods-to-person.json' }, meta({ [UI]: {} }))).content[0].text).toMatch(/The user sees/);
      expect((await apps.tool('show_scenario', { path: 'goods-to-person.json' }, meta({}))).content[0].text).toMatch(/did not declare/);
      // A UI extension for other content types only does not count.
      const other = server(dir);
      try {
        await other.init({ extensions: { [UI]: { mimeTypes: ['text/x-other'] } } });
        expect((await other.tool('show_scenario', { path: 'goods-to-person.json' })).content[0].text).toMatch(/did not declare/);
      } finally {
        other.close();
      }
    } finally {
      plain.close();
      apps.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  it('build_scene_page writes a real-engine page under scenes/ and links to it', async () => {
    const dir = folder();
    const s = server(dir);
    try {
      await s.init({});
      const tools = (await s.call('tools/list')).result.tools;
      expect(tools.map((t: { name: string }) => t.name)).toContain('build_scene_page');
      const r = await s.tool('build_scene_page', { path: 'goods-to-person.json' });
      expect(r.isError).toBeUndefined();
      const out = r.structuredContent;
      expect(out.file).toMatch(/^scenes\/goods-to-person-3-stations-[0-9a-f]{8}\.html$/);
      expect(out.path).toBe(join(dir, out.file));
      expect(out.replaced).toBe(false);
      expect(out.html).toBeUndefined();
      expect(out.provenance.engine).toBeTruthy();
      const html = fs.readFileSync(out.path, 'utf8');
      expect(new TextEncoder().encode(html).length).toBe(out.bytes);
      expect(html).toContain(MARK);
      // The page carries the scenario and the engine; it fetches nothing.
      const embedded = /<script type="application\/json" id="of3d-scene">([\s\S]*?)<\/script>/.exec(html);
      expect(embedded).not.toBeNull();
      const scene = JSON.parse(embedded![1] as string);
      expect(scene.scenario.nodes).toEqual(JSON.parse(fs.readFileSync(join(dir, 'goods-to-person.json'), 'utf8')).nodes);
      expect(html).not.toMatch(/<script[^>]+src=/);
      expect(html).toMatch(/connect-src data: blob:/);
      // Text for the assistant (no HTML), and a link it need not read.
      expect(r.content[0].text).toContain(out.path);
      expect(r.content[0].text).toMatch(/open in a web browser/);
      expect(r.content[0].text.length).toBeLessThan(1000);
      expect(r.content[1]).toEqual({ type: 'resource_link', uri: out.uri, name: out.file.slice(7), title: 'Goods-to-person, 3 stations', mimeType: 'text/html', size: out.bytes });
      expect(out.uri).toBe(`file://${out.path}`);
      // The link can be read through the server; nothing else under file:// can.
      const read = (await s.call('resources/read', { uri: out.uri })).result.contents[0];
      expect(read).toMatchObject({ uri: out.uri, mimeType: 'text/html' });
      expect(read.text).toBe(html);
      expect((await s.call('resources/read', { uri: `file://${join(dir, 'goods-to-person.json')}` })).error.code).toBe(-32002);

      // The same call again replaces its own page; a new name and seed write another.
      expect((await s.tool('build_scene_page', { path: 'goods-to-person.json' })).structuredContent.replaced).toBe(true);
      const named = (await s.tool('build_scene_page', { path: 'goods-to-person.json', name: 'Demo_1', seed: 3, title: 'Demo' })).structuredContent;
      expect(named).toMatchObject({ file: 'scenes/Demo_1.html', seed: 3, title: 'Demo', replaced: false });
      expect(fs.readdirSync(join(dir, 'scenes')).sort()).toEqual([out.file.slice(7), 'Demo_1.html'].sort());
    } finally {
      s.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  it('build_scene_page stays in scenes/, follows no link, replaces only its own pages and stops at the session cap', async () => {
    const dir = folder();
    const outside = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'of3d-outside-')));
    const s = server(dir, { OPENFLOW3D_MCP_MAX_PAGES: '2' });
    const err = (r: any) => (expect(r.isError).toBe(true), r.content[0].text as string);
    try {
      await s.init({});
      // Names that would leave the folder or change the extension are refused before anything runs.
      for (const name of ['../x', 'a/b', 'a.json', '.hidden', 'x'.repeat(65), '']) expect(err(await s.tool('build_scene_page', { path: 'goods-to-person.json', name }))).toMatch(/name: must be 1 to 64 letters/);
      expect(fs.existsSync(join(dir, 'scenes'))).toBe(false);

      // "scenes" as a link to another folder: refused, nothing written there.
      fs.symlinkSync(outside, join(dir, 'scenes'));
      expect(err(await s.tool('build_scene_page', { path: 'goods-to-person.json', name: 'p' }))).toMatch(/not a plain folder/);
      expect(fs.readdirSync(outside)).toEqual([]);
      fs.unlinkSync(join(dir, 'scenes'));
      // "scenes" as a file: refused, left alone.
      fs.writeFileSync(join(dir, 'scenes'), 'mine');
      expect(err(await s.tool('build_scene_page', { path: 'goods-to-person.json', name: 'p' }))).toMatch(/not a plain folder/);
      expect(fs.readFileSync(join(dir, 'scenes'), 'utf8')).toBe('mine');
      fs.unlinkSync(join(dir, 'scenes'));

      fs.mkdirSync(join(dir, 'scenes'));
      // A page the user made: never replaced.
      fs.writeFileSync(join(dir, 'scenes/hand.html'), '<!DOCTYPE html><p>mine</p>');
      expect(err(await s.tool('build_scene_page', { path: 'goods-to-person.json', name: 'hand' }))).toMatch(/not made by build_scene_page/);
      expect(fs.readFileSync(join(dir, 'scenes/hand.html'), 'utf8')).toBe('<!DOCTYPE html><p>mine</p>');
      // A link where the page would go (to a file outside, even one of ours): never followed.
      const target = join(outside, 'victim.html');
      fs.writeFileSync(target, `${MARK} keep`);
      fs.symlinkSync(target, join(dir, 'scenes/linked.html'));
      expect(err(await s.tool('build_scene_page', { path: 'goods-to-person.json', name: 'linked' }))).toMatch(/not a plain file/);
      expect(fs.readFileSync(target, 'utf8')).toBe(`${MARK} keep`);

      // Refusals don't count; two pages do, and the third is over the cap.
      expect((await s.tool('build_scene_page', { path: 'goods-to-person.json', name: 'one' })).isError).toBeUndefined();
      expect((await s.tool('build_scene_page', { path: 'goods-to-person.json', name: 'two' })).isError).toBeUndefined();
      expect(err(await s.tool('build_scene_page', { path: 'goods-to-person.json', name: 'three' }))).toMatch(/already written 2 pages, its limit \(set OPENFLOW3D_MCP_MAX_PAGES/);
      expect(fs.existsSync(join(dir, 'scenes/three.html'))).toBe(false);
      // No temporary files are left behind, and the scenario is untouched.
      expect(fs.readdirSync(join(dir, 'scenes')).sort()).toEqual(['hand.html', 'linked.html', 'one.html', 'two.html']);
      expect(fs.readFileSync(join(dir, 'goods-to-person.json'), 'utf8')).toBe(fs.readFileSync(`${root}/examples/scenarios/goods-to-person.json`, 'utf8'));
    } finally {
      s.close();
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(outside, { recursive: true, force: true });
    }
  }, 60_000);

  it('build_scene_page never replaces a page from `openflow3d build`, a page edited by hand, or one of its pages copied from another folder', async () => {
    const dir = folder();
    const other = folder();
    const s = server(dir);
    const s2 = server(other);
    const err = (r: any) => (expect(r.isError).toBe(true), r.content[0].text as string);
    const run = (args: string[]) =>
      new Promise<number>((resolve) => spawn(proc.execPath, [`${root}/bin/openflow3d.mjs`, ...args], { cwd: dir, stdio: 'ignore' }).on('exit', resolve));
    try {
      await s.init({});
      await s2.init({});
      // The regrader's sequence: a page the user built with the CLI, then edited.
      fs.mkdirSync(join(dir, 'scenes'));
      expect(await run(['build', 'goods-to-person.json', '-o', 'scenes/userbuilt.html'])).toBe(0);
      const built = fs.readFileSync(join(dir, 'scenes/userbuilt.html'), 'utf8');
      expect(built).toContain(MARK);
      fs.appendFileSync(join(dir, 'scenes/userbuilt.html'), '<!-- my notes -->');
      const edited = fs.readFileSync(join(dir, 'scenes/userbuilt.html'), 'utf8');
      expect(err(await s.tool('build_scene_page', { path: 'goods-to-person.json', name: 'userbuilt', seed: 3 }))).toMatch(/Refused to replace "scenes\/userbuilt.html": it was not made by build_scene_page/);
      expect(fs.readFileSync(join(dir, 'scenes/userbuilt.html'), 'utf8')).toBe(edited);
      // Not edited at all: a CLI page is still the user's.
      expect(await run(['build', 'goods-to-person.json', '-o', 'scenes/cli.html'])).toBe(0);
      const cli = fs.readFileSync(join(dir, 'scenes/cli.html'), 'utf8');
      expect(err(await s.tool('build_scene_page', { path: 'goods-to-person.json', name: 'cli' }))).toMatch(/not made by build_scene_page/);
      expect(fs.readFileSync(join(dir, 'scenes/cli.html'), 'utf8')).toBe(cli);

      // A page this tool wrote carries its own mark, and is replaced while unchanged.
      const own = (await s.tool('build_scene_page', { path: 'goods-to-person.json', name: 'own' })).structuredContent;
      const page = fs.readFileSync(own.path, 'utf8');
      expect(page).toMatch(/<meta name="openflow3d-mcp-page" content="build_scene_page [0-9a-f]{16} [0-9a-f]{64}">/);
      expect((await s.tool('build_scene_page', { path: 'goods-to-person.json', name: 'own', seed: 2 })).structuredContent.replaced).toBe(true);
      // Once edited by hand (one character, mark untouched), it is the user's.
      const mine = fs.readFileSync(own.path, 'utf8').replace('<title>', '<title>My ');
      fs.writeFileSync(own.path, mine);
      expect(err(await s.tool('build_scene_page', { path: 'goods-to-person.json', name: 'own' }))).toMatch(/changed since/);
      expect(fs.readFileSync(own.path, 'utf8')).toBe(mine);

      // A page this tool wrote in another folder, copied here: not replaced (the mark names its folder).
      const theirs = (await s2.tool('build_scene_page', { path: 'goods-to-person.json', name: 'copied' })).structuredContent;
      fs.copyFileSync(theirs.path, join(dir, 'scenes/copied.html'));
      expect(err(await s.tool('build_scene_page', { path: 'goods-to-person.json', name: 'copied' }))).toMatch(/not made by build_scene_page in this folder/);
      expect(fs.readFileSync(join(dir, 'scenes/copied.html'), 'utf8')).toBe(fs.readFileSync(theirs.path, 'utf8'));
    } finally {
      s.close();
      s2.close();
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(other, { recursive: true, force: true });
    }
  }, 120_000);

  it('an older client (protocol 2025-03-26) gets the path without a resource_link', async () => {
    const dir = folder();
    const s = server(dir);
    try {
      await s.init({}, '2025-03-26');
      const r = await s.tool('build_scene_page', { path: 'goods-to-person.json' });
      expect(r.content.map((c: { type: string }) => c.type)).toEqual(['text']);
      expect(fs.existsSync(r.structuredContent.path)).toBe(true);
    } finally {
      s.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});
