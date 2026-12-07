/** Running statistics: count, mean, min, max. */
export class Stat {
  count = 0;
  sum = 0;
  min = Infinity;
  max = -Infinity;

  add(v: number): void {
    this.count++;
    this.sum += v;
    if (v < this.min) this.min = v;
    if (v > this.max) this.max = v;
  }

  get mean(): number {
    return this.count ? this.sum / this.count : 0;
  }
}

/** Tracks how long something has been busy, for utilisation. */
export class BusyTracker {
  private busySince: number | null = null;
  private busyTotal = 0;

  constructor(private readonly startedAt = 0) {}

  set(now: number, busy: boolean): void {
    if (busy && this.busySince === null) this.busySince = now;
    else if (!busy && this.busySince !== null) {
      this.busyTotal += now - this.busySince;
      this.busySince = null;
    }
  }

  busyTime(now: number): number {
    return this.busyTotal + (this.busySince !== null ? now - this.busySince : 0);
  }

  /** Fraction of time busy since `startedAt`, in [0, 1]. */
  utilisation(now: number): number {
    const elapsed = now - this.startedAt;
    return elapsed > 0 ? this.busyTime(now) / elapsed : 0;
  }
}

/**
 * Named counters, event-rate series and statistics. Rates are computed over a
 * sliding window so a KPI panel can show "per hour" figures at any time.
 */
export class Metrics {
  private readonly counters = new Map<string, number>();
  private readonly series = new Map<string, number[]>();
  private readonly stats = new Map<string, Stat>();
  /** Event timestamps older than this many seconds are discarded. */
  maxWindow = 3600;

  inc(name: string, n = 1): void {
    this.counters.set(name, (this.counters.get(name) ?? 0) + n);
  }

  count(name: string): number {
    return this.counters.get(name) ?? 0;
  }

  /** Record that an event in series `name` happened at `t` (and bump its counter). */
  mark(name: string, t: number, n = 1): void {
    this.inc(name, n);
    let s = this.series.get(name);
    if (!s) {
      s = [];
      this.series.set(name, s);
    }
    for (let i = 0; i < n; i++) s.push(t);
    // Prune occasionally; timestamps are pushed in time order.
    if (s.length > 4096 && (s[0] as number) < t - this.maxWindow) {
      const cut = t - this.maxWindow;
      let i = 0;
      while (i < s.length && (s[i] as number) < cut) i++;
      s.splice(0, i);
    }
  }

  /** Events per hour in series `name` over the last `window` seconds ending at `now`. */
  ratePerHour(name: string, now: number, window = 600): number {
    const s = this.series.get(name);
    if (!s || window <= 0) return 0;
    const from = now - window;
    let n = 0;
    for (let i = s.length - 1; i >= 0 && (s[i] as number) > from; i--) n++;
    const span = Math.min(window, now);
    return span > 0 ? (n * 3600) / span : 0;
  }

  stat(name: string): Stat {
    let st = this.stats.get(name);
    if (!st) {
      st = new Stat();
      this.stats.set(name, st);
    }
    return st;
  }

  /** A plain snapshot of all counters, for logging or export. */
  snapshot(): Record<string, number> {
    return Object.fromEntries(this.counters);
  }
}
