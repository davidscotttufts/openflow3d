// The cinema demo: a small distribution centre and the film of it, live. Play,
// seek, change the operation (what if…), take the camera or give it back. The
// same page is a video source: ?capture hides the controls and
// window.render(t) draws any moment. The scenario, its people and the
// cinema script are plain data (examples/cinema); the models come from assets/.
import { Timeline } from '../../src/core/index.js';
import { type BuiltScenario, buildScenario } from '../../src/scenario/build.js';
import { FlowView } from '../../src/three/index.js';
import { type AppliedScript, type CinemaAssets, type QualityName, applyCinemaScript, loadCinemaAssets, playEdit } from '../../src/cinema/index.js';
import { type FilmCentreOptions, filmCentreScript, filmCentreSpec } from '../cinema/film.js';

const q = new URLSearchParams(location.search);
const capture = q.has('capture');
if (capture) document.body.classList.add('capture');
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const phone = matchMedia('(max-width: 640px), (pointer: coarse)').matches;
let quality = (q.get('quality') as QualityName | null) ?? (phone ? 'phone' : capture ? 'final' : 'standard');
const options: Required<FilmCentreOptions> = { pickTime: 12, rate: 900, stations: 3, agvs: 2 };

let view: FlowView;
let timeline: Timeline<BuiltScenario>;
let film: AppliedScript;
let assets: CinemaAssets | null = null;
const duration = filmCentreSpec().duration!;

/** Build the view for the current options, at time `t`. */
function build(t: number, play: boolean): void {
  const directing = film ? film.cinema.directing : true;
  film?.dispose();
  view?.dispose();
  const spec = filmCentreSpec(options);
  timeline = new Timeline((sim) => buildScenario(sim, spec), { seed: spec.seed, dt: spec.dt, streams: spec.streams });
  view = new FlowView({
    container: $('view'),
    source: timeline,
    speed: Number($<HTMLSelectElement>('speed').value) || 2,
    autoplay: false,
  });
  film = applyCinemaScript(view, { ...filmCentreScript(), quality }, { scenario: spec, capture, assets });
  // The film's own cut: each shot at its own speed, the waiting between them skipped.
  if (film.edit && !capture) playEdit(view, film.edit, { on: () => film.cinema.directing && $<HTMLSelectElement>('speed').value === 'film' });
  film.cinema.installRenderHook({ duration, ready: ready });
  film.cinema.onYield(sync);
  film.cinema.directing = directing;
  view.seek(t);
  view.on('frame', hud);
  (globalThis as unknown as { view: FlowView }).view = view;
  if (play) view.play();
  sync();
}

const ready = loadCinemaAssets(filmCentreScript(), { base: 'assets/' })
  .then((a) => (assets = a))
  .catch((e) => console.warn('models not loaded; using built-in shapes', e))
  .then(() => {
    build(view.time, view.playing);
    // Some of the models are CC BY: their credits are shown with the film.
    $('credits').replaceChildren(...[...new Set((assets?.credits ?? []).map((c) => c.credit))].map((c) => Object.assign(document.createElement('p'), { textContent: c })));
  });

const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const seek = $<HTMLInputElement>('seek');
seek.max = String(duration);
let lastHud = 0;
function hud(): void {
  if (view.playing && view.time >= duration) view.seek(0);
  const now = performance.now();
  if (view.playing && now - lastHud < 150) return;
  lastHud = now;
  show();
}
function show(): void {
  const t = view.time;
  $('clock').textContent = `${clock(t)} / ${clock(duration)}`;
  if (document.activeElement !== seek || view.playing) seek.value = String(t);
  seek.setAttribute('aria-valuetext', clock(t));
  const at = film.cinema.path?.shotIndex(t) ?? -1;
  [...$('shots').children].forEach((b, i) => b.classList.toggle('on', i === at));
  // The scenario's own KPIs, read from the running simulation.
  const rows = timeline.context.kpis.map((k) => {
    const v = k.value(view.sim);
    return [k.name, k.unit === 'percent' ? `${Math.round(v * 100)}%` : String(Math.round(v))];
  });
  $('kpis').innerHTML = rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('');
}
function sync(): void {
  $('play').textContent = view.playing ? 'Pause' : 'Play';
  for (const [id, on] of [['film', film.cinema.directing], ['free', !film.cinema.directing]] as const) {
    $(id).classList.toggle('on', on);
    $(id).setAttribute('aria-pressed', String(on));
  }
  $<HTMLSelectElement>('quality').value = quality;
  for (const k of ['pickTime', 'rate', 'stations', 'agvs'] as const) $(`${k}-out`).textContent = String(options[k]);
  show();
}

$('play').onclick = () => {
  view.playing ? view.pause() : view.play();
  sync();
};
seek.oninput = () => {
  view.seek(Number(seek.value));
  show();
};
$<HTMLSelectElement>('speed').onchange = (e) => (view.speed = Number((e.target as HTMLSelectElement).value) || 2);
$('film').onclick = () => ((film.cinema.directing = true), sync());
$('free').onclick = () => ((film.cinema.directing = false), sync());
$<HTMLSelectElement>('quality').onchange = (e) => {
  quality = (e.target as HTMLSelectElement).value as QualityName;
  film.cinema.setQuality(quality);
};
for (const k of ['pickTime', 'rate', 'stations', 'agvs'] as const) {
  const input = $<HTMLInputElement>(k);
  input.oninput = () => ($(`${k}-out`).textContent = input.value);
  input.onchange = () => {
    options[k] = Number(input.value);
    build(view.time, view.playing);
  };
}
document.addEventListener('keydown', (e) => {
  const el = e.target as HTMLElement;
  if (e.key === ' ' && !/^(BUTTON|INPUT|SELECT|SUMMARY)$/.test(el.tagName)) {
    e.preventDefault();
    $('play').click();
  }
});

const still = q.has('still') || matchMedia('(prefers-reduced-motion: reduce)').matches;
build(0, !capture && !still);
// A button for each shot, under the seek bar.
for (const s of film!.cinema.path!.shots) {
  const b = document.createElement('button');
  b.type = 'button';
  b.title = b.ariaLabel = `${s.title ?? s.kind} (${clock(s.start)})`;
  b.style.left = `${(s.start / duration) * 100}%`;
  b.style.width = `${((s.end - s.start) / duration) * 100}%`;
  b.onclick = () => {
    view.seek(s.start + 0.5);
    show();
  };
  $('shots').append(b);
}
