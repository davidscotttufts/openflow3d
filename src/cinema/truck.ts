// A procedural delivery truck built from boxes and cylinders, so its cargo box
// can be seen through: a tractor with a trailer, or a rigid box truck. Rear
// swing doors, side doors and a lift gate all move, and the drawn geometry
// matches the kinematics (`geom`), so a planned leg puts the wheels where the
// motion model has them.
//
// Frame: origin on the ground at the middle of the rear doors, +X forward,
// +Y up, +Z the right-hand (curb) side.
import { Box3, BoxGeometry, CylinderGeometry, DoubleSide, Group, LatheGeometry, Mesh, MeshStandardMaterial, type Object3D, PlaneGeometry, type Texture, Vector2, Vector3 } from 'three';
import { profile, roundedBox } from './facade.js';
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
  /** A picture for the sides of the body (a logo), its width over its height. */
  logo?: { texture: Texture; aspect: number } | null;
  /** A tractor to draw in place of the built-in one (see `tractorFrom`). */
  tractor?: TractorModel | null;
  /** A trailer to draw in place of the built-in body: its rear doors at the origin, front along +X; `shell` names the parts that turn see-through. */
  trailer?: { object: Object3D; shell: string[] } | null;
  /** The trailer alone, standing on its landing gear. Default false. */
  parked?: boolean;
}

/** A tractor made from a model file: front along +X, its fifth wheel over the origin, wheels on y = 0. */
export interface TractorModel {
  object: Object3D;
  /** Names of the parts that steer and of those that roll (in `object`). */
  steer: string[];
  wheels: string[];
  /** Metres from the drive axle's middle to the steer axle, and how far the fifth wheel is in front of the drive axle. */
  L1: number;
  c: number;
  wheelRadius: number;
}

/** How a tractor lies in its model file. */
export interface TractorSpec {
  /** The part of the file to use: a node's name. Default the whole file. */
  node?: string;
  /** Turn about y, degrees, so it faces +X; applied first. */
  rotateY?: number;
  scale?: number;
  /** Where the fifth wheel is along x after turning and scaling, m. Default: over the rearmost wheels. */
  hitch?: number;
  /** Names of the front wheels, and of every other wheel that rolls. */
  steer?: string[];
  wheels?: string[];
  /** Wheelbase (steer to drive axle), m. Default: worked out from the wheels, else 4.1. */
  wheelbase?: number;
}

/**
 * Make a `TractorModel` from a loaded model: turned to face +X with its fifth
 * wheel at the origin, each wheel given a pivot in its own middle so it can
 * steer and roll.
 */
export function tractorFrom(model: Object3D, spec: TractorSpec = {}): TractorModel {
  const turn = new Group();
  turn.rotation.y = ((spec.rotateY ?? 0) * Math.PI) / 180;
  turn.scale.setScalar(spec.scale ?? 1);
  turn.add(model);
  turn.updateMatrixWorld(true);
  const part = spec.node ? model.getObjectByName(spec.node) : model;
  if (!part) throw new Error(`tractorFrom: the model has no node "${spec.node}"`);
  const object = new Group();
  object.name = 'tractor-model';
  object.attach(part);
  const boxOf = (o: Object3D) => new Box3().setFromObject(o);
  const pivot = (name: string) => {
    const o = object.getObjectByName(name);
    if (!o) throw new Error(`tractorFrom: the model has no node "${name}"`);
    const mid = boxOf(o).getCenter(new Vector3());
    const g = new Group();
    g.name = `pivot:${name}`;
    g.position.copy(mid);
    object.add(g);
    g.updateMatrixWorld(true);
    g.attach(o);
    return { name: g.name, x: mid.x, r: mid.y };
  };
  const steer = (spec.steer ?? []).map(pivot);
  const wheels = (spec.wheels ?? []).map(pivot);
  const mean = (l: { x: number }[]) => l.reduce((a, b) => a + b.x, 0) / l.length;
  const drive = wheels.length ? mean(wheels) : boxOf(object).min.x + 1.5;
  const hitch = spec.hitch ?? drive;
  for (const ch of object.children) ch.position.x -= hitch;
  object.traverse((o) => {
    const mesh = o as Mesh;
    if (!mesh.isMesh) return;
    mesh.castShadow = mesh.receiveShadow = true;
  });
  return {
    object,
    steer: steer.map((w) => w.name),
    wheels: [...steer, ...wheels].map((w) => w.name),
    L1: spec.wheelbase ?? (steer.length ? mean(steer) - drive : 4.1),
    c: hitch - drive,
    wheelRadius: steer[0]?.r ?? 0.52,
  };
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
  /** See-through walls and roof, so the load shows: true, false, or how much, 0 to 1. */
  setXray(on: boolean | number): void;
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
 * Build a truck. Everything is generic: a cab-over tractor, a plain box body
 * with a stripe (and a logo if given), wheels and lights; no brand. With
 * `tractor`, a model file's tractor pulls the same trailer.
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
  const bodyColor = opts.bodyColor ?? 0xf1f2f0;
  const shell = mat({ color: bodyColor, roughness: 0.38, metalness: 0.12, side: DoubleSide });
  const inside = mat({ color: 0xd8dbdc, roughness: 0.7, side: DoubleSide });
  const rail = mat({ color: 0xb4bac0, roughness: 0.3, metalness: 0.8 });
  const frame = mat({ color: 0x1f2124, roughness: 0.7, metalness: 0.3 });
  const steel = mat({ color: 0xb9bfc5, roughness: 0.28, metalness: 0.85 });
  const tyre = mat({ color: 0x17181a, roughness: 0.92 });
  const cabPaint = mat({ color: opts.cabColor ?? (articulated ? 0x1d4f8c : 0xc63b2e), roughness: 0.24, metalness: 0.25 });
  const glass = mat({ color: 0x0c1117, roughness: 0.06, metalness: 0.4 });
  const black = mat({ color: 0x141619, roughness: 0.55, metalness: 0.2 });
  const floorMat = mat({ color: 0x7c6650, roughness: 0.85 });
  const stripe = mat({ color: opts.stripeColor ?? 0x2e9e5b, roughness: 0.4, transparent: true });
  const lamp = mat({ color: 0x8e1a14, roughness: 0.3, emissive: 0xff2413, emissiveIntensity: 0.8 });
  const head = mat({ color: 0xffffff, roughness: 0.1, emissive: 0xf4f7ff, emissiveIntensity: 2.2 });
  const amber = mat({ color: 0xc9781a, roughness: 0.3, emissive: 0xff9a1f, emissiveIntensity: 0.8 });
  const slab = (g: Mesh['geometry'], m: MeshStandardMaterial, x: number, y: number, z: number, name = '') => {
    const mesh = new Mesh(g, m);
    mesh.position.set(x, y, z);
    mesh.castShadow = mesh.receiveShadow = true;
    mesh.name = name;
    return mesh;
  };

  // Box body: floor, two walls, roof and nose wall, with rails along the edges.
  const wallT = 0.05;
  const inH = H - floor - 0.1;
  const body = new Group();
  body.name = 'body';
  group.add(body);
  body.add(box(L, 0.12, W - 0.02, floorMat, L / 2, floor - 0.06, 0, 'floor'));
  const walls = [
    box(L, inH, wallT, shell, L / 2, floor + inH / 2, -W / 2 + wallT / 2, 'wall-left'),
    box(L, inH, wallT, shell, L / 2, floor + inH / 2, W / 2 - wallT / 2, 'wall-right'),
    box(0.06, inH, W, shell, L - 0.03, floor + inH / 2, 0, 'nose'),
  ];
  const roof = box(L, 0.08, W, shell, L / 2, H - 0.04, 0, 'roof');
  body.add(...walls, roof);
  const trims: Object3D[] = [];
  for (let x = 0.6; x < L - 0.2; x += 0.6) trims.push(box(0.05, 0.05, W - 0.14, rail, x, H - 0.11, 0, 'roof-bow'));
  for (const s of [-1, 1]) {
    // Bottom rail with a light every few metres, top rail, corner posts and scuff boards inside.
    body.add(box(L, 0.16, 0.05, rail, L / 2, floor - 0.05, s * (W / 2 - 0.005), 'rail'));
    trims.push(box(L, 0.1, 0.05, rail, L / 2, H - 0.06, s * (W / 2 - 0.005), 'rail'));
    body.add(box(L - 0.1, 0.28, 0.02, inside, L / 2, floor + 0.15, s * (W / 2 - wallT - 0.012), 'scuff'));
    // Inside: two load-securing rails along the walls and a post every 1.2 m.
    for (const y of [0.9, 1.7]) if (y < inH - 0.2) trims.push(box(L - 0.1, 0.11, 0.014, rail, L / 2, floor + y, s * (W / 2 - wallT - 0.012), 'lash-rail'), box(L - 0.12, 0.03, 0.004, frame, L / 2, floor + y, s * (W / 2 - wallT - 0.021), 'lash-slots'));
    for (let x = 0.6; x < L - 0.2; x += 1.2) trims.push(box(0.07, inH - 0.32, 0.01, inside, x, floor + 0.3 + (inH - 0.32) / 2, s * (W / 2 - wallT - 0.006), 'wall-post'));
    for (let x = 0.4; x < L; x += 3.1) body.add(box(0.1, 0.04, 0.02, amber, x, floor - 0.05, s * (W / 2 + 0.026), 'marker'));
    for (const y of [1, 2]) trims.push(box(L - 0.06, 0.012, 0.012, rail, L / 2, floor + (inH * y) / 3, s * (W / 2 + 0.004), 'seam'));
    trims.push(box(L, 0.34, 0.012, stripe, L * 0.5, floor + 0.36, s * (W / 2 + 0.006), 'stripe'));
    if (opts.logo) {
      const w = Math.min(L * 0.52, inH * 0.5 * opts.logo.aspect);
      const lm = mat({ map: opts.logo.texture, transparent: true, roughness: 0.45 });
      const p = new Mesh(new PlaneGeometry(w, w / opts.logo.aspect), lm);
      p.position.set(L * 0.5, floor + 0.56 + (inH - 0.56) / 2, s * (W / 2 + 0.014));
      p.rotation.y = s > 0 ? 0 : Math.PI;
      p.name = 'logo';
      trims.push(p);
    }
  }
  trims.push(box(0.05, 0.12, W + 0.02, rail, -0.0, H - 0.06, 0, 'rail'));
  body.add(...trims);
  body.add(box(L * 0.95, 0.22, 0.12, frame, L / 2, floor - 0.24, 0.5, 'chassis'), box(L * 0.95, 0.22, 0.12, frame, L / 2, floor - 0.24, -0.5, 'chassis'));
  for (let x = 1; x < L - 0.5; x += 1.4) body.add(box(0.07, 0.12, W - 0.2, frame, x, floor - 0.17, 0, 'bearer'));
  for (const s of [-1, 1]) body.add(box(0.05, 0.12, 0.34, lamp, 0.0, floor - 0.27, s * (W / 2 - 0.3), 'tail-lamp'));
  // Rear impact guard.
  body.add(box(0.1, 0.13, W - 0.3, frame, 0.18, 0.52, 0, 'rear-guard'));
  for (const s of [-1, 1]) body.add(box(0.08, floor - 0.75, 0.1, frame, 0.2, (floor + 0.35) / 2, s * 0.6, 'guard-post'));

  const wheels: Object3D[] = [];
  const steerPivots: Object3D[] = [];
  const R = 0.5;
  // A tyre with rounded shoulders and a dished steel rim, turned about z.
  const tread = (r: number, w: number) => {
    const g = new LatheGeometry([[r * 0.56, -w / 2], [r * 0.86, -w / 2 - 0.012], [r * 0.97, -w / 2 + 0.025], [r, -w / 2 + 0.06], [r, w / 2 - 0.06], [r * 0.97, w / 2 - 0.025], [r * 0.86, w / 2 + 0.012], [r * 0.56, w / 2]].map(([x, y]) => new Vector2(x, y)), 40);
    return g.rotateX(Math.PI / 2);
  };
  const rim = (r: number, w: number) => new LatheGeometry([[0.001, w / 2 - 0.03], [r * 0.2, w / 2 - 0.03], [r * 0.22, w / 2 - 0.09], [r * 0.44, w / 2 - 0.1], [r * 0.5, w / 2 - 0.015], [r * 0.58, w / 2 - 0.005]].map(([x, y]) => new Vector2(x, y)), 32).rotateX(Math.PI / 2);
  const shapes = new Map<string, [LatheGeometry, LatheGeometry]>();
  const wheel = (parent: Object3D, x: number, side: number, r = R, dual = true, steer = false) => {
    const w = dual ? 0.56 : 0.34;
    const key = `${r}|${w}`;
    if (!shapes.has(key)) shapes.set(key, [tread(r, w), rim(r, w)]);
    const [tg, rg] = shapes.get(key)!;
    const spin = new Group();
    spin.name = 'wheel';
    const disc = slab(rg, steel, 0, 0, 0);
    if (side < 0) disc.rotation.y = Math.PI;
    // Nuts, so a turning wheel can be seen to turn.
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * Math.PI * 2;
      const nut = slab(new BoxGeometry(0.05, 0.05, 0.03), black, Math.cos(a) * r * 0.33, Math.sin(a) * r * 0.33, side * (w / 2 - 0.085));
      nut.castShadow = false;
      spin.add(nut);
    }
    spin.add(slab(tg, tyre, 0, 0, 0), disc);
    const holder = new Group();
    holder.position.set(x, r, side * (W / 2 - w / 2 - 0.02));
    holder.add(spin);
    wheels.push(spin);
    parent.add(holder);
    if (steer) steerPivots.push(holder);
  };

  let tractor: Group | null = null;
  let geom: VehicleGeometry;
  let rollRadius = R;
  if (articulated) {
    const given = opts.tractor ?? null;
    // A tandem near the rear under the long-nosed tractors of a model; a tri-axle further in behind the built-in cab-over.
    const axles = given ? [1.0, 2.25] : [1.75, 3.05, 4.35];
    const over = axles.reduce((a, b) => a + b, 0) / axles.length;
    for (const x of axles) {
      for (const s of [-1, 1]) wheel(group, x, s, R, !!given);
      body.add(box(0.1, 0.1, W - 0.5, frame, x, R, 0, 'axle'));
    }
    for (const s of [-1, 1]) {
      body.add(box(0.03, 0.5, 0.5, black, axles[0]! - 0.72, 0.5, s * (W / 2 - 0.32), 'mudflap'));
      // Side skirts between the wheels and the landing gear, and a pallet box.
      const from = axles.at(-1)! + 0.85;
      body.add(box(L - 3.9 - from, 0.55, 0.03, black, (L - 3.9 + from) / 2, floor - 0.5, s * (W / 2 - 0.04), 'skirt'));
      const leg = opts.parked ? floor - 0.1 : floor - 0.5;
      body.add(box(0.12, leg, 0.12, steel, L - 3.1, floor - 0.1 - leg / 2, s * 0.85, 'landing-gear'));
      body.add(box(0.3, 0.04, 0.3, steel, L - 3.1, floor - 0.1 - leg + 0.02, s * 0.85, 'landing-foot'));
    }
    body.add(box(0.06, 0.06, 1.8, steel, L - 3.1, floor - 0.35, 0, 'landing-gear'));
    // The fifth wheel (the tractor's origin) under the kingpin, 1.6 m behind the trailer's nose (1.1 for a model's sleeper cab).
    const tx = L - (given ? 1.1 : 1.6);
    if (!opts.parked) {
      tractor = new Group();
      tractor.name = 'tractor';
      tractor.position.x = tx;
      group.add(tractor);
    }
    if (tractor && given) {
      const copy = given.object.clone(true);
      tractor.add(copy);
      for (const n of given.wheels) {
        const o = copy.getObjectByName(n);
        if (!o) continue;
        const spin = new Group();
        spin.add(...o.children);
        o.add(spin);
        wheels.push(spin);
        if (given.steer.includes(n)) steerPivots.push(o);
      }
      rollRadius = given.wheelRadius;
      geom = { L1: given.L1, c: given.c, L2: tx - over, rearOverhang: over, deltaMax: (40 * Math.PI) / 180, deltaPerMetre: 0.06 };
    } else {
      if (tractor) cabOver(tractor, { box, slab, cabPaint, glass, black, steel, frame, head, amber, lamp, floor });
      if (tractor) {
        for (const s of [-1, 1]) wheel(tractor, -0.5, s);
        for (const s of [-1, 1]) wheel(tractor, 3.3, s, R, false, true);
      }
      // Fifth wheel at the tractor's origin; drive axle 0.5 behind it, steer axle 3.3 ahead.
      geom = { L1: 3.8, c: 0.5, L2: tx - over, rearOverhang: over, deltaMax: (40 * Math.PI) / 180, deltaPerMetre: 0.06 };
    }
  } else {
    for (const s of [-1, 1]) wheel(group, 1.6, s);
    const cab = new Group();
    cab.name = 'cab';
    cab.position.x = L + 0.15;
    group.add(cab);
    cab.add(box(3.4, 0.3, 1.0, frame, 1.2, 0.85, 0, 'frame'));
    cab.add(slab(profile([[0.12, 0.75], [2.55, 0.75], [2.62, 1.4], [2.0, 1.72], [1.42, 2.62], [0.12, 2.68]], 2.36, 0.08), cabPaint, 0, 0, 0, 'cab'));
    const ws = box(1.02, 0.03, 2.0, glass, 1.78, 2.2, 0, 'windshield');
    ws.rotation.z = -1.0;
    cab.add(ws);
    for (const s of [-1, 1]) cab.add(box(0.95, 0.62, 0.03, glass, 0.85, 2.15, s * 1.175, 'side-window'));
    cab.add(box(0.06, 0.4, 1.5, black, 2.68, 1.1, 0, 'grille'));
    cab.add(slab(roundedBox(0.35, 0.36, 2.42, 0.06), black, 2.55, 0.45, 0, 'bumper'));
    for (const s of [-1, 1]) {
      cab.add(box(0.06, 0.2, 0.34, head, 2.68, 1.12, s * 0.95, 'headlamp'), box(0.12, 0.4, 0.22, black, 1.75, 2.0, s * 1.42, 'mirror'));
      wheel(cab, 2.0, s, R, false, true);
    }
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

  let seen = -1;
  const see: MeshStandardMaterial[] = [];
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
      const k = clamp01(Number(on));
      if (k === seen) return;
      seen = k;
      const through = k > 0.001;
      if (shell.transparent !== through) {
        shell.transparent = through;
        shell.needsUpdate = true;
      }
      shell.opacity = 1 - 0.93 * k;
      shell.depthWrite = k < 0.5;
      stripe.opacity = 1 - 0.75 * k;
      for (const m of see) {
        m.transparent = through;
        m.opacity = 1 - 0.8 * k;
        m.depthWrite = k < 0.5;
        m.needsUpdate = true;
      }
      roof.visible = k < 0.5;
      for (const t of trims) t.visible = k < 0.5 || t.name === 'stripe';
      for (const w of [...walls, roof]) {
        w.castShadow = k < 0.5;
        w.renderOrder = through ? 2 : 0;
      }
    },
    articulate(phi, steer) {
      if (tractor) tractor.rotation.y = phi;
      for (const p of steerPivots) p.rotation.y = steer;
    },
    roll(m) {
      for (const w of wheels) w.rotation.z = -m / rollRadius;
    },
    pose(p, y = 0, pitch = 0) {
      group.position.set(p.x, y, p.z);
      group.rotation.set(0, p.h, pitch);
      truck.articulate(p.phi, p.steer);
      truck.roll(p.s);
    },
    geom,
    dispose() {
      group.traverse((o) => {
        // A tractor from a model file shares its geometry with the file's other copies.
        let p: Object3D | null = o;
        while (p && p.name !== 'tractor-model' && p.name !== 'trailer-model') p = p.parent;
        if (!p) (o as Mesh).geometry?.dispose();
      });
      for (const m of mats) m.dispose();
    },
  };
  if (opts.trailer) {
    // The caller's trailer stands where the built-in one would; only the tractor and its articulation stay.
    for (const o of [...group.children]) if (o !== tractor) o.visible = false;
    const copy = opts.trailer.object.clone(true);
    copy.name = 'trailer-model';
    for (const name of opts.trailer.shell)
      copy.getObjectByName(name)?.traverse((o) => {
        const m = o as Mesh;
        if (!m.isMesh) return;
        const own = (Array.isArray(m.material) ? m.material[0]! : m.material).clone() as MeshStandardMaterial;
        m.material = own;
        mats.push(own);
        see.push(own);
      });
    copy.traverse((o) => ((o as Mesh).isMesh ? (o.castShadow = o.receiveShadow = true) : 0));
    group.add(copy);
  }
  truck.setGate(0);
  truck.setRearDoors(0);
  truck.setXray(opts.xray ?? true);
  return truck;
}

interface CabParts {
  box: typeof box;
  slab: (g: Mesh['geometry'], m: MeshStandardMaterial, x: number, y: number, z: number, name?: string) => Mesh;
  cabPaint: MeshStandardMaterial;
  glass: MeshStandardMaterial;
  black: MeshStandardMaterial;
  steel: MeshStandardMaterial;
  frame: MeshStandardMaterial;
  head: MeshStandardMaterial;
  amber: MeshStandardMaterial;
  lamp: MeshStandardMaterial;
  floor: number;
}

/** A cab-over tractor: a tall cab with a raked screen, roof deflector, side fairings, bumper and lights. */
function cabOver(to: Group, p: CabParts): void {
  const { box: b, slab, cabPaint, glass, black, steel, frame, head, amber } = p;
  for (const s of [-1, 1]) to.add(b(5.2, 0.24, 0.1, frame, 1.6, 0.84, s * 0.42, 'frame'));
  to.add(b(1.1, 0.08, 1.1, steel, 0, p.floor - 0.12, 0, 'fifth-wheel'));
  // The cab: side profile with a raked front, rounded edges.
  to.add(slab(profile([[2.22, 1.02], [4.52, 1.02], [4.54, 1.92], [4.26, 3.02], [4.02, 3.2], [2.22, 3.22]], 2.46, 0.09), cabPaint, 0, 0, 0, 'cab'));
  // The deflector over it, up to the trailer's roof, and fairings behind the doors.
  to.add(slab(profile([[2.3, 3.28], [4.0, 3.28], [3.5, 3.62], [2.5, 3.92], [2.3, 3.92]], 2.36, 0.06), cabPaint, 0, 0, 0, 'deflector'));
  for (const s of [-1, 1]) {
    to.add(b(0.62, 2.5, 0.05, cabPaint, 1.95, 2.3, s * 1.2, 'fairing'));
    to.add(slab(roundedBox(1.95, 0.62, 0.36, 0.05), cabPaint, 1.32, 0.34, s * 1.06, 'side-fairing'));
    to.add(b(1.9, 0.05, 0.3, steel, 1.32, 0.99, s * 1.06, 'step'));
  }
  // Windscreen, its sun visor, side windows.
  const tilt = Math.atan2(3.02 - 1.92, 4.26 - 4.54);
  const screen = b(1.02, 0.03, 2.2, glass, 4.405 + 0.085, 2.48, 0, 'windshield');
  screen.rotation.z = tilt;
  to.add(screen);
  const visor = b(0.34, 0.03, 2.3, black, 4.42, 3.1, 0, 'visor');
  visor.rotation.z = -0.35;
  to.add(visor);
  for (const s of [-1, 1]) {
    to.add(slab(profile([[3.0, 2.02], [4.28, 2.02], [4.1, 2.86], [3.0, 2.86]], 0.02, 0), glass, 0, 0, s * 1.232, 'side-window'));
    to.add(b(0.02, 2.0, 0.012, black, 2.96, 2.1, s * 1.232, 'door-gap'));
    to.add(b(0.16, 0.035, 0.03, black, 3.1, 1.86, s * 1.25, 'handle'));
    // Mirrors on arms, steps under the door.
    to.add(slab(roundedBox(0.14, 0.62, 0.26, 0.04), black, 4.5, 2.2, s * 1.5, 'mirror'), b(0.05, 0.05, 0.3, black, 4.46, 2.8, s * 1.36, 'mirror-arm'));
    for (const y of [0.4, 0.7]) to.add(b(0.5, 0.04, 0.2, black, 2.62, y, s * 1.16, 'step'));
    // Wheel arch over the steer wheel.
    const arch = slab(new CylinderGeometry(0.64, 0.64, 0.44, 28, 1, false, -Math.PI / 2, Math.PI), black, 3.3, 0.52, s * 1.06, 'arch');
    arch.rotation.x = Math.PI / 2;
    arch.rotation.z = 0;
    arch.rotation.order = 'XYZ';
    to.add(arch);
    to.add(b(0.06, 0.17, 0.5, head, 4.64, 0.72, s * 0.88, 'headlamp'), b(0.06, 0.06, 0.5, amber, 4.645, 0.86, s * 0.88, 'indicator'));
    to.add(b(0.05, 0.05, 0.14, amber, 4.12, 3.26, s * 0.9, 'marker'));
  }
  // Grille with slats between the lamps, bumper below.
  to.add(b(0.05, 0.78, 1.7, black, 4.62, 1.45, 0, 'grille'));
  for (let i = 0; i < 5; i++) to.add(b(0.05, 0.035, 1.62, steel, 4.645, 1.15 + i * 0.15, 0, 'slat'));
  to.add(slab(roundedBox(0.5, 0.62, 2.5, 0.08), cabPaint, 4.42, 0.32, 0, 'bumper'));
  to.add(b(0.04, 0.2, 1.1, black, 4.68, 0.5, 0, 'intake'));
  // Behind the cab: tanks and the air lines' bracket.
  for (const s of [-1, 1]) to.add(b(0.06, 0.7, 0.06, steel, 1.55, 1.5, s * 0.3, 'line-post'));
}
