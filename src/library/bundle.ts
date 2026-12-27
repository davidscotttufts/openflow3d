// A library carried in a signed bundle (openflow3d/bundle): the signing, the
// encryption and every check are the bundle's own. Nothing here is new
// cryptography: a library is one more file a bundle holds.
import { createBundle, type CreateBundleOptions, type CreatedBundle } from '../bundle/create.js';
import type { BundleMeta } from '../bundle/format.js';
import { openBundle, type OpenBundleOptions } from '../bundle/open.js';
import { canonicalJson, sha256Hex } from '../scenario/fingerprint.js';
import { LibraryError } from './brick.js';
import { loadLibrary, validateLibrary } from './library.js';
import type { Brick, LoadedLibrary } from './spec.js';

/** The name of the library's file in a bundle. */
export const LIBRARY_BUNDLE_FILE = 'library.json';

/**
 * A brick's digest: SHA-256 of its canonical JSON (keys sorted, no white
 * space) without `signature` and `$schema`, 64 hex digits. Two files that
 * describe the same brick give the same digest.
 */
export function brickDigest(brick: Brick): string {
  const { signature: _signature, $schema: _schema, ...rest } = brick;
  return sha256Hex(canonicalJson(rest));
}

/** A library out of a bundle whose signature was checked. */
export interface OpenedLibrary {
  /** The library. Every brick has a `signature`: the signer's key id and the brick's digest. */
  library: LoadedLibrary;
  /** What the bundle says about itself: title, author, version, when it was made. */
  meta: BundleMeta;
  /** The key that signed it: one of the trusted keys given. */
  signer: { keyId: string; publicKey: string };
}

/**
 * Put a library in a signed bundle, encrypted if asked, with `createBundle`:
 * one file, `library.json`, with every brick written out. Give a library
 * from `loadLibrary` (bricks named by file are refused), and the options of
 * `createBundle`: `sign` (a key pair from `generateSigningKeys`), and if
 * wanted `encrypt`, `author`, `version` and `created`. The title is the
 * library's unless one is given. Models are not in the bundle: a brick only
 * names them. Throws a `LibraryError` when the library is not valid.
 */
export async function bundleLibrary(library: LoadedLibrary, options: CreateBundleOptions): Promise<CreatedBundle> {
  const issues = validateLibrary(library);
  if (!issues.length) library.bricks.forEach((b, i) => typeof b === 'string' && issues.push({ path: `bricks[${i}]`, message: 'is named by file: read the library with loadLibrary first, so the bundle holds the brick' }));
  if (issues.length) throw new LibraryError(issues, 'Cannot bundle the library');
  // A signature says who signed the bundle a brick came out of: the new bundle gives its own.
  const content = { ...library, bricks: library.bricks.map(({ signature: _old, ...brick }) => brick) };
  return createBundle([{ name: LIBRARY_BUNDLE_FILE, kind: 'other', content }], { ...options, title: options?.title ?? library.title });
}

/**
 * Open a bundle that holds a library, with `openBundle`: the signature is
 * checked against `trustedKeys`, the files are decrypted (`key` or
 * `passphrase`) and every digest matched, before anything of the library is
 * read. Then the library in `library.json` is loaded and checked as
 * `loadLibrary` does; a brick it names by file is read from the bundle's
 * other files. Each brick gets its `signature`: the signer's key id and the
 * brick's digest (`brickDigest`).
 *
 * Throws the bundle's own errors (`BundleTamperedError`,
 * `BundleUntrustedError`, `BundleWrongKeyError`, …) and a `LibraryError`
 * when the bundle holds no `library.json` or the library is not valid.
 */
export async function openLibraryBundle(bundle: unknown, options: OpenBundleOptions): Promise<OpenedLibrary> {
  const opened = await openBundle(bundle, options);
  const files = new Map(opened.files.map((f) => [f.name, f.content]));
  if (!files.has(LIBRARY_BUNDLE_FILE)) throw new LibraryError([{ path: '$', message: `the bundle holds no ${LIBRARY_BUNDLE_FILE}: it is not a library bundle (it has ${opened.files.map((f) => f.name).join(', ')})` }], 'Cannot open the library bundle');
  const library = await loadLibrary(LIBRARY_BUNDLE_FILE, (path) => files.get(path));
  const keyId = opened.signer.keyId;
  return { library: { ...library, bricks: library.bricks.map((b) => ({ ...b, signature: { keyId, sha256: brickDigest(b) } })) }, meta: opened.meta, signer: opened.signer };
}
