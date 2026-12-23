// openflow3d/bundle: signed, tamper-evident model bundles, optionally encrypted.
// Round trips, every tamper case, wrong and untrusted keys, the passphrase
// path, the canonical text, the typed errors and the schema file.
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BUNDLE_FORMAT,
  BUNDLE_LIMITS,
  BundleError,
  BundleTamperedError,
  BundleUntrustedError,
  BundleVersionError,
  BundleWrongKeyError,
  bundleInfo,
  bundleJsonSchema,
  bundleSigningText,
  checkBundle,
  createBundle,
  generateBundleKey,
  generateSigningKeys,
  openBundle,
  publicKeyFile,
  verifyBundle,
  type ModelBundle,
  type SigningKeys,
} from '../src/bundle/index.js';
import { VERSION } from '../src/core/index.js';
import { ed25519Sign, importPrivateKey } from '../src/bundle/crypto.js';
import { fromB64url, toB64url } from '../src/bundle/format.js';
import { goodsToPersonSpec } from '../examples/scenarios/goods-to-person.js';

const mod = (m: string) => import(m) as Promise<any>;
const { readFileSync } = await mod('node:fs');
const read = (f: string) => JSON.parse(readFileSync(new URL(`../${f}`, import.meta.url), 'utf8'));

const scenario = goodsToPersonSpec({ stations: 2 });
const operations = read('examples/operations/truck-yard-operations.json');
const yard = read('examples/operations/truck-yard.json');
const me: SigningKeys = await generateSigningKeys({ owner: 'Example Maker' });
const other: SigningKeys = await generateSigningKeys();
const trust = [publicKeyFile(me)];
const files = [{ name: 'plant.json', kind: 'scenario' as const, content: scenario }];
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));

/** Re-sign a changed bundle with a key (as someone holding that private key could). */
async function resign(b: ModelBundle, keys: SigningKeys): Promise<ModelBundle> {
  const key = await importPrivateKey(fromB64url(keys.privateKey));
  const value = await ed25519Sign(key, bundleSigningText(b));
  return { ...b, signature: { algorithm: 'Ed25519', keyId: keys.keyId, publicKey: keys.publicKey, value: toB64url(value) } };
}

/** The error a promise rejects with. */
async function refusal(p: Promise<unknown>): Promise<BundleError> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(BundleError);
    return e as BundleError;
  }
  throw new Error('expected a refusal, but it opened');
}

/** Flip one character of base64url text (to another valid character). */
const flip = (s: string, at = 10) => s.slice(0, at) + (s[at] === 'A' ? 'B' : 'A') + s.slice(at + 1);

afterEach(() => vi.restoreAllMocks());

describe('keys', () => {
  it('makes Ed25519 key pairs with a key id, and a public key file without the private key', () => {
    expect(me.format).toBe('openflow3d.key/1');
    expect(me.type).toBe('ed25519-private');
    expect(me.keyId).toMatch(/^[0-9a-f]{16}$/);
    expect(fromB64url(me.publicKey)).toHaveLength(32);
    const pub = publicKeyFile(me);
    expect(pub).toEqual({ format: 'openflow3d.key/1', type: 'ed25519-public', keyId: me.keyId, publicKey: me.publicKey, owner: 'Example Maker' });
    expect(JSON.stringify(pub)).not.toContain(me.privateKey);
    expect(me.keyId).not.toBe(other.keyId);
  });

  it('makes 256-bit bundle keys, each different', () => {
    const k = generateBundleKey();
    expect(k).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(fromB64url(k)).toHaveLength(32);
    expect(generateBundleKey()).not.toBe(k);
  });
});

describe('round trips', () => {
  it('signed only: opens with the trusted key and gives back every file exactly', async () => {
    const { bundle, key } = await createBundle(
      [
        { name: 'yard.json', kind: 'scenario', content: yard },
        { name: 'yard-ops.json', kind: 'operations', content: operations },
        { name: 'models.json', kind: 'assets', content: { 'load:tote': 'tote.glb' } },
        { name: 'notes/readme.txt', content: 'Assumed figures, invented for the example.\n' },
      ],
      { sign: me, author: 'A. Maker', version: '3.1', title: 'Yard model' },
    );
    expect(key).toBeUndefined();
    expect(bundle.format).toBe(BUNDLE_FORMAT);
    expect(bundle.payload.encryption).toBe('none');
    expect(bundle.meta).toMatchObject({ title: 'Yard model', author: 'A. Maker', version: '3.1', engine: VERSION });
    expect(bundle.meta.files.map((f) => [f.name, f.kind])).toEqual([
      ['yard.json', 'scenario'],
      ['yard-ops.json', 'operations'],
      ['models.json', 'assets'],
      ['notes/readme.txt', 'other'],
    ]);
    const opened = await openBundle(JSON.parse(JSON.stringify(bundle)), { trustedKeys: trust });
    expect(opened.scenario).toEqual(yard);
    expect(opened.operations).toEqual(operations);
    expect(opened.assets).toEqual({ 'load:tote': 'tote.glb' });
    expect(opened.files[3]!.content).toBe('Assumed figures, invented for the example.\n');
    expect(opened.signer.keyId).toBe(me.keyId);
    // Text goes in as it is: the digest is of the file's own bytes.
    const text = '{ "x": 1 }';
    const b2 = await createBundle([{ name: 'a.json', kind: 'other', content: text }], { sign: me });
    expect((await openBundle(b2.bundle, { trustedKeys: trust })).files[0]!.content).toBe(text);
    // Also from the file's text.
    expect((await openBundle(JSON.stringify(bundle), { trustedKeys: trust })).scenario).toEqual(yard);
  });

  it('encrypted with a new random key: the files are not in the bundle, and the key opens it', async () => {
    const { bundle, key } = await createBundle(files, { sign: me, encrypt: true });
    expect(key).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const text = JSON.stringify(bundle);
    expect(text).not.toContain('"nodes"');
    for (const n of scenario.nodes) expect(text).not.toContain(`"${n.id}"`);
    expect(bundle.payload).toMatchObject({ encryption: 'aes-256-gcm', keyFrom: 'key' });
    const opened = await openBundle(bundle, { trustedKeys: trust, key: key! });
    expect(opened.scenario).toEqual(scenario);
    expect(opened.encrypted).toBe(true);
    // Each bundle gets a new key and nonce.
    const again = await createBundle(files, { sign: me, encrypt: true });
    expect(again.key).not.toBe(key);
  });

  it('encrypted with your own key', async () => {
    const own = generateBundleKey();
    const { bundle, key } = await createBundle(files, { sign: me, encrypt: { key: own } });
    expect(key).toBe(own);
    expect((await openBundle(bundle, { trustedKeys: trust, key: ` ${own}\n` })).scenario).toEqual(scenario);
  });

  it('encrypted with a passphrase: PBKDF2-SHA256, 600,000 iterations by default, salt stored', async () => {
    const { bundle, key } = await createBundle(files, { sign: me, encrypt: { passphrase: 'four unrelated words here' } });
    expect(key).toBeUndefined();
    const p = bundle.payload as { kdf: { name: string; iterations: number; salt: string }; keyFrom: string };
    expect(p.keyFrom).toBe('passphrase');
    expect(p.kdf.name).toBe('PBKDF2-SHA256');
    expect(p.kdf.iterations).toBe(600_000);
    expect(fromB64url(p.kdf.salt)).toHaveLength(16);
    expect((await openBundle(bundle, { trustedKeys: trust, passphrase: 'four unrelated words here' })).scenario).toEqual(scenario);
    const wrong = await refusal(openBundle(bundle, { trustedKeys: trust, passphrase: 'four unrelated words there' }));
    expect(wrong).toBeInstanceOf(BundleWrongKeyError);
    expect(wrong.code).toBe('wrong-passphrase');
    // More iterations are kept as given.
    const more = await createBundle(files, { sign: me, encrypt: { passphrase: 'four unrelated words here', iterations: 700_000 } });
    expect((more.bundle.payload as { kdf: { iterations: number } }).kdf.iterations).toBe(700_000);
    expect((await openBundle(more.bundle, { trustedKeys: trust, passphrase: 'four unrelated words here' })).scenario).toEqual(scenario);
  });

  it('accepts several trusted keys, a key pair, or the public key as text', async () => {
    const { bundle } = await createBundle(files, { sign: me });
    await expect(openBundle(bundle, { trustedKeys: [publicKeyFile(other), publicKeyFile(me)] })).resolves.toBeTruthy();
    await expect(openBundle(bundle, { trustedKeys: [me] })).resolves.toBeTruthy();
    await expect(openBundle(bundle, { trustedKeys: [me.publicKey] })).resolves.toBeTruthy();
  });

  it('verifyBundle checks the signature without the key; bundleInfo reads without checking', async () => {
    const { bundle } = await createBundle(files, { sign: me, encrypt: true });
    const v = await verifyBundle(bundle, { trustedKeys: trust });
    expect(v).toMatchObject({ encrypted: true, keyFrom: 'key', signer: { keyId: me.keyId } });
    expect(bundleInfo(bundle).meta.title).toBe(scenario.name);
    await expect(verifyBundle(bundle, { trustedKeys: [publicKeyFile(other)] })).rejects.toBeInstanceOf(BundleUntrustedError);
  });
});

describe('canonical serialisation', () => {
  it('is the same text whatever order the keys are in, and the same bundle from the same inputs', async () => {
    const created = '2026-01-31T09:00:00.000Z';
    const a = await createBundle(files, { sign: me, created, author: 'A' });
    const b = await createBundle(files, { sign: me, created: new Date(created), author: 'A' });
    // Ed25519 signatures are deterministic: the whole bundle repeats.
    expect(JSON.stringify(b.bundle)).toBe(JSON.stringify(a.bundle));
    const reordered = { payload: a.bundle.payload, meta: Object.fromEntries(Object.entries(a.bundle.meta).reverse()), format: a.bundle.format } as unknown as ModelBundle;
    expect(bundleSigningText(reordered)).toBe(bundleSigningText(a.bundle));
    // The exact text of a small bundle.
    const tiny = { format: BUNDLE_FORMAT, meta: { title: 'T', created, engine: 'x', files: [{ sha256: 'a'.repeat(64), name: 'n', kind: 'other', chars: 1 }] }, payload: { files: { n: 'é' }, encryption: 'none' } } as unknown as ModelBundle;
    expect(bundleSigningText(tiny)).toBe(
      `openflow3d bundle signature v1\n{"format":"openflow3d.bundle/1","meta":{"created":"${created}","engine":"x","files":[{"chars":1,"kind":"other","name":"n","sha256":"${'a'.repeat(64)}"}],"title":"T"},"payload":{"encryption":"none","files":{"n":"é"}}}`,
    );
    // A bundle written with its keys in another order still opens (the signature is over the canonical text).
    const shuffled = JSON.parse(JSON.stringify({ signature: a.bundle.signature, payload: a.bundle.payload, meta: reordered.meta, format: a.bundle.format, $schema: 'x' }));
    await expect(openBundle(shuffled, { trustedKeys: trust })).resolves.toBeTruthy();
  });
});

const made = await createBundle(files, { sign: me });
const enc = await createBundle(files, { sign: me, encrypt: true });
const key = enc.key!;
const pass = await createBundle(files, { sign: me, encrypt: { passphrase: 'four unrelated words here' } });

describe('tampering is refused', () => {
  it('a changed file in a signed bundle', async () => {
    const b = clone(made.bundle);
    const p = b.payload as { files: Record<string, string> };
    p.files['plant.json'] = p.files['plant.json']!.replace('2', '3');
    const e = await refusal(openBundle(b, { trustedKeys: trust }));
    expect(e).toBeInstanceOf(BundleTamperedError);
    expect(e.code).toBe('tampered');
    expect(e.message).toMatch(/changed after it was signed/);
    await expect(verifyBundle(b, { trustedKeys: trust })).rejects.toBeInstanceOf(BundleTamperedError);
  });

  it('changed encrypted data, nonce or salt', async () => {
    for (const change of [(p: any) => (p.data = flip(p.data, 20)), (p: any) => (p.iv = flip(p.iv, 3))]) {
      const b = clone(enc.bundle);
      change(b.payload);
      expect((await refusal(openBundle(b, { trustedKeys: trust, key }))).code).toBe('tampered');
    }
    const b = clone(pass.bundle);
    (b.payload as any).kdf.salt = flip((b.payload as any).kdf.salt, 2);
    expect((await refusal(openBundle(b, { trustedKeys: trust, passphrase: 'four unrelated words here' }))).code).toBe('tampered');
    const c = clone(pass.bundle);
    (c.payload as any).kdf.iterations = 600_001;
    expect((await refusal(openBundle(c, { trustedKeys: trust, passphrase: 'four unrelated words here' }))).code).toBe('tampered');
  });

  it('changed metadata: title, author, created, engine, a file kind, a listed digest', async () => {
    const changes: ((m: any) => void)[] = [
      (m) => (m.title = 'Another'),
      (m) => (m.author = 'Someone else'),
      (m) => (m.created = '2020-01-01T00:00:00Z'),
      (m) => (m.engine = '0.1.0'),
      (m) => (m.files[0].kind = 'other'),
      (m) => (m.files[0].sha256 = 'f'.repeat(64)),
    ];
    for (const change of changes) {
      for (const [bundle, secret] of [
        [made.bundle, {}],
        [enc.bundle, { key }],
      ] as const) {
        const b = clone(bundle);
        change(b.meta);
        expect((await refusal(openBundle(b, { trustedKeys: trust, ...secret }))).code).toBe('tampered');
      }
    }
  });

  it('a changed signature, or a key id that is not its key', async () => {
    const b = clone(made.bundle);
    b.signature.value = flip(b.signature.value, 5);
    expect((await refusal(openBundle(b, { trustedKeys: trust }))).code).toBe('tampered');
    const c = clone(made.bundle);
    c.signature.keyId = other.keyId;
    expect((await refusal(openBundle(c, { trustedKeys: trust }))).code).toBe('tampered');
  });

  it('a file that does not match its digest, even when the trusted key signed it', async () => {
    // The maker's own key re-signs a bundle whose file and digest disagree: the digest check still refuses it.
    const b = clone(made.bundle);
    (b.payload as { files: Record<string, string> }).files['plant.json'] += ' ';
    const resigned = await resign(b, me);
    const e = await refusal(openBundle(resigned, { trustedKeys: trust }));
    expect(e.code).toBe('tampered');
    expect(e.message).toMatch(/does not match its digest/);
    // In an encrypted bundle too: a file left out, or one more, inside the encryption.
    const odd = await createBundle(files, { sign: me, encrypt: { key } });
    const plain = JSON.stringify({ files: { 'plant.json': JSON.stringify(scenario, null, 2), 'extra.json': '{}' } });
    const { aesEncrypt, aesKey } = await import('../src/bundle/crypto.js');
    const { bundleAad } = await import('../src/bundle/format.js');
    const iv = new Uint8Array(12).fill(7);
    const data = await aesEncrypt(await aesKey(fromB64url(key)), iv, plain, bundleAad(odd.bundle));
    const extra = await resign({ ...odd.bundle, payload: { ...(odd.bundle.payload as any), iv: toB64url(iv), data: toB64url(data) } }, me);
    expect((await refusal(openBundle(extra, { trustedKeys: trust, key }))).message).toMatch(/does not list/);
  });

  it('encrypted files moved under other metadata do not decrypt (the metadata is bound to them)', async () => {
    const a = await createBundle(files, { sign: me, encrypt: { key } });
    const b = await createBundle([{ name: 'plant.json', kind: 'scenario', content: goodsToPersonSpec({ stations: 3 }) }], { sign: me, encrypt: { key } });
    const swapped = await resign({ ...b.bundle, payload: a.bundle.payload }, me);
    const e = await refusal(openBundle(swapped, { trustedKeys: trust, key }));
    expect(e.code).toBe('wrong-key');
  });
});

describe('keys that are wrong, missing or untrusted', () => {
  it('the wrong key is refused as such (the bundle is intact)', async () => {
    const e = await refusal(openBundle(enc.bundle, { trustedKeys: trust, key: generateBundleKey() }));
    expect(e).toBeInstanceOf(BundleWrongKeyError);
    expect(e.code).toBe('wrong-key');
    expect(e.message).toMatch(/intact/);
  });

  it('a malformed key, a missing key, a key for a passphrase bundle and the reverse', async () => {
    expect((await refusal(openBundle(enc.bundle, { trustedKeys: trust, key: 'short' }))).code).toBe('invalid');
    expect((await refusal(openBundle(enc.bundle, { trustedKeys: trust, key: '!!!!' }))).code).toBe('invalid');
    expect((await refusal(openBundle(enc.bundle, { trustedKeys: trust }))).code).toBe('key-needed');
    expect((await refusal(openBundle(enc.bundle, { trustedKeys: trust, passphrase: 'x' }))).code).toBe('key-needed');
    expect((await refusal(openBundle(pass.bundle, { trustedKeys: trust, key: enc.key! }))).code).toBe('key-needed');
    expect((await refusal(openBundle(pass.bundle, { trustedKeys: trust }))).code).toBe('key-needed');
    const plain = await createBundle(files, { sign: me });
    expect((await refusal(openBundle(plain.bundle, { trustedKeys: trust, key: enc.key! }))).message).toMatch(/not encrypted/);
    expect((await refusal(openBundle(enc.bundle, { trustedKeys: trust, key: enc.key!, passphrase: 'x' }))).message).toMatch(/not both/);
  });

  it('a bundle signed by another key is refused as untrusted, even when its signature is sound', async () => {
    const theirs = await createBundle(files, { sign: other });
    const e = await refusal(openBundle(theirs.bundle, { trustedKeys: trust }));
    expect(e).toBeInstanceOf(BundleUntrustedError);
    expect(e.code).toBe('untrusted');
    // Someone changes a bundle and signs it again with their own key: untrusted.
    const b = clone(enc.bundle);
    b.meta.title = 'Changed';
    expect((await refusal(openBundle(await resign(b, other), { trustedKeys: trust, key: enc.key! }))).code).toBe('untrusted');
  });

  it('no trusted keys, or a trusted key file that was changed, is an error', async () => {
    expect((await refusal(openBundle(enc.bundle, { trustedKeys: [], key: enc.key! }))).message).toMatch(/trustedKeys/);
    expect((await refusal(openBundle(enc.bundle, undefined as never))).code).toBe('invalid');
    const forged = { ...publicKeyFile(me), publicKey: other.publicKey };
    expect((await refusal(openBundle(enc.bundle, { trustedKeys: [forged], key: enc.key! }))).message).toMatch(/does not belong/);
    expect((await refusal(openBundle(enc.bundle, { trustedKeys: ['abc'], key: enc.key! }))).message).toMatch(/32 bytes/);
  });
});

describe('versions and shapes', () => {
  it('another format version or algorithm is refused as unsupported', async () => {
    for (const change of [(b: any) => (b.format = 'openflow3d.bundle/2'), (b: any) => (b.payload.encryption = 'chacha20'), (b: any) => (b.signature.algorithm = 'RSA')]) {
      const b = clone(made.bundle) as any;
      change(b);
      const e = await refusal(openBundle(b, { trustedKeys: trust }));
      expect(e).toBeInstanceOf(BundleVersionError);
      expect(e.code).toBe('unsupported');
    }
    expect(() => checkBundle({ format: 'something else' })).toThrow(/not an openflow3d bundle/);
  });

  it('names the problem in a malformed bundle', () => {
    const cases: [(b: any) => void, RegExp][] = [
      [(b) => delete b.signature, /every bundle is signed/],
      [(b) => (b.meta.files = []), /1 to 64 files/],
      [(b) => (b.meta.files[0].name = '../x'), /file name/],
      [(b) => (b.meta.files[0].sha256 = 'XYZ'), /64 lower-case hex/],
      [(b) => (b.extra = 1), /unknown field "extra"/],
      [(b) => (b.payload.files.other = 'x'), /not listed/],
      [(b) => (b.signature.publicKey = 'abc'), /32 bytes/],
    ];
    for (const [change, msg] of cases) {
      const b = clone(made.bundle) as any;
      change(b);
      expect(() => checkBundle(b), String(msg)).toThrow(msg);
    }
    expect(() => bundleInfo('{')).toThrow(/not valid JSON/);
    expect(() => checkBundle('{}')).toThrow(/JSON.parse/);
  });

  it('createBundle checks every input', async () => {
    const bad: [() => Promise<unknown>, RegExp][] = [
      [() => createBundle(files, {} as never), /give sign/],
      [() => createBundle([], { sign: me }), /1 to 64 files/],
      [() => createBundle([{ name: '/abs', content: 'x' }], { sign: me }), /file name/],
      [() => createBundle([{ name: 'a', content: 'x' }, { name: 'a', content: 'y' }], { sign: me }), /given twice/],
      [() => createBundle([{ name: 'a', kind: 'scenario', content: 'not json' }], { sign: me }), /must be JSON/],
      [() => createBundle([{ name: 'a', kind: 'scenario', content: { nodes: 'x' } }], { sign: me }), /scenario is not valid/],
      [() => createBundle([files[0]!, { name: 'b', kind: 'scenario', content: scenario }], { sign: me }), /at most one scenario/],
      [() => createBundle([{ name: 'o', kind: 'operations', content: operations }], { sign: me }), /belongs to a scenario/],
      [() => createBundle([{ name: 'a', kind: 'model' as never, content: 'x' }], { sign: me }), /kind must be one of/],
      [() => createBundle(files, { sign: publicKeyFile(me) as never }), /private key/],
      [() => createBundle(files, { sign: { ...me, publicKey: other.publicKey } }), /does not belong/],
      [() => createBundle(files, { sign: me, encrypt: { passphrase: 'short' } }), /at least 10 characters/],
      [() => createBundle(files, { sign: me, encrypt: { passphrase: 'long enough passphrase', iterations: 1000 } }), /iterations/],
      [() => createBundle(files, { sign: me, encrypt: { key: 'abc' } }), /32 bytes/],
      [() => createBundle(files, { sign: me, encrypt: 'yes' as never }), /encrypt must be/],
      [() => createBundle(files, { sign: me, created: 'yesterday' }), /created must be/],
      [() => createBundle(files, { sign: me, title: 'x'.repeat(501) }), /title/],
      [() => createBundle(files, { sign: me, colour: 'red' } as never), /unknown option "colour"/],
    ];
    for (const [p, msg] of bad) expect((await refusal(p())).message, String(msg)).toMatch(msg);
    // check: false lets a file the validator would refuse through.
    await expect(createBundle([{ name: 'a', kind: 'scenario', content: { nodes: 'x' } }], { sign: me, check: false })).resolves.toBeTruthy();
  });

  it('refuses a bundle that would make the viewer derive a key for minutes', async () => {
    const b = clone(pass.bundle) as any;
    b.payload.kdf.iterations = BUNDLE_LIMITS.maxIterations + 1;
    expect((await refusal(openBundle(b, { trustedKeys: trust, passphrase: 'four unrelated words here' }))).message).toMatch(/iterations/);
  });
});

describe('runtimes without Ed25519', () => {
  it('fail with a clear error naming what is needed', async () => {
    const err = Object.assign(new Error('Unrecognized algorithm name'), { name: 'NotSupportedError' });
    vi.spyOn(globalThis.crypto.subtle, 'generateKey').mockRejectedValue(err);
    const e = await refusal(generateSigningKeys());
    expect(e.code).toBe('no-ed25519');
    expect(e.message).toMatch(/Ed25519.*Node 20/);
    vi.restoreAllMocks();
    const { bundle } = await createBundle(files, { sign: me });
    vi.spyOn(globalThis.crypto.subtle, 'importKey').mockRejectedValue(err);
    expect((await refusal(openBundle(bundle, { trustedKeys: trust }))).code).toBe('no-ed25519');
  });
});

describe('schema', () => {
  it('schema/bundle-v1.json is up to date (npm run scenarios)', () => {
    expect(read('schema/bundle-v1.json')).toEqual(JSON.parse(JSON.stringify(bundleJsonSchema)));
  });

  it('every field checkBundle knows is in the schema', async () => {
    const enc = await createBundle(files, { sign: me, encrypt: { passphrase: 'four unrelated words here' }, author: 'a', version: 'v' });
    const props = (bundleJsonSchema as any).properties;
    for (const k of Object.keys(enc.bundle)) expect(props).toHaveProperty(k);
    for (const k of Object.keys(enc.bundle.meta)) expect(props.meta.properties).toHaveProperty(k);
    for (const k of Object.keys(enc.bundle.meta.files[0]!)) expect(props.meta.properties.files.items.properties).toHaveProperty(k);
    for (const k of Object.keys(enc.bundle.payload)) expect(props.payload.oneOf[1].properties).toHaveProperty(k);
    for (const k of Object.keys(enc.bundle.signature)) expect(props.signature.properties).toHaveProperty(k);
  });
});
