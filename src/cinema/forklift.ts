// How a forklift or an AGV loads one pallet into a trailer, as a pose for every
// moment of its load window: it comes over from where it was, lines up with
// the pallet and drives its forks in under it, lifts it, backs out and turns
// round with it on the spot, drives it to the dock, squares up and drives it
// into the trailer, sets it down in its slot and backs out, forks empty.
//
// Poses are on the ground plane (x, z; heading h with forward = (cos h, −sin h),
// as in the vehicles module). The pose's point is the forks' centre, which is
// the pallet's centre while it is carried. The pallet is picked up from the
// side facing the dock, so while carried its yaw is h + π.

export interface FlatPose {
  x: number;
  z: number;
  h: number;
}

export interface ForkPose extends FlatPose {
  /** How high the pallet's base is above where it was picked up (or set down). */
  lift: number;
  /** The pallet rides on the forks. */
  carried: boolean;
  /** 0 at the pick-up, 1 at the set-down: blends the pallet's height between the two. */
  along: number;
  moving: boolean;
}

interface Seg {
  dur: number;
  at: (u: number) => ForkPose;
}

const fwd = (h: number) => ({ x: Math.cos(h), z: -Math.sin(h) });
const wrap = (a: number) => {
  while (a > Math.PI) a -= 2 * Math.PI;
  while (a < -Math.PI) a += 2 * Math.PI;
  return a;
};
const ease = (u: number) => (u <= 0 ? 0 : u >= 1 ? 1 : u * u * (3 - 2 * u));

/** Speeds: driving, creeping the forks in and out, turning on the spot (rad/s), lifting. */
const DRIVE = 1.6;
const CREEP = 0.7;
const TURN = Math.PI / 4;
const LIFT_S = 1.6;
/** How far the forks start short of the pallet, and how far the vehicle backs out before turning. */
const CLEAR = 1.7;
const BACK = 2.6;
/** From the forks' centre back to the point the vehicle turns about. */
const PIVOT = 1.2;

/** A loading run: the pose at time s after the window opens, and when it has taken the pallet clear of where it stood (s). */
export type ForkRun = ((s: number) => ForkPose) & { leave: number; duration: number };

/** Where a loading run starts, picks up, enters and sets down, and how long it may take. */
export interface ForkRunInput {
  /** Where the vehicle is when the window opens (forks' centre and heading). */
  start: FlatPose;
  /** The pallet where it waits (centre, yaw). */
  pick: FlatPose;
  /** A point just inside the dock door, on the trailer's axis. */
  dock: { x: number; z: number };
  /** The pallet's place in the trailer (centre, yaw); the vehicle arrives heading slot.h − π. */
  slot: FlatPose;
  /** Seconds the run must fit in: a shorter natural run waits at the dock at the end, a longer one is hurried. */
  duration: number;
  /** How high the pallet is lifted off the pick-up (m). Default 0.12. */
  rise?: number;
  /** Carrying height above the pick-up (m). Default `rise`. */
  carry?: number;
}

/**
 * Plan one loading run. The returned function gives the pose at `s` seconds
 * after the window opens; it is pure (same s, same pose), so a scene can seek.
 */
export function forkRun(o: ForkRunInput): ForkRun {
  for (const k of ['start', 'pick', 'slot'] as const) {
    const p = o?.[k];
    if (!p || ![p.x, p.z, p.h].every(Number.isFinite)) throw new RangeError(`forkRun: ${k} must be { x, z, h } with finite numbers`);
  }
  if (!o.dock || ![o.dock.x, o.dock.z].every(Number.isFinite)) throw new RangeError('forkRun: dock must be { x, z } with finite numbers');
  if (!Number.isFinite(o.duration) || o.duration <= 0) throw new RangeError(`forkRun: duration must be a number of seconds > 0, got ${String(o.duration)}`);
  return forkRunOf(o);
}

function forkRunOf(o: ForkRunInput): ForkRun {
  const rise = o.rise ?? 0.12;
  const carryH = o.carry ?? rise;
  const hp = wrap(o.pick.h + Math.PI); // heading while picking: forks toward the pallet from its dock side
  const hd = wrap(o.slot.h + Math.PI); // heading into the trailer
  const f = fwd(hp);
  const A = { x: o.pick.x - f.x * CLEAR, z: o.pick.z - f.z * CLEAR, h: hp };
  const S = { x: o.pick.x, z: o.pick.z, h: hp };
  const R = { x: o.pick.x - f.x * BACK, z: o.pick.z - f.z * BACK, h: hp };
  const segs: Seg[] = [];
  const pose = (p: FlatPose, lift: number, carried: boolean, along: number, moving: boolean): ForkPose => ({ x: p.x, z: p.z, h: p.h, lift, carried, along, moving });
  // Turn on the spot about the vehicle's middle (forks' centre PIVOT ahead of it), or about the pallet.
  const spin = (from: FlatPose, to: number, pivot: number, lift: number, carried: boolean, along: number): Seg => {
    const dh = wrap(to - from.h);
    const fh = fwd(from.h);
    const cx = from.x - fh.x * pivot;
    const cz = from.z - fh.z * pivot;
    return {
      dur: Math.abs(dh) / TURN,
      at: (u) => {
        const h = from.h + dh * ease(u);
        const g = fwd(h);
        return pose({ x: cx + g.x * pivot, z: cz + g.z * pivot, h }, lift, carried, along, true);
      },
    };
  };
  const line = (a: FlatPose, b: FlatPose, speed: number, lift: (u: number) => number, carried: boolean, along: (u: number) => number): Seg => ({
    dur: Math.hypot(b.x - a.x, b.z - a.z) / speed,
    at: (u) => {
      const e = ease(u);
      return pose({ x: a.x + (b.x - a.x) * e, z: a.z + (b.z - a.z) * e, h: a.h }, lift(u), carried, along(u), true);
    },
  });
  const still = (p: FlatPose, dur: number, lift: (u: number) => number, carried: boolean, along: number): Seg => ({ dur, at: (u) => pose(p, lift(u), carried, along, false) });
  const k0 = () => 0;
  // Come over: turn towards a point in line with the pallet on its dock side, drive there, turn to
  // face the pallet, creep the forks in under it.
  const W0 = { x: o.pick.x - f.x * (CLEAR + 2.4), z: o.pick.z - f.z * (CLEAR + 2.4) };
  const toward = (a: FlatPose, b: { x: number; z: number }) => (Math.hypot(b.x - a.x, b.z - a.z) > 0.3 ? Math.atan2(-(b.z - a.z), b.x - a.x) : a.h);
  const go = (a: FlatPose, b: { x: number; z: number }, lift: number, carried: boolean, along: (u: number) => number, pivot: number): FlatPose => {
    const sp = spin(a, toward(a, b), pivot, lift, carried, along(0));
    segs.push(sp);
    const a2 = sp.at(1);
    const b2 = { x: b.x, z: b.z, h: a2.h };
    segs.push(line(a2, b2, DRIVE, () => lift, carried, along));
    return b2;
  };
  let p0 = go(o.start, W0, 0, false, k0, PIVOT);
  const sq = spin(p0, hp, PIVOT, 0, false, 0);
  segs.push(sq);
  segs.push(line(sq.at(1), A, CREEP * 1.5, k0, false, k0));
  segs.push(line(A, S, CREEP, k0, false, k0));
  // Lift it off, back out with it, turn round with it, drive to the dock.
  segs.push(still(S, LIFT_S, (u) => rise * ease(u), true, 0));
  segs.push(line(S, R, CREEP * 1.3, (u) => rise + (carryH - rise) * ease(u), true, k0));
  // In line with its slot's own lane at the dock, so it goes in straight, clear of the pallets beside it.
  const fd = fwd(hd);
  const into = (o.slot.x - o.dock.x) * fd.x + (o.slot.z - o.dock.z) * fd.z;
  const D = { x: o.slot.x - fd.x * into, z: o.slot.z - fd.z * into, h: hd };
  p0 = go(R, D, carryH, true, (u) => 0.3 * u, 0);
  const leaveSeg = segs.length - 1; // turned round and gone to the dock: its place (and the way in front) is clear
  // Square up with the trailer, drive the pallet in to its slot.
  segs.push(spin(p0, hd, 0, carryH, true, 0.3));
  const T = { x: o.slot.x, z: o.slot.z, h: hd };
  segs.push(line(D, T, DRIVE * 0.8, () => carryH, true, (u) => 0.3 + 0.7 * u));
  // Set it down, back out of the trailer (forks out, then all the way to the dock).
  segs.push(still(T, 1.6, (u) => carryH * (1 - ease(u)), true, 1));
  segs.push(line(T, D, DRIVE * 0.9, k0, false, () => 1));
  // Fit to the window: wait at the dock if the run is shorter, hurry if it is longer.
  const natural = segs.reduce((a, g) => a + g.dur, 0);
  const scale = natural > o.duration ? o.duration / natural : 1;
  const ends: number[] = [];
  let acc = 0;
  for (const g of segs) ends.push((acc += g.dur * scale));
  const at = (s: number): ForkPose => {
    if (s <= 0) return segs[0]!.at(0);
    for (let i = 0; i < segs.length; i++) {
      if (s < ends[i]!) {
        const t0 = i ? ends[i - 1]! : 0;
        return segs[i]!.at((s - t0) / (ends[i]! - t0));
      }
    }
    return { ...segs.at(-1)!.at(1), moving: false };
  };
  return Object.assign(at, { leave: ends[leaveSeg]!, duration: ends.at(-1)! });
}

/** Where the vehicle's own origin is, from the forks' centre (it stands PIVOT behind them). */
export function vehicleAt(p: FlatPose, back = PIVOT): { x: number; z: number } {
  const f = fwd(p.h);
  return { x: p.x - f.x * back, z: p.z - f.z * back };
}
