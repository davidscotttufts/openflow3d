// Set dressing for the showcase: things a real fulfilment centre has that the simulation
// doesn't model (reserve pallet racking, packing benches, roll cages, carton flow racks, a
// stretch wrapper, parked pallet jacks, packers), plus a robot-arm palletizer that replaces
// the engine's gantry and moves with the simulation.
//
// Models (examples/assets, credited in NOTICE): pallet racking, pallet jack, packing station
// and the pallet under each load by Open Robotics (CC BY 4.0); the packers are MakeHuman figures (CC0, peopleSlot in src/three/people.ts).
// Everything else here is drawn in code.
import { type FlowNode, type Load, Palletizer, type Simulation, pose } from '../../src/core/index.js';
import type { EquipmentRenderer } from '../../src/three/index.js';
import {
  type AnimationClip,
  AnimationMixer,
  Box3,
  BoxGeometry,
  CylinderGeometry,
  DoubleSide,
  Group,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  type Object3D,
  Quaternion,
  Vector3,
} from 'three';
import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';

export interface PropModels {
  rack: GLTF;
  palletLoad: GLTF;
  palletJack: GLTF;
  packingStation: GLTF;
  /** The people: a varied copy per key and its clips (the showcase's `operator` model). */
  person: (key: number) => { object: Object3D; animations: AnimationClip[] };
}

export interface Props {
  group: Group;
  /** Move what moves (packers, the stretch wrapper's turntable) to the simulation's time. */
  update(time: number): void;
  /** Footprints (x, z, metres) and heights of everything set down here, for the walk view's `walkWorld`. */
  obstacles: { id: string; x0: number; z0: number; x1: number; z1: number; height: number }[];
}

const UP = new Vector3(0, 1, 0);
const at = (x: number, y: number, z: number, yawDeg = 0, s = 1) =>
  new Matrix4().compose(new Vector3(x, y, z), new Quaternion().setFromAxisAngle(UP, (yawDeg * Math.PI) / 180), new Vector3(s, s, s));

/** Many copies of a model as instanced meshes: one draw call per mesh of the model, however many copies. */
function instances(src: Object3D, places: Matrix4[], shadows = true): Group {
  const g = new Group();
  src.updateMatrixWorld(true);
  src.traverse((o) => {
    const m = o as Mesh;
    if (!m.isMesh) return;
    const im = new InstancedMesh(m.geometry, m.material, places.length);
    places.forEach((p, i) => im.setMatrixAt(i, p.clone().multiply(m.matrixWorld)));
    im.castShadow = shadows;
    im.receiveShadow = true;
    im.computeBoundingSphere();
    g.add(im);
  });
  return g;
}

/** A small seeded random number generator, so the set dressing is the same on every visit. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

const steel = new MeshStandardMaterial({ color: 0x8a96a3, roughness: 0.5, metalness: 0.5 });
const dark = new MeshStandardMaterial({ color: 0x2f3640, roughness: 0.6, metalness: 0.3 });
const yellow = new MeshStandardMaterial({ color: 0xf2c230, roughness: 0.6 });
const blueSteel = new MeshStandardMaterial({ color: 0x2f6fd6, roughness: 0.5, metalness: 0.3 });
const mesh = new MeshStandardMaterial({ color: 0xb9c2cc, roughness: 0.5, metalness: 0.6, transparent: true, opacity: 0.55, side: DoubleSide, depthWrite: false });
const card = new MeshStandardMaterial({ color: 0xc89a62, roughness: 0.85 });
const box = (w: number, h: number, d: number) => new BoxGeometry(w, h, d).translate(0, h / 2, 0);

/** A wire-mesh roll cage on castors, 0.8 × 0.7 × 1.8 m, part filled with cartons. */
function rollCage(fill: number): Group {
  const g = new Group();
  const post = box(0.03, 1.75, 0.03);
  for (const [x, z] of [[-0.39, -0.34], [0.39, -0.34], [-0.39, 0.34], [0.39, 0.34]]) g.add(new Mesh(post, steel).translateX(x!).translateZ(z!).translateY(0.12));
  const base = new Mesh(box(0.8, 0.04, 0.7), steel).translateY(0.1);
  const back = new Mesh(new BoxGeometry(0.8, 1.7, 0.005), mesh).translateY(1.0).translateZ(-0.34);
  const left = new Mesh(new BoxGeometry(0.005, 1.7, 0.7), mesh).translateY(1.0).translateX(-0.39);
  const right = left.clone().translateX(0.78);
  g.add(base, back, left, right);
  for (const [x, z] of [[-0.32, -0.27], [0.32, -0.27], [-0.32, 0.27], [0.32, 0.27]]) g.add(new Mesh(new CylinderGeometry(0.05, 0.05, 0.04, 10).rotateX(Math.PI / 2), dark).translateX(x!).translateZ(z!).translateY(0.05));
  const rows = Math.round(fill * 4);
  for (let r = 0; r < rows; r++) for (const x of [-0.18, 0.18]) g.add(new Mesh(box(0.34, 0.3, 0.6), card).translateX(x).translateY(0.15 + r * 0.31));
  return g;
}

/** A carton flow rack: three sloped lanes of rollers, cartons sitting in them. 2.4 m long (along z), 1.2 m deep, 2 m tall. */
function flowRack(): Group {
  const g = new Group();
  for (const [x, z] of [[-0.55, -1.15], [0.55, -1.15], [-0.55, 1.15], [0.55, 1.15]]) g.add(new Mesh(box(0.06, x! < 0 ? 2.0 : 1.7, 0.06), blueSteel).translateX(x!).translateZ(z!));
  for (const y of [0.45, 1.0, 1.55]) {
    const lane = new Mesh(new BoxGeometry(1.15, 0.04, 2.3), steel);
    lane.position.set(0, y, 0);
    lane.rotation.x = 0; // lanes run along z
    lane.rotation.z = -0.12; // sloping down towards the picker (+x)
    g.add(lane);
    for (let i = 0; i < 3; i++) for (let k = -1; k <= 1; k++) g.add(new Mesh(box(0.34, 0.28, 0.6), card).translateX(-0.35 + i * 0.36).translateY(y + 0.04 + (0.35 - i * 0.36) * 0.12).translateZ(k * 0.72));
  }
  return g;
}

/** A turntable stretch wrapper with a wrapped pallet on it; the table turns with simulation time. */
function stretchWrapper(palletLoad: Object3D): { object: Group; table: Group } {
  const g = new Group();
  const table = new Group();
  table.add(new Mesh(new CylinderGeometry(0.95, 0.95, 0.12, 32).translate(0, 0.06, 0), dark));
  const load = palletLoad.clone();
  load.position.y = 0.12;
  table.add(load);
  g.add(table);
  g.add(new Mesh(box(0.3, 2.4, 0.3), yellow).translateX(1.35));
  g.add(new Mesh(box(0.5, 0.35, 0.5), dark).translateX(1.2).translateY(1.2));
  g.add(new Mesh(new CylinderGeometry(0.08, 0.08, 0.5, 12).translate(0, 0.25, 0), new MeshStandardMaterial({ color: 0xeef3f8, roughness: 0.2 })).translateX(1.02).translateY(1.15));
  return { object: g, table };
}

export interface PropsLayout {
  /** Reserve racking: double rows along x between x0 and x1, starting at z0, `rows` of them. */
  racks: { x0: number; x1: number; z0: number; rows: number };
  /** Packing benches along the west wall at these z. */
  packing: { x: number; z: number[] };
  flowRacks: { x: number; z: number }[];
  wrapper: { x: number; z: number };
  palletJacks: { x: number; z: number; yaw: number }[];
  cages: { x: number; z: number; yaw: number; fill: number }[];
}

export function makeProps(m: PropModels, layout: PropsLayout): Props {
  const group = new Group();
  group.name = 'props';
  const rand = rng(7);

  // Reserve racking: bays 2.64 m wide, back-to-back rows 1.52 m deep, 3.6 m aisles; beams at 1.5 and 3.0 m.
  const BAY = 2.64;
  const DEPTH = 1.52;
  const PITCH = 2 * DEPTH + 3.6;
  const bays: Matrix4[] = [];
  const pallets: Matrix4[] = [];
  const { x0, x1, z0, rows } = layout.racks;
  const nb = Math.floor((x1 - x0) / BAY);
  for (let r = 0; r < rows; r++) {
    for (const back of [0, 1]) {
      const z = z0 + r * PITCH + DEPTH / 2 + back * DEPTH;
      for (let b = 0; b < nb; b++) {
        const x = x0 + BAY / 2 + b * BAY;
        bays.push(at(x, 0, z, back ? 180 : 0));
        for (const y of [0, 1.5, 3.05]) for (const dx of [-0.65, 0.65]) if (rand() < 0.78) pallets.push(at(x + dx, y + 0.01, z, 90 + (rand() < 0.5 ? 0 : 180)));
      }
    }
  }
  group.add(instances(m.rack.scene, bays), instances(m.palletLoad.scene, pallets));
  // Floor markings: an amber line along each rack face.
  const lines: Matrix4[] = [];
  for (let r = 0; r < rows; r++) for (const z of [z0 + r * PITCH - 0.1, z0 + r * PITCH + 2 * DEPTH + 0.1]) lines.push(new Matrix4().compose(new Vector3((x0 + x0 + nb * BAY) / 2, 0.008, z), new Quaternion(), new Vector3(nb * BAY, 0.004, 0.1)));
  const lm = new InstancedMesh(new BoxGeometry(1, 1, 1), yellow, lines.length);
  lines.forEach((l, i) => lm.setMatrixAt(i, l));
  group.add(lm);

  // Packing benches along the west wall, each with a packer and a roll cage.
  const benches = layout.packing.z.map((z) => at(layout.packing.x, 0, z, 0));
  group.add(instances(m.packingStation.scene, benches));
  const mixers: { mixer: AnimationMixer; duration: number; offset: number }[] = [];
  layout.packing.z.forEach((z, i) => {
    const { object: w, animations } = m.person(0x5eed + i);
    const clip = animations.find((a) => a.name === 'Work') ?? animations[0];
    w.position.set(layout.packing.x + 1.05, 0, z);
    w.rotation.y = Math.PI; // facing the bench (−x); people models face +x
    w.traverse((o) => (o.castShadow = true));
    group.add(w);
    if (clip) {
      const mixer = new AnimationMixer(w);
      mixer.clipAction(clip).play();
      mixers.push({ mixer, duration: clip.duration, offset: i * 0.37 });
    }
  });
  const placed: Object3D[] = [];
  for (const c of layout.cages) {
    const cage = rollCage(c.fill);
    cage.position.set(c.x, 0, c.z);
    cage.rotation.y = (c.yaw * Math.PI) / 180;
    cage.name = `cage-${placed.length}`;
    placed.push(cage);
    group.add(cage);
  }
  for (const f of layout.flowRacks) {
    const fr = flowRack();
    fr.position.set(f.x, 0, f.z);
    fr.name = `flow-rack-${placed.length}`;
    placed.push(fr);
    group.add(fr);
  }
  group.add(instances(m.palletJack.scene, layout.palletJacks.map((p) => at(p.x, 0, p.z, p.yaw))));
  const wrapper = stretchWrapper(m.palletLoad.scene);
  wrapper.object.position.set(layout.wrapper.x, 0, layout.wrapper.z);
  group.add(wrapper.object);

  const update = (time: number) => {
    for (const x of mixers) x.mixer.setTime((time * 0.8 + x.offset) % x.duration);
    // One turn every 12 s.
    wrapper.table.rotation.y = ((time % 12) / 12) * Math.PI * 2;
  };
  update(0);

  // What the walk view walks round: the rack rows as blocks, and each other prop's own box.
  const obstacles: Props['obstacles'] = [];
  for (let r = 0; r < rows; r++) obstacles.push({ id: `racks-${r}`, x0, z0: z0 + r * PITCH, x1: x0 + nb * BAY, z1: z0 + r * PITCH + 2 * DEPTH, height: 4.5 });
  const add = (id: string, b: Box3) => obstacles.push({ id, x0: b.min.x, z0: b.min.z, x1: b.max.x, z1: b.max.z, height: b.max.y });
  const benchBox = new Box3().setFromObject(m.packingStation.scene);
  benches.forEach((mat, i) => add(`bench-${i}`, benchBox.clone().applyMatrix4(mat)));
  const jackBox = new Box3().setFromObject(m.palletJack.scene);
  layout.palletJacks.forEach((p, i) => add(`pallet-jack-${i}`, jackBox.clone().applyMatrix4(at(p.x, 0, p.z, p.yaw))));
  group.updateMatrixWorld(true);
  for (const o of [...placed, wrapper.object]) add(o.name || 'wrapper', new Box3().setFromObject(o));
  return { group, update, obstacles };
}

// ---------------------------------------------------------------- robot-arm palletizer

const orange = new MeshStandardMaterial({ color: 0xe0882f, roughness: 0.45, metalness: 0.25 });
const grey = new MeshStandardMaterial({ color: 0x4a525c, roughness: 0.5, metalness: 0.4 });
const wood = new MeshStandardMaterial({ color: 0xb08a5a, roughness: 0.9 });

/** A six-axis-style arm: base, turret, upper arm, forearm and a vacuum head. Returns the joints to drive. */
function robotArm() {
  const root = new Group();
  root.add(new Mesh(new CylinderGeometry(0.32, 0.38, 0.35, 24).translate(0, 0.175, 0), grey));
  const turret = new Group();
  turret.position.y = 0.35;
  turret.add(new Mesh(new CylinderGeometry(0.26, 0.3, 0.35, 24).translate(0, 0.175, 0), orange));
  root.add(turret);
  const shoulder = new Group();
  shoulder.position.set(0.1, 0.5, 0);
  turret.add(shoulder);
  shoulder.add(new Mesh(new CylinderGeometry(0.17, 0.17, 0.42, 20).rotateX(Math.PI / 2), grey));
  // Upper arm: 1.1 m, pointing up at rest.
  shoulder.add(new Mesh(box(0.2, 1.1, 0.22), orange));
  const elbow = new Group();
  elbow.position.y = 1.1;
  shoulder.add(elbow);
  elbow.add(new Mesh(new CylinderGeometry(0.14, 0.14, 0.34, 20).rotateX(Math.PI / 2), grey));
  // Forearm: 1.0 m, pointing along +x at rest.
  elbow.add(new Mesh(new BoxGeometry(1.0, 0.16, 0.18).translate(0.5, 0, 0), orange));
  const wrist = new Group();
  wrist.position.x = 1.0;
  elbow.add(wrist);
  wrist.add(new Mesh(new CylinderGeometry(0.06, 0.06, 0.25, 12).translate(0, -0.125, 0), grey));
  wrist.add(new Mesh(new BoxGeometry(0.42, 0.06, 0.32).translate(0, -0.28, 0), dark));
  const carried = new Mesh(box(0.4, 0.3, 0.3), card);
  carried.position.y = -0.61;
  wrist.add(carried);
  return { root, turret, shoulder, elbow, wrist, carried };
}

/**
 * Palletizers as a robot cell: the pallet station, an arm beside it and a guard. The arm takes
 * the case the palletizer is placing (`placement`) from where it stood at the end of the
 * infeed, lifts it clear of the stack as it is now, carries it over and sets it down in its
 * own place on the pallet (`poseOf`), turned the way the pattern lays it. The joints come
 * from the gripper's position (two-link inverse kinematics), every frame, from simulation
 * time, so seeking shows the same pose every time. Hide the case being placed from the load
 * layer (`placing`): the arm draws it.
 */
export const robotPalletizer: EquipmentRenderer = (node) => {
  if (!(node instanceof Palletizer)) return null;
  const g = new Group();
  g.name = `palletizer:${node.id}`;
  g.position.set(node.frame.origin.x, node.frame.origin.y, node.frame.origin.z);
  g.rotation.y = -node.frame.yaw;
  g.add(new Mesh(box(1.5, 0.12, 1.1), grey), new Mesh(box(1.2, 0.03, 0.8), wood).translateY(0.12));
  // Guard on the far side from the arm; the side towards the forklift aisle (+z) stays open.
  for (const z of [-1.0, 0, 1.0]) g.add(new Mesh(box(0.08, 1.4, 0.08), yellow).translateX(-1.15).translateZ(z));
  g.add(new Mesh(new BoxGeometry(0.02, 1.0, 2.0), mesh).translateX(-1.15).translateY(0.85));
  const arm = robotArm();
  arm.root.position.set(1.25, 0, -0.55);
  g.add(arm.root);

  // The arm's geometry (see robotArm): shoulder pivot 0.85 m up and 0.1 m out from the
  // base's axis; upper arm 1.1 m, forearm 1.0 m; the gripper face 0.31 m under the wrist.
  const L1 = 1.1;
  const L2 = 1.0;
  const PIVOT = 0.85;
  const OUT = 0.1;
  const FACE = 0.31;
  const local = new Vector3();
  /** Point the arm so the wrist is at (x, y, z) in the cell's frame. */
  const reach = (x: number, y: number, z: number) => {
    const dx = x - arm.root.position.x;
    const dz = z - arm.root.position.z;
    arm.turret.rotation.y = Math.atan2(-dz, dx);
    const r = Math.hypot(dx, dz) - OUT;
    const h = y - PIVOT;
    const d = Math.min(L1 + L2 - 1e-3, Math.max(Math.abs(L1 - L2) + 1e-3, Math.hypot(r, h)));
    // Elbow up: the forearm turns down from the upper arm by γ.
    const gamma = -Math.acos((d * d - L1 * L1 - L2 * L2) / (2 * L1 * L2));
    const up = Math.atan2(h, r) - Math.atan2(L2 * Math.sin(gamma), L1 + L2 * Math.cos(gamma));
    arm.shoulder.rotation.z = up - Math.PI / 2;
    arm.elbow.rotation.z = Math.PI / 2 + gamma;
    // Keep the gripper level.
    arm.wrist.rotation.z = -(arm.shoulder.rotation.z + arm.elbow.rotation.z);
  };
  const toLocal = (p: { x: number; y: number; z: number }) => {
    g.updateMatrixWorld();
    return g.worldToLocal(local.set(p.x, p.y, p.z)).clone();
  };
  const ease = (t: number) => {
    const u = Math.min(1, Math.max(0, t));
    return u * u * (3 - 2 * u);
  };
  const lerp = (a: Vector3, b: Vector3, t: number) => a.clone().lerp(b, ease(t));
  const slot = pose();
  const rest = new Vector3(0.2, 1.6, -0.3);

  const update = (n: FlowNode, sim: Simulation) => {
    const p = (n as Palletizer).placement;
    if (!p) {
      reach(rest.x, rest.y, rest.z);
      arm.carried.visible = false;
      return;
    }
    const c = p.load;
    const t = (sim.time - p.since) / p.duration;
    // Where the case starts and ends, by its base, in the cell's frame.
    const from = toLocal(p.from);
    (n as Palletizer).poseOf(c, slot);
    const to = toLocal(slot);
    // Clear the stack as it is now (the cases already placed) and the infeed, by 0.15 m.
    let top = 0.15;
    for (const o of (n as Palletizer).stack) {
      if (o === c) continue;
      const q = (n as Palletizer).poseOf(o, pose());
      top = Math.max(top, toLocal(q).y + o.height);
    }
    const clear = Math.max(top, from.y + c.height) + c.height + 0.15;
    // Wrist targets: the gripper face on the case's top.
    const lift = c.height + FACE;
    const pick = from.clone().setY(from.y + lift);
    const place = to.clone().setY(to.y + lift);
    const pickHigh = pick.clone().setY(clear + FACE);
    const placeHigh = place.clone().setY(clear + FACE);
    // 0–.2 over the case, .2–.3 down and grip, .3–.4 up, .4–.7 across, .7–.82 down, release, .82–1 back up.
    let w: Vector3;
    if (t < 0.2) w = lerp(rest, pickHigh, t / 0.2);
    else if (t < 0.3) w = lerp(pickHigh, pick, (t - 0.2) / 0.1);
    else if (t < 0.4) w = lerp(pick, pickHigh, (t - 0.3) / 0.1);
    else if (t < 0.7) w = lerp(pickHigh, placeHigh, (t - 0.4) / 0.3);
    else if (t < 0.82) w = lerp(placeHigh, place, (t - 0.7) / 0.12);
    else w = lerp(place, rest, (t - 0.82) / 0.18);
    reach(w.x, w.y, w.z);
    // The case: on the infeed until gripped, in the gripper until released, then on the pallet.
    const held = t >= 0.25 && t < 0.8;
    arm.carried.visible = held;
    if (held) {
      arm.carried.scale.set(c.length / 0.4, c.height / 0.3, c.width / 0.3);
      arm.carried.position.y = -FACE - c.height;
      // Turn it from the way it stood to the way it lies on the pallet, in the gripper's frame.
      const k = ease((t - 0.4) / 0.3);
      const yaw = (p.from.yaw - node.frame.yaw) * (1 - k) + (slot.yaw - node.frame.yaw) * k;
      arm.carried.rotation.y = -yaw - arm.turret.rotation.y;
    }
  };
  g.traverse((o) => {
    o.castShadow = true;
    o.receiveShadow = true;
  });
  return { object: g, update };
};

/**
 * For the load layer: the cases palletizers are placing right now and have not yet set down
 * (the arm draws them in its gripper). Before the grip and after the release the layer draws
 * them where they stand.
 */
export function placing(load: Load): boolean {
  const h = load.holder;
  if (!(h instanceof Palletizer)) return false;
  const p = h.placement;
  if (!p || p.load !== load) return false;
  const t = (h.sim.time - p.since) / p.duration;
  return t >= 0.25 && t < 0.8;
}
