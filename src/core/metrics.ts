/**
 * Running statistics: count, mean, min, max, and variance (Welford). Call
 * `keep()` (or set `Metrics.keepSamples`) to also keep every value, for
 * percentiles.
 */
export class Stat {
  count = 0;
  sum = 0;
  min = Infinity;
  max = -Infinity;
  private m = 0;
  private m2 = 0;
  private values: number[] | null = null;
  private sorted = true;

  /** Add a value. Throws if it isn't a finite number (a NaN would spoil every figure). */
  add(v: number): void {
    if (!Number.isFinite(v)) throw new RangeError(`Stat.add: value must be a finite number, got ${v}`);
    this.count++;
    this.sum += v;
    if (v < this.min) this.min = v;
    if (v > this.max) this.max = v;
    const d = v - this.m;
    this.m += d / this.count;
    this.m2 += d * (v - this.m);
    if (this.values) {
      if (this.values.length && v < (this.values[this.values.length - 1] as number)) this.sorted = false;
      this.values.push(v);
    }
  }

  get mean(): number {
    return this.count ? this.sum / this.count : 0;
  }

  /** Sample variance (n − 1), 0 with fewer than two values. */
  get variance(): number {
    return this.count > 1 ? this.m2 / (this.count - 1) : 0;
  }

  /** Sample standard deviation. */
  get stdev(): number {
    return Math.sqrt(this.variance);
  }

  /** Keep every value from now on, for `quantile`. Returns this. */
  keep(): this {
    if (!this.values) this.values = [];
    return this;
  }

  /** True when values are kept (`keep()`). */
  get keeping(): boolean {
    return this.values !== null;
  }

  /**
   * The q-quantile (0–1, linear interpolation) of the kept values, or NaN if
   * values aren't kept or there are none, or q is NaN. `quantile(0.95)` is the
   * 95th percentile; q outside 0–1 throws.
   */
  quantile(q: number): number {
    const v = this.values;
    if (q < 0 || q > 1) throw new RangeError(`Stat.quantile: q must be a share from 0 to 1 (0.95 for the 95th percentile), got ${q}`);
    if (!v || !v.length || Number.isNaN(q)) return Number.NaN;
    if (!this.sorted) {
      v.sort((a, b) => a - b);
      this.sorted = true;
    }
    const x = Math.min(1, Math.max(0, q)) * (v.length - 1);
    const i = Math.floor(x);
    const f = x - i;
    return i + 1 < v.length ? (v[i] as number) * (1 - f) + (v[i + 1] as number) * f : (v[i] as number);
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
  /** Keep every value of statistics created from now on, for percentiles (`Stat.quantile`). Default false. */
  keepSamples = false;

  /** Add `n` (default 1) to counter `name`. Throws if `n` isn't a finite number (a NaN would spoil the count). */
  inc(name: string, n = 1): void {
    if (typeof n !== 'number' || !Number.isFinite(n)) throw new RangeError(`metrics.inc("${name}"): n must be a finite number, got ${n}`);
    this.counters.set(name, (this.counters.get(name) ?? 0) + n);
  }

  count(name: string): number {
    return this.counters.get(name) ?? 0;
  }

  /**
   * Record that an event in series `name` happened at `t` (and bump its
   * counter). Times may come out of order (a back-filled event): the series
   * is kept sorted, so `ratePerHour` counts them where they belong.
   * `n` events at once add `n` to the counter and `n` times to the series;
   * a fractional `n` (2.5 kg picked) adds 2.5 to the counter but counts as
   * 3 events in the series, so the rate rounds it up.
   */
  mark(name: string, t: number, n = 1): void {
    if (!(typeof n === 'number' && Number.isFinite(n) && n >= 0)) throw new RangeError(`metrics.mark("${name}"): n must be a finite number, 0 or more, got ${n}`);
    if (!Number.isFinite(t)) throw new RangeError(`metrics.mark("${name}"): time must be a finite number, got ${t}`);
    this.inc(name, n);
    let s = this.series.get(name);
    if (!s) {
      s = [];
      this.series.set(name, s);
    }
    if (!s.length || (s[s.length - 1] as number) <= t) for (let i = 0; i < n; i++) s.push(t);
    else {
      // Marked out of time order (a back-filled event): insert in place, so rates and pruning stay right.
      let lo = 0;
      let hi = s.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if ((s[mid] as number) <= t) lo = mid + 1;
        else hi = mid;
      }
      // Not splice(lo, 0, ...many): spreading a large n overflows the call stack.
      const tail = s.splice(lo);
      for (let i = 0; i < n; i++) s.push(t);
      for (const x of tail) s.push(x);
    }
    // Prune occasionally; the series is kept in time order.
    const last = s[s.length - 1] as number;
    if (s.length > 4096 && (s[0] as number) < last - this.maxWindow) {
      const cut = last - this.maxWindow;
      let i = 0;
      while (i < s.length && (s[i] as number) < cut) i++;
      s.splice(0, i);
    }
  }

  /**
   * Events per hour in series `name` over the last `window` seconds ending at
   * `now`: the half-open window (now − window, now], so an event exactly at
   * `now − window` counts in the window before and adjacent windows never
   * both count it (events marked after `now` don't count). `window` can't be longer
   * than `maxWindow` (older events are discarded); raise `maxWindow` before
   * marking to measure longer windows.
   */
  ratePerHour(name: string, now: number, window = 600): number {
    if (!Number.isFinite(now)) throw new RangeError(`ratePerHour("${name}"): now must be a finite time, got ${now}`);
    if (!(window > 0)) throw new RangeError(`ratePerHour("${name}"): window must be a number of seconds, got ${window}`);
    if (window > this.maxWindow) throw new RangeError(`ratePerHour: window ${window} s is longer than maxWindow ${this.maxWindow} s (older events are discarded); raise metrics.maxWindow first`);
    const s = this.series.get(name);
    if (!s || window <= 0) return 0;
    const from = now - window;
    let n = 0;
    let i = s.length - 1;
    while (i >= 0 && (s[i] as number) > now) i--; // marked later than `now`
    for (; i >= 0 && (s[i] as number) > from; i--) n++;
    const span = Math.min(window, now);
    return span > 0 ? (n * 3600) / span : 0;
  }

  stat(name: string): Stat {
    let st = this.stats.get(name);
    if (!st) {
      st = new Stat();
      if (this.keepSamples) st.keep();
      this.stats.set(name, st);
    }
    return st;
  }

  /** Names of every statistic recorded so far. */
  statNames(): string[] {
    return [...this.stats.keys()];
  }

  /** A plain snapshot of all counters, for logging or export. */
  snapshot(): Record<string, number> {
    return Object.fromEntries(this.counters);
  }
}
