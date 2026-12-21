// A fake world for openflow3d/share tests: one global time, each viewer's clock
// off by its own offset, and a network that delivers after a set latency.
import { ShareSession, type ShareOptions } from '../../src/share/session.js';
import type { ShareClock } from '../../src/share/session.js';
import type { CallbackTransport } from '../../src/share/transports.js';
import { callbackTransport } from '../../src/share/transports.js';

export const SCENE_A = 'a'.repeat(64);
export const SCENE_B = 'b'.repeat(64);

interface Timer {
  at: number;
  seq: number;
  fn: () => void;
  every?: number;
  dead?: boolean;
}

export class World {
  /** True time, ms. */
  t = 1_000_000;
  private timers: Timer[] = [];
  private seq = 0;
  /** One-way latency, ms (per message: a function can vary it). */
  latency: number | ((from: string, to: string) => number) = 20;
  /** Drop messages for which this returns true. */
  lose: (from: string, to: string, text: string) => boolean = () => false;
  readonly nodes = new Map<string, { transport: CallbackTransport; offset: number; room: string }>();
  /** Viewers cut off without a goodbye: what they send goes nowhere, and nothing reaches them. */
  readonly dead = new Set<string>();
  /** Every message sent, in order. */
  readonly log: { from: string; text: string }[] = [];

  schedule(ms: number, fn: () => void, every?: number): () => void {
    const timer: Timer = { at: this.t + ms, seq: this.seq++, fn, every };
    this.timers.push(timer);
    return () => {
      timer.dead = true;
    };
  }

  /** Run time forward by `ms`, firing timers and deliveries in order. */
  advance(ms: number): void {
    const end = this.t + ms;
    for (;;) {
      this.timers = this.timers.filter((x) => !x.dead);
      const next = this.timers.reduce<Timer | null>((a, b) => (!a || b.at < a.at || (b.at === a.at && b.seq < a.seq) ? b : a), null);
      if (!next || next.at > end) break;
      this.t = next.at;
      if (next.every) next.at += next.every;
      else next.dead = true;
      next.fn();
    }
    this.t = end;
  }

  /** A clock that reads true time plus `offset` ms. */
  clock(offset = 0): ShareClock {
    return {
      now: () => this.t + offset,
      every: (ms, fn) => this.schedule(ms, fn, ms),
      after: (ms, fn) => this.schedule(ms, fn),
    };
  }

  /** A transport for viewer `id` in `room`, delivering to the others in the room after the latency. */
  transport(id: string, room = 'r'): CallbackTransport {
    const t = callbackTransport((text) => {
      if (this.dead.has(id)) return;
      this.log.push({ from: id, text });
      for (const [other, node] of this.nodes) {
        if (other === id || node.room !== room || this.dead.has(other)) continue;
        if (this.lose(id, other, text)) continue;
        const ms = typeof this.latency === 'function' ? this.latency(id, other) : this.latency;
        this.schedule(ms, () => node.transport.receive(text));
      }
    }, () => this.nodes.delete(id));
    return t;
  }

  /** Start a session for viewer `id` with its clock off by `offset` ms. */
  join(id: string, opts: Partial<ShareOptions> & { offset?: number; room?: string } = {}): ShareSession {
    const { offset = 0, room = 'r', ...rest } = opts;
    const transport = this.transport(id, room);
    this.nodes.set(id, { transport, offset, room });
    return new ShareSession({ transport, scenario: SCENE_A, id, clock: this.clock(offset), ...rest });
  }
}
