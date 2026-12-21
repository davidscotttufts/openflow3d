// Plays the recorded controller stream of the invented parcel hub
// (examples/live) in the 3D view, in mirror or shadow mode (docs/live-conveyor.md).
import { type ScenarioSpec, Simulation, buildScenario } from '../../src/core/index.js';
import { forecast } from '../../src/data/index.js';
import { type ControllerMap, ControllerReplay, LiveConveyor, parseControllerRecording } from '../../src/live/index.js';
import { FlowView } from '../../src/three/index.js';
import spec from '../live/parcel-hub.json';
import map from '../live/parcel-hub-map.json';
import stream from '../live/parcel-hub-stream.jsonl';

const scenario = spec as ScenarioSpec;
const records = parseControllerRecording(stream);
const END = Math.ceil(records[records.length - 1]!.at) + 1;
// Shadow mode compares the plant's counters with a forecast of the model, minute by minute.
let fc: ReturnType<typeof forecast> | null = null;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const q = new URLSearchParams(location.search);
let mode: 'mirror' | 'shadow' = q.get('mode') === 'shadow' ? 'shadow' : 'mirror';
let speed = 4;
let view: FlowView | null = null;
let live: LiveConveyor;

function start(): void {
  view?.dispose();
  const sim = new Simulation({ seed: 1 });
  // Mirror: loads come from the plant, so the model's own source is left out.
  buildScenario(sim, mode === 'mirror' ? { ...scenario, nodes: scenario.nodes.filter((n) => n.type !== 'source') } : scenario);
  if (mode === 'shadow' && !fc) fc = forecast(scenario, {}, { every: 60, horizon: 300, seeds: [1, 2, 3, 4] });
  live = new LiveConveyor(sim, { id: 'live', mode, map: map as ControllerMap, load: { kind: 'carton', length: 0.6, width: 0.4, height: 0.3 }, ...(mode === 'shadow' && fc ? { forecast: fc } : {}) });
  new ControllerReplay(live, records);
  view = new FlowView({ container: $('view'), source: sim, speed });
  view.setMarkers(() => live.markers());
  view.on('frame', frame);
  sync();
}

const text = (el: HTMLElement, rows: [string, string, string?][]) => {
  el.replaceChildren(
    ...rows.map(([a, b, cls]) => {
      const tr = document.createElement('tr');
      const td1 = document.createElement('td');
      td1.textContent = a;
      const td2 = document.createElement('td');
      td2.textContent = b;
      td2.className = `n ${cls ?? ''}`;
      tr.append(td1, td2);
      return tr;
    }),
  );
};
const list = (el: HTMLElement, items: [string, string][]) => {
  el.replaceChildren(
    ...items.map(([t, cls]) => {
      const li = document.createElement('li');
      li.textContent = t;
      li.className = cls;
      return li;
    }),
  );
};
const clock = (t: number) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;

let last = 0;
function frame(v: FlowView): void {
  if (v.sim.time >= END && v.playing) {
    v.pause();
    sync();
  }
  const now = performance.now();
  if (now - last < 200) return;
  last = now;
  const sim = v.sim;
  $('clock').textContent = clock(sim.time);
  text($('equipment'), live.equipment.map((e) => [e.tag ? `${e.target} (${e.tag})` : e.target, `${e.state}${e.reason ? `: ${e.reason}` : ''}`, e.state]));
  const plant = live.counters;
  text(
    $('counters'),
    ['ship.consumed', 'packed.consumed'].map((c) => [c, `${plant[c] ?? '–'} / ${sim.metrics.count(c)}`]),
  );
  const s = live.stats;
  text($('stats'), [
    ['applied', String(s.applied)],
    ['duplicate, out of order', `${s.duplicate}, ${s.outOfOrder}`],
    ['invalid, unknown', `${s.invalid}, ${s.unknown}`],
    ['conflict, removed', `${s.conflict}, ${s.removed}`],
  ]);
  $('alarm-note').textContent = mode === 'mirror' ? '(shadow mode only)' : '';
  list(
    $('alarms'),
    live.alarms.map((a) => [`${clock(a.t)} ${a.text}${a.cleared !== undefined ? ` (cleared ${clock(a.cleared)})` : ''}`, a.cleared === undefined && a.kind !== 'throughput' ? 'alarm' : 'cleared']),
  );
  list(
    $('problems'),
    live.problems.map((p) => [`${clock(p.t)} ${p.result}: ${p.reason}`, '']),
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
  else if (view.sim.time >= END) start();
  else view.play();
  sync();
};
$('restart').onclick = () => start();
for (const b of document.querySelectorAll<HTMLButtonElement>('[data-mode]'))
  b.onclick = () => {
    mode = b.dataset.mode === 'shadow' ? 'shadow' : 'mirror';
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
(globalThis as unknown as { live: () => LiveConveyor }).live = () => live;
