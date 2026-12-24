/**
 * Areas with live figures: values from any feed (a message, a controller
 * bridge, a simulation's counters), each kept with its time, a status against
 * its thresholds, how long ago it came, and a history.
 */
import { assertKnownKeys } from '../core/keys.js';
import { type AreaFigure, type AreasFile, type FigureStatus, figureStatus, validateAreas } from './areas.js';

/** `{ "areaFigures": 1, "source": "mes", "seq": 4, "values": [ { "area": "packing", "figure": "oee", "t": 120, "value": 82.5 } ] }` (JSON Schema: schema/area-figures-v1.json). */
export interface AreaFiguresMessage {
  areaFigures: 1;
  source: string;
  seq?: number;
  values: { area: string; figure: string; t: number; value: number }[];
}

export type AreaApplyResult = 'applied' | 'duplicate' | 'outOfOrder' | 'invalid';

/** One figure of one area now. */
export interface FigureNow {
  area: string;
  figure: string;
  label: string;
  unit?: string;
  value?: number;
  /** Site time of the last value. */
  at?: number;
  /** Seconds since then (at `now`). */
  age?: number;
  status: FigureStatus;
  /** True when no value has come for the figure's `staleAfter` seconds (default 300), or none ever. */
  stale: boolean;
}

export interface LiveAreasOptions {
  /** Values kept per figure for its history. Default 500. */
  history?: number;
}

export const MAX_VALUES_PER_MESSAGE = 5000;

export class LiveAreas {
  private readonly last = new Map<string, { t: number; value: number }[]>();
  private readonly seqs = new Map<string, number>();
  private readonly listeners: ((changed: readonly { area: string; figure: string }[]) => void)[] = [];
  private readonly keep: number;
  private readonly figs = new Map<string, AreaFigure>();
  private latest = -Infinity;
  readonly results: Record<AreaApplyResult, number> = { applied: 0, duplicate: 0, outOfOrder: 0, invalid: 0 };
  /** Values dropped: for an area or figure not in the file, or older than the figure's last. */
  dropped = 0;
  readonly reasons: string[] = [];

  constructor(
    readonly file: AreasFile,
    opts: LiveAreasOptions = {},
  ) {
    assertKnownKeys(opts, ['history'], 'LiveAreas');
    const issues = validateAreas(file);
    if (issues.length) throw new Error(`LiveAreas: ${issues.map((i) => `${i.path}: ${i.message}`).join('; ')}`);
    this.keep = opts.history ?? 500;
    if (!(Number.isInteger(this.keep) && this.keep >= 1)) throw new RangeError('LiveAreas: history must be a whole number, 1 or more');
    for (const a of file.list) for (const [k, f] of Object.entries(a.figures ?? {})) this.figs.set(`${a.id}\u0000${k}`, f);
  }

  /** Read a message (parsed JSON). */
  apply(payload: unknown): { result: AreaApplyResult; applied: number; reason?: string } {
    const m = payload as Partial<AreaFiguresMessage> | null;
    const bad = (reason: string) => this.refuse('invalid', reason);
    if (!m || typeof m !== 'object' || Array.isArray(m)) return bad('not an area figures message ({ areaFigures: 1, source, values })');
    if (m.areaFigures !== 1) return bad('areaFigures must be 1 (the format version)');
    if (typeof m.source !== 'string' || !m.source) return bad('source must be a non-empty string');
    if (m.seq !== undefined && !(Number.isInteger(m.seq) && m.seq >= 0)) return bad('seq must be a whole number, 0 or more');
    if (!Array.isArray(m.values)) return bad('values must be a list');
    if (m.values.length > MAX_VALUES_PER_MESSAGE) return bad(`more than ${MAX_VALUES_PER_MESSAGE} values in one message`);
    for (let i = 0; i < m.values.length; i++) {
      const v = m.values[i] as Record<string, unknown> | undefined;
      if (!v || typeof v.area !== 'string' || typeof v.figure !== 'string' || typeof v.t !== 'number' || !Number.isFinite(v.t) || typeof v.value !== 'number' || !Number.isFinite(v.value)) return bad(`values[${i}] must be { area, figure, t, value } with numbers for t and value`);
    }
    if (m.seq !== undefined) {
      const was = this.seqs.get(m.source);
      if (was !== undefined && m.seq === was) return this.refuse('duplicate', `${m.source}: message ${m.seq} again`);
      if (was !== undefined && m.seq < was) return this.refuse('outOfOrder', `${m.source}: message ${m.seq} after ${was}`);
      this.seqs.set(m.source, m.seq);
    }
    const changed: { area: string; figure: string }[] = [];
    for (const v of m.values) if (this.store(v.area, v.figure, v.t, v.value)) changed.push({ area: v.area, figure: v.figure });
    this.results.applied++;
    if (changed.length) for (const fn of this.listeners) fn(changed);
    return { result: 'applied', applied: changed.length };
  }

  /** Set one value directly (from a bridge or a simulation), telling `onUpdate`. Returns false if dropped. */
  set(area: string, figure: string, t: number, value: number): boolean {
    const ok = this.store(area, figure, t, value);
    if (ok) for (const fn of this.listeners) fn([{ area, figure }]);
    return ok;
  }

  private store(area: string, figure: string, t: number, value: number): boolean {
    const key = `${area}\u0000${figure}`;
    if (!this.figs.has(key) || !Number.isFinite(t) || !Number.isFinite(value)) {
      this.dropped++;
      return false;
    }
    let h = this.last.get(key);
    if (!h) this.last.set(key, (h = []));
    if (h.length && t < h[h.length - 1]!.t) {
      this.dropped++;
      return false;
    }
    h.push({ t, value });
    if (h.length > this.keep) h.splice(0, h.length - this.keep);
    this.latest = Math.max(this.latest, t);
    return true;
  }

  private refuse(result: AreaApplyResult, reason: string) {
    this.results[result]++;
    this.reasons.push(reason);
    if (this.reasons.length > 20) this.reasons.shift();
    return { result, applied: 0, reason };
  }

  /**
   * Forget a source's last message number, so its next message is taken
   * whatever its number (after a gateway restarts its count). Its values stay.
   */
  resetSource(source: string): void {
    this.seqs.delete(source);
  }

  /** The latest time of any value, or -Infinity before the first. */
  get now(): number {
    return this.latest;
  }

  /** One figure of one area now. */
  figure(area: string, figure: string, now = this.latest): FigureNow {
    const f = this.figs.get(`${area}\u0000${figure}`);
    if (!f) throw new Error(`LiveAreas: area "${area}" has no figure "${figure}"`);
    const h = this.last.get(`${area}\u0000${figure}`);
    // The latest value at or before `now` (a value from after it isn't known then).
    let v: { t: number; value: number } | undefined;
    if (h) for (let i = h.length - 1; i >= 0; i--) if (h[i]!.t <= now) {
      v = h[i];
      break;
    }
    const age = v ? Math.max(0, now - v.t) : undefined;
    return {
      area,
      figure,
      label: f.label ?? figure,
      ...(f.unit !== undefined && { unit: f.unit }),
      ...(v && { value: v.value, at: v.t, age }),
      status: figureStatus(f, v?.value),
      stale: !v || age! >= (f.staleAfter ?? 300),
    };
  }

  /** Every figure of every area now, in file order. */
  figures(now = this.latest): FigureNow[] {
    return this.file.list.flatMap((a) => Object.keys(a.figures ?? {}).map((k) => this.figure(a.id, k, now)));
  }

  /** An area's worst status over its figures (bad over warning over good), ignoring stale ones; "none" if it has none. */
  areaStatus(area: string, now = this.latest): FigureStatus {
    const order: FigureStatus[] = ['bad', 'warning', 'good'];
    const s = this.figures(now).filter((f) => f.area === area && !f.stale).map((f) => f.status);
    return order.find((o) => s.includes(o)) ?? 'none';
  }

  /** A figure's history, oldest first, optionally from–to. */
  history(area: string, figure: string, opts: { from?: number; to?: number } = {}): { t: number; value: number }[] {
    if (!this.figs.has(`${area}\u0000${figure}`)) throw new Error(`LiveAreas: area "${area}" has no figure "${figure}"`);
    const from = opts.from ?? -Infinity;
    const to = opts.to ?? Infinity;
    return (this.last.get(`${area}\u0000${figure}`) ?? []).filter((p) => p.t >= from && p.t <= to).map((p) => ({ ...p }));
  }

  onUpdate(fn: (changed: readonly { area: string; figure: string }[]) => void): () => void {
    if (typeof fn !== 'function') throw new TypeError('LiveAreas.onUpdate needs a function');
    this.listeners.push(fn);
    return () => {
      const i = this.listeners.indexOf(fn);
      if (i >= 0) this.listeners.splice(i, 1);
    };
  }
}
