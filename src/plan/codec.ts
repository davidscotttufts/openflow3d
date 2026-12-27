// A PlanTrack as bytes (or base64) and back, so a renderer can cache a recording instead of running it again.
// Layout: "OF3P", a version byte, three zero bytes, the header's length (u32), the header as JSON, then each typed
// array little-endian, every part starting on a multiple of 8 bytes.
import type { PlanNode, PlanStyle, PlanTrack } from './track.js';

const MAGIC = [0x4f, 0x46, 0x33, 0x50]; // "OF3P"
const VERSION = 1;

interface Header {
  name: string;
  seed: number;
  from: number;
  to: number;
  sampleEvery: number;
  K: number;
  E: number;
  N: number;
  styles: PlanStyle[];
  kinds: string[];
  trackIds: string[];
  trackLengths: number[];
  nodes: PlanNode[];
}

const littleEndian = (): void => {
  if (new Uint8Array(new Uint16Array([1]).buffer)[0] !== 1) throw new Error('PlanTrack bytes need a little-endian machine');
};
const pad8 = (n: number): number => (n + 7) & ~7;

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function toBase64(b: Uint8Array): string {
  let out = '';
  const parts: string[] = [];
  for (let i = 0; i < b.length; i += 3) {
    const n = (b[i]! << 16) | ((b[i + 1] ?? 0) << 8) | (b[i + 2] ?? 0);
    out += B64[n >> 18]! + B64[(n >> 12) & 63]! + (i + 1 < b.length ? B64[(n >> 6) & 63]! : '=') + (i + 2 < b.length ? B64[n & 63]! : '=');
    if (out.length >= 8192) parts.push(out), (out = '');
  }
  parts.push(out);
  return parts.join('');
}

function fromBase64(s: string): Uint8Array {
  const clean = s.replace(/[\s=]+/g, '');
  if (/[^A-Za-z0-9+/]/.test(clean)) throw new TypeError('decodePlanTrack: not base64');
  const look = new Uint8Array(128);
  for (let i = 0; i < 64; i++) look[B64.charCodeAt(i)] = i;
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let o = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const n = (look[clean.charCodeAt(i)]! << 18) | (look[clean.charCodeAt(i + 1)]! << 12) | ((look[clean.charCodeAt(i + 2)] ?? 0) << 6) | (look[clean.charCodeAt(i + 3)] ?? 0);
    out[o++] = n >> 16;
    if (i + 2 < clean.length) out[o++] = (n >> 8) & 255;
    if (i + 3 < clean.length) out[o++] = n & 255;
  }
  return out.subarray(0, o);
}

type Typed = Float64Array | Float32Array | Uint32Array | Uint16Array | Uint8Array;

/** The track as bytes; `{ base64: true }` gives the same bytes as base64 text. The same track always gives the same bytes. */
export function encodePlanTrack(track: PlanTrack): Uint8Array;
export function encodePlanTrack(track: PlanTrack, options: { base64: true }): string;
export function encodePlanTrack(track: PlanTrack, options: { base64?: boolean } = {}): Uint8Array | string {
  if (!track || track.planTrack !== 1) throw new TypeError('encodePlanTrack: track must be a PlanTrack (from recordPlan)');
  littleEndian();
  const K = track.times.length;
  const N = K ? track.states.length / K : 0;
  const header: Header = {
    name: track.name,
    seed: track.seed,
    from: track.from,
    to: track.to,
    sampleEvery: track.sampleEvery,
    K,
    E: track.ids.length,
    N,
    styles: track.styles,
    kinds: track.kinds,
    trackIds: track.trackIds,
    trackLengths: track.tracks.map((a) => a.length),
    nodes: track.nodes,
  };
  const json = new TextEncoder().encode(JSON.stringify(header));
  const arrays: Typed[] = [track.times, track.offsets, track.ids, track.xz, track.yaw, track.style, track.states, track.busy, track.done, ...track.tracks];
  let size = pad8(12 + json.length);
  for (const a of arrays) size += pad8(a.byteLength);
  const out = new Uint8Array(size);
  out.set(MAGIC, 0);
  out[4] = VERSION;
  new DataView(out.buffer).setUint32(8, json.length, true);
  out.set(json, 12);
  let at = pad8(12 + json.length);
  for (const a of arrays) {
    out.set(new Uint8Array(a.buffer, a.byteOffset, a.byteLength), at);
    at += pad8(a.byteLength);
  }
  return options.base64 ? toBase64(out) : out;
}

/** A PlanTrack from encodePlanTrack's bytes or base64. Throws on anything else. */
export function decodePlanTrack(data: Uint8Array | ArrayBuffer | string): PlanTrack {
  littleEndian();
  const bytes = typeof data === 'string' ? fromBase64(data) : data instanceof ArrayBuffer ? new Uint8Array(data) : data;
  if (!(bytes instanceof Uint8Array) || bytes.length < 12 || MAGIC.some((m, i) => bytes[i] !== m)) throw new TypeError('decodePlanTrack: not a PlanTrack (from encodePlanTrack)');
  if (bytes[4] !== VERSION) throw new TypeError(`decodePlanTrack: version ${bytes[4]} is not one this library reads (${VERSION})`);
  // Copy, so every array is aligned and owns its memory.
  const buf = bytes.slice().buffer;
  const len = new DataView(buf).getUint32(8, true);
  if (12 + len > bytes.length) throw new TypeError('decodePlanTrack: cut short');
  const h = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 12, len))) as Header;
  let at = pad8(12 + len);
  const take = <T extends Typed>(C: { new (b: ArrayBuffer, o: number, n: number): T; BYTES_PER_ELEMENT: number }, n: number): T => {
    if (!(Number.isInteger(n) && n >= 0) || at + n * C.BYTES_PER_ELEMENT > buf.byteLength) throw new TypeError('decodePlanTrack: cut short or damaged');
    const a = new C(buf, at, n);
    at += pad8(n * C.BYTES_PER_ELEMENT);
    return a;
  };
  const { K, E, N } = h;
  return {
    planTrack: 1,
    name: h.name,
    seed: h.seed,
    from: h.from,
    to: h.to,
    sampleEvery: h.sampleEvery,
    times: take(Float64Array, K),
    offsets: take(Uint32Array, K + 1),
    ids: take(Uint32Array, E),
    xz: take(Float32Array, 2 * E),
    yaw: take(Uint8Array, E),
    style: take(Uint16Array, E),
    states: take(Uint8Array, K * N),
    busy: take(Float32Array, K * N),
    done: take(Uint32Array, K),
    styles: h.styles,
    kinds: h.kinds,
    tracks: h.trackLengths.map((n) => take(Float32Array, n)),
    trackIds: h.trackIds,
    nodes: h.nodes,
  };
}
