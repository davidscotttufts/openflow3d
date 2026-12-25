// Turns values read from a controller into controller messages
// (docs/live-conveyor.md): with the bridge's source, a rising sequence number
// and a timestamp, only when a point's message changes, plus an optional
// heartbeat that re-sends everything. Shared by the Modbus and OPC UA bridges.
// No Node modules here.
import { CONTROLLER_LIMITS, type ControllerMessage, checkControllerMessage } from '../messages.js';
import { type BridgeMap, type BridgePoint, type RawValue, pointValue } from './bridge-map.js';

/** A value the bridge could not turn into a message, and why. The newest 100 are kept. */
export interface BridgeProblem {
  /** When (Unix seconds, from the bridge's clock). */
  t: number;
  /** The point's tag, node or counter, when it is about one. */
  point?: string;
  reason: string;
}

/** Counts kept by every bridge. */
export interface BridgeEmitterStats {
  /** Controller messages sent (changes and heartbeats). */
  messages: number;
  /** Of those, re-sent by the heartbeat. */
  heartbeats: number;
  /** Values read that made the same message as last time, so nothing was sent. */
  unchanged: number;
  /** Values that could not be turned into a message (see `problems`). */
  problems: number;
}

export interface BridgeEmitterOptions {
  /** Called with each controller message. An error it throws is counted as a problem, not passed on. */
  onMessage: (message: ControllerMessage) => void;
  /** The clock, Unix seconds. Default the system clock. */
  now?: () => number;
  /** The first sequence number. Default 0. */
  seqStart?: number;
}

const KEEP_PROBLEMS = 100;

/** The point's tag, node or counter, for messages and problems. */
export const pointName = (p: BridgePoint): string => p.tag ?? p.node ?? p.counter ?? p.analog ?? '?';

/**
 * Makes controller messages from point values. `offer(i, value, reason)`
 * sends a message for point `i` if it differs from the last one sent for it;
 * `tick()` re-sends every point's last message once `heartbeat` seconds have
 * passed since the last heartbeat; `forget()` makes the next value of every
 * point go out (after a reconnect, when the receiver may have missed changes).
 */
export class BridgeEmitter {
  readonly source: string;
  readonly problems: BridgeProblem[] = [];
  private seq: number;
  private readonly last = new Map<number, { key: string; body: Record<string, unknown> }>();
  private readonly counts: BridgeEmitterStats = { messages: 0, heartbeats: 0, unchanged: 0, problems: 0 };
  private readonly now: () => number;
  private readonly onMessage: (m: ControllerMessage) => void;
  private readonly heartbeat: number;
  private lastBeat: number;

  constructor(
    readonly map: BridgeMap,
    opts: BridgeEmitterOptions,
  ) {
    if (!opts || typeof opts.onMessage !== 'function') throw new Error('BridgeEmitter: onMessage must be a function (message) => void');
    if (opts.now !== undefined && typeof opts.now !== 'function') throw new Error('BridgeEmitter: now must be a function returning Unix seconds');
    if (opts.seqStart !== undefined && !(Number.isSafeInteger(opts.seqStart) && opts.seqStart >= 0)) throw new Error(`BridgeEmitter: seqStart must be a whole number, 0 or more, got ${String(opts.seqStart)}`);
    this.source = map.source;
    this.seq = opts.seqStart ?? 0;
    this.now = opts.now ?? (() => Date.now() / 1000);
    this.onMessage = opts.onMessage;
    this.heartbeat = map.heartbeat ?? 0;
    this.lastBeat = this.now();
  }

  get stats(): BridgeEmitterStats {
    return { ...this.counts };
  }

  /** The next sequence number. */
  get nextSeq(): number {
    return this.seq;
  }

  /** The last message sent for point `i`, without its envelope. */
  lastOf(i: number): Record<string, unknown> | undefined {
    return this.last.get(i)?.body;
  }

  problem(reason: string, point?: BridgePoint): void {
    this.counts.problems++;
    const p: BridgeProblem = { t: this.now(), reason };
    if (point) p.point = pointName(point);
    this.problems.push(p);
    if (this.problems.length > KEEP_PROBLEMS) this.problems.splice(0, this.problems.length - KEEP_PROBLEMS);
  }

  /**
   * A value for point `i` (and its reason, when it has one). Sends a message
   * if it differs from the last one for that point. `t` is when it was
   * measured (Unix seconds), default now. Returns what it did.
   */
  offer(i: number, raw: RawValue, reasonRaw?: RawValue, t?: number): 'sent' | 'same' | 'problem' {
    const p = this.map.points[i];
    if (!p) throw new Error(`BridgeEmitter.offer: no point ${i}`);
    const body = this.body(p, raw, reasonRaw);
    if (typeof body === 'string') {
      this.problem(body, p);
      return 'problem';
    }
    const key = JSON.stringify(body);
    if (this.last.get(i)?.key === key) {
      this.counts.unchanged++;
      return 'same';
    }
    if (!this.send(body, t, p)) return 'problem';
    this.last.set(i, { key, body });
    return 'sent';
  }

  /** Re-send every point's last message if a heartbeat is due. Returns how many were sent. */
  tick(): number {
    if (this.heartbeat <= 0) return 0;
    const now = this.now();
    if (now - this.lastBeat < this.heartbeat) return 0;
    this.lastBeat = now;
    let n = 0;
    for (const [i, { body }] of [...this.last.entries()].sort((a, b) => a[0] - b[0]))
      if (this.send(body, now, this.map.points[i] as BridgePoint)) {
        this.counts.heartbeats++;
        n++;
      }
    return n;
  }

  /** Forget what was sent, so each point's next value goes out whether or not it changed. */
  forget(i?: number): void {
    if (i === undefined) this.last.clear();
    else this.last.delete(i);
  }

  private send(body: Record<string, unknown>, t: number | undefined, p: BridgePoint): boolean {
    const time = t !== undefined && Number.isFinite(t) ? t : this.now();
    const msg = { source: this.source, seq: this.seq, t: Math.round(time * 1000) / 1000, ...body } as unknown as ControllerMessage;
    // Never send what LiveConveyor would refuse: a reason text too long, say.
    const bad = checkControllerMessage(msg);
    if (bad) {
      this.problem(`the message would be refused: ${bad}`, p);
      return false;
    }
    this.seq++;
    this.counts.messages++;
    try {
      this.onMessage(msg);
    } catch (e) {
      this.problem(`onMessage threw: ${e instanceof Error ? e.message : String(e)}`, p);
    }
    return true;
  }

  /** The message for a point's value, without the envelope; a string is why there is none. */
  private body(p: BridgePoint, raw: RawValue, reasonRaw?: RawValue): Record<string, unknown> | string {
    const v = pointValue(p, raw);
    if (typeof v === 'object') return v.problem;
    const address = p.tag !== undefined ? { tag: p.tag } : p.node !== undefined ? { node: p.node } : p.analog !== undefined ? { analog: p.analog } : { counter: p.counter };
    // An analog point (AnalogBridgePoint) is in the same list; BridgePoint keeps 1.0's kinds.
    if ((p.kind as string) === 'analog') {
      if (typeof v !== 'number') return 'an analog value needs a number';
      return { kind: 'analog', ...address, value: v, ...(p.unit !== undefined ? { unit: p.unit } : {}) };
    }
    if (p.kind === 'counter') {
      if (typeof v !== 'number') return 'a counter needs a number';
      return { kind: 'counter', ...address, value: v };
    }
    if (p.kind === 'occupancy') {
      if (typeof v !== 'number') return 'occupancy needs a number or true or false';
      return { kind: 'occupancy', ...address, occupied: (v !== 0) !== (p.invert ?? false) };
    }
    // State and station.
    const code = String(v);
    let state: string | number = v;
    if (p.states) {
      if (!Object.hasOwn(p.states, code)) return `state code ${code.slice(0, 50)} is not in the point's states (${Object.keys(p.states).join(', ')})`;
      state = p.states[code] as string;
    }
    const out: Record<string, unknown> = { kind: p.kind, ...address, state };
    if (p.reason && reasonRaw !== undefined && String(typeof reasonRaw === 'boolean' ? +reasonRaw : reasonRaw) !== String(p.reason.none ?? 0)) {
      // A fault code: a number (or one in text), or text kept as it is (up to the length of a reason).
      let rv: number | string;
      if (typeof reasonRaw === 'string' && !/^-?\d{1,15}(\.\d+)?$/.test(reasonRaw)) {
        if (reasonRaw.length > CONTROLLER_LIMITS.reasonLength) return `reason text longer than ${CONTROLLER_LIMITS.reasonLength} characters`;
        rv = reasonRaw;
      } else {
        const n = pointValue({ kind: 'counter' }, reasonRaw);
        if (typeof n === 'object') return `reason: ${n.problem}`;
        rv = n;
      }
      const rc = String(rv);
      out.reason = p.reason.reasons && Object.hasOwn(p.reason.reasons, rc) ? p.reason.reasons[rc] : rv;
    }
    return out;
  }
}
