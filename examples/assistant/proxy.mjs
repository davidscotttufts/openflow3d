#!/usr/bin/env node
// A tiny proxy that holds the model key on the server, so the browser page
// never sees it. Node standard library only. It listens on 127.0.0.1, takes
// POST requests to one path from one allowed page origin, adds the key and
// forwards them to the model's API. An example to adapt, not a hardened server.
//
//   OF3D_PROXY_UPSTREAM=https://api.example.com/v1 \
//   OF3D_PROXY_KEY=... \
//   OF3D_PROXY_ORIGIN=http://127.0.0.1:8080 \
//   node examples/assistant/proxy.mjs
//
// Then point the page at http://127.0.0.1:8787/v1 with no key.
//
// Environment:
//   OF3D_PROXY_UPSTREAM  the API's base URL (required)
//   OF3D_PROXY_KEY       the key (required; read from the environment only)
//   OF3D_PROXY_STYLE     "openai" (default: POST /v1/chat/completions, Authorization: Bearer)
//                        or "anthropic" (POST /v1/messages, x-api-key)
//   OF3D_PROXY_ORIGIN    the page origin allowed to call it (default http://127.0.0.1:8080)
//   OF3D_PROXY_MODELS    optional comma-separated list of the models a page may ask for
//   OF3D_PROXY_PORT      default 8787
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';

const STYLES = {
  openai: { path: '/v1/chat/completions', upstreamPath: '/chat/completions', auth: (key) => ({ authorization: `Bearer ${key}` }), pass: [] },
  anthropic: { path: '/v1/messages', upstreamPath: '/v1/messages', auth: (key) => ({ 'x-api-key': key }), pass: ['anthropic-version', 'anthropic-beta'] },
};

/** Most bytes of one request body. */
export const MAX_BODY = 2 * 1024 * 1024;

/**
 * A proxy server (not yet listening). `fetch` is the global one unless given.
 * @param {{ upstream: string, key: string, style?: 'openai' | 'anthropic', origin?: string, models?: string[], timeoutMs?: number, fetch?: typeof fetch }} o
 */
export function createProxy(o) {
  const style = STYLES[o.style ?? 'openai'];
  if (!style) throw new Error(`proxy: style must be "openai" or "anthropic", not "${o.style}"`);
  if (!/^https?:\/\//.test(o.upstream ?? '')) throw new Error('proxy: OF3D_PROXY_UPSTREAM must be the http(s) base URL of the API');
  if (!o.key) throw new Error('proxy: OF3D_PROXY_KEY is not set');
  const origin = o.origin ?? 'http://127.0.0.1:8080';
  const f = o.fetch ?? fetch;
  const target = `${o.upstream.replace(/\/+$/, '')}${style.upstreamPath}`;
  const cors = { 'access-control-allow-origin': origin, 'access-control-allow-methods': 'POST', 'access-control-allow-headers': ['content-type', ...style.pass].join(', '), vary: 'origin' };
  const send = (res, status, body, headers = {}) => {
    res.writeHead(status, { 'content-type': 'application/json', ...cors, ...headers });
    res.end(typeof body === 'string' ? body : JSON.stringify(body));
  };
  return createServer((req, res) => {
    // Browsers send Origin on cross-origin requests: only the allowed page gets in.
    if (req.headers.origin !== undefined && req.headers.origin !== origin) return send(res, 403, { error: `origin ${req.headers.origin} is not allowed` });
    if (req.method === 'OPTIONS') return send(res, 204, '');
    if (req.method !== 'POST' || req.url !== style.path) return send(res, 404, { error: `only POST ${style.path}` });
    const chunks = [];
    let size = 0;
    let refused = false;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY && !refused) {
        refused = true;
        send(res, 413, { error: `request over ${MAX_BODY} bytes` });
        req.destroy();
      } else if (!refused) chunks.push(c);
    });
    req.on('end', async () => {
      if (refused) return;
      let body;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        return send(res, 400, { error: 'the body is not JSON' });
      }
      if (o.models?.length && !o.models.includes(body?.model)) return send(res, 400, { error: `model "${body?.model}" is not allowed here (${o.models.join(', ')})` });
      // Only the headers the API needs: never a key the page might send.
      const headers = { 'content-type': 'application/json', ...Object.fromEntries(style.pass.filter((h) => req.headers[h]).map((h) => [h, String(req.headers[h])])), ...style.auth(o.key) };
      try {
        const up = await f(target, { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(o.timeoutMs ?? 120_000) });
        send(res, up.status, await up.text());
      } catch (e) {
        send(res, 502, { error: `upstream: ${e instanceof Error ? e.message : String(e)}` });
      }
    });
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const env = process.env;
  const port = Number(env.OF3D_PROXY_PORT ?? 8787);
  let server;
  try {
    server = createProxy({
      upstream: env.OF3D_PROXY_UPSTREAM,
      key: env.OF3D_PROXY_KEY,
      style: env.OF3D_PROXY_STYLE,
      origin: env.OF3D_PROXY_ORIGIN,
      models: env.OF3D_PROXY_MODELS ? env.OF3D_PROXY_MODELS.split(',').map((s) => s.trim()) : undefined,
    });
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
  server.listen(port, '127.0.0.1', () => console.log(`proxy on http://127.0.0.1:${port} for ${env.OF3D_PROXY_ORIGIN ?? 'http://127.0.0.1:8080'}`));
}
