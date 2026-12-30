// The flagship demo: a whole fulfilment centre, simulated and drawn live in the page.
// Everything on screen is generic openflow3d equipment built from one scenario
// (examples/scenarios/fulfilment-centre.ts); the capacity study runs the same scenario
// in Web Workers on the visitor's own machine.
import { type HeatKind, type Load, type SweepResult, Timeline, TruckDock, box, buildScenario, capacitySweep, failures } from '../../src/core/index.js';
import type { DockSpec } from '../../src/scenario/spec.js';
import { type EquipmentRenderer, FlowView, type ModelLibrary, dockRenderer, loadModels, peopleSlot } from '../../src/three/index.js';
import { ScenarioPool } from '../../src/worker/index.js';
import { DoubleSide, MOUSE, type Material, type Mesh, type MeshStandardMaterial, type Object3D, TOUCH, Vector3 } from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { fulfilmentCentreSpec } from '../scenarios/fulfilment-centre.js';
import { makeBuilding } from './building.js';
import { makeMezzanine } from './mezzanine.js';
import { makeSkuLabels } from './labels.js';
import { type PalletLayer, makePalletLayer } from './pallets.js';
import { type Props, makeProps, placing, robotPalletizer } from './props.js';

const q = new URLSearchParams(location.search);
const STATION_COLORS = [0x2f6fd6, 0x0f9d8a, 0x8a4fd1, 0xd1662f, 0xc23b6c, 0x3b8f3b, 0xb8860b, 0x1f8fb8, 0x8f3b3b, 0x5a5fd1];
const RATES = [600, 900, 1200, 1500, 1800];
let rate = RATES.includes(Number(q.get('rate'))) ? Number(q.get('rate')) : 1200;

if (q.get('clean') === '1') document.body.classList.add('clean');
if (matchMedia('(max-width: 700px)').matches) document.body.classList.add('hero-off');

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const num = (v: number) => Math.round(v).toLocaleString('en');
const container = $('view');

// ------------------------------------------------------------------ the building

const spec0 = fulfilmentCentreSpec();
const docks = spec0.nodes.filter((n): n is DockSpec => n.type === 'dock');
const inbound = docks.find((d) => d.mode === 'inbound')!;
const outbound = docks.filter((d) => d.mode === 'outbound');
const building = makeBuilding({
  x0: inbound.position[0],
  x1: 58,
  z0: -7,
  z1: outbound[0]!.position[2],
  height: 10,
  textures: 'assets/',
  doors: [{ wall: 'west', at: inbound.position[2] }, ...outbound.map((d) => ({ wall: 'north' as const, at: d.position[0] }))],
});
// A mezzanine with desks, on the open floor south of the aisles: the walk view can climb its stair.
const mezzanine = makeMezzanine({ x0: 4, z0: 32, x1: 20, z1: 40, stairX: 17 });
let showBuilding = q.get('building') !== '0';
building.group.visible = showBuilding;

// ------------------------------------------------------------------ the semi-truck (CC BY 4.0, see NOTICE)

let truck: Object3D | null = null;
const truckReady = new GLTFLoader()
  .setMeshoptDecoder(MeshoptDecoder)
  .loadAsync('assets/semi-truck.glb')
  .then((g) => {
    truck = g.scene;
    truck.traverse((o) => {
      const m = o as Mesh;
      if (!m.isMesh) return;
      const mat = (m.material as MeshStandardMaterial).clone();
      if (m.name === 'trailer-box') {
        // See-through, so the pallets inside stay visible.
        Object.assign(mat, { transparent: true, opacity: 0.32, depthWrite: false, side: DoubleSide });
        m.castShadow = false;
        m.renderOrder = 2;
      } else {
        Object.assign(mat, { transparent: false, opacity: 1, depthWrite: true, alphaTest: 0.5 });
        m.castShadow = true;
      }
      m.material = mat as Material;
    });
  })
  .catch((e) => console.warn('semi-truck not loaded; using box trailers', e));

/** The engine's dock (door, shutter, ramp) with its box trailer swapped for the semi-truck. */
const truckDock: EquipmentRenderer = (node, ctx) => {
  if (!(node instanceof TruckDock)) return null;
  const v = dockRenderer(node, ctx);
  const trailer = v?.object.children.find((c) => c.type === 'Group');
  if (!v || !truck || !trailer) return v;
  for (const c of trailer.children) c.visible = false;
  trailer.add(truck.clone());
  return v;
};

// Detailed models (credited in NOTICE): Euro totes, cartons, wrapped pallets, forklifts and
// pickers; the engine's own sample shuttles and lifts. Simpler shapes take over at a distance.
let models: ModelLibrary | null = null;
const modelsReady = loadModels(
  {
    'load:tote': { src: 'assets/eurobox.glb', lod: [{ distance: 14, src: 'assets/tote.glb' }, { distance: 45, src: null }] },
    'load:case': { src: 'assets/case.glb', tint: false, lod: [{ distance: 60, src: null }] },
    'vehicle:forklift': 'assets/forklift.glb',
    operator: peopleSlot('assets/', { robots: 0.3 }),
    'aisle.shuttle': 'assets/shuttle.glb',
    'aisle.lift': 'assets/lift.glb',
  },
)
  .then((lib) => (models = lib))
  .catch((e) => (console.warn('models not loaded; using built-in shapes', e), null));

// Set dressing: reserve racking, packing benches, roll cages, flow racks, a stretch wrapper.
let props: Props | null = null;
// Each tote's real SKU, printed on its sides when the camera is close.
const skuLabels = makeSkuLabels();
// Pallets with exactly the cases on them (they grow at palletizers and shrink at depalletizers).
let pallets: PalletLayer | null = null;
const gltf = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
const propsReady = Promise.all([Promise.all(['pallet-rack', 'pallet-load', 'pallet-jack', 'packing-station', 'case'].map((f) => gltf.loadAsync(`assets/${f}.glb`))), modelsReady])
  .then(([[rack, palletLoad, palletJack, packingStation, carton], lib]) => {
    const people = lib?.get('operator');
    if (!people) throw new Error('no people model');
    const person = (key: number) => {
      const { object, model } = people.copyFor(key);
      return { object, animations: model.animations };
    };
    // The wooden pallet alone: the pallet-load model without its cartons and wrap.
    const bare = palletLoad!.scene.clone(true);
    for (const name of ['cartons', 'wrap']) bare.getObjectByName(name)?.removeFromParent();
    pallets = makePalletLayer(bare, carton!.scene);
    const z1 = outbound[0]!.position[2];
    props = makeProps(
      { rack: rack!, palletLoad: palletLoad!, palletJack: palletJack!, packingStation: packingStation!, person },
      {
        racks: { x0: 33, x1: 56, z0: 0, rows: 8 },
        packing: { x: -11, z: [31, 36.5, 42, 47.5] },
        cages: [33, 38.5, 44, 49.5].map((z, i) => ({ x: -11.1, z, yaw: 90, fill: [0.5, 1, 0.25, 0.75][i]! })),
        flowRacks: [{ x: -11.1, z: 52.6 }, { x: -11.1, z: 55.4 }],
        wrapper: { x: 52, z: z1 - 6.5 },
        palletJacks: [
          { x: 30, z: z1 - 3, yaw: 0 },
          { x: 47.5, z: z1 - 2.6, yaw: 90 },
          { x: inbound.position[0] + 2, z: inbound.position[2] + 4.5, yaw: 0 },
        ],
      },
    );
  })
  .catch((e) => console.warn('set dressing not loaded', e));


// ------------------------------------------------------------------ the view (rebuilt when the order rate changes)

let view: FlowView;
let timeline: Timeline<unknown>;
let samples: [number, number][] = [];
let lastSample = -Infinity;
let pan = q.get('nav') === 'pan';
let showBottlenecks = q.get('bottlenecks') === '1';
// Resolution: pixels drawn per CSS pixel. 'auto' is the screen's own, up to 2×.
const RES: Record<string, number | null> = { auto: null, '2': 2, '1': 1, '0.75': 0.75, '0.5': 0.5 };
let res = q.get('res') && q.get('res')! in RES ? q.get('res')! : 'auto';
function applyRes() {
  const r = RES[res] ?? Math.min(2, devicePixelRatio || 1);
  view.renderer.setPixelRatio(r);
  view.resize();
  if (!view.playing) view.renderAt(view.sim.time);
}

function makeView(startAt: number, cam?: number[]) {
  const spec = fulfilmentCentreSpec({ ordersPerHour: rate });
  const prev = view as FlowView | undefined;
  const camPos = cam ?? (prev ? [...prev.perspective.position.toArray(), ...prev.controls.target.toArray()] : [-48, 30, 10, 6, 0, 26]);
  const speed = prev?.speed ?? Number(q.get('speed') ?? 4);
  const heat = prev ? prev.heat : ((q.get('heat') as HeatKind | null) ?? null);
  if (prev) {
    building.group.removeFromParent();
    props?.group.removeFromParent();
    mezzanine.group.removeFromParent();
    skuLabels.object.removeFromParent();
    pallets?.object.removeFromParent();
    prev.dispose();
  }
  timeline = new Timeline((sim) => buildScenario(sim, spec), { seed: spec.seed ?? 3, streams: spec.streams });
  view = new FlowView({
    container,
    source: timeline,
    speed,
    startAt,
    heat,
    models,
    lighting: 'studio',
    renderers: [truckDock, robotPalletizer],
    bottlenecks: showBottlenecks ? { threshold: 0.6, max: 4 } : false,
    colorOf: (l: Load) => {
      if (l.kind !== 'tote' || !l.dest) return undefined;
      if (l.dest.startsWith('pick')) return STATION_COLORS[(Number(l.dest.slice(4)) - 1) % STATION_COLORS.length];
      return 0x9aa3ad; // on its way back to its aisle
    },
  });
  view.scene.add(building.group);
  // The walk view stops at the building's walls.
  const b = building.bounds;
  view.walkWorld
    .add('wall-north', box(b.x1 - b.x0, 0.3, 10), { x: (b.x0 + b.x1) / 2, y: 0, z: b.z1 })
    .add('wall-south', box(b.x1 - b.x0, 0.3, 10), { x: (b.x0 + b.x1) / 2, y: 0, z: b.z0 })
    .add('wall-west', box(0.3, b.z1 - b.z0, 10), { x: b.x0, y: 0, z: (b.z0 + b.z1) / 2 })
    .add('wall-east', box(0.3, b.z1 - b.z0, 10), { x: b.x1, y: 0, z: (b.z0 + b.z1) / 2 });
  view.scene.add(mezzanine.group);
  view.walker.setSurfaces(mezzanine.surfaces);
  for (const o of mezzanine.obstacles) view.walkWorld.add(o.id, box(o.x1 - o.x0, o.z1 - o.z0, o.height), { x: (o.x0 + o.x1) / 2, y: o.y, z: (o.z0 + o.z1) / 2 });
  if (props) {
    view.scene.add(props.group);
    // The walk view walks round the racks, benches and cages too.
    for (const o of props.obstacles) view.walkWorld.add(o.id, box(o.x1 - o.x0, o.z1 - o.z0, o.height), { x: (o.x0 + o.x1) / 2, y: 0, z: (o.z0 + o.z1) / 2 });
  }
  view.scene.add(skuLabels.object);
  if (pallets) view.scene.add(pallets.object);
  // Pallets are drawn by the pallet layer, and cases in a robot's gripper by the robot.
  view.loads.skip = (load) => (pallets?.skip(load) ?? false) || placing(load);
  view.setCamera({ x: camPos[0]!, y: camPos[1]!, z: camPos[2]! }, { x: camPos[3]!, y: camPos[4]!, z: camPos[5]! });
  setNav(pan);
  applyRes();
  samples = [];
  lastSample = -Infinity;
  view.on('frame', onFrame);
  view.on('select', () => sync());
  view.on('rider', () => sync());
  view.on('pick', () => sync());
  (globalThis as unknown as { showcase: unknown }).showcase = { view, timeline, runSweep, tour };
  sync();
}

const camQ = q.get('cam')?.split(',').map(Number);
makeView(Number(q.get('t') ?? 900), camQ?.length === 6 && camQ.every(Number.isFinite) ? camQ : undefined);
// Rebuild once the truck and detailed models have loaded (the first frame doesn't wait for them).
void Promise.all([truckReady, modelsReady, propsReady]).then(() => makeView(view.sim.time));

// ------------------------------------------------------------------ navigation: orbit or pan, Shift pans

function setNav(p: boolean) {
  pan = p;
  const c = view.controls;
  c.mouseButtons.LEFT = pan ? MOUSE.PAN : MOUSE.ROTATE;
  c.mouseButtons.RIGHT = pan ? MOUSE.ROTATE : MOUSE.PAN;
  c.touches.ONE = pan ? TOUCH.PAN : TOUCH.ROTATE;
  c.screenSpacePanning = false; // pan along the floor, not up into the roof
}
// Shift + drag always pans (three's controls would turn it into a rotate in pan mode).
container.addEventListener(
  'pointerdown',
  (e) => {
    if (!e.shiftKey || e.button !== 0) return;
    view.controls.mouseButtons.LEFT = MOUSE.PAN;
    const restore = () => {
      setNav(pan);
      window.removeEventListener('pointerup', restore);
    };
    window.addEventListener('pointerup', restore);
    Object.defineProperty(e, 'shiftKey', { value: false }); // keep three from swapping it back to rotate
  },
  { capture: true },
);
// Shift + a two-finger trackpad move (or Shift + wheel) pans instead of zooming.
container.addEventListener(
  'wheel',
  (e) => {
    if (!e.shiftKey) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    const cam = view.camera;
    const dist = cam.position.distanceTo(view.controls.target);
    const k = (dist / container.clientHeight) * 1.2;
    // Chrome reports Shift + vertical scroll as horizontal, so use whichever axis moved.
    const dx = e.deltaX, dy = Math.abs(e.deltaY) > Math.abs(e.deltaX) ? e.deltaY : 0;
    // Along the floor: sideways, and toward or away from where the camera looks.
    const right = new Vector3().setFromMatrixColumn(cam.matrix, 0).setY(0).normalize();
    const ahead = new Vector3().subVectors(view.controls.target, cam.position).setY(0).normalize();
    const move = right.multiplyScalar(dx * k).add(ahead.multiplyScalar(-dy * k));
    cam.position.add(move);
    view.controls.target.add(move);
    view.controls.update();
  },
  { capture: true, passive: false },
);

// ------------------------------------------------------------------ controls

$('play').onclick = () => {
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
    view.setView(b.dataset.view as 'orbit' | 'plan' | 'ride' | 'walk');
    // 3D is the way back to the whole building, from anywhere.
    if (b.dataset.view === 'orbit') view.frameAll();
    if (b.dataset.view === 'ride' && !view.selected && !view.rider) {
      follow();
      view.setView('ride');
    }
    sync();
  };
}
/** The plan view with the whole layout between the panels at the top and bottom of the page. */
function fitPlan() {
  view.frameAll();
  const cam = view.plan;
  const h = container.clientHeight || 1;
  let top = 0, bottom = h;
  for (const id of ['bar', 'proof']) {
    const r = $(id).getBoundingClientRect();
    if (!r.height) continue; // hidden (?clean=1)
    if (r.top + r.bottom < h) top = Math.max(top, r.bottom);
    else bottom = Math.min(bottom, r.top);
  }
  top += 8; // a little air
  bottom -= 8;
  if (bottom - top < h / 4) return; // a very small window: no room between the panels
  cam.zoom = (bottom - top) / h;
  cam.updateProjectionMatrix();
  // Centre the layout in the free strip: the camera goes the other way.
  const perPx = (cam.top - cam.bottom) / cam.zoom / h;
  const move = new Vector3().setFromMatrixColumn(cam.matrixWorld, 1).setY(0).normalize().multiplyScalar(((top + bottom) / 2 - h / 2) * perPx);
  cam.position.add(move);
  view.controls.target.add(move);
  view.controls.update();
}
// Panels clear each other however many rows they have: in a narrow window the control bar sits above
// the figures and the introduction ends above the bar; in a wide one the panel about the selected load
// goes under the bar.
const layout = new ResizeObserver(() => {
  const css = document.documentElement.style;
  const proof = $('proof').getBoundingClientRect();
  if (proof.height) css.setProperty('--bar-bottom', `${Math.round(innerHeight - proof.top + 8)}px`);
  const bar = $('bar').getBoundingClientRect();
  const above = bar.height > 0 && bar.top + bar.bottom < innerHeight;
  css.setProperty('--info-top', above ? `${Math.round(bar.bottom + 8)}px` : '120px');
  css.setProperty('--hero-max', above || !bar.height ? 'none' : `${Math.max(160, Math.round(bar.top - 24))}px`);
});
for (const el of [document.documentElement, $('bar'), $('proof')]) layout.observe(el);
for (const b of document.querySelectorAll<HTMLButtonElement>('[data-nav]')) {
  b.onclick = () => {
    setNav(b.dataset.nav === 'pan');
    sync();
  };
}
for (const b of document.querySelectorAll<HTMLButtonElement>('[data-heat]')) {
  b.onclick = () => {
    view.setHeat((b.dataset.heat || null) as HeatKind | null);
    sync();
  };
}
$('bottlenecks').onclick = () => {
  showBottlenecks = !showBottlenecks;
  view.setBottlenecks(showBottlenecks ? { threshold: 0.6, max: 4 } : false);
  sync();
};
$('building').onclick = () => {
  showBuilding = !showBuilding;
  building.group.visible = showBuilding;
  if (!view.playing) view.renderAt(view.sim.time);
  sync();
};
const resSel = $<HTMLSelectElement>('res');
resSel.value = res;
resSel.onchange = () => {
  res = resSel.value;
  applyRes();
  const r = RES[res] ?? Math.min(2, devicePixelRatio || 1);
  toast(`<b>Resolution ${r}×</b>: ${num(container.clientWidth * r)} × ${num(container.clientHeight * r)} pixels. Lower it on slower machines; the simulation is the same either way.`, 4000);
};
const rateSel = $<HTMLSelectElement>('rate');
rateSel.innerHTML = RATES.map((r) => `<option value="${r}"${r === rate ? ' selected' : ''}>${num(r)} orders/h</option>`).join('');
rateSel.onchange = () => {
  rate = Number(rateSel.value);
  makeView(900);
  toast(`<b>Rebuilt at ${num(rate)} orders an hour</b> and run forward 15 minutes. ${rate > 1300 ? 'This is past what the design keeps up with: watch the order time climb and the stations queue.' : 'The design keeps up at this rate.'}`);
};

function follow() {
  const moving = [...view.sim.loads].filter((l) => l.dest?.startsWith('pick') && l.holder && !l.holder.id.startsWith('pick') && !l.holder.id.startsWith('aisle'));
  const pick = moving[Math.floor(Math.random() * moving.length)];
  if (pick) view.select(pick.id);
}
$('follow').onclick = follow;
$('gallery').onclick = () => view.openGallery();

const BROKEN = 'aisle2';
$('break').onclick = () => {
  const f = failures(view.sim);
  const down = !f.isDown(BROKEN);
  f.set(BROKEN, down);
  toast(
    down
      ? '<b>Aisle 2 is down</b> (shown red). Its retrievals are re-issued to aisles that hold the same SKUs, and totes heading home to it go round the loop until it is back.'
      : '<b>Aisle 2 is back.</b> Work flows to it again.',
  );
  sync();
};
$('restart').onclick = () => {
  view.select(null);
  view.seek(0);
  sync();
};

$('link').onclick = async () => {
  const p = view.perspective.position, t = view.controls.target;
  const u = new URL(location.href);
  u.search = '';
  const s = u.searchParams;
  s.set('t', String(Math.round(view.sim.time)));
  s.set('rate', String(rate));
  s.set('cam', [p.x, p.y, p.z, t.x, t.y, t.z].map((v) => v.toFixed(1)).join(','));
  if (!showBuilding) s.set('building', '0');
  if (view.heat) s.set('heat', view.heat);
  if (showBottlenecks) s.set('bottlenecks', '1');
  if (pan) s.set('nav', 'pan');
  if (res !== 'auto') s.set('res', res);
  try {
    await navigator.clipboard.writeText(u.toString());
    toast('<b>Link copied.</b> It opens on this moment, this camera and these settings. The run is deterministic, so whoever opens it sees exactly what you see.');
  } catch {
    toast(`Copy this link: <input value="${u.toString()}" readonly style="width:100%">`);
  }
};

const heroLabel = () => ($('hide-hero').textContent = document.body.classList.contains('hero-off') ? 'What is this?' : 'Hide');
$('hide-hero').onclick = () => {
  document.body.classList.toggle('hero-off');
  heroLabel();
};
heroLabel();

let toastTimer = 0;
function toast(html: string, ms = 7000) {
  const t = $('toast');
  t.innerHTML = html;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (t.hidden = true), ms);
}

function sync() {
  $('play').textContent = view.playing ? 'Pause' : 'Play';
  for (const b of document.querySelectorAll<HTMLButtonElement>('[data-speed]')) b.classList.toggle('on', Number(b.dataset.speed) === view.speed);
  for (const b of document.querySelectorAll<HTMLButtonElement>('[data-view]')) b.classList.toggle('on', b.dataset.view === view.view);
  ($('gallery') as HTMLButtonElement).disabled = !view.picked;
  $('gallery').title = view.picked ? `See ${view.picked.label} on its own: rotate, pan and zoom` : 'Click any equipment, person, vehicle or tote first, then see it on its own: rotate, pan and zoom';
  for (const b of document.querySelectorAll<HTMLButtonElement>('[data-nav]')) b.classList.toggle('on', (b.dataset.nav === 'pan') === pan);
  for (const b of document.querySelectorAll<HTMLButtonElement>('[data-heat]')) b.classList.toggle('on', (b.dataset.heat || null) === view.heat);
  $('bottlenecks').classList.toggle('on', showBottlenecks);
  $('building').classList.toggle('on', showBuilding);
  $('tour').textContent = touring ? 'Stop tour' : 'Tour';
  $('tour').classList.toggle('on', touring);
  const down = [...view.sim.nodes].some((n) => n.id === BROKEN) && failures(view.sim).isDown(BROKEN);
  // The aisle that is down shows red (FlowView.setNodeTint) until it is repaired or the run restarts.
  if ((view.nodeTint(BROKEN) !== null) !== down) view.setNodeTint(BROKEN, down ? '#d64545' : null);
  $('break').textContent = down ? 'Repair aisle 2' : 'Break aisle 2';
  $('break').classList.toggle('on', down);
}

document.addEventListener('keydown', (e) => {
  if ((e.target as HTMLElement).closest('dialog, select, input')) return;
  if (e.ctrlKey || e.metaKey || e.altKey) return; // the browser's own shortcuts
  // With the focus on the 3D view, the view has already taken Space and 1 to 4 itself.
  const taken = e.defaultPrevented;
  const mode = (['orbit', 'plan', 'ride', 'walk'] as const)[Number(e.key) - 1];
  if (mode && !taken) {
    e.preventDefault();
    document.querySelector<HTMLButtonElement>(`[data-view="${mode}"]`)!.click();
    // The walk keys are the view's own, so it needs the focus.
    if (mode === 'walk') container.querySelector('canvas')?.focus({ preventScroll: true });
  } else if (e.key === ' ') {
    if (taken) return sync();
    e.preventDefault();
    $('play').click();
  } else if (e.key === 'Escape') {
    view.select(null);
    stopTour();
  } else if (e.key === 'f') follow();
  else if (e.key === 'p') {
    setNav(!pan);
    sync();
  }
});

// ------------------------------------------------------------------ live proof

let frames = 0;
let fps = 0;
let lastFps = performance.now();
let lastHud = 0;
let simAt = 0;
let wallAt = performance.now();
let achieved = 0;

let lastView: FlowView['view'] = 'orbit';

function onFrame(v: FlowView) {
  // However the view changed (a button, the keys 1 to 4), frame it for this page.
  if (v.view !== lastView) {
    const was = lastView;
    lastView = v.view;
    if (v.view === 'plan') fitPlan();
    else if (v.view === 'orbit' && was === 'walk') v.frameAll();
    sync();
  }
  building.update(v.camera);
  props?.update(v.sim.time);
  skuLabels.update(v.sim, v.camera);
  pallets?.update(v.sim);
  stepTour();
  frames++;
  const now = performance.now();
  if (now - lastFps >= 1000) {
    fps = (frames * 1000) / (now - lastFps);
    achieved = v.sim.time >= simAt ? (v.sim.time - simAt) / ((now - wallAt) / 1000) : 0;
    frames = 0;
    lastFps = now;
    simAt = v.sim.time;
    wallAt = now;
  }
  const sim = v.sim;
  // Orders per hour, sampled each simulated minute, for the sparkline.
  if (sim.time < lastSample) {
    samples = samples.filter(([t]) => t < sim.time);
    lastSample = samples.at(-1)?.[0] ?? -Infinity;
  }
  if (sim.time - lastSample >= 60) {
    lastSample = sim.time;
    samples.push([sim.time, sim.metrics.ratePerHour('orders.completed', sim.time, 900)]);
    if (samples.length > 120) samples.shift();
  }
  if (now - lastHud < 250) return;
  lastHud = now;
  let moving = 0;
  for (const l of sim.loads) if (l.holder && !l.holder.id.startsWith('aisle')) moving++;
  const ordersPerHour = sim.metrics.ratePerHour('orders.completed', sim.time, 900);
  const cells: [string, string][] = [
    ['Loads in the model', num(sim.loadCount)],
    ['Moving now', num(moving)],
    ['Simulated time', clock(sim.time)],
    ['Running at', `${achieved > 0 ? Math.round(achieved) : '–'}× real time`],
    ['Frame rate', `${Math.round(fps)} fps`],
    [`Orders / h (asked ${num(rate)})`, `${num(ordersPerHour)}${sparkline()}`],
    ['Order time', `${(sim.metrics.stat('orders.cycleTime').mean / 60 || 0).toFixed(1)} min`],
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
}

/** The last two hours of orders per hour, against the rate asked (dashed). */
function sparkline(): string {
  if (samples.length < 3) return '';
  const W = 64, H = 18;
  const t0 = samples[0]![0], t1 = samples.at(-1)![0];
  const top = Math.max(rate * 1.3, ...samples.map(([, v]) => v));
  const x = (t: number) => ((t - t0) / Math.max(1, t1 - t0)) * W;
  const y = (v: number) => H - (v / top) * H;
  const d = samples.map(([t, v], i) => `${i ? 'L' : 'M'}${x(t).toFixed(1)},${y(v).toFixed(1)}`).join('');
  return `<svg class="spark" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" aria-hidden="true"><line x1="0" x2="${W}" y1="${y(rate)}" y2="${y(rate)}"/><path d="${d}"/></svg>`;
}

function clock(t: number) {
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = Math.floor(t % 60);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

// ------------------------------------------------------------------ guided tour

type Stop = { cam: [number, number, number, number, number, number]; text: string; hold: number };
const hall = { x: 18, z: inbound.position[2] + 5 };
const out0 = outbound[0]!.position, out1 = outbound[1]!.position;
const STOPS: Stop[] = [
  { cam: [-48, 30, 10, 6, 0, 26], hold: 6, text: 'A fulfilment centre, simulated live in this tab. Every move you see is computed here, one step at a time.' },
  { cam: [-14, 6, 2, 0, 2, 12], hold: 8, text: '<b>Shuttle storage.</b> Eight aisles, a shuttle on each of their 96 rack levels, and two lifts per aisle carrying totes between the levels and the loop.' },
  { cam: [-17, 8, 30, -5, 1, 42], hold: 8, text: '<b>Goods to person.</b> Each order line goes to the station with the least work. The tote comes to the picker, then goes back to its own aisle.' },
  { cam: [hall.x - 22, 20, hall.z - 22, hall.x, 0, hall.z], hold: 8, text: '<b>The case hall.</b> Inbound trucks are unloaded and depalletized, and a tilt-tray sorter sends each case to its outbound lane.' },
  { cam: [out1[0] - 6, 9, out0[2] + 26, out1[0] + 4, 1, out0[2] - 4], hold: 8, text: '<b>Outbound.</b> Palletizers build the pallets, and forklifts carry them to the trucks at the doors.' },
  { cam: [-48, 30, 10, 6, 0, 26], hold: 6, text: 'Same scenario, same seed, same run, on any machine. Copy a link and someone else sees this exact moment.' },
];
let touring = false;
let tourAt = 0;
let tourFrom: number[] = [];
let shownStop = -1;
function tour() {
  if (touring) return stopTour();
  touring = true;
  shownStop = -1;
  tourAt = performance.now();
  tourFrom = [...view.perspective.position.toArray(), ...view.controls.target.toArray()];
  view.select(null);
  document.body.classList.add('hero-off');
  heroLabel();
  if (view.view !== 'orbit') view.setView('orbit');
  if (!view.playing) view.play();
  sync();
}
function stopTour() {
  if (!touring) return;
  touring = false;
  $('toast').hidden = true;
  sync();
}
$('tour').onclick = tour;
container.addEventListener('pointerdown', stopTour);
container.addEventListener('wheel', stopTour, { passive: true });

const MOVE = 3.5; // seconds between stops
function stepTour() {
  if (!touring) return;
  let t = (performance.now() - tourAt) / 1000;
  let from = tourFrom;
  for (let i = 0; i < STOPS.length; i++) {
    const s = STOPS[i]!;
    if (t < MOVE) {
      const k = t / MOVE;
      const e = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
      const c = from.map((v, j) => v + (s.cam[j]! - v) * e);
      view.setCamera({ x: c[0]!, y: c[1]!, z: c[2]! }, { x: c[3]!, y: c[4]!, z: c[5]! });
      return;
    }
    t -= MOVE;
    if (t < s.hold) {
      if (shownStop !== i) {
        shownStop = i;
        toast(s.text, (s.hold + MOVE) * 1000);
        view.setCamera({ x: s.cam[0], y: s.cam[1], z: s.cam[2] }, { x: s.cam[3], y: s.cam[4], z: s.cam[5] });
      }
      return;
    }
    t -= s.hold;
    from = s.cam;
  }
  stopTour();
}
if (q.get('tour') === '1') setTimeout(tour, 1500);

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
      run: async (r, seed) => {
        const s = { ...base, demand: base.demand!.map((d) => ({ ...d, rate: r })) };
        const res = await pool.run(s, { seed, duration: HOURS * 3600 });
        done++;
        workMs += res.ms;
        bar.style.width = `${(done / total) * 100}%`;
        const kpi = (name: string) => res.kpis.find((k) => k.name === name)?.value ?? 0;
        const picks = res.kpis.filter((k) => /^pick\d+ busy$/.test(k.name));
        const lifts = res.kpis.filter((k) => /lift out busy$/.test(k.name));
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
    <p class="note">Simulated, generic equipment. Each point is ${SEEDS.length} seeds × ${HOURS} h from an empty start, so the first minutes count against it. "Keeps up" means at least 95% of the rate asked. Try a rate past the knee in the toolbar to see it in 3D.</p>`;
}
