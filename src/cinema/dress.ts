// Closer looks for the equipment a camera goes near: a four-axis palletizing
// robot in place of a palletizer's plain gantry, and a proper pick desk in
// place of a station's plain table. Only the drawing changes; what they do is
// still the simulation's, and the robot's pose is a function of its state.
import { BoxGeometry, CylinderGeometry, Euler, Group, Matrix4, Mesh, type MeshStandardMaterial, type Object3D, Quaternion, Vector3 } from 'three';
import { Station } from '../core/equipment/station.js';
import { Palletizer } from '../core/equipment/palletizer.js';
import type { Load } from '../core/load.js';
import type { Pose } from '../core/math.js';
import type { FlowView } from '../three/view.js';
import { LoadMover } from './carry.js';
import { roundedBox } from './facade.js';
import { Kit, freeTree, paint } from './kit.js';
import { signMaterial } from './signs.js';
import type { ThemeColors } from './theme.js';

export interface Dressing {
  update(t: number): void;
  dispose(): void;
}

const SHOULDER = 0.82;
const LOWER = 1.4;
const UPPER = 1.5;
const WRIST = 0.46;
/** Share of a cycle the robot takes to come back for the next case. */
const BACK = 0.42;

const smooth = (k: number) => {
  const x = Math.min(1, Math.max(0, k));
  return x * x * (3 - 2 * x);
};

/** Put closer looks on the view's palletizers and staffed stations (or only those in `ids`). */
export function dressMachines(view: FlowView, colors: Record<keyof ThemeColors, number>, ids?: readonly string[]): Dressing {
  const root = new Group();
  root.name = 'machines';
  view.scene.add(root);
  const hidden: Object3D[] = [];
  const hide = (o: Object3D | undefined) => o && o.visible && ((o.visible = false), hidden.push(o));
  const kits: Kit[] = [];
  const m = {
    arm: paint(colors.accent, 0.32, 0.1),
    dark: paint(0x24282d, 0.5, 0.35),
    steel: paint(0xaab2b9, 0.35, 0.6),
    frame: paint(0x5d666f, 0.45, 0.5),
    top: paint(0xd9d4c8, 0.6, 0),
    safety: paint(colors.safety, 0.5, 0.1),
    screen: paint(0x10202c, 0.2, 0.1),
    mat: paint(0x1c1e20, 0.95, 0),
    tote: paint(0x2f6396, 0.5, 0),
    light: paint(0xffffff, 0.3, 0, { emissive: 0xfff3de, emissiveIntensity: 4 }),
    green: paint(0x1d7a40, 0.3, 0, { emissive: 0x2cff6a, emissiveIntensity: 2 }),
  };
  const signs: MeshStandardMaterial[] = [];
  const robots: ((t: number) => void)[] = [];
  const mover = new LoadMover(view);
  const moves = new Map<number, Matrix4>();
  const at = (f: { origin: { x: number; y: number; z: number }; yaw: number }) => {
    const g = new Group();
    g.position.set(f.origin.x, f.origin.y, f.origin.z);
    g.rotation.y = -f.yaw;
    root.add(g);
    return g;
  };
  let number = 0;
  for (const node of view.sim.nodes) {
    if (ids && !ids.includes(node.id)) continue;
    if (node instanceof Palletizer) {
      const was = view.scene.getObjectByName(`palletizer:${node.id}`);
      if (!was) continue;
      hide(was);
      const g = at(node.frame);
      robots.push(robot(g, node));
    } else if (node instanceof Station && node.operator === 'human' && node.frame.origin.y > 0.3) {
      const was = view.scene.getObjectByName(`station:${node.id}`);
      if (!was) continue;
      hide(was.children[0]);
      number++;
      const g = at({ origin: { ...node.frame.origin, y: 0 }, yaw: node.frame.yaw });
      const k = new Kit();
      kits.push(k);
      const h = node.frame.origin.y;
      const half = Math.max(0.45, (node.columns * node.slotPitch) / 2 + 0.1);
      const span = node.rows * node.slotPitch + 0.3;
      // The worker stands on one side (−z or +z); the desk reaches out on the other.
      const side = node.operatorAt[1] <= 0 ? 1 : -1;
      const z0 = side > 0 ? -span / 2 : -span / 2 - 0.5;
      const z1 = side > 0 ? span / 2 + 0.5 : span / 2;
      const back = side > 0 ? z1 : z0;
      const bz = (d: number) => back - side * d;
      k.box(m.top, -half - 0.35, h - 0.05, z0, half + 0.35, h - 0.005, z1);
      for (const x of [-half - 0.3, half + 0.3]) {
        for (const z of [z0 + 0.06, z1 - 0.06]) k.box(m.frame, x - 0.03, 0, z - 0.03, x + 0.03, h - 0.05, z + 0.03);
        k.box(m.frame, x - 0.025, 0.2, z0 + 0.06, x + 0.025, 0.25, z1 - 0.06);
        // Posts up to a light bar and a shelf.
        k.box(m.frame, x - 0.025, h, bz(0.06) - 0.025, x + 0.025, 2.25, bz(0.06) + 0.025);
        k.bar(m.frame, [x, 2.22, bz(0.06)], [x, 2.22, bz(0.75)], 0.04);
      }
      k.box(m.frame, -half - 0.3, 0.2, (z0 + z1) / 2 - 0.2, half + 0.3, 0.225, (z0 + z1) / 2 + 0.2);
      k.box(m.frame, -half - 0.33, 2.17, bz(0.75) - 0.05, half + 0.33, 2.24, bz(0.75) + 0.05);
      k.box(m.light, -half - 0.2, 2.155, bz(0.75) - 0.03, half + 0.2, 2.17, bz(0.75) + 0.03, { cast: false, receive: false });
      k.box(m.frame, -half - 0.3, 1.5, Math.min(bz(0.02), bz(0.34)), half + 0.3, 1.52, Math.max(bz(0.02), bz(0.34)));
      for (const [x, w] of [[-half - 0.1, 0.26], [-half + 0.22, 0.26], [half + 0.1, 0.26]] as const) k.box(m.tote, x - w / 2, 1.52, Math.min(bz(0.06), bz(0.32)), x + w / 2, 1.68, Math.max(bz(0.06), bz(0.32)));
      // Screen on an arm, scanner, waste bin, and a mat to stand on.
      k.box(m.dark, half - 0.02, 1.12, Math.min(bz(0.1), bz(0.14)), half + 0.4, 1.4, Math.max(bz(0.1), bz(0.14)));
      k.bar(m.dark, [half + 0.3, 1.25, bz(0.08)], [half + 0.3, 1.25, bz(0.12)], 0.05);
      const screen = signMaterial(`${number}  ▸  ▮▮▮▯`, 0xeaf6ff, 0x13527c, 1.5, 1.1);
      signs.push(screen);
      const face = new Mesh(new BoxGeometry(0.38, 0.24, 0.004), screen);
      face.position.set(half + 0.19, 1.26, bz(0.145));
      face.rotation.y = side > 0 ? Math.PI : 0;
      g.add(face);
      k.box(m.mat, -0.75, 0.002, Math.min(node.operatorAt[1] - 0.4, node.operatorAt[1] + 0.4), 0.75, 0.016, Math.max(node.operatorAt[1] - 0.4, node.operatorAt[1] + 0.4));
      k.block(m.tote, half + 0.62, 0, node.operatorAt[1] * 0.55, 0.36, 0.5, 0.36);
      k.build(g, 'pick-desk');
      // Its number, over the light bar, both ways.
      const plate = signMaterial(String(number), 0xffffff, colors.accent, 1);
      signs.push(plate);
      const p = new Mesh(new BoxGeometry(0.42, 0.42, 0.03), plate);
      p.position.set(0, 2.5, bz(0.75));
      g.add(p);
    }
  }

  /** A robot beside a palletizer's pallet place, its safety fence and its controls. Returns its update. */
  function robot(g: Group, node: Palletizer): (t: number) => void {
    const k = new Kit();
    kits.push(k);
    const bx = -0.35;
    const bz = -1.75;
    // The pallet stand, the base plate, mesh panels round the back and sides, a cabinet with its screen.
    k.box(m.frame, -0.66, 0, -0.46, 0.66, 0.1, 0.46);
    for (const z of [-0.34, 0, 0.34]) k.box(m.top, -0.6, 0.1, z - 0.05, 0.6, 0.14, z + 0.05);
    k.block(m.dark, bx, 0, bz, 0.95, 0.05, 0.95);
    const x0 = -1.85;
    const x1 = 1.55;
    const z0 = -2.75;
    const z1 = 1.35;
    const panel = (a: [number, number], b: [number, number]) => {
      const n = Math.max(1, Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) / 1.1));
      const p = (i: number): [number, number] => [a[0] + ((b[0] - a[0]) * i) / n, a[1] + ((b[1] - a[1]) * i) / n];
      for (let i = 0; i <= n; i++) {
        const [x, z] = p(i);
        k.block(m.safety, x, 0, z, 0.06, 2.05, 0.06);
      }
      for (const y of [0.15, 2.0]) k.bar(m.dark, [...insert(a, y)], [...insert(b, y)], 0.035);
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      for (let d = 0.14; d < len; d += 0.14) {
        const x = a[0] + ((b[0] - a[0]) * d) / len;
        const z = a[1] + ((b[1] - a[1]) * d) / len;
        k.bar(m.dark, [x, 0.15, z], [x, 2, z], 0.007, { cast: false });
      }
      for (let y = 0.45; y < 2; y += 0.3) k.bar(m.dark, [...insert(a, y)], [...insert(b, y)], 0.007, { cast: false });
    };
    panel([x0, z0], [x1, z0]);
    panel([x0, z0], [x0, -0.55]);
    panel([x1, z0], [x1, -0.75]);
    k.block(m.steel, x1 + 0.4, 0, z0 + 0.5, 0.5, 1.8, 0.9);
    k.block(m.dark, x1 + 0.66, 1.1, z0 + 0.5, 0.02, 0.34, 0.5);
    k.post(m.dark, x1 + 0.4, 1.8, z0 + 0.5, 0.05, 0.16);
    k.post(m.green, x1 + 0.4, 1.96, z0 + 0.5, 0.09, 0.12);
    // Light curtain posts where the pallet leaves.
    for (const z of [-0.72, z1 - 0.6]) k.block(m.safety, x1, 0, z, 0.1, 1.5, 0.1);
    k.build(g, 'cell');

    const part = (to: Object3D, geo: Mesh['geometry'], mat: MeshStandardMaterial, x = 0, y = 0, z = 0) => {
      const b = new Mesh(geo, mat);
      b.position.set(x, y, z);
      b.castShadow = b.receiveShadow = true;
      to.add(b);
      return b;
    };
    const drum = (r: number, w: number) => new CylinderGeometry(r, r, w, 28).rotateX(Math.PI / 2);
    part(g, new CylinderGeometry(0.3, 0.36, 0.36, 32), m.dark, bx, 0.23, bz);
    const turret = new Group();
    turret.position.set(bx, 0, bz);
    g.add(turret);
    part(turret, new CylinderGeometry(0.29, 0.29, 0.14, 32), m.arm, 0, 0.47, 0);
    part(turret, roundedBox(0.5, 0.44, 0.44, 0.1), m.arm, -0.04, 0.5, 0);
    part(turret, drum(0.2, 0.56), m.dark, 0, SHOULDER, 0);
    const link = (len: number, w: number, taper: number) => {
      const a = new Group();
      const b = part(a, roundedBox(len + 0.16, w, 0.2, 0.07), m.arm, len / 2, -w / 2, 0);
      b.scale.z = taper;
      part(a, drum(w * 0.72, 0.34 * taper), m.dark);
      turret.add(a);
      return a;
    };
    const lower = link(LOWER, 0.26, 1);
    const upper = link(UPPER, 0.2, 0.9);
    const wrist = new Group();
    turret.add(wrist);
    part(wrist, drum(0.12, 0.26), m.dark);
    part(wrist, new CylinderGeometry(0.07, 0.07, WRIST - 0.08, 18), m.steel, 0, -(WRIST - 0.08) / 2, 0);
    const tool = new Group();
    tool.position.y = -WRIST;
    wrist.add(tool);
    part(tool, roundedBox(0.46, 0.07, 0.32, 0.02), m.dark, 0, 0.012, 0);
    for (const x of [-0.16, 0, 0.16]) for (const z of [-0.1, 0.1]) part(tool, new CylinderGeometry(0.035, 0.045, 0.03, 12), m.mat, x, 0, z);

    /** Reach with the gripper's underside at a point of the cell's frame, turned by `turn`. */
    const reach = (x: number, y: number, z: number, turn: number) => {
      const dx = x - bx;
      const dz = z - bz;
      const a = Math.atan2(-dz, dx);
      turret.rotation.y = a;
      const r = Math.hypot(dx, dz);
      const h = y + WRIST - SHOULDER;
      const d = Math.min(LOWER + UPPER - 0.01, Math.max(0.5, Math.hypot(r, h)));
      const up = Math.atan2(h, r);
      const s = Math.acos(Math.min(1, Math.max(-1, (LOWER * LOWER + d * d - UPPER * UPPER) / (2 * LOWER * d))));
      const e = Math.acos(Math.min(1, Math.max(-1, (LOWER * LOWER + UPPER * UPPER - d * d) / (2 * LOWER * UPPER))));
      const q = up + s;
      lower.position.set(0, SHOULDER, 0);
      lower.rotation.z = q;
      const ex = Math.cos(q) * LOWER;
      const ey = SHOULDER + Math.sin(q) * LOWER;
      upper.position.set(ex, ey, 0);
      upper.rotation.z = q + e - Math.PI;
      wrist.position.set(ex + Math.cos(q + e - Math.PI) * UPPER, ey + Math.sin(q + e - Math.PI) * UPPER, 0);
      tool.rotation.y = turn - a;
    };
    const f = node.frame;
    const local = (p: { x: number; y: number; z: number }) => {
      const dx = p.x - f.origin.x;
      const dz = p.z - f.origin.z;
      const c = Math.cos(f.yaw);
      const s = Math.sin(f.yaw);
      return { x: dx * c + dz * s, y: p.y - f.origin.y, z: -dx * s + dz * c };
    };
    const blank = (): Pose => ({ x: 0, y: 0, z: 0, yaw: 0, pitch: 0 });
    const slot = (n: Palletizer, l: Load) => n.poseOf(l, blank());
    return (t) => {
      const n = [...view.sim.nodes].find((x) => x.id === node.id) as Palletizer | undefined;
      if (!n) return;
      const p = n.placement;
      if (!p) {
        // Waiting: over the infeed, ready for the next one.
        reach(-1.0, 1.35, -0.1, 0);
        return;
      }
      const k2 = Math.min(1, Math.max(0, (t - p.since) / Math.max(0.1, p.duration)));
      const top = p.load.height;
      const from = { ...local(p.from), turn: -(p.from.yaw - f.yaw) };
      const to = slot(n, p.load);
      const end = { ...local(to), turn: -(to.yaw - f.yaw) };
      const i = n.stack.indexOf(p.load);
      const prior = i > 0 ? slot(n, n.stack[i - 1]!) : null;
      const last = prior ? { ...local(prior), turn: -(prior.yaw - f.yaw) } : { x: -0.6, y: 0.9, z: -0.2, turn: 0 };
      const path = (a: typeof from, b: typeof from, u: number) => {
        // Up, over and down.
        const s = smooth(u);
        const high = Math.max(a.y, b.y) + 0.5;
        const y = u < 0.3 ? a.y + (high - a.y) * smooth(u / 0.3) : u > 0.62 ? high + (b.y - high) * smooth((u - 0.62) / 0.38) : high;
        return { x: a.x + (b.x - a.x) * s, y, z: a.z + (b.z - a.z) * s, turn: a.turn + (b.turn - a.turn) * s };
      };
      if (k2 < BACK) {
        const g2 = path(last, from, k2 / BACK);
        reach(g2.x, g2.y + top, g2.z, g2.turn);
        moves.set(p.load.id, toward(p.load, p.from, from.y));
      } else {
        const g2 = path(from, end, (k2 - BACK) / (1 - BACK));
        reach(g2.x, g2.y + top, g2.z, g2.turn);
        const c = Math.cos(f.yaw);
        const s = Math.sin(f.yaw);
        moves.set(p.load.id, toward(p.load, { x: f.origin.x + g2.x * c - g2.z * s, z: f.origin.z + g2.x * s + g2.z * c, yaw: f.yaw - g2.turn, y: 0 }, g2.y));
      }
    };
    /** From where the simulation has the load to a pose. */
    function toward(l: Load, p: { x: number; z: number; yaw: number; y: number }, y: number): Matrix4 {
      const now = view.sim.poseOf(l) ?? p;
      const mat = (a: { x: number; z: number; yaw: number }, h: number) => new Matrix4().compose(new Vector3(a.x, h, a.z), new Quaternion().setFromEuler(new Euler(0, -a.yaw, 0)), new Vector3(1, 1, 1));
      return mat(p, node.frame.origin.y + y).multiply(mat(now, now.y).invert());
    }
  }

  return {
    update(t) {
      mover.restore();
      moves.clear();
      for (const r of robots) r(t);
      if (moves.size) mover.move((id) => moves.get(id) ?? null);
    },
    dispose() {
      mover.restore();
      for (const o of hidden) o.visible = true;
      root.removeFromParent();
      freeTree(root);
      for (const k of kits) k.dispose();
      for (const x of [...Object.values(m), ...signs]) x.dispose();
    },
  };
}

const insert = (p: [number, number], y: number): [number, number, number] => [p[0], y, p[1]];
