// A rig driven by the simulation (openflow3d/rig, experimental): an invented
// shuttle aisle runs in a FlowView; simulationSignals(sim) reads its lift
// height, a shuttle's place and its telescopic arms' reach each frame, and a
// rig file poses a desk model made in the page (evaluateRig, applyRig).
// `npm run demo` builds it into site/rig.html.
import { AmbientLight, BoxGeometry, Color, DirectionalLight, Group, Mesh, MeshStandardMaterial, PerspectiveCamera, Scene, WebGLRenderer } from 'three';
import { scenarioTimeline } from '../../src/core/index.js';
import { type Rig, checkRig, estimatedSignals, evaluateRig, simulationSignals, validateRig } from '../../src/rig/index.js';
import { applyRig, partPaths } from '../../src/rig/three.js';
import { FlowView } from '../../src/three/index.js';
import aisleFile from '../../docs/cookbook/storage-aisle.json';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const scenario = structuredClone(aisleFile) as typeof aisleFile & { nodes: Record<string, unknown>[] };
Object.assign(scenario.nodes[0]!, { bufferBeside: 0.85, shuttle: { armSpeed: 1 } });
(scenario.demand[0] as { rate: number }).rate = 200;

const view = new FlowView({ container: $('view'), source: scenarioTimeline(scenario), speed: 2, lighting: 'studio' });
view.setCamera({ x: -7, y: 6.5, z: 12 }, { x: 4, y: 1.5, z: 0 });
Object.assign(globalThis, { view });

// The rig: which named parts move, and what drives them. Scaled down: the desk model is a quarter of the aisle's length.
function rigFor(level: number): Rig {
  return {
    rig: 1,
    title: 'Desk model of a shuttle aisle',
    joints: [
      { id: 'carriage', part: 'Carriage', type: 'prismatic', axis: [0, 1, 0], limits: { min: 0, max: 1.6 }, driver: { type: 'signal', signal: 'aisle.lift0.height', scale: 0.5 } },
      { id: 'shuttle', part: 'Shuttle', type: 'prismatic', axis: [1, 0, 0], limits: { min: 0, max: 3.2 }, driver: { type: 'signal', signal: `aisle.shuttle${level}.x`, scale: 0.25 } },
      { id: 'arms', part: 'Arms', parent: 'shuttle', type: 'prismatic', axis: [0, 0, 1], limits: { min: -0.6, max: 0.6 }, driver: { type: 'signal', signal: `aisle.shuttle${level}.reach`, scale: 0.6 } },
    ],
  } as Rig;
}

// The desk model: named parts side by side, as a flat CAD export would have them.
const scene = new Scene();
scene.background = new Color(0xeef1f4);
const model = new Group();
const mat = (c: number) => new MeshStandardMaterial({ color: c, roughness: 0.7 });
const part = (name: string, size: [number, number, number], at: [number, number, number], color: number, parent: Group = model) => {
  const m = new Mesh(new BoxGeometry(...size), mat(color));
  m.name = name;
  m.position.set(...at);
  parent.add(m);
  return m;
};
part('Rail', [3.8, 0.04, 0.5], [1.5, 0, 0], 0xf08c2b);
part('Mast', [0.06, 1.9, 0.06], [-0.55, 0.95, 0.3], 0x56687a);
part('Mast2', [0.06, 1.9, 0.06], [-0.55, 0.95, -0.3], 0x56687a);
part('Carriage', [0.5, 0.05, 0.6], [-0.55, 0.05, 0], 0x3b4652);
const shuttle = part('Shuttle', [0.45, 0.08, 0.4], [0, 0.07, 0], 0x2f3a46);
part('Arms', [0.36, 0.03, 0.12], [0, 0.13, 0], 0xb8c2cc);
void shuttle;
for (let i = 0; i < 8; i++) {
  part(`Slot${i}L`, [0.32, 0.02, 0.36], [0.2 + i * 0.4, 0, -0.62], 0xd6dbe1);
  part(`Slot${i}R`, [0.32, 0.02, 0.36], [0.2 + i * 0.4, 0, 0.62], 0xd6dbe1);
}
scene.add(model, new AmbientLight(0xffffff, 1.2));
const sun = new DirectionalLight(0xffffff, 2);
sun.position.set(2, 4, 3);
scene.add(sun);
const canvas = $<HTMLCanvasElement>('model');
const renderer = new WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(2, devicePixelRatio));
const camera = new PerspectiveCamera(35, 1, 0.1, 50);
camera.position.set(-1.6, 2.6, 4.2);
camera.lookAt(1.3, 0.4, 0);

let level = 0;
let rig = rigFor(level);
const problems = [...validateRig(rig), ...checkRig(rig, partPaths(model))];
if (problems.length) console.warn('rig problems', problems);
$('level').addEventListener('change', () => {
  level = Number($<HTMLSelectElement>('level').value);
  rig = rigFor(level);
  $('rig').textContent = JSON.stringify(rig, null, 2);
});
$('rig').textContent = JSON.stringify(rig, null, 2);

let lastTable = 0;
function frame(now: number): void {
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (canvas.width !== Math.round(w * renderer.getPixelRatio())) {
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
  const sim = view.sim;
  const signals = simulationSignals(sim);
  const pose = evaluateRig(rig, { t: sim.time, signals });
  applyRig(model, pose);
  renderer.render(scene, camera);
  if (now - lastTable > 250) {
    lastTable = now;
    const drives: Record<string, string> = { 'aisle.lift0.height': 'carriage', [`aisle.shuttle${level}.x`]: 'shuttle', [`aisle.shuttle${level}.reach`]: 'arms' };
    const names = ['aisle.lift0.height', `aisle.shuttle${level}.x`, `aisle.shuttle${level}.reach`, `aisle.shuttle${level}.extension`, `aisle.shuttle${level}.handling`, 'pick.occupancy'];
    $('signals').replaceChildren(
      ...names.map((n) => {
        const tr = document.createElement('tr');
        tr.append(
          Object.assign(document.createElement('td'), { textContent: n }),
          Object.assign(document.createElement('td'), { textContent: (signals[n] ?? 0).toFixed(2), className: 'n' }),
          Object.assign(document.createElement('td'), { textContent: drives[n] ?? '' }),
        );
        return tr;
      }),
    );
    const est = estimatedSignals(sim);
    const text = est.length ? `Estimates now: ${est.join(', ')}.` : 'No signal is an estimate now: every figure here is the engine’s own.';
    if ($('est').textContent !== text) $('est').textContent = text;
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
