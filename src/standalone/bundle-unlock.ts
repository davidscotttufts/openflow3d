// The lock screen of a page built from a bundle (`openflow3d build --bundle`):
// it checks the bundle's signature against the key the page was built to
// trust, asks the viewer for the key or passphrase in a form on the page,
// decrypts the files, checks their digests, and only then starts the scene
// runtime the page carries. The key is read from the form only: never from
// the address, never stored, never sent anywhere. docs/bundles.md
import { BundleError } from '../bundle/format.js';
import { bundleInfo, openBundle, verifyBundle, type BundleInfo } from '../bundle/open.js';
import type { PublicKeyFile } from '../bundle/keys.js';

/** What the page holds beside the bundle (`#of3d-bundle-page`). */
export interface BundlePageData {
  /** The public keys the page accepts. */
  trust: PublicKeyFile[];
  /** View settings for the scene (as SceneData.view). */
  view?: Record<string, unknown>;
  /** The page's own title, if the build gave one; else the bundle's. */
  title?: string;
  lang?: string;
  strings?: Record<string, string>;
}

const json = (doc: Document, id: string): unknown => {
  const t = doc.getElementById(id)?.textContent;
  if (!t) throw new Error(`openflow3d: this page has no #${id}; rebuild it with openflow3d build --bundle`);
  return JSON.parse(t);
};

/** Words for each refusal, for people (the error messages are written for developers). */
function explain(e: unknown, passphrase: boolean): { text: string; retry: boolean } {
  if (e instanceof BundleError) {
    switch (e.code) {
      case 'wrong-key':
        return { text: 'That key does not open this model. Check you have the key for this model, copied whole, and try again.', retry: true };
      case 'wrong-passphrase':
        return { text: 'Wrong passphrase. Try again.', retry: true };
      case 'invalid':
        if (/key/.test(e.message) && !passphrase) return { text: 'That is not a model key: a key is 43 letters, digits, "-" and "_". Check it was copied whole.', retry: true };
        return { text: `This model can't be opened: ${e.message}`, retry: false };
      case 'tampered':
        return { text: 'This model was changed after it was signed, or is damaged. It will not be opened.', retry: false };
      case 'untrusted':
        return { text: 'This model was signed by someone this page does not trust. It will not be opened.', retry: false };
      case 'no-ed25519':
        return { text: 'This browser cannot check the model\'s signature (it needs Ed25519 in WebCrypto: Chrome or Edge 137+, Firefox 129+, Safari 17+).', retry: false };
      default:
        return { text: e.message, retry: false };
    }
  }
  return { text: `This model can't be opened: ${e instanceof Error ? e.message : String(e)}`, retry: false };
}

/** Start the scene runtime the page carries, with the opened model as its scene. */
function startScene(doc: Document, scene: unknown): void {
  const data = doc.createElement('script');
  data.type = 'application/json';
  data.id = 'of3d-scene';
  // Set as text, never parsed as HTML.
  data.textContent = JSON.stringify(scene);
  doc.body.append(data);
  const runtime = doc.getElementById('of3d-runtime')?.textContent;
  if (!runtime) throw new Error('openflow3d: this page has no scene runtime; rebuild it with openflow3d build --bundle');
  const run = doc.createElement('script');
  run.textContent = runtime;
  doc.body.append(run);
}

export interface UnlockOptions {
  /** Starts the scene; default: the runtime in `#of3d-runtime`. */
  start?: (scene: Record<string, unknown>) => void;
}

/**
 * Show the lock form, and open the bundle when the viewer gives the key.
 * Resolves to 'opened' once the scene starts, or 'refused' when the bundle
 * can't be opened at all (tampered, untrusted, unreadable).
 */
export function unlockPage(doc: Document = document, options: UnlockOptions = {}): Promise<'opened' | 'refused'> {
  const start = options.start ?? ((scene) => startScene(doc, scene));
  const box = doc.createElement('section');
  box.id = 'of3d-lock';
  box.setAttribute('aria-labelledby', 'of3d-lock-title');
  box.style.cssText = 'position:absolute;inset:0;display:grid;place-items:center;padding:16px';
  const card = doc.createElement('div');
  card.style.cssText = 'max-width:440px;width:100%;padding:18px 20px;background:var(--panel,#fff);border:1px solid var(--line,#d5dae0);border-radius:12px;box-shadow:0 2px 12px rgba(0,0,0,.1)';
  const h = doc.createElement('h1');
  h.id = 'of3d-lock-title';
  h.style.cssText = 'font-size:17px;margin:0 0 6px';
  const about = doc.createElement('p');
  about.style.cssText = 'margin:0 0 12px;color:var(--muted,#5d6773)';
  const msg = doc.createElement('p');
  msg.setAttribute('role', 'alert');
  msg.style.cssText = 'margin:10px 0 0;color:#b42323;min-height:1em';
  card.append(h, about);
  box.append(card);
  doc.body.append(box);

  const refuse = (text: string): 'refused' => {
    msg.textContent = text;
    card.append(msg);
    return 'refused';
  };

  let page: BundlePageData;
  let bundle: unknown;
  let info: BundleInfo;
  try {
    bundle = json(doc, 'of3d-bundle');
    page = json(doc, 'of3d-bundle-page') as BundlePageData;
    info = bundleInfo(bundle);
  } catch (e) {
    h.textContent = 'Model';
    return Promise.resolve(refuse(explain(e, false).text));
  }
  const title = page.title ?? info.meta.title;
  h.textContent = title;
  about.textContent = `${info.meta.author ? `By ${info.meta.author}. ` : ''}${info.meta.version ? `Version ${info.meta.version}. ` : ''}Signed with key ${info.signer.keyId}.`;

  const open = async (secret: { key?: string; passphrase?: string }): Promise<'opened'> => {
    const opened = await openBundle(bundle, { trustedKeys: page.trust, ...secret });
    if (opened.scenario === undefined) throw new BundleError('invalid', 'the bundle holds no scenario file');
    start({
      title,
      scenario: opened.scenario,
      ...(opened.operations !== undefined ? { operations: opened.operations } : {}),
      view: page.view ?? {},
      ...(page.lang ? { lang: page.lang } : {}),
      ...(page.strings ? { strings: page.strings } : {}),
    });
    box.remove();
    return 'opened';
  };

  if (!info.encrypted) {
    about.textContent += ' Checking the signature…';
    return open({}).catch((e) => refuse(explain(e, false).text));
  }

  // The signature first: a bundle that is tampered with or from someone the page does not trust never gets a key asked for.
  return verifyBundle(bundle, { trustedKeys: page.trust }).then(
    () => askForKey(),
    (e) => refuse(explain(e, false).text),
  );

  function askForKey(): Promise<'opened' | 'refused'> {
    const passphrase = info.keyFrom === 'passphrase';
    // A form for the Enter key; its field has no name, so even a form sent without this script would carry nothing.
    const form = doc.createElement('form');
    form.setAttribute('autocomplete', 'off');
    form.noValidate = true;
    const label = doc.createElement('label');
    label.htmlFor = 'of3d-lock-key';
    label.textContent = passphrase ? 'Passphrase' : 'Key';
    label.style.cssText = 'display:block;font-weight:600;margin-bottom:4px';
    const input = doc.createElement('input');
    input.id = 'of3d-lock-key';
    input.type = 'password';
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.required = true;
    input.style.cssText = 'width:100%;box-sizing:border-box;font:inherit;padding:6px 8px;border:1px solid var(--line,#d5dae0);border-radius:6px';
    const button = doc.createElement('button');
    button.type = 'submit';
    button.textContent = 'Open';
    button.style.marginTop = '10px';
    const note = doc.createElement('p');
    note.style.cssText = 'margin:10px 0 0;font-size:12px;color:var(--muted,#5d6773)';
    note.textContent = `This model is encrypted. Enter the ${passphrase ? 'passphrase' : 'key'} its maker sent you. It stays in this page: it is not saved or sent anywhere.`;
    form.append(label, input, button);
    card.append(form, note, msg);
    input.focus?.();

    return new Promise((resolve) => {
      form.addEventListener('submit', (ev) => {
        ev.preventDefault();
        const secret = input.value;
        if (!secret) {
          msg.textContent = `Enter the ${passphrase ? 'passphrase' : 'key'}.`;
          return;
        }
        button.disabled = true;
        input.disabled = true;
        msg.textContent = '';
        open(passphrase ? { passphrase: secret } : { key: secret }).then(resolve, (e) => {
          const r = explain(e, passphrase);
          msg.textContent = r.text;
          input.value = '';
          if (r.retry) {
            button.disabled = false;
            input.disabled = false;
            input.focus?.();
          } else resolve('refused');
        });
      });
    });
  }
}
