// openflow3d/kinematics/three (experimental): a six-axis arm drawn as plain
// links in three.js, posed from joint angles or from a motion at a time. Every
// pose is a pure function of its input: nothing is kept between calls but the
// meshes. In no page bundle.
import { CylinderGeometry, Group, Mesh, MeshStandardMaterial, Quaternion, SphereGeometry, Vector3 } from 'three';
import { warnUnknownKeys } from '../core/equipment/check.js';
import { KinematicArm, KinematicsError } from './arm.js';
import { type Motion, motionAt } from './motion.js';
import { loadArm } from './schema.js';

/** Options of `armLinks`. */
export interface ArmLinksOptions {
  /** Radius of the links, metres. Default 0.06. */
  radius?: number;
  /** Colour of the links. Default 0xe0882f. */
  color?: number;
  /** Colour of the joints, the base and the tool point. Default 0x3a4552. */
  jointColor?: number;
}

/**
 * An arm drawn as links between its joints (`KinematicArm.points`): a
 * cylinder per link and a ball at each joint, in a `Group` whose frame is
 * the arm's base frame turned to three.js's y up (the arm's z is the
 * group's y; the arm faces +x). Place `object` where the arm stands.
 */
export class ArmLinks {
  readonly object = new Group();
  readonly arm: KinematicArm;
  private readonly links: Mesh[] = [];
  private readonly joints: Mesh[] = [];
  private readonly materials: MeshStandardMaterial[];
  private readonly geometries: (CylinderGeometry | SphereGeometry)[];

  constructor(arm: KinematicArm | unknown, opts: ArmLinksOptions = {}) {
    warnUnknownKeys((m) => console.warn(m), 'armLinks', opts, ['radius', 'color', 'jointColor']);
    const r = opts.radius ?? 0.06;
    if (!(typeof r === 'number' && r > 0 && r <= 1)) throw new RangeError(`armLinks: radius must be metres above 0 (at most 1), got ${String(r)}`);
    for (const k of ['color', 'jointColor'] as const) if (opts[k] !== undefined && !(Number.isInteger(opts[k]) && opts[k]! >= 0 && opts[k]! <= 0xffffff)) throw new RangeError(`armLinks: ${k} must be a colour 0x000000 to 0xffffff, got ${String(opts[k])}`);
    this.arm = arm instanceof KinematicArm ? arm : loadArm(arm);
    this.object.name = `arm:${this.arm.name}`;
    // The arm's base frame has z up; three's has y up.
    this.object.rotation.x = -Math.PI / 2;
    const link = new MeshStandardMaterial({ color: opts.color ?? 0xe0882f, metalness: 0.2, roughness: 0.45 });
    const joint = new MeshStandardMaterial({ color: opts.jointColor ?? 0x3a4552, metalness: 0.4, roughness: 0.5 });
    this.materials = [link, joint];
    // A link is a unit cylinder along y, scaled to its length.
    const cyl = new CylinderGeometry(r, r, 1, 16);
    const ball = new SphereGeometry(r * 1.35, 16, 12);
    this.geometries = [cyl, ball];
    const n = this.arm.points(this.arm.rest).length;
    for (let i = 0; i < n; i++) {
      const j = new Mesh(ball, joint);
      j.name = i === 0 ? 'base' : i === n - 1 ? 'tool' : `joint:${i}`;
      this.joints.push(j);
      this.object.add(j);
      if (i < n - 1) {
        const l = new Mesh(cyl, link);
        l.name = `link:${i}`;
        this.links.push(l);
        this.object.add(l);
      }
    }
    this.setJoints(this.arm.rest);
  }

  /** Pose the arm at joint angles `q` (6 angles, radians). The same angles always give the same pose. */
  setJoints(q: readonly number[]): this {
    if (!Array.isArray(q) || q.length !== 6 || !q.every((x) => typeof x === 'number' && Number.isFinite(x))) throw new KinematicsError(`armLinks: setJoints needs 6 finite joint angles in radians, got ${JSON.stringify(q) ?? String(q)}`, 'invalid');
    const pts = this.arm.points(q);
    pts.forEach((p, i) => this.joints[i]!.position.set(p[0], p[1], p[2]));
    for (let i = 0; i < this.links.length; i++) {
      const a = _a.fromArray(pts[i]!);
      const b = _b.fromArray(pts[i + 1]!);
      const l = this.links[i]!;
      const len = a.distanceTo(b);
      l.visible = len > 1e-9;
      if (!l.visible) continue;
      l.position.copy(a).add(b).multiplyScalar(0.5);
      l.quaternion.copy(_q.setFromUnitVectors(UP, _d.subVectors(b, a).divideScalar(len)));
      l.scale.set(1, len, 1);
    }
    return this;
  }

  /** Pose the arm where `motion` is at `t` seconds (`motionAt`): a pure function of t, so a film's frame drawn alone matches the film. */
  poseAt(motion: Motion, t: number): this {
    if (!(typeof t === 'number' && Number.isFinite(t))) throw new KinematicsError(`armLinks: poseAt needs a finite time in seconds, got ${String(t)}`, 'invalid');
    return this.setJoints(motionAt(motion, t));
  }

  /** Free the meshes' geometries and materials, and take the object out of its parent. */
  dispose(): void {
    this.object.removeFromParent();
    for (const g of this.geometries) g.dispose();
    for (const m of this.materials) m.dispose();
  }
}

const UP = new Vector3(0, 1, 0);
const _a = new Vector3();
const _b = new Vector3();
const _d = new Vector3();
const _q = new Quaternion();

/** An arm (a `KinematicArm`, or an arm file as `loadArm` reads it) drawn as plain links: see `ArmLinks`. */
export function armLinks(arm: KinematicArm | unknown, opts: ArmLinksOptions = {}): ArmLinks {
  return new ArmLinks(arm, opts);
}
