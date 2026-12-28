// Lifts that share traffic, and loads with routes: the invented plants of
// docs/cookbook/lift-groups.json, pass-through.json and order-stops.json, and
// the lift plant placed twice as a compose fragment that brings its own lift
// group. Live KPIs beside the 3D view; for the lift plant, an hour of each
// group rule run in the page in slices. `npm run demo` builds it into
// site/lifts.html.
import { type ScenarioSpec, Simulation, type Timeline, scenarioTimeline } from '../../src/core/index.js';
import { type FragmentSpec, type SiteSpec, composeScenario } from '../../src/compose/index.js';
import { type BuiltScenario, buildScenario } from '../../src/scenario/build.js';
import { FlowView } from '../../src/three/index.js';
import liftGroups from '../../docs/cookbook/lift-groups.json';
import orderStops from '../../docs/cookbook/order-stops.json';
import passThrough from '../../docs/cookbook/pass-through.json';

type Spec = ScenarioSpec & { liftGroups?: { id: string; members: string[]; rule?: string }[] };
const copy = (s: unknown): Spec => structuredClone(s) as Spec;
const withRule = (rule: string | null): Spec => {
  const s = copy(liftGroups);
  if (rule) s.liftGroups![0]!.rule = rule;
  else delete s.liftGroups;
  return s;
};

// The lift plant as a fragment that brings its own group, placed twice. Each
// instance's group and members get the instance's name in front (west:down).
function composed(): Spec {
  const lg = copy(liftGroups);
  const cell = { compose: 1, kind: 'fragment', name: 'Lift cell', nodes: lg.nodes, liftGroups: lg.liftGroups, kpis: lg.kpis } as unknown as FragmentSpec;
  const site = {
    compose: 1,
    kind: 'site',
    name: 'Two lift cells, each with its own group',
    seed: 1,
    duration: 3600,
    fragments: { cell },
    use: [
      { id: 'west', fragment: 'cell' },
      { id: 'east', fragment: 'cell', at: [0, 0, 10] },
    ],
  } as unknown as SiteSpec;
  return composeScenario(site) as Spec;
}

interface Variant {
  id: string;
  label: string;
  about: string;
  fields: string;
  spec: () => Spec;
  lifts?: boolean;
}
const variants: Variant[] = [
  {
    id: 'none',
    label: 'Two lifts, no group',
    about: 'A source sends 360 totes an hour along an upper conveyor that splits to lift a and on to lift b. Without a group every tote takes the way with the fewest hops: lift a is busy all the time, lift b stands idle, and arrivals are turned away.',
    fields: '(no "liftGroups")',
    spec: () => withRule(null),
    lifts: true,
  },
  {
    id: 'shortest',
    label: 'Two lifts in a group: shortest queue',
    about: 'The same plant with both lifts’ upper in ends in one group. At the split each tote is given the lift with the fewest totes on their way to it, waiting at it or riding it, so both lifts work.',
    fields: '"liftGroups": [{ "id": "down", "members": ["lift-a.L2.in", "lift-b.L2.in"], "rule": "shortestQueue" }]',
    spec: () => withRule('shortestQueue'),
    lifts: true,
  },
  {
    id: 'robin',
    label: 'Two lifts in a group: in turn',
    about: 'The same group with the round-robin rule: the lifts are given totes in turn, leaving out one that cannot be chosen.',
    fields: '"rule": "roundRobin"',
    spec: () => withRule('roundRobin'),
    lifts: true,
  },
  {
    id: 'composed',
    label: 'Lift groups in a composed site',
    about: 'The lift plant as a fragment that brings its own lift group, placed twice by a site file. Each instance has its own group, west:down and east:down, with its members renamed the same way, so no member is in two groups.',
    fields: '"use": [{ "id": "west", "fragment": "cell" }, { "id": "east", "fragment": "cell", "at": [0, 0, 10] }]',
    spec: composed,
  },
  {
    id: 'pass',
    label: 'Two pick stations on a through lane',
    about: 'Order totes go through both workstations on one lane. A tote for the second station passes the first, whose picker leaves it alone; there is no bypass. “Passed” counts the totes that went through.',
    fields: '"passThrough": true',
    spec: () => {
      const s = copy(passThrough);
      s.kpis = [...(s.kpis ?? []), { name: 'Passed station 1', count: 'ws1.passed' }, { name: 'Passed station 2', count: 'ws2.passed' }] as typeof s.kpis;
      return s;
    },
  },
  {
    id: 'route',
    label: 'Order totes with two stops',
    about: 'Each order tote has a route of two stops: one of two pick stations, then the way out. When its order is complete the tote’s destination moves on to shipping, so it is picked into once and leaves.',
    fields: '"route": [["ws1.order", "ws2.order"], "ship"]',
    spec: () => copy(orderStops),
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

const pct = (v: number) => `${Math.round(v * 100)}%`;
function format(name: string, v: number): string {
  if (!Number.isFinite(v)) return '–';
  if (/Lift [ab]$|busy/i.test(name)) return pct(v);
  if (/, s$/.test(name)) return v.toFixed(1);
  return String(Math.round(v));
}
const row = (cells: string[]) => {
  const tr = document.createElement('tr');
  for (const c of cells) tr.append(Object.assign(document.createElement('td'), { textContent: c }));
  return tr;
};

function show(v: Variant): void {
  view?.dispose();
  clearInterval(timer);
  const spec = v.spec();
  $('about').textContent = v.about;
  $('fields').textContent = v.fields;
  $('compare-box').hidden = !v.lifts;
  timeline = scenarioTimeline(spec);
  view = new FlowView({ container: $('view'), source: timeline, speed: Number($<HTMLSelectElement>('speed').value), lighting: 'studio' });
  view.frameAll();
  Object.assign(globalThis, { view });
  $('play').textContent = 'Pause';
  const sources = spec.nodes.filter((n) => n.type === 'source').map((n) => n.id);
  const tick = () => {
    const sim = view!.sim;
    const t = sim.time;
    const rows = [['Simulated time', `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`], ...timeline!.context.kpis.map((k) => [k.name, format(k.name, k.value(sim))])];
    if (v.lifts || v.id === 'composed') for (const s of sources) rows.push([`${v.id === 'composed' ? `${s.split(':')[0]}: ` : ''}Turned away`, String(sim.metrics.count(`${s}.blocked`) ?? 0)]);
    $('kpis').replaceChildren(...rows.map(row));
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

// An hour of each rule, in slices of 60 simulated seconds so the page keeps drawing.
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
  for (const [rule, name] of [[null, 'No group'], ['shortestQueue', 'Shortest queue'], ['roundRobin', 'In turn']] as const) {
    const { sim, built } = await runHour(withRule(rule), (s) => (say.textContent = `Running “${name}”: ${Math.round(s * 100)}%`));
    const k = (n: string) => built.kpis.find((x) => x.name === n)!.value(sim);
    rows.push(row([name, String(k('Shipped')), String(sim.metrics.count('upper.blocked') ?? 0), pct(k('Lift a')), pct(k('Lift b'))]));
    $('compare-rows').replaceChildren(...rows);
  }
  say.textContent = 'Done: an hour of each, seed 1.';
  button.disabled = false;
});

show(variants[0]!);
