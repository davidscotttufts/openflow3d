// `openflow3d studio`: the local server, over HTTP (no browser): it listens on
// 127.0.0.1, every API call needs the session token, other sites (Origin,
// Sec-Fetch-Site, Host) are refused, files are listed, paths can't leave the
// folder (no "..", no links out), saves keep a backup, and runs, replications,
// comparisons and the 3D view work through the API. Runs the built library (dist/).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { distFresh } from './helpers/dist.js';
import { runNode } from './helpers/spawn.js';

const mod = (m: string) => import(m) as Promise<any>;
const { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, symlinkSync, readdirSync, copyFileSync, chmodSync, unlinkSync } = await mod('node:fs');
const { tmpdir } = await mod('node:os');
const { join } = await mod('node:path');
const { request } = await mod('node:http');
const { createHash } = await mod('node:crypto');
const { execPath } = await mod('node:process');

const built = distFresh();
const cookbook = (f: string) => new URL(`../docs/cookbook/${f}`, import.meta.url).pathname;
const opsEx = (f: string) => new URL(`../examples/operations/${f}`, import.meta.url).pathname;
const bin = new URL('../bin/openflow3d.mjs', import.meta.url).pathname;

/** A raw request, so the Host header can be anything (fetch won't set it). */
function raw(port: number, path: string, headers: Record<string, string>): Promise<{ status: number; body: string }> {
  return new Promise((ok, no) => {
    const req = request({ host: '127.0.0.1', port, path, method: 'GET', headers }, (res: any) => {
      let body = '';
      res.setEncoding('utf8').on('data', (d: string) => (body += d));
      res.on('end', () => ok({ status: res.statusCode, body }));
    });
    req.on('error', no);
    req.end();
  });
}

describe.skipIf(!built)('openflow3d studio', () => {
  let s: any;
  let root: string;
  let outside: string;
  let h: Record<string, string>;
  const call = (method: string, path: string, body?: unknown, extra: Record<string, string> = {}) =>
    fetch(`${s.origin}${path}`, { method, headers: { ...h, ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...extra }, body: body === undefined ? undefined : JSON.stringify(body) });

  beforeAll(async () => {
    const { startStudio } = await mod('../bin/studio.mjs');
    const base = mkdtempSync(join(tmpdir(), 'of3d-studio-'));
    root = join(base, 'plant');
    outside = join(base, 'elsewhere');
    mkdirSync(root);
    mkdirSync(outside);
    mkdirSync(join(root, 'variants'));
    copyFileSync(cookbook('crew-stations.json'), join(root, 'crew.json'));
    copyFileSync(cookbook('crew-stations.json'), join(root, 'variants', 'crew-copy.json'));
    copyFileSync(opsEx('truck-yard.json'), join(root, 'yard.json'));
    copyFileSync(opsEx('truck-yard-operations.json'), join(root, 'yard-operations.json'));
    writeFileSync(join(root, 'notes.json'), '{"just": "data"}');
    writeFileSync(join(root, 'broken.json'), '{ not json');
    writeFileSync(join(outside, 'secret.json'), JSON.stringify({ version: 1, name: 'secret', nodes: [] }));
    // Links: a file and a folder that lead out, and a file link that stays in.
    symlinkSync(join(outside, 'secret.json'), join(root, 'link-out.json'));
    symlinkSync(outside, join(root, 'dir-out'));
    symlinkSync(join(root, 'crew.json'), join(root, 'link-in.json'));
    s = await startStudio({ folder: root, parallel: 2, maxBodyBytes: 256 * 1024 });
    h = { 'x-studio-token': s.token };
  }, 60_000);
  afterAll(async () => {
    await s?.close();
  });

  it('listens on 127.0.0.1 and prints an address with the token in its #fragment only', async () => {
    expect(s.origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    const u = new URL(s.url);
    expect(u.hostname).toBe('127.0.0.1');
    expect(u.search).toBe('');
    expect(u.hash).toBe(`#token=${s.token}`);
    expect(s.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const page = await fetch(`${s.origin}/`);
    expect(page.status).toBe(200);
    const csp = page.headers.get('content-security-policy')!;
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("connect-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).not.toMatch(/script-src[^;]*unsafe/);
    const html = await page.text();
    // Every script is this server's, and nothing names another host.
    expect([...html.matchAll(/<script[^>]*src="([^"]+)"/g)].map((m) => m[1])).toEqual(['/lib/openflow3d.js', '/studio.js']);
    expect(html).not.toMatch(/https?:\/\//);
    expect(html).not.toMatch(/<script>(?!<\/script>)/);
    for (const p of ['/studio.js', '/studio.css', '/lib/openflow3d.js', '/lib/openflow3d-editor.js']) expect((await fetch(`${s.origin}${p}`)).status).toBe(200);
    // Nothing else from disk: not the server's own code, not the folder's files.
    for (const p of ['/studio.mjs', '/crew.json', '/../package.json', '/lib/scene.js']) expect((await fetch(`${s.origin}${p}`)).status).toBe(404);
  });

  it('refuses API calls without the token or with a wrong one', async () => {
    expect((await fetch(`${s.origin}/api/files`)).status).toBe(401);
    expect((await fetch(`${s.origin}/api/files`, { headers: { 'x-studio-token': 'x'.repeat(43) } })).status).toBe(401);
    expect((await fetch(`${s.origin}/api/files?token=${s.token}`)).status).toBe(401);
    expect((await fetch(`${s.origin}/api/run`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: 'crew.json' }) })).status).toBe(401);
    expect((await call('GET', '/api/files')).status).toBe(200);
  });

  it('refuses other sites: a foreign Origin, a cross-site fetch, a foreign Host', async () => {
    const evil = await call('GET', '/api/files', undefined, { origin: 'http://evil.example' });
    expect(evil.status).toBe(403);
    expect((await call('PUT', '/api/file', { path: 'crew.json', text: '{}' }, { origin: 'http://127.0.0.1:1' })).status).toBe(403);
    expect((await call('GET', '/api/files', undefined, { 'sec-fetch-site': 'cross-site' })).status).toBe(403);
    expect((await call('GET', '/api/files', undefined, { origin: s.origin, 'sec-fetch-site': 'same-origin' })).status).toBe(200);
    // Opening the page itself from a link elsewhere is a cross-site top-level navigation: allowed
    // (it holds no data; the token stays in the #fragment). Nothing else cross-site is.
    const nav = { host: `127.0.0.1:${s.port}`, 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' };
    expect((await raw(s.port, '/', nav)).status).toBe(200);
    expect((await raw(s.port, '/studio.js', nav)).status).toBe(403);
    expect((await raw(s.port, '/api/files', { ...nav, 'x-studio-token': s.token })).status).toBe(403);
    expect((await raw(s.port, '/', { ...nav, 'sec-fetch-mode': 'no-cors', 'sec-fetch-dest': 'iframe' })).status).toBe(403);
    // DNS rebinding: a name that resolves here, sent with the right token, is still refused.
    expect((await raw(s.port, '/api/files', { host: `evil.example:${s.port}`, 'x-studio-token': s.token })).status).toBe(421);
    expect((await raw(s.port, '/api/files', { host: `localhost:${s.port}`, 'x-studio-token': s.token })).status).toBe(200);
    // A write needs a JSON body type (a form post can't send one without a preflight).
    expect((await fetch(`${s.origin}/api/file`, { method: 'PUT', headers: { ...h, 'content-type': 'text/plain' }, body: '{"path":"crew.json","text":"{}"}' })).status).toBe(415);
  });

  it('lists the scenario and operations files, pairs them, and leaves out the rest and links out', async () => {
    const r = await (await call('GET', '/api/files')).json();
    expect(r.folder).toBe('plant');
    const by = Object.fromEntries(r.files.map((f: any) => [f.path, f]));
    expect(Object.keys(by).sort()).toEqual(['crew.json', 'link-in.json', 'variants/crew-copy.json', 'yard-operations.json', 'yard.json']);
    expect(by['crew.json'].kind).toBe('scenario');
    expect(by['yard-operations.json'].kind).toBe('operations');
    expect(by['yard.json'].operations).toBe('yard-operations.json');
    expect(by['crew.json'].operations).toBeUndefined();
  });

  // An unexpected error (here a file the studio may not read) is logged, not sent: its text names the full path on this computer.
  it.skipIf(process.getuid?.() === 0)('an unexpected error is not sent to the page', async () => {
    writeFileSync(join(root, 'locked.json'), '{}');
    chmodSync(join(root, 'locked.json'), 0o000);
    try {
      const r = await call('GET', `/api/file?path=${encodeURIComponent('locked.json')}`);
      expect(r.status).toBe(500);
      const body = await r.text();
      expect(body).not.toContain(root);
      expect(body).not.toMatch(/EACCES/);
      expect(JSON.parse(body).error).toMatch(/unexpected error; its terminal has the details/);
    } finally {
      unlinkSync(join(root, 'locked.json'));
    }
  });

  it('refuses paths that leave the folder: "..", absolute, back-slashes, links out, folders that link out', async () => {
    const get = (p: string) => call('GET', `/api/file?path=${encodeURIComponent(p)}`);
    for (const p of ['../elsewhere/secret.json', 'variants/../../elsewhere/secret.json', `${outside}/secret.json`, '/etc/passwd', '..\\elsewhere\\secret.json', './crew.json', 'link-out.json', 'dir-out/secret.json', 'crew.json\0.json', 'package.js'])
      expect((await get(p)).status, p).toBe(403);
    // A link that stays in the folder may be read.
    const inLink = await get('link-in.json');
    expect(inLink.status).toBe(200);
    expect((await inLink.json()).kind).toBe('scenario');
    const before = readFileSync(join(outside, 'secret.json'), 'utf8');
    for (const p of ['../elsewhere/secret.json', 'dir-out/secret.json', 'dir-out/new.json', 'link-out.json', 'link-in.json']) {
      const r = await call('PUT', '/api/file', { path: p, text: JSON.stringify({ version: 1, nodes: [] }) });
      expect(r.status, p).toBe(403);
    }
    expect(readFileSync(join(outside, 'secret.json'), 'utf8')).toBe(before);
    expect(readdirSync(outside)).toEqual(['secret.json']);
    // Also for runs and the 3D view, which read files by path.
    expect((await call('POST', '/api/run', { path: '../elsewhere/secret.json' })).status).toBe(403);
    expect((await call('POST', '/api/view', { path: 'link-out.json' })).status).toBe(403);
  });

  it('saves an edit with the old file kept as <file>.bak, and refuses text that is not a scenario', async () => {
    const old = readFileSync(join(root, 'variants/crew-copy.json'), 'utf8');
    const edited = { ...JSON.parse(old), name: 'Edited in the studio' };
    const r = await call('PUT', '/api/file', { path: 'variants/crew-copy.json', text: `${JSON.stringify(edited, null, 2)}\n` });
    expect(r.status).toBe(200);
    const out = await r.json();
    expect(out).toMatchObject({ saved: 'variants/crew-copy.json', kind: 'scenario', backup: 'variants/crew-copy.json.bak', issues: [] });
    expect(JSON.parse(readFileSync(join(root, 'variants/crew-copy.json'), 'utf8')).name).toBe('Edited in the studio');
    expect(readFileSync(join(root, 'variants/crew-copy.json.bak'), 'utf8')).toBe(old);
    // No temporary files left behind.
    expect(readdirSync(join(root, 'variants')).sort()).toEqual(['crew-copy.json', 'crew-copy.json.bak']);
    // A new file: no backup.
    const fresh = await (await call('PUT', '/api/file', { path: 'variants/new.json', text: old })).json();
    expect(fresh.backup).toBeNull();
    expect(existsSync(join(root, 'variants/new.json'))).toBe(true);
    // Problems are reported, and the file is still saved (work in progress).
    const wrong = await (await call('PUT', '/api/file', { path: 'variants/new.json', text: JSON.stringify({ version: 1, nodes: [{ type: 'nope', id: 'x' }] }) })).json();
    expect(wrong.issues.length).toBeGreaterThan(0);
    // Not JSON, or neither kind: refused, and the file is unchanged.
    const kept = readFileSync(join(root, 'variants/crew-copy.json'), 'utf8');
    expect((await call('PUT', '/api/file', { path: 'variants/crew-copy.json', text: '{ broken' })).status).toBe(400);
    expect((await call('PUT', '/api/file', { path: 'variants/crew-copy.json', text: '{"hello": 1}' })).status).toBe(400);
    expect((await call('PUT', '/api/file', { path: 'variants/notes.txt', text: old })).status).toBe(403);
    expect(readFileSync(join(root, 'variants/crew-copy.json'), 'utf8')).toBe(kept);
  });

  it('caps request bodies', async () => {
    const big = await call('PUT', '/api/file', { path: 'variants/big.json', text: 'x'.repeat(300 * 1024) });
    expect(big.status).toBe(413);
    expect(existsSync(join(root, 'variants/big.json'))).toBe(false);
  });

  it('runs a scenario through the API: the KPIs of `openflow3d run`, checks, conservation and the Gantt states', async () => {
    const r = await call('POST', '/api/run', { path: 'crew.json', seed: 3, duration: 900 });
    expect(r.status).toBe(200);
    const out = await r.json();
    expect(out.ok).toBe(true);
    expect(out.seed).toBe(3);
    const cli = await runNode([bin, 'run', join(root, 'crew.json'), '--seed', '3', '--duration', '900', '--json']);
    expect(cli.code, cli.err).toBe(0);
    const want = JSON.parse(cli.out).kpis;
    expect(Object.fromEntries(out.kpis.map((k: any) => [k.name, k.value]))).toEqual(want);
    expect(out.conservation.ok).toBe(true);
    expect(out.checks.length).toBeGreaterThan(0);
    expect(out.states.resources.length).toBeGreaterThan(0);
    expect(out.states.segments.length).toBeGreaterThan(0);
    expect(out.states.summary.length).toBe(out.states.resources.length);
    // An unsaved edit, sent inline, runs the same way; problems come back as a list, not a run.
    const inline = await (await call('POST', '/api/run', { scenario: JSON.parse(readFileSync(join(root, 'crew.json'), 'utf8')), seed: 3, duration: 900 })).json();
    expect(inline.kpis).toEqual(out.kpis);
    const bad = await (await call('POST', '/api/run', { scenario: { version: 1, nodes: [{ type: 'nope', id: 'x' }] } })).json();
    expect(bad.ok).toBe(false);
    expect(bad.issues[0].path).toMatch(/^nodes\[0\]/);
    // With its operations file.
    const site = await (await call('POST', '/api/run', { path: 'yard.json', operationsPath: 'yard-operations.json', duration: 1800 })).json();
    expect(site.ok).toBe(true);
    expect(site.kpis.map((k: any) => k.name)).toContain('Trucks served');
  }, 60_000);

  it('runs replications and comparisons on the worker pool, as the library does', async () => {
    const { replicateScenario, pairedComparison } = await mod('../dist/core/index.js');
    const spec = JSON.parse(readFileSync(join(root, 'crew.json'), 'utf8'));
    const reps = await (await call('POST', '/api/replicate', { path: 'crew.json', seeds: '1-4', duration: 600 })).json();
    const lib = replicateScenario(spec, { seeds: [1, 2, 3, 4], duration: 600 });
    expect(reps.seeds).toEqual([1, 2, 3, 4]);
    expect(reps.summary.map((x: any) => x.mean)).toEqual(lib.summary.map((x: any) => x.mean));
    expect(reps.summary.map((x: any) => x.half)).toEqual(lib.summary.map((x: any) => x.half));
    const variant = { ...spec, nodes: spec.nodes.map((n: any) => (n.type === 'crew' ? { ...n, size: (n.size ?? 1) + 1 } : n)) };
    const cmp = await (await call('POST', '/api/compare', { variants: [{ name: 'base', path: 'crew.json' }, { name: 'more crew', scenario: variant }], seeds: '1-4', duration: 600 })).json();
    const want = pairedComparison(spec, variant, { seeds: [1, 2, 3, 4], duration: 600 });
    expect(cmp.baseline).toBe('base');
    expect(cmp.results[0].differences.map((d: any) => [d.kpi, d.diff.mean, d.significant])).toEqual(want.map((d: any) => [d.kpi, d.diff.mean, d.significant]));
    expect((await call('POST', '/api/replicate', { path: 'crew.json', seeds: '1-500' })).status).toBe(400);
    expect((await call('POST', '/api/compare', { variants: [{ name: 'one', path: 'crew.json' }] })).status).toBe(400);
  }, 60_000);

  it('serves the 3D view as the built page, under a policy that allows only its own script', async () => {
    const r = await (await call('POST', '/api/view', { path: 'yard.json', operationsPath: 'yard-operations.json' })).json();
    expect(r.url).toMatch(/^\/view\/[A-Za-z0-9_-]{32}$/);
    const page = await fetch(`${s.origin}${r.url}`);
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain('id="of3d-scene"');
    const csp = page.headers.get('content-security-policy')!;
    const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => `'sha256-${createHash('sha256').update(m[1], 'utf8').digest('base64')}'`);
    expect(scripts.length).toBe(1);
    expect(csp).toContain(`script-src ${scripts[0]};`);
    expect(csp).toContain("default-src 'none'");
    expect(csp).not.toMatch(/script-src[^;]*unsafe/);
    expect((await fetch(`${s.origin}/view/${'A'.repeat(32)}`)).status).toBe(404);
  }, 60_000);
});

describe.skipIf(!built)('openflow3d studio on the command line', () => {
  it('prints the address on 127.0.0.1 and refuses a bad port or a missing folder', async () => {
    const { spawn } = await mod('node:child_process');
    const dir = mkdtempSync(join(tmpdir(), 'of3d-studio-cli-'));
    const child = spawn(execPath, [bin, 'studio', dir], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.setEncoding('utf8').on('data', (d: string) => (out += d));
    const end = Date.now() + 30_000;
    while (!/Open http/.test(out) && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
    child.kill('SIGTERM');
    const url = /Open (http\S+)/.exec(out)?.[1];
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/#token=[A-Za-z0-9_-]{43}$/);
    const bad = await runNode([bin, 'studio', dir, '--port', '99999']);
    expect(bad.code).toBe(1);
    expect(bad.err).toMatch(/--port must be a whole number from 0 to 65535/);
    const missing = await runNode([bin, 'studio', join(dir, 'nope')]);
    expect(missing.code).toBe(1);
    expect(missing.err).toMatch(/no such folder/);
    const wrongFlag = await runNode([bin, 'studio', dir, '--seeds', '1-3']);
    expect(wrongFlag.err).toMatch(/--seeds does not apply to studio/);
  }, 60_000);
});
