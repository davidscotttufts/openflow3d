// Stacker cranes, cube storage and tugger trains (openflow3d/equipment-extra,
// experimental): the three example scenarios of examples/equipment-extra run
// live in the 3D view, each with its KPIs and the textbook figure it is
// checked against (Bozer–White for the crane, the milk-run round time for the
// train, the dig depth of a random stack for the cube grid). Importing the
// entry registers the node types; importing its /three entry registers their
// renderers. `npm run demo` builds it into site/equipment-extra.html.
import { type ScenarioSpec, type Simulation, type Timeline, scenarioTimeline } from '../../src/core/index.js';
import type { BuiltScenario } from '../../src/scenario/build.js';
import { FlowView } from '../../src/three/index.js';
import { type CubeGrid, type StackerCrane, type TuggerTrain, bozerWhite } from '../../src/equipment-extra/index.js';
import '../../src/equipment-extra/three.js';
import stacker from '../equipment-extra/stacker-crane.json';
import cube from '../equipment-extra/cube-grid.json';
import tugger from '../equipment-extra/tugger-milk-run.json';

interface Variant {
  id: string;
  label: string;
  about: string;
  fields: string;
  spec: unknown;
  camera?: [[number, number, number], [number, number, number]];
  check: (sim: Simulation) => string;
}

const s1 = (v: number) => (Number.isFinite(v) ? v.toFixed(1) : '–');
const mean = (sim: Simulation, name: string) => sim.metrics.stat(name);

const variants: Variant[] = [
  {
    id: 'stacker',
    label: 'A stacker crane in one aisle',
    about: 'Pallets come in on a conveyor to the pick-up and drop-off station at the end of a 30-bay, 8-level aisle. The crane travels and lifts at once, stores each pallet at a random open place and brings stored pallets out on request, doing both in one trip (a dual-command cycle) when both wait.',
    fields: '{ "type": "stacker", "bays": 30, "levels": 8, "travelSpeed": 3, "liftSpeed": 1, "assignment": "random" }',
    spec: stacker,
    camera: [[-12, 13, 30], [14, 3, 0]],
    check: (sim) => {
      const crane = sim.node<StackerCrane>('asrs');
      const { T, b: shape } = crane.rackShape();
      const bw = bozerWhite(T, shape, crane.handlingTime);
      const single = mean(sim, 'asrs.cycle.single');
      const dual = mean(sim, 'asrs.cycle.dual');
      return `Bozer–White for this rack: single cycle ${s1(bw.single)} s, dual ${s1(bw.dual)} s. Measured so far: single ${s1(single.mean)} s (${single.count} cycles), dual ${s1(dual.mean)} s (${dual.count}).`;
    },
  },
  {
    id: 'cube',
    label: 'Cube storage with six robots',
    about: 'A 12 × 8 grid of stacks eight bins deep, 85% full. Robots on top fetch a bin, first lifting the bins above it onto neighbouring stacks, and lower it into one of two ports, where a person picks from it. A picked bin goes back on top of a stack, so the popular bins stay near the top.',
    fields: '{ "type": "cubegrid", "columns": 12, "rows": 8, "depth": 8, "robots": 6, "fill": 0.85, "zipf": 1 }',
    spec: cube,
    camera: [[-9, 9, 14], [5, 1.5, 3.5]],
    check: (sim) => {
      const grid = sim.node<CubeGrid>('grid');
      const dig = mean(sim, 'grid.dig');
      const h = grid.depth * 0.85;
      return `Under random placement a robot would dig out (h − 1) / 2 ≈ ${s1((h - 1) / 2)} bins per fetch from stacks about ${s1(h)} high. Measured: ${dig.count ? (dig.mean).toFixed(2) : '–'} per fetch (${dig.count} fetches): fewer, as the popular bins rise to the top.`;
    },
  },
  {
    id: 'tugger',
    label: 'A tugger train on a milk run',
    about: 'A tug with three trailers of four totes leaves the depot every ten minutes on a 200 m loop, stands 30 s at each of three line stations to drop their totes and pick up the empties, and brings the empties back to a return conveyor.',
    fields: '{ "type": "tugger", "trains": 1, "trailers": 3, "trailerCapacity": 4, "dwell": 30, "departure": "timetable", "interval": 600 }',
    spec: tugger,
    check: (sim) => {
      const train = sim.node<TuggerTrain>('milkrun');
      const cycle = mean(sim, 'milkrun.cycle');
      return `Round time = route length / speed + stops × dwell = ${train.length.toFixed(0)} / ${train.speed} + ${train.stops.length} × 30 = ${s1(train.roundTime(30))} s. Measured: ${cycle.count ? s1(cycle.mean) : '–'} s over ${cycle.count} rounds.`;
    },
  },
];

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const box = $('variants');
for (const [i, v] of variants.entries()) {
  const label = document.createElement('label');
  const input = Object.assign(document.createElement('input'), { type: 'radio', name: 'variant', value: v.id, checked: i === 0 });
  label.append(input, ` ${v.label}`);
  box.append(label);
}

let view: FlowView | undefined;
let timeline: Timeline<BuiltScenario> | undefined;
let timer: ReturnType<typeof setInterval> | undefined;

function format(name: string, v: number): string {
  if (!Number.isFinite(v)) return '–';
  if (/busy|utilisation/i.test(name)) return `${Math.round(v * 100)}%`;
  if (/\(s\)|per fetch/i.test(name)) return v.toFixed(1);
  return String(Math.round(v));
}

function show(v: Variant): void {
  view?.dispose();
  clearInterval(timer);
  $('about').textContent = v.about;
  $('fields').textContent = v.fields;
  timeline = scenarioTimeline(structuredClone(v.spec) as ScenarioSpec);
  view = new FlowView({ container: $('view'), source: timeline, speed: Number($<HTMLSelectElement>('speed').value), lighting: 'studio' });
  if (v.camera) {
    const [eye, at] = v.camera;
    view.setCamera({ x: eye[0], y: eye[1], z: eye[2] }, { x: at[0], y: at[1], z: at[2] });
  } else view.frameAll();
  Object.assign(globalThis, { view });
  $('play').textContent = 'Pause';
  const tick = () => {
    const sim = view!.sim;
    const built = timeline!.context;
    const t = sim.time;
    const rows = built.kpis.map((k) => [k.name, format(k.name, k.value(sim))]);
    rows.unshift(['Simulated time', `${Math.floor(t / 3600)}:${String(Math.floor((t % 3600) / 60)).padStart(2, '0')}:${String(Math.floor(t % 60)).padStart(2, '0')}`]);
    $('kpis').replaceChildren(
      ...rows.map(([k, val]) => {
        const tr = document.createElement('tr');
        tr.append(Object.assign(document.createElement('td'), { textContent: k }), Object.assign(document.createElement('td'), { textContent: val }));
        return tr;
      }),
    );
    const text = v.check(sim);
    if ($('check').textContent !== text) $('check').textContent = text;
  };
  tick();
  timer = setInterval(tick, 500);
}

box.addEventListener('change', (e) => show(variants.find((v) => v.id === (e.target as HTMLInputElement).value)!));
$('speed').addEventListener('change', () => view && (view.speed = Number($<HTMLSelectElement>('speed').value)));
$('play').addEventListener('click', () => {
  if (!view) return;
  if (view.playing) view.pause();
  else view.play();
  $('play').textContent = view.playing ? 'Pause' : 'Play';
});

const first = variants.find((v) => v.id === new URLSearchParams(location.search).get('show')) ?? variants[0]!;
(box.querySelector(`input[value="${first.id}"]`) as HTMLInputElement).checked = true;
show(first);
