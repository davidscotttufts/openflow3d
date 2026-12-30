// Rehandles in a multi-stop delivery load (openflow3d/delivery,
// experimental): the invented plan of docs/cookbook/delivery, unloaded stop
// by stop in 3D (deliveryObjects, three.js passed in), as loaded or after
// improveLoadPlan; with the cookbook's invented stacking rules, rigid truck
// and round: stacking findings, axle loads after each stop, the round's
// times against its windows, and a better stop order (suggestRoundOrder).
// `npm run demo` builds it into site/delivery.html.
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { DEFAULT_DELIVERY_TIMING, type DeliveryObjects, type DeliveryResult, type DeliveryRound, type LoadPlan, type StackingRules, type VehicleSpec, deliveryObjects, formatClock, improveLoadPlan, simulateDelivery, suggestRoundOrder } from '../../src/delivery/index.js';
import planFile from '../../docs/cookbook/delivery/plan.json';
import rulesFile from '../../docs/cookbook/delivery/rules.json';
import vehicleFile from '../../docs/cookbook/delivery/rigid.json';
import roundFile from '../../docs/cookbook/delivery/round.json';
import { fillTable } from './mini-chart.js';

const loaded = planFile as unknown as LoadPlan;
const improved = improveLoadPlan(loaded);
const round = roundFile as unknown as DeliveryRound;
const OPTIONS = { access: true as const, timing: { ...DEFAULT_DELIVERY_TIMING }, stacking: rulesFile as unknown as StackingRules, vehicle: vehicleFile as unknown as VehicleSpec, round };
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

  // Stacking: the loaded plan's findings, and what each stop's unload leaves.
  const st = result.stacking!;
  const stStop = s?.stacking;
  const counts = Object.entries(st.counts).filter(([, n]) => n > 0).map(([c, n]) => `${n} ${c}`).join(', ');
  document.getElementById('stacking')!.textContent = s
    ? `After ${s.stop}: ${stStop!.findings.length} finding${stStop!.findings.length === 1 ? '' : 's'} on what is still on board, ${stStop!.appeared.length} of them new since this stop's unload.`
    : st.ok ? 'As loaded: no stacking findings.' : `As loaded: ${st.findings.length} findings (${counts}). For example: ${st.findings[0]!.message}`;

  // Weight and balance: depot and after each stop; the row now in bold.
  const states = [result.balance!, ...result.stops.map((r) => r.balance!)];
  const axle = (b: typeof states[number], g: string) => b.axles.find((a) => a.group === g)!;
  const v = vehicleFile as { steer: { limit: number }; drive: { limit: number }; grossLimit: number };
  fillTable(document.getElementById('balance') as HTMLTableElement, [
    ['At', 'Payload kg', `Steer kg (≤ ${v.steer.limit})`, `Drive kg (≤ ${v.drive.limit})`, 'Steer %', 'Findings'],
    ...states.map((b) => [b.at === 'depot' ? 'leaving' : `after ${b.at}`, Math.round(b.payload), Math.round(axle(b, 'steer').load), Math.round(axle(b, 'drive').load), `${(axle(b, 'steer').share * 100).toFixed(1)}`, b.findings.length ? b.findings.map((f) => f.code).join(', ') : '–']),
  ]);
  document.querySelectorAll('#balance tbody tr').forEach((tr, i) => tr.classList.toggle('now', i === at + 1));
  const now = states[at + 1]!;
  document.getElementById('balance-say')!.textContent = now.findings.length ? `${now.at === 'depot' ? 'Leaving' : `After ${now.at}`}: ${now.findings.map((f) => f.message).join('; ')}.` : `${now.at === 'depot' ? 'Leaving the depot' : `After ${now.at}`}: gross ${Math.round(now.gross)} kg of ${v.grossLimit}, every axle group within its limit.`;

  // The round: arrival, window, start, departure and status of each stop.
  const r = result.round!;
  fillTable(document.getElementById('round') as HTMLTableElement, [
    ['Stop', 'Arrive', 'Window', 'Start', 'Leave', 'Status'],
    ...r.stops.map((x) => [x.stop, formatClock(Math.round(x.arrival / 60) * 60), x.window ? `${formatClock(x.window[0])}–${formatClock(x.window[1])}` : '–', formatClock(Math.round(x.serviceStart / 60) * 60), formatClock(Math.round(x.departure / 60) * 60), x.status === 'late' ? `late ${x.lateMinutes.toFixed(0)} min` : x.status]),
  ]);
  document.querySelectorAll('#round tbody tr').forEach((tr, i) => tr.classList.toggle('now', i === at));
  document.getElementById('round-say')!.textContent = `Leaves ${formatClock(r.depart)}, back ${formatClock(Math.round(r.return.arrival / 60) * 60)}; ${(r.totals.drivingSeconds / 3600).toFixed(2)} h driving${r.breaks.length ? `, a break ${formatClock(Math.round(r.breaks[0]!.start / 60) * 60)}–${formatClock(Math.round(r.breaks[0]!.end / 60) * 60)} at ${r.breaks[0]!.at}` : ''}. Cost with the example rates: ${r.cost ? r.cost.total.toFixed(2) : '–'}.`;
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
document.getElementById('reorder')!.onclick = () => {
  const out = document.getElementById('reorder-say')!;
  const sug = suggestRoundOrder(plans[which]!.plan, { ...OPTIONS, round });
  const b = sug.before, a = sug.after;
  out.textContent = sug.improved
    ? `${sug.exhaustive ? 'Every order tried' : 'A heuristic'} (${sug.evaluations} orders; ${sug.fixed.join(', ') || 'none'} kept in place): ${a.order.join(' → ')}. Cost ${b.cost.toFixed(2)} → ${a.cost.toFixed(2)}, late stops ${b.late} → ${a.late}, rehandles ${b.rehandled} → ${a.rehandled}, back ${formatClock(Math.round(b.returnTime / 60) * 60)} → ${formatClock(Math.round(a.returnTime / 60) * 60)}.`
    : `No cheaper order found in ${sug.evaluations} orders.`;
};
build();
show();
renderer.setAnimationLoop(() => {
  controls.update();
  renderer.render(scene, camera);
});
