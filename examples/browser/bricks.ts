// A line from a library of bricks (openflow3d/library, experimental): the
// invented example library of examples/library, read through a `read`
// function over the bundled files, bricks clicked onto the last free out port
// with `place`, a second infeed placed onto a merge's side port, the site
// composed (composeBricks) and run in 3D. `npm run demo` builds it into
// site/bricks.html.
import { type ScenarioSpec, scenarioTimeline } from '../../src/core/index.js';
import type { SiteSpec } from '../../src/compose/index.js';
import { type PlacedBrick, applyPlacement, brickProvenance, composeBricks, findBrick, instantiateBrick, loadLibrary, place, placeAt } from '../../src/library/index.js';
import { validateScenario } from '../../src/scenario/index.js';
import { FlowView } from '../../src/three/index.js';
import curveLeft from '../library/bricks/curve-left.json';
import curveRight from '../library/bricks/curve-right.json';
import divert from '../library/bricks/divert.json';
import merge from '../library/bricks/merge.json';
import platform from '../library/bricks/platform.json';
import sink from '../library/bricks/sink.json';
import source from '../library/bricks/source.json';
import straight from '../library/bricks/straight.json';
import workSpur from '../library/bricks/work-spur.json';
import libraryFile from '../library/library.json';

const files: Record<string, unknown> = {
  'library.json': libraryFile,
  'bricks/straight.json': straight,
  'bricks/curve-left.json': curveLeft,
  'bricks/curve-right.json': curveRight,
  'bricks/merge.json': merge,
  'bricks/divert.json': divert,
  'bricks/work-spur.json': workSpur,
  'bricks/source.json': source,
  'bricks/sink.json': sink,
  'bricks/platform.json': platform,
};
// The library opens no file: the page gives it the function that does, here over the bundled files.
const library = await loadLibrary('library.json', async (path) => {
  if (!(path in files)) throw new Error(`no file ${path} in this page`);
  return JSON.stringify(files[path]);
});

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
type Step = { instance: string; id: string; values?: Record<string, number | string> };
const brick = (id: string, values?: Record<string, number | string>) => instantiateBrick(findBrick(library, id)!, values);

const START: Step[] = [
  { instance: 'infeed', id: 'source', values: { rate: 300 } },
  { instance: 'belt-1', id: 'straight', values: { length: 5 } },
  { instance: 'join', id: 'merge' },
  { instance: 'belt-2', id: 'straight', values: { length: 3 } },
  { instance: 'bend', id: 'curve-right', values: { radius: 1.5 } },
  { instance: 'pack', id: 'work-spur' },
  { instance: 'belt-3', id: 'straight', values: { length: 4 } },
  { instance: 'out', id: 'sink' },
];
let steps: Step[] = [...START];
let sideFeed = false;
let history: ('brick' | 'side')[] = START.map(() => 'brick' as const);
let view: FlowView | undefined;
let timer: ReturnType<typeof setInterval> | undefined;

/** The site from the steps: each brick placed onto the out port of the one before. */
function build(): { site: SiteSpec; placed: PlacedBrick[] } {
  let site: SiteSpec = { compose: 1, kind: 'site', name: 'A line from bricks', seed: 7, duration: 3600 };
  const placed: PlacedBrick[] = [];
  for (const s of steps) {
    const next = { instance: s.instance, brick: brick(s.id, s.values) };
    const prev = placed[placed.length - 1];
    const p = prev ? place(prev, 'out', next, 'in') : placeAt(next, { at: [0, 0, 0], rotate: 0 });
    site = applyPlacement(site, p);
    placed.push({ ...next, ...p.transform });
  }
  const join = placed.find((p) => p.brick.id === 'merge');
  if (sideFeed && join) {
    const side = { instance: 'side', brick: brick('source', { rate: 120, kind: 'carton' }) };
    const p = place(join, 'side', side, 'out');
    site = applyPlacement(site, p);
    placed.push({ ...side, ...p.transform });
  }
  return { site, placed };
}

function show(): void {
  const { site, placed } = build();
  const tbody = $('placed');
  tbody.replaceChildren(
    ...placed.map((p) => {
      const tr = document.createElement('tr');
      const cells = [p.instance, p.brick.title ?? p.brick.id, `${p.at[0].toFixed(1)}, ${p.at[2].toFixed(1)}`, `${p.rotate}°`];
      cells.forEach((c, i) => tr.append(Object.assign(document.createElement('td'), { textContent: c, className: i >= 2 ? 'n' : '' })));
      return tr;
    }),
  );
  const last = steps[steps.length - 1]!;
  const open = last.id !== 'sink';
  for (const b of $('palette').querySelectorAll('button')) (b as HTMLButtonElement).disabled = !open;
  $<HTMLButtonElement>('side').disabled = sideFeed || !steps.some((s) => s.id === 'merge');
  $<HTMLButtonElement>('undo').disabled = steps.length <= 1 && !sideFeed;

  let scenario: ScenarioSpec;
  try {
    scenario = composeBricks(site, placed.map((p) => p.brick));
    const issues = validateScenario(scenario);
    if (issues.length) throw new Error(issues.map((i) => `${i.path}: ${i.message}`).join('; '));
  } catch (e) {
    $('status').className = 'err';
    $('status').textContent = `Not run: ${(e as Error).message}`;
    return;
  }
  $('status').className = 'ok';
  $('status').textContent = `${placed.length} bricks, ${scenario.nodes.length} nodes after composing.${open ? ' The line has no outfeed yet: loads stop at its end. Add one to finish it.' : ''}`;
  view?.dispose();
  clearInterval(timer);
  const timeline = scenarioTimeline(scenario);
  view = new FlowView({ container: $('view'), source: timeline, speed: 4, lighting: 'studio' });
  view.frameAll();
  Object.assign(globalThis, { view });
  const tick = () => {
    const sim = view!.sim;
    const t = sim.time;
    const rows = [['Simulated time', `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`], ['Loads in the line', String(sim.loadCount)], ...timeline.context.kpis.map((k) => [k.name, /busy/i.test(k.name) ? `${Math.round(k.value(sim) * 100)}%` : String(Math.round(k.value(sim)))])];
    $('kpis').replaceChildren(
      ...rows.map(([a, b]) => {
        const tr = document.createElement('tr');
        tr.append(Object.assign(document.createElement('td'), { textContent: a }), Object.assign(document.createElement('td'), { textContent: b, className: 'n' }));
        return tr;
      }),
    );
  };
  tick();
  timer = setInterval(tick, 500);
}

// The palette: the bricks with an in and an out port (the platform mounts on a workstation; the divert's side exit would need a line of its own).
let n = 0;
for (const id of ['straight', 'curve-left', 'curve-right', 'merge', 'work-spur', 'sink']) {
  const b = findBrick(library, id)!;
  const button = Object.assign(document.createElement('button'), { type: 'button', textContent: b.title ?? id });
  button.onclick = () => {
    n++;
    steps.push({ instance: `${id}-${n}`, id });
    history.push('brick');
    show();
  };
  $('palette').append(button);
}
$('side').onclick = () => {
  sideFeed = true;
  history.push('side');
  show();
};
// Undo takes back the last thing done: the second infeed if it came last, else the last brick.
$('undo').onclick = () => {
  if (history[history.length - 1] === 'side') sideFeed = false;
  else if (steps.length > 1 && steps.pop()!.id === 'merge') sideFeed = false;
  history.pop();
  show();
};
$('reset').onclick = () => {
  steps = [...START];
  sideFeed = false;
  history = START.map(() => 'brick' as const);
  show();
};

// Provenance: the example bricks carry no basis, so every parameter is listed as unsourced.
const prov = library.bricks.map((b) => brickProvenance(b));
const unsourced = prov.reduce((k, p) => k + (p?.unsourced.length ?? 0), 0);
$('prov').textContent = `${library.bricks.length} bricks in “${library.title}”, ${unsourced} parameters, none with a basis: the example library's figures are assumptions, and brickProvenance says so. A maker's library would give each figure a source (datasheet, measured or estimate).`;

show();
