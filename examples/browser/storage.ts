// Storage aisles in depth: one invented shuttle aisle and pick station, built six
// ways from the storage-aisle files of docs/cookbook (front lanes at several
// heights, a shuttle for two levels, climbing shuttles, racks three deep,
// buffers in the rack line with telescopic arms, two lifts that work both
// ways, a lift that carries two totes with the feeds at the lift), with live KPIs and what limits the aisle (`aisle.limits()`). For the
// two-way lifts it runs an hour of "both" and of "split" in the page, in
// slices, so the page stays responsive. `npm run demo` builds it into
// site/storage.html.
import { type ScenarioSpec, Simulation, type Timeline, scenarioTimeline } from '../../src/core/index.js';
import { type BuiltScenario, buildScenario } from '../../src/scenario/build.js';
import { FlowView } from '../../src/three/index.js';
import base from '../../docs/cookbook/storage-aisle.json';
import bands from '../../docs/cookbook/storage-aisle-bands.json';
import both from '../../docs/cookbook/storage-aisle-lifts-both.json';
import climb from '../../docs/cookbook/storage-aisle-climb.json';
import deep from '../../docs/cookbook/storage-aisle-deep.json';
import lanes from '../../docs/cookbook/storage-aisle-lanes.json';

type Spec = ScenarioSpec & { nodes: (Record<string, unknown> & { id: string })[] };
const copy = (s: unknown): Spec => structuredClone(s) as Spec;
const withAisle = (s: unknown, fields: Record<string, unknown>): Spec => {
  const c = copy(s);
  Object.assign(c.nodes[0]!, fields);
  return c;
};

interface Variant {
  id: string;
  label: string;
  about: string;
  spec: () => Spec;
  fields: string;
  camera?: [[number, number, number], [number, number, number]];
}
const buffers = () => {
  const s = withAisle(base, { bufferBeside: 0.85, shuttle: { armSpeed: 1 } });
  s.name = 'Storage aisle with buffers in the rack line';
  (s.demand as { rate: number }[])[0]!.rate = 200;
  return s;
};
// The lift carries two totes a trip and stands where the feeds end (feedX): the feeds' first
// place is 1.4 m before it, so the tracks end and start at x = -4.0 (docs/equipment.md, "Queues").
const twoLoads = () => {
  const s = withAisle(base, { liftLoads: 2, feedX: -0.8 });
  s.name = 'Storage aisle with a lift for two totes, fed at the lift';
  const track = (id: string) => s.nodes.find((n) => n.id === id) as unknown as { path: { start: number[]; segments: { straight: number }[] } };
  track('out').path.start[0] = -4.0;
  track('out').path.segments[0]!.straight = 2.6;
  track('back').path.segments[0]!.straight = 3.2;
  (s.demand as { rate: number }[])[0]!.rate = 200;
  return s;
};
const variants: Variant[] = [
  {
    id: 'lanes',
    label: 'Front lanes at three heights',
    about: 'Ten levels, two lifts, and in and out lanes at 0.8, 2.8 and 4.8 m. Two pick stations take totes from the low and middle lanes; totes for shipping come in at the top lane and the in lift carries them straight across to the top out lane, without storing them.',
    fields: '"front": [{ "height": 0.8, "role": "in" }, …, { "height": 4.8, "role": "out", "output": "ship-out" }]',
    spec: () => copy(lanes),
  },
  {
    id: 'bands',
    label: 'A shuttle for every two levels',
    about: 'Eight levels and four shuttles, each serving two adjacent levels. A shuttle with no work on its level rides the one lift to the other level of its band, so loads and shuttles share that lift.',
    fields: '"shuttle": { "levels": 2, "changeTime": 5 }',
    spec: () => copy(bands),
  },
  {
    id: 'climb',
    label: 'Climbing shuttles, two per band',
    about: 'Two bands of four levels, two shuttles in each. A shuttle climbs the rack where it stands to a level with work, so the lift only carries loads. No two shuttles are ever on one level.',
    fields: '"shuttle": { "levels": 4, "perBand": 2, "change": "climb", "climbSpeed": 1 }',
    spec: () => copy(climb),
  },
  {
    id: 'deep',
    label: 'Racks three loads deep',
    about: 'Each place holds three totes, one behind the other. To take out a tote with others in front of it, the shuttle first moves those aside, one trip each: “Loads moved aside” counts them.',
    fields: '"depth": 3, "rehandleTo": "nearest", "shuttle": { "deepTime": 1.5 }',
    spec: () => copy(deep),
  },
  {
    id: 'buffers',
    label: 'Buffers in the rack line, telescopic arms',
    about: 'Each level’s in- and out-buffer conveyors stand in the rack line, 0.85 m either side of the aisle’s centre. The shuttle pulls a load straight across onto its deck with telescopic arms that reach out at 1 m/s, and the buffers carry loads to and from the lift.',
    fields: '"bufferBeside": 0.85, "shuttle": { "armSpeed": 1 }',
    spec: buffers,
  },
  {
    id: 'both',
    label: 'Two lifts that work both ways',
    about: 'Twelve levels and two slow lifts, so the lifts limit the aisle. Each lift stores and retrieves, taking the oldest waiting job; a lift that has just set a tote down often takes one out on its way back instead of returning empty. Compare it with one lift in and one out below.',
    fields: '"lifts": 2, "liftRoles": "both", "lift": { "speed": 1.5, "handlingTime": 2 }',
    spec: () => copy(both),
  },
  {
    id: 'two',
    label: 'A lift for two totes, fed at the lift',
    about: 'One lift that carries two totes a trip: it takes its first tote from the oldest job and the second from the nearest level after it, and sets both down on the outfeed together. The lift stands where the feeds end (feedX), so totes come on along the feed line rather than sideways.',
    fields: '"liftLoads": 2, "feedX": -0.8',
    spec: twoLoads,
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
let current: Variant = variants[0]!;

const pct = (v: number) => `${Math.round(v * 100)}%`;
function format(name: string, v: number): string {
  if (!Number.isFinite(v)) return '–';
  if (/busy/i.test(name)) return pct(v);
  return String(Math.round(v));
}
const limitText = (groups: readonly string[]) =>
  groups.includes('work') ? 'the work: no group of the aisle is busy half the time; the orders could grow' : `the ${groups.join(' and the ')}`;

function show(v: Variant): void {
  current = v;
  view?.dispose();
  clearInterval(timer);
  const spec = v.spec();
  $('about').textContent = v.about;
  $('fields').textContent = v.fields;
  $('compare-box').hidden = v.id !== 'both';
  timeline = scenarioTimeline(spec);
  view = new FlowView({ container: $('view'), source: timeline, speed: Number($<HTMLSelectElement>('speed').value), lighting: 'studio' });
  frame();
  Object.assign(globalThis, { view });
  $('play').textContent = 'Pause';
  const tick = () => {
    const sim = view!.sim;
    const built = timeline!.context;
    const rows = built.kpis.map((k) => [k.name, format(k.name, k.value(sim))]);
    const t = sim.time;
    rows.unshift(['Simulated time', `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`]);
    $('kpis').replaceChildren(
      ...rows.map(([k, val]) => {
        const tr = document.createElement('tr');
        tr.append(Object.assign(document.createElement('td'), { textContent: k }), Object.assign(document.createElement('td'), { textContent: val }));
        return tr;
      }),
    );
    const aisle = built.aisles[0];
    if (aisle && t > 120) {
      const lim = aisle.limits();
      const text = `Limited by ${limitText(lim.limitedBy)}.`;
      if ($('limit').textContent !== text) $('limit').textContent = text;
    } else $('limit').textContent = 'What limits the aisle shows after two simulated minutes.';
  };
  tick();
  timer = setInterval(tick, 500);
}

// The whole plant, or close to the lift end, where the lanes, buffers and shuttles' arms are.
function frame(): void {
  if (!view) return;
  if ($('close').getAttribute('aria-pressed') === 'true') view.setCamera({ x: -7, y: 6.5, z: 12 }, { x: 4, y: 1.5, z: 0 });
  else view.frameAll();
}
$('close').addEventListener('click', () => {
  $('close').setAttribute('aria-pressed', String($('close').getAttribute('aria-pressed') !== 'true'));
  frame();
});
box.addEventListener('change', (e) => {
  const id = (e.target as HTMLInputElement).value;
  show(variants.find((v) => v.id === id)!);
});
$('speed').addEventListener('change', () => view && (view.speed = Number($<HTMLSelectElement>('speed').value)));
$('play').addEventListener('click', () => {
  if (!view) return;
  if (view.playing) view.pause();
  else view.play();
  $('play').textContent = view.playing ? 'Pause' : 'Play';
});

// An hour of each lift rule, run in slices of 60 simulated seconds so the page keeps drawing.
function runHour(spec: Spec, onProgress: (share: number) => void): Promise<{ sim: Simulation; built: BuiltScenario }> {
  const sim = new Simulation({ seed: spec.seed, dt: spec.dt });
  const built = buildScenario(sim, spec);
  const end = spec.duration ?? 3600;
  return new Promise((resolve) => {
    const slice = () => {
      sim.run(Math.min(60, end - sim.time));
      onProgress(sim.time / end);
      if (sim.time >= end - 1e-9) resolve({ sim, built });
      else setTimeout(slice, 0);
    };
    slice();
  });
}
$('compare').addEventListener('click', async () => {
  const button = $<HTMLButtonElement>('compare');
  const say = $('compare-say');
  button.disabled = true;
  const rows: HTMLTableRowElement[] = [];
  for (const rule of ['both', 'split'] as const) {
    const spec = withAisle(both, { liftRoles: rule });
    const { sim, built } = await runHour(spec, (s) => (say.textContent = `Running “${rule}”: ${Math.round(s * 100)}%`));
    const k = (name: string) => built.kpis.find((x) => x.name === name)!.value(sim);
    const tr = document.createElement('tr');
    for (const cell of [rule === 'both' ? 'Both ways' : 'One in, one out', String(Math.round(k('Lines picked / h'))), pct(k('Lift 0 busy')), pct(k('Lift 1 busy')), built.aisles[0]!.limits().limitedBy.join(', ')])
      tr.append(Object.assign(document.createElement('td'), { textContent: cell }));
    rows.push(tr);
    $('compare-rows').replaceChildren(...rows);
  }
  say.textContent = 'Done: an hour of each, seed 1. Both lifts are busy most of the time either way, and pick about as many lines: what a lift working both ways saves on a trip it loses waiting while the other lift\'s line is in the way.';
  button.disabled = false;
});

show(current);
