// A procedural delivery truck built from boxes and cylinders, so its cargo box
// can be seen through: a tractor with a trailer, or a rigid box truck. Rear
// swing doors, side doors and a lift gate all move, and the drawn geometry
// matches the kinematics (`geom`), so a planned leg puts the wheels where the
// motion model has them.
//
// Frame: origin on the ground at the middle of the rear doors, +X forward,
// +Y up, +Z the right-hand (curb) side.
import { BoxGeometry, CylinderGeometry, DoubleSide, Group, Mesh, MeshStandardMaterial, type Object3D, Vector3 } from 'three';
import type { VehicleGeometry, VehiclePose } from './vehicles.js';

export interface TruckOptions {
  /** 'tractor-trailer' (default) or 'box-truck' (a rigid truck). */
  kind?: 'tractor-trailer' | 'box-truck';
  /** Body (trailer or box) length outside, m. Default 13.6 for a trailer, 7.9 for a box truck. */
  length?: number;
  /** Body height above the ground, m. Default 4.0 (trailer) or 3.6 (box truck). */
  height?: number;
  /** Body width, m. Default 2.55. */
  width?: number;
  /** Cargo floor height above the ground, m. Default 1.2 (dock height). */
  floor?: number;
  /** Colours (0xRRGGBB): cab, body, a stripe along the sides. */
  cabColor?: number;
  bodyColor?: number;
  stripeColor?: number;
  /** A lift gate behind the rear doors. Default false. */
  liftGate?: boolean;
  /** Curb-side doors: each at `at` metres in from the rear, `width` wide. Default none. */
  sideDoors?: { at: number; width?: number }[];
  /** See-through walls and roof at the start (see `setXray`). Default true. */
  xray?: boolean;
}

/** A procedural truck and its moving parts. */
export interface TruckModel {
  group: Group;
  /** Body length outside, cargo floor height and inside width. */
  bodyLength: number;
  floor: number;
  insideWidth: number;
  /** Local position of a cargo point: `x` metres in from the rear doors, `y` above the floor, `z` toward the curb side. */
  cargo(x: number, y: number, z: number, out?: Vector3): Vector3;
  /** Open (0..1) the rear doors. They swing round flat against the sides. */
  setRearDoors(u: number): void;
  /** Open (0..1) side door `i` (it slides toward the rear). */
  setSideDoor(i: number, u: number): void;
  /** Lower the lift gate: 0 stowed upright, 0.4 flat at floor height, 1 down at the ground. */
  setGate(u: number): void;
  /** See-through walls and roof, so the load shows. */
  setXray(on: boolean): void;
  /** Articulation (tractor heading minus trailer heading) and road-wheel steer angle, radians. */
  articulate(phi: number, steer: number): void;
  /** Turn the wheels for `metres` travelled. */
  roll(metres: number): void;
  /** Pose the truck from a planned leg (see `planLeg`): place, articulate, steer and roll it. `y` lifts it (a dock well's depth below 0). */
  pose(p: VehiclePose, y?: number, pitch?: number): void;
  /** Geometry for the motion planner, matching what is drawn. */
  geom: VehicleGeometry;
  /** Free the geometries and materials. */
  dispose(): void;
}

const box = (w: number, h: number, d: number, m: MeshStandardMaterial, x: number, y: number, z: number, name = '') => {
  const mesh = new Mesh(new BoxGeometry(w, h, d), m);
  mesh.position.set(x, y, z);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.name = name;
  return mesh;
};

const clamp01 = (u: number) => Math.min(1, Math.max(0, u));

/**
 * Build a procedural truck. Everything is generic: a day cab, a plain box
 * body with a stripe, wheels and lights; no brand.
 *
 * ```ts
 * const truck = makeTruck({ kind: 'tractor-trailer', liftGate: false });
 * scene.add(truck.group);
 * const leg = planDocking({ geom: truck.geom, dock: { x: 0, z: 0, h: Math.PI }, duration: 60 });
 * truck.pose(vehiclePoseAt(leg, t));
 * ```
 */
export function makeTruck(opts: TruckOptions = {}): TruckModel {
  const articulated = (opts.kind ?? 'tractor-trailer') === 'tractor-trailer';
  const L = opts.length ?? (articulated ? 13.6 : 7.9);
  const H = opts.height ?? (articulated ? 4.0 : 3.6);
  const W = opts.width ?? 2.55;
  const floor = opts.floor ?? 1.2;
  for (const [k, v] of Object.entries({ length: L, height: H, width: W, floor }))
    if (!Number.isFinite(v) || v <= 0) throw new RangeError(`makeTruck: ${k} must be a number of metres > 0, got ${String(v)}`);
  if (floor >= H - 0.5) throw new RangeError(`makeTruck: floor (${floor}) must be at least 0.5 m below height (${H})`);
  const group = new Group();
  group.name = articulated ? 'truck:tractor-trailer' : 'truck:box-truck';
  // Yaw, then pitch about the body's own lateral axis.
  group.rotation.order = 'YXZ';
  const mats: MeshStandardMaterial[] = [];
  const mat = (o: ConstructorParameters<typeof MeshStandardMaterial>[0]) => {
    const m = new MeshStandardMaterial(o);
    mats.push(m);
    return m;
  };
  const shell = mat({ color: opts.bodyColor ?? 0xf1f2f0, roughness: 0.55, metalness: 0.1, transparent: true, opacity: 1, side: DoubleSide });
  const frame = mat({ color: 0x2b2d31, roughness: 0.7, metalness: 0.4 });
  const steel = mat({ color: 0x9aa1a8, roughness: 0.4, metalness: 0.7 });
  const tyre = mat({ color: 0x1b1b1c, roughness: 0.9 });
  const cabPaint = mat({ color: opts.cabColor ?? (articulated ? 0x1d4f8c : 0xc63b2e), roughness: 0.35, metalness: 0.3 });
  const glass = mat({ color: 0x1c2733, roughness: 0.1, metalness: 0.6 });
  const floorMat = mat({ color: 0x8b9096, roughness: 0.8, metalness: 0.3 });
  const stripe = mat({ color: opts.stripeColor ?? 0x2e9e5b, roughness: 0.5, transparent: true });
  const lamp = mat({ color: 0xb3261e, roughness: 0.3, emissive: 0x400000 });

  // Box body: floor, two walls, roof and nose wall.
  const wallT = 0.05;
  const inH = H - floor - 0.1;
  const body = new Group();
  body.name = 'body';
  group.add(body);
  body.add(box(L, 0.12, W, floorMat, L / 2, floor - 0.06, 0, 'floor'));
  const walls = [
    box(L, inH, wallT, shell, L / 2, floor + inH / 2, -W / 2 + wallT / 2, 'wall-left'),
    box(L, inH, wallT, shell, L / 2, floor + inH / 2, W / 2 - wallT / 2, 'wall-right'),
    box(0.06, inH, W, shell, L - 0.03, floor + inH / 2, 0, 'nose'),
  ];
  const roof = box(L, 0.08, W, shell, L / 2, H - 0.04, 0, 'roof');
  body.add(...walls, roof);
  for (const s of [-1, 1]) body.add(box(L * 0.8, 0.35, 0.01, stripe, L * 0.5, floor + 0.6, s * (W / 2 + 0.006), 'stripe'));
  body.add(box(L * 0.95, 0.25, 1.0, frame, L / 2, floor - 0.25, 0, 'chassis'));
  for (const s of [-1, 1]) body.add(box(0.05, 0.12, 0.3, lamp, -0.01, floor - 0.2, s * (W / 2 - 0.25), 'tail-lamp'));
  // Rear impact guard.
  body.add(box(0.12, 0.14, W - 0.5, frame, 0.25, 0.5, 0, 'rear-guard'));

  const wheels: Object3D[] = [];
  const steerPivots: Object3D[] = [];
  const wheel = (parent: Object3D, x: number, side: number, r = 0.5, dual = true, steer = false) => {
    const g = new Mesh(new CylinderGeometry(r, r, dual ? 0.55 : 0.3, 32), tyre);
    g.rotation.x = Math.PI / 2;
    g.castShadow = true;
    g.name = 'wheel';
    const hub = new Mesh(new CylinderGeometry(r * 0.45, r * 0.45, dual ? 0.57 : 0.32, 24), steel);
    hub.rotation.x = Math.PI / 2;
    const holder = new Group();
    holder.position.set(x, r, side * (W / 2 - (dual ? 0.3 : 0.2)));
    holder.add(g, hub);
    wheels.push(g);
    parent.add(holder);
    if (steer) steerPivots.push(holder);
  };

  let tractor: Group | null = null;
  let geom: VehicleGeometry;
  if (articulated) {
    // Trailer tandem about 1.0 and 2.25 m in from the rear; landing gear near the front.
    for (const x of [1.0, 2.25]) for (const s of [-1, 1]) wheel(group, x, s);
    for (const s of [-1, 1]) body.add(box(0.12, floor - 0.2, 0.12, steel, L - 3.0, (floor - 0.2) / 2, s * 0.9, 'landing-gear'));
    // Tractor: a day cab; its fifth wheel (origin) under the kingpin, 1.9 m behind the trailer's nose.
    const tx = L - 1.9;
    tractor = new Group();
    tractor.name = 'tractor';
    tractor.position.x = tx;
    group.add(tractor);
    tractor.add(box(6.2, 0.3, 1.0, frame, 1.9, 0.9, 0, 'frame'));
    tractor.add(box(1.2, 0.1, 1.6, steel, 0, floor - 0.08, 0, 'fifth-wheel'));
    tractor.add(box(2.4, 2.1, 2.45, cabPaint, 3.0, 2.35, 0, 'cab'));
    tractor.add(box(1.7, 1.25, 2.2, cabPaint, 5.0, 1.65, 0, 'hood'));
    tractor.add(box(0.06, 0.9, 2.1, glass, 4.22, 2.85, 0, 'windshield'));
    for (const s of [-1, 1]) tractor.add(box(1.0, 0.55, 0.06, glass, 3.1, 2.85, s * 1.23, 'side-window'));
    tractor.add(box(0.1, 0.8, 2.3, steel, 5.88, 1.4, 0, 'grille'));
    for (const s of [-1, 1]) tractor.add(box(1.3, 0.5, 0.5, steel, 1.9, 0.95, s * 0.95, 'tank'));
    for (const s of [-1, 1]) tractor.add(box(0.12, 2.6, 0.12, steel, 1.75, 2.6, s * 1.05, 'stack'));
    for (const x of [0.4, -0.9]) for (const s of [-1, 1]) wheel(tractor, x, s, 0.52);
    for (const s of [-1, 1]) wheel(tractor, 3.83, s, 0.52, false, true);
    // Fifth wheel at the tractor's origin; drive tandem centre 0.25 behind it, steer axle 3.83 ahead.
    geom = { L1: 4.08, c: 0.25, L2: tx - 1.625, rearOverhang: 1.625, deltaMax: (40 * Math.PI) / 180, deltaPerMetre: 0.06 };
  } else {
    for (const s of [-1, 1]) wheel(group, 1.6, s);
    const cab = new Group();
    cab.name = 'cab';
    cab.position.x = L + 0.15;
    group.add(cab);
    cab.add(box(3.4, 0.3, 1.0, frame, 1.2, 0.85, 0, 'frame'));
    cab.add(box(1.9, 2.2, 2.4, cabPaint, 1.0, 2.0, 0, 'cab'));
    cab.add(box(0.8, 1.0, 2.3, cabPaint, 2.35, 1.3, 0, 'hood'));
    cab.add(box(0.06, 0.8, 2.1, glass, 1.97, 2.55, 0, 'windshield'));
    for (const s of [-1, 1]) cab.add(box(0.9, 0.55, 0.06, glass, 1.2, 2.55, s * 1.21, 'side-window'));
    for (const s of [-1, 1]) wheel(cab, 2.0, s, 0.5, false, true);
    geom = { L1: L + 0.15 + 2.0 - 1.6, c: 0, rearOverhang: 1.6, deltaMax: (38 * Math.PI) / 180, deltaPerMetre: 0.07 };
  }

  // Rear swing doors, hinged at the outer edges.
  const doorL = new Group();
  const doorR = new Group();
  doorL.position.set(0, floor, -W / 2);
  doorR.position.set(0, floor, W / 2);
  const leaf = (sign: number) => box(0.05, inH, W / 2 - 0.02, shell, -0.03, inH / 2, sign * (W / 4), 'rear-door');
  doorL.add(leaf(1));
  doorR.add(leaf(-1));
  group.add(doorL, doorR);
  // Curb-side doors.
  const sideDoors = (opts.sideDoors ?? []).map((d, i) => {
    const w = d.width ?? 1.2;
    if (!Number.isFinite(d.at) || d.at < 0 || d.at + w > L) throw new RangeError(`makeTruck: sideDoors[${i}] must lie on the body (at 0..${L - w} m from the rear)`);
    const g = new Group();
    g.position.set(d.at, floor, W / 2);
    g.add(box(w, inH * 0.92, 0.05, shell, w / 2, inH * 0.46, 0.03, `side-door:${i}`));
    group.add(g);
    return { g, at: d.at, w };
  });
  // Lift gate: a platform behind the doors, stowed upright, lowered to the ground.
  const gate = new Group();
  gate.position.set(-0.05, floor, 0);
  const plat = box(1.6, 0.06, W - 0.1, steel, -0.8, 0, 0, 'lift-gate');
  gate.add(plat);
  if (opts.liftGate) {
    group.add(gate);
    for (const s of [-1, 1]) group.add(box(0.08, floor, 0.08, steel, -0.1, floor / 2, s * (W / 2 - 0.2), 'gate-post'));
  }

  const see = [shell, stripe];
  const truck: TruckModel = {
    group,
    bodyLength: L,
    floor,
    insideWidth: W - 2 * wallT,
    cargo(x, y, z, out = new Vector3()) {
      return out.set(x, floor + y, z);
    },
    setRearDoors(u) {
      const a = clamp01(u) * Math.PI * 0.95;
      doorL.rotation.y = a;
      doorR.rotation.y = -a;
    },
    setSideDoor(i, u) {
      const d = sideDoors[i];
      if (d) d.g.position.x = d.at - (d.w + 0.05) * clamp01(u);
    },
    setGate(u) {
      u = clamp01(u);
      // First swing the platform flat (0..0.4), then lower it (0.4..1).
      const swing = Math.min(1, u / 0.4);
      const drop = Math.max(0, (u - 0.4) / 0.6);
      plat.rotation.z = (1 - swing) * (Math.PI / 2);
      plat.position.set(-0.8 * swing - 0.03 * (1 - swing), (1 - swing) * 0.8, 0);
      gate.position.y = floor * (1 - drop) + 0.03 * drop;
    },
    setXray(on) {
      shell.opacity = on ? 0.16 : 1;
      shell.depthWrite = !on;
      stripe.opacity = on ? 0.3 : 1;
      roof.visible = !on;
      for (const m of see) m.needsUpdate = true;
      for (const w of [...walls, roof]) {
        w.castShadow = !on;
        w.renderOrder = on ? 2 : 0;
      }
    },
    articulate(phi, steer) {
      if (tractor) tractor.rotation.y = phi;
      for (const p of steerPivots) p.rotation.y = steer;
    },
    roll(m) {
      for (const w of wheels) w.rotation.y = -m / 0.5;
    },
    pose(p, y = 0, pitch = 0) {
      group.position.set(p.x, y, p.z);
      group.rotation.set(0, p.h, pitch);
      truck.articulate(p.phi, p.steer);
      truck.roll(p.s);
    },
    geom,
    dispose() {
      group.traverse((o) => (o as Mesh).geometry?.dispose());
      for (const m of mats) m.dispose();
    },
  };
  truck.setGate(0);
  truck.setRearDoors(0);
  truck.setXray(opts.xray ?? true);
  return truck;
}
