// openflow3d/live/node: the webhook receiver and the CSV drop folder watcher
// that feed a LiveSite in Node.
import { afterEach, describe, expect, it } from 'vitest';
import { dropFolderWatcher, type WebhookReceiver, webhookReceiver } from '../src/live/node/index.js';
import { LiveSite } from '../src/operations/index.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mod = (m: string) => import(m) as Promise<any>;
const fs = await mod('node:fs');
const os = await mod('node:os');
const path = await mod('node:path');
const http = await mod('node:http');
const read = (f: string): string => fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const SCENARIO = JSON.parse(read('examples/operations/forklift-dock.json'));
const OPS = JSON.parse(read('examples/operations/forklift-dock-operations.json'));
const TOKEN = 'an-invented-test-token-0123';

/** POST with Node's http, so that a body can be sent without its length. */
function post(url: string, body: string | string[], headers: Record<string, string> = {}, method = 'POST', end = true): Promise<{ status: number; json: { results?: unknown; error?: string } }> {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method, headers }, (res: { statusCode: number; on: (e: string, f: (c?: Uint8Array) => void) => void }) => {
      const chunks: Uint8Array[] = [];
      res.on('data', (c) => chunks.push(c!));
      res.on('end', () => {
        const text = new TextDecoder().decode(new Uint8Array(chunks.flatMap((c) => [...c])));
        resolve({ status: res.statusCode, json: text ? JSON.parse(text) : {} });
      });
    });
    // A connection closed before an answer: status 0.
    req.on('error', (e: Error & { code?: string }) => (e.code === 'ECONNRESET' || e.code === 'EPIPE' ? resolve({ status: 0, json: {} }) : reject(e)));
    for (const part of Array.isArray(body) ? body : [body]) req.write(part);
    if (end) req.end();
    else setTimeout(() => req.destroy(), 3000);
  });
}

describe('webhookReceiver', () => {
  let hook: WebhookReceiver | undefined;
  afterEach(async () => {
    await hook?.close();
    hook = undefined;
  });

  it('takes events with the token, and refuses without it, on another path or method, or too large', async () => {
    const live = new LiveSite(SCENARIO, OPS);
    let calls = 0;
    hook = await webhookReceiver({ token: TOKEN, onPayload: (t) => (calls++, live.feed(t)), onCsv: (t, n) => live.feedCsv(t, n), maxBytes: 2000, timeout: 2500 });
    expect(hook.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/events$/);
    const auth = { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' };
    const event = JSON.stringify({ source: 'yard', seq: 0, t: 1300, kind: 'truck.arrived', truck: 'R01' });

    expect((await post(hook.url, event, { 'content-type': 'application/json' })).status).toBe(401);
    expect((await post(hook.url, event, { ...auth, authorization: `Bearer ${TOKEN}x` })).status).toBe(401);
    expect((await post(hook.url, event, { ...auth, authorization: TOKEN })).status).toBe(401);
    expect(calls).toBe(0);
    expect(live.stats.messages).toBe(0);

    const ok = await post(hook.url, event, auth);
    expect(ok).toEqual({ status: 200, json: { results: ['applied'] } });
    expect(live.snapshot().trucks.find((t) => t.id === 'R01')!.status).toBe('waiting');
    expect((await post(hook.url, event, auth)).json.results).toEqual(['duplicate']);

    expect((await post(hook.url.replace('/events', '/other'), event, auth)).status).toBe(404);
    expect((await post(hook.url, '', auth, 'PUT')).status).toBe(405);
    expect((await post(hook.url, 'a,b', { ...auth, 'content-type': 'text/plain' })).status).toBe(415);
    // Too large, by its stated length or (sent in pieces without one) as it comes.
    const big = JSON.stringify(Array.from({ length: 40 }, (_, i) => ({ source: 'yard', seq: 10 + i, t: 1400, kind: 'shift.started', person: `P${i}` })));
    expect(big.length).toBeGreaterThan(2000);
    expect((await post(hook.url, big, { ...auth, 'content-length': String(big.length) })).status).toBe(413);
    expect((await post(hook.url, [big.slice(0, 1500), big.slice(1500)], { ...auth, 'transfer-encoding': 'chunked' })).status).toBe(413);
    // A stated length over the limit is refused before the body is waited for.
    const started = Date.now();
    expect((await post(hook.url, '[]', { ...auth, 'content-length': '100000' }, 'POST', false)).status).toBe(413);
    expect(Date.now() - started).toBeLessThan(1500);
    expect(calls).toBe(2);

    const csv = await post(hook.url, 'source,seq,t,kind,truck\nyard,5,1500,truck.arrived,R02\n', { ...auth, 'content-type': 'text/csv; charset=utf-8', 'x-file-name': 'gate.csv' });
    expect(csv).toEqual({ status: 200, json: { results: ['applied'] } });
    expect(hook.stats).toMatchObject({ accepted: 3, unauthorized: 3, notFound: 1, badMethod: 1, badType: 1, tooLarge: 3 });
  });

  it('checks its options, naming the problem', () => {
    const onPayload = () => null;
    expect(() => webhookReceiver({ onPayload } as never)).toThrow(/token must be a secret of at least 16 characters/);
    expect(() => webhookReceiver({ onPayload, token: 'short' })).toThrow(/at least 16/);
    expect(() => webhookReceiver({ onPayload, token: TOKEN, port: 70000 })).toThrow(/port must be a whole number from 0 to 65535/);
    expect(() => webhookReceiver({ onPayload, token: TOKEN, path: 'events' })).toThrow(/path must start with "\/"/);
    expect(() => webhookReceiver({ onPayload, token: TOKEN, maxBytes: 0 })).toThrow(/maxBytes must be a whole number/);
    expect(() => webhookReceiver({ onPayload, token: TOKEN, tokn: 'x' } as never)).toThrow(/unknown option "tokn"/);
    expect(() => webhookReceiver({ token: TOKEN } as never)).toThrow(/onPayload must be a function/);
  });
});

describe('dropFolderWatcher', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });
  const folder = (): string => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'of3d-drop-'));
    dirs.push(d);
    return d;
  };

  it('reads each new CSV file once, when it has stopped growing, in name order', () => {
    const dir = folder();
    const live = new LiveSite(SCENARIO, OPS);
    const seen: string[] = [];
    const w = dropFolderWatcher({ dir, every: 60000, onFile: (t, n) => (seen.push(n), live.feedCsv(t, n)) });
    try {
      fs.writeFileSync(path.join(dir, 'b.csv'), 'source,seq,t,kind,truck\nyard,1,1600,truck.arrived,R02\n');
      fs.writeFileSync(path.join(dir, 'a.csv'), 'source,seq,t,kind,truck\nyard,0,1300,truck.arrived,R01\n');
      fs.writeFileSync(path.join(dir, 'notes.txt'), 'not events');
      // First look: sizes noted. Second: both read, a before b.
      expect(w.poll()).toEqual([]);
      expect(w.poll()).toEqual(['a.csv', 'b.csv']);
      expect(live.stats.applied).toBe(2);
      // Never again, even if written once more.
      fs.appendFileSync(path.join(dir, 'a.csv'), 'yard,2,1700,truck.arrived,R03\n');
      expect(w.poll()).toEqual([]);
      expect(w.poll()).toEqual([]);
      // A file still being written waits until it stops growing.
      fs.writeFileSync(path.join(dir, 'c.csv'), 'source,seq,t,kind,truck\n');
      expect(w.poll()).toEqual([]);
      fs.appendFileSync(path.join(dir, 'c.csv'), 'yard,3,1800,truck.arrived,R04\n');
      expect(w.poll()).toEqual([]);
      expect(w.poll()).toEqual(['c.csv']);
      expect(seen).toEqual(['a.csv', 'b.csv', 'c.csv']);
      expect(live.stats).toMatchObject({ applied: 3, messages: 3 });
      expect(w.stats).toEqual({ read: 3, tooLarge: 0, errors: 0 });
    } finally {
      w.stop();
    }
  });

  it('skips files that are too large, counts errors, and without settle reads at once', () => {
    const dir = folder();
    const got: string[] = [];
    const w = dropFolderWatcher({ dir, every: 60000, maxBytes: 50, settle: false, onFile: (_, n) => void got.push(n) });
    try {
      fs.writeFileSync(path.join(dir, 'big.csv'), 'x'.repeat(51));
      fs.writeFileSync(path.join(dir, 'small.CSV'), 'x');
      expect(w.poll()).toEqual(['small.CSV']);
      expect(w.stats).toEqual({ read: 1, tooLarge: 1, errors: 0 });
      expect(w.lastError).toMatch(/big\.csv is 51 bytes, over the 50 taken/);
      fs.rmSync(dir, { recursive: true });
      expect(w.poll()).toEqual([]);
      expect(w.stats.errors).toBe(1);
    } finally {
      w.stop();
    }
    const throws = dropFolderWatcher({ dir: folder(), every: 60000, settle: false, onFile: () => {
      throw new Error('boom');
    } });
    fs.writeFileSync(path.join(dirs.at(-1)!, 'x.csv'), 'a');
    expect(throws.poll()).toEqual(['x.csv']);
    expect(throws.lastError).toMatch(/onFile threw on x\.csv: boom/);
    throws.stop();
    expect(() => dropFolderWatcher({ dir: '', onFile: () => null })).toThrow(/dir must be the folder/);
    expect(() => dropFolderWatcher({ dir: 'x', onFile: () => null, every: 10 })).toThrow(/every must be a whole number of ms from 50/);
    expect(() => dropFolderWatcher({ dir: 'x', onFile: () => null, match: '*.csv' } as never)).toThrow(/match must be a regular expression/);
  });
});
