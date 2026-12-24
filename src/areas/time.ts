/** Time spent in each area, from tracks (a location system's recording, or a simulation's from `recordSimTracks`). */
import type { TracksRecording } from '../tracks/recording.js';
import type { TagKind } from '../tracks/tags.js';
import { type AreasFile, insidePolygon } from './areas.js';

export interface AreaTimeOptions {
  from?: number;
  to?: number;
  tags?: readonly string[];
  kind?: TagKind;
  team?: string;
  /** Seconds between positions above which the tag is unseen in between (no time counted). Default 10. */
  gap?: number;
  /** Each stretch is split into steps of at most this many seconds, each counted in the areas its middle is in. Default 1. */
  step?: number;
}

/** Time in one area. */
export interface AreaTime {
  area: string;
  /** Tag-seconds in the area. */
  seconds: number;
  /** Times a tag came into it (from outside, or first seen inside). */
  entries: number;
  /** Seconds per tag that was in it. */
  byTag: Record<string, number>;
}

/** Tag-seconds and entries per area, in file order. Overlapping areas each count the time. */
export function timeInAreas(r: TracksRecording, areas: AreasFile, opts: AreaTimeOptions = {}): AreaTime[] {
  const from = opts.from ?? -Infinity;
  const to = opts.to ?? Infinity;
  const gap = opts.gap ?? 10;
  const step = opts.step ?? 1;
  if (!(step > 0) || !(gap > 0)) throw new RangeError('timeInAreas: step and gap must be above 0');
  const out = areas.list.map((a) => ({ area: a.id, seconds: 0, entries: 0, byTag: {} as Record<string, number> }));
  for (const [tag, l] of Object.entries(r.points)) {
    if (opts.tags && !opts.tags.includes(tag)) continue;
    const info = r.tagMap?.tags[tag];
    if (opts.kind && info?.kind !== opts.kind) continue;
    if (opts.team && info?.team !== opts.team) continue;
    const inside = areas.list.map(() => false);
    for (let i = 1; i < l.length; i++) {
      const a = l[i - 1]!;
      const b = l[i]!;
      const dt0 = b[0] - a[0];
      if (dt0 > gap) {
        inside.fill(false);
        continue;
      }
      const t0 = Math.max(a[0], from);
      const t1 = Math.min(b[0], to);
      if (!(t1 > t0)) continue;
      const k = Math.max(1, Math.ceil((t1 - t0) / step - 1e-9));
      const dt = (t1 - t0) / k;
      for (let s = 0; s < k; s++) {
        const tm = t0 + (s + 0.5) * dt;
        const f = (tm - a[0]) / dt0;
        const x = a[1] + (b[1] - a[1]) * f;
        const z = a[2] + (b[2] - a[2]) * f;
        areas.list.forEach((ar, j) => {
          const now = insidePolygon(x, z, ar.polygon);
          if (now) {
            const o = out[j]!;
            if (!inside[j]) o.entries++;
            o.seconds += dt;
            o.byTag[tag] = (o.byTag[tag] ?? 0) + dt;
          }
          inside[j] = now;
        });
      }
    }
  }
  return out;
}
