// A 2D plan of a running plant (openflow3d/plan, experimental): an invented
// scenario recorded once in the page (recordPlan, two minutes at five samples
// a second), then drawn at any time on a 2D canvas (drawPlan), said in words
// (describePlan) and encoded for a cache (encodePlanTrack). No WebGL.
// `npm run demo` builds it into site/plan2d.html.
import { type PlanTrack, decodePlanTrack, describePlan, drawPlan, encodePlanTrack, recordPlan } from '../../src/plan/index.js';
import lanes from '../../docs/cookbook/storage-aisle-lanes.json';
import dc from '../scenarios/distribution-centre.json';
import gtp from '../scenarios/goods-to-person.json';

const plants: Record<string, unknown> = { dc, gtp, lanes };
const FROM = 600;
const LENGTH = 120;
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const canvas = $<HTMLCanvasElement>('plan');
const ctx = canvas.getContext('2d')!;
const slider = $<HTMLInputElement>('time');
const pressed = (id: string) => $(id).getAttribute('aria-pressed') === 'true';
const toggle = (id: string) => $(id).addEventListener('click', () => {
  $(id).setAttribute('aria-pressed', String(!pressed(id)));
  draw(true);
});

let track: PlanTrack;
let t = FROM;
let playing = !matchMedia('(prefers-reduced-motion: reduce)').matches;
if (!playing) $('still').setAttribute('aria-pressed', 'true');
const clock = (s: number) => `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

function load(id: string): void {
  const t0 = performance.now();
  const recorded = recordPlan(plants[id], { from: FROM, to: FROM + LENGTH, sampleEvery: 0.2 });
  const ms = performance.now() - t0;
  // Round trip through the cache format: the page draws the decoded copy.
  const bytes = encodePlanTrack(recorded);
  track = decodePlanTrack(bytes);
  t = FROM;
  $('stats').textContent = `Recorded in ${Math.round(ms)} ms in this page: ${track.times.length} samples from ${clock(FROM)} to ${clock(FROM + LENGTH)}, ${(bytes.length / 1024).toFixed(0)} KiB as encodePlanTrack bytes.`;
  draw(true);
}

let lastSaid = -1;
function draw(say = false): void {
  // Draw at the canvas's own size, sharp on high-density screens.
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = canvas.clientWidth || 1280;
  const h = Math.round((w * 9) / 16);
  if (canvas.width !== Math.round(w * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  drawPlan(ctx, track, t, { width: w, height: h, devicePixelRatio: dpr, heat: pressed('heat'), labels: pressed('labels'), reducedMotion: pressed('still') });
  slider.value = String(t - FROM);
  $('clock').textContent = clock(t);
  // Words for a screen reader: when asked (paused, moved), or every 10 s of plant time while playing.
  const tenth = Math.floor(t / 10);
  if (say || tenth !== lastSaid) {
    lastSaid = tenth;
    $('say').textContent = describePlan(track, t);
  }
}

let last = 0;
function frame(now: number): void {
  if (playing) {
    const dt = last ? Math.min(0.1, (now - last) / 1000) : 0;
    t += dt * Number($<HTMLSelectElement>('speed').value);
    if (t > FROM + LENGTH) t = FROM;
    draw();
  }
  last = now;
  requestAnimationFrame(frame);
}

$('plant').addEventListener('change', () => {
  $('stats').textContent = 'Recording…';
  setTimeout(() => load($<HTMLSelectElement>('plant').value), 30);
});
$('play').textContent = playing ? 'Pause' : 'Play';
$('play').addEventListener('click', () => {
  playing = !playing;
  $('play').textContent = playing ? 'Pause' : 'Play';
  if (!playing) draw(true);
});
slider.addEventListener('input', () => {
  t = FROM + Number(slider.value);
  draw(true);
});
for (const id of ['heat', 'labels', 'still']) toggle(id);
window.addEventListener('resize', () => draw());

load('dc');
requestAnimationFrame(frame);
Object.assign(globalThis, { plan: { get t() { return t; }, set t(v: number) { t = v; draw(true); } } });
