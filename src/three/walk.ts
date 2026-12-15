import { type CollisionWorld, cylinder } from '../core/collide/index.js';
import { warnUnknownKeys } from '../core/equipment/check.js';

/** Walking in first person: eye height, body size and pace, metres and seconds. */
export interface WalkOptions {
  /** Eye height above the floor. Default 1.6. */
  eyeHeight?: number;
  /** Body radius kept clear of equipment and walls. Default 0.3. */
  radius?: number;
  /** Walking pace in m/s. Default 2.8; Shift doubles it. */
  pace?: number;
  /** Things lower than this are stepped over (floor markings, lane strips, pallets on the floor). Default 0.3. */
  step?: number;
}

const DEFAULTS: Required<WalkOptions> = { eyeHeight: 1.6, radius: 0.3, pace: 2.8, step: 0.3 };

/**
 * Somewhere to stand above the floor: a flat `deck` (a rectangle at height
 * `y`, such as a mezzanine or a platform) or a straight `stair` flight from
 * one end to the other, `width` metres wide. A walker climbs a stair as a
 * ramp and never walks off an edge higher than its `step`.
 */
export type WalkSurface =
  | { kind: 'deck'; x0: number; z0: number; x1: number; z1: number; y: number }
  | { kind: 'stair'; from: { x: number; y: number; z: number }; to: { x: number; y: number; z: number }; width: number };

/** The height of `s` at (x, z), or null when (x, z) is not on it. */
export function surfaceHeight(s: WalkSurface, x: number, z: number): number | null {
  if (s.kind === 'deck') return x >= s.x0 && x <= s.x1 && z >= s.z0 && z <= s.z1 ? s.y : null;
  const { from: a, to: b } = s;
  const lx = b.x - a.x, lz = b.z - a.z, len = Math.hypot(lx, lz);
  const t = ((x - a.x) * lx + (z - a.z) * lz) / (len * len);
  if (!(t >= 0 && t <= 1) || Math.abs((x - a.x) * lz - (z - a.z) * lx) / len > s.width / 2) return null;
  return a.y + (b.y - a.y) * t;
}

const finite = (...v: unknown[]) => v.every((n) => typeof n === 'number' && Number.isFinite(n));
const point = (p: unknown) => typeof p === 'object' && p !== null && finite((p as { x: unknown }).x, (p as { y: unknown }).y, (p as { z: unknown }).z);

/** Checks a walk surface, naming what is wrong. */
function checkSurface(s: WalkSurface, i: number): WalkSurface {
  const bad = (why: string) => new RangeError(`Walker.setSurfaces: surface ${i} ${why}, got ${JSON.stringify(s)?.slice(0, 120)}`);
  if (s?.kind === 'deck') {
    if (!finite(s.x0, s.z0, s.x1, s.z1, s.y) || s.x1 <= s.x0 || s.z1 <= s.z0) throw bad('must be { kind: "deck", x0, z0, x1, z1, y } with x0 < x1 and z0 < z1');
  } else if (s?.kind === 'stair') {
    if (!point(s.from) || !point(s.to) || !finite(s.width) || s.width <= 0 || Math.hypot(s.to.x - s.from.x, s.to.z - s.from.z) < 0.1) throw bad('must be { kind: "stair", from: { x, y, z }, to: { x, y, z }, width } with width > 0 and ends 0.1 m or more apart');
  } else throw bad('must have kind "deck" or "stair"');
  return s;
}

/** Turn rate for the keyboard, radians per second. */
const TURN = 1.8;
/** Looking further up or down than this would tip the view over. */
const MAX_PITCH = 1.35;

const num = (k: string, v: unknown, min: number, max: number): number => {
  if (!(typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max)) throw new RangeError(`walk: ${k} must be a finite number from ${min} to ${max}, got ${String(v)}`);
  return v;
};

/** Checks and fills in walk options. */
export function walkOptions(opts: WalkOptions = {}): Required<WalkOptions> {
  // null means the defaults, as undefined does (FlowView's option check skips it too).
  if ((opts as WalkOptions | null) == null) opts = {};
  if (typeof opts !== 'object' || Array.isArray(opts)) throw new TypeError(`walk must be an object of options (eyeHeight, radius, pace, step), got ${typeof opts}`);
  // As FlowView's own options: with the likely one for a typo.
  warnUnknownKeys((m) => console.warn(`openflow3d: ${m}`), 'walk', opts, Object.keys(DEFAULTS));
  const o = { ...DEFAULTS, ...opts };
  num('eyeHeight', o.eyeHeight, 0.2, 10);
  num('radius', o.radius, 0.05, 5);
  num('pace', o.pace, 0.1, 20);
  num('step', o.step, 0, 5);
  if (o.step >= o.eyeHeight) throw new RangeError(`walk: step (${o.step}) must be lower than eyeHeight (${o.eyeHeight})`);
  return o;
}

/** Vehicle lanes are strips kept clear for vehicles to drive in, not things in a walker's way. */
const passable = (id: string): boolean => /#lane\d+$/.test(id);

/**
 * A person walking on the floor among fixed equipment: position, heading and
 * gaze, with moves that stop at (and slide along) anything in a `CollisionWorld`
 * between ankle and head height. Heading `yaw` follows the simulation's
 * convention: 0 faces +x, π/2 faces +z. Stairs and decks (`setSurfaces`) take
 * the walker up and down; `y` is the height of its feet. No three.js:
 * `FlowView` reads `x`, `y`, `z`, `yaw`, `pitch` and `eye` to place its camera.
 */
export class Walker {
  x = 0;
  /** Height of the feet: 0 on the floor, more on a stair or deck. */
  y = 0;
  z = 0;
  yaw = 0;
  /** Gaze up (+) or down (−) in radians. */
  pitch = 0;
  readonly opts: Required<WalkOptions>;
  private readonly body;
  private glide: { x: number; z: number } | null = null;
  private surfaces: readonly WalkSurface[] = [];

  constructor(
    public world: CollisionWorld | null,
    opts: WalkOptions = {},
  ) {
    this.opts = walkOptions(opts);
    this.body = cylinder(this.opts.radius, this.opts.eyeHeight + 0.15 - this.opts.step);
  }

  /** Eye height above the floor. */
  get eye(): number {
    return this.opts.eyeHeight;
  }

  /** Stairs and decks to walk on, besides the floor (replaces any before). */
  setSurfaces(surfaces: readonly WalkSurface[]): void {
    if (!Array.isArray(surfaces)) throw new TypeError('Walker.setSurfaces: surfaces must be a list of stairs and decks');
    this.surfaces = surfaces.map(checkSurface);
    // Feet on a deck or stair that went away: stand on what is under them now.
    let g = 0;
    for (const s of this.surfaces) {
      const h = surfaceHeight(s, this.x, this.z);
      if (h !== null && h <= this.y + this.opts.step) g = Math.max(g, h);
    }
    this.y = g;
  }

  /**
   * Where the feet would be at (x, z) for a walker whose feet are at `from`:
   * the highest floor, stair or deck within a `step` up, or null when the body
   * doesn't fit, the drop is more than a `step` (a deck's edge) or a stair or
   * deck is in the way between step and head height.
   */
  standAt(x: number, z: number, from = this.y): number | null {
    const { step, eyeHeight } = this.opts;
    let g = 0;
    for (const s of this.surfaces) {
      const h = surfaceHeight(s, x, z);
      if (h === null) continue;
      if (h <= from + step) g = Math.max(g, h);
      else if (h < from + eyeHeight + 0.15) return null;
    }
    if (g < from - step) return null;
    return this.world?.blocked(this.body, { x, y: g + step, z }, passable) ? null : g;
  }

  /** True when the body fits at (x, z), reached from feet at `from`. */
  free(x: number, z: number, from = this.y): boolean {
    return this.standAt(x, z, from) !== null;
  }

  /**
   * Stand at the free spot nearest (x, z), searching outward up to `reach`
   * metres, on the level with feet at `y` (0: the floor). Returns false (and
   * stays put) when there is none.
   */
  placeNear(x: number, z: number, reach = 30, y = 0): boolean {
    const p = this.nearestFree(x, z, reach, y);
    if (!p) return false;
    this.x = p.x;
    this.z = p.z;
    this.y = this.standAt(p.x, p.z, y)!;
    this.glide = null;
    return true;
  }

  /** The free spot nearest (x, z), reached from feet at `from`, or null when none is within `reach`. */
  nearestFree(x: number, z: number, reach = 30, from = this.y): { x: number; z: number } | null {
    const free = (px: number, pz: number) => this.free(px, pz, from);
    if (free(x, z)) return { x, z };
    const d = Math.max(0.1, this.opts.radius / 2);
    for (let r = d; r <= reach; r += d) {
      const n = Math.max(8, Math.ceil((2 * Math.PI * r) / d));
      for (let i = 0; i < n; i++) {
        const a = (i / n) * 2 * Math.PI;
        const px = x + Math.cos(a) * r;
        const pz = z + Math.sin(a) * r;
        if (free(px, pz)) return { x: px, z: pz };
      }
    }
    return null;
  }

  /**
   * Move `forward` and `side` metres (side: + is to the right) relative to the
   * heading. A blocked move slides along what is in the way. Returns the
   * distance actually moved.
   */
  move(forward: number, side: number): number {
    const c = Math.cos(this.yaw);
    const s = Math.sin(this.yaw);
    const dx = c * forward - s * side;
    const dz = s * forward + c * side;
    return this.shift(dx, dz);
  }

  /** Move by (dx, dz) in world metres, sliding along obstacles; long moves go in body-sized steps. */
  shift(dx: number, dz: number): number {
    const x0 = this.x;
    const z0 = this.z;
    const n = Math.max(1, Math.ceil(Math.hypot(dx, dz) / (this.opts.radius * 0.5)));
    const sx = dx / n;
    const sz = dz / n;
    for (let i = 0; i < n; i++) {
      const tries: [number, number][] = [[sx, sz]];
      if (sx) tries.push([sx, 0]);
      if (sz) tries.push([0, sz]);
      const ok = tries.find(([ax, az]) => {
        const g = this.standAt(this.x + ax, this.z + az);
        if (g === null) return false;
        this.x += ax;
        this.z += az;
        this.y = g;
        return true;
      });
      if (!ok) break;
    }
    return Math.hypot(this.x - x0, this.z - z0);
  }

  /** Turn by `yaw` radians (+ turns right, towards +z from +x) and tilt the gaze by `pitch`. */
  look(yaw: number, pitch = 0): void {
    this.yaw = wrap(this.yaw + yaw);
    this.pitch = Math.max(-MAX_PITCH, Math.min(MAX_PITCH, this.pitch + pitch));
  }

  /** Face the point (x, z). */
  face(x: number, z: number): void {
    if (Math.hypot(x - this.x, z - this.z) > 1e-6) this.yaw = Math.atan2(z - this.z, x - this.x);
  }

  /** Start walking to (x, z) on its own (a tap on the floor); keys or `stop` cancel it. */
  goTo(x: number, z: number): boolean {
    const p = this.nearestFree(x, z, 3);
    if (!p) return false;
    this.glide = p;
    return true;
  }

  /** True while walking to a tapped spot. */
  get gliding(): boolean {
    return this.glide !== null;
  }

  stop(): void {
    this.glide = null;
  }

  /**
   * Advance `dt` seconds of held input: `forward`, `side` and `turn` are each
   * −1, 0 or 1; `hurry` doubles the pace. Without input, continues a glide.
   * Returns true when anything moved.
   */
  step(dt: number, input: { forward: number; side: number; turn: number; hurry?: boolean }): boolean {
    const pace = this.opts.pace * (input.hurry ? 2 : 1);
    if (input.forward || input.side || input.turn) {
      this.glide = null;
      if (input.turn) this.look(input.turn * TURN * dt);
      const len = Math.hypot(input.forward, input.side) || 1;
      if (input.forward || input.side) this.move((input.forward / len) * pace * dt, (input.side / len) * pace * dt);
      return true;
    }
    const g = this.glide;
    if (!g) return false;
    const dx = g.x - this.x;
    const dz = g.z - this.z;
    const d = Math.hypot(dx, dz);
    // Glides go at a brisk pace and ease in over the last metre.
    const v = Math.min(d, Math.max(0.3, Math.min(1, d)) * pace * 2 * dt);
    const turnTo = Math.atan2(dz, dx);
    if (d > 0.5) this.yaw = wrap(this.yaw + wrap(turnTo - this.yaw) * Math.min(1, dt * 6));
    const moved = d > 1e-3 ? this.shift((dx / d) * v, (dz / d) * v) : 0;
    if (d - moved < 0.02 || moved < 1e-4) this.glide = null;
    return true;
  }
}

/** An angle in (−π, π]. */
function wrap(a: number): number {
  a %= 2 * Math.PI;
  if (a > Math.PI) a -= 2 * Math.PI;
  if (a <= -Math.PI) a += 2 * Math.PI;
  return a;
}
