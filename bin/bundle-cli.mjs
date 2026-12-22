// `openflow3d bundle create|open|verify|keys` and `openflow3d build --bundle`:
// signed, tamper-evident model bundles (openflow3d/bundle, docs/bundles.md).
// Key files are written readable by their owner only (0600), never over an
// existing file, and a private key or bundle key is never printed.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { BundleError, bundleInfo, createBundle, generateSigningKeys, openBundle, publicKeyFile, verifyBundle } from '../dist/bundle/index.js';

export const BUNDLE_SYNTAX = {
  keys: 'bundle keys -o <name.key.json> [--public <name.pub.json>] [--owner text]',
  create: 'bundle create <scenario.json> [--operations ops.json] [--models models.json] --sign <name.key.json> [--encrypt key --key-file <new.key> | --encrypt passphrase --passphrase-file <file>] [--title t] [--author a] [--model-version v] -o <bundle.json>',
  open: 'bundle open <bundle.json> --trust <name.pub.json>[,more.pub.json] [--key-file <file> | --passphrase-file <file>] -o <folder>',
  verify: 'bundle verify <bundle.json> --trust <name.pub.json>[,more.pub.json] [--key-file <file> | --passphrase-file <file>] [--json]',
};

/** The environment variable a passphrase may come from instead of --passphrase-file. */
export const PASSPHRASE_ENV = 'OPENFLOW3D_PASSPHRASE';

/** Write a secret file: owner read/write only, never over an existing file. */
function writeSecret(path, text, fail, what) {
  if (existsSync(path)) fail(`${path} already exists; ${what} is never written over an existing file. Give a new file name, or move the old one away first`);
  if (!existsSync(dirname(resolve(path)))) fail(`${path}: the folder ${dirname(path)} does not exist`);
  try {
    writeFileSync(path, text, { mode: 0o600, flag: 'wx' });
    chmodSync(path, 0o600);
  } catch (e) {
    fail(`${path}: ${e.message}`);
  }
}

function readText(path, fail, what) {
  try {
    return readFileSync(path, 'utf8');
  } catch (e) {
    fail(`${path} (${what}): ${e.code === 'ENOENT' ? 'no such file' : e.message}`);
  }
}

/** The trusted public keys of --trust (comma-separated key files). */
export function readTrust(flag, read, fail) {
  const paths = String(flag).split(',').map((p) => p.trim()).filter(Boolean);
  if (!paths.length) fail('--trust needs at least one public key file');
  return paths.map((p) => {
    const k = read(p);
    if (k?.type === 'ed25519-private') console.error(`⚠ ${p} is a private key file; trust needs only the public key (the .pub.json beside it). Keep private keys away from viewers`);
    return k?.type === 'ed25519-private' ? publicKeyFile(k) : k;
  });
}

/** --key-file or --passphrase-file (or $OPENFLOW3D_PASSPHRASE), for an encrypted bundle. */
function secretOf(flags, fail) {
  if (flags['key-file'] !== undefined && flags['passphrase-file'] !== undefined) fail('give --key-file or --passphrase-file, not both');
  if (flags['key-file'] !== undefined) return { key: readText(flags['key-file'], fail, '--key-file').trim() };
  if (flags['passphrase-file'] !== undefined) return { passphrase: readText(flags['passphrase-file'], fail, '--passphrase-file').replace(/\r?\n$/, '') };
  if (process.env[PASSPHRASE_ENV] !== undefined) return { passphrase: process.env[PASSPHRASE_ENV] };
  return {};
}

/** A bundle error as one line that says what happened. */
function bundleFail(e, fail, file) {
  if (e instanceof BundleError) {
    const what = { tampered: 'REFUSED (tampered)', untrusted: 'REFUSED (untrusted signer)', 'wrong-key': 'wrong key', 'wrong-passphrase': 'wrong passphrase', unsupported: 'unsupported', 'key-needed': 'key needed', 'no-ed25519': 'no Ed25519', invalid: 'invalid' }[e.code];
    fail(`${file}: ${what}: ${e.message.replace(/^(openBundle|verifyBundle|createBundle|bundleInfo): /, '')}`);
  }
  throw e;
}

export async function bundleCommand({ files, flags, read, fail, usage, noClobber }) {
  const sub = files.shift();
  if (!['keys', 'create', 'open', 'verify'].includes(sub))
    usage(sub === undefined ? 'give a subcommand: keys, create, open or verify' : `unknown subcommand "${sub}"; it is keys, create, open or verify`, 'bundle keys|create|open|verify (see openflow3d --help)');
  const syntax = BUNDLE_SYNTAX[sub];

  if (sub === 'keys') {
    if (files.length) usage(`takes no file arguments (got ${files.join(' ')}); give the private key file to write with -o`, syntax);
    if (!flags.out) usage('give -o <name.key.json>, the private key file to write', syntax);
    const pub = flags.public ?? (flags.out.endsWith('.key.json') ? flags.out.replace(/\.key\.json$/, '.pub.json') : flags.out.replace(/(\.json)?$/, '.pub.json'));
    noClobber([], [['-o', flags.out], ['--public', pub]]);
    for (const p of [flags.out, pub]) if (existsSync(p)) fail(`${p} already exists; key files are never written over. Give a new name`);
    const keys = await generateSigningKeys(flags.owner !== undefined ? { owner: flags.owner } : {});
    writeSecret(flags.out, `${JSON.stringify(keys, null, 2)}\n`, fail, 'a private key');
    writeFileSync(pub, `${JSON.stringify(publicKeyFile(keys), null, 2)}\n`, { flag: 'wx' });
    console.log(`Key ${keys.keyId}`);
    console.log(`  private: ${flags.out} (readable by you only; keep it secret, it signs bundles in your name)`);
    console.log(`  public:  ${pub} (give it to viewers; they pass it to --trust)`);
    return;
  }

  if (sub === 'create') {
    if (files.length !== 1) usage(`give one scenario file${files.length ? `, not ${files.length}` : ''}`, syntax);
    if (!flags.out) usage('give -o <bundle.json>, the bundle to write', syntax);
    if (!flags.sign) usage('give --sign <name.key.json>, your private key file (openflow3d bundle keys makes one); every bundle is signed', syntax);
    const enc = flags.encrypt;
    if (enc !== undefined && enc !== 'key' && enc !== 'passphrase') fail(`--encrypt must be "key" or "passphrase", not "${enc}"`);
    if (enc === 'key' && !flags['key-file']) usage('--encrypt key writes the new key to a file: give --key-file <new.key>', syntax);
    if (enc !== 'key' && flags['key-file'] !== undefined) fail('--key-file goes with --encrypt key');
    if (enc !== 'passphrase' && flags['passphrase-file'] !== undefined) fail('--passphrase-file goes with --encrypt passphrase');
    noClobber(
      [['the scenario', files[0]], ['--operations', flags.operations], ['--models', flags.models], ['--sign', flags.sign], ['--passphrase-file', flags['passphrase-file']]],
      [['-o', flags.out], ['--key-file', enc === 'key' ? flags['key-file'] : undefined]],
    );
    if (enc === 'key' && existsSync(flags['key-file'])) fail(`${flags['key-file']} already exists; a new bundle key is never written over a file. Give a new name`);
    const inputs = [['scenario', files[0]], ['operations', flags.operations], ['assets', flags.models]].filter(([, p]) => p !== undefined);
    const bundleFiles = [];
    for (const [kind, p] of inputs) {
      const name = basename(p);
      if (bundleFiles.some((f) => f.name === name)) fail(`${p}: two files are named ${name}; rename one (the bundle keeps file names)`);
      read(p); // JSON check, with the file named
      bundleFiles.push({ name, kind, content: readText(p, fail, kind) });
    }
    let encrypt;
    if (enc === 'key') encrypt = true;
    else if (enc === 'passphrase') {
      const s = secretOf(flags, fail);
      if (s.passphrase === undefined) fail(`--encrypt passphrase: give --passphrase-file <file>, or set ${PASSPHRASE_ENV} (a passphrase is never taken on the command line, where other users of the machine could see it)`);
      encrypt = { passphrase: s.passphrase };
    }
    let made;
    try {
      made = await createBundle(bundleFiles, {
        sign: read(flags.sign),
        ...(encrypt ? { encrypt } : {}),
        ...(flags.title !== undefined ? { title: flags.title } : {}),
        ...(flags.author !== undefined ? { author: flags.author } : {}),
        ...(flags['model-version'] !== undefined ? { version: flags['model-version'] } : {}),
      });
    } catch (e) {
      bundleFail(e, fail, flags.out);
    }
    writeFileSync(flags.out, `${JSON.stringify({ $schema: 'https://github.com/davidscotttufts/openflow3d/schema/bundle-v1.json', ...made.bundle }, null, 2)}\n`);
    if (made.key) writeSecret(flags['key-file'], `${made.key}\n`, fail, 'a bundle key');
    const b = made.bundle;
    console.log(`${flags.out}: "${b.meta.title}", ${b.meta.files.length} file${b.meta.files.length === 1 ? '' : 's'} (${b.meta.files.map((f) => `${f.name} ${f.kind}`).join(', ')}), signed with key ${b.signature.keyId}`);
    if (enc === 'key') console.log(`  encrypted (AES-256-GCM); the key is in ${flags['key-file']} (readable by you only). Send it to viewers separately from the bundle, by another channel`);
    else if (enc === 'passphrase') console.log(`  encrypted (AES-256-GCM, key from the passphrase with PBKDF2-SHA256, ${b.payload.kdf.iterations} iterations). Send the passphrase separately from the bundle`);
    else console.log('  not encrypted: anyone with the file can read the model; the signature shows who made it and that it is unchanged');
    console.log('  the title, author, file names, sizes and digests are readable by anyone holding the bundle');
    return;
  }

  // open and verify
  if (files.length !== 1) usage(`give one bundle file${files.length ? `, not ${files.length}` : ''}`, syntax);
  if (!flags.trust) usage('give --trust <name.pub.json>, the public key of whoever you expect made it', syntax);
  if (sub === 'open' && !flags.out) usage('give -o <folder> for the files', syntax);
  const file = files[0];
  const bundle = read(file);
  const trustedKeys = readTrust(flags.trust, read, fail);
  let secret = secretOf(flags, fail);
  let info;
  try {
    info = bundleInfo(bundle);
  } catch (e) {
    bundleFail(e, fail, file);
  }
  if (!info.encrypted) {
    if (flags['key-file'] !== undefined || flags['passphrase-file'] !== undefined) fail(`${file} is not encrypted; leave --key-file and --passphrase-file out`);
    secret = {};
  }
  if (sub === 'verify' && info.encrypted && secret.key === undefined && secret.passphrase === undefined) {
    // The signature only: the files stay encrypted.
    try {
      info = await verifyBundle(bundle, { trustedKeys });
    } catch (e) {
      bundleFail(e, fail, file);
    }
    if (flags.json) console.log(JSON.stringify({ ok: true, signer: info.signer.keyId, meta: info.meta, encrypted: true, filesChecked: false }, null, 2));
    else {
      console.log(`✓ ${file}: signature sound, made by trusted key ${info.signer.keyId}; "${info.meta.title}"${info.meta.author ? ` by ${info.meta.author}` : ''}, made ${info.meta.created} with openflow3d ${info.meta.engine}`);
      console.log(`  encrypted with a ${info.keyFrom}: the files' digests are signed, but the files were not decrypted to check them (give --${info.keyFrom}-file to check them too)`);
    }
    return;
  }
  let opened;
  try {
    opened = await openBundle(bundle, { trustedKeys, ...secret });
  } catch (e) {
    bundleFail(e, fail, file);
  }
  if (sub === 'verify') {
    if (flags.json) console.log(JSON.stringify({ ok: true, signer: opened.signer.keyId, meta: opened.meta, encrypted: opened.encrypted, filesChecked: true }, null, 2));
    else console.log(`✓ ${file}: signature sound, made by trusted key ${opened.signer.keyId}${opened.encrypted ? '; decrypted' : ''}; every file matches its digest. "${opened.meta.title}"${opened.meta.author ? ` by ${opened.meta.author}` : ''}, made ${opened.meta.created} with openflow3d ${opened.meta.engine}`);
    return;
  }
  // open: write the files into the folder, never over one there.
  const dir = flags.out;
  for (const f of opened.files) if (existsSync(join(dir, f.name))) fail(`${join(dir, f.name)} already exists; files are never written over. Give an empty folder`);
  for (const f of opened.files) {
    const p = join(dir, f.name);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, f.content, { flag: 'wx' });
  }
  console.log(`✓ ${file}: made by trusted key ${opened.signer.keyId}${opened.encrypted ? ', decrypted' : ''}, every file matches its digest`);
  for (const f of opened.files) console.log(`  ${join(dir, f.name)} (${f.kind})`);
}

/** For `openflow3d build --bundle`: the bundle checked against --trust before the page is built (a page that would refuse it is no use). */
export async function bundleForPage({ flags, read, fail }) {
  if (!flags.trust) fail('build --bundle: give --trust <name.pub.json>, the public key the page accepts');
  const bundle = read(flags.bundle);
  const trust = readTrust(flags.trust, read, fail);
  let info;
  try {
    info = await verifyBundle(bundle, { trustedKeys: trust });
  } catch (e) {
    bundleFail(e, fail, flags.bundle);
  }
  if (!info.meta.files.some((f) => f.kind === 'scenario')) fail(`${flags.bundle}: the bundle holds no scenario file; a page needs one`);
  return { bundle, trust, info };
}
