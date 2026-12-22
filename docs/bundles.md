# Signed and encrypted model bundles

`openflow3d/bundle` packs a model (the scenario, its operations file, a list of 3D model files, notes) into one signed file. You can encrypt it with a key you send to the viewer separately. **Experimental (v1.x).**

Start with what this can and cannot do:

> **A browser that can run a model can be made to show it.** To run a simulation, the page needs the scenario in the clear, in memory. Anyone who can open the page, and has the key, can read the model with the browser's developer tools. Encryption cannot stop that. Only [server-run mode](#server-run-mode-the-model-never-leaves) keeps the model itself from the viewer.

| Mode | Who can read the model | What it protects | What it does not |
|---|---|---|---|
| **Signed bundle** (`bundle create`) | Anyone with the file | Proves who made it (their key) and that nothing was changed since. A changed file, digest, title or signature is refused. | It does not hide anything. |
| **Signed and encrypted** (`--encrypt key` or `--encrypt passphrase`) | Anyone with the file **and** the key | All of the above, and the model is unreadable in transit and at rest: in email, on a file share, in a backup, on a lost laptop. Without the key it is noise. | Once someone has the key, they have the model. A page that runs it hands it to the viewer's browser in the clear. The metadata is never encrypted (see below). |
| **Server-run** (`examples/server-run/`) | Only you, on your server | The scenario, the operations file and every setting stay on the server. Viewers get positions of loads and KPI values, frame by frame. | Viewers still see how loads move and the KPIs, and can work out a lot of the layout from that. Anyone who can reach the server with the token can watch. |

The signature only means something against a key you trust. Get the maker's public key from them directly (or check its key id with them by phone), not from the same email as the bundle.

## What is in a bundle

One JSON file ([schema/bundle-v1.json](../schema/bundle-v1.json)):

- `meta`: title, author, the model's version, when it was made, the openflow3d version that made it, and for each file its name, kind (`scenario`, `operations`, `assets` or `other`), length and SHA-256 digest. **The metadata is signed but never encrypted**: anyone holding the file can read the title, author, file names, sizes and digests. Don't put secrets in them.
- `payload`: the files, in the clear, or encrypted with AES-256-GCM. The encryption is bound to the metadata, so encrypted files can't be moved under other metadata.
- `signature`: an Ed25519 signature over a canonical text of format, meta and payload (object keys sorted, no white space, so the same content always gives the same bytes), with the signer's public key and its key id (the first 16 hex digits of the key's SHA-256).

`openBundle` returns the files only if all of these hold, in this order:

1. The format is one this version reads (else `BundleVersionError`, code `unsupported`).
2. The signature matches the content (else `BundleTamperedError`, code `tampered`).
3. The key that signed it is one of your `trustedKeys` (else `BundleUntrustedError`, code `untrusted`). Someone who changes a bundle and signs it again with their own key ends here.
4. The key or passphrase decrypts it (else `BundleWrongKeyError`, code `wrong-key` or `wrong-passphrase`; the bundle itself is intact). No key given: `BundleError` with code `key-needed`.
5. Every file matches its listed digest and length, and no file is missing or extra (else `tampered`).

All of them extend `BundleError`, which has `code`. A runtime with no Ed25519 in WebCrypto gets code `no-ed25519` with the versions that have it (Node 20 or newer; Chrome and Edge 137+, Firefox 129+, Safari 17+).

## Keys

- **Signing keys** are Ed25519 key pairs. `generateSigningKeys()` makes one; `publicKeyFile(keys)` is the part you give to viewers. Keep the private key file private: whoever has it can sign bundles in your name.
- **A bundle key** is 32 random bytes, written as 43 base64url characters (`generateBundleKey()`, or `encrypt: true`, which makes one for you).
- **A passphrase** of at least 10 characters (a few unrelated words is good). The AES key is derived from it with PBKDF2-SHA256, 600,000 iterations by default, and a random 16-byte salt stored in the bundle. A random key is stronger than any passphrase people can remember; use a passphrase only when you have to read it out.

Send the key by another channel than the bundle: bundle by email, key by phone or a messenger, for example. Anyone who gets both has the model.

## In code

Node 20+ and current browsers; WebCrypto only.

```ts run
import { createBundle, generateSigningKeys, openBundle, publicKeyFile, BundleError } from 'openflow3d/bundle';

const scenario = {
  version: 1,
  name: 'Bundle example',
  seed: 1,
  nodes: [
    { type: 'source', id: 'in', output: 'belt', rate: 360 },
    { type: 'track', id: 'belt', path: { start: [0, 0.8, 0], segments: [{ to: [10, 0.8, 0] }] }, speed: 1.2, exits: ['out'] },
    { type: 'sink', id: 'out', position: [10.6, 0.8, 0] },
  ],
};

// The maker: a key pair (once), then a signed bundle encrypted with a new random key.
const maker = await generateSigningKeys({ owner: 'Example Engineering' });
const { bundle, key } = await createBundle([{ name: 'line.json', kind: 'scenario', content: scenario }], {
  sign: maker,
  encrypt: true,
  author: 'Example Engineering',
  version: '1.2',
});
console.log(`signed by ${bundle.signature.keyId}, ${bundle.meta.files.length} file, key of ${key!.length} characters`);

// The viewer: the maker's public key (got separately), the bundle and the key.
const trusted = [publicKeyFile(maker)];
const opened = await openBundle(bundle, { trustedKeys: trusted, key });
console.log(`opened "${opened.meta.title}": ${(opened.scenario as { nodes: unknown[] }).nodes.length} nodes`);

// Anything changed after signing is refused.
const changed = { ...bundle, meta: { ...bundle.meta, author: 'Someone else' } };
try {
  await openBundle(changed, { trustedKeys: trusted, key });
  throw new Error('a changed bundle opened');
} catch (e) {
  if (!(e instanceof BundleError) || e.code !== 'tampered') throw e;
  console.log(`changed bundle: refused (${e.code})`);
}
```

`createBundle(files, options)`: `files` is a list of `{ name, kind, content }` (text as it is, or any other value written as JSON). Options: `sign` (required), `encrypt` (`true`, `{ key }` or `{ passphrase, iterations }`), `title`, `author`, `version`, `created` (give one to make the same bundle twice: Ed25519 signatures are deterministic) and `check` (default true: the scenario and operations files are validated first). It resolves to `{ bundle, key? }`.

`verifyBundle(bundle, { trustedKeys })` checks the signature without decrypting. `bundleInfo(bundle)` reads what a bundle says about itself without checking anything (to show a title before asking for a key).

## On the command line

```sh
# Once: your key pair. The private key file is readable by you only (0600) and is never printed.
openflow3d bundle keys -o me.key.json --owner "Example Engineering"
#   writes me.key.json (keep it) and me.pub.json (give it to viewers)

# A bundle encrypted with a new random key, written to m.key (0600). Send m.key separately.
openflow3d bundle create plant.json --operations plant-ops.json --sign me.key.json \
  --encrypt key --key-file m.key --author "Example Engineering" --model-version 1.2 -o plant.bundle.json

# Or with a passphrase, read from a file or $OPENFLOW3D_PASSPHRASE (never from the command line,
# where other users of the machine can see it).
openflow3d bundle create plant.json --sign me.key.json --encrypt passphrase --passphrase-file pass.txt -o plant.bundle.json

# The viewer: check the signature (and, with the key, every file), or write the files out.
openflow3d bundle verify plant.bundle.json --trust me.pub.json
openflow3d bundle verify plant.bundle.json --trust me.pub.json --key-file m.key
openflow3d bundle open plant.bundle.json --trust me.pub.json --key-file m.key -o plant/
```

`verify` and `open` exit with 1 and say why: `REFUSED (tampered)`, `REFUSED (untrusted signer)`, `wrong key`, `wrong passphrase`. Key files, bundle keys and opened files are never written over an existing file. `--trust` takes several public keys, comma-separated.

## A page that asks for the key

`openflow3d build --bundle` makes one self-contained HTML page holding the bundle (still encrypted), as `openflow3d build` does for a scenario:

```sh
openflow3d build --bundle plant.bundle.json --trust me.pub.json -o plant.html
```

The build checks the bundle against `--trust` first. When the page opens, it checks the signature against the public key built into it, and refuses a tampered bundle or one signed by another key before asking for anything. Then it shows a form for the key or passphrase. The key is typed into the page: it never goes in the address, is not saved, and is not sent anywhere (the page's content security policy lets it make no network requests at all). A wrong key can be tried again. Once the bundle opens and every digest matches, the page runs the model as any built page does.

Things to know:

- The page shows the model, so the viewer's browser holds it in the clear from then on (see the warning at the top).
- The page checks the bundle against the key built into it. Someone who can change the page can change that key too: send the page itself over a channel you trust, or have viewers check the bundle with `openflow3d bundle verify`.
- 3D model files are not embedded: a bundle page draws equipment as plain shapes.
- The page needs Ed25519 in the browser's WebCrypto (Chrome or Edge 137+, Firefox 129+, Safari 17+). Older browsers get a message that says so.
- The lock screen is `dist/standalone/bundle-page.js` (about 6.4 KiB gzipped, budget 7.5 KiB), inlined in the page; nothing of it is in `openflow3d.js`.

## Server-run mode: the model never leaves

`examples/server-run/server.mjs` is a small Node server (`node:http`, no packages) that keeps the model on the server. It runs the scenario with the engine and streams only frames of state to a viewer page: where each load is (x and z, in metres) and the KPI values, 10 times a second by default. The scenario, the operations file and their settings are never sent; the page holds no model. **This is the only mode that keeps the model itself from the viewer.**

```sh
npm run build
node examples/server-run/server.mjs examples/scenarios/goods-to-person.json
# open http://127.0.0.1:8790/
```

- It listens on 127.0.0.1 by default, and refuses any other address without an access token. With a token (from `--token-file`, or `OPENFLOW3D_TOKEN`), `/frames` needs `Authorization: Bearer <token>`; the viewer page asks for it in a form and sends it in that header, never in the address. Put it behind HTTPS (a reverse proxy) when it is reached over a network.
- Limits: viewers at once (`maxClients`, default 4; the next gets 503), simulated seconds per run (`maxRunSeconds`, default 8 hours) and wall-clock seconds per stream (`maxWallSeconds`, default 600).
- Each viewer gets their own run from the scenario's seed, so every viewer sees the same thing.
- What still reaches the viewer: the movement of every load and the KPIs. From the paths loads take, a viewer can draw much of the layout; KPI names can name parts of the plant (send only some with the `kpis` option). The title is "Simulation" unless you set `title`.
- `startModelServer({ scenario, operations, token, ... })` starts it from your own code.

## Summary

- Signing proves who made a model and that it is unchanged. Use it whenever you hand a model over.
- Encryption protects a model in transit and at rest. It does not protect it from whoever you give the key to.
- A browser that runs a model can show it. To show results without giving the model away, run it on your server.

See also [Embedding and video](embedding.md) for built pages, and [SECURITY.md](../SECURITY.md) for reporting a problem.
