// A robot arm in the 3D view (openflow3d/kinematics, experimental): an
// invented six-axis arm repeats one pick-and-place cycle between two
// conveyors. The arm is drawn as simple links over a FlowView, posed every
// frame from the cycle's trajectory at the view's time. `npm run demo` builds
// it into site/kinematics.html.
import { CylinderGeometry, Group, Mesh, MeshStandardMaterial, Quaternion, SphereGeometry, Vector3 } from 'three';
import { scenarioTimeline } from '../../src/core/index.js';
import { type Motion, type ProfileKind, type Vec3, cycleTime, loadArm, motionAt, trajectoryCsv } from '../../src/kinematics/index.js';
import { FlowView } from '../../src/three/index.js';
import armFile from '../kinematics/generic-arm.json';

const arm = loadArm(armFile);
// The arm stands on a pedestal; its base frame is z-up, the view's is y-up.
const BASE = new Vector3(0, 0.55, 0);
const toView = (p: Vec3) => new Vector3(BASE.x + p[0], BASE.y + p[2], BASE.z - p[1]);
const TOP = 0.8 + 0.3 - BASE.y; // conveyor top plus a tote, above the arm's base
const pick: Vec3 = [0.75, -0.45, TOP];
const place: Vec3 = [0.75, 0.45, TOP];

// Totes come in on one conveyor and leave on the other (the scenario's own loads).
const lane = (id: string, z: number, from: number, to: number, out: string) => ({ type: 'track' as const, id, path: { start: [from, 0.8, z] as [number, number, number], segments: [{ to: [to, 0.8, z] as [number, number, number] }] }, speed: 0.5, exits: [out] });
const timeline = scenarioTimeline({
  version: 1,
  name: 'Robot arm between two conveyors',
  seed: 1,
  nodes: [
    { type: 'source', id: 'in', output: 'feed', interval: 4, load: { kind: 'tote' } },
    lane('feed', 0.45, -5, 0.75, 'done-in'),
    { type: 'sink', id: 'done-in' },
    { type: 'source', id: 'out', output: 'away', interval: 4, load: { kind: 'tote' } },
    lane('away', -0.45, 0.75, 6, 'done-out'),
    { type: 'sink', id: 'done-out' },
  ],
});
const view = new FlowView({ container: document.getElementById('view')!, source: timeline, speed: 1, lighting: 'studio' });
(globalThis as unknown as { view: FlowView }).view = view;
view.setCamera({ x: 3.2, y: 2.6, z: 3.4 }, { x: 0.3, y: 0.8, z: 0 });

// The arm as links between the points `arm.points` gives, with a sphere at each joint.
const steel = new MeshStandardMaterial({ color: 0x9aa3ad, metalness: 0.5, roughness: 0.4 });
const orange = new MeshStandardMaterial({ color: 0xe0882f, metalness: 0.2, roughness: 0.45 });
const robot = new Group();
robot.name = 'kinematic-arm';
const pedestal = new Mesh(new CylinderGeometry(0.2, 0.26, BASE.y, 24), steel);
pedestal.position.set(BASE.x, BASE.y / 2, BASE.z);
robot.add(pedestal);
const n = arm.points(arm.home).length;
const links = Array.from({ length: n - 1 }, (_, i) => new Mesh(new CylinderGeometry(1, 1, 1, 16), i === n - 2 ? steel : orange));
const joints = Array.from({ length: n }, () => new Mesh(new SphereGeometry(0.075, 16, 12), steel));
robot.add(...links, ...joints);
view.scene.add(robot);
const up = new Vector3(0, 1, 0);
const pose = (q: readonly number[]) => {
  const pts = arm.points(q).map(toView);
  pts.forEach((p, i) => joints[i]!.position.copy(p));
  for (let i = 0; i < links.length; i++) {
    const a = pts[i]!;
    const d = new Vector3().subVectors(pts[i + 1]!, a);
    const len = d.length();
    const m = links[i]!;
    m.visible = len > 1e-6;
    m.position.copy(a).addScaledVector(d, 0.5);
    m.scale.set(i === links.length - 1 ? 0.025 : 0.06, Math.max(len, 1e-6), i === links.length - 1 ? 0.025 : 0.06);
    if (len > 1e-6) m.quaternion.copy(new Quaternion().setFromUnitVectors(up, d.normalize()));
  }
};

let motion: Motion;
const phasesEl = document.getElementById('phases') as HTMLTableElement;
const jointsEl = document.getElementById('joints')!;
const plan = () => {
  const profile = (document.getElementById('profile') as HTMLSelectElement).value as ProfileKind;
  motion = cycleTime(arm, { pick, place }, { profile }).motion;
  phasesEl.innerHTML = '';
  for (const p of motion.phases) {
    const row = phasesEl.insertRow();
    row.insertCell().textContent = p.name;
    row.insertCell().textContent = `${p.duration.toFixed(2)} s`;
  }
  const total = phasesEl.insertRow();
  total.insertCell().textContent = 'cycle';
  total.insertCell().textContent = `${motion.duration.toFixed(2)} s`;
};
plan();
document.getElementById('profile')!.addEventListener('change', plan);

const deg = (x: number) => `${((x * 180) / Math.PI).toFixed(0)}°`.padStart(5);
view.on('frame', (v) => {
  const t = v.time % motion.duration;
  const q = motionAt(motion, t);
  pose(q);
  motion.phases.forEach((p, i) => phasesEl.rows[i]!.classList.toggle('now', t >= p.start && t < p.start + p.duration));
  jointsEl.textContent = q.map((x, i) => `J${i + 1}${deg(x)}`).join(' ');
});
pose(arm.home);
view.play();

document.getElementById('csv')!.addEventListener('click', () => {
  const url = URL.createObjectURL(new Blob([trajectoryCsv(arm, motion)], { type: 'text/csv' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = 'arm-cycle.csv';
  a.click();
  URL.revokeObjectURL(url);
});
