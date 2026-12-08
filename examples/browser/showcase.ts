// The flagship demo: a whole fulfilment centre, simulated and drawn live in the page.
// Everything on screen is generic openflow3d equipment built from one scenario
// (examples/scenarios/fulfilment-centre.ts); the capacity study runs the same scenario
// in Web Workers on the visitor's own machine.
import { type HeatKind, type Load, type SweepResult, Timeline, buildScenario, capacitySweep, failures } from '../../src/core/index.js';
import { FlowView } from '../../src/three/index.js';
import { ScenarioPool } from '../../src/worker/index.js';
import { fulfilmentCentreSpec } from '../scenarios/fulfilment-centre.js';

const q = new URLSearchParams(location.search);
const RATE = Number(q.get('rate') ?? 1200);
const spec = fulfilmentCentreSpec({ ordersPerHour: RATE });
const STATION_COLORS = [0x2f6fd6, 0x0f9d8a, 0x8a4fd1, 0xd1662f, 0xc23b6c, 0x3b8f3b, 0xb8860b, 0x1f8fb8, 0x8f3b3b, 0x5a5fd1];

const timeline = new Timeline((sim) => buildScenario(sim, spec), { seed: spec.seed ?? 3 });
const container = document.getElementById('view')!;
const view = new FlowView({
  container,
  source: timeline,
  speed: Number(q.get('speed') ?? 4),
  startAt: Number(q.get('t') ?? 900),
  lighting: 'studio',
  bottlenecks: q.get('bottlenecks') === '1',
  colorOf: (l: Load) => {
    if (l.kind !== 'tote') return undefined;
    if (!l.dest) return undefined;
    if (l.dest.startsWith('pick')) return STATION_COLORS[(Number(l.dest.slice(4)) - 1) % STATION_COLORS.length];
    return 0x9aa3ad; // on its way back to its aisle
  },
});
view.setCamera({ x: -48, y: 30, z: 10 }, { x: 6, y: 0, z: 26 });

if (q.get('clean') === '1') document.body.classList.add('clean');
if (matchMedia('(max-width: 700px)').matches) document.body.classList.add('hero-off');

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const num = (v: number) => Math.round(v).toLocaleString('en');

// ------------------------------------------------------------------ controls

const playBtn = $('play');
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
    if (b.dataset.view === 'ride' && !view.selected) follow();
    sync();
  };
}
for (const b of document.querySelectorAll<HTMLButtonElement>('[data-heat]')) {
  b.onclick = () => {
    view.setHeat((b.dataset.heat || null) as HeatKind | null);
    sync();
  };
}
let showBottlenecks = q.get('bottlenecks') === '1';
$('bottlenecks').onclick = () => {
  showBottlenecks = !showBottlenecks;
  view.setBottlenecks(showBottlenecks ? { threshold: 0.6, max: 4 } : false);
  sync();
};

function follow() {
  const moving = [...view.sim.loads].filter((l) => l.dest?.startsWith('pick') && l.holder && !l.holder.id.startsWith('pick') && !l.holder.id.startsWith('aisle'));
  const pick = moving[Math.floor(Math.random() * moving.length)];
  if (pick) view.select(pick.id);
}
$('follow').onclick = follow;

const BROKEN = 'aisle2';
$('break').onclick = () => {
  const f = failures(view.sim);
  const down = !f.isDown(BROKEN);
  f.set(BROKEN, down);
  toast(
    down
      ? '<b>Aisle 2 is down.</b> Its retrievals are re-issued to aisles that hold the same SKUs, and totes heading home to it go round the loop until it is back.'
      : '<b>Aisle 2 is back.</b> Work flows to it again.',
  );
  sync();
};
$('restart').onclick = () => {
  view.select(null);
  view.seek(0);
};

const heroLabel = () => ($('hide-hero').textContent = document.body.classList.contains('hero-off') ? 'What is this?' : 'Hide');
$('hide-hero').onclick = () => {
  document.body.classList.toggle('hero-off');
  heroLabel();
};
heroLabel();

let toastTimer = 0;
function toast(html: string) {
  const t = $('toast');
  t.innerHTML = html;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (t.hidden = true), 7000);
}

function sync() {
  playBtn.textContent = view.playing ? 'Pause' : 'Play';
  for (const b of document.querySelectorAll<HTMLButtonElement>('[data-speed]')) b.classList.toggle('on', Number(b.dataset.speed) === view.speed);
  for (const b of document.querySelectorAll<HTMLButtonElement>('[data-view]')) b.classList.toggle('on', b.dataset.view === view.view);
  for (const b of document.querySelectorAll<HTMLButtonElement>('[data-heat]')) b.classList.toggle('on', (b.dataset.heat || null) === view.heat);
  $('bottlenecks').classList.toggle('on', showBottlenecks);
  const down = [...view.sim.nodes].some((n) => n.id === BROKEN) && failures(view.sim).isDown(BROKEN);
  $('break').textContent = down ? 'Repair aisle 2' : 'Break aisle 2';
  $('break').classList.toggle('on', down);
}
sync();

document.addEventListener('keydown', (e) => {
  if ((e.target as HTMLElement).closest('dialog')) return;
  if (e.key === ' ') {
    e.preventDefault();
    playBtn.click();
  } else if (e.key === 'Escape') view.select(null);
  else if (e.key === 'f') follow();
});

// ------------------------------------------------------------------ live proof

let frames = 0;
let fps = 0;
let lastFps = performance.now();
let lastHud = 0;
let simAt = view.sim.time;
let wallAt = performance.now();
let achieved = 0;
view.on('frame', (v) => {
  frames++;
  const now = performance.now();
  if (now - lastFps >= 1000) {
    fps = (frames * 1000) / (now - lastFps);
    achieved = (v.sim.time - simAt) / ((now - wallAt) / 1000);
    frames = 0;
    lastFps = now;
    simAt = v.sim.time;
    wallAt = now;
  }
  if (now - lastHud < 250) return;
  lastHud = now;
  const sim = v.sim;
  let moving = 0;
  for (const l of sim.loads) if (l.holder && !l.holder.id.startsWith('aisle')) moving++;
  const cells: [string, string][] = [
    ['Loads simulated', num(sim.loadCount)],
    ['Moving now', num(moving)],
    ['Simulated time', clock(sim.time)],
    ['Running at', `${achieved > 0 ? Math.round(achieved) : '–'}× real time`],
    ['Frame rate', `${Math.round(fps)} fps`],
    ['Order lines / h', num(sim.metrics.ratePerHour('release.lines', sim.time, 900))],
    ['Orders done', num(sim.metrics.count('orders.completed'))],
    ['Server compute', 'none'],
  ];
  $('proof').innerHTML = cells.map(([k, val]) => `<div><b>${val}</b><span>${k}</span></div>`).join('');
  const sel = v.selected;
  const info = $('info');
  if (sel) {
    info.hidden = false;
    info.innerHTML =
      `<h3>${sel.kind} #${sel.id} <small>${String(sel.data.sku ?? '')}</small></h3>` +
      `<p>${sel.holder ? `At <b>${sel.holder.id}</b>` : ''}${sel.dest ? ` → ${sel.dest}` : ''}</p>` +
      `<ol>${sel.history
        .slice(-7)
        .map((h) => `<li><time>${clock(h.t)}</time> ${h.event} · ${h.at}</li>`)
        .join('')}</ol>`;
  } else info.hidden = true;
});
view.on('select', () => sync());

function clock(t: number) {
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = Math.floor(t % 60);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

// ------------------------------------------------------------------ capacity, in workers

const LOADS = [600, 900, 1200, 1500, 1800, 2100];
const SEEDS = [1, 2];
const HOURS = 1.5;
const dlg = $('capacity') as HTMLDialogElement;
let sweeping = false;
$('open-capacity').onclick = () => {
  dlg.showModal();
  if (!sweeping && !$('cap-out').innerHTML) void runSweep();
};
$('close-capacity').onclick = () => dlg.close();

async function runSweep() {
  sweeping = true;
  const pool = new ScenarioPool(() => new Worker('openflow3d-worker.js'));
  const total = LOADS.length * SEEDS.length;
  let done = 0;
  let workMs = 0;
  const bar = $('cap-bar');
  const status = $('cap-status');
  status.textContent = `Running ${total} simulations of the storage and picking system (${HOURS} simulated hours each) on ${pool.size} worker threads in this tab…`;
  const t0 = performance.now();
  // The capacity question is about orders, so the case hall is left out of these runs.
  const base = fulfilmentCentreSpec({ caseHall: false });
  try {
    const result = await capacitySweep({
      loads: LOADS,
      seeds: SEEDS,
      run: async (rate, seed) => {
        const s = { ...base, demand: base.demand!.map((d) => ({ ...d, rate })) };
        const r = await pool.run(s, { seed, duration: HOURS * 3600 });
        done++;
        workMs += r.ms;
        bar.style.width = `${(done / total) * 100}%`;
        const kpi = (name: string) => r.kpis.find((k) => k.name === name)?.value ?? 0;
        const picks = r.kpis.filter((k) => /^pick\d+ busy$/.test(k.name));
        const lifts = r.kpis.filter((k) => /lift out busy$/.test(k.name));
        return {
          throughput: kpi('Orders completed') / HOURS,
          utilisation: {
            'Pick stations': picks.reduce((a, k) => a + k.value, 0) / picks.length,
            'Busiest outbound lift': Math.max(...lifts.map((k) => k.value)),
          },
        };
      },
    });
    const wall = (performance.now() - t0) / 1000;
    status.innerHTML = `<b>${total} simulations</b>, ${num(total * HOURS)} simulated hours of a ${num(base.nodes.length)}-node system, finished in <b>${wall.toFixed(1)} s</b> on this machine (${(workMs / 1000).toFixed(0)} s of worker time, so about ${Math.round((total * HOURS * 3600) / (workMs / 1000))}× real time per thread). No server was involved.`;
    $('cap-out').innerHTML = curve(result);
  } catch (e) {
    status.textContent = `The sweep stopped: ${(e as Error).message}`;
  } finally {
    pool.close();
    sweeping = false;
  }
}

function curve(d: SweepResult): string {
  const W = 560, H = 280, L = 56, R = 16, T = 14, B = 40;
  const pts = d.points;
  const top = Math.ceil(Math.max(...pts.map((p) => Math.max(p.load, p.throughput.max))) / 500) * 500;
  const x = (v: number) => L + (v / top) * (W - L - R);
  const y = (v: number) => H - B - (v / top) * (H - T - B);
  const ticks = Array.from({ length: top / 500 + 1 }, (_, i) => i * 500);
  const line = pts.map((p, i) => `${i ? 'L' : 'M'}${x(p.load).toFixed(1)},${y(p.throughput.mean).toFixed(1)}`).join('');
  const band = `M${pts.map((p) => `${x(p.load).toFixed(1)},${y(p.throughput.max).toFixed(1)}`).join('L')}L${[...pts]
    .reverse()
    .map((p) => `${x(p.load).toFixed(1)},${y(p.throughput.min).toFixed(1)}`)
    .join('L')}Z`;
  const knee = d.knee !== null ? pts.find((p) => p.load === d.knee) : undefined;
  const svg = `<svg viewBox="0 0 ${W} ${H}" class="cap-chart" role="img" aria-label="Orders completed per hour against orders asked per hour">
    ${ticks.map((t) => `<line x1="${L}" x2="${W - R}" y1="${y(t)}" y2="${y(t)}" class="grid"/><text x="${L - 8}" y="${y(t) + 4}" text-anchor="end">${num(t)}</text><text x="${x(t)}" y="${H - B + 16}" text-anchor="middle">${num(t)}</text>`).join('')}
    <text x="${(L + W - R) / 2}" y="${H - 4}" text-anchor="middle">Orders asked per hour</text>
    <text x="14" y="${(T + H - B) / 2}" text-anchor="middle" transform="rotate(-90 14 ${(T + H - B) / 2})">Orders done per hour</text>
    <line x1="${x(0)}" y1="${y(0)}" x2="${x(top)}" y2="${y(top)}" class="diag"/>
    <path d="${band}" class="band"/><path d="${line}" class="ln"/>
    ${knee ? `<line x1="${x(knee.load)}" x2="${x(knee.load)}" y1="${T}" y2="${H - B}" class="knee"/><text x="${x(knee.load) + 6}" y="${T + 12}" class="strong">keeps up to ${num(knee.load)}/h</text>` : ''}
    ${pts.map((p) => `<circle cx="${x(p.load)}" cy="${y(p.throughput.mean)}" r="4.5" class="dot"><title>${num(p.load)} asked: ${num(p.throughput.mean)} done (${num(p.throughput.min)}–${num(p.throughput.max)})</title></circle>`).join('')}
  </svg>`;
  const at = knee ?? pts.at(-1)!;
  const bars = Object.entries(at.utilisation)
    .sort((a, b) => b[1] - a[1])
    .map(([k, v]) => `<div class="cap-bar"><span>${k}</span><i><b style="width:${Math.min(100, v * 100).toFixed(0)}%"></b></i><em>${Math.round(v * 100)}%</em></div>`)
    .join('');
  const rows = pts.map((p) => `<tr><td>${num(p.load)}</td><td>${num(p.throughput.mean)}</td><td>${num(p.throughput.min)}–${num(p.throughput.max)}</td><td>${Math.round(p.ratio * 100)}%</td></tr>`).join('');
  return `<p class="cap-head">${knee ? `Keeps up with about <b>${num(knee.load)} orders/h</b>; the most it completed was <b>${num(d.capacity)}/h</b>.` : `The most it completed was <b>${num(d.capacity)}/h</b>.`}</p>${svg}
    <h3>How busy the equipment is at ${num(at.load)} orders/h</h3><div class="cap-bars">${bars}</div>
    <p class="note">${
      Math.max(...Object.values(at.utilisation)) >= 0.85
        ? `The limit is the ${Object.entries(at.utilisation).sort((a, b) => b[1] - a[1])[0]![0].toLowerCase()}.`
        : 'No machine is near full there, so the limit is in the flow rather than in one machine: how many totes the release rule lets travel to each station at once (four), and how long a tote takes to get there round the loop. Those are design choices, and finding that kind of answer is what a sweep is for.'
    }</p>
    <details><summary>All points</summary><table><thead><tr><th>Asked / h</th><th>Done / h</th><th>Range (seeds)</th><th>Kept up</th></tr></thead><tbody>${rows}</tbody></table></details>
    <p class="note">Simulated, generic equipment. Each point is ${SEEDS.length} seeds × ${HOURS} h from an empty start, so the first minutes count against it. "Keeps up" means at least 95% of the rate asked.</p>`;
}

(globalThis as unknown as { showcase: unknown }).showcase = { view, timeline, runSweep };
