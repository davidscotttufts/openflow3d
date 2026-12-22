// WebCrypto for bundles: Ed25519 signatures, AES-256-GCM and PBKDF2-SHA256.
// Only globalThis.crypto.subtle (Node 20+ and current browsers); no packages.
import { BundleError, fromB64url } from './format.js';

const enc = new TextEncoder();

/** The runtime's SubtleCrypto, or a clear error. */
export function subtle(): SubtleCrypto {
  const s = (globalThis as { crypto?: Crypto }).crypto?.subtle;
  if (!s) throw new BundleError('no-ed25519', 'this runtime has no WebCrypto (crypto.subtle); bundles need Node 20 or newer, or a current browser on a secure page (https or localhost)');
  return s;
}

/** Bytes as an ArrayBuffer (WebCrypto's types want one, not a view of a larger buffer). */
const buf = (b: Uint8Array): ArrayBuffer => b.slice().buffer as ArrayBuffer;

const noEd25519 = (e: unknown): never => {
  throw new BundleError(
    'no-ed25519',
    `this runtime's WebCrypto has no Ed25519 (${e instanceof Error ? e.message : String(e)}); bundles need Node 20 or newer, Chrome or Edge 137+, Firefox 129+ or Safari 17+`,
  );
};

/** Import a raw 32-byte Ed25519 public key. */
export async function importPublicKey(raw: Uint8Array): Promise<CryptoKey> {
  if (raw.length !== 32) throw new BundleError('invalid', `an Ed25519 public key is 32 bytes, not ${raw.length}`);
  try {
    return await subtle().importKey('raw', buf(raw), { name: 'Ed25519' }, false, ['verify']);
  } catch (e) {
    if (e instanceof BundleError) throw e;
    if (e instanceof Error && e.name === 'NotSupportedError') noEd25519(e);
    throw new BundleError('invalid', `not an Ed25519 public key (${e instanceof Error ? e.message : String(e)})`);
  }
}

/** Import a PKCS #8 Ed25519 private key. */
export async function importPrivateKey(pkcs8: Uint8Array): Promise<CryptoKey> {
  try {
    return await subtle().importKey('pkcs8', buf(pkcs8), { name: 'Ed25519' }, true, ['sign']);
  } catch (e) {
    if (e instanceof BundleError) throw e;
    if (e instanceof Error && e.name === 'NotSupportedError') noEd25519(e);
    throw new BundleError('invalid', 'not an Ed25519 private key (PKCS #8, base64url)');
  }
}

/** A new Ed25519 key pair, exportable. */
export async function newEd25519(): Promise<CryptoKeyPair> {
  try {
    return (await subtle().generateKey({ name: 'Ed25519' }, true, ['sign', 'verify'])) as CryptoKeyPair;
  } catch (e) {
    if (e instanceof BundleError) throw e;
    return noEd25519(e);
  }
}

export async function exportRaw(key: CryptoKey): Promise<Uint8Array> {
  return new Uint8Array(await subtle().exportKey('raw', key));
}
export async function exportPkcs8(key: CryptoKey): Promise<Uint8Array> {
  return new Uint8Array(await subtle().exportKey('pkcs8', key));
}

/** The public key of a PKCS #8 Ed25519 private key (through its JWK, which carries both halves). */
export async function publicOfPrivate(key: CryptoKey): Promise<Uint8Array> {
  const jwk = await subtle().exportKey('jwk', key);
  if (typeof jwk.x !== 'string') throw new BundleError('invalid', 'the private key does not say its public key');
  return fromB64url(jwk.x);
}

export async function ed25519Sign(key: CryptoKey, text: string): Promise<Uint8Array> {
  return new Uint8Array(await subtle().sign({ name: 'Ed25519' }, key, buf(enc.encode(text))));
}

export async function ed25519Verify(key: CryptoKey, signature: Uint8Array, text: string): Promise<boolean> {
  return subtle().verify({ name: 'Ed25519' }, key, buf(signature), buf(enc.encode(text)));
}

/** SHA-256 of bytes or of a string's UTF-8 bytes, as lower-case hex. */
export async function sha256(data: string | Uint8Array): Promise<string> {
  const d = new Uint8Array(await subtle().digest('SHA-256', buf(typeof data === 'string' ? enc.encode(data) : data)));
  let s = '';
  for (const b of d) s += b.toString(16).padStart(2, '0');
  return s;
}

/** The short id of a public key: first 16 hex digits of its SHA-256. */
export async function keyIdOf(raw: Uint8Array): Promise<string> {
  return (await sha256(raw)).slice(0, 16);
}

/** Random bytes from the runtime's generator. */
export function randomBytes(n: number): Uint8Array {
  const b = new Uint8Array(n);
  (globalThis as { crypto: Crypto }).crypto.getRandomValues(b);
  return b;
}

export async function aesKey(raw: Uint8Array): Promise<CryptoKey> {
  if (raw.length !== 32) throw new BundleError('invalid', `a bundle key is 32 bytes (43 base64url characters), not ${raw.length} bytes`);
  return subtle().importKey('raw', buf(raw), { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

/** An AES-256 key from a passphrase with PBKDF2-SHA256. */
export async function passphraseKey(passphrase: string, salt: Uint8Array, iterations: number): Promise<CryptoKey> {
  const base = await subtle().importKey('raw', buf(enc.encode(passphrase.normalize('NFC'))), 'PBKDF2', false, ['deriveKey']);
  return subtle().deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt: buf(salt), iterations }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

export async function aesEncrypt(key: CryptoKey, iv: Uint8Array, plain: string, aad: string): Promise<Uint8Array> {
  return new Uint8Array(await subtle().encrypt({ name: 'AES-GCM', iv: buf(iv), additionalData: buf(enc.encode(aad)), tagLength: 128 }, key, buf(enc.encode(plain))));
}

/** Decrypt; null when the key is wrong (GCM's tag does not match). */
export async function aesDecrypt(key: CryptoKey, iv: Uint8Array, data: Uint8Array, aad: string): Promise<string | null> {
  try {
    const plain = await subtle().decrypt({ name: 'AES-GCM', iv: buf(iv), additionalData: buf(enc.encode(aad)), tagLength: 128 }, key, buf(data));
    return new TextDecoder('utf-8', { fatal: true }).decode(plain);
  } catch {
    return null;
  }
}
