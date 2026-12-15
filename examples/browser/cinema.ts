// The cinema demo: a small distribution centre and the film of it, live. Play,
// seek, change the operation (what if…), take the camera or give it back. The
// same page is a video source: ?capture hides the controls and
// window.render(t) draws any moment. The scenario and the cinema script are
// plain data (examples/cinema); people carrying and lifting are added here.
import { AnimationClip, BoxGeometry, Group, Mesh, MeshStandardMaterial, type Object3D, Vector3 } from 'three';
import { Timeline } from '../../src/core/index.js';
import { type BuiltScenario, buildScenario } from '../../src/scenario/build.js';
import { FlowView, type ModelLibrary, loadModels, peopleSlot } from '../../src/three/index.js';
import { type AppliedScript, type QualityName, applyCinemaScript, lifter, makePerson, pickQuality, placeCarried } from '../../src/cinema/index.js';
import { type FilmCentreOptions, filmCentreScript, filmCentreSpec } from '../cinema/film.js';

const q = new URLSearchParams(location.search);
const capture = q.has('capture');
if (capture) document.body.classList.add('capture');
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const phone = matchMedia('(max-width: 640px), (pointer: coarse)').matches;
let quality = (q.get('quality') as QualityName | null) ?? (phone ? 'phone' : capture ? 'final' : 'standard');
const options: Required<FilmCentreOptions> = { pickTime: 10, rate: 780, stations: 3, agvs: 2 };

let view: FlowView;
let timeline: Timeline<BuiltScenario>;
let film: AppliedScript;
let models: ModelLibrary | null = null;
const duration = filmCentreSpec().duration!;

const cardboard = new MeshStandardMaterial({ color: 0xb98a55, roughness: 0.9 });
const steel = new MeshStandardMaterial({ color: 0x8b949d, roughness: 0.45, metalness: 0.5 });
const solid = (m: MeshStandardMaterial, w: number, h: number, d: number, x: number, y: number, z: number, to: Object3D) => {
  const b = new Mesh(new BoxGeometry(w, h, d), m);
  b.position.set(x, y, z);
  b.castShadow = b.receiveShadow = true;
  to.add(b);
  return b;
};

/** A trolley to push: its handles at (−0.35, 1.0, ±0.22), as `makePerson` expects. */
function trolley(): Group {
  const g = new Group();
  solid(steel, 0.95, 0.05, 0.6, 0.15, 0.22, 0, g);
  solid(steel, 0.95, 0.05, 0.6, 0.15, 0.75, 0, g);
  for (const x of [-0.31, 0.6]) for (const z of [-0.27, 0.27]) solid(steel, 0.04, x < 0 ? 0.9 : 0.6, 0.04, x, x < 0 ? 0.55 : 0.4, z, g);
  solid(steel, 0.04, 0.04, 0.58, -0.35, 1.0, 0, g);
  solid(cardboard, 0.45, 0.3, 0.4, 0, 0.93, 0, g);
  solid(cardboard, 0.4, 0.28, 0.45, 0.35, 0.39, 0, g);
  return g;
}

/** People beside the line: one carries cartons, one pushes a trolley, one fills a shelf. */
function people(): void {
  const lib = models?.get('operator');
  if (!lib) return;
  const figure = (key: number) => {
    const { object, model } = lib.copyFor(key);
    return { object, animations: (model.animations ?? []) as AnimationClip[] };
  };
  const { scene } = view;
  const carrier = makePerson({ ...figure(4), path: [{ x: -29, z: 13.2 }, { x: -6, z: 13.2 }, { x: -6, z: 17 }], loop: true, action: 'carry', box: { length: 0.4, width: 0.5 } });
  const box = solid(cardboard, 0.4, 0.3, 0.5, 0, 0, 0, scene);
  const pusher = makePerson({ ...figure(9), path: [{ x: -14, z: 18.5 }, { x: -30, z: 18.5 }, { x: -30, z: 9 }], start: -20, speed: 1.1, loop: true, action: 'push', cart: trolley() });
  // A two-tier shelf, filled from the bottom.
  const shelf = new Group();
  for (const y of [0.3, 1.05]) solid(steel, 0.5, 0.04, 2.2, 0, y, 0, shelf);
  for (const x of [-0.23, 0.23]) for (const z of [-1.08, 1.08]) solid(steel, 0.05, 1.3, 0.05, x, 0.65, z, shelf);
  for (const z of [-0.75, 0.75]) solid(cardboard, 0.4, 0.3, 0.45, 0, 1.22, z, shelf);
  shelf.position.set(-27.4, 0, 15.6);
  scene.add(shelf, carrier.group, pusher.group);
  const stock = lifter({ ...figure(12), at: { x: -28.1, z: 15.6, yaw: 0 }, from: new Vector3(-27.5, 0.48, 15.6), to: new Vector3(-27.5, 1.22, 15.6), width: 0.45, cycle: 7 });
  const lifted = solid(cardboard, 0.4, 0.3, 0.45, 0, 0, 0, scene);
  scene.add(stock.group);
  film.cinema.add((t) => {
    carrier.update(t);
    placeCarried(box, carrier, t);
    pusher.update(t);
    stock.update(t);
    const b = stock.boxAt(t);
    lifted.position.copy(b.position);
  });
}

/** Build the view for the current options, at time `t`. */
function build(t: number, play: boolean): void {
  const directing = film ? film.cinema.directing : true;
  film?.dispose();
  view?.dispose();
  const spec = filmCentreSpec(options);
  timeline = new Timeline((sim) => buildScenario(sim, spec), { seed: spec.seed, dt: spec.dt });
  view = new FlowView({
    container: $('view'),
    source: timeline,
    models: models ?? undefined,
    speed: Number($<HTMLSelectElement>('speed').value),
    autoplay: false,
  });
  film = applyCinemaScript(view, { ...filmCentreScript(), quality }, { scenario: spec, capture });
  people();
  film.cinema.installRenderHook({ duration, ready: ready });
  film.cinema.onYield(sync);
  film.cinema.directing = directing;
  view.seek(t);
  view.on('frame', hud);
  (globalThis as unknown as { view: FlowView }).view = view;
  if (play) view.play();
  sync();
}

const ready = loadModels({
  'load:case': { src: 'assets/case.glb', tint: false },
  'load:pallet': { src: 'assets/pallet-load.glb', tint: false },
  operator: peopleSlot('assets/'),
})
  .then((lib) => (models = lib))
  .catch((e) => console.warn('models not loaded; using built-in shapes', e))
  .then(() => build(view.time, view.playing));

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
$<HTMLSelectElement>('speed').onchange = (e) => (view.speed = Number((e.target as HTMLSelectElement).value));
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
