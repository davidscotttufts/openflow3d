// The bundle file format (openflow3d/bundle): one JSON file holding model
// files, who made them, a digest of each and an Ed25519 signature, with the
// files optionally encrypted. No engine code here, so a page can use it alone.
// docs/bundles.md
import { canonicalJson } from '../scenario/fingerprint.js';

/** The `format` of every bundle this version writes and reads. */
export const BUNDLE_FORMAT = 'openflow3d.bundle/1';

/** What one bundle may hold. Checked when one is made and when one is read. */
export const BUNDLE_LIMITS = Object.freeze({
  /** Files in one bundle. */
  maxFiles: 64,
  /** Characters of one file's content. */
  maxFileChars: 32 * 1024 * 1024,
  /** Characters of all files together. */
  maxTotalChars: 64 * 1024 * 1024,
  /** Characters of a title, author or version. */
  maxText: 500,
  /** PBKDF2 iterations a passphrase bundle must use at least (and the default when made). */
  minIterations: 600_000,
  /** ...and at most, so a bundle can't make the viewer's machine work for minutes. */
  maxIterations: 10_000_000,
  /** A passphrase's shortest length, in characters. */
  minPassphrase: 10,
});

/** The kinds of file a bundle holds: `scenario` and `operations` are the model; `assets` a list of model files; `other` anything else in text. */
export type BundleFileKind = 'scenario' | 'operations' | 'assets' | 'other';
export const BUNDLE_FILE_KINDS: readonly BundleFileKind[] = ['scenario', 'operations', 'assets', 'other'];

/** One file to put in a bundle: text, or a value written as JSON. */
export interface BundleFileInput {
  /** File name: letters, digits, `.`, `_`, `-` and `/`, up to 200 characters, unique in the bundle. */
  name: string;
  /** Default `other`. `scenario`, `operations` and `assets` must be JSON; at most one of each. */
  kind?: BundleFileKind;
  /** The content: text as it is, or any other value written with JSON.stringify(value, null, 2). */
  content: unknown;
}

/** A file's entry in the bundle's metadata. */
export interface BundleManifestEntry {
  name: string;
  kind: BundleFileKind;
  /** Characters of content. */
  chars: number;
  /** SHA-256 of the content's UTF-8 bytes, 64 lower-case hex digits. */
  sha256: string;
}

/** What the bundle says about itself. Signed, never encrypted: anyone holding the file can read it. */
export interface BundleMeta {
  title: string;
  author?: string;
  /** The model's own version, as its maker numbers it. */
  version?: string;
  /** When it was made (ISO 8601). */
  created: string;
  /** The openflow3d version that made it. */
  engine: string;
  files: BundleManifestEntry[];
}

/** The files in the clear. */
export interface PlainPayload {
  encryption: 'none';
  files: Record<string, string>;
}

/** The files encrypted with AES-256-GCM. */
export interface EncryptedPayload {
  encryption: 'aes-256-gcm';
  /** `key`: a random key given to the viewer separately; `passphrase`: a key derived from a passphrase. */
  keyFrom: 'key' | 'passphrase';
  /** With `keyFrom: passphrase`: how the key is derived. */
  kdf?: { name: 'PBKDF2-SHA256'; iterations: number; salt: string };
  /** 12-byte nonce, base64url. */
  iv: string;
  /** Ciphertext with its 16-byte tag, base64url. */
  data: string;
}

/** The Ed25519 signature over the bundle's canonical text (see `bundleSigningText`). */
export interface BundleSignature {
  algorithm: 'Ed25519';
  /** First 16 hex digits of SHA-256 of the public key: a short name for it. */
  keyId: string;
  /** The signer's public key, 32 bytes, base64url. */
  publicKey: string;
  /** The signature, 64 bytes, base64url. */
  value: string;
}

/** A bundle file. */
export interface ModelBundle {
  $schema?: string;
  format: typeof BUNDLE_FORMAT;
  meta: BundleMeta;
  payload: PlainPayload | EncryptedPayload;
  signature: BundleSignature;
}

/** Why a bundle was refused. `code` says which; each has its own class too. */
export type BundleErrorCode = 'invalid' | 'unsupported' | 'tampered' | 'untrusted' | 'wrong-key' | 'wrong-passphrase' | 'key-needed' | 'no-ed25519';

/** Any problem with a bundle, a key or an option. */
export class BundleError extends Error {
  readonly code: BundleErrorCode;
  constructor(code: BundleErrorCode, message: string) {
    super(message);
    this.name = 'BundleError';
    this.code = code;
  }
}
/** The signature does not match the content, or a file does not match its digest: something was changed after signing. */
export class BundleTamperedError extends BundleError {
  constructor(message: string) {
    super('tampered', message);
    this.name = 'BundleTamperedError';
  }
}
/** The signature is sound, but the key that made it is not one of the trusted keys. */
export class BundleUntrustedError extends BundleError {
  constructor(message: string) {
    super('untrusted', message);
    this.name = 'BundleUntrustedError';
  }
}
/** The key or passphrase given does not decrypt the files (the bundle itself is intact). */
export class BundleWrongKeyError extends BundleError {
  constructor(code: 'wrong-key' | 'wrong-passphrase', message: string) {
    super(code, message);
    this.name = 'BundleWrongKeyError';
  }
}
/** A bundle of a format or version this openflow3d does not read. */
export class BundleVersionError extends BundleError {
  constructor(message: string) {
    super('unsupported', message);
    this.name = 'BundleVersionError';
  }
}

const NAME = /^[A-Za-z0-9._-][A-Za-z0-9._/-]{0,199}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const B64URL = /^[A-Za-z0-9_-]*$/;
const KEY_ID = /^[0-9a-f]{16}$/;

/** Throws BundleError('invalid') naming the problem when `name` can't be a bundle file name. */
export function checkFileName(name: unknown, where: string): asserts name is string {
  if (typeof name !== 'string' || !NAME.test(name) || name.includes('..') || name.endsWith('/') || name.includes('//'))
    throw new BundleError('invalid', `${where}: a file name is letters, digits, ".", "_", "-" and "/" (no "..", not starting with "/"), up to 200 characters, not ${JSON.stringify(name)}`);
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const onlyKeys = (o: Record<string, unknown>, keys: string[], where: string) => {
  for (const k of Object.keys(o)) if (!keys.includes(k)) throw new BundleError('invalid', `${where}: unknown field "${k}"`);
};
const str = (v: unknown, where: string, max: number = BUNDLE_LIMITS.maxText): string => {
  if (typeof v !== 'string' || v.length > max) throw new BundleError('invalid', `${where} must be text of at most ${max} characters`);
  return v;
};
const b64 = (v: unknown, where: string, bytes?: number): string => {
  if (typeof v !== 'string' || !B64URL.test(v)) throw new BundleError('invalid', `${where} must be base64url text (A-Z a-z 0-9 - _, no padding)`);
  if (bytes !== undefined && fromB64url(v).length !== bytes) throw new BundleError('invalid', `${where} must be ${bytes} bytes`);
  return v;
};

/**
 * Check a bundle's shape (not its signature): every field present and of the
 * right type, limits kept. Throws BundleVersionError for another format or
 * version, BundleError('invalid') naming the first problem otherwise.
 */
export function checkBundle(input: unknown): ModelBundle {
  if (typeof input === 'string') throw new BundleError('invalid', 'a bundle is a parsed JSON object; JSON.parse the file first');
  if (!isObj(input)) throw new BundleError('invalid', 'a bundle must be a JSON object');
  const f = input.format;
  if (typeof f !== 'string' || !f.startsWith('openflow3d.bundle/'))
    throw new BundleError('invalid', `not an openflow3d bundle: "format" must be "${BUNDLE_FORMAT}"${f === undefined ? ' and is missing' : `, not ${JSON.stringify(f).slice(0, 60)}`}`);
  if (f !== BUNDLE_FORMAT) throw new BundleVersionError(`this bundle is ${f}; this openflow3d reads ${BUNDLE_FORMAT} only. Open it with the openflow3d version that made it, or a newer one`);
  onlyKeys(input, ['$schema', 'format', 'meta', 'payload', 'signature'], 'bundle');
  if (input.$schema !== undefined) str(input.$schema, '$schema');
  const meta = input.meta;
  if (!isObj(meta)) throw new BundleError('invalid', 'meta must be an object');
  onlyKeys(meta, ['title', 'author', 'version', 'created', 'engine', 'files'], 'meta');
  str(meta.title, 'meta.title');
  if (meta.author !== undefined) str(meta.author, 'meta.author');
  if (meta.version !== undefined) str(meta.version, 'meta.version');
  str(meta.created, 'meta.created', 40);
  str(meta.engine, 'meta.engine', 40);
  if (!Array.isArray(meta.files) || meta.files.length < 1 || meta.files.length > BUNDLE_LIMITS.maxFiles)
    throw new BundleError('invalid', `meta.files must list 1 to ${BUNDLE_LIMITS.maxFiles} files`);
  const names = new Set<string>();
  let total = 0;
  meta.files.forEach((e: unknown, i: number) => {
    const w = `meta.files[${i}]`;
    if (!isObj(e)) throw new BundleError('invalid', `${w} must be an object`);
    onlyKeys(e, ['name', 'kind', 'chars', 'sha256'], w);
    checkFileName(e.name, `${w}.name`);
    if (names.has(e.name)) throw new BundleError('invalid', `${w}.name: "${e.name}" is listed twice`);
    names.add(e.name);
    if (!BUNDLE_FILE_KINDS.includes(e.kind as BundleFileKind)) throw new BundleError('invalid', `${w}.kind must be one of ${BUNDLE_FILE_KINDS.join(', ')}`);
    if (!Number.isInteger(e.chars) || (e.chars as number) < 0 || (e.chars as number) > BUNDLE_LIMITS.maxFileChars) throw new BundleError('invalid', `${w}.chars must be a whole number from 0 to ${BUNDLE_LIMITS.maxFileChars}`);
    total += e.chars as number;
    if (typeof e.sha256 !== 'string' || !HEX64.test(e.sha256)) throw new BundleError('invalid', `${w}.sha256 must be 64 lower-case hex digits`);
  });
  if (total > BUNDLE_LIMITS.maxTotalChars) throw new BundleError('invalid', `the files hold ${total} characters in all; at most ${BUNDLE_LIMITS.maxTotalChars}`);
  for (const k of ['scenario', 'operations', 'assets'])
    if ((meta.files as BundleManifestEntry[]).filter((e) => e.kind === k).length > 1) throw new BundleError('invalid', `meta.files: at most one file of kind "${k}"`);
  const p = input.payload;
  if (!isObj(p)) throw new BundleError('invalid', 'payload must be an object');
  if (p.encryption === 'none') {
    onlyKeys(p, ['encryption', 'files'], 'payload');
    if (!isObj(p.files)) throw new BundleError('invalid', 'payload.files must be an object of name: content');
    for (const [k, v] of Object.entries(p.files)) {
      if (!names.has(k)) throw new BundleError('invalid', `payload.files: "${k}" is not listed in meta.files`);
      if (typeof v !== 'string') throw new BundleError('invalid', `payload.files["${k}"] must be text`);
    }
    for (const n of names) if (!(n in p.files)) throw new BundleError('invalid', `payload.files: "${n}" is listed in meta.files but missing`);
  } else if (p.encryption === 'aes-256-gcm') {
    onlyKeys(p, ['encryption', 'keyFrom', 'kdf', 'iv', 'data'], 'payload');
    if (p.keyFrom !== 'key' && p.keyFrom !== 'passphrase') throw new BundleError('invalid', 'payload.keyFrom must be "key" or "passphrase"');
    if (p.keyFrom === 'passphrase') {
      const k = p.kdf;
      if (!isObj(k)) throw new BundleError('invalid', 'payload.kdf is needed with keyFrom "passphrase"');
      onlyKeys(k, ['name', 'iterations', 'salt'], 'payload.kdf');
      if (k.name !== 'PBKDF2-SHA256') throw new BundleVersionError(`payload.kdf.name is ${JSON.stringify(k.name)}; this openflow3d derives keys with PBKDF2-SHA256 only`);
      if (!Number.isInteger(k.iterations) || (k.iterations as number) < BUNDLE_LIMITS.minIterations || (k.iterations as number) > BUNDLE_LIMITS.maxIterations)
        throw new BundleError('invalid', `payload.kdf.iterations must be a whole number from ${BUNDLE_LIMITS.minIterations} to ${BUNDLE_LIMITS.maxIterations}`);
      b64(k.salt, 'payload.kdf.salt', 16);
    } else if (p.kdf !== undefined) throw new BundleError('invalid', 'payload.kdf goes only with keyFrom "passphrase"');
    b64(p.iv, 'payload.iv', 12);
    if (b64(p.data, 'payload.data').length > ((BUNDLE_LIMITS.maxTotalChars * 4 + 4096) * 4) / 3) throw new BundleError('invalid', 'payload.data is larger than any bundle may be');
  } else
    throw new BundleVersionError(`payload.encryption is ${JSON.stringify(p.encryption)}; this openflow3d reads "none" and "aes-256-gcm"`);
  const s = input.signature;
  if (!isObj(s)) throw new BundleError('invalid', 'signature must be an object: every bundle is signed');
  onlyKeys(s, ['algorithm', 'keyId', 'publicKey', 'value'], 'signature');
  if (s.algorithm !== 'Ed25519') throw new BundleVersionError(`signature.algorithm is ${JSON.stringify(s.algorithm)}; this openflow3d checks Ed25519 signatures only`);
  if (typeof s.keyId !== 'string' || !KEY_ID.test(s.keyId)) throw new BundleError('invalid', 'signature.keyId must be 16 lower-case hex digits');
  b64(s.publicKey, 'signature.publicKey', 32);
  b64(s.value, 'signature.value', 64);
  return input as unknown as ModelBundle;
}

/** The text an Ed25519 signature covers: a fixed first line, then the canonical JSON of format, meta and payload. Same bytes on every machine. */
export function bundleSigningText(bundle: Pick<ModelBundle, 'format' | 'meta' | 'payload'>): string {
  return `openflow3d bundle signature v1\n${canonicalJson({ format: bundle.format, meta: bundle.meta, payload: bundle.payload })}`;
}

/** The additional data AES-GCM binds the ciphertext to: the format and metadata, so encrypted files can't be moved under other metadata. */
export function bundleAad(bundle: Pick<ModelBundle, 'format' | 'meta'>): string {
  return `openflow3d bundle data v1\n${canonicalJson({ format: bundle.format, meta: bundle.meta })}`;
}

/** Bytes → base64url without padding. */
export function toB64url(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** base64url (with or without padding) → bytes. Throws BundleError('invalid') on other characters. */
export function fromB64url(text: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]*={0,2}$/.test(text)) throw new BundleError('invalid', 'not base64url text');
  const t = text.replace(/=+$/, '').replace(/-/g, '+').replace(/_/g, '/');
  if (t.length % 4 === 1) throw new BundleError('invalid', 'not base64url text (wrong length)');
  const bin = atob(t + '='.repeat((4 - (t.length % 4)) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
