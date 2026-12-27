// `openflow3d bundle keys|create|verify|open` and `openflow3d build --bundle`:
// key files written 0600 and never printed, files never written over,
// tampered, untrusted and wrong-key bundles refused with exit 1, and a built
// page that holds no readable model or key. Runs the built CLI (dist/).
import { describe, expect, it } from 'vitest';
import { distFresh } from './helpers/dist.js';
import { runNode } from './helpers/spawn.js';

const mod = (m: string) => import(m) as Promise<any>;
const { mkdtempSync, writeFileSync, readFileSync, existsSync, statSync } = await mod('node:fs');
const { tmpdir } = await mod('node:os');
const { join } = await mod('node:path');

const built = distFresh();
const bin = new URL('../bin/openflow3d.mjs', import.meta.url).pathname;
const dir: string = mkdtempSync(join(tmpdir(), 'of3d-bundle-'));
const at = (f: string) => join(dir, f);
const scenario = new URL('../examples/scenarios/goods-to-person.json', import.meta.url).pathname;
const yard = new URL('../examples/operations/truck-yard.json', import.meta.url).pathname;
const yardOps = new URL('../examples/operations/truck-yard-operations.json', import.meta.url).pathname;
const cli = async (...args: string[]) => {
  const r = await runNode([bin, ...args], { timeout: 55_000 });
  return { code: r.code ?? -1, out: r.out, err: r.err };
};
const ids = (file: string): string[] => JSON.parse(readFileSync(file, 'utf8')).nodes.map((n: { id: string }) => n.id);

describe.skipIf(!built)('openflow3d bundle', { timeout: 60_000 }, () => {
  it('keys: writes the private key 0600 and the public one beside it; prints neither key; never writes over', async () => {
    const r = await cli('bundle', 'keys', '-o', at('me.key.json'), '--owner', 'Example Maker');
    expect(r.code, r.err).toBe(0);
    const priv = JSON.parse(readFileSync(at('me.key.json'), 'utf8'));
    const pub = JSON.parse(readFileSync(at('me.pub.json'), 'utf8'));
    expect(statSync(at('me.key.json')).mode & 0o777).toBe(0o600);
    expect(priv.type).toBe('ed25519-private');
    expect(pub).toEqual({ format: 'openflow3d.key/1', type: 'ed25519-public', keyId: priv.keyId, publicKey: priv.publicKey, owner: 'Example Maker' });
    expect(r.out + r.err).not.toContain(priv.privateKey);
    expect(r.out).toContain(priv.keyId);
    const again = await cli('bundle', 'keys', '-o', at('me.key.json'));
    expect(again.code).toBe(1);
    expect(again.err).toMatch(/already exists/);
    expect(JSON.parse(readFileSync(at('me.key.json'), 'utf8'))).toEqual(priv);
    expect((await cli('bundle', 'keys', '-o', at('other.key.json'), '--public', at('other-public.json'))).code).toBe(0);
    expect(existsSync(at('other-public.json'))).toBe(true);
  });

  it('create --encrypt key: the key goes to a 0600 file, never to the output; verify and open', async () => {
    const r = await cli('bundle', 'create', scenario, '--sign', at('me.key.json'), '--encrypt', 'key', '--key-file', at('m.key'), '--author', 'A. Maker', '--model-version', '2', '-o', at('m.bundle.json'));
    expect(r.code, r.err).toBe(0);
    const key = readFileSync(at('m.key'), 'utf8').trim();
    expect(key).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(statSync(at('m.key')).mode & 0o777).toBe(0o600);
    expect(r.out + r.err).not.toContain(key);
    const text = readFileSync(at('m.bundle.json'), 'utf8');
    expect(text).not.toContain(key);
    for (const id of ids(scenario)) expect(text).not.toContain(`"${id}"`);
    expect(JSON.parse(text).meta).toMatchObject({ author: 'A. Maker', version: '2', files: [{ name: 'goods-to-person.json', kind: 'scenario' }] });

    const v = await cli('bundle', 'verify', at('m.bundle.json'), '--trust', at('me.pub.json'));
    expect(v.code, v.err).toBe(0);
    expect(v.out).toMatch(/signature sound.*trusted key/);
    expect(v.out).toMatch(/not decrypted/);
    const full = await cli('bundle', 'verify', at('m.bundle.json'), '--trust', at('me.pub.json'), '--key-file', at('m.key'), '--json');
    expect(full.code, full.err).toBe(0);
    expect(JSON.parse(full.out)).toMatchObject({ ok: true, encrypted: true, filesChecked: true });

    const o = await cli('bundle', 'open', at('m.bundle.json'), '--trust', at('me.pub.json'), '--key-file', at('m.key'), '-o', at('out'));
    expect(o.code, o.err).toBe(0);
    expect(readFileSync(at('out/goods-to-person.json'), 'utf8')).toBe(readFileSync(scenario, 'utf8'));
    const twice = await cli('bundle', 'open', at('m.bundle.json'), '--trust', at('me.pub.json'), '--key-file', at('m.key'), '-o', at('out'));
    expect(twice.code).toBe(1);
    expect(twice.err).toMatch(/already exists/);
  });

  it('refuses a tampered bundle, an untrusted signer and a wrong key, with exit 1', async () => {
    const text = readFileSync(at('m.bundle.json'), 'utf8');
    writeFileSync(at('t.json'), text.replace('"A. Maker"', '"B. Maker"'));
    const t = await cli('bundle', 'verify', at('t.json'), '--trust', at('me.pub.json'));
    expect(t.code).toBe(1);
    expect(t.err).toMatch(/REFUSED \(tampered\)/);
    const u = await cli('bundle', 'verify', at('m.bundle.json'), '--trust', at('other-public.json'));
    expect(u.code).toBe(1);
    expect(u.err).toMatch(/REFUSED \(untrusted signer\)/);
    writeFileSync(at('bad.key'), 'A'.repeat(43));
    const w = await cli('bundle', 'open', at('m.bundle.json'), '--trust', at('me.pub.json'), '--key-file', at('bad.key'), '-o', at('out2'));
    expect(w.code).toBe(1);
    expect(w.err).toMatch(/wrong key/);
    expect(existsSync(at('out2'))).toBe(false);
    // Several trusted keys, comma-separated.
    expect((await cli('bundle', 'verify', at('m.bundle.json'), '--trust', `${at('other-public.json')},${at('me.pub.json')}`)).code).toBe(0);
  });

  it('create --encrypt passphrase reads the passphrase from a file; with operations; signed-only bundles', async () => {
    writeFileSync(at('pass.txt'), 'four unrelated words here\n');
    const r = await cli('bundle', 'create', yard, '--operations', yardOps, '--sign', at('me.key.json'), '--encrypt', 'passphrase', '--passphrase-file', at('pass.txt'), '-o', at('p.bundle.json'));
    expect(r.code, r.err).toBe(0);
    expect(r.out).toMatch(/PBKDF2-SHA256, 600000 iterations/);
    expect(r.out + r.err).not.toContain('four unrelated');
    const ok = await cli('bundle', 'verify', at('p.bundle.json'), '--trust', at('me.pub.json'), '--passphrase-file', at('pass.txt'));
    expect(ok.code, ok.err).toBe(0);
    writeFileSync(at('wrong.txt'), 'four unrelated words there\n');
    const bad = await cli('bundle', 'verify', at('p.bundle.json'), '--trust', at('me.pub.json'), '--passphrase-file', at('wrong.txt'));
    expect(bad.code).toBe(1);
    expect(bad.err).toMatch(/wrong passphrase/);
    const plain = await cli('bundle', 'create', scenario, '--sign', at('me.key.json'), '-o', at('s.bundle.json'));
    expect(plain.code, plain.err).toBe(0);
    expect(plain.out).toMatch(/not encrypted/);
    const sv = await cli('bundle', 'verify', at('s.bundle.json'), '--trust', at('me.pub.json'));
    expect(sv.code, sv.err).toBe(0);
    expect(sv.out).toMatch(/every file matches its digest/);
  });

  it('checks its options', async () => {
    const cases: [string[], RegExp][] = [
      [['bundle'], /give a subcommand/],
      [['bundle', 'sign'], /unknown subcommand "sign"/],
      [['bundle', 'keys'], /give -o/],
      [['bundle', 'create', scenario, '-o', at('x.json')], /give --sign/],
      [['bundle', 'create', scenario, '--sign', at('me.key.json'), '--encrypt', 'key', '-o', at('x.json')], /--key-file/],
      [['bundle', 'create', scenario, '--sign', at('me.key.json'), '--encrypt', 'yes', '-o', at('x.json')], /--encrypt must be "key" or "passphrase"/],
      [['bundle', 'create', scenario, '--sign', at('me.key.json'), '--encrypt', 'passphrase', '-o', at('x.json')], /never taken on the command line/],
      [['bundle', 'create', scenario, '--sign', at('me.pub.json'), '-o', at('x.json')], /private key/],
      [['bundle', 'create', scenario, '--sign', at('me.key.json'), '--encrypt', 'key', '--key-file', at('m.key'), '-o', at('x.json')], /already exists/],
      [['bundle', 'verify', at('m.bundle.json')], /give --trust/],
      [['bundle', 'open', at('m.bundle.json'), '--trust', at('me.pub.json'), '--key-file', at('m.key')], /give -o/],
      [['bundle', 'verify', at('m.bundle.json'), '--trust', at('me.pub.json'), '--json', '--dark'], /--dark does not apply to bundle verify/],
      [['bundle', 'verify', at('s.bundle.json'), '--trust', at('me.pub.json'), '--key-file', at('m.key')], /not encrypted/],
    ];
    for (const [args, msg] of cases) {
      const r = await cli(...args);
      expect(r.code, args.join(' ')).toBe(1);
      expect(r.err, args.join(' ')).toMatch(msg);
    }
  });

  it('build --bundle: a page holding the encrypted bundle and a key form, no readable model, no key', async () => {
    const r = await cli('build', '--bundle', at('m.bundle.json'), '--trust', at('me.pub.json'), '-o', at('page.html'), '--dark');
    expect(r.code, r.err).toBe(0);
    expect(r.out).toMatch(/asks for the key in a form/);
    const html = readFileSync(at('page.html'), 'utf8');
    const key = readFileSync(at('m.key'), 'utf8').trim();
    expect(html).not.toContain(key);
    expect(html).toContain('id="of3d-bundle"');
    expect(html).toContain('id="of3d-runtime"');
    expect(html).not.toContain('<script type="application/json" id="of3d-scene"');
    // The bundle and page data in it hold no node id; the page nowhere holds a node as JSON.
    const data = [...html.matchAll(/<script type="application\/json" id="of3d-bundle(?:-page)?">([\s\S]*?)<\/script>/g)].map((m) => m[1]).join('\n');
    expect(data.length).toBeGreaterThan(1000);
    for (const id of ids(scenario)) {
      expect(data).not.toContain(`"${id}"`);
      expect(html).not.toMatch(new RegExp(`"id":\\s*"${id}"`));
    }
    expect(html).toMatch(/connect-src data: blob:/);
    // A page from an untrusted or tampered bundle is not built.
    const u = await cli('build', '--bundle', at('m.bundle.json'), '--trust', at('other-public.json'), '-o', at('page2.html'));
    expect(u.code).toBe(1);
    expect(existsSync(at('page2.html'))).toBe(false);
    const t = await cli('build', '--bundle', at('t.json'), '--trust', at('me.pub.json'), '-o', at('page2.html'));
    expect(t.code).toBe(1);
    expect(t.err).toMatch(/tampered/);
    const s = await cli('build', scenario, '--bundle', at('m.bundle.json'), '--trust', at('me.pub.json'), '-o', at('page2.html'));
    expect(s.err).toMatch(/give no scenario file/);
    const p = await cli('build', '--bundle', at('m.bundle.json'), '--trust', at('me.pub.json'), '--proof', 'x.json', '-o', at('page2.html'));
    expect(p.err).toMatch(/--proof does not apply to build --bundle/);
  });
});
