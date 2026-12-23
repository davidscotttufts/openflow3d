// Rehandles in a multi-stop delivery load (openflow3d/delivery,
// experimental): the invented plan of docs/cookbook/delivery, unloaded stop
// by stop in 3D (deliveryObjects, three.js passed in), as loaded or after
// improveLoadPlan. `npm run demo` builds it into site/delivery.html.
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { type DeliveryObjects, type DeliveryResult, type LoadPlan, deliveryObjects, improveLoadPlan, simulateDelivery } from '../../src/delivery/index.js';
import planFile from '../../docs/cookbook/delivery/plan.json';
import { fillTable } from './mini-chart.js';

const loaded = planFile as unknown as LoadPlan;
const improved = improveLoadPlan(loaded);
const OPTIONS = { access: true as const };
const plans: Record<string, { plan: LoadPlan; result: DeliveryResult }> = {
  as: { plan: loaded, result: simulateDelivery(loaded, OPTIONS) },
  better: { plan: improved.plan, result: simulateDelivery(improved.plan, OPTIONS) },
};

// A plain three.js scene: the load, a floor, lights and orbit controls.
const box = document.getElementById('view')!;
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(2, devicePixelRatio));
box.append(renderer.domElement);
const scene = new THREE.Scene();
scene.background = new THREE.Color(0xeef1f4);
scene.add(new THREE.HemisphereLight(0xffffff, 0x8899aa, 1.6));
const sun = new THREE.DirectionalLight(0xffffff, 1.4);
sun.position.set(4, 10, 6);
scene.add(sun);
const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 200);
const controls = new OrbitControls(camera, renderer.domElement);
const resize = () => {
  renderer.setSize(box.clientWidth, box.clientHeight);
  camera.aspect = box.clientWidth / Math.max(1, box.clientHeight);
  camera.updateProjectionMatrix();
};
addEventListener('resize', resize);
resize();

let load: DeliveryObjects | undefined;
let which = 'as';
let at = -1; // -1: as loaded; k: after stop k has been worked
function build(): void {
  if (load) {
    scene.remove(load.group);
    load.dispose();
  }
  load = deliveryObjects(plans[which]!.plan, THREE);
  scene.add(load.group);
  const b = new THREE.Box3().setFromObject(load.group);
  const c = b.getCenter(new THREE.Vector3());
  const s = b.getSize(new THREE.Vector3());
  controls.target.copy(c);
  camera.position.set(c.x + s.x * 0.9, c.y + Math.max(s.x, s.z) * 0.9, c.z + s.z * 2.2);
  controls.update();
  const legend = document.getElementById('legend')!;
  legend.replaceChildren('Stops: ');
  for (const [stop, colour] of load.stopColours) {
    const sw = document.createElement('span');
    sw.className = 'swatch';
    sw.style.background = `#${colour.toString(16).padStart(6, '0')}`;
    legend.append(sw, `${stop}  `);
  }
}

function show(): void {
  const { result } = plans[which]!;
  const gone = result.stops.slice(0, Math.max(0, at)).flatMap((s) => s.unloadedIds);
  const s = at >= 0 ? result.stops[at] : undefined;
  load!.highlight({ hidden: gone, unloading: s?.unloadedIds ?? [], moved: s?.rehandledIds ?? [] });
  const t = result.totals;
  document.getElementById('say')!.textContent = s
    ? `${s.stop}: ${s.unloaded} cases off, ${s.rehandled} moved off and put back, ${s.palletMoves} pallet${s.palletMoves === 1 ? '' : 's'} moved out of the way; fill ${(s.fillBefore * 100).toFixed(0)}% → ${(s.fillAfter * 100).toFixed(0)}%.`
    : `As loaded: ${t.cases} cases, ${(t.fill * 100).toFixed(1)}% fill. Over the round: ${t.rehandled} rehandles and ${t.palletMoves} pallet moves${which === 'better' ? ` (as loaded: ${improved.before.rehandled} and ${improved.before.palletMoves})` : ''}. Every case comes off once: ${result.conservation.ok ? 'checked' : 'NOT so'}.`;
  fillTable(document.getElementById('stops') as HTMLTableElement, [['Stop', 'Off', 'Rehandled', 'Pallet moves', 'Fill after'], ...result.stops.map((r) => [r.stop, r.unloaded, r.rehandled, r.palletMoves, `${(r.fillAfter * 100).toFixed(0)}%`]), ['total', t.unloaded, t.rehandled, t.palletMoves, '']]);
  document.querySelectorAll('#stops tbody tr').forEach((tr, i) => tr.classList.toggle('now', i === at));
}

const planSel = document.getElementById('plan') as HTMLSelectElement;
planSel.onchange = () => {
  which = planSel.value;
  build();
  show();
};
document.getElementById('prev')!.onclick = () => ((at = Math.max(-1, at - 1)), show());
document.getElementById('next')!.onclick = () => ((at = Math.min(plans[which]!.result.stops.length - 1, at + 1)), show());
document.getElementById('reset')!.onclick = () => ((at = -1), show());
build();
show();
renderer.setAnimationLoop(() => {
  controls.update();
  renderer.render(scene, camera);
});
