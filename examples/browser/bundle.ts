// A signed, encrypted model bundle and its checks (openflow3d/bundle,
// experimental). The page makes a key pair in the browser each time it is
// opened (none is stored), bundles the goods-to-person example, then opens
// copies of the bundle: as sent, with one character changed, with the title
// changed, signed by another key, and with the wrong bundle key. Only the
// first opens; it then runs in the 3D view. `npm run demo` builds it into
// site/bundle.html.
import { BundleError, bundleInfo, createBundle, generateBundleKey, generateSigningKeys, openBundle, publicKeyFile } from '../../src/bundle/index.js';
import { type ScenarioSpec, scenarioTimeline } from '../../src/core/index.js';
import { FlowView } from '../../src/three/index.js';
import scenario from '../scenarios/goods-to-person.json';

const info = document.getElementById('info')!;
const result = document.getElementById('result')!;
const cases = document.getElementById('cases')!;
const row = (k: string, v: string) => {
  const dt = document.createElement('dt');
  dt.textContent = k;
  const dd = document.createElement('dd');
  dd.textContent = v;
  info.append(dt, dd);
};

async function main(): Promise<void> {
  let maker: Awaited<ReturnType<typeof generateSigningKeys>>;
  let other: Awaited<ReturnType<typeof generateSigningKeys>>;
  try {
    maker = await generateSigningKeys({ owner: 'The maker (made in this page)' });
    other = await generateSigningKeys({ owner: 'Someone else' });
  } catch (e) {
    info.replaceChildren();
    row('Status', e instanceof BundleError && e.code === 'no-ed25519' ? `This browser has no Ed25519 in WebCrypto, which signing needs (${e.message}).` : `Could not make keys: ${e instanceof Error ? e.message : String(e)}`);
    return;
  }
  const files = [{ name: 'goods-to-person.json', kind: 'scenario' as const, content: scenario }];
  const { bundle, key } = await createBundle(files, { sign: maker, encrypt: true, title: 'Goods-to-person (example)', author: 'The maker', version: '1.0' });
  const trustedKeys = [publicKeyFile(maker)];
  const text = JSON.stringify(bundle);
  const meta = bundleInfo(bundle);
  info.replaceChildren();
  row('Title', `${meta.meta.title ?? '–'} (readable without the key: the metadata is signed, not encrypted)`);
  row('Files', meta.meta.files.map((f) => `${f.name}, ${f.kind}, ${f.chars} characters`).join('; '));
  row('Signed by', `key id ${meta.signer.keyId}`);
  row('Encrypted', meta.encrypted ? `yes, AES-256-GCM, opens with a ${meta.keyFrom ?? 'key'}` : 'no');
  row('Bundle key', `${key!.slice(0, 6)}… (${key!.length} characters, sent separately)`);
  row('Size', `${(text.length / 1024).toFixed(1)} KiB`);
  document.getElementById('raw')!.textContent = `${text.slice(0, 600)}…`;

  // The copies, each changed in one way after signing (or not).
  const copy = () => JSON.parse(text) as typeof bundle;
  const flip = (s: string) => s.slice(0, 40) + (s[40] === 'A' ? 'B' : 'A') + s.slice(41);
  const tries: [string, () => Promise<{ b: typeof bundle; k: string }>][] = [
    ['As sent', async () => ({ b: copy(), k: key! })],
    ['One character of the encrypted data changed', async () => {
      const b = copy();
      if (b.payload.encryption === 'aes-256-gcm') b.payload.data = flip(b.payload.data);
      return { b, k: key! };
    }],
    ['The title changed', async () => {
      const b = copy();
      (b.meta as { title?: string }).title = 'Goods-to-person (final, approved)';
      return { b, k: key! };
    }],
    ['Made and signed by someone else\'s key', async () => {
      const r = await createBundle(files, { sign: other, encrypt: { key: key! }, title: 'Goods-to-person (example)', author: 'The maker', version: '1.0' });
      return { b: r.bundle, k: key! };
    }],
    ['The wrong bundle key', async () => ({ b: copy(), k: generateBundleKey() })],
  ];
  let view: FlowView | undefined;
  const buttons: HTMLButtonElement[] = [];
  for (const [label, make] of tries) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.setAttribute('aria-pressed', 'false');
    b.onclick = async () => {
      buttons.forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
      const { b: bundleCopy, k } = await make();
      try {
        const opened = await openBundle(bundleCopy, { trustedKeys, key: k });
        result.className = 'result ok';
        result.textContent = `Opened: signature good, signer trusted, every file matches its digest. "${opened.meta.title}" runs on the right.`;
        if (!view) {
          document.getElementById('view')!.replaceChildren();
          view = new FlowView({ container: document.getElementById('view')!, source: scenarioTimeline(opened.scenario as ScenarioSpec), speed: 4, lighting: 'studio' });
          Object.assign(globalThis, { view });
        }
      } catch (e) {
        result.className = 'result no';
        result.textContent = e instanceof BundleError ? `Refused (${e.code}): ${e.message}` : `Error: ${e instanceof Error ? e.message : String(e)}`;
      }
    };
    buttons.push(b);
    cases.append(b, document.createElement('br'));
  }
}
void main();
