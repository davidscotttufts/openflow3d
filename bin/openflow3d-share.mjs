#!/usr/bin/env node
// openflow3d-share: a relay for shared viewing (openflow3d/share). Viewers in
// one room get each other's messages; nothing is stored. Node standard library
// only. Listens on 127.0.0.1 by default: put it behind your web server (TLS) to
// reach it from other machines (docs/share.md). See SECURITY.md for its limits.
//
//   openflow3d-share [--port 8787] [--host 127.0.0.1] [--base /of3d]
//                    [--allow-origin https://example.com]
//                    [--max-message-bytes 4096] [--max-per-second 20] [--burst 40]
//                    [--max-per-room 32] [--max-rooms 256] [--max-viewers 1024]
//                    [--token-file <path>]   (or OPENFLOW3D_SHARE_TOKEN)
import { readFileSync, statSync } from 'node:fs';
import { RELAY_DEFAULTS, TOKEN_RULE, startRelay } from './share-relay.mjs';

const HELP = `openflow3d-share: relay for shared viewing (openflow3d/share)

Usage: openflow3d-share [options]

  --port <n>                 port (default ${RELAY_DEFAULTS.port}; 0 picks a free one)
  --host <address>           address to listen on (default ${RELAY_DEFAULTS.host}, this machine only)
  --base <path>              serve under a path, such as /of3d (default: the root)
  --allow-origin <origin>    pages allowed to use the relay: * or one origin (default *)
  --max-message-bytes <n>    largest message (default ${RELAY_DEFAULTS.maxMessageBytes})
  --max-per-second <n>       messages a second from one viewer (default ${RELAY_DEFAULTS.maxPerSecond})
  --burst <n>                burst of messages from one viewer (default ${RELAY_DEFAULTS.burst})
  --max-per-room <n>         viewers in one room (default ${RELAY_DEFAULTS.maxPerRoom})
  --max-rooms <n>            rooms at once (default ${RELAY_DEFAULTS.maxRooms})
  --max-viewers <n>          viewers at once (default ${RELAY_DEFAULTS.maxViewers})
  --token-file <path>        require an access token, read from this file (one line);
                             or set OPENFLOW3D_SHARE_TOKEN. Never on the command line.
                             Viewers send it as Authorization: Bearer <token>.
  -h, --help                 this text

Viewers connect with relayTransport({ url: 'http://127.0.0.1:${RELAY_DEFAULTS.port}', room }).
Nothing is stored or logged but counts (GET /health).`;

const FLAGS = {
  '--port': ['port', 'int'],
  '--host': ['host', 'string'],
  '--base': ['base', 'string'],
  '--allow-origin': ['allowOrigin', 'string'],
  '--max-message-bytes': ['maxMessageBytes', 'int'],
  '--max-per-second': ['maxPerSecond', 'int'],
  '--burst': ['burst', 'int'],
  '--max-per-room': ['maxPerRoom', 'int'],
  '--max-rooms': ['maxRooms', 'int'],
  '--max-viewers': ['maxViewers', 'int'],
  '--token-file': ['tokenFile', 'string'],
};

const fail = (msg) => {
  process.stderr.write(`openflow3d-share: ${msg}\n`);
  process.exit(2);
};

const args = process.argv.slice(2);
const options = {};
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '-h' || a === '--help') {
    process.stdout.write(`${HELP}\n`);
    process.exit(0);
  }
  const [flag, inline] = a.includes('=') ? [a.slice(0, a.indexOf('=')), a.slice(a.indexOf('=') + 1)] : [a, undefined];
  const spec = FLAGS[flag];
  if (flag === '--token') fail('--token is not accepted: a token on the command line shows in process lists. Use --token-file <path> or OPENFLOW3D_SHARE_TOKEN');
  if (!spec) fail(`unknown option ${JSON.stringify(a)} (see --help)`);
  const raw = inline ?? args[++i];
  if (raw === undefined) fail(`${flag} needs a value`);
  if (spec[1] === 'int') {
    if (!/^\d+$/.test(raw)) fail(`${flag} must be a whole number, got ${JSON.stringify(raw)}`);
    options[spec[0]] = Number(raw);
  } else options[spec[0]] = raw;
}

// The access token: from a file or the environment, never from the command line.
const envToken = process.env.OPENFLOW3D_SHARE_TOKEN;
if (options.tokenFile !== undefined && envToken) fail('give the token either with --token-file or in OPENFLOW3D_SHARE_TOKEN, not both');
if (options.tokenFile !== undefined) {
  let text;
  try {
    text = readFileSync(options.tokenFile, 'utf8');
  } catch {
    fail(`can't read the token file ${JSON.stringify(options.tokenFile)}`);
  }
  const token = text.replace(/\r?\n$/, '');
  // The error never quotes the file: it may hold something else secret.
  if (!TOKEN_RULE.test(token)) fail('the token file must hold one token of 16 to 1024 visible ASCII characters without spaces');
  if (process.platform !== 'win32' && (statSync(options.tokenFile).mode & 0o077) !== 0)
    process.stderr.write('openflow3d-share: the token file can be read by other users; chmod 600 it\n');
  options.token = token;
} else if (envToken !== undefined && envToken !== '') {
  if (!TOKEN_RULE.test(envToken)) fail('OPENFLOW3D_SHARE_TOKEN must be 16 to 1024 visible ASCII characters without spaces');
  options.token = envToken;
}
delete options.tokenFile;

let parseShareMessage;
try {
  ({ parseShareMessage } = await import('../dist/share/index.js'));
} catch {
  fail('the built library is missing (dist/share): run npm run build first');
}

let relay;
try {
  relay = await startRelay({ ...options, parse: parseShareMessage, log: (line) => process.stderr.write(`${line}\n`) });
} catch (err) {
  fail(err instanceof Error ? err.message : String(err));
}
if (!['127.0.0.1', '::1', 'localhost'].includes(relay.url.replace(/^http:\/\/\[?([^\]]*?)\]?:\d+.*$/, '$1')))
  process.stderr.write('openflow3d-share: listening beyond this machine without TLS: anyone who can reach it and knows a room name can read that room. Prefer --host 127.0.0.1 behind a web server with https (docs/share.md).\n');
// Printed on stdout, so a script can read where it listens.
process.stdout.write(`${relay.url}\n`);
const stop = () => {
  void relay.close().then(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000).unref();
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
