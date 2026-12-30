// What really happened on the floor (openflow3d/tracks, /areas, /layers;
// experimental): the invented warehouse of examples/tracks/warehouse.ts drawn
// as paths and a time grid over a chosen window, replayed with a player clock,
// with areas, a layer bar and a measuring tool; the dock doors watched by a
// building rule (openflow3d/building), their markers following the replay.
// `npm run demo` builds it into site/floor.html.
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { TracksPlayer, trackGrid, trackIssues, trackMovement, trackPaths, type TagKind } from '../../src/tracks/index.js';
import { TracksLayer, attachTracks } from '../../src/tracks/three.js';
import { timeInAreas, type AreasFile } from '../../src/areas/index.js';
import { AreasLayer } from '../../src/areas/three.js';
import { LayerSet, layerBar, measureTool } from '../../src/layers/index.js';
import { type BuildingAlert, type BuildingFile, BuildingRules } from '../../src/building/index.js';
import { SensorMarkers } from '../../src/building/three.js';
import { AISLES, DOCK_X, warehouseTracks } from '../tracks/warehouse.js';

const rec = warehouseTracks();
const tags = Object.keys(rec.points).sort();
const areas: AreasFile = {
  areas: 1,
  list: [
    { id: 'aisles', name: 'Aisles', polygon: [[3.5, 2], [36.5, 2], [36.5, 26], [3.5, 26]], color: '#3a4252' },
    { id: 'desk', name: 'Picking desk', polygon: [[0, 9], [3.5, 9], [3.5, 19], [0, 19]], color: '#3a4252' },
    { id: 'dock', name: 'Dock', polygon: [[36.5, 0], [40, 0], [40, 30], [36.5, 30]], color: '#3a4252' },
  ],
};

// A plain three.js scene: floor, racks, lights, orbit controls.
const box = document.getElementById('view')!;
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(2, devicePixelRatio));
box.prepend(renderer.domElement);
const scene = new THREE.Scene();
scene.background = new THREE.Color(0xeef1f4);
scene.add(new THREE.HemisphereLight(0xffffff, 0x8899aa, 2));
const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 500);
camera.position.set(20, 38, 52);
const controls = new OrbitControls(camera, renderer.domElement);
controls.target.set(20, 0, 14);
controls.update();
const resize = () => {
  renderer.setSize(box.clientWidth, box.clientHeight);
  camera.aspect = box.clientWidth / Math.max(1, box.clientHeight);
  camera.updateProjectionMatrix();
};
addEventListener('resize', resize);
resize();

const floor = new THREE.Mesh(new THREE.PlaneGeometry(44, 34), new THREE.MeshBasicMaterial({ color: 0xf7f8fa }));
floor.rotation.x = -Math.PI / 2;
floor.position.set(20, -0.01, 15);
scene.add(floor);
const racks = new THREE.Group();
const rackMat = new THREE.MeshLambertMaterial({ color: 0x9aa7b8 });
// Racks between the aisles (aisles at x = 5, 10, …, 35), from z = 3 to 25.
for (let i = 0; i < AISLES.length - 1; i++) {
  const r = new THREE.Mesh(new THREE.BoxGeometry(3, 2.4, 22), rackMat);
  r.position.set((AISLES[i]! + AISLES[i + 1]!) / 2, 1.2, 14);
  racks.add(r);
}
const dockEdge = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.2, 30), new THREE.MeshLambertMaterial({ color: 0x5c6b80 }));
dockEdge.position.set(DOCK_X + 1.2, 0.1, 15);
racks.add(dockEdge);
scene.add(racks);

const tracksLayer = new TracksLayer({ y: 0.05 });
const gridGroup = new THREE.Group();
const pathGroup = new THREE.Group();
const markerGroup = new THREE.Group();
// Separate layers for paths, grid and markers: three TracksLayers, one job each.
const pathsLayer = new TracksLayer({ y: 0.06 });
const gridLayer = new TracksLayer({ y: 0.02 });
pathGroup.add(pathsLayer.group);
gridGroup.add(gridLayer.group);
markerGroup.add(tracksLayer.group);
const areasLayer = new AreasLayer(areas, { opacity: 0.12 });
scene.add(gridGroup, areasLayer.group, pathGroup, markerGroup);

// The dock doors (z = 6, 12, 18, 24 on the dock edge) and the hall's heating, as a
// building file with one rule per door; an invented half hour of door states.
const DOORS = [6, 12, 18, 24];
const building: BuildingFile = {
  building: 1,
  name: 'Invented warehouse',
  sensors: {
    ...Object.fromEntries(DOORS.map((z, i) => [`door${i + 1}`, { kind: 'door', name: `Dock door ${i + 1}`, states: ['open', 'closed'], position: [DOCK_X + 1.8, 0.3, z] as [number, number, number] }])),
    heat: { kind: 'heating', name: 'Hall heating', states: ['on', 'off'] },
  },
  rules: DOORS.map((_, i) => ({
    id: `door${i + 1}-open`,
    name: `Dock door ${i + 1} open while heating`,
    when: { all: [{ for: 600, when: { sensor: `door${i + 1}`, is: 'open' } }, { sensor: 'heat', is: 'on' }] },
    alert: { level: 'warning' as const, text: `Dock door ${i + 1} open over 10 minutes with the heating on` },
    wasteKW: 18, // an assumption for this page
  })),
};
const doorLog: Record<string, [number, 'open' | 'closed'][]> = {
  door1: [[0, 'closed'], [200, 'open'], [520, 'closed']],
  door2: [[0, 'closed'], [90, 'open'], [1380, 'closed']],
  door3: [[0, 'closed'], [700, 'open'], [980, 'closed'], [1100, 'open']],
  door4: [[0, 'closed']],
};
const buildingRules = new BuildingRules(building, { carbon: 200, price: 0.25 }); // invented grid figures
buildingRules.reading('heat', 0, 'on');
for (const [t, door, state] of Object.entries(doorLog).flatMap(([d, log]) => log.map(([t, v]) => [t, d, v] as const)).sort((a, b) => a[0] - b[0])) buildingRules.reading(door, t, state);
buildingRules.advance(1800);
const alerts: BuildingAlert[] = [...buildingRules.pastAlerts(), ...buildingRules.activeAlerts()];
const sensorMarkers = new SensorMarkers(building);
for (const c of sensorMarkers.group.children) c.scale.setScalar(2.4);
scene.add(sensorMarkers.group);
let shownAt = '';
function showDoors(t: number): void {
  const states = Object.entries(doorLog).map(([d, log]) => [d, log.filter(([at]) => at <= t).at(-1)![1]] as const);
  const standing = alerts.filter((a) => a.from <= t && t < (a.to ?? Infinity)).map((a) => a.rule.replace(/-open$/, ''));
  const key = `${states.map(([, s]) => s).join()}|${standing.join()}`;
  if (key === shownAt) return;
  shownAt = key;
  for (const [d, s] of states) sensorMarkers.setValue(d, s);
  sensorMarkers.setAlerts(Object.fromEntries(standing.map((d) => [d, 'warning' as const])));
}
showDoors(1800);

const layers = new LayerSet()
  .add('racks', 'Racks', racks)
  .add('areas', 'Areas', areasLayer.group)
  .add('grid', 'Time grid', gridGroup)
  .add('paths', 'Paths', pathGroup)
  .add('markers', 'People and forklifts', markerGroup)
  .add('sensors', 'Dock doors', sensorMarkers.group);
layerBar(document.getElementById('layers')!, layers);

// Legend: each tag's colour.
document.getElementById('legend')!.innerHTML = tags
  .map((t) => `<span style="background:${tracksLayer.colorOf(t, tags, rec.tagMap)}"></span>${rec.tagMap!.tags[t]!.name ?? t}`)
  .join(' &nbsp; ');

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const kindSel = $<HTMLSelectElement>('kind');
const gridSel = $<HTMLSelectElement>('grid');
const fromIn = $<HTMLInputElement>('from');
const toIn = $<HTMLInputElement>('to');
const mmss = (s: number) => {
  const r = Math.round(s);
  return `${Math.floor(r / 60)}:${String(r % 60).padStart(2, '0')}`;
};

function redraw(): void {
  let from = Number(fromIn.value);
  let to = Number(toIn.value);
  if (to < from) [from, to] = [to, from];
  const kind = (kindSel.value || undefined) as TagKind | undefined;
  $('window').textContent = `Window ${mmss(from)} to ${mmss(to)}`;
  const f = { from, to, ...(kind && { kind }) };
  pathsLayer.setPaths(trackPaths(rec, f), rec.tagMap);
  gridLayer.setGrid(gridSel.value ? trackGrid(rec, { ...f, cell: 1, dwell: gridSel.value === 'dwell', bounds: { x0: 0, z0: 0, x1: 39.99, z1: 29.99 } }) : null);
  const rows = trackMovement(rec, f)
    .map((m) => `<tr><td>${rec.tagMap!.tags[m.tag]!.name ?? m.tag}</td><td>${m.metres.toFixed(0)}</td><td>${(m.moving / 60).toFixed(1)}</td><td>${(m.still / 60).toFixed(1)}</td><td>${(m.movingShare * 100).toFixed(0)}%</td></tr>`)
    .join('');
  $('movement').innerHTML = `<thead><tr><th>Who</th><th>Metres</th><th>Moving min</th><th>Still min</th><th>Moving</th></tr></thead><tbody>${rows}</tbody>`;
  const inAreas = timeInAreas(rec, areas, f);
  $('areas').innerHTML = `<thead><tr><th>Area</th><th>Tag-minutes</th><th>Entries</th></tr></thead><tbody>${inAreas
    .map((a) => `<tr><td>${areas.list.find((x) => x.id === a.area)!.name}</td><td>${(a.seconds / 60).toFixed(1)}</td><td>${a.entries}</td></tr>`)
    .join('')}</tbody>`;
  // The area with the most time is shaded darkest.
  const top = Math.max(1, ...inAreas.map((a) => a.seconds));
  for (const a of inAreas) areasLayer.setColor(a.area, `hsl(212 60% ${Math.round(85 - (a.seconds / top) * 40)}%)`);
}
for (const el of [kindSel, gridSel, fromIn, toIn]) el.addEventListener('input', redraw);
redraw();

const issues = trackIssues(rec);
$('issues').textContent = issues.length ? `${issues.length} found: ${issues.slice(0, 3).map((i) => i.text).join('; ')}` : 'No gaps, jumps or silent tags: every tag reported at least every 10 s and never moved faster than it can.';

const mins = (s: number) => mmss(s);
$('alerts').innerHTML = alerts
  .map((a) => `<li>${a.text}: from ${mins(a.from)} ${a.to === undefined ? 'and still standing at the end' : `to ${mins(a.to)}`}, ${(a.seconds / 60).toFixed(0)} min; about ${a.kWh!.toFixed(1)} kWh, ${a.kgCO2!.toFixed(1)} kg CO₂ (an assumed 18 kW lost through the door)</li>`)
  .join('');

// Replay: a player clock drives the markers.
const player = new TracksPlayer(rec);
const frameFns: (() => void)[] = [];
const viewLike = {
  on: (_e: 'frame', fn: () => void) => {
    frameFns.push(fn);
    return () => void frameFns.splice(frameFns.indexOf(fn), 1);
  },
  get time() {
    return player.time;
  },
  camera,
  controls,
  setCamera: (p: { x: number; y: number; z: number }, q: { x: number; y: number; z: number }) => {
    camera.position.set(p.x, p.y, p.z);
    controls.target.set(q.x, q.y, q.z);
    controls.update();
  },
};
const replay = attachTracks(viewLike, tracksLayer, rec, { clock: player });
const followSel = $<HTMLSelectElement>('follow');
for (const t of tags) followSel.append(new Option(rec.tagMap!.tags[t]!.name ?? t, t));
followSel.addEventListener('input', () => replay.follow(followSel.value || null));
const playBtn = $<HTMLButtonElement>('play');
playBtn.addEventListener('click', () => {
  if (player.playing) player.pause();
  else player.play(Number($<HTMLSelectElement>('speed').value));
});
$<HTMLSelectElement>('speed').addEventListener('input', (e) => {
  if (player.playing) player.play(Number((e.target as HTMLSelectElement).value));
});

// Measuring.
const out = $('measure-out');
let stopMeasure: (() => void) | null = null;
$<HTMLButtonElement>('measure').addEventListener('click', (e) => {
  const b = e.currentTarget as HTMLButtonElement;
  const on = !stopMeasure;
  b.setAttribute('aria-pressed', String(on));
  out.hidden = !on;
  controls.enabled = !on;
  if (on) {
    out.textContent = 'Click two points on the floor';
    stopMeasure = measureTool(renderer.domElement, camera, (m, first) => {
      out.textContent = m ? `${m.floor.toFixed(2)} m on the floor` : first ? 'Now the second point' : 'Click two points on the floor';
    });
  } else {
    stopMeasure!();
    stopMeasure = null;
  }
});

renderer.setAnimationLoop(() => {
  for (const fn of frameFns) fn();
  playBtn.textContent = player.playing ? 'Pause' : 'Replay';
  $('clock').textContent = mmss(player.time - player.from);
  showDoors(player.time);
  renderer.render(scene, camera);
});
