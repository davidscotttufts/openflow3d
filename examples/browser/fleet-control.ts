// Fleet write-back with simulated vehicles (docs/fleet-control.md): the invented
// distribution centre's forklift decisions become VDA 5050 orders for two
// simulated vehicles over an in-page broker; their state comes back into the
// view through a LiveFleet. Nothing leaves the page.
import { type Fleet, LiveFleet, type ScenarioSpec, Simulation, buildScenario, vda5050Report, vda5050Topic } from '../../src/core/index.js';
import { FleetController, FleetOrderBridge, MemoryBroker, SimulatedVda5050Vehicle } from '../../src/fleet-control/index.js';
import { FlowView } from '../../src/three/index.js';
import spec from '../scenarios/distribution-centre.json';
import allow from '../fleet-control/allow.json';

interface AllowFile {
  mapId: string;
  vehicles: { manufacturer: string; serialNumber: string }[];
  geofence: { id?: string; polygon: [number, number][] }[];
  limits: object;
  watchdog: object;
}
const file = allow as unknown as AllowFile;
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
let mode: 'dry-run' | 'live' = new URLSearchParams(location.search).get('mode') === 'dry-run' ? 'dry-run' : 'live';
let speed = 4;
let view: FlowView | null = null;
let loop: { c: FleetController; vehicles: SimulatedVda5050Vehicle[]; step: () => void } | null = null;

function start(): void {
  view?.dispose();
  const sim = new Simulation({ seed: 1 });
  buildScenario(sim, spec as ScenarioSpec);
  const fleet = sim.node<Fleet>('forklifts');
  const broker = new MemoryBroker({ autoFlush: false });
  const c = new FleetController({ transport: broker.client(), enabled: true, mode, vehicles: file.vehicles, mapId: file.mapId, geofence: file.geofence, limits: file.limits, watchdog: file.watchdog, now: () => sim.time });
  const bridge = new FleetOrderBridge(fleet, c, { vehicles: file.vehicles.map((v) => v.serialNumber) });
  const vehicles = file.vehicles.map((ref, i) => {
    const w = fleet.vehicles[i]!.node;
    const p = bridge.mapPosition(w);
    return new SimulatedVda5050Vehicle({ transport: broker.client(), ...ref, mapId: file.mapId, start: { x: p.x, y: p.y, nodeId: fleet.waypointIds[w]! }, speed: fleet.speed, handlingTime: fleet.handlingTime });
  });
  // The vehicles as they report themselves, in the same model (it changes nothing in the flow).
  const reported = new LiveFleet(sim, { id: 'reported', kind: 'amr' });
  broker.client().subscribe([vda5050Topic()], (_t, p) => {
    const r = p && typeof p === 'object' ? vda5050Report(p as never) : null;
    if (r) reported.report(r);
  });
  let last = 0;
  const step = () => {
    if (sim.time - last < 0.25) return;
    last = sim.time;
    for (const v of vehicles) v.step(sim.time);
    broker.flush();
    c.tick();
    bridge.update();
    broker.flush();
  };
  loop = { c, vehicles, step };
  view = new FlowView({ container: $('view'), source: sim, speed });
  view.on('frame', frame);
  sync();
}

const clock = (t: number) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
const items = (el: HTMLElement, rows: [string, string][]) =>
  el.replaceChildren(
    ...rows.map(([t, cls]) => {
      const li = document.createElement('li');
      li.textContent = t;
      li.className = cls;
      return li;
    }),
  );

let shown = 0;
function frame(v: FlowView): void {
  loop?.step();
  const now = performance.now();
  if (now - shown < 250 || !loop) return;
  shown = now;
  $('clock').textContent = clock(v.sim.time);
  const m = $('mode');
  m.textContent = loop.c.isStopped ? 'stopped (resume to go on)' : mode === 'live' ? 'live, to simulated vehicles' : 'dry run: nothing is sent';
  m.className = mode;
  $('vehicles').replaceChildren(
    ...loop.vehicles.map((s) => {
      const tr = document.createElement('tr');
      const info = loop!.c.vehicle(s.serialNumber);
      for (const [text, cls] of [[s.serialNumber, ''], [`${s.delivered} delivered`, 'n'], [info?.hold ? `held: ${info.hold.kind}` : s.current?.nodesLeft ? 'on an order' : 'idle', 'n']] as const) {
        const td = document.createElement('td');
        td.textContent = text;
        td.className = cls;
        tr.append(td);
      }
      return tr;
    }),
  );
  items($('alarms'), loop.c.alarms.map((a) => [`${clock(a.t)} ${a.serialNumber} ${a.kind}: ${a.text}`, 'alarm']));
  items(
    $('audit'),
    loop.c.audit.slice(-14).reverse().map((a) => [`${clock(a.t)} ${a.serialNumber} ${a.kind}${a.orderId ? ` ${a.orderId}/${a.orderUpdateId}` : ''}: ${a.outcome}${a.reason ? ` (${a.reason})` : ''}`, a.outcome]),
  );
}

function sync(): void {
  $('play').textContent = view?.playing ? 'Pause' : 'Play';
  for (const b of document.querySelectorAll<HTMLButtonElement>('[data-mode]')) b.classList.toggle('on', b.dataset.mode === mode);
  for (const b of document.querySelectorAll<HTMLButtonElement>('[data-speed]')) b.classList.toggle('on', Number(b.dataset.speed) === speed);
}

$('play').onclick = () => {
  if (!view) return;
  if (view.playing) view.pause();
  else view.play();
  sync();
};
$('restart').onclick = () => start();
$('stop').onclick = () => loop?.c.stop('the Stop all button');
$('resume').onclick = () => loop?.c.resume();
$('estop').onclick = () => {
  const v = loop?.vehicles[0];
  if (!v) return;
  const on = $('estop').classList.toggle('on');
  v.setEmergencyStop(on);
  // The host releases the hold once the vehicle reports it is clear.
  if (!on) setTimeout(() => {
    try {
      loop?.c.clearHold(v.serialNumber);
    } catch {
      /* still not clear: stays held */
    }
  }, 1500);
};
for (const b of document.querySelectorAll<HTMLButtonElement>('[data-mode]'))
  b.onclick = () => {
    mode = b.dataset.mode === 'dry-run' ? 'dry-run' : 'live';
    start();
  };
for (const b of document.querySelectorAll<HTMLButtonElement>('[data-speed]'))
  b.onclick = () => {
    speed = Number(b.dataset.speed);
    if (view) view.speed = speed;
    sync();
  };
document.addEventListener('keydown', (e) => {
  if (e.key === ' ' && !(e.target instanceof HTMLButtonElement)) {
    e.preventDefault();
    $('play').click();
  }
});
start();
