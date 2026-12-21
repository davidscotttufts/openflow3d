import { describe, expect, it } from 'vitest';
import { SHARE_LIMITS, parseShareMessage } from '../src/share/protocol.js';
import { broadcastChannelTransport, callbackTransport, relayTransport } from '../src/share/transports.js';

const S = 'c'.repeat(64);
const base = { share: 1, from: 'p1', scene: S };
const look = { view: 'orbit', camera: { position: [1, 2, 3], target: [0, 0, 0] }, selected: null, rider: null, heat: null, labels: false };

describe('parseShareMessage', () => {
  const good = [
    { ...base, type: 'hello', name: 'Ana', color: '#00ff00' },
    { ...base, type: 'presence', name: 'Ana', color: '#00ff00', following: true, view: 'walk', target: [1, 2, 3] },
    { ...base, type: 'bye' },
    { ...base, type: 'refuse', to: 'p2' },
    { ...base, type: 'ping', to: 'p2', t0: 1.5 },
    { ...base, type: 'pong', to: 'p2', t0: 1.5, t1: 9 },
    { ...base, type: 'clock', v: 3, by: 'p1', time: 12.5, playing: true, speed: 4, now: 123 },
    { ...base, type: 'command', op: 'seek', value: 10 },
    { ...base, type: 'command', op: 'play' },
    { ...base, type: 'room', v: 1, by: 'p1', mode: 'present', presenter: 'p1', locked: false },
    { ...base, type: 'room', v: 1, by: 'p1', mode: 'present', presenter: 'p1', locked: true },
    { ...base, type: 'room', v: 2, by: 'p1', mode: 'free', presenter: null, locked: false },
    { ...base, type: 'look', summon: false, ...look },
    { ...base, type: 'look', summon: true, ...look, view: 'plan', camera: { position: [0, 9, 0], target: [0, 0, 0], zoom: 3 }, selected: 4, rider: 'crew/1', heat: 'utilisation', labels: true },
  ];
  it('accepts every message type, as text or as an object', () => {
    for (const m of good) {
      expect(parseShareMessage(JSON.stringify(m))).toEqual({ ok: true, message: m });
      expect(parseShareMessage(m)).toEqual({ ok: true, message: m });
    }
  });

  const bad: [unknown, RegExp][] = [
    [null, /must be an object/],
    [[], /must be an object/],
    [{ ...base, share: 2, type: 'bye' }, /share must be 1/],
    [{ ...base, type: 'nope' }, /type must be one of/],
    [{ ...base, type: 'toString' }, /type must be one of/],
    [{ ...base, type: 'bye', from: 'a b' }, /from must be a peer id/],
    [{ ...base, type: 'bye', from: 'x'.repeat(33) }, /from must be a peer id/],
    [{ ...base, type: 'bye', scene: 'C'.repeat(64) }, /scene must be a scenario digest/],
    [{ ...base, type: 'bye', extra: 1 }, /unknown key "extra"/],
    [{ ...base, type: 'hello', name: 'A' }, /hello message needs color/],
    [{ ...base, type: 'hello', name: '', color: '#000000' }, /name must be a name of 1 to 40/],
    [{ ...base, type: 'hello', name: 'x'.repeat(41), color: '#000000' }, /name must be a name of 1 to 40/],
    [{ ...base, type: 'hello', name: 'a\u0007', color: '#000000' }, /without control characters/],
    [{ ...base, type: 'hello', name: 'A', color: 'red' }, /color must be a colour/],
    [{ ...base, type: 'presence', name: 'A', color: '#000000', following: 1, view: 'orbit', target: null }, /following must be true or false/],
    [{ ...base, type: 'presence', name: 'A', color: '#000000', following: true, view: 'fly', target: null }, /view must be one of/],
    [{ ...base, type: 'presence', name: 'A', color: '#000000', following: true, view: 'orbit', target: [1, 2] }, /target must be \[x, y, z\]/],
    [{ ...base, type: 'presence', name: 'A', color: '#000000', following: true, view: 'orbit', target: [1, 2, 2e6] }, /target must be \[x, y, z\]/],
    [{ ...base, type: 'ping', to: 'p2', t0: '1' }, /t0 must be a finite number/],
    [{ ...base, type: 'clock', v: 1.5, by: 'p1', time: 0, playing: true, speed: 1, now: 0 }, /v must be a whole number/],
    [{ ...base, type: 'clock', v: 1, by: 'p1', time: -1, playing: true, speed: 1, now: 0 }, /time must be a finite number from 0/],
    [{ ...base, type: 'clock', v: 1, by: 'p1', time: 1e10, playing: true, speed: 1, now: 0 }, /time must be a finite number from 0 to 1000000000/],
    [{ ...base, type: 'clock', v: 1, by: 'p1', time: 0, playing: true, speed: 1e6, now: 0 }, /speed must be/],
    [{ ...base, type: 'command', op: 'seek' }, /value must be a finite number/],
    [{ ...base, type: 'command', op: 'play', value: 3 }, /command play takes no value/],
    [{ ...base, type: 'command', op: 'stop' }, /op must be one of/],
    [{ ...base, type: 'room', v: 1, by: 'p1', mode: 'present', presenter: null, locked: false }, /present mode needs a presenter/],
    [{ ...base, type: 'room', v: 1, by: 'p1', mode: 'present', presenter: 'p1' }, /room message needs locked/],
    [{ ...base, type: 'room', v: 1, by: 'p1', mode: 'present', presenter: 'p1', locked: 'yes' }, /locked must be true or false/],
    [{ ...base, type: 'room', v: 1, by: 'p1', mode: 'free', presenter: null, locked: true }, /only be locked in present mode/],
    [{ ...base, type: 'look', summon: false, ...look, camera: { position: [0, 0, 0], target: [0, 0, 0], fov: 50 } }, /camera has an unknown key "fov"/],
    [{ ...base, type: 'look', summon: false, ...look, camera: { position: [0, 0, 0], target: [0, 0, 0], zoom: 0 } }, /camera.zoom must be/],
    [{ ...base, type: 'look', summon: false, ...look, camera: [] }, /camera must be null or/],
    [{ ...base, type: 'look', summon: false, ...look, selected: -1 }, /selected must be a whole number/],
    [{ ...base, type: 'look', summon: false, ...look, rider: '' }, /rider must be null or an id/],
    [{ ...base, type: 'look', summon: false, ...look, view: 'walk' }, /view must be one of orbit, plan, ride/],
  ];
  it.each(bad.map(([m, re], i) => [i, m, re] as const))('refuses bad message %i, naming the problem', (_i, m, re) => {
    const r = parseShareMessage(m);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.reason).toBe('invalid');
      expect(r.error).toMatch(re);
    }
  });

  it('refuses __proto__ keys (as JSON.parse makes them, an own key), text that is not JSON, and objects JSON cannot write', () => {
    const r = parseShareMessage(`{"share":1,"type":"bye","from":"p","scene":"${S}","__proto__":{"polluted":1}}`);
    expect(r).toMatchObject({ ok: false, reason: 'invalid', error: expect.stringMatching(/unknown key "__proto__"/) });
    expect(({} as { polluted?: number }).polluted).toBeUndefined();
    expect(parseShareMessage('{')).toMatchObject({ ok: false, reason: 'invalid', error: 'message is not JSON' });
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(parseShareMessage(cyclic)).toMatchObject({ ok: false, reason: 'invalid' });
    expect(parseShareMessage({ big: 1n })).toMatchObject({ ok: false, reason: 'invalid' });
    expect(parseShareMessage(undefined)).toMatchObject({ ok: false, reason: 'invalid' });
  });

  it('measures size in UTF-8 bytes, before parsing', () => {
    expect(SHARE_LIMITS.maxMessageBytes).toBe(4096);
    // 1365 three-byte characters are 4095 bytes, over the limit once the rest of the message is added.
    const wide = { ...base, type: 'hello', name: '€'.repeat(30), color: '#000000' };
    expect(parseShareMessage(JSON.stringify(wide)).ok).toBe(true);
    const padded = JSON.stringify(wide) + ' '.repeat(4096 - JSON.stringify(wide).length - 60 + 1); // whitespace is valid JSON
    expect(new TextEncoder().encode(padded).length).toBeGreaterThan(4096);
    expect(padded.length).toBeLessThan(4096);
    expect(parseShareMessage(padded)).toMatchObject({ ok: false, reason: 'oversized' });
    expect(parseShareMessage('x'.repeat(10_000_000))).toMatchObject({ ok: false, reason: 'oversized' });
    expect(parseShareMessage({ ...wide, name: 'x'.repeat(5000) })).toMatchObject({ ok: false, reason: 'oversized' });
    expect(parseShareMessage(JSON.stringify({ ...base, type: 'bye' }), { maxMessageBytes: 20 })).toMatchObject({ ok: false, reason: 'oversized' });
  });

  it('the largest valid message (a look with a long rider) is about 1.2 KB, as the limit check says', async () => {
    const n = -1.2345678901234567e-7;
    const v = [n, n, n];
    const big = { ...base, from: 'x'.repeat(32), type: 'look', summon: false, view: 'orbit', camera: { position: v, target: v, zoom: 1.2345678901234567e-7 }, selected: Number.MAX_SAFE_INTEGER, heat: 'utilisation', labels: false, rider: '\u0001'.repeat(128) };
    const text = JSON.stringify(big);
    const bytes = new TextEncoder().encode(text).length;
    expect(bytes).toBeGreaterThan(1100);
    expect(bytes).toBeLessThanOrEqual(1300);
    expect(parseShareMessage(text, { maxMessageBytes: 1300 }).ok).toBe(true);
    expect(parseShareMessage(text, { maxMessageBytes: 512 })).toMatchObject({ ok: false, reason: 'oversized' });
    const { checkShareLimits } = await import('../src/share/protocol.js');
    expect(() => checkShareLimits('x', { maxMessageBytes: 100 })).toThrow(/at least 512 \(and at least 1300 to take every valid message: a look with a long rider can be about 1.2 KB\)/);
  });
});

describe('transports', () => {
  it('callbackTransport passes text both ways and stops at close', () => {
    const out: string[] = [];
    let closed = 0;
    const t = callbackTransport((x) => out.push(x), () => closed++);
    const got: string[] = [];
    const off = t.onMessage((x) => got.push(x));
    t.send('a');
    t.receive('b');
    t.receive(5 as never); // not text: ignored
    off();
    t.receive('c');
    t.onMessage((x) => got.push(`2:${x}`));
    t.close();
    t.close();
    t.send('d');
    t.receive('e');
    expect(out).toEqual(['a']);
    expect(got).toEqual(['b']);
    expect(closed).toBe(1);
    expect(() => callbackTransport(5 as never)).toThrow(/send must be a function/);
  });

  it('broadcastChannelTransport links transports of one room only, text only', async () => {
    const a = broadcastChannelTransport('room-1');
    const b = broadcastChannelTransport('room-1');
    const c = broadcastChannelTransport('room-2');
    const got: string[] = [];
    b.onMessage((x) => got.push(`b:${x}`));
    c.onMessage((x) => got.push(`c:${x}`));
    a.send('hi');
    const raw = new BroadcastChannel('openflow3d-share:room-1');
    raw.postMessage({ not: 'text' });
    await new Promise((r) => setTimeout(r, 50));
    expect(got).toEqual(['b:hi']);
    for (const t of [a, b, c]) t.close();
    raw.close();
    expect(() => broadcastChannelTransport('bad room')).toThrow(/room must be 1 to 64 letters/);
  });

  it('relayTransport checks its options', () => {
    expect(() => relayTransport({ url: 'ftp://x', room: 'r' })).toThrow(/url must be an http or https address/);
    expect(() => relayTransport({ url: 'not a url', room: 'r' })).toThrow(/url must be/);
    expect(() => relayTransport({ url: 'http://x', room: '../r' })).toThrow(/room must be/);
    expect(() => relayTransport({ url: 'http://x', room: 'r', retryMs: 0 })).toThrow(/retryMs/);
  });
});
