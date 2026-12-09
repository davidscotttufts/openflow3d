import { type CollisionWorld, cylinder } from '../core/collide/index.js';

/** Walking in first person: eye height, body size and pace, metres and seconds. */
export interface WalkOptions {
  /** Eye height above the floor. Default 1.6. */
  eyeHeight?: number;
  /** Body radius kept clear of equipment and walls. Default 0.3. */
  radius?: number;
  /** Walking pace in m/s. Default 1.4; Shift doubles it. */
  pace?: number;
  /** Things lower than this are stepped over (floor markings, lane strips, pallets on the floor). Default 0.3. */
  step?: number;
}

const DEFAULTS: Required<WalkOptions> = { eyeHeight: 1.6, radius: 0.3, pace: 1.4, step: 0.3 };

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
  for (const k of Object.keys(opts)) if (!(k in DEFAULTS)) console.warn(`openflow3d: walk: unknown option "${k}" (options: eyeHeight, radius, pace, step)`);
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
 * convention: 0 faces +x, π/2 faces +z. No three.js: `FlowView` reads `x`,
 * `z`, `yaw`, `pitch` and `eye` to place its camera.
 */
export class Walker {
  x = 0;
  z = 0;
  yaw = 0;
  /** Gaze up (+) or down (−) in radians. */
  pitch = 0;
  readonly opts: Required<WalkOptions>;
  private readonly body;
  private glide: { x: number; z: number } | null = null;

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

  /** True when the body fits at (x, z). */
  free(x: number, z: number): boolean {
    return !this.world?.blocked(this.body, { x, y: this.opts.step, z }, passable);
  }

  /**
   * Stand at the free spot nearest (x, z), searching outward up to `reach`
   * metres. Returns false (and stays put) when there is none.
   */
  placeNear(x: number, z: number, reach = 30): boolean {
    const p = this.nearestFree(x, z, reach);
    if (!p) return false;
    this.x = p.x;
    this.z = p.z;
    this.glide = null;
    return true;
  }

  /** The free spot nearest (x, z), or null when none is within `reach`. */
  nearestFree(x: number, z: number, reach = 30): { x: number; z: number } | null {
    if (this.free(x, z)) return { x, z };
    const d = Math.max(0.1, this.opts.radius / 2);
    for (let r = d; r <= reach; r += d) {
      const n = Math.max(8, Math.ceil((2 * Math.PI * r) / d));
      for (let i = 0; i < n; i++) {
        const a = (i / n) * 2 * Math.PI;
        const px = x + Math.cos(a) * r;
        const pz = z + Math.sin(a) * r;
        if (this.free(px, pz)) return { x: px, z: pz };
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
      if (this.free(this.x + sx, this.z + sz)) {
        this.x += sx;
        this.z += sz;
      } else if (sx && this.free(this.x + sx, this.z)) this.x += sx;
      else if (sz && this.free(this.x, this.z + sz)) this.z += sz;
      else break;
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
