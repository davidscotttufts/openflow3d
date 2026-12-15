// The look of a film as numbers over time: light indoors or out, exposure,
// grading, depth of field. Pure (no three.js): src/cinema/lens.ts and light.ts
// draw it.
import { type Keyed, keyedAt } from './math.js';

/** Named looks, each a starting point for the numbers below. */
export type LookName = 'natural' | 'golden' | 'interior' | 'crisp';

/** Every named look. */
export const LOOK_NAMES: readonly LookName[] = ['natural', 'golden', 'interior', 'crisp'];

/**
 * How a film is lit and graded. Every number is a constant or [time, value]
 * pairs in simulation seconds; two pairs at the same time make a hard change,
 * to go with a cut.
 */
export interface LookSpec {
  /** Where the numbers start from. Default 'natural'. */
  preset?: LookName;
  /** 0: lit by the sky and the sun; 1: lit from above by a hall's lights, as inside a closed building. */
  interior?: Keyed;
  /** Brightness, multiplied into the sky's own exposure. */
  exposure?: Keyed;
  /** Contrast round the middle greys; 1 leaves it. */
  contrast?: Keyed;
  /** Colour strength; 1 leaves it, 0 is grey. */
  saturation?: Keyed;
  /** Colour balance, −1 (cool) to 1 (warm). */
  warmth?: Keyed;
  /** Glow round bright things, 0 to 1. */
  bloom?: Keyed;
  /** Darkening where surfaces meet (ambient occlusion), 0 to 1. */
  occlusion?: Keyed;
  /** Darker corners, 0 to 1. */
  vignette?: Keyed;
  /** Depth of field, 0 (all sharp) to 1 (a very shallow focus). It focuses on what the shot looks at. */
  blur?: Keyed;
  /** Focus distance from the camera, m, in place of the shot's target. */
  focus?: Keyed;
}

/** A look's numbers at one moment. */
export interface LookState {
  interior: number;
  exposure: number;
  contrast: number;
  saturation: number;
  warmth: number;
  bloom: number;
  occlusion: number;
  vignette: number;
  blur: number;
  /** Focus distance, m, or 0 to focus on the target. */
  focus: number;
}

const BASE: LookState = { interior: 0, exposure: 1, contrast: 1.08, saturation: 1.06, warmth: 0.02, bloom: 0.28, occlusion: 0.8, vignette: 0.3, blur: 0, focus: 0 };

/** The numbers of each named look. */
export const LOOKS: Readonly<Record<LookName, Readonly<LookState>>> = {
  natural: BASE,
  golden: { ...BASE, contrast: 1.14, saturation: 1.12, warmth: 0.26, bloom: 0.45, vignette: 0.36 },
  interior: { ...BASE, interior: 1, exposure: 0.74, contrast: 1.16, saturation: 1.08, warmth: 0.03, bloom: 0.32, occlusion: 1, vignette: 0.34 },
  crisp: { ...BASE, contrast: 1.04, saturation: 1.02, warmth: 0, bloom: 0.12, occlusion: 0.7, vignette: 0.12 },
};

/** The numbers a look may set, with their ranges. */
export const LOOK_RANGES: Readonly<Record<keyof LookState, readonly [number, number]>> = {
  interior: [0, 1],
  exposure: [0.05, 20],
  contrast: [0.2, 3],
  saturation: [0, 3],
  warmth: [-1, 1],
  bloom: [0, 1],
  occlusion: [0, 1],
  vignette: [0, 1],
  blur: [0, 1],
  focus: [0, 10000],
};

/** A look at time t. Pure. */
export function lookAt(spec: LookSpec | null | undefined, t: number): LookState {
  const name = spec?.preset ?? 'natural';
  const base = LOOKS[name];
  if (!base) throw new RangeError(`look: preset must be one of ${LOOK_NAMES.join(', ')}, got ${String(name)}`);
  const out = { ...base };
  for (const k of Object.keys(LOOK_RANGES) as (keyof LookState)[]) {
    const v = spec?.[k];
    if (v === undefined) continue;
    const [lo, hi] = LOOK_RANGES[k];
    out[k] = Math.min(hi, Math.max(lo, keyedAt(v, t)));
  }
  return out;
}

// ---------------------------------------------------------------- the edit

/** One piece of a finished film: simulation time `from` to `to`, played at `rate` simulated seconds a second (default 1). */
export interface EditClip {
  from: number;
  to: number;
  rate?: number;
}

/** A film's cut: its length in seconds, and the simulation time to draw at each of them. */
export interface FilmEdit {
  duration: number;
  /** The simulation time at `s` seconds into the film. */
  simTime(s: number): number;
  /** The clip playing at `s`, by index. */
  clipAt(s: number): number;
  clips: readonly Required<EditClip>[];
}

/**
 * The cut of a film: which stretches of the simulation it shows, in order, and
 * how fast each runs. Render a video by drawing `simTime(frame / fps)`; hours
 * of work can then pass between two shots while people still walk at a walking
 * pace. Times may go back as well as forward.
 */
export function filmEdit(clips: readonly EditClip[]): FilmEdit {
  if (!Array.isArray(clips) || !clips.length) throw new RangeError('filmEdit: give at least one clip { from, to, rate? }');
  let sum = 0;
  const ends: number[] = [];
  const all = clips.map((c, i) => {
    const rate = c.rate ?? 1;
    if (![c.from, c.to, rate].every(Number.isFinite) || c.to <= c.from || rate <= 0) throw new RangeError(`filmEdit: clip ${i} needs from < to (seconds) and rate > 0`);
    sum += (c.to - c.from) / rate;
    ends.push(sum);
    return { from: c.from, to: c.to, rate };
  });
  const clipAt = (s: number) => {
    const i = ends.findIndex((e) => s < e);
    return i < 0 ? all.length - 1 : i;
  };
  return {
    duration: sum,
    clips: all,
    clipAt,
    simTime(s) {
      const i = clipAt(s);
      const c = all[i]!;
      return Math.min(c.to, c.from + Math.max(0, s - (i ? ends[i - 1]! : 0)) * c.rate);
    },
  };
}
