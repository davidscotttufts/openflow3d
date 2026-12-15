// Procedural posing on top of a person's clips (Idle, Walk, Work): two-bone IK
// puts the hands on a box, a cart's handles or a pallet, the hips drop and the
// knees bend to lift from low, and the back leans in. Every bone is turned in
// world space, so it works on any rig with these bone names; openflow3d's
// people (human-male.glb, human-female.glb) and robot (robot.glb) share one
// skeleton that has them.
//
// It stays a pure function of time when used in this order each frame:
// `rig.reset()`, then the clip (`ModelAnimator.poseState(state, t)`), then
// `rig.apply(pose, yaw)` with a pose computed from t.
import { type Bone, type Object3D, Quaternion, Vector3 } from 'three';

const UP = new Vector3(0, 1, 0);
const _a = new Vector3();
const _b = new Vector3();
const _c = new Vector3();
const _d = new Vector3();
const _q = new Quaternion();
const _q2 = new Quaternion();
const _q3 = new Quaternion();

export interface RigPose {
  /** World points for the left and right hands, or null to keep the clip's arms. */
  hands?: [Vector3, Vector3] | null;
  /** How far the hips drop (m): lifting from low, the knees bend and the feet stay put. */
  squat?: number;
  /** Forward lean of the back (radians). */
  lean?: number;
}

type Snap = { bone: Bone; p: Vector3; q: Quaternion };
const NAMES = ['pelvis', 'spine_01', 'spine_02', 'spine_03', 'neck_01', 'head', 'upperarm_l', 'lowerarm_l', 'hand_l', 'upperarm_r', 'lowerarm_r', 'hand_r', 'thigh_l', 'calf_l', 'foot_l', 'thigh_r', 'calf_r', 'foot_r'] as const;
type Bones = Record<(typeof NAMES)[number], Bone>;

/**
 * IK posing for one person. Make it once the figure is placed, before any
 * clip has posed it (it keeps the rest pose to go back to).
 */
export class Rig {
  private readonly b: Record<string, Bone | undefined> = {};
  private readonly snaps: Snap[] = [];
  /** True when the figure has every bone the rig needs (otherwise `apply` does nothing). */
  readonly ok: boolean;

  constructor(private readonly root: Object3D) {
    const names = NAMES;
    for (const n of names) {
      const o = root.getObjectByName(n) as Bone | undefined;
      this.b[n] = o;
      if (o) this.snaps.push({ bone: o, p: o.position.clone(), q: o.quaternion.clone() });
    }
    this.ok = names.every((n) => this.b[n]);
  }

  /** Back to the rest pose (call before the clip poses the frame, so nothing accumulates). */
  reset(): void {
    for (const s of this.snaps) {
      s.bone.position.copy(s.p);
      s.bone.quaternion.copy(s.q);
    }
  }

  /** Apply a pose over what the clip set this frame. `yaw` is the person's facing (three's rotation.y; front +X). */
  apply(pose: RigPose, yaw: number): void {
    if (!this.ok) return;
    const b = this.b as unknown as Bones;
    const fwd = new Vector3(Math.cos(yaw), 0, -Math.sin(yaw));
    this.root.updateMatrixWorld(true);
    const squat = Math.max(0, Math.min(0.5, pose.squat ?? 0));
    if (squat > 0.005) {
      const footL = b.foot_l.getWorldPosition(new Vector3());
      const footR = b.foot_r.getWorldPosition(new Vector3());
      const pw = b.pelvis.getWorldPosition(_a).addScaledVector(UP, -squat).addScaledVector(fwd, -squat * 0.45);
      b.pelvis.position.copy(b.pelvis.parent!.worldToLocal(pw.clone()));
      b.pelvis.updateMatrixWorld(true);
      for (const [th, ca, ft, goal] of [[b.thigh_l, b.calf_l, b.foot_l, footL], [b.thigh_r, b.calf_r, b.foot_r, footR]] as const) {
        const knee = ca.getWorldPosition(new Vector3()).addScaledVector(fwd, 1);
        twoBone(th, ca, ft, goal, knee);
      }
    }
    const lean = pose.lean ?? 0;
    if (Math.abs(lean) > 0.001) {
      const axis = _d.crossVectors(UP, fwd).normalize();
      for (const [n, k] of [['spine_01', 0.45], ['spine_02', 0.33], ['spine_03', 0.22]] as const) turnWorld(b[n], axis, lean * k);
      turnWorld(b.head, axis, -lean * 0.35); // keep looking at the work
    }
    if (pose.hands) {
      this.root.updateMatrixWorld(true);
      const chest = b.spine_03.getWorldPosition(new Vector3());
      for (const [ua, la, h, goal] of [[b.upperarm_l, b.lowerarm_l, b.hand_l, pose.hands[0]], [b.upperarm_r, b.lowerarm_r, b.hand_r, pose.hands[1]]] as const) {
        const sh = ua.getWorldPosition(new Vector3());
        const out = sh.clone().sub(chest).setY(0).normalize();
        // Elbows down, a little out and back.
        const pole = sh.clone().addScaledVector(UP, -1).addScaledVector(out, 0.5).addScaledVector(fwd, -0.3);
        twoBone(ua, la, h, goal, pole);
      }
    }
  }
}

/** Turn a bone by a world-space rotation (axis, angle), keeping its children attached. */
function turnWorld(bone: Bone, axis: Vector3, angle: number): void {
  _q.setFromAxisAngle(axis, angle);
  rotateWorld(bone, _q);
}

function rotateWorld(bone: Bone, delta: Quaternion): void {
  const parent = bone.parent!;
  parent.getWorldQuaternion(_q2);
  bone.getWorldQuaternion(_q3);
  _q3.premultiply(delta);
  bone.quaternion.copy(_q2.invert().multiply(_q3));
  bone.updateMatrixWorld(true);
}

/** Aim `bone` so the point `from` (a child's position) swings to `to`, about the bone's origin. */
function aim(bone: Bone, from: Vector3, to: Vector3): void {
  const o = bone.getWorldPosition(_c);
  const u = _a.copy(from).sub(o);
  const v = _b.copy(to).sub(o);
  if (u.lengthSq() < 1e-10 || v.lengthSq() < 1e-10) return;
  const d = new Quaternion().setFromUnitVectors(u.normalize(), v.normalize());
  rotateWorld(bone, d);
}

/** Two-bone IK: a (root) → b (joint) → c (end) reaches `goal`, the joint bending toward `pole`. */
function twoBone(a: Bone, b: Bone, c: Bone, goal: Vector3, pole: Vector3): void {
  const A = a.getWorldPosition(new Vector3());
  const B = b.getWorldPosition(new Vector3());
  const C = c.getWorldPosition(new Vector3());
  const la = A.distanceTo(B);
  const lb = B.distanceTo(C);
  const toGoal = goal.clone().sub(A);
  const d = Math.max(Math.abs(la - lb) + 1e-3, Math.min(la + lb - 1e-3, toGoal.length()));
  const dir = toGoal.normalize();
  const cosA = (la * la + d * d - lb * lb) / (2 * la * d);
  const sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA));
  const p = pole.clone().sub(A);
  p.addScaledVector(dir, -p.dot(dir));
  if (p.lengthSq() < 1e-8) p.set(0, -1, 0).addScaledVector(dir, -dir.y);
  p.normalize();
  const E = A.clone().addScaledVector(dir, la * cosA).addScaledVector(p, la * sinA);
  aim(a, B, E);
  const C2 = c.getWorldPosition(new Vector3());
  aim(b, C2, A.clone().addScaledVector(dir, d));
}

// ------------------------------------------------------------------ poses

/** A box or load to hold: its centre (world), its width across the person's hands, and the person's facing. */
export interface HoldTarget {
  centre: Vector3;
  width: number;
  yaw: number;
}

/** Hands on either side of a box held in front (carrying a case or a tote). */
export function carryPose(box: HoldTarget): RigPose {
  const side = new Vector3(Math.sin(box.yaw), 0, Math.cos(box.yaw)); // the person's right is +Z at yaw 0
  const half = Math.max(0.12, box.width / 2);
  return {
    hands: [box.centre.clone().addScaledVector(side, -half), box.centre.clone().addScaledVector(side, half)],
    lean: 0.06,
  };
}

/** Hands on two handles (a cart, a pallet jack, a hand truck), leaning into the push by `effort` (0..1). */
export function pushPose(handles: [Vector3, Vector3], effort = 0.5): RigPose {
  return { hands: [handles[0].clone(), handles[1].clone()], lean: 0.08 + 0.22 * Math.min(1, Math.max(0, effort)) };
}

/**
 * Lifting a box from low to carrying height: `u` 0 bent down at `from`
 * (squatting, back leaning in), 1 standing with it at `to`. The hands follow
 * the box; the knees bend for a low pick, as a person should lift.
 */
export function liftPose(u: number, from: HoldTarget, to: HoldTarget): RigPose {
  u = Math.min(1, Math.max(0, u));
  const e = u * u * (3 - 2 * u);
  const centre = from.centre.clone().lerp(to.centre, e);
  const low = Math.max(0, 0.9 - from.centre.y); // how far below waist height the pick is
  return {
    ...carryPose({ centre, width: from.width + (to.width - from.width) * e, yaw: from.yaw + (to.yaw - from.yaw) * e }),
    squat: Math.min(0.45, low * 0.55) * (1 - e),
    lean: (0.15 + Math.min(0.35, low * 0.4)) * (1 - e) + 0.06 * e,
  };
}
