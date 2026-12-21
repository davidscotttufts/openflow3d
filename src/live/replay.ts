// Recorded controller streams and their replay: try LiveConveyor without a
// plant, and replay the same stream into the same model for the same result.
import type { LiveConveyor } from './conveyor.js';
import { CONTROLLER_LIMITS } from './messages.js';

/** One received payload: when it arrived (seconds from the start of the recording), on what topic, and what it was. */
export interface ControllerRecord {
  at: number;
  topic?: string;
  payload: unknown;
}

const RECORD_KEYS = ['at', 'topic', 'payload'];

/**
 * Read a recording: JSON lines, one `{ "at": seconds, "topic": "...", "payload": ... }`
 * per line, in the order received (`at` never falls). Blank lines and lines
 * starting with `#` are skipped. Throws naming the line of the first problem.
 * The payloads themselves are not checked here: bad ones are what LiveConveyor
 * counts.
 */
export function parseControllerRecording(text: string): ControllerRecord[] {
  if (typeof text !== 'string') throw new Error('parseControllerRecording: give the recording as text (JSON lines)');
  const out: ControllerRecord[] = [];
  const lines = text.split('\n');
  let last = -Infinity;
  for (let i = 0; i < lines.length; i++) {
    const line = (lines[i] as string).trim();
    if (!line || line.startsWith('#')) continue;
    const where = `recording line ${i + 1}`;
    if (out.length >= CONTROLLER_LIMITS.recordingLines) throw new Error(`${where}: more than ${CONTROLLER_LIMITS.recordingLines} records`);
    if (line.length > CONTROLLER_LIMITS.textLength + 200) throw new Error(`${where}: ${line.length} characters is longer than a record may be (${CONTROLLER_LIMITS.textLength + 200})`);
    let r: unknown;
    try {
      r = JSON.parse(line);
    } catch {
      throw new Error(`${where}: not JSON`);
    }
    if (!r || typeof r !== 'object' || Array.isArray(r)) throw new Error(`${where}: a record must be an object { at, topic, payload }`);
    const o = r as Record<string, unknown>;
    for (const k of Object.keys(o)) if (!RECORD_KEYS.includes(k)) throw new Error(`${where}: unknown key "${k}" (a record takes at, topic, payload)`);
    if (!(typeof o.at === 'number' && Number.isFinite(o.at) && o.at >= 0)) throw new Error(`${where}: at must be seconds from the start, 0 or more`);
    if (o.at < last) throw new Error(`${where}: at ${o.at} is before the line above (${last}); records are in the order received`);
    if (o.topic !== undefined && typeof o.topic !== 'string') throw new Error(`${where}: topic must be text`);
    if (!('payload' in o)) throw new Error(`${where}: no payload`);
    last = o.at;
    out.push(o.topic === undefined ? { at: o.at, payload: o.payload } : { at: o.at, topic: o.topic, payload: o.payload });
  }
  return out;
}

export interface ControllerReplayOptions {
  /** Simulation time at which the recording starts. Default: the simulation's time now. */
  start?: number;
  /** Records to leave out, for example to try a stream with a message lost. */
  skip?: (record: ControllerRecord, index: number) => boolean;
}

/**
 * Plays a recording into a LiveConveyor as the simulation runs: each record is
 * fed when the simulation reaches its `at` (from `start`), at the step it
 * falls in. Same scenario, seed and recording: same result, in a browser view
 * or headless.
 */
export class ControllerReplay {
  readonly id: string;
  private next = 0;
  private readonly start: number;
  private readonly skip?: (record: ControllerRecord, index: number) => boolean;

  constructor(
    readonly live: LiveConveyor,
    readonly records: readonly ControllerRecord[],
    opts: ControllerReplayOptions = {},
  ) {
    if (!live || typeof (live as Partial<LiveConveyor>).feed !== 'function') throw new Error('ControllerReplay: needs a LiveConveyor');
    if (!Array.isArray(records)) throw new Error('ControllerReplay: records must be a list (see parseControllerRecording)');
    records.forEach((r, i) => {
      if (!r || typeof r !== 'object' || !(typeof r.at === 'number' && Number.isFinite(r.at) && r.at >= 0)) throw new Error(`ControllerReplay: records[${i}].at must be seconds, 0 or more`);
      if (i > 0 && r.at < (records[i - 1] as ControllerRecord).at) throw new Error(`ControllerReplay: records[${i}].at is before records[${i - 1}].at; records are in the order received`);
    });
    if (!opts || typeof opts !== 'object') throw new Error('ControllerReplay: options must be an object { start, skip }');
    for (const k of Object.keys(opts)) if (k !== 'start' && k !== 'skip') throw new Error(`ControllerReplay: unknown option "${k}" (options: start, skip)`);
    if (opts.start !== undefined && !(typeof opts.start === 'number' && Number.isFinite(opts.start) && opts.start >= 0)) throw new Error(`ControllerReplay: start must be a simulation time, 0 or more, got ${String(opts.start)}`);
    if (opts.skip !== undefined && typeof opts.skip !== 'function') throw new Error('ControllerReplay: skip must be a function (record, index) => boolean');
    this.start = opts.start ?? live.sim.time;
    this.skip = opts.skip;
    this.id = `${live.id}:replay`;
    live.sim.add(this);
    this.pump();
  }

  /** True once every record has been fed. */
  get done(): boolean {
    return this.next >= this.records.length;
  }

  /** Records fed so far. */
  get fed(): number {
    return this.next;
  }

  /** Simulation time of the last record. */
  get end(): number {
    const last = this.records[this.records.length - 1];
    return last ? this.start + last.at : this.start;
  }

  /** Feed every record due by the simulation's time now. Returns how many were fed. Called each step. */
  pump(): number {
    const now = this.live.sim.time + 1e-9;
    let n = 0;
    while (this.next < this.records.length) {
      const r = this.records[this.next] as ControllerRecord;
      if (this.start + r.at > now) break;
      if (!this.skip?.(r, this.next)) this.live.feed(r.payload);
      this.next++;
      n++;
    }
    return n;
  }

  step(): void {
    this.pump();
  }
}
