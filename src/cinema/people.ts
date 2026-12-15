// People who walk, carry, push and lift along a planned path, as pure
// functions of time: the clip is posed at t, then the IK rig puts the hands on
// what they hold. Works with the figures of the `operator` model slot
// (human-male.glb, human-female.glb, robot.glb) and any rig with the same bones.
import { type AnimationClip, AnimationMixer, Group, type Object3D, Vector3 } from 'three';
import { wrapAngle } from './math.js';
import type { Pt } from './vehicles.js';
import { type HoldTarget, Rig, type RigPose, carryPose, liftPose, pushPose } from './rig.js';

/** What a person does along their path. */
export type PersonAction = 'walk' | 'carry' | 'push';

export interface PersonOptions {
  /** The figure, front along +X, standing on y = 0 (as openflow3d places people), and its clips. */
  object: Object3D;
  animations?: readonly AnimationClip[];
  /** The walk, work and idle clip names. Default 'Walk', 'Work', 'Idle'. */
  clips?: { walk?: string; work?: string; idle?: string };
  /** Where they walk: points on the floor, in order. */
  path: readonly Pt[];
  /** Simulation time they set off. Default 0. */
  start?: number;
  /** Walking speed, m/s. Default 1.3. */
  speed?: number;
  /** Walk back and forth (there and back again) for as long as the scene runs. Default false: stand at the end. */
  loop?: boolean;
  /** What they do on the way. Default 'walk'. */
  action?: PersonAction;
  /** The size of the box carried, m: length, height, width across the hands. Default 0.4 × 0.3 × 0.4. */
  box?: { length?: number; height?: number; width?: number };
  /** For 'push': what they push, with its origin on the floor under the handles and its handles at (−0.35, 1.0, ±0.22), front +X. */
  cart?: Object3D | null;
}

/** A person posed from the time: `update(t)` each frame (or pass it to `attachCinema` as an actor). */
export interface Person {
  /** The figure (and the box or cart), to add to the scene. */
  group: Group;
  update(t: number): void;
  /** Where they are at t (without drawing): for camera targets. */
  at(t: number): { x: number; y: number; z: number; yaw: number; moving: boolean };
}

/** Distance along a path and its total length. */
function lengths(path: readonly Pt[]): number[] {
  const cum = [0];
  for (let i = 1; i < path.length; i++) cum.push(cum[i - 1]! + Math.hypot(path[i]!.x - path[i - 1]!.x, path[i]!.z - path[i - 1]!.z));
  return cum;
}

/**
 * Make a person who walks `path` from time `start`, carrying a box or pushing
 * a cart if asked. Every pose is a function of t: the Walk clip runs at the
 * pace of the ground (so feet don't slide much), hands are put on the load by
 * IK, and the heading turns smoothly over the half metre either side of a corner.
 */
export function makePerson(o: PersonOptions): Person {
  if (!Array.isArray(o.path) || o.path.length < 1 || o.path.some((p) => !Number.isFinite(p?.x) || !Number.isFinite(p?.z))) throw new RangeError('makePerson: path must be a list of { x, z } points');
  const speed = o.speed ?? 1.3;
  if (!(speed > 0)) throw new RangeError(`makePerson: speed must be > 0 m/s, got ${String(o.speed)}`);
  const start = o.start ?? 0;
  // There and back again is one closed walk.
  const loop = !!o.loop && o.path.length > 1;
  const pts = loop ? [...o.path, ...[...o.path].reverse().slice(1)] : o.path;
  const cum = lengths(pts);
  const total = cum.at(-1)!;
  const legs = pts.length - 1;
  const heading = (i: number) => Math.atan2(-(pts[i + 1]!.z - pts[i]!.z), pts[i + 1]!.x - pts[i]!.x);
  const group = new Group();
  group.name = 'person';
  const figure = new Group();
  figure.add(o.object);
  group.add(figure);
  const mixer = new AnimationMixer(o.object);
  const clip = (name: string) => o.animations?.find((c) => c.name === name) ?? null;
  const walk = clip(o.clips?.walk ?? 'Walk');
  const idle = clip(o.clips?.idle ?? 'Idle');
  const rig = new Rig(o.object);
  const action = o.action ?? 'walk';
  const size = { length: o.box?.length ?? 0.4, height: o.box?.height ?? 0.3, width: o.box?.width ?? 0.4 };
  if (o.cart) group.add(o.cart);

  const at = (t: number) => {
    const walked = Math.max(0, t - start) * speed;
    const moving = total > 0 && t > start && (loop || walked < total - 1e-6);
    if (!legs || !total) return { x: pts[0]!.x, y: 0, z: pts[0]!.z, yaw: 0, moving: false };
    const s = loop ? walked % total : Math.min(walked, total);
    let i = 0;
    while (i < legs - 1 && cum[i + 1]! <= s) i++;
    const len = cum[i + 1]! - cum[i]!;
    const f = len > 0 ? (s - cum[i]!) / len : 0;
    const x = pts[i]!.x + (pts[i + 1]!.x - pts[i]!.x) * f;
    const z = pts[i]!.z + (pts[i + 1]!.z - pts[i]!.z) * f;
    // Turn half the corner over the last stretch of one leg, and the other half over the first of the next.
    const h = heading(i);
    const turn = Math.min(0.5, len / 2);
    let yaw = h;
    const next = i + 1 < legs ? i + 1 : loop ? 0 : -1;
    const prev = i > 0 ? i - 1 : loop && walked >= total ? legs - 1 : -1;
    const toEnd = cum[i + 1]! - s;
    const fromStart = s - cum[i]!;
    if (turn > 0 && toEnd < turn && next >= 0) yaw += wrapAngle(heading(next) - h) * 0.5 * (1 - toEnd / turn);
    else if (turn > 0 && fromStart < turn && prev >= 0) yaw -= wrapAngle(h - heading(prev)) * 0.5 * (1 - fromStart / turn);
    return { x, y: 0, z, yaw, moving };
  };

  const pose = new Vector3();
  const update = (t: number) => {
    const p = at(t);
    figure.position.set(p.x, 0, p.z);
    figure.rotation.y = p.yaw;
    if (o.cart) {
      o.cart.position.set(p.x + Math.cos(p.yaw) * 0.55, 0, p.z - Math.sin(p.yaw) * 0.55);
      o.cart.rotation.y = p.yaw;
    }
    rig.reset();
    const c = p.moving ? walk : idle ?? walk;
    if (c) {
      mixer.stopAllAction();
      const a = mixer.clipAction(c);
      a.reset().play();
      // The walk clip covers about 1.35 m of ground per second: run it at the pace of the walk.
      const ct = p.moving ? ((t - start) * speed) / 1.35 : t;
      a.time = ((ct % (c.duration || 1)) + (c.duration || 1)) % (c.duration || 1);
      mixer.update(0);
    }
    figure.updateMatrixWorld(true);
    let rp: RigPose | null = null;
    const fx = Math.cos(p.yaw);
    const fz = -Math.sin(p.yaw);
    if (action === 'carry') {
      // A box held at elbow height, close to the body, bobbing a little with each step.
      const step = p.moving ? Math.sin(((t - start) * speed * 2 * Math.PI) / 0.75) * 0.012 : 0;
      pose.set(p.x + fx * (0.22 + size.length / 2), 1.02 + step, p.z + fz * (0.22 + size.length / 2));
      rp = carryPose({ centre: pose.clone(), width: size.width, yaw: p.yaw });
    } else if (action === 'push' && o.cart) {
      const hx = p.x + fx * 0.2;
      const hz = p.z + fz * 0.2;
      const side = new Vector3(Math.sin(p.yaw), 0, Math.cos(p.yaw));
      rp = pushPose([new Vector3(hx, 1.0, hz).addScaledVector(side, -0.22), new Vector3(hx, 1.0, hz).addScaledVector(side, 0.22)], p.moving ? 0.6 : 0.1);
    }
    if (rp) rig.apply(rp, p.yaw);
  };
  return { group, update, at };
}

/** The carried box for a person (add it to the same parent), placed by `placeCarried`. */
export function placeCarried(box: Object3D, person: Person, t: number, size = { length: 0.4 }): void {
  const p = person.at(t);
  box.position.set(p.x + Math.cos(p.yaw) * (0.22 + size.length / 2), 1.02, p.z - Math.sin(p.yaw) * (0.22 + size.length / 2));
  box.rotation.y = p.yaw;
}

/**
 * A person standing at a pick face who lifts a box from low to a table, over
 * and over, as a pure function of time: `cycle` seconds per lift.
 */
export function lifter(o: { object: Object3D; animations?: readonly AnimationClip[]; at: { x: number; z: number; yaw: number }; from: Vector3; to: Vector3; width?: number; cycle?: number; start?: number }): { group: Group; update(t: number): void; boxAt(t: number): { position: Vector3; yaw: number; held: boolean } } {
  const cycle = o.cycle ?? 6;
  if (!(cycle > 0)) throw new RangeError('lifter: cycle must be > 0 seconds');
  const start = o.start ?? 0;
  const width = o.width ?? 0.4;
  const group = new Group();
  group.name = 'person';
  group.add(o.object);
  o.object.position.set(o.at.x, 0, o.at.z);
  o.object.rotation.y = o.at.yaw;
  const mixer = new AnimationMixer(o.object);
  const idle = o.animations?.find((c) => c.name === 'Idle') ?? o.animations?.[0] ?? null;
  const rig = new Rig(o.object);
  // 0–35 %: lift it up; 35–55 %: hold and turn it to the table; 55–70 %: let go and go back down; then wait.
  const phase = (t: number) => {
    const u = ((((t - start) / cycle) % 1) + 1) % 1;
    return t < start ? 0 : u;
  };
  const boxAt = (t: number) => {
    const u = phase(t);
    const lift = u < 0.35 ? u / 0.35 : 1;
    const e = lift * lift * (3 - 2 * lift);
    const p = o.from.clone().lerp(o.to, e);
    return { position: p, yaw: o.at.yaw, held: u < 0.55 };
  };
  const update = (t: number) => {
    rig.reset();
    if (idle) {
      mixer.stopAllAction();
      const a = mixer.clipAction(idle);
      a.reset().play();
      a.time = ((t % idle.duration) + idle.duration) % idle.duration;
      mixer.update(0);
    }
    group.updateMatrixWorld(true);
    const u = phase(t);
    const b = boxAt(t);
    const from: HoldTarget = { centre: o.from, width, yaw: o.at.yaw };
    const to: HoldTarget = { centre: o.to, width, yaw: o.at.yaw };
    let pose: RigPose;
    if (u < 0.35) pose = liftPose(u / 0.35, from, to);
    else if (u < 0.55) pose = carryPose({ centre: b.position, width, yaw: o.at.yaw });
    else if (u < 0.7) {
      // Hands come back down from the table to the next box.
      const k = (u - 0.55) / 0.15;
      pose = liftPose(1 - k, from, to);
    } else pose = { hands: null };
    rig.apply(pose, o.at.yaw);
  };
  return { group, update, boxAt };
}
