export interface ScheduledEvent {
  readonly time: number;
  readonly seq: number;
  cancelled: boolean;
  readonly fn: () => void;
}

/**
 * A min-heap of timed callbacks. Events with equal times run in the order they
 * were scheduled, which keeps simulations deterministic.
 */
export class EventQueue {
  private heap: ScheduledEvent[] = [];
  private seq = 0;

  get size(): number {
    return this.heap.length;
  }

  push(time: number, fn: () => void): ScheduledEvent {
    const ev: ScheduledEvent = { time, seq: this.seq++, cancelled: false, fn };
    this.heap.push(ev);
    this.up(this.heap.length - 1);
    return ev;
  }

  peekTime(): number {
    return this.heap.length ? (this.heap[0] as ScheduledEvent).time : Infinity;
  }

  pop(): ScheduledEvent | undefined {
    const h = this.heap;
    if (!h.length) return undefined;
    const top = h[0] as ScheduledEvent;
    const last = h.pop() as ScheduledEvent;
    if (h.length) {
      h[0] = last;
      this.down(0);
    }
    return top;
  }

  clear(): void {
    this.heap = [];
  }

  private less(a: ScheduledEvent, b: ScheduledEvent): boolean {
    return a.time < b.time || (a.time === b.time && a.seq < b.seq);
  }

  private up(i: number): void {
    const h = this.heap;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (!this.less(h[i] as ScheduledEvent, h[p] as ScheduledEvent)) break;
      [h[i], h[p]] = [h[p] as ScheduledEvent, h[i] as ScheduledEvent];
      i = p;
    }
  }

  private down(i: number): void {
    const h = this.heap;
    const n = h.length;
    for (;;) {
      const l = 2 * i + 1;
      const r = l + 1;
      let m = i;
      if (l < n && this.less(h[l] as ScheduledEvent, h[m] as ScheduledEvent)) m = l;
      if (r < n && this.less(h[r] as ScheduledEvent, h[m] as ScheduledEvent)) m = r;
      if (m === i) break;
      [h[i], h[m]] = [h[m] as ScheduledEvent, h[i] as ScheduledEvent];
      i = m;
    }
  }
}
