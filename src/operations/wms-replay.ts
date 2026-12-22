// Recorded warehouse event feeds and their replay: try a LiveSite without the
// site's systems, and replay the same feed for the same state (docs/live-site.md).
import type { LiveSite, WmsRecord } from './live-site.js';
import { WMS_LIMITS } from './wms-events.js';

const RECORD_KEYS = ['at', 'topic', 'payload'];

/**
 * Read a recording: JSON lines, one `{ "at": seconds, "topic": "...", "payload": ... }`
 * per line, in the order received (`at` never falls), as `LiveSite.recording()`
 * writes it. A topic "csv:<name>" holds a CSV file as text. Blank lines and
 * lines starting with `#` are skipped. Throws naming the line of the first
 * problem. The payloads themselves are not checked here: bad ones are what
 * LiveSite counts.
 */
export function parseWmsRecording(text: string): WmsRecord[] {
  if (typeof text !== 'string') throw new Error('parseWmsRecording: give the recording as text (JSON lines)');
  const out: WmsRecord[] = [];
  const lines = text.split('\n');
  let last = -Infinity;
  for (let i = 0; i < lines.length; i++) {
    const line = (lines[i] as string).trim();
    if (!line || line.startsWith('#')) continue;
    const where = `parseWmsRecording: line ${i + 1}`;
    if (out.length >= WMS_LIMITS.recordingLines) throw new Error(`${where}: more than ${WMS_LIMITS.recordingLines} records`);
    const most = WMS_LIMITS.csvLength * 2 + 200;
    if (line.length > most) throw new Error(`${where}: ${line.length} characters is longer than a record may be (${most})`);
    let r: unknown;
    try {
      r = JSON.parse(line);
    } catch {
      throw new Error(`${where}: not JSON`);
    }
    if (!r || typeof r !== 'object' || Array.isArray(r)) throw new Error(`${where}: a record must be an object { at, topic, payload }`);
    const o = r as Record<string, unknown>;
    for (const k of Object.keys(o)) if (!RECORD_KEYS.includes(k)) throw new Error(`${where}: unknown key "${k.slice(0, 50)}" (a record takes at, topic, payload)`);
    if (!(typeof o.at === 'number' && Number.isFinite(o.at) && o.at >= 0)) throw new Error(`${where}: at must be seconds, 0 or more`);
    if (o.at < last) throw new Error(`${where}: at ${o.at} is before the line above (${last}); records are in the order received`);
    if (o.topic !== undefined && typeof o.topic !== 'string') throw new Error(`${where}: topic must be text`);
    if (!('payload' in o)) throw new Error(`${where}: no payload`);
    last = o.at;
    out.push(o.topic === undefined ? { at: o.at, payload: o.payload } : { at: o.at, topic: o.topic, payload: o.payload });
  }
  return out;
}

export interface WmsReplayOptions {
  /** Site time at which the recording starts. Default 0: a record's `at` is the site time it came. */
  start?: number;
  /** Records to leave out, for example to try a feed with an event lost. */
  skip?: (record: WmsRecord, index: number) => boolean;
}

/**
 * Plays a recording into a LiveSite: `to(t)` feeds each record whose `at`
 * (from `start`) is at `t` or before, in order, with the site's clock at that
 * `at`, then moves the clock on to `t`. Same site and recording: the same state, step by step or at once.
 */
export class WmsReplay {
  private next = 0;
  private readonly start: number;
  private readonly skip?: (record: WmsRecord, index: number) => boolean;

  constructor(
    readonly live: LiveSite,
    readonly records: readonly WmsRecord[],
    opts: WmsReplayOptions = {},
  ) {
    if (!live || typeof (live as Partial<LiveSite>).feed !== 'function' || typeof (live as Partial<LiveSite>).feedCsv !== 'function') throw new Error('WmsReplay: needs a LiveSite');
    if (!Array.isArray(records)) throw new Error('WmsReplay: records must be a list (see parseWmsRecording)');
    records.forEach((r, i) => {
      if (!r || typeof r !== 'object' || !(typeof r.at === 'number' && Number.isFinite(r.at) && r.at >= 0)) throw new Error(`WmsReplay: records[${i}].at must be seconds, 0 or more`);
      if (i > 0 && r.at < (records[i - 1] as WmsRecord).at) throw new Error(`WmsReplay: records[${i}].at is before records[${i - 1}].at; records are in the order received`);
    });
    if (!opts || typeof opts !== 'object') throw new Error('WmsReplay: options must be an object { start, skip }');
    for (const k of Object.keys(opts)) if (k !== 'start' && k !== 'skip') throw new Error(`WmsReplay: unknown option "${k}" (options: start, skip)`);
    if (opts.start !== undefined && !(typeof opts.start === 'number' && Number.isFinite(opts.start) && opts.start >= 0)) throw new Error(`WmsReplay: start must be a site time, 0 or more, got ${String(opts.start)}`);
    if (opts.skip !== undefined && typeof opts.skip !== 'function') throw new Error('WmsReplay: skip must be a function (record, index) => boolean');
    this.start = opts.start ?? 0;
    this.skip = opts.skip;
  }

  /** True once every record has been fed. */
  get done(): boolean {
    return this.next >= this.records.length;
  }

  /** Records fed so far. */
  get fed(): number {
    return this.next;
  }

  /** Site time of the last record. */
  get end(): number {
    const last = this.records[this.records.length - 1];
    return last ? this.start + last.at : this.start;
  }

  /** Feed every record due by `t`, each at its time, then move the site's clock on to `t`. Returns how many were fed. Going back does nothing: build a new LiveSite to start again. */
  to(t: number): number {
    if (!(typeof t === 'number' && Number.isFinite(t) && t >= 0)) throw new RangeError(`WmsReplay.to: t must be a site time, 0 or more, not ${String(t)}`);
    let n = 0;
    while (this.next < this.records.length) {
      const r = this.records[this.next] as WmsRecord;
      if (this.start + r.at > t + 1e-9) break;
      if (!this.skip?.(r, this.next)) {
        // At the time it came, as when it was recorded.
        this.live.tick(this.start + r.at);
        if (r.topic?.startsWith('csv:')) this.live.feedCsv(r.payload as string, r.topic.slice(4));
        else this.live.feed(r.payload, r.topic);
      }
      this.next++;
      n++;
    }
    this.live.tick(t);
    return n;
  }
}
