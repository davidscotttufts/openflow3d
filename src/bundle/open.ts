// Reading a bundle: check its shape, its signature against the keys the
// viewer trusts, decrypt it, and check every file against its digest. Nothing
// is returned unless all of that holds. No engine code: a page uses this alone.
import { aesDecrypt, aesKey, ed25519Verify, importPublicKey, keyIdOf, passphraseKey, sha256 } from './crypto.js';
import {
  BundleError,
  BundleTamperedError,
  BundleUntrustedError,
  BundleWrongKeyError,
  bundleAad,
  bundleSigningText,
  checkBundle,
  fromB64url,
  toB64url,
  type BundleFileKind,
  type BundleMeta,
  type ModelBundle,
} from './format.js';
import { bundleKeyBytes, trustedRaw, type TrustedKey } from './keys.js';

/** What anyone can read from a bundle without a key (nothing here is checked yet). */
export interface BundleInfo {
  meta: BundleMeta;
  encrypted: boolean;
  /** With `encrypted`: whether it opens with a key or a passphrase. */
  keyFrom?: 'key' | 'passphrase';
  /** The key that signed it, as the bundle says. Only `verifyBundle` and `openBundle` check it. */
  signer: { keyId: string; publicKey: string };
}

/** A file out of an opened bundle. */
export interface OpenedBundleFile {
  name: string;
  kind: BundleFileKind;
  /** The content, exactly as it went in. */
  content: string;
  sha256: string;
}

/** An opened bundle: its signature checked against a trusted key, decrypted, every digest matched. */
export interface OpenedBundle extends BundleInfo {
  files: OpenedBundleFile[];
  /** The scenario file, parsed, if there is one. */
  scenario?: unknown;
  /** The operations file, parsed, if there is one. */
  operations?: unknown;
  /** The assets list, parsed, if there is one. */
  assets?: unknown;
}

export interface VerifyBundleOptions {
  /** The public keys whose bundles you accept (at least one). A bundle signed by any other key is refused. */
  trustedKeys: readonly TrustedKey[];
}

export interface OpenBundleOptions extends VerifyBundleOptions {
  /** The bundle key (43 base64url characters), for a bundle encrypted with a key. */
  key?: string;
  /** The passphrase, for a bundle encrypted with one. */
  passphrase?: string;
}

/** A bundle given as text or as a parsed object, checked for shape. */
function asBundle(input: unknown, where: string): ModelBundle {
  if (typeof input === 'string') {
    try {
      input = JSON.parse(input);
    } catch (e) {
      throw new BundleError('invalid', `${where}: not valid JSON (${e instanceof Error ? e.message : String(e)})`);
    }
  }
  try {
    return checkBundle(input);
  } catch (e) {
    if (e instanceof BundleError) e.message = `${where}: ${e.message}`;
    throw e;
  }
}

/** What a bundle says about itself, without checking it. Use it to show a title before asking for a key; trust nothing in it until `openBundle`. */
export function bundleInfo(bundle: unknown): BundleInfo {
  const b = asBundle(bundle, 'bundleInfo');
  return info(b);
}

const info = (b: ModelBundle): BundleInfo => ({
  meta: b.meta,
  encrypted: b.payload.encryption !== 'none',
  ...(b.payload.encryption === 'none' ? {} : { keyFrom: b.payload.keyFrom }),
  signer: { keyId: b.signature.keyId, publicKey: b.signature.publicKey },
});

/** Check the signature, then that the signer is trusted. */
async function checkSignature(b: ModelBundle, trustedKeys: unknown, where: string): Promise<void> {
  if (!Array.isArray(trustedKeys) || !trustedKeys.length)
    throw new BundleError('invalid', `${where}: give trustedKeys, the public keys whose bundles you accept (at least one); a signature only means something against a key you trust`);
  const trusted = new Set<string>();
  for (const [i, k] of trustedKeys.entries()) trusted.add(toB64url(await trustedRaw(k as TrustedKey, `${where}: trustedKeys[${i}]`)));
  const raw = fromB64url(b.signature.publicKey);
  if ((await keyIdOf(raw)) !== b.signature.keyId) throw new BundleTamperedError(`${where}: the signature's keyId does not belong to its public key; the bundle was changed after it was signed`);
  const key = await importPublicKey(raw);
  if (!(await ed25519Verify(key, fromB64url(b.signature.value), bundleSigningText(b))))
    throw new BundleTamperedError(`${where}: the signature does not match the content; the bundle was changed after it was signed (or is damaged). Do not use it`);
  if (!trusted.has(b.signature.publicKey))
    throw new BundleUntrustedError(`${where}: the signature is sound but was made by key ${b.signature.keyId}, which is not one of your trusted keys. Ask the maker for their public key and check it with them before you add it`);
}

/**
 * Check a bundle's signature against the trusted keys without decrypting it.
 * Resolves to what it says about itself; throws BundleTamperedError,
 * BundleUntrustedError, BundleVersionError or BundleError('invalid').
 */
export async function verifyBundle(bundle: unknown, options: VerifyBundleOptions): Promise<BundleInfo> {
  const b = asBundle(bundle, 'verifyBundle');
  await checkSignature(b, options?.trustedKeys, 'verifyBundle');
  return info(b);
}

/**
 * Open a bundle: its signature must verify against one of `trustedKeys`, it
 * must decrypt with `key` or `passphrase` (if encrypted), and every file must
 * match its digest. Only then are the files returned. Errors are typed:
 * BundleTamperedError, BundleUntrustedError, BundleWrongKeyError (code
 * `wrong-key` or `wrong-passphrase`), BundleVersionError, and BundleError with
 * code `key-needed`, `no-ed25519` or `invalid`.
 */
export async function openBundle(bundle: unknown, options: OpenBundleOptions): Promise<OpenedBundle> {
  const where = 'openBundle';
  if (!options || typeof options !== 'object') throw new BundleError('invalid', `${where}: give options with trustedKeys (and key or passphrase for an encrypted bundle)`);
  for (const k of Object.keys(options)) if (!['trustedKeys', 'key', 'passphrase'].includes(k)) throw new BundleError('invalid', `${where}: unknown option "${k}"`);
  if (options.key !== undefined && options.passphrase !== undefined) throw new BundleError('invalid', `${where}: give key or passphrase, not both`);
  if (options.passphrase !== undefined && typeof options.passphrase !== 'string') throw new BundleError('invalid', `${where}: passphrase must be text`);
  const b = asBundle(bundle, where);
  await checkSignature(b, options.trustedKeys, where);
  const p = b.payload;
  let contents: Record<string, string>;
  if (p.encryption === 'none') {
    if (options.key !== undefined || options.passphrase !== undefined) throw new BundleError('invalid', `${where}: this bundle is not encrypted; leave key and passphrase out`);
    contents = p.files;
  } else {
    let cryptoKey: CryptoKey;
    if (p.keyFrom === 'key') {
      if (options.key === undefined)
        throw new BundleError('key-needed', `${where}: this bundle is encrypted with a key; give the key its maker sent you${options.passphrase !== undefined ? ' (not a passphrase)' : ''}`);
      cryptoKey = await aesKey(bundleKeyBytes(options.key, where));
    } else {
      if (options.passphrase === undefined)
        throw new BundleError('key-needed', `${where}: this bundle is encrypted with a passphrase; give the passphrase its maker sent you${options.key !== undefined ? ' (not a key)' : ''}`);
      cryptoKey = await passphraseKey(options.passphrase, fromB64url(p.kdf!.salt), p.kdf!.iterations);
    }
    const plain = await aesDecrypt(cryptoKey, fromB64url(p.iv), fromB64url(p.data), bundleAad(b));
    if (plain === null)
      throw p.keyFrom === 'key'
        ? new BundleWrongKeyError('wrong-key', `${where}: this key does not open the bundle (the bundle itself is intact: its signature holds). Check you have the key for this bundle, copied whole`)
        : new BundleWrongKeyError('wrong-passphrase', `${where}: wrong passphrase (the bundle itself is intact: its signature holds)`);
    let inner: unknown;
    try {
      inner = JSON.parse(plain);
    } catch {
      throw new BundleTamperedError(`${where}: the decrypted content is not a file list; the bundle was made wrongly. Do not use it`);
    }
    const files = (inner as { files?: unknown })?.files;
    if (!files || typeof files !== 'object' || Array.isArray(files) || Object.values(files).some((v) => typeof v !== 'string'))
      throw new BundleTamperedError(`${where}: the decrypted content is not a file list; the bundle was made wrongly. Do not use it`);
    contents = files as Record<string, string>;
  }
  // Every file listed, none more, each matching its digest and length.
  const listed = new Set(b.meta.files.map((f) => f.name));
  for (const n of Object.keys(contents)) if (!listed.has(n)) throw new BundleTamperedError(`${where}: the bundle holds a file "${n}" its metadata does not list. Do not use it`);
  const out: OpenedBundle = { ...info(b), files: [] };
  for (const f of b.meta.files) {
    if (!Object.prototype.hasOwnProperty.call(contents, f.name)) throw new BundleTamperedError(`${where}: file "${f.name}" is listed but missing. Do not use it`);
    const content = contents[f.name]!;
    const digest = await sha256(content);
    if (digest !== f.sha256 || content.length !== f.chars)
      throw new BundleTamperedError(`${where}: file "${f.name}" does not match its digest (SHA-256 ${digest.slice(0, 12)}…, listed ${f.sha256.slice(0, 12)}…). Do not use it`);
    out.files.push({ name: f.name, kind: f.kind, content, sha256: f.sha256 });
    if (f.kind !== 'other') {
      try {
        out[f.kind] = JSON.parse(content);
      } catch (e) {
        throw new BundleError('invalid', `${where}: the ${f.kind} file "${f.name}" is not valid JSON (${e instanceof Error ? e.message : String(e)})`);
      }
    }
  }
  return out;
}
