// A rule-of-thumb check of what a flow simulation ignores: whether a carton
// tips over or slides on a curve or at a divert. The flow engine stays free of
// physics by design; this runs beside it as a co-simulation participant.
//
// The model (quasi-static rigid box on a flat, level surface; stated in
// docs/cosim.md): the box feels a sideways acceleration `a`
//   on a curve of radius r at speed v:  a = v² / r
//   at a divert of angle θ that pushes for τ seconds:  a = v·sin θ / τ
// It tips over its outer bottom edge when a/g > (w/2)/h_cg and slides when
// a/g > μ, whichever limit is lower (a box that slides cannot tip, since
// friction caps the sideways force at μ·m·g). w is the width across the
// direction of travel; h_cg the height of its centre of gravity, half its
// height by default (contents spread evenly). Rails, rocking, bounce, belt
// stretch, soft or bulging boxes and loose contents are all left out.
import type { CosimModel, CosimValue } from './model.js';
import { type CosimStepResult, ParticipantBase, stepDone } from './participant.js';

/** Standard gravity, m/s². */
export const GRAVITY = 9.80665;

/** Where the sideways push comes from. */
export type TopplePlace = { kind: 'curve'; radius: number } | { kind: 'divert'; angle: number; contactTime: number };

export interface ToppleInput {
  /** m/s at the curve or divert. */
  speed: number;
  /** Width across the direction of travel, m. */
  width: number;
  /** Height, m. */
  height: number;
  /** Height of the centre of gravity, m. Default half the height. */
  cogHeight?: number;
  /** Friction coefficient between box and belt or rollers. Default 0.6 (an assumption for cardboard). */
  friction?: number;
  place: TopplePlace;
}

export interface ToppleVerdict {
  /** Sideways acceleration, m/s². */
  acceleration: number;
  /** a / g at which it would tip: (w/2) / h_cg. */
  tipLimit: number;
  /** a / g at which it would slide: μ. */
  slideLimit: number;
  /** It would tip over. */
  topple: boolean;
  /** It would slide sideways (and not tip). */
  slide: boolean;
  /** The highest speed at which it neither tips nor slides, m/s. */
  maxSpeed: number;
}

function check(n: number, what: string, min = 0, strict = true): void {
  if (!(typeof n === 'number' && Number.isFinite(n) && (strict ? n > min : n >= min))) throw new RangeError(`toppleCheck: ${what} must be a finite number ${strict ? '>' : '≥'} ${min}, got ${n}`);
}

/** Would this box tip or slide here? See the assumptions at the top of this file and in docs/cosim.md. */
export function toppleCheck(input: ToppleInput): ToppleVerdict {
  const { speed, width, height, place } = input;
  check(speed, 'speed', 0, false);
  check(width, 'width');
  check(height, 'height');
  const cog = input.cogHeight ?? height / 2;
  check(cog, 'cogHeight');
  const mu = input.friction ?? 0.6;
  check(mu, 'friction');
  const tipLimit = width / 2 / cog;
  const slideLimit = mu;
  const limit = Math.min(tipLimit, slideLimit);
  let acceleration: number;
  let maxSpeed: number;
  if (place?.kind === 'curve') {
    check(place.radius, 'radius');
    acceleration = (speed * speed) / place.radius;
    maxSpeed = Math.sqrt(limit * GRAVITY * place.radius);
  } else if (place?.kind === 'divert') {
    check(place.angle, 'angle');
    if (place.angle > 90) throw new RangeError(`toppleCheck: angle must be at most 90 degrees, got ${place.angle}`);
    check(place.contactTime, 'contactTime');
    const s = Math.sin((place.angle * Math.PI) / 180);
    acceleration = (speed * s) / place.contactTime;
    maxSpeed = (limit * GRAVITY * place.contactTime) / s;
  } else throw new TypeError(`toppleCheck: place must be { kind: "curve", radius } or { kind: "divert", angle, contactTime }, got ${JSON.stringify(place)}`);
  const ratio = acceleration / GRAVITY;
  const topple = ratio > tipLimit && tipLimit < slideLimit;
  const slide = ratio > slideLimit && slideLimit <= tipLimit;
  return { acceleration, tipLimit, slideLimit, topple, slide, maxSpeed };
}

export interface ToppleCheckOptions {
  /** A curve (radius, m) or a divert (angle, degrees; contactTime, s). */
  place: TopplePlace;
  /** Friction coefficient. Default 0.6 (an assumption). */
  friction?: number;
  /** Share of the highest safe speed to recommend. Default 0.9. */
  safety?: number;
  /** The speed to recommend when nothing slower is needed, m/s. Default 2. */
  nominalSpeed?: number;
  /**
   * Seconds a slower speed is kept after the box that needed it reached the curve or divert (the
   * time to get through it). Default 2. The box is known by its count: the n-th box seen ahead is
   * taken to be the n-th to reach the curve, so loads must go through in order and none join or
   * leave between the two places.
   */
  hold?: number;
}

/** The model description of a `ToppleCheck`. */
export function toppleModel(opts: ToppleCheckOptions): CosimModel {
  const place = opts.place;
  const params: CosimModel['variables'] =
    place.kind === 'curve'
      ? [{ name: 'radius', type: 'Float64', causality: 'parameter', start: place.radius, unit: 'm', description: 'Radius of the curve.' }]
      : [
          { name: 'angle', type: 'Float64', causality: 'parameter', start: place.angle, unit: 'deg', description: 'Divert angle.' },
          { name: 'contactTime', type: 'Float64', causality: 'parameter', start: place.contactTime, unit: 's', description: 'Seconds the divert pushes the box sideways.' },
        ];
  return {
    cosim: 1,
    name: `topple-check-${place.kind}`,
    description: 'Rule-of-thumb tip-over and slide check of boxes on a curve or at a divert (quasi-static rigid box; see docs/cosim.md for the assumptions).',
    capabilities: { canGetAndSetState: true, mightReturnEarly: false },
    variables: [
      { name: 'entered', type: 'Int64', causality: 'input', start: 0, description: 'Count of boxes that reached the curve or divert; each new value checks the box below.' },
      { name: 'width', type: 'Float64', causality: 'input', variability: 'discrete', start: 0.4, unit: 'm', description: 'Width across the direction of travel of the box that reached it.' },
      { name: 'height', type: 'Float64', causality: 'input', variability: 'discrete', start: 0.3, unit: 'm' },
      { name: 'speed', type: 'Float64', causality: 'input', variability: 'discrete', start: 0, unit: 'm/s', description: 'Its speed there.' },
      { name: 'aheadEntered', type: 'Int64', causality: 'input', start: 0, description: 'Count of boxes seen on the way in; each new value updates the recommended speed.' },
      { name: 'aheadWidth', type: 'Float64', causality: 'input', variability: 'discrete', start: 0.4, unit: 'm' },
      { name: 'aheadHeight', type: 'Float64', causality: 'input', variability: 'discrete', start: 0.3, unit: 'm' },
      ...params,
      { name: 'friction', type: 'Float64', causality: 'parameter', start: opts.friction ?? 0.6, description: 'Friction coefficient (an assumption unless measured).' },
      { name: 'safety', type: 'Float64', causality: 'parameter', start: opts.safety ?? 0.9, description: 'Share of the highest safe speed to recommend.' },
      { name: 'nominalSpeed', type: 'Float64', causality: 'parameter', start: opts.nominalSpeed ?? 2, unit: 'm/s' },
      { name: 'hold', type: 'Float64', causality: 'parameter', start: opts.hold ?? 2, unit: 's', description: 'Seconds the slower speed is kept after the box reached the curve or divert.' },
      { name: 'checked', type: 'Int64', causality: 'output', start: 0, description: 'Boxes checked.' },
      { name: 'unchecked', type: 'Int64', causality: 'output', start: 0, description: 'Boxes that arrived in the same step as another, so only the last was checked.' },
      { name: 'toppled', type: 'Int64', causality: 'output', start: 0, description: 'Boxes checked that would tip over.' },
      { name: 'slid', type: 'Int64', causality: 'output', start: 0, description: 'Boxes checked that would slide sideways.' },
      { name: 'lastTopple', type: 'Boolean', causality: 'output', start: false },
      { name: 'lastSlide', type: 'Boolean', causality: 'output', start: false },
      { name: 'lastAcceleration', type: 'Float64', causality: 'output', variability: 'discrete', start: 0, unit: 'm/s2' },
      { name: 'recommendedSpeed', type: 'Float64', causality: 'output', variability: 'discrete', start: opts.nominalSpeed ?? 2, unit: 'm/s', description: 'safety × the highest safe speed of the boxes seen ahead that have not yet got through (reached it more than `hold` seconds ago), at most nominalSpeed.' },
    ],
  };
}

interface Held {
  /** Its count among the boxes seen ahead. */
  n: number;
  speed: number;
  /** When the slower speed ends: null until the box reaches the curve. */
  until: number | null;
}

interface Extra {
  seen: number;
  seenAhead: number;
  held: Held[];
}

/**
 * The topple check as a co-simulation participant. Connect a track's
 * `entered`, `lastWidth`, `lastHeight` and `lastSpeed` outputs at the curve or
 * divert to `entered`, `width`, `height` and `speed`, and those of the track
 * before it to `aheadEntered`, `aheadWidth`, `aheadHeight`; connect
 * `recommendedSpeed` back to the curve's `speed` input to slow it down for
 * tall boxes before they get there.
 */
export class ToppleCheck extends ParticipantBase {
  private seen = 0;
  private seenAhead = 0;
  private held: Held[] = [];

  constructor(name: string, opts: ToppleCheckOptions) {
    if (!opts || typeof opts !== 'object') throw new TypeError(`ToppleCheck "${name}": options must be an object with place`);
    // Check the place now, with a clear error, rather than on the first box.
    toppleCheck({ speed: 0, width: 1, height: 1, place: opts.place, friction: opts.friction });
    for (const k of ['safety', 'nominalSpeed', 'hold'] as const) {
      const v = opts[k];
      if (v !== undefined && !(typeof v === 'number' && Number.isFinite(v) && v > 0)) throw new RangeError(`ToppleCheck "${name}": ${k} must be a number > 0, got ${v}`);
    }
    super(name, toppleModel(opts));
  }

  protected override checkInput(name: string, value: CosimValue): string | null {
    // A box's size is 0 until the first box comes (as openflow3d's lastWidth and lastHeight are).
    if (['width', 'height', 'aheadWidth', 'aheadHeight'].includes(name) && !((value as number) >= 0)) return `must be 0 or more, got ${value}`;
    if (['radius', 'contactTime', 'friction', 'safety', 'nominalSpeed', 'hold'].includes(name) && !((value as number) > 0)) return `must be > 0, got ${value}`;
    if (name === 'angle' && !((value as number) > 0 && (value as number) <= 90)) return `must be more than 0 and at most 90 degrees, got ${value}`;
    if (name === 'speed' && !((value as number) >= 0 && (value as number) <= 100)) return `must be from 0 to 100 (m/s), got ${value}`;
    return null;
  }

  private place(): TopplePlace {
    return this.vars.has('radius') ? { kind: 'curve', radius: this.value('radius') as number } : { kind: 'divert', angle: this.value('angle') as number, contactTime: this.value('contactTime') as number };
  }

  protected override updateOutputs(): void {
    if (this.phase === 'instantiated') return;
    const friction = this.value('friction') as number;
    const entered = this.value('entered') as number;
    if (entered !== this.seen) {
      const delta = entered - this.seen;
      this.seen = entered;
      if (delta > 0) {
        const v = toppleCheck({ speed: this.value('speed') as number, width: this.value('width') as number, height: this.value('height') as number, friction, place: this.place() });
        this.output('checked', (this.value('checked') as number) + 1);
        if (delta > 1) this.output('unchecked', (this.value('unchecked') as number) + delta - 1);
        if (v.topple) this.output('toppled', (this.value('toppled') as number) + 1);
        if (v.slide) this.output('slid', (this.value('slid') as number) + 1);
        this.output('lastTopple', v.topple);
        this.output('lastSlide', v.slide);
        this.output('lastAcceleration', v.acceleration);
      }
    }
    const ahead = this.value('aheadEntered') as number;
    if (ahead !== this.seenAhead) {
      const delta = ahead - this.seenAhead;
      this.seenAhead = ahead;
      if (delta > 0) {
        const v = toppleCheck({ speed: 0, width: this.value('aheadWidth') as number, height: this.value('aheadHeight') as number, friction, place: this.place() });
        this.held.push({ n: ahead, speed: v.maxSpeed * (this.value('safety') as number), until: null });
      }
    }
    // Each slow box: kept until it has reached the curve (by count) and `hold` seconds more.
    const hold = this.value('hold') as number;
    for (const h of this.held) if (h.until === null && this.seen >= h.n) h.until = this.time + hold;
    this.held = this.held.filter((h) => h.until === null || this.time < h.until - 1e-9);
    let rec = this.value('nominalSpeed') as number;
    for (const h of this.held) rec = Math.min(rec, h.speed);
    this.output('recommendedSpeed', rec);
  }

  protected advance(t: number, h: number): CosimStepResult {
    this.time = t + h;
    return stepDone(this.time);
  }

  protected override saveExtra(): Extra {
    return { seen: this.seen, seenAhead: this.seenAhead, held: this.held.map((h) => ({ ...h })) };
  }

  protected override restoreExtra(extra: unknown): void {
    const e = extra as Extra;
    this.seen = e.seen;
    this.seenAhead = e.seenAhead;
    this.held = e.held.map((h) => ({ ...h }));
  }
}
