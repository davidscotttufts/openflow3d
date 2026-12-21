import { afterEach, describe, expect, it } from 'vitest';
import { parseShareMessage } from '../src/share/protocol.js';
import { ShareSession } from '../src/share/session.js';
import { relayTransport } from '../src/share/transports.js';
import { distFresh } from './helpers/dist.js';

// Node modules through variables: the project has no Node type declarations.
const mod = (m: string) => import(m) as Promise<any>;
const { startRelay, RELAY_DEFAULTS } = await mod('../bin/share-relay.mjs');
const { spawn } = await mod('node:child_process');
const { fileURLToPath } = await mod('node:url');

const S = 'd'.repeat(64);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(fn: () => boolean, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error('timed out');
    await wait(20);
  }
}

/** A raw SSE client: its token and the messages it got. */
async function listen(url: string, room: string, auth: Record<string, string> = {}) {
  const ac = new AbortController();
  const res = await fetch(`${url}/rooms/${room}/events`, { signal: ac.signal, headers: auth });
  const got: string[] = [];
  let token = '';
  const ready = (async () => {
    const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
    let buf = '';
    for (;;) {
      const { value, done } = await reader.read().catch(() => ({ value: '', done: true }));
      if (done) return;
      buf += value;
      let i: number;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, i);
        buf = buf.slice(i + 2);
        if (block.startsWith('event: welcome')) token = JSON.parse(block.split('data: ')[1]!).token;
        else if (block.startsWith('data: ')) got.push(block.slice(6));
      }
    }
  })();
  void ready;
  await until(() => token !== '');
  const post = (body: string, t = token, extra: Record<string, string> = {}) =>
    fetch(`${url}/rooms/${room}/messages`, { method: 'POST', headers: { ...auth, 'x-share-token': t, 'content-type': 'text/plain', ...extra }, body });
  return { status: res.status, got, token, post, close: () => ac.abort() };
}

const msg = (from: string, extra: Record<string, unknown> = {}) => JSON.stringify({ share: 1, type: 'bye', from, scene: S, ...extra });

const open: { close(): unknown }[] = [];
afterEach(async () => {
  for (const o of open.splice(0)) await o.close();
});
async function relay(opts: Record<string, unknown> = {}) {
  const r = await startRelay({ port: 0, parse: parseShareMessage, ...opts });
  open.push(r);
  return r;
}

describe('openflow3d-share relay', () => {
  it('listens on 127.0.0.1 by default', async () => {
    expect(RELAY_DEFAULTS.host).toBe('127.0.0.1');
    const r = await relay();
    expect(r.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    const h = await (await fetch(`${r.url}/health`)).json();
    expect(h).toMatchObject({ ok: true, rooms: 0, viewers: 0 });
  });

  it('three viewers share a clock and a presenter through the relay; another room hears nothing', async () => {
    const r = await relay();
    const sessions: ShareSession[] = [];
    const join = (id: string, room: string, start?: { time: number; playing: boolean; speed: number }) => {
      const s = new ShareSession({ transport: relayTransport({ url: r.url, room }), scenario: S, id, heartbeatMs: 100, ...(start ? { start } : {}) });
      sessions.push(s);
      open.push(s);
      return s;
    };
    const a = join('a', 'room1', { time: 0, playing: true, speed: 10 });
    const lone = join('z', 'room2');
    await until(() => a.joined);
    await wait(300);
    const b = join('b', 'room1');
    const c = join('c', 'room1');
    await until(() => b.peers.length === 3 && c.peers.length === 3 && b.clock.version > 0 && c.clock.version > 0);
    await wait(400); // a few pings answered
    expect(b.keeper).toBe('a');
    // Clocks agree within 25 ms of playback (real loopback, real timers).
    const spread = () => {
      const t = [a.time(), b.time(), c.time()];
      return Math.max(...t) - Math.min(...t);
    };
    expect(spread()).toBeLessThan(10 * 0.025);
    // Presenter mode and a look go through.
    c.present();
    c.setLook({ camera: { position: [1, 2, 3], target: [4, 5, 6] } });
    await until(() => a.presenter === 'c' && a.look.camera?.target[2] === 6 && b.look.camera?.target[2] === 6);
    expect(b.pause()).toBe(false);
    expect(c.pause()).toBe(true);
    await until(() => !a.clock.playing && !b.clock.playing);
    expect(spread()).toBeLessThan(1e-6);
    expect(lone.peers.length).toBe(1);
    expect(lone.stats.received).toBe(0);
    expect(r.rooms).toBe(2);
    expect(r.viewers).toBe(4);
    // b leaves: the others see it go at once.
    b.close();
    await until(() => a.peers.length === 2);
    for (const s of sessions) s.close();
    await until(() => r.viewers === 0);
    expect(r.rooms).toBe(0); // empty rooms are forgotten
  }, 30_000);

  it('passes a message on to the others in the room only, and never to someone who joins later (nothing is stored)', async () => {
    const r = await relay();
    const x = await listen(r.url, 'r1');
    const y = await listen(r.url, 'r1');
    const other = await listen(r.url, 'r2');
    open.push(x, y, other);
    expect((await x.post(msg('px'))).status).toBe(204);
    await until(() => y.got.length === 1);
    const late = await listen(r.url, 'r1');
    open.push(late);
    await wait(100);
    expect(y.got).toEqual([msg('px')]);
    expect(x.got).toEqual([]); // not back to the sender
    expect(other.got).toEqual([]);
    expect(late.got).toEqual([]);
  });

  it('drops and counts oversized, invalid, impostor, unknown-stream and too-fast messages', async () => {
    const r = await relay({ maxPerSecond: 5, burst: 5 });
    const x = await listen(r.url, 'r1');
    const y = await listen(r.url, 'r1');
    open.push(x, y);
    expect((await x.post('x'.repeat(5000))).status).toBe(413);
    expect((await x.post('not json')).status).toBe(400);
    const bad = await x.post(JSON.stringify({ share: 1, type: 'bye', from: 'px', scene: S, extra: 1 }));
    expect(bad.status).toBe(400);
    expect((await bad.json()).error).toMatch(/unknown key "extra"/);
    expect((await x.post(msg('px'))).status).toBe(204);
    expect((await x.post(msg('someone-else'))).status).toBe(403); // one stream, one viewer
    expect((await x.post(msg('px'), 'A'.repeat(22))).status).toBe(403); // a token the relay never gave
    expect((await x.post(msg('px'), y.token.slice(0, 21) + '_')).status).toBe(403);
    const other = await listen(r.url, 'r9');
    open.push(other);
    expect((await fetch(`${r.url}/rooms/r1/messages`, { method: 'POST', headers: { 'x-share-token': other.token }, body: msg('pq') })).status).toBe(403); // another room's token
    const codes: number[] = [];
    for (let i = 0; i < 12; i++) codes.push((await x.post(msg('px'))).status);
    expect(codes.filter((c) => c === 429).length).toBeGreaterThan(0);
    await wait(100);
    // Only the valid messages within the rate got through.
    expect(y.got.length).toBe(1 + codes.filter((c) => c === 204).length);
    expect(r.stats.dropped).toMatchObject({ oversized: 1, invalid: 2, impostor: 1, unknownToken: 3 });
    expect(r.stats.dropped.rate).toBe(codes.filter((c) => c === 429).length);
    const h = await (await fetch(`${r.url}/health`)).json();
    expect(h.dropped.oversized).toBe(1);
  });

  it('caps the body as it arrives, even without a content length', async () => {
    const r = await relay();
    const x = await listen(r.url, 'r1');
    open.push(x);
    const body = new ReadableStream({
      start(c) {
        for (let i = 0; i < 100; i++) c.enqueue(new TextEncoder().encode('x'.repeat(1000)));
        c.close();
      },
    });
    const res = await fetch(`${r.url}/rooms/r1/messages`, { method: 'POST', headers: { 'x-share-token': x.token }, body, duplex: 'half' } as RequestInit).catch(() => null);
    if (res) expect(res.status).toBe(413);
    expect(r.stats.dropped.oversized).toBe(1);
  });

  it('keeps rooms and the relay within their caps, and checks room names and paths', async () => {
    const r = await relay({ maxPerRoom: 2, maxRooms: 2 });
    const a = await listen(r.url, 'r1');
    const b = await listen(r.url, 'r1');
    open.push(a, b);
    expect((await fetch(`${r.url}/rooms/r1/events`)).status).toBe(503); // room full
    const c = await listen(r.url, 'r2');
    open.push(c);
    expect((await fetch(`${r.url}/rooms/r3/events`)).status).toBe(503); // too many rooms
    expect((await fetch(`${r.url}/rooms/a.b/events`)).status).toBe(400);
    expect((await fetch(`${r.url}/rooms/${'x'.repeat(65)}/events`)).status).toBe(400);
    expect((await fetch(`${r.url}/rooms/r1/events`, { method: 'POST' })).status).toBe(405);
    expect((await fetch(`${r.url}/elsewhere`)).status).toBe(404);
    const pre = await fetch(`${r.url}/rooms/r1/messages`, { method: 'OPTIONS' });
    expect(pre.status).toBe(204);
    expect(pre.headers.get('access-control-allow-headers')).toMatch(/x-share-token/);
    expect(r.stats.dropped.full).toBe(2);
  });

  it('serves under a base path and checks its options', async () => {
    const r = await relay({ base: '/of3d', allowOrigin: 'https://example.com' });
    const ok = await fetch(`${r.url}/health`);
    expect(r.url).toMatch(/\/of3d$/);
    expect(ok.headers.get('access-control-allow-origin')).toBe('https://example.com');
    expect((await fetch(r.url.replace('/of3d', '/health'))).status).toBe(404);
    await expect(startRelay({ port: 0, parse: parseShareMessage, maxPerRoom: 0 })).rejects.toThrow(/maxPerRoom must be a whole number >= 1/);
    await expect(startRelay({ port: 0, parse: parseShareMessage, allowOrigin: 'evil origin' })).rejects.toThrow(/allowOrigin/);
    await expect(startRelay({ port: 0, parse: parseShareMessage, base: '../x' })).rejects.toThrow(/base must be/);
    await expect(startRelay({ port: 0, parse: parseShareMessage, nope: 1 })).rejects.toThrow(/unknown option "nope"/);
    await expect(startRelay({ port: 0 })).rejects.toThrow(/parse must be/);
  });

  it('with an access token, every request needs it (401 and counted otherwise), except a CORS preflight', async () => {
    const TOKEN = 'k8Qz-3vR_x9LmN2pW7tY';
    const r = await relay({ token: TOKEN });
    const bearer = { authorization: `Bearer ${TOKEN}` };
    const status = async (path: string, headers: Record<string, string> = {}, method = 'GET') => {
      const res = await fetch(`${r.url}${path}`, { method, headers });
      void res.body?.cancel();
      return res;
    };
    expect((await status('/rooms/r1/events')).status).toBe(401);
    expect((await status('/rooms/r1/events')).headers.get('www-authenticate')).toBe('Bearer');
    expect((await status('/rooms/r1/events', { authorization: `Bearer ${TOKEN}x` })).status).toBe(401);
    expect((await status('/rooms/r1/events', { authorization: `Bearer ${TOKEN.slice(0, -1)}` })).status).toBe(401);
    expect((await status('/rooms/r1/events', { authorization: TOKEN })).status).toBe(401); // not "Bearer"
    expect((await status('/rooms/r1/events', { authorization: `Bearer ${'x'.repeat(5000)}` })).status).toBe(401); // any length: no crash
    expect((await status('/health')).status).toBe(401);
    expect((await status('/rooms/r1/messages', {}, 'OPTIONS')).status).toBe(204);
    expect((await status('/rooms/r1/messages', {}, 'OPTIONS')).headers.get('access-control-allow-headers')).toMatch(/authorization/);
    expect(r.stats.dropped.unauthorized).toBe(7);
    expect(r.viewers).toBe(0);
    // With the token: a stream opens, and a POST needs the token as well as the stream's own.
    const x = await listen(r.url, 'r1', bearer);
    const y = await listen(r.url, 'r1', bearer);
    open.push(x, y);
    const noBearer = await fetch(`${r.url}/rooms/r1/messages`, { method: 'POST', headers: { 'x-share-token': x.token }, body: msg('px') });
    expect(noBearer.status).toBe(401);
    expect((await x.post(msg('px'))).status).toBe(204);
    await until(() => y.got.length === 1);
    expect(r.stats.dropped.unauthorized).toBe(8);
    expect((await status('/health', bearer)).status).toBe(200);
    await expect(startRelay({ port: 0, parse: parseShareMessage, token: 'short' })).rejects.toThrow(/token must be 16 to 1024/);
    await expect(startRelay({ port: 0, parse: parseShareMessage, token: 'has a space in it ok' })).rejects.toThrow(/token must be/);
  });

  it('relayTransport sends the token; without it, it says why it cannot connect', async () => {
    const TOKEN = 'Zt5-relay-token-0042';
    const r = await relay({ token: TOKEN });
    const a = new ShareSession({ transport: relayTransport({ url: r.url, room: 'r1', token: TOKEN }), scenario: S, id: 'a', heartbeatMs: 100 });
    const b = new ShareSession({ transport: relayTransport({ url: r.url, room: 'r1', token: TOKEN }), scenario: S, id: 'b', heartbeatMs: 100 });
    open.push(a, b);
    await until(() => a.peers.length === 2 && b.peers.length === 2);
    const lost = relayTransport({ url: r.url, room: 'r1', retryMs: 50 });
    const wrong = relayTransport({ url: r.url, room: 'r1', retryMs: 50, token: 'not-the-right-token' });
    open.push(lost, wrong);
    await until(() => lost.error !== null && wrong.error !== null);
    expect(lost.error).toMatch(/needs an access token/);
    expect(wrong.error).toMatch(/refused the access token/);
    expect(lost.connected).toBe(false);
    expect(r.viewers).toBe(2);
    expect(() => relayTransport({ url: r.url, room: 'r1', token: 'short' })).toThrow(/token must be 16 to 1024/);
  }, 20_000);

  it('an id belongs to one stream in a room: a second stream may not send as it (409), nor take it for holdMs after it leaves, unless it resumes', async () => {
    const r = await relay({ holdMs: 300 });
    const a = await listen(r.url, 'r1');
    const y = await listen(r.url, 'r1');
    const rogue = await listen(r.url, 'r1');
    open.push(a, y, rogue);
    expect((await a.post(msg('pa'))).status).toBe(204);
    const taken = await rogue.post(msg('pa'));
    expect(taken.status).toBe(409);
    expect((await taken.json()).error).toMatch(/another viewer in this room uses this id/);
    expect((await rogue.post(msg('px'))).status).toBe(204); // its own id is fine
    // Another room is another namespace.
    const elsewhere = await listen(r.url, 'r2');
    open.push(elsewhere);
    expect((await elsewhere.post(msg('pa'))).status).toBe(204);
    // a's stream ends: its id is held for a to come back to.
    a.close();
    await until(() => r.viewers === 4);
    const thief = await listen(r.url, 'r1');
    open.push(thief);
    expect((await thief.post(msg('pa'))).status).toBe(409);
    const back = await listen(r.url, 'r1', { 'x-share-resume': a.token });
    open.push(back);
    expect((await back.post(msg('pa'))).status).toBe(204);
    // Once a has gone for longer than holdMs, the id is free again.
    back.close();
    await until(() => r.viewers === 4);
    await wait(400);
    const later = await listen(r.url, 'r1');
    open.push(later);
    expect((await later.post(msg('pa'))).status).toBe(204);
    expect(r.stats.dropped.idTaken).toBe(2);
    await wait(100);
    expect(y.got.filter((m) => m === msg('pa')).length).toBe(3); // a, a resumed, and the later one: never the refused ones
    const pre = await fetch(`${r.url}/rooms/r1/events`, { method: 'OPTIONS' });
    expect(pre.headers.get('access-control-allow-headers')).toMatch(/x-share-resume/);
  });

  it('a hostile client in the room cannot take a locked presentation through the relay, by `by` or by the presenter\'s id', async () => {
    const r = await relay();
    const join = (id: string) => {
      const s = new ShareSession({ transport: relayTransport({ url: r.url, room: 'r1' }), scenario: S, id, heartbeatMs: 100 });
      open.push(s);
      return s;
    };
    const a = join('a');
    const b = join('b');
    await until(() => a.joined && b.joined && a.peers.length === 2 && b.peers.length === 2);
    expect(a.present({ locked: true })).toBe(true);
    await until(() => b.presenter === 'a' && b.locked);
    const rogue = await listen(r.url, 'r1');
    open.push(rogue);
    const room = (from: string) => JSON.stringify({ share: 1, type: 'room', from, scene: S, v: 1000, by: 'a', mode: 'present', presenter: from, locked: true });
    const clock = (from: string) => JSON.stringify({ share: 1, type: 'clock', from, scene: S, v: 1000, by: from, time: 5000, playing: true, speed: 1, now: Date.now() });
    expect((await rogue.post(room('x'))).status).toBe(204); // the relay passes it on; the sessions refuse it
    expect((await rogue.post(clock('x'))).status).toBe(204);
    const asA = await listen(r.url, 'r1');
    open.push(asA);
    expect((await asA.post(room('a'))).status).toBe(409); // the presenter's id is a's alone
    expect((await asA.post(clock('a'))).status).toBe(409);
    await until(() => b.stats.dropped.notAllowed >= 2);
    await wait(300);
    expect(b.presenter).toBe('a');
    expect(b.locked).toBe(true);
    expect(b.time()).toBeLessThan(100);
    expect(a.present()).toBe(true);
    expect(r.stats.dropped.idTaken).toBe(2);
  }, 20_000);

  it('relayTransport connects again when a POST gets 403 (the relay no longer knows the stream), resuming its id; a 409 only sets error', async () => {
    const calls: { method: string; headers: Record<string, string> }[] = [];
    let postStatus = 403;
    let n = 0;
    const fake = (async (_url: string, init: RequestInit = {}) => {
      const headers = (init.headers ?? {}) as Record<string, string>;
      calls.push({ method: init.method ?? 'GET', headers });
      if (init.method === 'POST') return new Response(null, { status: postStatus });
      const token = `tok${String(++n).padStart(19, '0')}`;
      const body = new ReadableStream({
        start(c) {
          c.enqueue(new TextEncoder().encode(`event: welcome\ndata: ${JSON.stringify({ token })}\n\n`));
          init.signal?.addEventListener('abort', () => c.error(new Error('aborted')));
        },
      });
      return new Response(body, { status: 200 });
    }) as unknown as typeof fetch;
    const t = relayTransport({ url: 'http://relay.invalid', room: 'r1', fetch: fake, retryMs: 10 });
    open.push(t);
    const streams = () => calls.filter((c) => c.method === 'GET');
    await until(() => t.connected);
    expect(streams()[0]!.headers['x-share-resume']).toBeUndefined();
    t.send('one');
    await until(() => streams().length === 2 && t.connected);
    expect(streams()[1]!.headers['x-share-resume']).toBe(`tok${'1'.padStart(19, '0')}`);
    postStatus = 409;
    t.send('two');
    await until(() => t.error !== null);
    expect(t.error).toMatch(/another viewer in this room uses this id \(409\)/);
    await wait(100);
    expect(streams().length).toBe(2); // a 409 is not a lost stream
    expect(t.connected).toBe(true);
    postStatus = 204;
    t.send('three');
    await until(() => t.error === null);
  });

  it('relayTransport reconnects after the relay restarts on the same port', async () => {
    const r1 = await startRelay({ port: 0, parse: parseShareMessage });
    const port = r1.port;
    const states: boolean[] = [];
    const t = relayTransport({ url: r1.url, room: 'r1', retryMs: 50, onStatus: (up) => states.push(up) });
    open.push(t);
    await until(() => t.connected);
    await r1.close();
    await until(() => !t.connected);
    const r2 = await relay({ port });
    await until(() => t.connected, 10_000);
    expect(states).toEqual([true, false, true]);
    const x = await listen(r2.url, 'r1');
    open.push(x);
    t.send(msg('pt'));
    await until(() => x.got.length === 1);
  }, 20_000);
});

describe.skipIf(!distFresh())('openflow3d-share command', () => {
  const bin = fileURLToPath(new URL('../bin/openflow3d-share.mjs', import.meta.url));
  const run = (args: string[]) => {
    const p = spawn((globalThis as any).process.execPath, [bin, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    p.stdout.on('data', (d: unknown) => (out += String(d)));
    p.stderr.on('data', (d: unknown) => (err += String(d)));
    const done = new Promise<number>((r) => p.on('exit', (code: number) => r(code)));
    return { p, done, out: () => out, err: () => err };
  };

  it('prints its address, answers, and stops on SIGTERM', async () => {
    const r = run(['--port', '0']);
    await until(() => r.out().includes('\n'), 10_000);
    const url = r.out().trim();
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect((await fetch(`${url}/health`)).status).toBe(200);
    expect(r.err()).not.toMatch(/beyond this machine/);
    r.p.kill('SIGTERM');
    expect(await r.done).toBe(0);
  }, 20_000);

  it('warns when it listens beyond this machine', async () => {
    const r = run(['--port', '0', '--host', '0.0.0.0']);
    await until(() => r.out().includes('\n'), 10_000);
    expect(r.out().trim()).toMatch(/^http:\/\/0\.0\.0\.0:\d+$/);
    expect(r.err()).toMatch(/listening beyond this machine without TLS/);
    r.p.kill('SIGTERM');
    expect(await r.done).toBe(0);
  }, 20_000);

  it('takes the access token from a file or the environment, never the command line', async () => {
    const { mkdtempSync, writeFileSync, chmodSync, rmSync } = await mod('node:fs');
    const { tmpdir } = await mod('node:os');
    const { join } = await mod('node:path');
    const dir = mkdtempSync(join(tmpdir(), 'of3d-share-'));
    try {
      const file = join(dir, 'token');
      writeFileSync(file, 'file-token-0123456789\n');
      chmodSync(file, 0o600);
      const r = run(['--port', '0', '--token-file', file]);
      await until(() => r.out().includes('\n'), 10_000);
      const url = r.out().trim();
      expect((await fetch(`${url}/health`)).status).toBe(401);
      expect((await fetch(`${url}/health`, { headers: { authorization: 'Bearer file-token-0123456789' } })).status).toBe(200);
      expect(r.err()).not.toMatch(/other users/);
      r.p.kill('SIGTERM');
      expect(await r.done).toBe(0);
      // From the environment.
      const env = { ...(globalThis as any).process.env, OPENFLOW3D_SHARE_TOKEN: 'env-token-0123456789' };
      const e = spawn((globalThis as any).process.execPath, [bin, '--port', '0'], { stdio: ['ignore', 'pipe', 'pipe'], env });
      let out = '';
      e.stdout.on('data', (d: unknown) => (out += String(d)));
      await until(() => out.includes('\n'), 10_000);
      expect((await fetch(`${out.trim()}/health`, { headers: { authorization: 'Bearer env-token-0123456789' } })).status).toBe(200);
      expect((await fetch(`${out.trim()}/health`)).status).toBe(401);
      e.kill('SIGTERM');
      // Refused: on the command line, a weak token (not quoted back), a readable file (a warning), both at once.
      const cli = run(['--token', 'abcdefghijklmnopqrstuvwxyz']);
      expect(await cli.done).toBe(2);
      expect(cli.err()).toMatch(/--token is not accepted: a token on the command line shows in process lists/);
      writeFileSync(file, 'weak-secret');
      const weak = run(['--port', '0', '--token-file', file]);
      expect(await weak.done).toBe(2);
      expect(weak.err()).toMatch(/token file must hold one token of 16 to 1024/);
      expect(weak.err()).not.toMatch(/weak-secret/);
      writeFileSync(file, 'file-token-0123456789');
      chmodSync(file, 0o644);
      const loose = run(['--port', '0', '--token-file', file]);
      await until(() => loose.out().includes('\n'), 10_000);
      expect(loose.err()).toMatch(/can be read by other users; chmod 600/);
      loose.p.kill('SIGTERM');
      await loose.done;
      const both = spawn((globalThis as any).process.execPath, [bin, '--token-file', file], { stdio: ['ignore', 'pipe', 'pipe'], env });
      let bothErr = '';
      both.stderr.on('data', (d: unknown) => (bothErr += String(d)));
      expect(await new Promise((res) => both.on('exit', res))).toBe(2);
      expect(bothErr).toMatch(/not both/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);

  it('refuses unknown or bad flags with a message, and prints help', async () => {
    const a = run(['--prot', '1']);
    expect(await a.done).toBe(2);
    expect(a.err()).toMatch(/unknown option "--prot"/);
    const b = run(['--port', 'x']);
    expect(await b.done).toBe(2);
    expect(b.err()).toMatch(/--port must be a whole number/);
    const c = run(['--help']);
    expect(await c.done).toBe(0);
    expect(c.out()).toMatch(/--max-message-bytes/);
  }, 20_000);
});
