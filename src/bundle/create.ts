// Making a bundle: files and metadata, a digest of each file, the files
// encrypted if asked, and an Ed25519 signature over the canonical text.
import { VERSION } from '../core/index.js';
import { validateOperations } from '../operations/validate.js';
import { validateScenario } from '../scenario/validate.js';
import { aesEncrypt, aesKey, ed25519Sign, passphraseKey, randomBytes, sha256 } from './crypto.js';
import {
  BUNDLE_FILE_KINDS,
  BUNDLE_FORMAT,
  BUNDLE_LIMITS,
  BundleError,
  bundleAad,
  bundleSigningText,
  checkFileName,
  toB64url,
  type BundleFileInput,
  type BundleFileKind,
  type BundleManifestEntry,
  type BundleMeta,
  type EncryptedPayload,
  type ModelBundle,
} from './format.js';
import { bundleKeyBytes, generateBundleKey, signingKey, type SigningKeys } from './keys.js';

/** How to encrypt: `true` makes a new random key (returned as `key`); or give your own key, or a passphrase. */
export type BundleEncryption = true | { key: string } | { passphrase: string; iterations?: number };

export interface CreateBundleOptions {
  /** The key pair that signs it (from generateSigningKeys). Every bundle is signed. */
  sign: SigningKeys;
  /** Encrypt the files (AES-256-GCM). Default: not encrypted (signed only). */
  encrypt?: BundleEncryption | false;
  /** Default: the scenario's `name`, else the first file's name. */
  title?: string;
  author?: string;
  /** The model's own version. */
  version?: string;
  /** When it was made. Default: now. Give one to make the same bundle twice. */
  created?: string | Date;
  /** Check the scenario and operations files as `openflow3d validate` does before signing them. Default true. */
  check?: boolean;
}

export interface CreatedBundle {
  bundle: ModelBundle;
  /** The key that opens it (with `encrypt: true` or `{ key }`). Send it to viewers separately from the bundle. */
  key?: string;
}

const text = (v: unknown, name: string): string | undefined => {
  if (v === undefined) return undefined;
  if (typeof v !== 'string' || v.length > BUNDLE_LIMITS.maxText) throw new BundleError('invalid', `createBundle: ${name} must be text of at most ${BUNDLE_LIMITS.maxText} characters`);
  return v;
};

/**
 * Make a signed bundle of model files, encrypted if asked. The scenario and
 * operations files are checked first (unless `check: false`); a file of kind
 * scenario, operations or assets must be JSON.
 */
export async function createBundle(files: readonly BundleFileInput[], options: CreateBundleOptions): Promise<CreatedBundle> {
  if (!options || typeof options !== 'object') throw new BundleError('invalid', 'createBundle: give options with sign (a key pair from generateSigningKeys)');
  for (const k of Object.keys(options))
    if (!['sign', 'encrypt', 'title', 'author', 'version', 'created', 'check'].includes(k)) throw new BundleError('invalid', `createBundle: unknown option "${k}"`);
  if (options.sign === undefined) throw new BundleError('invalid', 'createBundle: give sign, the key pair that signs the bundle (from generateSigningKeys); every bundle is signed');
  if (!Array.isArray(files) || files.length < 1 || files.length > BUNDLE_LIMITS.maxFiles) throw new BundleError('invalid', `createBundle: give 1 to ${BUNDLE_LIMITS.maxFiles} files, as [{ name, kind, content }]`);
  const contents: Record<string, string> = {};
  const parsed: Partial<Record<BundleFileKind, unknown>> = {};
  const entries: BundleManifestEntry[] = [];
  let total = 0;
  for (const [i, f] of files.entries()) {
    const w = `createBundle: files[${i}]`;
    if (!f || typeof f !== 'object') throw new BundleError('invalid', `${w} must be { name, kind, content }`);
    for (const k of Object.keys(f)) if (!['name', 'kind', 'content'].includes(k)) throw new BundleError('invalid', `${w}: unknown field "${k}"`);
    checkFileName(f.name, w);
    if (Object.prototype.hasOwnProperty.call(contents, f.name)) throw new BundleError('invalid', `${w}: "${f.name}" is given twice`);
    const kind: BundleFileKind = f.kind ?? 'other';
    if (!BUNDLE_FILE_KINDS.includes(kind)) throw new BundleError('invalid', `${w}: kind must be one of ${BUNDLE_FILE_KINDS.join(', ')}, not ${JSON.stringify(kind)}`);
    if (kind !== 'other' && kind in parsed) throw new BundleError('invalid', `${w}: a bundle holds at most one ${kind} file`);
    if (f.content === undefined) throw new BundleError('invalid', `${w}: content is missing`);
    const content = typeof f.content === 'string' ? f.content : JSON.stringify(f.content, null, 2);
    if (typeof content !== 'string') throw new BundleError('invalid', `${w}: content can't be written as JSON`);
    if (content.length > BUNDLE_LIMITS.maxFileChars) throw new BundleError('invalid', `${w}: ${content.length} characters; at most ${BUNDLE_LIMITS.maxFileChars} in one file`);
    total += content.length;
    if (total > BUNDLE_LIMITS.maxTotalChars) throw new BundleError('invalid', `createBundle: the files hold more than ${BUNDLE_LIMITS.maxTotalChars} characters in all`);
    if (kind !== 'other') {
      try {
        parsed[kind as BundleFileKind] = JSON.parse(content);
      } catch (e) {
        throw new BundleError('invalid', `${w}: a ${kind} file must be JSON (${e instanceof Error ? e.message : String(e)})`);
      }
    }
    contents[f.name] = content;
    entries.push({ name: f.name, kind, chars: content.length, sha256: await sha256(content) });
  }
  if (options.check !== undefined && typeof options.check !== 'boolean') throw new BundleError('invalid', 'createBundle: check must be true or false');
  if (options.check !== false) {
    if ('operations' in parsed && !('scenario' in parsed)) throw new BundleError('invalid', 'createBundle: an operations file belongs to a scenario; put the scenario in the bundle too (or check: false)');
    if ('scenario' in parsed) {
      const issues = validateScenario(parsed.scenario);
      if (issues.length) throw new BundleError('invalid', `createBundle: the scenario is not valid: ${issues.slice(0, 5).map((i) => `${i.path}: ${i.message}`).join('; ')}`);
    }
    if ('operations' in parsed) {
      const issues = validateOperations(parsed.operations, parsed.scenario);
      if (issues.length) throw new BundleError('invalid', `createBundle: the operations file is not valid: ${issues.slice(0, 5).map((i) => `${i.path}: ${i.message}`).join('; ')}`);
    }
  }
  let created: string;
  if (options.created === undefined) created = new Date().toISOString();
  else if (options.created instanceof Date && Number.isFinite(options.created.getTime())) created = options.created.toISOString();
  else if (typeof options.created === 'string' && options.created.length <= 40 && Number.isFinite(Date.parse(options.created))) created = options.created;
  else throw new BundleError('invalid', 'createBundle: created must be a Date or an ISO 8601 date and time, such as "2026-01-31T09:00:00Z"');
  const scenarioName = (parsed.scenario as { name?: unknown } | undefined)?.name;
  const title = text(options.title, 'title') ?? (typeof scenarioName === 'string' && scenarioName ? scenarioName.slice(0, BUNDLE_LIMITS.maxText) : files[0]!.name);
  const author = text(options.author, 'author');
  const version = text(options.version, 'version');
  const meta: BundleMeta = { title, ...(author !== undefined ? { author } : {}), ...(version !== undefined ? { version } : {}), created, engine: VERSION, files: entries };
  const signer = await signingKey(options.sign, 'createBundle: sign');

  const enc = options.encrypt;
  let key: string | undefined;
  let payload: ModelBundle['payload'];
  if (enc === undefined || enc === false) payload = { encryption: 'none', files: contents };
  else {
    let cryptoKey: CryptoKey;
    let kdf: EncryptedPayload['kdf'];
    let keyFrom: EncryptedPayload['keyFrom'] = 'key';
    if (enc === true) {
      key = generateBundleKey();
      cryptoKey = await aesKey(bundleKeyBytes(key, 'createBundle'));
    } else if (enc && typeof enc === 'object' && 'key' in enc && !('passphrase' in enc)) {
      key = enc.key;
      cryptoKey = await aesKey(bundleKeyBytes(enc.key, 'createBundle: encrypt.key'));
    } else if (enc && typeof enc === 'object' && 'passphrase' in enc && !('key' in enc)) {
      const pass = enc.passphrase;
      if (typeof pass !== 'string' || [...pass].length < BUNDLE_LIMITS.minPassphrase)
        throw new BundleError('invalid', `createBundle: encrypt.passphrase must be at least ${BUNDLE_LIMITS.minPassphrase} characters (a few unrelated words is good); a short one can be guessed by trying`);
      const iterations = enc.iterations ?? BUNDLE_LIMITS.minIterations;
      if (!Number.isInteger(iterations) || iterations < BUNDLE_LIMITS.minIterations || iterations > BUNDLE_LIMITS.maxIterations)
        throw new BundleError('invalid', `createBundle: encrypt.iterations must be a whole number from ${BUNDLE_LIMITS.minIterations} to ${BUNDLE_LIMITS.maxIterations}`);
      const salt = randomBytes(16);
      cryptoKey = await passphraseKey(pass, salt, iterations);
      kdf = { name: 'PBKDF2-SHA256', iterations, salt: toB64url(salt) };
      keyFrom = 'passphrase';
    } else throw new BundleError('invalid', 'createBundle: encrypt must be true, { key } or { passphrase }');
    const iv = randomBytes(12);
    const data = await aesEncrypt(cryptoKey, iv, JSON.stringify({ files: contents }), bundleAad({ format: BUNDLE_FORMAT, meta }));
    payload = { encryption: 'aes-256-gcm', keyFrom, ...(kdf ? { kdf } : {}), iv: toB64url(iv), data: toB64url(data) };
  }
  const unsigned = { format: BUNDLE_FORMAT, meta, payload } as const;
  const value = await ed25519Sign(signer.key, bundleSigningText(unsigned));
  const bundle: ModelBundle = { ...unsigned, signature: { algorithm: 'Ed25519', keyId: signer.keyId, publicKey: toB64url(signer.raw), value: toB64url(value) } };
  return key === undefined ? { bundle } : { bundle, key };
}
