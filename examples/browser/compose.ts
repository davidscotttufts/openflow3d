// A site from fragment files, and two people's edits merged
// (openflow3d/compose, experimental). The fragments and site are the files of
// examples/compose; the page gives composeScenario the fragments as objects
// in place of their file names. Two invented edits of the result are merged
// three ways; the one conflict is shown with both values, and either side can
// be kept. `npm run demo` builds it into site/compose.html.
import { type ScenarioSpec, scenarioTimeline } from '../../src/core/index.js';
import { type FragmentSpec, type SiteSpec, composeScenario, mergeScenarios } from '../../src/compose/index.js';
import { FlowView } from '../../src/three/index.js';
import { exportAnimatedUSDZ } from '../../src/usd/index.js';
import dispatch from '../compose/dispatch.json';
import infeed from '../compose/infeed.json';
import packCell from '../compose/pack-cell.json';
import siteFile from '../compose/site.json';

const fragments = { infeed, 'pack-cell': packCell, dispatch } as unknown as Record<string, FragmentSpec>;
const site = { ...siteFile, fragments } as unknown as SiteSpec;
const base = composeScenario(site);

const files = document.getElementById('files')!;
for (const [name, f] of [['site.json', siteFile], ['infeed.json', infeed], ['pack-cell.json', packCell], ['dispatch.json', dispatch]] as const) {
  const li = document.createElement('li');
  const ports = 'ports' in f ? ` · ports ${Object.keys(f.ports).join(', ')}` : ` · places ${f.use.map((u) => `${u.fragment} as "${u.id}"`).join(', ')}`;
  li.innerHTML = `<code></code>`;
  li.firstElementChild!.textContent = name;
  li.append(` ${f.name}${ports}`);
  files.append(li);
}
const ids = document.createElement('li');
ids.textContent = `→ one scenario: ${base.nodes.map((n) => n.id).join(', ')}`;
files.append(ids);

// The two edits, made from the composed scenario.
type Node = Record<string, unknown> & { id: string };
const edit = (fn: (byId: (id: string) => Node) => void): ScenarioSpec => {
  const s = structuredClone(base);
  fn((id) => s.nodes.find((n) => n.id === id) as unknown as Node);
  return s;
};
const ana = edit((n) => {
  n('cell:pack').capacity = 2;
  n('cell:pack').processTime = { uniform: [8, 11] };
});
const ben = edit((n) => {
  n('cell:pack').processTime = { uniform: [9, 12] };
  n('out:belt').speed = 0.8;
});
const m = mergeScenarios(base, ana, ben);
const box = document.getElementById('merge')!;
const show = (v: unknown) => (v === undefined ? '(none)' : JSON.stringify(v));
if (m.conflicts.length) {
  const d = document.createElement('div');
  d.className = 'conflict';
  d.innerHTML = `<b>${m.conflicts.length} conflict${m.conflicts.length > 1 ? 's' : ''}: not merged on its own</b>`;
  const t = document.createElement('table');
  t.innerHTML = '<thead><tr><th>Path</th><th>Kind</th><th>Base</th><th>Ana</th><th>Ben</th></tr></thead>';
  const tb = document.createElement('tbody');
  for (const c of m.conflicts) {
    const tr = document.createElement('tr');
    for (const v of [c.path, c.kind, show(c.base), show(c.ours), show(c.theirs)]) {
      const td = document.createElement('td');
      td.textContent = v;
      tr.append(td);
    }
    tb.append(tr);
  }
  t.append(tb);
  d.append(t);
  box.append(d);
}
const clean = document.createElement('div');
clean.className = 'clean';
clean.textContent = 'Merged without a question: Ana\'s second place at the pack station, and Ben\'s slower dispatch belt (each changed by one side only).';
box.append(clean);

let view: FlowView | undefined;
let shown: ScenarioSpec = base;
let kpiTimer: ReturnType<typeof setInterval> | undefined;
function run(scenario: ScenarioSpec, label: string): void {
  view?.dispose();
  clearInterval(kpiTimer);
  shown = scenario;
  view = new FlowView({ container: document.getElementById('view')!, source: scenarioTimeline(scenario), speed: 8, lighting: 'studio' });
  view.setCamera({ x: 9, y: 12, z: 16 }, { x: 10, y: 0, z: 3 });
  Object.assign(globalThis, { view });
  const pack = scenario.nodes.find((n) => n.id === 'cell:pack') as unknown as { capacity?: number; processTime: unknown };
  const kpi = document.getElementById('kpi')!;
  kpiTimer = setInterval(() => {
    const sim = view!.sim;
    const shipped = sim.metrics.count('out:ship.consumed') ?? 0;
    kpi.textContent = `${label}: pack station with ${pack.capacity ?? 1} place${(pack.capacity ?? 1) > 1 ? 's' : ''}, ${JSON.stringify(pack.processTime)} s; ${shipped} shipped in the first ${Math.floor(sim.time / 60)}:${String(Math.floor(sim.time % 60)).padStart(2, '0')}${sim.time > 300 ? ` (${Math.round((shipped / sim.time) * 3600)} an hour)` : ''}.`;
  }, 500);
}
const buttons = ['base', 'ours', 'theirs'].map((id) => document.getElementById(id)!);
const press = (on: HTMLElement) => buttons.forEach((b) => b.setAttribute('aria-pressed', String(b === on)));
buttons[0]!.onclick = () => {
  press(buttons[0]!);
  run(base, 'Base');

document.getElementById('usd')!.onclick = () => {
  const say = document.getElementById('usd-say')!;
  const start = Math.floor(view!.time / 60) * 60;
  const bytes = exportAnimatedUSDZ(shown, { start, end: start + 30, fps: 30 });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'model/vnd.usdz+zip' }));
  a.download = 'packing-line.usdz';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  say.textContent = `${(bytes.length / 1024).toFixed(0)} KiB, ${start} s to ${start + 30} s at 30 frames a second.`;
};
};
for (const [i, prefer, who] of [[1, 'ours', "Ana's"], [2, 'theirs', "Ben's"]] as const) {
  buttons[i]!.onclick = () => {
    press(buttons[i]!);
    const r = mergeScenarios(base, ana, ben, { prefer });
    run(r.merged!, `Merged, ${who} pack time kept${r.issues.length ? ` (validator: ${r.issues.length} issue${r.issues.length > 1 ? 's' : ''})` : ''}`);
  };
}
run(base, 'Base');

document.getElementById('usd')!.onclick = () => {
  const say = document.getElementById('usd-say')!;
  const start = Math.floor(view!.time / 60) * 60;
  const bytes = exportAnimatedUSDZ(shown, { start, end: start + 30, fps: 30 });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'model/vnd.usdz+zip' }));
  a.download = 'packing-line.usdz';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  say.textContent = `${(bytes.length / 1024).toFixed(0)} KiB, ${start} s to ${start + 30} s at 30 frames a second.`;
};
