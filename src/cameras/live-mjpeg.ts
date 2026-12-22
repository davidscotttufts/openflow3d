// MJPEG over HTTP: what many simple cameras serve. The response is a
// multipart stream (Content-Type multipart/x-mixed-replace; boundary=…) of
// pictures, each with its own headers. The parser here takes the bytes as
// they come, with caps on a part's size, its headers and the bytes held, and
// says plainly what is wrong with a malformed stream. Each picture is turned
// into an ImageBitmap by the browser (createImageBitmap), at most `maxFps`
// a second; pictures in between are dropped.
import { type CameraSource, type SourceOptions, SourceBase } from './live-source.js';

/** One picture of a multipart stream: its Content-Type and bytes. */
export interface MjpegPart {
  type: string;
  bytes: Uint8Array;
}

/** A multipart stream that breaks the rules or a cap. */
export class MjpegError extends Error {
  override readonly name = 'MjpegError';
}

/** Caps of the parser. */
export interface MjpegCaps {
  /** Largest picture, bytes. Default 8 MiB. */
  maxPartBytes?: number;
  /** Largest header block of a part, bytes. Default 8 KiB. */
  maxHeaderBytes?: number;
  /** Bytes before the first boundary that are skipped (a preamble) before giving up. Default 64 KiB. */
  maxPreambleBytes?: number;
}

const CRLF2 = [13, 10, 13, 10];
const LF2 = [10, 10];

function indexOf(hay: Uint8Array, needle: ArrayLike<number>, from: number): number {
  const n = needle.length;
  const first = needle[0]!;
  outer: for (let i = Math.max(0, from); i <= hay.length - n; i++) {
    if (hay[i] !== first) continue;
    for (let k = 1; k < n; k++) if (hay[i + k] !== needle[k]) continue outer;
    return i;
  }
  return -1;
}

const ascii = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0) & 255);
const text = (b: Uint8Array) => String.fromCharCode(...b);

/** The boundary named by a multipart Content-Type, or null. */
export function multipartBoundary(contentType: string | null | undefined): string | null {
  if (!contentType || !/^\s*multipart\//i.test(contentType)) return null;
  const m = /;\s*boundary\s*=\s*("([^"]+)"|[^;\s]+)/i.exec(contentType);
  return m ? (m[2] ?? m[1]!) : null;
}

/** Splits a multipart byte stream into pictures as the bytes arrive (see the top of this file). */
export class MjpegParser {
  private buf = new Uint8Array(0);
  private readonly delims: Uint8Array[];
  private delim: Uint8Array | null = null;
  private part: { type: string; length: number | null } | null = null;
  private scanFrom = 0;
  private readonly maxPart: number;
  private readonly maxHeader: number;
  private readonly maxPreamble: number;
  private finished = false;
  /** Parts skipped because they were not pictures. */
  skipped = 0;

  constructor(boundary: string, caps: MjpegCaps = {}) {
    if (typeof boundary !== 'string' || !boundary || boundary.length > 200 || /[\r\n]/.test(boundary)) throw new MjpegError('the multipart boundary must be 1 to 200 characters on one line');
    const cap = (v: number | undefined, d: number, what: string) => {
      if (v === undefined) return d;
      if (!(Number.isInteger(v) && v > 0)) throw new RangeError(`MjpegParser: ${what} must be a whole number of bytes above 0, got ${String(v)}`);
      return v;
    };
    this.maxPart = cap(caps.maxPartBytes, 8 * 1024 * 1024, 'maxPartBytes');
    this.maxHeader = cap(caps.maxHeaderBytes, 8 * 1024, 'maxHeaderBytes');
    this.maxPreamble = cap(caps.maxPreambleBytes, 64 * 1024, 'maxPreambleBytes');
    // Standard: "--" + boundary. Some cameras put the dashes in the boundary itself and send it bare.
    this.delims = [ascii(`--${boundary}`)];
    if (boundary.startsWith('--')) this.delims.push(ascii(boundary));
  }

  /** True after the closing boundary ("--boundary--"). */
  get done(): boolean {
    return this.finished;
  }

  /** Feed bytes; returns the pictures completed by them. Throws an `MjpegError` on a malformed stream or a broken cap. */
  push(chunk: Uint8Array): MjpegPart[] {
    if (this.finished) return [];
    const joined = new Uint8Array(this.buf.length + chunk.length);
    joined.set(this.buf);
    joined.set(chunk, this.buf.length);
    this.buf = joined;
    const out: MjpegPart[] = [];
    for (;;) {
      if (!this.part) {
        // Looking for a boundary line, then the part's headers.
        let at = -1;
        let d: Uint8Array | null = this.delim;
        if (d) at = indexOf(this.buf, d, 0);
        else
          for (const c of this.delims) {
            const i = indexOf(this.buf, c, 0);
            if (i >= 0 && (at < 0 || i < at)) {
              at = i;
              d = c;
            }
          }
        if (at < 0) {
          if (this.buf.length > (this.delim ? this.maxHeader : this.maxPreamble) + 256) throw new MjpegError(this.delim ? 'no boundary after a picture: the stream is malformed' : 'no multipart boundary found at the start of the stream');
          return out;
        }
        const afterDelim = at + d!.length;
        if (this.buf.length < afterDelim + 2) return out;
        if (this.buf[afterDelim] === 45 && this.buf[afterDelim + 1] === 45) {
          this.finished = true;
          this.buf = new Uint8Array(0);
          return out;
        }
        this.delim = d;
        let hs = afterDelim;
        while (hs < this.buf.length && (this.buf[hs] === 32 || this.buf[hs] === 9)) hs++;
        if (hs >= this.buf.length) return out;
        if (this.buf[hs] === 13) hs++;
        if (hs >= this.buf.length) return out;
        if (this.buf[hs] !== 10) throw new MjpegError('the boundary line does not end with a line break');
        hs++;
        let end = indexOf(this.buf, CRLF2, hs);
        let endLen = 4;
        const lf = indexOf(this.buf, LF2, hs);
        if (lf >= 0 && (end < 0 || lf < end)) {
          end = lf;
          endLen = 2;
        }
        // A part with no headers at all starts straight after the boundary line.
        if (this.buf[hs] === 13 && this.buf[hs + 1] === 10) {
          end = hs - 2;
          endLen = 4;
        }
        if (end < 0) {
          if (this.buf.length - hs > this.maxHeader) throw new MjpegError(`a part's headers are longer than ${this.maxHeader} bytes`);
          return out;
        }
        if (end - hs > this.maxHeader) throw new MjpegError(`a part's headers are longer than ${this.maxHeader} bytes`);
        const headers = end > hs ? text(this.buf.subarray(hs, end)) : '';
        let type = '';
        let length: number | null = null;
        for (const line of headers.split(/\r?\n/)) {
          if (!line.trim()) continue;
          const c = line.indexOf(':');
          if (c <= 0) throw new MjpegError(`a part header is not "Name: value": ${JSON.stringify(line.slice(0, 60))}`);
          const name = line.slice(0, c).trim().toLowerCase();
          const value = line.slice(c + 1).trim();
          if (name === 'content-type') type = value.toLowerCase();
          else if (name === 'content-length') {
            if (!/^\d+$/.test(value)) throw new MjpegError(`a part's Content-Length is not a whole number: ${JSON.stringify(value.slice(0, 30))}`);
            length = Number(value);
            if (length > this.maxPart) throw new MjpegError(`a picture of ${length} bytes is over the cap of ${this.maxPart}`);
          }
        }
        this.part = { type, length };
        this.buf = this.buf.slice(end + endLen);
        this.scanFrom = 0;
      }
      // The part's body.
      const p = this.part;
      let body: Uint8Array;
      if (p.length !== null) {
        if (this.buf.length < p.length) return out;
        body = this.buf.slice(0, p.length);
        this.buf = this.buf.slice(p.length);
      } else {
        const i = indexOf(this.buf, this.delim!, this.scanFrom);
        if (i < 0) {
          if (this.buf.length > this.maxPart + this.delim!.length + 4) throw new MjpegError(`a picture is over the cap of ${this.maxPart} bytes (or its boundary is missing)`);
          this.scanFrom = Math.max(0, this.buf.length - this.delim!.length);
          return out;
        }
        let e = i;
        if (e > 0 && this.buf[e - 1] === 10) e--;
        if (e > 0 && this.buf[e - 1] === 13) e--;
        if (e > this.maxPart) throw new MjpegError(`a picture of ${e} bytes is over the cap of ${this.maxPart}`);
        body = this.buf.slice(0, e);
        this.buf = this.buf.slice(i);
      }
      this.part = null;
      if (p.type && !p.type.startsWith('image/')) this.skipped++;
      else out.push({ type: p.type || 'image/jpeg', bytes: body });
    }
  }
}

/** Options of `mjpegSource`. */
export interface MjpegSourceOptions extends SourceOptions, MjpegCaps {
  url: string;
  /** Headers for the request, from the host (for example a token). Never stored in the cameras file. */
  headers?: () => Record<string, string> | Promise<Record<string, string>>;
  /** The boundary when the server's Content-Type doesn't say (a file served as a plain download). */
  boundary?: string;
  /** Most pictures decoded a second; the rest are dropped. Default 15. */
  maxFps?: number;
  /** Largest picture, width × height pixels. Default 3840 × 2160. */
  maxPixels?: number;
  /** Start again when the stream ends (a recording played round). Default false. */
  loop?: boolean;
  /** Recorded, not live (a recorded test stream). Default false. */
  recorded?: boolean;
  /** Turn a picture's bytes into something a canvas draws. Default: the browser's createImageBitmap. */
  decode?: (bytes: Uint8Array, type: string) => Promise<{ image: CanvasImageSource; width: number; height: number; close?: () => void }>;
  /** Default: the page's fetch. */
  fetch?: typeof fetch;
}

const defaultDecode = async (bytes: Uint8Array, type: string) => {
  if (typeof createImageBitmap !== 'function') throw new Error('this page cannot decode pictures (no createImageBitmap): pass decode');
  const b = await createImageBitmap(new Blob([bytes as BlobPart], { type }));
  return { image: b as CanvasImageSource, width: b.width, height: b.height, close: () => b.close() };
};

class MjpegSource extends SourceBase {
  readonly type = 'mjpeg' as const;
  override readonly recorded: boolean;
  private abort: AbortController | null = null;
  private closeLatest: (() => void) | null = null;
  private lastDecode = -Infinity;
  private decoding = false;
  private t0 = 0;
  /** Pictures dropped by the rate cap or while one was decoding. */
  dropped = 0;

  constructor(private readonly opts: MjpegSourceOptions) {
    super('mjpegSource', opts);
    const W = 'mjpegSource';
    if (typeof opts.url !== 'string' || !opts.url) throw new TypeError(`${W}: url must be the stream's address`);
    if (opts.maxFps !== undefined && !(typeof opts.maxFps === 'number' && opts.maxFps > 0 && opts.maxFps <= 120)) throw new RangeError(`${W}: maxFps must be from above 0 to 120, got ${String(opts.maxFps)}`);
    if (opts.maxPixels !== undefined && !(Number.isInteger(opts.maxPixels) && opts.maxPixels > 0)) throw new RangeError(`${W}: maxPixels must be a whole number above 0`);
    for (const k of ['headers', 'decode', 'fetch'] as const) if (opts[k] !== undefined && typeof opts[k] !== 'function') throw new TypeError(`${W}: ${k} must be a function`);
    // Checks the caps now, so a bad option fails here and not on start.
    new MjpegParser(opts.boundary ?? 'x', opts);
    this.recorded = opts.recorded === true;
  }

  protected async open(gen: number): Promise<void> {
    const o = this.opts;
    const f = o.fetch ?? globalThis.fetch;
    if (typeof f !== 'function') throw new Error('this page has no fetch');
    this.abort = new AbortController();
    const headers = (await o.headers?.()) ?? {};
    let res: Response;
    try {
      res = await f(o.url, { headers, signal: this.abort.signal, cache: 'no-store' });
    } catch (e) {
      if (gen !== this.generation) return;
      throw new Error(`could not reach the camera: ${(e as Error)?.message ?? e}`);
    }
    if (gen !== this.generation) return;
    if (!res.ok) throw new Error(res.status === 401 || res.status === 403 ? `the camera refused the request (HTTP ${res.status}): check the host's sign-in` : `the camera answered HTTP ${res.status}`);
    const boundary = multipartBoundary(res.headers.get('content-type')) ?? o.boundary;
    if (!boundary) throw new Error(`not an MJPEG stream (Content-Type ${JSON.stringify(res.headers.get('content-type') ?? 'none')}, and no boundary option)`);
    if (!res.body) throw new Error('the response has no body to read');
    const parser = new MjpegParser(boundary, o);
    const reader = res.body.getReader();
    this.t0 = this.timers.wall();
    void this.pump(reader, parser, gen);
  }

  private async pump(reader: ReadableStreamDefaultReader<Uint8Array>, parser: MjpegParser, gen: number): Promise<void> {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (gen !== this.generation) return void reader.cancel().catch(() => {});
        if (done) break;
        for (const part of parser.push(value)) this.take(part, gen);
        if (parser.done) break;
      }
    } catch (e) {
      if (gen !== this.generation) return;
      return this.fail(e instanceof MjpegError ? `the stream is malformed: ${e.message}` : `the stream broke off: ${(e as Error)?.message ?? e}`);
    }
    if (gen !== this.generation) return;
    if (this.opts.loop) void this.start();
    else this.end(this.recorded ? 'the recording ended' : 'the camera closed the stream');
  }

  private take(part: MjpegPart, gen: number): void {
    const now = this.timers.now();
    const minGap = 1000 / (this.opts.maxFps ?? 15);
    if (this.decoding || now - this.lastDecode < minGap - 1) {
      this.dropped++;
      return;
    }
    this.lastDecode = now;
    this.decoding = true;
    const wall = this.timers.wall();
    (this.opts.decode ?? defaultDecode)(part.bytes, part.type)
      .then((pic) => {
        this.decoding = false;
        if (gen !== this.generation) return pic.close?.();
        const max = this.opts.maxPixels ?? 3840 * 2160;
        if (pic.width * pic.height > max) {
          pic.close?.();
          return this.fail(`a picture of ${pic.width} × ${pic.height} is over the cap of ${max} pixels`);
        }
        this.closeLatest?.();
        this.closeLatest = pic.close ?? null;
        this.noteFrame({ image: pic.image, width: pic.width, height: pic.height, wallTime: wall, mediaTime: (wall - this.t0) / 1000 });
      })
      .catch((e: unknown) => {
        this.decoding = false;
        if (gen === this.generation) this.fail(`a picture could not be decoded: ${(e as Error)?.message ?? e}`);
      });
  }

  protected close(): void {
    this.abort?.abort();
    this.abort = null;
    this.closeLatest?.();
    this.closeLatest = null;
  }
}

/**
 * MJPEG over HTTP (a multipart stream of pictures), for simple cameras and
 * the recorded test stream. The pictures are decoded by the browser.
 */
export function mjpegSource(opts: MjpegSourceOptions): CameraSource & { readonly dropped: number } {
  if (!opts || typeof opts !== 'object') throw new TypeError('mjpegSource: options must be { url }');
  return new MjpegSource(opts);
}
