import { type HeatKind, type Load, Timeline, failures } from '../../src/core/index.js';
import { FlowView, type LightingPreset, type ModelLibrary, formatDuration, loadModels } from '../../src/three/index.js';
import { goodsToPerson } from '../scenarios/goods-to-person.js';

const STATION_COLORS = [0x2f6fd6, 0x0f9d8a, 0x8a4fd1, 0xd1662f, 0xc23b6c];

const q = new URLSearchParams(location.search);
const num = (k: string, d: number) => (q.has(k) ? Number(q.get(k)) : d);
const timeline = new Timeline(
  (sim) =>
    goodsToPerson(sim, {
      stations: num('stations', 3),
      levels: num('levels', 8),
      bays: num('bays', 24),
    }),
  { seed: num('seed', 7) },
);
const container = document.getElementById('view')!;
const view = new FlowView({
  container,
  source: timeline,
  speed: 1,
  lighting: (q.get('lighting') as LightingPreset | null) ?? 'daylight',
  colorOf: (l: Load) => {
    if (!l.dest) return l.holder && l.holder.id.startsWith('aisle') ? undefined : 0x9aa3ad;
    const i = Number(l.dest.replace(/\D/g, '')) - 1;
    return STATION_COLORS[i % STATION_COLORS.length];
  },
});
(globalThis as unknown as { view: FlowView }).view = view;

// Detailed models (sample GLBs made by scripts/make-sample-models.mjs), loaded after the view starts.
let models: ModelLibrary | null = null;
let detailed = q.get('models') !== '0';
const modelsReady = loadModels({
  'load:tote': { src: 'assets/tote.glb', lod: [{ distance: 45, src: null }] },
  operator: { src: 'assets/picker.glb', animation: { clip: 'pick' } },
  'aisle.shuttle': 'assets/shuttle.glb',
  'aisle.lift': 'assets/lift.glb',
}).then((lib) => {
  models = lib;
  if (detailed) view.setModels(lib);
  sync();
});
void modelsReady;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const playBtn = $('play');
const clock = $('clock');
const kpis = $('kpis');
const info = $('info');

playBtn.onclick = () => {
  view.playing ? view.pause() : view.play();
  sync();
};
for (const b of document.querySelectorAll<HTMLButtonElement>('[data-speed]')) {
  b.onclick = () => {
    view.speed = Number(b.dataset.speed);
    if (!view.playing) view.play();
    sync();
  };
}
for (const b of document.querySelectorAll<HTMLButtonElement>('[data-view]')) {
  b.onclick = () => {
    view.setView(b.dataset.view as 'orbit' | 'plan' | 'ride');
    sync();
  };
}
for (const b of document.querySelectorAll<HTMLButtonElement>('[data-heat]')) {
  b.onclick = () => {
    view.setHeat((b.dataset.heat || null) as HeatKind | null);
    sync();
  };
}
$('models').onclick = () => {
  detailed = !detailed;
  if (models) view.setModels(detailed ? models : null);
  sync();
};
$('fail').onclick = () => {
  const f = failures(view.sim);
  if (![...view.sim.nodes].some((n) => n.id === 'pick2')) return;
  f.set('pick2', !f.isDown('pick2'));
  sync();
};
$('follow-random').onclick = () => {
  const moving = [...view.sim.loads].filter((l) => l.dest && l.holder && !l.holder.id.startsWith('pick'));
  const pick = moving[Math.floor(Math.random() * moving.length)];
  if (pick) view.select(pick.id);
};
$('restart').onclick = () => {
  view.select(null);
  view.seek(0);
};
document.addEventListener('keydown', (e) => {
  if (e.key === ' ') {
    e.preventDefault();
    playBtn.click();
  } else if (e.key === 'Escape') view.select(null);
  else if (e.key === 'f') $('follow-random').click();
  else if (e.key === 'h') {
    const order: (HeatKind | null)[] = [null, 'congestion', 'utilisation'];
    view.setHeat(order[(order.indexOf(view.heat) + 1) % order.length]!);
    sync();
  }
  else if (['1', '2', '3', '4'].includes(e.key)) document.querySelectorAll<HTMLButtonElement>('[data-speed]')[Number(e.key) - 1]?.click();
});

function sync() {
  playBtn.textContent = view.playing ? 'Pause' : 'Play';
  for (const b of document.querySelectorAll<HTMLButtonElement>('[data-speed]')) {
    b.classList.toggle('on', Number(b.dataset.speed) === view.speed);
  }
  for (const b of document.querySelectorAll<HTMLButtonElement>('[data-view]')) {
    b.classList.toggle('on', b.dataset.view === view.view);
  }
  for (const b of document.querySelectorAll<HTMLButtonElement>('[data-heat]')) {
    b.classList.toggle('on', (b.dataset.heat || null) === view.heat);
  }
  $('models').textContent = detailed ? 'Detailed' : 'Simple';
  $('models').classList.toggle('on', detailed);
  const down = [...view.sim.nodes].some((n) => n.id === 'pick2') && failures(view.sim).isDown('pick2');
  $('fail').textContent = down ? 'Repair pick2' : 'Fail pick2';
  $('fail').classList.toggle('on', down);
}
sync();

let lastHud = 0;
view.on('frame', (v) => {
  const now = performance.now();
  if (now - lastHud < 200) return;
  lastHud = now;
  const sim = v.sim;
  const ctx = timeline.context;
  clock.textContent = `${formatClock(sim.time)}${v.lagging ? '  (max speed)' : ''}`;
  const pct = (x: number) => `${Math.round(x * 100)}%`;
  kpis.innerHTML = [
    ['Lines / hour', sim.metrics.ratePerHour('release.lines', sim.time, 900).toFixed(0)],
    ['Totes moving', String(v.loads.count - ctx.aisle.stored)],
    ['Stored', String(ctx.aisle.stored)],
    ...ctx.stations.map((s) => [`${s.id} busy`, pct(s.utilisation())]),
    ['Lift in / out', `${pct(ctx.aisle.liftUtilisation(0))} / ${pct(ctx.aisle.liftUtilisation(1))}`],
  ]
    .map(([k, val]) => `<div><span>${k}</span><b>${val}</b></div>`)
    .join('');
  const sel = v.selected;
  if (sel) {
    info.hidden = false;
    info.innerHTML =
      `<h3>${sel.kind} #${sel.id} <small>${String(sel.data.sku ?? '')}</small></h3>` +
      `<p>${sel.holder ? `At <b>${sel.holder.id}</b>` : ''}${sel.dest ? ` → ${sel.dest}` : ''}</p>` +
      '<ol>' +
      sel.history
        .slice(-8)
        .map((h) => `<li><time>${formatClock(h.t)}</time> ${h.event} · ${h.at}</li>`)
        .join('') +
      '</ol>';
  } else info.hidden = true;
  sync();
});

view.on('select', (l) => {
  if (l && view.view === 'plan') return;
});

function formatClock(t: number) {
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = Math.floor(t % 60);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}
void formatDuration;
