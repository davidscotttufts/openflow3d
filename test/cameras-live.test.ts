// openflow3d/cameras live sources (stage D) in Node, against a local test
// server (node:http on 127.0.0.1): the MJPEG parser (boundaries, caps,
// malformed streams), MJPEG over HTTP with the recorded twin as PNG frames,
// WHEP against a fake endpoint (SDP exchange, token, errors), HLS, recorded
// files, the host's own source, and the stale-frame watchdog.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Simulation } from '../src/core/index.js';
import { buildScenario } from '../src/scenario/build.js';
import { type CameraSource, type CameraSourceState, MjpegError, MjpegParser, fileSource, hlsSource, hostSource, mjpegSource, multipartBoundary, whepSource } from '../src/cameras/index.js';
import { cameraSiteScenario } from '../examples/cameras/site.js';
import { recordedCamera, recordedCamerasFile, renderCameraFrame } from '../examples/cameras/recording.js';
import { decodePng, encodePng } from './helpers/png.js';
import { ANSWER_SDP, type CameraServer, startCameraServer } from './helpers/camera-server.js';
import { FakePeer, FakeVideo, ManualTimers } from './helpers/fake-media.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const { inspect } = (await import(/* @vite-ignore */ 'node:util' as string)) as any;

let server: CameraServer;
let frames: Uint8Array[];
beforeAll(async () => {
  server = await startCameraServer();
  // The recorded twin: four frames, 160 × 90.
  const sim = new Simulation({ seed: 7 });
  buildScenario(sim, cameraSiteScenario());
  const file = recordedCamerasFile();
  const { pose, lens } = recordedCamera(file);
  frames = [];
  for (let k = 0; k < 4; k++) {
    sim.advanceTo(2 + k * 0.5);
    frames.push(encodePng(renderCameraFrame(sim, file, pose, lens, 160, 90, { seed: k }), 160, 90));
  }
});
afterAll(() => server.close());

const decoded: { width: number; height: number }[] = [];
const decode = async (bytes: Uint8Array, type: string) => {
  expect(type).toBe('image/png');
  const img = decodePng(bytes);
  decoded.push(img);
  return { image: img as unknown as CanvasImageSource, width: img.width, height: img.height };
};

/** Wait until `f()` is true (real time), or fail after `ms`. */
async function until(f: () => boolean, ms = 3000, what = 'condition') {
  const end = Date.now() + ms;
  while (!f()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}
const states = (s: CameraSource) => {
  const seen: CameraSourceState[] = [];
  s.on('state', (st) => seen.push(st));
  return seen;
};
const ascii = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));
const join = (...parts: (string | Uint8Array)[]) => {
  const bs = parts.map((p) => (typeof p === 'string' ? ascii(p) : p));
  const out = new Uint8Array(bs.reduce((n, b) => n + b.length, 0));
  let o = 0;
  for (const b of bs) {
    out.set(b, o);
    o += b.length;
  }
  return out;
};

describe('the MJPEG parser', () => {
  const pic = (n: number) => Uint8Array.from({ length: n }, (_, i) => (i * 37 + n) & 255);

  it('reads the boundary from the Content-Type', () => {
    expect(multipartBoundary('multipart/x-mixed-replace; boundary=frame')).toBe('frame');
    expect(multipartBoundary('multipart/x-mixed-replace;boundary="my frame"; charset=x')).toBe('my frame');
    expect(multipartBoundary('MULTIPART/x-mixed-replace; BOUNDARY=--abc')).toBe('--abc');
    expect(multipartBoundary('multipart/x-mixed-replace')).toBeNull();
    expect(multipartBoundary('image/jpeg; boundary=x')).toBeNull();
    expect(multipartBoundary(null)).toBeNull();
  });

  it('splits pictures with and without Content-Length, whatever the chunks, and stops at the closing boundary', () => {
    const a = pic(300);
    const b = pic(1000);
    const c = pic(17);
    const stream = join('preamble to skip\r\n', '--fr\r\nContent-Type: image/jpeg\r\nContent-Length: 300\r\n\r\n', a, '\r\n--fr\r\nContent-Type: image/png\r\n\r\n', b, '\r\n--fr\nContent-Type: image/jpeg\n\n', c, '\n--fr--\r\nafter');
    for (const size of [1, 7, 64, stream.length]) {
      const p = new MjpegParser('fr');
      const out = [];
      for (let i = 0; i < stream.length; i += size) out.push(...p.push(stream.subarray(i, i + size)));
      expect(out.map((x) => x.type)).toEqual(['image/jpeg', 'image/png', 'image/jpeg']);
      expect(out.map((x) => [...x.bytes])).toEqual([[...a], [...b], [...c]]);
      expect(p.done).toBe(true);
      expect(p.push(ascii('--fr\r\n'))).toEqual([]);
    }
  });

  it('takes a boundary that already has its dashes, sent bare; skips parts that are not pictures', () => {
    const p = new MjpegParser('--cam');
    const out = p.push(join('--cam\r\nContent-Type: text/plain\r\n\r\nhello\r\n--cam\r\nContent-Length: 3\r\n\r\n', pic(3), '\r\n--cam\r\n'));
    expect(out).toHaveLength(1);
    expect(out[0]!.type).toBe('image/jpeg');
    expect(p.skipped).toBe(1);
  });

  it('caps a picture, its headers and the preamble, and says what is malformed', () => {
    const bad = (s: Uint8Array, caps = {}, boundary = 'fr') => () => new MjpegParser(boundary, caps).push(s);
    expect(bad(join('--fr\r\nContent-Length: 5000\r\n\r\n'), { maxPartBytes: 4096 })).toThrow(/5000 bytes is over the cap of 4096/);
    expect(bad(join('--fr\r\n\r\n', pic(6000)), { maxPartBytes: 4096 })).toThrow(/over the cap of 4096/);
    expect(bad(join('--fr\r\nX-Long: ', 'a'.repeat(10000)), { maxHeaderBytes: 8192 })).toThrow(/headers are longer than 8192/);
    expect(bad(new Uint8Array(70 * 1024))).toThrow(MjpegError);
    expect(bad(new Uint8Array(70 * 1024))).toThrow(/no multipart boundary found/);
    expect(bad(join('--fr\r\nnot a header\r\n\r\n'))).toThrow(/not "Name: value"/);
    expect(bad(join('--fr\r\nContent-Length: 12abc\r\n\r\n'))).toThrow(/Content-Length is not a whole number/);
    expect(bad(join('--frX'))).not.toThrow();
    expect(bad(join('--fr junk\r\n'))).toThrow(/does not end with a line break/);
    expect(() => new MjpegParser('')).toThrow(/boundary must be/);
    expect(() => new MjpegParser('a\r\nb')).toThrow(/boundary must be/);
    expect(() => new MjpegParser('x', { maxPartBytes: 0 })).toThrow(/maxPartBytes must be a whole number/);
  });
});

describe('MJPEG over HTTP: the recorded twin from the test server', () => {
  it('connects, shows frames, and lets go when stopped', async () => {
    server.stream('live', { frames, fps: 20 });
    const s = mjpegSource({ url: `${server.url}/stream/live`, decode, fetch, staleMs: 500 });
    const seen = states(s);
    expect(s.state).toBe('idle');
    await s.start();
    await until(() => s.state === 'live', 3000, 'live');
    await until(() => (s.frame()?.seq ?? 0) >= 3, 3000, 'frames');
    const f = s.frame()!;
    expect([f.width, f.height]).toEqual([160, 90]);
    expect(f.wallTime).toBeGreaterThan(Date.parse('2026-01-01'));
    expect(s.currentTime).toBeGreaterThanOrEqual(0);
    expect(s.recorded).toBe(false);
    s.stop();
    expect(s.state).toBe('idle');
    expect(s.frame()).toBeNull();
    expect(seen.slice(0, 2)).toEqual(['connecting', 'live']);
  });

  it('keeps to maxFps, dropping the pictures between', async () => {
    server.stream('fast', { frames, fps: 40, lengths: false });
    const s = mjpegSource({ url: `${server.url}/stream/fast`, decode, fetch, maxFps: 5 });
    let n = 0;
    s.on('frame', () => n++);
    await s.start();
    await new Promise((r) => setTimeout(r, 1000));
    s.stop();
    expect(n).toBeGreaterThanOrEqual(3);
    expect(n).toBeLessThanOrEqual(7);
    expect(s.dropped).toBeGreaterThan(15);
  });

  it('says it has stalled when frames stop, and is live again when they come back', async () => {
    server.stream('stall', { frames, fps: 20, stallAfter: 3 });
    const s = mjpegSource({ url: `${server.url}/stream/stall`, decode, fetch, staleMs: 250 });
    await s.start();
    await until(() => s.state === 'stalled', 3000, 'stalled');
    expect(s.message).toMatch(/no new frame for \d/);
    server.resume('stall');
    await until(() => s.state === 'live', 3000, 'live again');
    s.stop();
  });

  it('ends with the stream, and fails with a reason on errors', async () => {
    server.stream('short', { frames, fps: 30, endAfter: 2 });
    const end = mjpegSource({ url: `${server.url}/stream/short`, decode, fetch });
    await end.start();
    await until(() => end.state === 'ended', 3000, 'ended');
    expect(end.message).toBe('the camera closed the stream');
    const fails: [string, RegExp][] = [
      [`${server.url}/status/500`, /the camera answered HTTP 500/],
      [`${server.url}/status/401`, /refused the request \(HTTP 401\)/],
      [`${server.url}/plain/x`, /not an MJPEG stream \(Content-Type "text\/html"/],
      [`${server.url}/garbage/x`, /the stream is malformed: no multipart boundary found/],
      ['http://127.0.0.1:1/nothing', /could not reach the camera/],
    ];
    for (const [url, why] of fails) {
      const s = mjpegSource({ url, decode, fetch });
      await s.start();
      await until(() => s.state === 'failed', 3000, `failed for ${url}`);
      expect(s.message).toMatch(why);
    }
    server.stream('big', { frames, fps: 20 });
    const big = mjpegSource({ url: `${server.url}/stream/big`, decode, fetch, maxPixels: 160 * 89 });
    await big.start();
    await until(() => big.state === 'failed', 3000, 'cap');
    expect(big.message).toMatch(/160 × 90 is over the cap of 14240 pixels/);
    const cap = mjpegSource({ url: `${server.url}/stream/big`, decode, fetch, maxPartBytes: 100 });
    await cap.start();
    await until(() => cap.state === 'failed', 3000, 'bytes cap');
    expect(cap.message).toMatch(/malformed: a picture of \d+ bytes is over the cap of 100/);
  });

  it("sends the host's headers, and keeps them out of the source object", async () => {
    server.stream('auth', { frames, fps: 20 });
    const s = mjpegSource({ url: `${server.url}/stream/auth`, decode, fetch, headers: () => ({ Authorization: 'Bearer host-secret-1' }) });
    await s.start();
    await until(() => s.state === 'live');
    s.stop();
    expect(server.log.filter((r) => r.path === '/stream/auth').at(-1)!.headers.authorization).toBe('Bearer host-secret-1');
    expect(JSON.stringify(s)).not.toContain('host-secret-1');
    expect(() => mjpegSource({ url: '' })).toThrow(/url must be/);
    expect(() => mjpegSource({ url: 'x', maxFps: 0 })).toThrow(/maxFps must be/);
    expect(() => mjpegSource({ url: 'x', staleMs: 1 })).toThrow(/staleMs must be/);
    expect(() => mjpegSource({ url: 'x', decode: 3 as never })).toThrow(/decode must be a function/);
  });
});

describe('WHEP against a fake endpoint', () => {
  const make = (name: string, extra: Partial<Parameters<typeof whepSource>[0]> = {}) => {
    const video = new FakeVideo();
    const s = whepSource({ url: `${server.url}/whep/${name}`, video: video as never, fetch, RTCPeerConnection: FakePeer as never, staleMs: 300, ...extra });
    return { s, video };
  };

  it('posts a receive-only offer with the token, applies the answer, plays the track, and ends the session on stop', async () => {
    server.whep('ok', { token: 'tok-7' });
    let asked = 0;
    const { s, video } = make('ok', { token: () => (asked++, 'tok-7') });
    const seen = states(s);
    await s.start();
    const pc = FakePeer.last!;
    expect(pc.transceivers).toEqual([{ kind: 'video', init: { direction: 'recvonly' } }]);
    const post = server.log.filter((r) => r.path === '/whep/ok' && r.method === 'POST').at(-1)!;
    expect(post.headers['content-type']).toBe('application/sdp');
    expect(post.headers.authorization).toBe('Bearer tok-7');
    expect(post.body).toBe(pc.local!.sdp);
    expect(pc.remote).toEqual({ type: 'answer', sdp: ANSWER_SDP });
    expect(s.state).toBe('connecting');
    // The gateway's track arrives; the video's frames make it live.
    const stream = { id: 'remote' };
    pc.track(stream);
    expect(video.srcObject).toBe(stream);
    expect(video.plays).toBe(1);
    video.frameAt(0.04);
    await until(() => s.state === 'live', 2000, 'live');
    expect(s.frame()!.image).toBe(video);
    // No new frame: stalled.
    await until(() => s.state === 'stalled', 2000, 'stalled');
    video.frameAt(0.5);
    await until(() => s.state === 'live', 2000, 'live again');
    s.stop();
    expect(pc.closed).toBe(true);
    expect(video.srcObject).toBeNull();
    await until(() => server.log.some((r) => r.method === 'DELETE' && r.path === '/whep/ok/session/1'), 2000, 'DELETE');
    expect(server.log.find((r) => r.method === 'DELETE')!.headers.authorization).toBe('Bearer tok-7');
    expect(seen).toEqual(['connecting', 'live', 'stalled', 'live', 'idle']);
    // A new start asks the host for the token again.
    await s.start();
    expect(asked).toBe(2);
    s.stop();
  });

  it('says why it failed: token, missing, busy, not SDP, no answer, unreachable, connection lost', async () => {
    server.whep('locked', { token: 'right' });
    server.whep('busy', { status: 503 });
    server.whep('nosdp', { status: 201, body: 'hello' });
    server.whep('slow', { hang: true });
    const cases: [string, Partial<Parameters<typeof whepSource>[0]>, RegExp][] = [
      ['locked', { token: 'wrong-tok-99' }, /refused the token \(HTTP 401\)/],
      ['missing', {}, /no such stream \(HTTP 404\)/],
      ['busy', {}, /busy \(HTTP 503\); try again later/],
      ['nosdp', {}, /did not answer with an SDP description/],
      ['slow', { timeoutMs: 300 }, /no answer from the gateway within 0.3 s/],
    ];
    for (const [name, extra, why] of cases) {
      const { s } = make(name, extra);
      await s.start();
      expect(s.state, name).toBe('failed');
      expect(s.message).toMatch(why);
      expect(s.message).not.toContain('wrong-tok-99');
    }
    const far = whepSource({ url: 'http://127.0.0.1:1/whep', video: new FakeVideo() as never, fetch, RTCPeerConnection: FakePeer as never });
    await far.start();
    expect(far.message).toMatch(/could not reach the gateway/);
    server.whep('drop', {});
    const { s } = make('drop');
    await s.start();
    FakePeer.last!.setConnection('failed');
    expect(s.state).toBe('failed');
    expect(s.message).toMatch(/WebRTC connection failed/);
  });

  it('ends the gateway session when it is stopped while the offer is in flight', async () => {
    const calls: { method: string; url: string; auth?: string }[] = [];
    let answer!: (r: Response) => void;
    const slowFetch = ((url: string, init: RequestInit) => {
      const auth = (init.headers as Record<string, string> | undefined)?.Authorization;
      calls.push({ method: init.method ?? 'GET', url, auth });
      if (init.method === 'POST') return new Promise<Response>((r) => (answer = r));
      return Promise.resolve(new Response(null, { status: 200 }));
    }) as typeof fetch;
    const s = whepSource({ url: 'https://gw.test/cam/whep', token: 'tok-3', video: new FakeVideo() as never, fetch: slowFetch, RTCPeerConnection: FakePeer as never });
    const started = s.start();
    await until(() => calls.length === 1, 2000, 'POST');
    s.stop(); // the viewer leaves the camera before the gateway answers
    answer(new Response(ANSWER_SDP, { status: 201, headers: { location: '/cam/session/42' } }));
    await started;
    await until(() => calls.length === 2, 2000, 'DELETE');
    expect(calls).toEqual([
      { method: 'POST', url: 'https://gw.test/cam/whep', auth: 'Bearer tok-3' },
      { method: 'DELETE', url: 'https://gw.test/cam/session/42', auth: 'Bearer tok-3' },
    ]);
    expect(s.state).toBe('idle');
    expect(FakePeer.last!.remote).toBeNull();
  });

  it('never keeps the token where it can be seen, and checks its options', () => {
    const { s } = make('ok', { token: 'tok-hidden-42' });
    expect(JSON.stringify(s)).not.toContain('tok-hidden-42');
    expect(inspect(s, { depth: 5 })).not.toContain('tok-hidden-42');
    expect(Object.values(s as object).join(' ')).not.toContain('tok-hidden-42');
    expect(() => whepSource({ url: 'ftp://x' })).toThrow(/url must be the gateway's WHEP address/);
    expect(() => whepSource({ url: '/whep', token: 5 as never })).toThrow(/token must be a string/);
    expect(() => whepSource({ url: '/whep', timeoutMs: 5 })).toThrow(/timeoutMs must be/);
    expect(() => whepSource({ url: '/whep', video: {} as never })).toThrow(/video must be a <video> element/);
  });
});

describe('HLS, recordings and the host source', () => {
  it('plays HLS only where the browser does, else says to use the host source', async () => {
    const no = new FakeVideo();
    const a = hlsSource({ url: '/cam.m3u8', video: no as never });
    await a.start();
    expect(a.state).toBe('failed');
    expect(a.message).toMatch(/can't play HLS by itself: give the camera your own player through hostSource/);
    const yes = new FakeVideo();
    yes.canPlay = 'maybe';
    const b = hlsSource({ url: '/cam.m3u8', video: yes as never, staleMs: 300 });
    await b.start();
    expect(yes.src).toBe('/cam.m3u8');
    yes.frameAt(1.5);
    await until(() => b.state === 'live', 2000);
    b.stop();
    expect(yes.src).toBe('');
  });

  it('a recording knows when each frame was taken, follows the twin, and a pause is not a stall', async () => {
    const v = new FakeVideo();
    const t = new ManualTimers();
    const s = fileSource({ url: '/rec.mp4', start: '2026-12-01T08:00:00Z', video: v as never, timers: t, staleMs: 500 });
    expect(s.recorded).toBe(true);
    expect(s.wallTimeAt(2.5)).toBe(Date.parse('2026-12-01T08:00:02.5Z'));
    await s.start();
    v.frameAt(0.2);
    t.advance(200);
    expect(s.state).toBe('live');
    expect(s.frame()!.wallTime).toBe(Date.parse('2026-12-01T08:00:00.2Z'));
    v.duration = 60;
    s.follow(12, 2, true);
    expect(v.currentTime).toBe(12);
    expect(v.playbackRate).toBe(2);
    s.follow(12.1, 2, false);
    expect(v.currentTime).toBe(12); // within a quarter second: left alone
    expect(v.paused).toBe(true);
    t.advance(5000);
    expect(s.state).toBe('live');
    s.follow(99, 1, true);
    expect(v.currentTime).toBe(60);
    v.emit('ended');
    expect(s.state).toBe('ended');
    expect(s.message).toBe('the recording ended');
    await s.start();
    v.error = { code: 4 };
    v.emit('error');
    expect(s.message).toMatch(/cannot play this video/);
    expect(() => fileSource({ url: '/x', start: 'soon' })).toThrow(/start must be ms since 1970 or an ISO 8601 date/);
  });

  it("the host's own source: frames pushed, a failure said, and the stale-frame watchdog", async () => {
    const t = new ManualTimers();
    let connected = 0;
    const s = hostSource({ timers: t, staleMs: 2000, connect: () => void connected++ });
    await s.start();
    expect(connected).toBe(1);
    expect(s.state).toBe('connecting');
    t.advance(2300);
    expect(s.state).toBe('stalled');
    expect(s.message).toBe('no picture yet');
    s.push({} as CanvasImageSource, { width: 320, height: 180 });
    expect(s.state).toBe('live');
    t.advance(1900);
    expect(s.state).toBe('live');
    t.advance(300);
    expect(s.state).toBe('stalled');
    expect(s.message).toMatch(/no new frame for 2\.\d s/);
    s.push({} as CanvasImageSource, { width: 320, height: 180, wallTime: 5 });
    expect(s.frame()!.wallTime).toBe(5);
    s.hostFailed('the video system signed us out');
    expect(s.state).toBe('failed');
    expect(s.message).toBe('the video system signed us out');
    s.push({} as CanvasImageSource, { width: 1, height: 1 });
    expect(s.frame()).toBeNull();
    expect(() => s.on('nope' as never, () => {})).toThrow(/unknown event "nope"/);
    expect(() => hostSource({ connect: 1 as never })).toThrow(/connect must be a function/);
  });
});
