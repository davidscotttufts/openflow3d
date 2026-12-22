// Signing keys and bundle keys. A signing key pair proves who made a bundle;
// a bundle key (or a passphrase) decrypts one. Both are made with WebCrypto.
import { exportPkcs8, exportRaw, importPrivateKey, keyIdOf, newEd25519, publicOfPrivate, randomBytes } from './crypto.js';
import { BundleError, fromB64url, toB64url } from './format.js';

/** The `format` of key files. */
export const KEY_FORMAT = 'openflow3d.key/1';

/** A public key as a file: safe to share, it is what viewers trust. */
export interface PublicKeyFile {
  format: typeof KEY_FORMAT;
  type: 'ed25519-public';
  /** First 16 hex digits of SHA-256 of the public key. */
  keyId: string;
  /** 32 bytes, base64url. */
  publicKey: string;
  /** Who it belongs to, as its owner wrote it (not checked). */
  owner?: string;
}

/** A key pair as a file. Keep it private: whoever has it can sign bundles in your name. */
export interface SigningKeys {
  format: typeof KEY_FORMAT;
  type: 'ed25519-private';
  keyId: string;
  publicKey: string;
  /** PKCS #8, base64url. */
  privateKey: string;
  owner?: string;
}

/** A key a bundle may be checked against: a public key file, a key pair (its public half is used) or the public key as base64url text. */
export type TrustedKey = PublicKeyFile | SigningKeys | string;

/** A new Ed25519 key pair for signing bundles. Store `privateKey` safely; share `publicKeyFile(keys)`. */
export async function generateSigningKeys(options: { owner?: string } = {}): Promise<SigningKeys> {
  if (options.owner !== undefined && (typeof options.owner !== 'string' || options.owner.length > 200)) throw new BundleError('invalid', 'generateSigningKeys: owner must be text of at most 200 characters');
  const pair = await newEd25519();
  const raw = await exportRaw(pair.publicKey);
  return {
    format: KEY_FORMAT,
    type: 'ed25519-private',
    keyId: await keyIdOf(raw),
    publicKey: toB64url(raw),
    privateKey: toB64url(await exportPkcs8(pair.privateKey)),
    ...(options.owner !== undefined ? { owner: options.owner } : {}),
  };
}

/** The public half of a key pair, as a file to give to viewers. */
export function publicKeyFile(keys: SigningKeys | PublicKeyFile): PublicKeyFile {
  checkKeyFile(keys, 'publicKeyFile');
  return { format: KEY_FORMAT, type: 'ed25519-public', keyId: keys.keyId, publicKey: keys.publicKey, ...(keys.owner !== undefined ? { owner: keys.owner } : {}) };
}

/** A random 256-bit bundle key, as 43 base64url characters. Give it to viewers separately from the bundle. */
export function generateBundleKey(): string {
  return toB64url(randomBytes(32));
}

/** A bundle key's 32 bytes; BundleError('invalid') naming the problem otherwise. */
export function bundleKeyBytes(key: unknown, where: string): Uint8Array {
  if (typeof key !== 'string') throw new BundleError('invalid', `${where}: the key must be text (43 base64url characters, from generateBundleKey or openflow3d bundle create)`);
  let b: Uint8Array;
  try {
    b = fromB64url(key.trim());
  } catch {
    throw new BundleError('invalid', `${where}: the key is not base64url text (A-Z a-z 0-9 - _); check it was copied whole`);
  }
  if (b.length !== 32) throw new BundleError('invalid', `${where}: the key is ${b.length} bytes; a bundle key is 32 bytes (43 characters). Check it was copied whole`);
  return b;
}

/** Throws BundleError('invalid') when `k` is not a key file of this format. */
export function checkKeyFile(k: unknown, where: string): asserts k is SigningKeys | PublicKeyFile {
  if (!k || typeof k !== 'object' || Array.isArray(k)) throw new BundleError('invalid', `${where}: a key must be a key file object (from generateSigningKeys or openflow3d bundle keys)`);
  const o = k as Record<string, unknown>;
  if (o.format !== KEY_FORMAT) throw new BundleError('invalid', `${where}: not an openflow3d key file ("format" must be "${KEY_FORMAT}")`);
  if (o.type !== 'ed25519-public' && o.type !== 'ed25519-private') throw new BundleError('invalid', `${where}: "type" must be "ed25519-public" or "ed25519-private"`);
  if (typeof o.keyId !== 'string' || !/^[0-9a-f]{16}$/.test(o.keyId)) throw new BundleError('invalid', `${where}: "keyId" must be 16 lower-case hex digits`);
  if (typeof o.publicKey !== 'string') throw new BundleError('invalid', `${where}: "publicKey" is missing`);
  if (o.type === 'ed25519-private' && typeof o.privateKey !== 'string') throw new BundleError('invalid', `${where}: "privateKey" is missing`);
  if (o.owner !== undefined && typeof o.owner !== 'string') throw new BundleError('invalid', `${where}: "owner" must be text`);
}

/** The raw public key of a trusted key, checked (its keyId must match it). */
export async function trustedRaw(k: TrustedKey, where: string): Promise<Uint8Array> {
  if (typeof k === 'string') {
    const raw = fromB64urlOr(k.trim(), where);
    if (raw.length !== 32) throw new BundleError('invalid', `${where}: an Ed25519 public key is 32 bytes (43 base64url characters), not ${raw.length}`);
    return raw;
  }
  checkKeyFile(k, where);
  const raw = fromB64urlOr(k.publicKey, where);
  if (raw.length !== 32) throw new BundleError('invalid', `${where}: publicKey is ${raw.length} bytes, not 32`);
  if ((await keyIdOf(raw)) !== k.keyId) throw new BundleError('invalid', `${where}: keyId ${k.keyId} does not belong to its publicKey; the key file was changed`);
  return raw;
}

const fromB64urlOr = (t: string, where: string): Uint8Array => {
  try {
    return fromB64url(t);
  } catch {
    throw new BundleError('invalid', `${where}: the public key is not base64url text`);
  }
};

/** A signing key pair, checked: its private key must be Ed25519 and belong to its public key. */
export async function signingKey(keys: unknown, where: string): Promise<{ key: CryptoKey; raw: Uint8Array; keyId: string }> {
  checkKeyFile(keys, where);
  if (keys.type !== 'ed25519-private') throw new BundleError('invalid', `${where}: this is a public key; signing needs the private key file (type "ed25519-private")`);
  const key = await importPrivateKey(fromB64urlOr(keys.privateKey, where));
  const raw = await publicOfPrivate(key);
  if (toB64url(raw) !== keys.publicKey) throw new BundleError('invalid', `${where}: the private key does not belong to the public key in the file; the key file was changed`);
  const keyId = await keyIdOf(raw);
  if (keyId !== keys.keyId) throw new BundleError('invalid', `${where}: keyId ${keys.keyId} does not belong to the key; the key file was changed`);
  return { key, raw, keyId };
}
