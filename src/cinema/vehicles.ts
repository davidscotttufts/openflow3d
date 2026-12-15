// Truck kinematics for cinematic scenes: a kinematic bicycle model for a
// tractor (or a rigid box truck) and an on-axle trailer behind it, steered by
// pure pursuit along a path, with a steering-angle limit, a steering-rate limit
// and speed slowed for curves. A leg is planned once and then read by time, so
// the truck's pose is a pure function of the clock: no per-frame integration,
// and seeking back gives the same pose as playing forward.
//
// Conventions match three.js on the ground plane: x east, z south, and a
// heading h means the direction (cos h, 0, −sin h), which is three's
// `rotation.y` for an object whose front is +x. (Camera targets use yaw = −h;
// see `vehicleTarget`.)
import type { TargetPose } from './camera.js';

/** A point on the ground plane. */
export interface Pt {
  x: number;
  z: number;
}

/** The dimensions that matter for how a truck moves. */
export interface VehicleGeometry {
  /** Tractor (or rigid truck) wheelbase, steer axle to rear axle (tandem centre), m. */
  L1: number;
  /** Hitch (fifth wheel) ahead of the tractor's rear axle, m. 0 for a rigid truck. */
  c: number;
  /** Trailer wheelbase, kingpin to trailer tandem centre, m. Absent for a rigid truck. */
  L2?: number;
  /** Rear door (the body's frame origin) behind the rear axle it rides on, m. */
  rearOverhang: number;
  /** Largest road-wheel angle, rad, and how fast the wheel may turn, rad per metre travelled. */
  deltaMax: number;
  deltaPerMetre: number;
}

/** A typical tractor with a 13.6 m (48–53 ft class) trailer. */
export const TRACTOR_TRAILER: VehicleGeometry = { L1: 5.15, c: 0.25, L2: 12.1, rearOverhang: 1.6, deltaMax: (40 * Math.PI) / 180, deltaPerMetre: 0.06 };
/** A typical rigid box truck (about 8 m, 26 ft class). */
export const BOX_TRUCK: VehicleGeometry = { L1: 5.9, c: 0, rearOverhang: 1.6, deltaMax: (38 * Math.PI) / 180, deltaPerMetre: 0.07 };

/** A pose of the body that carries the cargo (the trailer, or a rigid truck's box): its rear-door point and heading. */
export interface BodyPose {
  x: number;
  z: number;
  h: number;
}

/** A planned leg, sampled every `ds` metres travelled. Read it with `vehiclePoseAt`. */
export interface VehicleTrajectory {
  ds: number;
  /** Time from the start, s. */
  t: Float64Array;
  /** Rear-door point and heading of the body. */
  x: Float64Array;
  z: Float64Array;
  h: Float64Array;
  /** Tractor heading minus body heading (0 for a rigid truck). */
  phi: Float64Array;
  /** Road-wheel angle. */
  steer: Float64Array;
  /** Distance travelled (always increasing, also when reversing), m. */
  s: Float64Array;
  /** +1 forward, −1 reversing. */
  gear: Int8Array;
  duration: number;
  length: number;
}

/** Articulation beyond which the steering may not fold the rig further. */
const PHI_SOFT = (38 * Math.PI) / 180;

const wrap = (a: number) => {
  while (a > Math.PI) a -= 2 * Math.PI;
  while (a < -Math.PI) a += 2 * Math.PI;
  return a;
};
const dirOf = (h: number): Pt => ({ x: Math.cos(h), z: -Math.sin(h) });
export const headingOf = (dx: number, dz: number) => Math.atan2(-dz, dx);

/** Offset a polyline sideways: + = to the right of the direction of travel. */
export function offsetRight(pts: Pt[], d: number): Pt[] {
  if (pts.length < 2) return pts.map((p) => ({ ...p }));
  return pts.map((p, i) => {
    const a = pts[Math.max(0, i - 1)]!;
    const b = pts[Math.min(pts.length - 1, i + 1)]!;
    let dx = b.x - a.x;
    let dz = b.z - a.z;
    const n = Math.hypot(dx, dz) || 1;
    dx /= n;
    dz /= n;
    // Right of (dx, dz) in x-east / z-south is (−dz, dx).
    return { x: p.x - dz * d, z: p.z + dx * d };
  });
}

/** Resample a polyline every `step` metres (keeps the end point). */
export function resample(pts: Pt[], step: number): Pt[] {
  const out: Pt[] = [{ ...pts[0]! }];
  let carry = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    const L = Math.hypot(b.x - a.x, b.z - a.z);
    let d = step - carry;
    while (d <= L) {
      out.push({ x: a.x + ((b.x - a.x) * d) / L, z: a.z + ((b.z - a.z) * d) / L });
      d += step;
    }
    carry = L - (d - step);
  }
  const last = pts.at(-1)!;
  const o = out.at(-1)!;
  if (Math.hypot(o.x - last.x, o.z - last.z) > 1e-6) out.push({ ...last });
  return out;
}

interface Track {
  /** Tractor rear axle and heading, trailer axle and heading, steer, gear. */
  x1: number[];
  z1: number[];
  h1: number[];
  x2: number[];
  z2: number[];
  h2: number[];
  steer: number[];
}

/** The tractor's rear-axle point for a body pose with the rig straight. */
function axleFromBody(g: VehicleGeometry, b: BodyPose): { p1: Pt; p2: Pt } {
  const d = dirOf(b.h);
  const p2 = { x: b.x + d.x * g.rearOverhang, z: b.z + d.z * g.rearOverhang };
  if (!g.L2) return { p1: p2, p2 };
  const hitch = { x: p2.x + d.x * g.L2, z: p2.z + d.z * g.L2 };
  return { p1: { x: hitch.x - d.x * g.c, z: hitch.z - d.z * g.c }, p2 };
}

/**
 * Drive forward along `path` (tractor rear-axle reference) from a straight rig at `start`,
 * pure pursuit, step `ds`. Stops at the path's end.
 */
function pursue(g: VehicleGeometry, start: BodyPose, path: Pt[], ds: number): Track {
  const ref = resample(path, 0.5);
  const cum = [0];
  for (let i = 1; i < ref.length; i++) cum.push(cum[i - 1]! + Math.hypot(ref[i]!.x - ref[i - 1]!.x, ref[i]!.z - ref[i - 1]!.z));
  const total = cum.at(-1)!;
  const { p1, p2 } = axleFromBody(g, start);
  let x1 = p1.x;
  let z1 = p1.z;
  let h1 = start.h;
  let x2 = p2.x;
  let z2 = p2.z;
  let delta = 0;
  let k = 0; // nearest reference index, only moves forward
  const tr: Track = { x1: [], z1: [], h1: [], x2: [], z2: [], h2: [], steer: [] };
  const push = () => {
    tr.x1.push(x1);
    tr.z1.push(z1);
    tr.h1.push(h1);
    tr.x2.push(x2);
    tr.z2.push(z2);
    tr.h2.push(g.L2 ? headingOf(x1 + Math.cos(h1) * g.c - x2, z1 - Math.sin(h1) * g.c - z2) : h1);
    tr.steer.push(delta);
  };
  push();
  const maxSteps = Math.ceil((total * 3 + 200) / ds);
  for (let step = 0; step < maxSteps; step++) {
    // Progress along the reference.
    {
      // Nearest reference point within the next 60 m (lets a wide swing find the path again).
      let bestD = Infinity;
      let bestK = k;
      for (let j = k; j < ref.length && cum[j]! - cum[k]! < 60; j++) {
        const d = Math.hypot(ref[j]!.x - x1, ref[j]!.z - z1);
        if (d < bestD) {
          bestD = d;
          bestK = j;
        }
      }
      k = bestK;
    }
    const sHere = cum[k]!;
    if (total - sHere < 0.6 && Math.hypot(ref.at(-1)!.x - x1, ref.at(-1)!.z - z1) < 1.2) break;
    // Look-ahead grows with the wheelbase; shorter near the end so the truck lands on it.
    const Ld = Math.max(3, Math.min(g.L1 * 1.6 + 2, total - sHere + 0.5));
    let j = k;
    while (j < ref.length - 1 && cum[j]! - sHere < Ld) j++;
    const tgt = ref[j]!;
    const alpha = wrap(headingOf(tgt.x - x1, tgt.z - z1) - h1);
    const want = Math.max(-g.deltaMax, Math.min(g.deltaMax, Math.atan((2 * g.L1 * Math.sin(alpha)) / Ld)));
    const rate = g.deltaPerMetre * ds;
    let target = want;
    if (g.L2) {
      // Jackknife guard: past PHI_SOFT the steer may not fold the rig further (the articulation
      // rate tan δ / L1 − sin φ / L2 must not grow |φ|), so the truck swings wide instead.
      const phi = wrap(h1 - headingOf(x1 + Math.cos(h1) * g.c - x2, z1 - Math.sin(h1) * g.c - z2));
      if (Math.abs(phi) > PHI_SOFT) {
        const hold = Math.atan((g.L1 * Math.sin(phi)) / g.L2) * (1 - (Math.abs(phi) - PHI_SOFT) * 2);
        if (phi > 0) target = Math.min(target, hold);
        else target = Math.max(target, hold);
      }
    }
    delta += Math.max(-rate, Math.min(rate, target - delta));
    // Bicycle model (rear axle), then the trailer follows its hitch (a tractrix step).
    h1 += (ds / g.L1) * Math.tan(delta);
    x1 += ds * Math.cos(h1);
    z1 -= ds * Math.sin(h1);
    if (g.L2) {
      const hx = x1 + Math.cos(h1) * g.c;
      const hz = z1 - Math.sin(h1) * g.c;
      const dx = hx - x2;
      const dz = hz - z2;
      const n = Math.hypot(dx, dz) || 1;
      x2 = hx - (dx / n) * g.L2;
      z2 = hz - (dz / n) * g.L2;
    } else {
      x2 = x1;
      z2 = z1;
    }
    push();
  }
  return tr;
}

/** Body (rear door) pose from a track sample. */
function bodyAt(g: VehicleGeometry, tr: Track, i: number): BodyPose {
  const h = tr.h2[i]!;
  const d = dirOf(h);
  return { x: tr.x2[i]! - d.x * g.rearOverhang, z: tr.z2[i]! - d.z * g.rearOverhang, h };
}

export interface PlanLegInput {
  geom: VehicleGeometry;
  /** Where the body starts (rig straight) and must end. */
  start: BodyPose;
  end: BodyPose;
  /** Road path between them (centre lines); the truck keeps `lane` metres to the right of it. */
  road: Pt[];
  /** How the end is reached: driven forward into it, or reversed into it (a dock door, an alley). */
  arrive: 'forward' | 'reverse';
  /** Keep this far right of the road's centre line, m (negative: to the left, for left-hand traffic). Default 1.8. */
  lane?: number;
  /** Total time the leg must take, s. */
  duration: number;
  /** Lateral acceleration limit, m/s². Default 1.5. */
  aLat?: number;
  /** How far the rig pulls straight out of `start` before it turns, m. Default 12. */
  exitStraight?: number;
  /** With `arrive: 'reverse'`, how far it backs straight into `end` after its last turn, m. Default about 0.55 of the rig's length plus 6. */
  entryStraight?: number;
}

/**
 * Plan one leg. The rig pulls straight out of its start pose, keeps right along the road, and
 * either pulls straight in to the end pose, or drives past and reverses into it (the reverse is
 * the time reverse of driving straight out of it, which a trailer does stably). Any small error
 * left at the end is spread over the last 30 m so the rig stops exactly at `end`.
 */
export function planLeg(o: PlanLegInput): VehicleTrajectory {
  checkLeg(o);
  const g = o.geom;
  const ds = 0.4;
  const lane = o.lane ?? 1.8;
  const rigLen = g.rearOverhang + (g.L2 ?? 0) + g.L1;
  const sd = dirOf(o.start.h);
  const ed = dirOf(o.end.h);
  const s0 = axleFromBody(g, o.start).p1;
  const e0 = axleFromBody(g, o.end).p1;
  // The reverse-in: plan driving straight out of the end pose, then onto the road, and reverse it.
  let tail: Track | null = null;
  let roadEnd: Pt = e0;
  if (o.arrive === 'reverse') {
    // The street direction: along the road's last stretch, turned onto the end's cross axis.
    const r = o.road;
    const last = r.length > 1 ? { x: r.at(-1)!.x - r.at(-2)!.x, z: r.at(-1)!.z - r.at(-2)!.z } : { x: 1, z: 0 };
    // Perpendicular to the alley, in the road's direction of travel.
    let st = { x: -ed.z, z: ed.x };
    if (st.x * last.x + st.z * last.z < 0) st = { x: -st.x, z: -st.z };
    const straight = o.entryStraight ?? rigLen * 0.55 + 6;
    const out1 = { x: e0.x + ed.x * straight, z: e0.z + ed.z * straight };
    const turnR = g.L1 * 2.6 + (g.L2 ? 6 : 0);
    const out2 = { x: out1.x + ed.x * turnR * 0.6 + st.x * turnR, z: out1.z + ed.z * turnR * 0.6 + st.z * turnR };
    const out3 = { x: out2.x + st.x * (rigLen + 10), z: out2.z + st.z * (rigLen + 10) };
    tail = pursue(g, o.end, [e0, out1, out2, out3], ds);
    const n = tail.x1.length - 1;
    roadEnd = { x: tail.x1[n]!, z: tail.z1[n]! };
  }
  // The forward path: out of the start, the road kept to the right, into the end (or the reverse start).
  const road = offsetRight(resample(o.road, 4), lane);
  const near = (p: Pt, q: Pt, d: number) => Math.hypot(p.x - q.x, p.z - q.z) < d;
  const exit = o.exitStraight ?? 12;
  const startOut = { x: s0.x + sd.x * exit, z: s0.z + sd.z * exit };
  // A straight run in, about a rig length and more, so the trailer is in line before it stops.
  const run = rigLen + 25;
  const endIn = o.arrive === 'forward' ? [{ x: e0.x - ed.x * run, z: e0.z - ed.z * run }, { x: e0.x - ed.x * 10, z: e0.z - ed.z * 10 }] : [];
  const mid = road.filter((p) => !near(p, s0, Math.max(30, exit + 6)) && !near(p, startOut, 18) && !near(p, roadEnd, o.arrive === 'forward' ? run + 15 : 30) && !endIn.some((q) => near(p, q, 15)));
  // The road leaves behind the parked truck: pull forward, then a U-turn to the left at the rig's
  // turning radius (pure pursuit would only circle a point inside its turning circle).
  const turnAround: Pt[] = [];
  const first = mid[0] ?? endIn[0] ?? roadEnd;
  if ((first.x - startOut.x) * sd.x + (first.z - startOut.z) * sd.z < 0) {
    const R = g.L2 ? 17 : g.L1 * 1.9;
    const left = { x: sd.z, z: -sd.x };
    const c = { x: startOut.x + sd.x * 8 + left.x * R, z: startOut.z + sd.z * 8 + left.z * R };
    for (let i = 0; i <= 12; i++) {
      const a = (Math.PI * i) / 12;
      // From the right of the centre (−left) round through the front to the left side.
      const ux = -left.x * Math.cos(a) + sd.x * Math.sin(a);
      const uz = -left.z * Math.cos(a) + sd.z * Math.sin(a);
      turnAround.push({ x: c.x + ux * R, z: c.z + uz * R });
    }
    // Drop road points the U-turn already passes.
    const back = { x: -sd.x, z: -sd.z };
    const tip = turnAround.at(-1)!;
    while (mid.length && (mid[0]!.x - tip.x) * back.x + (mid[0]!.z - tip.z) * back.z < 0) mid.shift();
  }
  const path = [s0, startOut, ...turnAround, ...mid, ...endIn, roadEnd];
  const fwd = pursue(g, o.start, path, ds);
  // Join: forward part, then the reversed tail (gear −1).
  const N1 = fwd.x1.length;
  const tr: Track = { x1: [...fwd.x1], z1: [...fwd.z1], h1: [...fwd.h1], x2: [...fwd.x2], z2: [...fwd.z2], h2: [...fwd.h2], steer: [...fwd.steer] };
  const gear: number[] = new Array(N1).fill(1);
  if (tail) {
    // Make the forward part end on the tail's first (reversed) pose: spread the error back.
    const n = tail.x1.length - 1;
    const want = bodyAt(g, tail, n);
    spreadError(g, tr, 0, N1 - 1, want, 30 / ds);
    for (let i = n - 1; i >= 0; i--) {
      tr.x1.push(tail.x1[i]!);
      tr.z1.push(tail.z1[i]!);
      tr.h1.push(tail.h1[i]!);
      tr.x2.push(tail.x2[i]!);
      tr.z2.push(tail.z2[i]!);
      tr.h2.push(tail.h2[i]!);
      tr.steer.push(tail.steer[i]!);
      gear.push(-1);
    }
  } else spreadError(g, tr, 0, N1 - 1, o.end, 30 / ds);
  return timeIt(g, tr, gear, ds, o.duration, o.aLat ?? 1.5);
}

/** Shift samples [from..to] so sample `to` lands on `want` (body pose), weighted over `span` samples. */
function spreadError(g: VehicleGeometry, tr: Track, from: number, to: number, want: BodyPose, span: number): void {
  const have = bodyAt(g, tr, to);
  const dx = want.x - have.x;
  const dz = want.z - have.z;
  const dh = wrap(want.h - have.h);
  const n = Math.max(1, Math.min(span, to - from));
  for (let i = Math.max(from, to - n); i <= to; i++) {
    const w = (i - (to - n)) / n;
    const s = w * w * (3 - 2 * w);
    tr.x1[i] = tr.x1[i]! + dx * s;
    tr.z1[i] = tr.z1[i]! + dz * s;
    tr.x2[i] = tr.x2[i]! + dx * s;
    tr.z2[i] = tr.z2[i]! + dz * s;
    tr.h1[i] = tr.h1[i]! + dh * s;
    tr.h2[i] = tr.h2[i]! + dh * s;
  }
  // The body heading at the very end is exact; keep the tractor straight with it.
  tr.h1[to] = want.h + wrap(tr.h1[to]! - tr.h2[to]!);
  tr.h2[to] = want.h;
}

/** Speeds: slowed for curvature and gear changes, accelerations limited; then scaled to the duration. */
function timeIt(g: VehicleGeometry, tr: Track, gear: number[], ds: number, duration: number, aLat: number): VehicleTrajectory {
  const N = tr.x1.length;
  const length = (N - 1) * ds;
  const cruise = Math.min(25, Math.max(4, (length / Math.max(1, duration)) * 1.25));
  const v = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    const kappa = Math.abs(Math.tan(tr.steer[i]!)) / g.L1;
    let cap = kappa > 1e-6 ? Math.sqrt(aLat / kappa) : cruise;
    if (gear[i] === -1) cap = Math.min(cap, 1.3);
    v[i] = Math.min(cruise, cap);
  }
  v[0] = 0;
  v[N - 1] = 0;
  for (let i = 1; i < N; i++) if (gear[i] !== gear[i - 1]) v[i] = v[i - 1] = 0;
  const acc = 0.7;
  const brake = 1.6;
  for (let i = 1; i < N; i++) v[i] = Math.min(v[i]!, Math.sqrt(v[i - 1]! ** 2 + 2 * acc * ds));
  for (let i = N - 2; i >= 0; i--) v[i] = Math.min(v[i]!, Math.sqrt(v[i + 1]! ** 2 + 2 * brake * ds));
  const t = new Float64Array(N);
  for (let i = 1; i < N; i++) t[i] = t[i - 1]! + (2 * ds) / Math.max(0.15, v[i - 1]! + v[i]!);
  const k = t[N - 1]! > 0 ? duration / t[N - 1]! : 1;
  for (let i = 0; i < N; i++) t[i] = t[i]! * k;
  const out: VehicleTrajectory = {
    ds,
    t,
    x: new Float64Array(N),
    z: new Float64Array(N),
    h: new Float64Array(N),
    phi: new Float64Array(N),
    steer: Float64Array.from(tr.steer),
    s: new Float64Array(N),
    gear: Int8Array.from(gear),
    duration,
    length,
  };
  for (let i = 0; i < N; i++) {
    const b = bodyAt(g, tr, i);
    out.x[i] = b.x;
    out.z[i] = b.z;
    out.h[i] = b.h;
    out.phi[i] = g.L2 ? wrap(tr.h1[i]! - tr.h2[i]!) : 0;
    out.s[i] = i * ds;
  }
  return out;
}

export interface VehiclePose extends BodyPose {
  phi: number;
  steer: number;
  /** Distance travelled since the leg began (for wheel spin). */
  s: number;
  gear: number;
}

/** The pose at time `tau` (seconds from the leg's start), clamped to the leg. Pure: same input, same pose. */
export function vehiclePoseAt(tr: VehicleTrajectory, tau: number): VehiclePose {
  const N = tr.t.length;
  if (tau <= 0) return sampleAt(tr, 0, 0);
  if (tau >= tr.t[N - 1]!) return sampleAt(tr, N - 1, 0);
  let lo = 0;
  let hi = N - 1;
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (tr.t[m]! <= tau) lo = m;
    else hi = m;
  }
  const span = tr.t[hi]! - tr.t[lo]!;
  return sampleAt(tr, lo, span > 0 ? (tau - tr.t[lo]!) / span : 0);
}

function sampleAt(tr: VehicleTrajectory, i: number, f: number): VehiclePose {
  const j = Math.min(tr.t.length - 1, i + 1);
  const l = (a: Float64Array) => a[i]! + (a[j]! - a[i]!) * f;
  const la = (a: Float64Array) => a[i]! + wrap(a[j]! - a[i]!) * f;
  return { x: l(tr.x), z: l(tr.z), h: la(tr.h), phi: la(tr.phi), steer: l(tr.steer), s: l(tr.s), gear: tr.gear[i]! };
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function checkLeg(o: PlanLegInput): void {
  if (!o || typeof o !== 'object') throw new TypeError('planLeg: options must be an object');
  const g = o.geom;
  if (!g || !finite(g.L1) || g.L1 <= 0 || !finite(g.c) || !finite(g.rearOverhang) || !finite(g.deltaMax) || g.deltaMax <= 0 || !finite(g.deltaPerMetre) || g.deltaPerMetre <= 0 || (g.L2 !== undefined && (!finite(g.L2) || g.L2 <= 0)))
    throw new RangeError('planLeg: geom needs L1 > 0, c, rearOverhang, deltaMax > 0, deltaPerMetre > 0 and, for a trailer, L2 > 0 (see TRACTOR_TRAILER)');
  for (const k of ['start', 'end'] as const) {
    const b = o[k];
    if (!b || !finite(b.x) || !finite(b.z) || !finite(b.h)) throw new RangeError(`planLeg: ${k} must be { x, z, h } with finite numbers`);
  }
  if (!Array.isArray(o.road) || o.road.some((p) => !p || !finite(p.x) || !finite(p.z))) throw new RangeError('planLeg: road must be a list of { x, z } points');
  if (o.arrive !== 'forward' && o.arrive !== 'reverse') throw new RangeError(`planLeg: arrive must be 'forward' or 'reverse', got ${String(o.arrive)}`);
  if (!finite(o.duration) || o.duration <= 0) throw new RangeError(`planLeg: duration must be a number of seconds > 0, got ${String(o.duration)}`);
  if (o.lane !== undefined && !finite(o.lane)) throw new RangeError('planLeg: lane must be a finite number of metres');
  if (o.aLat !== undefined && (!finite(o.aLat) || o.aLat <= 0)) throw new RangeError('planLeg: aLat must be > 0');
  for (const k of ['exitStraight', 'entryStraight'] as const) if (o[k] !== undefined && (!finite(o[k]) || o[k]! < 0)) throw new RangeError(`planLeg: ${k} must be a number of metres ≥ 0`);
}

/** The direction a heading points, on the ground. */
export const headingDir = (h: number): Pt => dirOf(h);

/**
 * A camera target for a body pose (see `Aim` in the camera module): the middle
 * of the body, `height` metres up, facing the way the rig faces. `bodyLength`
 * is how far ahead of the rear door its middle is, doubled.
 */
export function vehicleTarget(p: BodyPose, bodyLength = 13.6, height = 2): TargetPose {
  const d = dirOf(p.h);
  return { x: p.x + (d.x * bodyLength) / 2, y: height, z: p.z + (d.z * bodyLength) / 2, yaw: -p.h };
}

/**
 * Where the tractor is for a body pose: its rear axle (the fifth wheel `c`
 * behind the kingpin) and heading, from the articulation `phi`. For a rigid
 * truck, the rear axle and the body's heading.
 */
export function tractorPose(g: VehicleGeometry, p: BodyPose & { phi: number }): { x: number; z: number; h: number } {
  const d = dirOf(p.h);
  const axle2 = { x: p.x + d.x * g.rearOverhang, z: p.z + d.z * g.rearOverhang };
  if (!g.L2) return { x: axle2.x, z: axle2.z, h: p.h };
  const hitch = { x: axle2.x + d.x * g.L2, z: axle2.z + d.z * g.L2 };
  const h1 = p.h + p.phi;
  const d1 = dirOf(h1);
  return { x: hitch.x - d1.x * g.c, z: hitch.z - d1.z * g.c, h: h1 };
}

/** What `planDocking` needs: the dock door, the way in, and how long the manoeuvre takes. */
export interface DockingInput {
  geom?: VehicleGeometry;
  /**
   * The docked pose: the body's rear door at the dock face, heading away from
   * the building (the way the cab points when docked).
   */
  dock: BodyPose;
  /** Where the rig starts (rig straight). Default: on the approach road, a rig length and more from the door. */
  start?: BodyPose;
  /** The yard road to the door (centre line), ending near the door. Default: a straight line from the start. */
  road?: Pt[];
  /** Seconds the whole arrival takes. */
  duration: number;
  lane?: number;
  /** How far the rig backs straight onto the door after its last turn, m (a dock well's length, say). Default about 0.55 of the rig's length plus 6. */
  straight?: number;
}

/**
 * Plan a truck arriving at a dock door and reversing onto it: it drives along
 * the yard road, past the door, then backs the trailer straight onto the dock
 * (the reverse is the time reverse of pulling straight out, which a trailer
 * does stably). It ends exactly at `dock`. Read it with `vehiclePoseAt`.
 */
export function planDocking(o: DockingInput): VehicleTrajectory {
  const g = o.geom ?? TRACTOR_TRAILER;
  const d = dirOf(o.dock.h);
  // The road runs across the dock's apron; by default from one side to the other.
  const across = { x: -d.z, z: d.x };
  const rigLen = g.rearOverhang + (g.L2 ?? 0) + g.L1;
  const reach = (o.straight ?? rigLen * 0.55 + 6) + rigLen + 14;
  const apron = { x: o.dock.x + d.x * reach, z: o.dock.z + d.z * reach };
  const start = o.start ?? { x: apron.x - across.x * 80, z: apron.z - across.z * 80, h: headingOf(across.x, across.z) };
  const road = o.road ?? [{ x: start.x, z: start.z }, { x: apron.x, z: apron.z }, { x: apron.x + across.x * 60, z: apron.z + across.z * 60 }];
  return planLeg({ geom: g, start, end: o.dock, road, arrive: 'reverse', duration: o.duration, lane: o.lane ?? 0, ...(o.straight !== undefined ? { entryStraight: o.straight } : {}) });
}

/**
 * Plan a truck pulling away from a dock door: straight out, then along the
 * yard road to `exit`. The reverse of `planDocking` in spirit, driven forward.
 */
export function planDeparture(o: { geom?: VehicleGeometry; dock: BodyPose; exit: BodyPose; road?: Pt[]; duration: number; lane?: number; straight?: number }): VehicleTrajectory {
  const g = o.geom ?? TRACTOR_TRAILER;
  const d = dirOf(o.dock.h);
  // Straight out past the apron, then along the yard to the exit.
  const out = (o.straight ?? 12) + g.L1 + (g.L2 ?? 0) + 12;
  const road = o.road ?? [{ x: o.dock.x, z: o.dock.z }, { x: o.dock.x + d.x * out, z: o.dock.z + d.z * out }, { x: o.exit.x, z: o.exit.z }];
  return planLeg({ geom: g, start: o.dock, end: o.exit, road, arrive: 'forward', duration: o.duration, lane: o.lane ?? 0, ...(o.straight !== undefined ? { exitStraight: o.straight } : {}) });
}

// ------------------------------------------------------------------ roads

/** A road network: named junctions and two-way (or one-way) roads between them. */
export class RoadGraph {
  private readonly nodes = new Map<string, Pt>();
  private readonly adj = new Map<string, { to: string; cost: number }[]>();

  /** Add a junction. */
  node(id: string, at: Pt): this {
    if (!finite(at?.x) || !finite(at?.z)) throw new RangeError(`RoadGraph.node("${id}"): at must be { x, z } with finite numbers`);
    this.nodes.set(id, { x: at.x, z: at.z });
    if (!this.adj.has(id)) this.adj.set(id, []);
    return this;
  }

  /** Add a road from `a` to `b` (both ways unless `oneWay`). Its cost is its length times `weight` (default 1). */
  road(a: string, b: string, opts: { oneWay?: boolean; weight?: number } = {}): this {
    const pa = this.nodes.get(a);
    const pb = this.nodes.get(b);
    if (!pa) throw new RangeError(`RoadGraph.road: unknown junction "${a}"`);
    if (!pb) throw new RangeError(`RoadGraph.road: unknown junction "${b}"`);
    const w = opts.weight ?? 1;
    if (!finite(w) || w <= 0) throw new RangeError(`RoadGraph.road: weight must be > 0, got ${String(w)}`);
    const cost = Math.hypot(pb.x - pa.x, pb.z - pa.z) * w;
    this.adj.get(a)!.push({ to: b, cost });
    if (!opts.oneWay) this.adj.get(b)!.push({ to: a, cost });
    return this;
  }

  /** The cheapest route from `a` to `b` (Dijkstra), as junction ids, or null when there is none. Ties go to the road added first. */
  route(a: string, b: string): string[] | null {
    if (!this.nodes.has(a)) throw new RangeError(`RoadGraph.route: unknown junction "${a}"`);
    if (!this.nodes.has(b)) throw new RangeError(`RoadGraph.route: unknown junction "${b}"`);
    const dist = new Map<string, number>([[a, 0]]);
    const prev = new Map<string, string>();
    const done = new Set<string>();
    // A small graph: a linear scan for the nearest open junction is plenty, and keeps the order stable.
    for (;;) {
      let u: string | null = null;
      let best = Infinity;
      for (const [id, d] of dist) if (!done.has(id) && d < best) (best = d), (u = id);
      if (u === null) return null;
      if (u === b) break;
      done.add(u);
      for (const e of this.adj.get(u)!) {
        const nd = best + e.cost;
        if (nd < (dist.get(e.to) ?? Infinity)) {
          dist.set(e.to, nd);
          prev.set(e.to, u);
        }
      }
    }
    const path = [b];
    while (path[0] !== a) path.unshift(prev.get(path[0]!)!);
    return path;
  }

  /** The route from `a` to `b` as points (for `planLeg`'s road), or null. */
  path(a: string, b: string): Pt[] | null {
    const r = this.route(a, b);
    return r && r.map((id) => ({ ...this.nodes.get(id)! }));
  }
}
