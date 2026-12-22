import { scenarioTimeline } from '../../src/scenario/build.js';
import { FlowView } from '../../src/three/index.js';
import { WorkerTimeline } from '../../src/worker/index.js';
import { fleetStressScenario, liveStressScenario } from '../../bench/live-scenario.js';

// The same closed loops as the stress page, as a scenario, simulated in a worker (default) or on the page:
// ?loops=200&per=100 (20,000 loads) · ?mode=main for the main thread · ?transport=shared|transfer.
// ?vehicles=500: an AMR fleet of that many vehicles on a ring instead (their moving parts come from the worker too).
// The worker script is openflow3d-live-worker.js beside this page (npm run build && npm run demo copies it);
// serve the folder over http, since browsers don't start workers from file:// pages.
const q = new URLSearchParams(location.search);
const loops = Number(q.get('loops') ?? 50);
const per = Number(q.get('per') ?? 100);
const mode = q.get('mode') === 'main' ? 'main' : 'worker';
const vehicles = Number(q.get('vehicles') ?? 0);
const scenario = vehicles > 0 ? fleetStressScenario({ vehicles }) : liveStressScenario({ loops, per });
const transport = (q.get('transport') ?? 'auto') as 'auto' | 'shared' | 'transfer';
const source = mode === 'worker' ? new WorkerTimeline(scenario, { worker: new Worker('openflow3d-live-worker.js'), transport }) : scenarioTimeline(scenario);
const view = new FlowView({ container: document.getElementById('view')!, source, speed: Number(q.get('speed') ?? 1), stats: true, autoplay: false });
const CLOSE = { pos: { x: -7, y: 6, z: -5 }, target: { x: 9, y: 0.8, z: 12 } };
view.setCamera(CLOSE.pos, CLOSE.target);
document.getElementById('close')!.onclick = () => view.setCamera(CLOSE.pos, CLOSE.target);
document.getElementById('all')!.onclick = () => view.frameAll();
(globalThis as unknown as { view: FlowView }).view = view;
const hud = document.getElementById('hud')!;
hud.textContent = vehicles > 0 ? `starting ${vehicles.toLocaleString('en')} vehicles…` : `filling ${(loops * per).toLocaleString('en')} loads (${mode === 'worker' ? 'in the worker' : 'on the page'})…`;
// Every loop is full by 60 s: start there. The HUD counts while it fills (it stops if the page is blocked),
// then says how long the fill took and the page's longest stall meanwhile.
const filling = hud.textContent;
const fillStart = performance.now();
let lastTick = fillStart;
let stall = 0;
const tick = setInterval(() => {
  const now = performance.now();
  stall = Math.max(stall, now - lastTick);
  lastTick = now;
  hud.textContent = `${filling} ${((now - fillStart) / 1000).toFixed(1)} s`;
}, 100);
view.seek(70);
if (source instanceof WorkerTimeline) await source.ready();
// On the page, the seek blocks it and the interval never runs meanwhile: count the time since its last tick.
stall = Math.max(stall, performance.now() - lastTick);
clearInterval(tick);
const fillNote = `filled in ${((performance.now() - fillStart) / 1000).toFixed(1)} s, longest page stall ${Math.round(stall)} ms`;
console.log(`stress-worker: ${fillNote}`);
view.play();
let frames = 0;
let t0 = performance.now();
view.on('frame', () => {
  frames++;
  const now = performance.now();
  if (now - t0 > 1000) {
    const how = source instanceof WorkerTimeline ? `simulated in a worker (${source.transport})` : 'simulated on the page';
    const what = vehicles > 0 ? `<b>${vehicles.toLocaleString('en')} vehicles</b>, ${view.loads.count.toLocaleString('en')} loads` : `<b>${view.loads.count.toLocaleString('en')} loads</b> on ${loops} loops`;
    hud.innerHTML = `${what}, ${how}: <b>${((frames * 1000) / (now - t0)).toFixed(0)} fps</b> · speed ${view.speed}×${view.lagging ? ' (behind)' : ''}<br><small>${fillNote}</small>`;
    frames = 0;
    t0 = now;
  }
});
