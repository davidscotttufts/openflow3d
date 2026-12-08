// Set dressing for the showcase: things a real fulfilment centre has that the simulation
// doesn't model (reserve pallet racking, packing benches, roll cages, carton flow racks, a
// stretch wrapper, parked pallet jacks, packers), plus a robot-arm palletizer that replaces
// the engine's gantry and moves with the simulation.
//
// Models (examples/assets, credited in NOTICE): pallet racking, pallet jack, packing station
// and the pallet under each load by Open Robotics (CC BY 4.0); the packers are MakeHuman figures (CC0, see people.ts).
// Everything else here is drawn in code.
import { type FlowNode, Palletizer, type Simulation } from '../../src/core/index.js';
import type { EquipmentRenderer } from '../../src/three/index.js';
import {
  type AnimationClip,
  AnimationMixer,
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
    w.rotation.y = -Math.PI / 2; // facing the bench (−x)
    w.traverse((o) => (o.castShadow = true));
    group.add(w);
    if (clip) {
      const mixer = new AnimationMixer(w);
      mixer.clipAction(clip).play();
      mixers.push({ mixer, duration: clip.duration, offset: i * 0.37 });
    }
  });
  for (const c of layout.cages) {
    const cage = rollCage(c.fill);
    cage.position.set(c.x, 0, c.z);
    cage.rotation.y = (c.yaw * Math.PI) / 180;
    group.add(cage);
  }
  for (const f of layout.flowRacks) {
    const fr = flowRack();
    fr.position.set(f.x, 0, f.z);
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
  return { group, update };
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
 * Palletizers as a robot cell: the pallet station, an arm beside it and a low guard. The arm
 * picks each case from the end of the infeed (−z, local) and places it on the pallet, one
 * cycle per case, driven by simulation time, so seeking shows the same pose every time.
 */
export const robotPalletizer: EquipmentRenderer = (node) => {
  if (!(node instanceof Palletizer)) return null;
  const g = new Group();
  g.name = `palletizer:${node.id}`;
  g.position.set(node.frame.origin.x, node.frame.origin.y, node.frame.origin.z);
  g.rotation.y = -node.frame.yaw;
  g.add(new Mesh(box(1.5, 0.12, 1.1), grey), new Mesh(box(1.2, 0.03, 0.8), wood).translateY(0.12));
  // Guard posts on the far side, so the forklift side stays open.
  for (const z of [-1.0, 0, 1.0]) g.add(new Mesh(box(0.08, 1.4, 0.08), yellow).translateX(-1.15).translateZ(z));
  g.add(new Mesh(new BoxGeometry(0.02, 1.0, 2.0), mesh).translateX(-1.15).translateY(0.85));
  const arm = robotArm();
  arm.root.position.set(1.25, 0, -0.55);
  g.add(arm.root);
  const cycle = 4;
  // Joint angles for "over the infeed" and "over the pallet", eased between.
  // The turret's forward is local +x; turning by θ points it at (cos θ, −sin θ) in (x, z).
  const aim = (x: number, z: number) => Math.atan2(-(z - arm.root.position.z), x - arm.root.position.x);
  const pickYaw = aim(0, -1.05); // the end of the infeed
  const placeYaw = aim(0, 0); // the pallet
  const ease = (t: number) => t * t * (3 - 2 * t);
  const pose = (yaw: number, reach: number, lift: number) => {
    arm.turret.rotation.y = yaw;
    // Shoulder leans forward with reach; elbow drops the forearm as the arm reaches down.
    arm.shoulder.rotation.z = -0.35 - reach * 0.35;
    arm.elbow.rotation.z = -0.55 + reach * 0.2 - lift * 0.35;
    // Keep the head level.
    arm.wrist.rotation.z = -(arm.shoulder.rotation.z + arm.elbow.rotation.z);
  };
  const update = (n: FlowNode, sim: Simulation) => {
    const busy = (n as Palletizer).stack.length > 0;
    if (!busy) {
      pose(placeYaw, 0, 0.6);
      arm.carried.visible = false;
      return;
    }
    const t = (sim.time % cycle) / cycle;
    // 0–0.4 swing to the pallet carrying a case, 0.4–0.5 place, 0.5–0.9 swing back, 0.9–1 pick.
    if (t < 0.4) pose(pickYaw + (placeYaw - pickYaw) * ease(t / 0.4), 0.5, 0.6 * Math.sin((t / 0.4) * Math.PI));
    else if (t < 0.5) pose(placeYaw, 0.5, 0);
    else if (t < 0.9) pose(placeYaw + (pickYaw - placeYaw) * ease((t - 0.5) / 0.4), 0.5, 0.6 * Math.sin(((t - 0.5) / 0.4) * Math.PI));
    else pose(pickYaw, 0.55, 0);
    arm.carried.visible = t < 0.45 || t > 0.95;
  };
  g.traverse((o) => {
    o.castShadow = true;
    o.receiveShadow = true;
  });
  return { object: g, update };
};
