// The OPC UA client's command-line parts (docs/live-bridges.md): the
// connection flags shared by `openflow3d live-bridge --opcua` and
// `openflow3d opcua-browse`, and the browse command. Credentials come from a
// file or the environment, never from the command line (a password there
// shows in process lists and shell history), and are never printed.
// Called from bin/openflow3d.mjs and bin/live-bridge.mjs, which check the flags.
import { readFileSync, statSync } from 'node:fs';

/** The flags that set how the OPC UA client connects. */
export const OPCUA_CONNECT_FLAGS = ['security', 'user', 'password-file', 'user-cert', 'user-key', 'pki', 'trust-server'];
const POLICIES = ['None', 'Basic256Sha256', 'Aes128_Sha256_RsaOaep', 'Aes256_Sha256_RsaPss'];
const MODES = ['None', 'Sign', 'SignAndEncrypt'];

/** Read a small text file, or fail naming the flag; warn when other users can read a secret. */
function readSecret(flag, path, fail, secret) {
  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    fail(`${flag} ${path}: cannot read the file`);
  }
  if (secret && process.platform !== 'win32' && (statSync(path).mode & 0o077) !== 0) console.error(`warning: ${flag} ${path} can be read by other users; chmod 600 it`);
  return text;
}

/**
 * The client options from the flags: identity, security, pki, trustUnknownServer.
 * @param {Record<string, any>} flags
 * @param {(msg: string) => never} fail
 */
export function opcuaConnectOptions(flags, fail) {
  const o = {};
  if (flags.security !== undefined) {
    const [policy, mode, extra] = String(flags.security).split(':');
    if (extra !== undefined || !POLICIES.includes(policy) || (mode !== undefined && !MODES.includes(mode)))
      fail(`--security must be a policy (${POLICIES.join(', ')}) with an optional mode after a colon (${MODES.join(', ')}), such as Basic256Sha256:SignAndEncrypt; not "${flags.security}"`);
    const m = mode ?? (policy === 'None' ? 'None' : 'SignAndEncrypt');
    if ((policy === 'None') !== (m === 'None')) fail(`--security ${flags.security}: ${policy === 'None' ? 'a mode other than None needs a policy (Basic256Sha256, say)' : 'a policy needs mode Sign or SignAndEncrypt'}`);
    o.security = { policy, mode: m };
  }
  const envPassword = process.env.OPENFLOW3D_OPCUA_PASSWORD;
  if (flags.user !== undefined) {
    if (flags['user-cert'] !== undefined || flags['user-key'] !== undefined) fail('give either --user (a user name and password) or --user-cert and --user-key (a user certificate), not both');
    if (flags['password-file'] !== undefined && envPassword) fail('give the password either with --password-file or in OPENFLOW3D_OPCUA_PASSWORD, not both');
    let password;
    if (flags['password-file'] !== undefined) password = readSecret('--password-file', flags['password-file'], fail, true).replace(/\r?\n$/, '');
    else if (envPassword !== undefined && envPassword !== '') password = envPassword;
    else fail('--user needs a password: put it in a file for --password-file (one line, chmod 600) or in OPENFLOW3D_OPCUA_PASSWORD; never on the command line');
    if (password.includes('\n')) fail('--password-file must hold the password on one line');
    o.identity = { type: 'username', username: flags.user, password };
  } else if (flags['password-file'] !== undefined) fail('--password-file needs --user (the user name)');
  if ((flags['user-cert'] === undefined) !== (flags['user-key'] === undefined)) fail('--user-cert and --user-key go together: the user certificate (PEM) and its private key (PEM)');
  if (flags['user-cert'] !== undefined) {
    const certificate = readSecret('--user-cert', flags['user-cert'], fail, false);
    const privateKey = readSecret('--user-key', flags['user-key'], fail, true);
    if (!/-----BEGIN CERTIFICATE-----/.test(certificate)) fail(`--user-cert ${flags['user-cert']}: not a PEM certificate (-----BEGIN CERTIFICATE-----)`);
    if (!/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(privateKey)) fail(`--user-key ${flags['user-key']}: not a PEM private key (-----BEGIN PRIVATE KEY-----)`);
    o.identity = { type: 'certificate', certificate, privateKey };
  }
  if (flags.pki !== undefined) o.pki = flags.pki;
  if (flags['trust-server']) o.trustUnknownServer = true;
  return o;
}

/** Fail with the "install node-opcua" message now, rather than after the model is built. */
export async function needOpcUaPackage(what, fail) {
  const { loadNodeOpcUa } = await import('../dist/live/node/opcua-lib.js');
  try {
    await loadNodeOpcUa(what);
  } catch (e) {
    fail(e.message);
  }
}

/**
 * `openflow3d opcua-browse <endpoint>`: list a server's nodes, for writing a bridge map.
 * @param {object} o
 * @param {string} o.endpoint
 * @param {Record<string, any>} o.flags
 * @param {(msg: string) => never} o.fail
 */
export async function opcuaBrowseCmd({ endpoint, flags, fail }) {
  const { opcuaBrowse } = await import('../dist/live/node/index.js');
  const opts = opcuaConnectOptions(flags, fail);
  const whole = (k, lo, hi) => {
    if (flags[k] === undefined) return undefined;
    const v = Number(flags[k]);
    if (!/^\d+$/.test(flags[k]) || v < lo || v > hi) fail(`--${k} must be a whole number from ${lo} to ${hi}, not "${flags[k]}"`);
    return v;
  };
  const depth = whole('depth', 1, 20);
  const max = whole('max', 1, 100000);
  if (depth !== undefined) opts.depth = depth;
  if (max !== undefined) opts.max = max;
  if (flags.root !== undefined) opts.root = flags.root;
  if (flags.standard) opts.standard = true;
  await needOpcUaPackage('openflow3d opcua-browse', fail);
  let nodes;
  try {
    nodes = await opcuaBrowse(endpoint, opts);
  } catch (e) {
    fail(e.message);
  }
  if (flags.json) {
    console.log(JSON.stringify({ endpoint, nodes }, null, 2));
    return;
  }
  const shown = (v) => (v === undefined ? '' : v === null ? '  (no value)' : `  = ${JSON.stringify(v)}`);
  console.log(`${endpoint}: ${nodes.length} node${nodes.length === 1 ? '' : 's'}${max !== undefined && nodes.length >= max ? ` (stopped at --max ${max})` : ''}`);
  for (const n of nodes) {
    const pad = '  '.repeat(n.depth);
    console.log(`${pad}${n.displayName || n.browseName}  [${n.nodeClass}${n.dataType ? ` ${n.dataType}` : ''}]  ${n.nodeId}${shown(n.value)}`);
  }
  if (nodes.some((n) => n.nodeClass === 'Variable'))
    console.log('\nA variable\'s node id goes in a bridge map point as "opcuaNode": { "nodeId": "..." } (docs/live-bridges.md); the nsu= form (--json: nodeIdWithUri) survives a server that renumbers its namespaces.');
}
