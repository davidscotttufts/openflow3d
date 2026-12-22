// @vitest-environment jsdom
// The lock screen of a page built from a bundle (src/standalone/bundle-unlock.ts):
// it asks for the key in a form (a field with no name, so nothing could go in
// an address), lets the viewer try again after a wrong key, starts the scene
// only once the bundle opens, and refuses tampered or untrusted bundles.
import { beforeAll, describe, expect, it } from 'vitest';
import { createBundle, generateSigningKeys, publicKeyFile, type ModelBundle, type SigningKeys } from '../src/bundle/index.js';
import { unlockPage } from '../src/standalone/bundle-unlock.js';
import { goodsToPersonSpec } from '../examples/scenarios/goods-to-person.js';

const { webcrypto } = (await import('node:crypto' as string)) as { webcrypto: any };

// Node's WebCrypto (the same API a browser has), given bytes it accepts: under jsdom, typed arrays and
// ArrayBuffers come from the DOM's realm, which Node's WebCrypto refuses as "not an ArrayBuffer".
const node = (globalThis as unknown as { Buffer: { from(a: ArrayLike<number>): Uint8Array } }).Buffer;
const bytes = (v: unknown): unknown => {
  if (v && typeof v === 'object' && 'byteLength' in v && !('name' in v) && !('kty' in v)) {
    const view = ArrayBuffer.isView(v) ? new Uint8Array(v.buffer, v.byteOffset, v.byteLength) : new Uint8Array(v as ArrayBuffer);
    return node.from(view);
  }
  if (v && typeof v === 'object' && !Array.isArray(v) && 'name' in v) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, bytes(x)]));
  return v;
};
beforeAll(() => {
  const subtle = new Proxy(webcrypto.subtle, {
    get: (t, k) => (typeof (t as any)[k] === 'function' ? (...a: unknown[]) => (t as any)[k](...a.map(bytes)) : (t as any)[k]),
  });
  Object.defineProperty(globalThis, 'crypto', { value: { subtle, getRandomValues: (b: Uint8Array) => webcrypto.getRandomValues(b) }, configurable: true });
});

const scenario = JSON.parse(JSON.stringify(goodsToPersonSpec({ stations: 2 })));
let me: SigningKeys;
let other: SigningKeys;

/** A page as `openflow3d build --bundle` writes it, without the runtime. */
function page(bundle: ModelBundle, trust: SigningKeys, extra: Record<string, unknown> = {}) {
  document.body.innerHTML = '<main id="view"></main>';
  const add = (id: string, v: unknown) => {
    const s = document.createElement('script');
    s.type = 'application/json';
    s.id = id;
    s.textContent = JSON.stringify(v);
    document.body.append(s);
  };
  add('of3d-bundle', bundle);
  add('of3d-bundle-page', { trust: [publicKeyFile(trust)], view: { dark: true }, ...extra });
}

async function until(cond: () => boolean) {
  for (let i = 0; i < 400 && !cond(); i++) await new Promise((r) => setTimeout(r, 5));
}
const submit = (value: string) => {
  const input = document.getElementById('of3d-lock-key') as HTMLInputElement;
  input.value = value;
  input.form!.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
};
const alertText = () => document.querySelector('#of3d-lock [role=alert]')?.textContent ?? '';

describe('bundle page lock screen', () => {
  beforeAll(async () => {
    me = await generateSigningKeys();
    other = await generateSigningKeys();
  });

  it('asks for the key in a form field with no name; a wrong key can be retried; the right one starts the scene', async () => {
    const { bundle, key } = await createBundle([{ name: 's.json', kind: 'scenario', content: scenario }], { sign: me, encrypt: true, author: 'A. Maker', version: '2' });
    page(bundle, me, { title: 'Our line' });
    const started: Record<string, unknown>[] = [];
    const done = unlockPage(document, { start: (s) => started.push(s) });
    await until(() => !!document.getElementById('of3d-lock-key'));
    expect(document.getElementById('of3d-lock-title')!.textContent).toBe('Our line');
    expect(document.getElementById('of3d-lock')!.textContent).toMatch(/By A\. Maker\. Version 2\. Signed with key [0-9a-f]{16}/);
    const input = document.getElementById('of3d-lock-key') as HTMLInputElement;
    expect(input.type).toBe('password');
    expect(input.hasAttribute('name')).toBe(false);
    expect(document.querySelector('#of3d-lock label')!.textContent).toBe('Key');
    expect(input.form!.getAttribute('action')).toBeNull();

    submit('A'.repeat(43));
    await until(() => /does not open/.test(alertText()));
    expect(alertText()).toMatch(/does not open this model/);
    expect(input.value).toBe('');
    expect(input.disabled).toBe(false);
    expect(started).toHaveLength(0);

    submit('not a key');
    await until(() => /not a model key/.test(alertText()));
    expect(started).toHaveLength(0);

    submit(key!);
    expect(await done).toBe('opened');
    expect(started).toHaveLength(1);
    expect(started[0]).toMatchObject({ title: 'Our line', scenario, view: { dark: true } });
    expect(document.getElementById('of3d-lock')).toBeNull();
    // The key was read from the form only: never put in the address.
    expect(location.href).not.toContain(key!);
  });

  it('asks for a passphrase when the bundle has one, and passes the operations file on', async () => {
    const yard = (await import('../examples/operations/truck-yard.json', { with: { type: 'json' } })).default;
    const ops = (await import('../examples/operations/truck-yard-operations.json', { with: { type: 'json' } })).default;
    const { bundle } = await createBundle(
      [
        { name: 'y.json', kind: 'scenario', content: yard },
        { name: 'o.json', kind: 'operations', content: ops },
      ],
      { sign: me, encrypt: { passphrase: 'four unrelated words here' } },
    );
    page(bundle, me);
    const started: Record<string, unknown>[] = [];
    const done = unlockPage(document, { start: (s) => started.push(s) });
    await until(() => !!document.getElementById('of3d-lock-key'));
    expect(document.querySelector('#of3d-lock label')!.textContent).toBe('Passphrase');
    submit('four unrelated words there');
    await until(() => /Wrong passphrase/.test(alertText()));
    submit('four unrelated words here');
    expect(await done).toBe('opened');
    expect(started[0]).toMatchObject({ scenario: yard, operations: ops });
  });

  it('refuses a bundle signed by a key the page does not trust, without asking for a key', async () => {
    const { bundle } = await createBundle([{ name: 's.json', kind: 'scenario', content: scenario }], { sign: other, encrypt: true });
    page(bundle, me);
    const started: unknown[] = [];
    expect(await unlockPage(document, { start: (s) => started.push(s) })).toBe('refused');
    expect(document.getElementById('of3d-lock-key')).toBeNull();
    expect(alertText()).toMatch(/signed by someone this page does not trust/);
    expect(started).toHaveLength(0);
  });

  it('refuses a tampered encrypted bundle before asking for a key', async () => {
    const { bundle } = await createBundle([{ name: 's.json', kind: 'scenario', content: scenario }], { sign: me, encrypt: true });
    const changed = JSON.parse(JSON.stringify(bundle));
    changed.meta.title = 'Another';
    page(changed, me);
    expect(await unlockPage(document, { start: () => {} })).toBe('refused');
    expect(alertText()).toMatch(/changed after it was signed/);
    expect(document.getElementById('of3d-lock-key')).toBeNull();
  });

  it('refuses a tampered bundle; opens a signed-only bundle at once', async () => {
    const { bundle } = await createBundle([{ name: 's.json', kind: 'scenario', content: scenario }], { sign: me });
    const changed = JSON.parse(JSON.stringify(bundle));
    changed.payload.files['s.json'] = changed.payload.files['s.json'].replace('2', '3');
    page(changed, me);
    const started: unknown[] = [];
    expect(await unlockPage(document, { start: (s) => started.push(s) })).toBe('refused');
    expect(alertText()).toMatch(/changed after it was signed/);
    expect(document.getElementById('of3d-lock-key')).toBeNull();
    expect(started).toHaveLength(0);

    page(bundle, me);
    expect(await unlockPage(document, { start: (s) => started.push(s) })).toBe('opened');
    expect(started).toHaveLength(1);
  });

  it('without a start function, puts the scene in #of3d-scene and runs the runtime the page carries', async () => {
    const { bundle } = await createBundle([{ name: 's.json', kind: 'scenario', content: scenario }], { sign: me });
    page(bundle, me);
    const rt = document.createElement('script');
    rt.type = 'text/plain';
    rt.id = 'of3d-runtime';
    rt.textContent = 'window.__ran = JSON.parse(document.getElementById("of3d-scene").textContent).scenario.name;';
    document.body.append(rt);
    expect(await unlockPage(document)).toBe('opened');
    const scene = document.querySelector('script#of3d-scene') as HTMLScriptElement;
    expect(JSON.parse(scene.textContent!).scenario).toEqual(scenario);
    expect(document.querySelectorAll('script:not([type])')).toHaveLength(1);
  });
});
