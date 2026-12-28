// drawPlan: a PlanTrack at time t onto any CanvasRenderingContext2D-like object. A pure function of its
// arguments: nothing is kept between calls, so frames can be drawn in any order, backwards included.
// Uses only paths (beginPath, moveTo, lineTo, closePath, rect, arc), fill, stroke, fillText, save/restore,
// setTransform and globalAlpha, so a recording stub or an offscreen canvas without a GPU will do.
import { type PlanTrack, liveNodes, nearestSample, sampleSpan } from './track.js';

/** What drawPlan needs of a 2D context: a subset of CanvasRenderingContext2D. */
export interface PlanContext {
  fillStyle: unknown;
  strokeStyle: unknown;
  lineWidth: number;
  globalAlpha: number;
  font: string;
  textAlign: string;
  textBaseline: string;
  save(): void;
  restore(): void;
  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void;
  beginPath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  closePath(): void;
  rect(x: number, y: number, w: number, h: number): void;
  arc(x: number, y: number, r: number, start: number, end: number): void;
  fill(): void;
  stroke(): void;
  fillText(text: string, x: number, y: number): void;
}

/** Colours of the plan (any CSS colour). Loads with a colour in the scenario keep it; the rest take `loads[kind index]`. */
export interface PlanPalette {
  /** Filled behind everything; null leaves the canvas as it is. */
  background: string | null;
  track: string;
  /** Equipment fill. */
  node: string;
  /** Equipment outline when idle. */
  nodeEdge: string;
  /** Sorter loops and fleet lanes. */
  lane: string;
  busy: string;
  blocked: string;
  down: string;
  /** Laid over equipment by its busy share, with `heat`. */
  heat: string;
  text: string;
  /** By load kind, in order of first appearance (`PlanTrack.kinds`), repeating. */
  loads: string[];
}

/** A neutral default palette (light). */
export const PLAN_PALETTE: Readonly<PlanPalette> = Object.freeze({
  background: '#f4f4f2',
  track: '#9a9fa6',
  node: '#dde1e6',
  nodeEdge: '#7d848c',
  lane: '#b8bdc4',
  busy: '#2f8f5b',
  blocked: '#c98a12',
  down: '#c0392b',
  heat: '#d9480f',
  text: '#30343a',
  loads: ['#3b6fb6', '#8e5bb5', '#2a9d8f', '#b5651d', '#6b8e23', '#c2477c'],
});

/** Options for `drawPlan`. Sizes are in CSS pixels; the drawing is scaled by `devicePixelRatio`. */
export interface DrawPlanOptions {
  /** Width of the drawing in CSS px. Default 640. */
  width?: number;
  /** Height in CSS px. Default 360. */
  height?: number;
  /** Fit the layout's bounds into the drawing (default true); false draws at `scale` from the bounds' corner. */
  fit?: boolean;
  /** Space kept round the layout, CSS px. Default 16. */
  margin?: number;
  /** CSS px per metre when `fit` is false. Default 10. */
  scale?: number;
  /** Device pixels per CSS px. Default 1. */
  devicePixelRatio?: number;
  /** Colours: any left out come from PLAN_PALETTE. */
  palette?: Partial<PlanPalette>;
  /** Write each piece of equipment's id beside it. Default true. */
  labels?: boolean;
  /** Label size, CSS px. Default 11. */
  fontSize?: number;
  /** Label font family, as CSS gives it (`"Barlow", sans-serif`). Default `sans-serif`. Give a font the page has loaded, so every machine draws the same labels. */
  font?: string;
  /** Shade equipment by its busy share since `from`. Default false. */
  heat?: boolean;
  /** Draw the settled state at t (the nearest sample) instead of loads between samples. Default false. */
  reducedMotion?: boolean;
  /** Line widths, CSS px: conveyors (default 3), equipment outlines (1.5) and lanes (1). */
  lineWidths?: { track?: number; node?: number; lane?: number };
}

const DRAW_KEYS = ['width', 'height', 'fit', 'margin', 'scale', 'devicePixelRatio', 'palette', 'labels', 'fontSize', 'font', 'heat', 'reducedMotion', 'lineWidths'];

/** The floor area the plan's layout covers, in metres: [min x, min z, max x, max z]. */
export function planBounds(track: PlanTrack): [minX: number, minZ: number, maxX: number, maxZ: number] {
  let x0 = Infinity;
  let z0 = Infinity;
  let x1 = -Infinity;
  let z1 = -Infinity;
  const put = (x: number, z: number) => {
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (z < z0) z0 = z;
    if (z > z1) z1 = z;
  };
  for (const a of track.tracks) for (let i = 0; i + 1 < a.length; i += 2) put(a[i]!, a[i + 1]!);
  for (const n of track.nodes) {
    if (n.box) for (const [x, z] of corners(n.box)) put(x, z);
    if (n.at) put(n.at[0], n.at[1]);
    for (const l of n.lines ?? []) for (let i = 0; i + 1 < l.length; i += 2) put(l[i]!, l[i + 1]!);
  }
  if (x0 > x1) return [-5, -5, 5, 5];
  return [x0 - 1, z0 - 1, x1 + 1, z1 + 1];
}

function corners(b: NonNullable<PlanTrack['nodes'][number]['box']>): [number, number][] {
  const [x, z, l, w, h] = b;
  const c = Math.cos((h * Math.PI) / 180);
  const s = Math.sin((h * Math.PI) / 180);
  return [
    [l / 2, w / 2],
    [l / 2, -w / 2],
    [-l / 2, -w / 2],
    [-l / 2, w / 2],
  ].map(([a, d]) => [x + c * a! - s * d!, z + s * a! + c * d!]);
}

const hex = (c: number): string => `#${(c & 0xffffff).toString(16).padStart(6, '0')}`;
const num = (v: unknown, d: number, what: string, min = 0): number => {
  if (v === undefined) return d;
  if (!(typeof v === 'number' && Number.isFinite(v) && v > min)) throw new RangeError(`drawPlan: ${what} must be a number above ${min}, got ${String(v)}`);
  return v;
};

/** The world-to-screen mapping drawPlan uses: CSS px = (offsetX + scale × x, offsetY + scale × z). */
export function planView(track: PlanTrack, options: Pick<DrawPlanOptions, 'width' | 'height' | 'fit' | 'margin' | 'scale'> = {}): { scale: number; offsetX: number; offsetY: number } {
  const W = num(options.width, 640, 'width');
  const H = num(options.height, 360, 'height');
  const m = num(options.margin, 16, 'margin', -1);
  const [x0, z0, x1, z1] = planBounds(track);
  if (options.fit === false) {
    const s = num(options.scale, 10, 'scale');
    return { scale: s, offsetX: m - s * x0, offsetY: m - s * z0 };
  }
  const s = Math.max(1e-6, Math.min((W - 2 * m) / (x1 - x0), (H - 2 * m) / (z1 - z0)));
  return { scale: s, offsetX: (W - s * (x1 - x0)) / 2 - s * x0, offsetY: (H - s * (z1 - z0)) / 2 - s * z0 };
}

/** Busy share of each live node from `from` to t (0 before any time has passed), 0 to 1. */
export function planBusyShare(track: PlanTrack, t: number): Float64Array {
  const live = liveNodes(track).length;
  const out = new Float64Array(live);
  const { k, f } = sampleSpan(track, t);
  const k1 = Math.min(k + 1, track.times.length - 1);
  const span = k * track.sampleEvery + f * track.sampleEvery;
  if (!(span > 0)) return out;
  for (let i = 0; i < live; i++) {
    const b0 = track.busy[i]!;
    const b = track.busy[k * live + i]! * (1 - f) + track.busy[k1 * live + i]! * f;
    out[i] = Math.min(1, Math.max(0, (b - b0) / span));
  }
  return out;
}

/**
 * Draw the plan at time `t` (seconds; outside the recording, its first or last sample). Loads between samples are
 * placed between where they were at each; a load that is in only one of the two shows for the half nearer it.
 */
export function drawPlan(ctx: PlanContext, track: PlanTrack, t: number, options: DrawPlanOptions = {}): void {
  if (!ctx || typeof ctx.setTransform !== 'function') throw new TypeError('drawPlan: ctx must be a 2D canvas context');
  if (!track || track.planTrack !== 1) throw new TypeError('drawPlan: track must be a PlanTrack (from recordPlan or decodePlanTrack)');
  if (typeof t !== 'number' || t !== t) throw new RangeError(`drawPlan: t must be a time in seconds, got ${String(t)}`);
  for (const k of Object.keys(options)) if (!DRAW_KEYS.includes(k)) throw new Error(`drawPlan: unknown option "${k}"; known options: ${DRAW_KEYS.join(', ')}`);
  const ff = options.font ?? 'sans-serif';
  if (typeof ff !== 'string' || !ff.trim() || ff.length > 200 || /[;{}\n]/.test(ff)) throw new TypeError(`drawPlan: font must be a CSS font family such as "Barlow, sans-serif", got ${JSON.stringify(ff)}`);
  const pal: PlanPalette = { ...PLAN_PALETTE, ...options.palette };
  if (!Array.isArray(pal.loads) || !pal.loads.length) pal.loads = PLAN_PALETTE.loads;
  const W = num(options.width, 640, 'width');
  const H = num(options.height, 360, 'height');
  const dpr = num(options.devicePixelRatio, 1, 'devicePixelRatio');
  const lw = options.lineWidths ?? {};
  const { scale: s, offsetX: ox, offsetY: oy } = planView(track, options);
  const px = 1 / s;

  ctx.save();
  ctx.globalAlpha = 1;
  if (pal.background !== null) {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = pal.background;
    ctx.beginPath();
    ctx.rect(0, 0, W, H);
    ctx.fill();
  }
  ctx.setTransform(dpr * s, 0, 0, dpr * s, dpr * ox, dpr * oy);

  // Equipment: boxes, points and lanes, coloured by state at the nearest sample.
  const ks = nearestSample(track, t);
  const live = liveNodes(track);
  const N = live.length;
  const heat = options.heat ? planBusyShare(track, t) : null;
  const edge = [pal.nodeEdge, pal.busy, pal.blocked, pal.down];
  let li = 0;
  for (const n of track.nodes) {
    const i = n.live ? li++ : -1;
    const st = i >= 0 ? track.states[ks * N + i]! : 0;
    if (n.lines) {
      ctx.strokeStyle = st ? edge[st]! : pal.lane;
      ctx.lineWidth = num(lw.lane, 1, 'lineWidths.lane') * px;
      ctx.beginPath();
      for (const l of n.lines) for (let j = 0; j + 1 < l.length; j += 2) (j ? ctx.lineTo : ctx.moveTo).call(ctx, l[j]!, l[j + 1]!);
      ctx.stroke();
    }
    if (!n.box && !n.at) continue;
    ctx.beginPath();
    if (n.box) {
      const c = corners(n.box);
      ctx.moveTo(c[0]![0], c[0]![1]);
      for (let j = 1; j < 4; j++) ctx.lineTo(c[j]![0], c[j]![1]);
      ctx.closePath();
    } else ctx.arc(n.at![0], n.at![1], 0.5, 0, 2 * Math.PI);
    ctx.fillStyle = pal.node;
    ctx.fill();
    if (heat && i >= 0 && heat[i]! > 0) {
      ctx.globalAlpha = 0.8 * heat[i]!;
      ctx.fillStyle = pal.heat;
      ctx.fill();
      ctx.globalAlpha = 1;
    }
    ctx.strokeStyle = edge[st]!;
    ctx.lineWidth = num(lw.node, 1.5, 'lineWidths.node') * (st ? 1.6 : 1) * px;
    ctx.stroke();
  }

  // Conveyors, one path.
  ctx.strokeStyle = pal.track;
  ctx.lineWidth = num(lw.track, 3, 'lineWidths.track') * px;
  ctx.beginPath();
  for (const a of track.tracks) {
    ctx.moveTo(a[0]!, a[1]!);
    for (let j = 2; j + 1 < a.length; j += 2) ctx.lineTo(a[j]!, a[j + 1]!);
  }
  ctx.stroke();

  // Loads, one path per colour.
  const kindIx = new Map(track.kinds.map((k, i) => [k, i]));
  const colours: string[] = [];
  const colourOf = track.styles.map((st) => {
    const c = st.color !== null ? hex(st.color) : pal.loads[(kindIx.get(st.kind) ?? 0) % pal.loads.length]!;
    let j = colours.indexOf(c);
    if (j < 0) j = colours.push(c) - 1;
    return j;
  });
  const minHalf = px; // a load is at least 2 CSS px across
  const groups: number[][] = colours.map(() => []);
  // Per load drawn: x, z, angle (rad), style.
  const put = (x: number, z: number, a: number, style: number) => groups[colourOf[style]!]!.push(x, z, a, style);
  const TURN = Math.PI / 128;
  const span = sampleSpan(track, t);
  let { k, f } = span;
  if (options.reducedMotion) (k = ks), (f = 0);
  if (f > 1 - 1e-9) (k += 1), (f = 0);
  if (f < 1e-9) f = 0;
  const o = track.offsets;
  if (f === 0) for (let e = o[k]!; e < o[k + 1]!; e++) put(track.xz[2 * e]!, track.xz[2 * e + 1]!, track.yaw[e]! * TURN, track.style[e]!);
  else {
    let a = o[k]!;
    let b = o[k + 1]!;
    const aEnd = o[k + 1]!;
    const bEnd = o[k + 2]!;
    while (a < aEnd || b < bEnd) {
      const ia = a < aEnd ? track.ids[a]! : Infinity;
      const ib = b < bEnd ? track.ids[b]! : Infinity;
      if (ia === ib) {
        const d = ((track.yaw[b]! - track.yaw[a]! + 128) & 255) - 128;
        put(track.xz[2 * a]! + (track.xz[2 * b]! - track.xz[2 * a]!) * f, track.xz[2 * a + 1]! + (track.xz[2 * b + 1]! - track.xz[2 * a + 1]!) * f, (track.yaw[a]! + d * f) * TURN, track.style[a]!);
        a++;
        b++;
      } else if (ia < ib) {
        if (f < 0.5) put(track.xz[2 * a]!, track.xz[2 * a + 1]!, track.yaw[a]! * TURN, track.style[a]!);
        a++;
      } else {
        if (f >= 0.5) put(track.xz[2 * b]!, track.xz[2 * b + 1]!, track.yaw[b]! * TURN, track.style[b]!);
        b++;
      }
    }
  }
  for (let g = 0; g < groups.length; g++) {
    const q = groups[g]!;
    if (!q.length) continue;
    ctx.fillStyle = colours[g]!;
    ctx.beginPath();
    for (let j = 0; j < q.length; j += 4) {
      const st = track.styles[q[j + 3]!]!;
      const hl = Math.max(st.length / 2, minHalf);
      const hw = Math.max(st.width / 2, minHalf);
      const c = Math.cos(q[j + 2]!);
      const sn = Math.sin(q[j + 2]!);
      const x = q[j]!;
      const z = q[j + 1]!;
      ctx.moveTo(x + c * hl - sn * hw, z + sn * hl + c * hw);
      ctx.lineTo(x + c * hl + sn * hw, z + sn * hl - c * hw);
      ctx.lineTo(x - c * hl + sn * hw, z - sn * hl - c * hw);
      ctx.lineTo(x - c * hl - sn * hw, z - sn * hl + c * hw);
      ctx.closePath();
    }
    ctx.fill();
  }

  // Labels, in CSS px so text keeps its size.
  if (options.labels !== false) {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = pal.text;
    const fs = num(options.fontSize, 11, 'fontSize');
    ctx.font = `${fs}px ${ff}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    // A label goes on its node, else just below or above its box; one that would overlap a label already drawn is left out.
    const taken: number[][] = [];
    for (const n of track.nodes) {
      const p = n.box ?? n.at ?? (n.lines?.[0]?.length ? n.lines[0] : null);
      if (!p) continue;
      const x = ox + s * p[0]!, y = oy + s * p[1]!, w = 0.3 * fs * n.id.length + 2;
      const d = fs + (n.box ? (s * Math.max(n.box[2], n.box[3])) / 2 : 0);
      for (const v of [y, y + d, y - d]) {
        if (taken.some(([a, b, c]) => Math.abs(a! - x) < c! + w && Math.abs(b! - v) < fs)) continue;
        ctx.fillText(n.id, x, v);
        taken.push([x, v, w]);
        break;
      }
    }
  }
  ctx.restore();
}
