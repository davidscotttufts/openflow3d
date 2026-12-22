// WebRTC through WHEP (WebRTC-HTTP egress protocol): the lowest delay, and
// the best choice for live video. The browser's own RTCPeerConnection does
// all of the media work: this file only makes the receive-only offer, POSTs
// it to the gateway's WHEP address (with the host's token as a Bearer
// header), applies the answer, and DELETEs the session when it stops. ICE
// candidates are gathered before the offer is sent (no trickle), which every
// WHEP server accepts.
import { type CameraSource, type VideoSourceOptions, VideoSource } from './live-source.js';

/** Options of `whepSource`. */
export interface WhepSourceOptions extends VideoSourceOptions {
  /** The gateway's WHEP address for this camera. */
  url: string;
  /** The host's token, sent as `Authorization: Bearer <token>`. A function is asked again on each start. Never stored in the cameras file. */
  token?: string | (() => string | Promise<string>);
  /** STUN and TURN servers, as RTCPeerConnection takes them. Default none (the gateway is on the same network). */
  iceServers?: RTCIceServer[];
  /** Milliseconds to wait for ICE gathering, then for the gateway's answer. Default 10000. */
  timeoutMs?: number;
  /** Default: the page's fetch. */
  fetch?: typeof fetch;
  /** Default: the page's RTCPeerConnection. */
  RTCPeerConnection?: typeof RTCPeerConnection;
}

class WhepSource extends VideoSource {
  readonly type = 'whep' as const;
  private pc: RTCPeerConnection | null = null;
  private resource: string | null = null;
  readonly #token: WhepSourceOptions['token'];
  #auth: string | null = null;

  private readonly opts: WhepSourceOptions;

  constructor(opts: WhepSourceOptions) {
    super('whepSource', opts);
    const W = 'whepSource';
    if (typeof opts.url !== 'string' || !/^(https?:\/\/|\/)/i.test(opts.url)) throw new TypeError(`${W}: url must be the gateway's WHEP address (http, https or a path on this site)`);
    if (opts.token !== undefined && typeof opts.token !== 'string' && typeof opts.token !== 'function') throw new TypeError(`${W}: token must be a string or a function that returns one`);
    if (opts.timeoutMs !== undefined && !(typeof opts.timeoutMs === 'number' && opts.timeoutMs >= 100 && opts.timeoutMs <= 120000)) throw new RangeError(`${W}: timeoutMs must be from 100 to 120000, got ${String(opts.timeoutMs)}`);
    if (opts.iceServers !== undefined && !Array.isArray(opts.iceServers)) throw new TypeError(`${W}: iceServers must be a list`);
    // The token lives only in private fields, so it never shows in a log or a copy of the object.
    this.#token = opts.token;
    this.opts = { ...opts, token: undefined };
  }

  protected async open(gen: number): Promise<void> {
    const o = this.opts;
    const Peer = o.RTCPeerConnection ?? (globalThis as { RTCPeerConnection?: typeof RTCPeerConnection }).RTCPeerConnection;
    const f = o.fetch ?? globalThis.fetch;
    if (typeof Peer !== 'function') throw new Error('this browser has no WebRTC (RTCPeerConnection)');
    if (typeof f !== 'function') throw new Error('this page has no fetch');
    const timeout = o.timeoutMs ?? 10000;
    const v = this.element();
    const pc = new Peer({ iceServers: o.iceServers ?? [] });
    this.pc = pc;
    pc.addTransceiver('video', { direction: 'recvonly' });
    pc.ontrack = (e: RTCTrackEvent) => {
      if (gen !== this.generation) return;
      (v as { srcObject: MediaStream | null }).srcObject = e.streams[0] ?? new MediaStream([e.track]);
      void this.play(v).catch((err: Error) => this.fail(err.message));
    };
    pc.onconnectionstatechange = () => {
      if (gen !== this.generation) return;
      const s = pc.connectionState;
      if (s === 'failed') this.fail('the WebRTC connection failed (check that the gateway is reachable from this network)');
      else if (s === 'closed') this.end('the gateway closed the connection');
    };
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await gathered(pc, Math.min(timeout, 3000));
    if (gen !== this.generation) return;
    const token = typeof this.#token === 'function' ? await this.#token() : this.#token;
    if (token !== undefined && (typeof token !== 'string' || /[\r\n]/.test(token))) throw new Error('the host gave a token that is not one line of text');
    const auth = token ? `Bearer ${token}` : null;
    this.#auth = auth;
    const headers: Record<string, string> = { 'Content-Type': 'application/sdp', Accept: 'application/sdp' };
    if (auth) headers.Authorization = auth;
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), timeout);
    let res: Response;
    try {
      res = await f(o.url, { method: 'POST', headers, body: pc.localDescription?.sdp ?? offer.sdp ?? '', signal: abort.signal });
    } catch (e) {
      throw new Error(abort.signal.aborted ? `no answer from the gateway within ${timeout / 1000} s` : `could not reach the gateway: ${(e as Error)?.message ?? e}`);
    } finally {
      clearTimeout(timer);
    }
    const loc = res.status === 201 || res.status === 200 ? res.headers.get('location') : null;
    const session = loc ? new URL(loc, absolute(o.url)).href : null;
    if (gen !== this.generation) {
      // Stopped while the offer was in flight: the gateway made a session
      // anyway, so end it now (close() ran before there was one to end).
      if (session) this.endSession(session, auth);
      return;
    }
    if (res.status !== 201 && res.status !== 200) throw new Error(whepStatus(res.status));
    this.resource = session;
    const answer = await res.text();
    if (!/^v=0/.test(answer.trimStart())) throw new Error('the gateway did not answer with an SDP description');
    if (gen !== this.generation) return;
    await pc.setRemoteDescription({ type: 'answer', sdp: answer });
  }

  protected close(): void {
    const pc = this.pc;
    this.pc = null;
    if (pc) {
      pc.ontrack = null;
      pc.onconnectionstatechange = null;
      pc.close();
    }
    this.closeVideo();
    const res = this.resource;
    this.resource = null;
    if (res) this.endSession(res, this.#auth);
  }

  /** End a session on the gateway (best effort). */
  private endSession(url: string, auth: string | null): void {
    const f = this.opts.fetch ?? globalThis.fetch;
    const headers: Record<string, string> = {};
    if (auth) headers.Authorization = auth;
    void Promise.resolve()
      .then(() => f(url, { method: 'DELETE', headers }))
      .catch(() => {});
  }
}

const absolute = (url: string) => (/^https?:/i.test(url) ? url : new URL(url, typeof location !== 'undefined' ? location.href : 'http://localhost/').href);

function whepStatus(status: number): string {
  if (status === 401 || status === 403) return `the gateway refused the token (HTTP ${status})`;
  if (status === 404) return 'the gateway has no such stream (HTTP 404)';
  if (status === 409 || status === 429 || status === 503) return `the gateway is busy (HTTP ${status}); try again later`;
  if (status === 415 || status === 406) return `the gateway did not take the offer (HTTP ${status})`;
  return `the gateway answered HTTP ${status}`;
}

/** Wait for ICE gathering to finish, or `ms` (then send what has been gathered). */
function gathered(pc: RTCPeerConnection, ms: number): Promise<void> {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((resolve) => {
    const t = setTimeout(done, ms);
    function done() {
      clearTimeout(t);
      pc.removeEventListener?.('icegatheringstatechange', check);
      resolve();
    }
    function check() {
      if (pc.iceGatheringState === 'complete') done();
    }
    pc.addEventListener?.('icegatheringstatechange', check);
  });
}

/**
 * Live video over WebRTC from a gateway's WHEP address: the lowest delay.
 * Most plant cameras speak RTSP, which browsers can't play: put a small
 * RTSP-to-WebRTC gateway next to the cameras (see docs/cameras.md, Live
 * video).
 */
export function whepSource(opts: WhepSourceOptions): CameraSource {
  if (!opts || typeof opts !== 'object') throw new TypeError('whepSource: options must be { url, token? }');
  return new WhepSource(opts);
}
