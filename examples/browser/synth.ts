// Synthetic camera data from the goods-to-person example: a few frames with
// randomised lights, materials, camera and distractor boxes, each shown as its
// picture, its semantic classes and its depth. With ?post=<n>, the page renders
// n frames and posts them to the page's server (examples/synth/write-dataset.mjs
// writes them out as a dataset).
import { Box3, Vector3 } from 'three';
import { Timeline } from '../../src/core/index.js';
import { FlowView } from '../../src/three/index.js';
import { type RandomiseSpec, type SynthFrame, renderSynthFrame } from '../../src/synth/index.js';
import { goodsToPerson } from '../scenarios/goods-to-person.js';

const q = new URLSearchParams(location.search);
const post = Number(q.get('post') ?? 0);
const count = post || 3;
const seed = Number(q.get('seed') ?? 7);
const container = document.getElementById('view')!;
const timeline = new Timeline((sim) => goodsToPerson(sim, { stations: 3 }), { seed: 7 });
const view = new FlowView({ container, source: timeline, autoplay: false, quality: 'high', lighting: 'daylight' });
view.renderer.setPixelRatio(1);
view.renderer.setSize(480, 300, false);

// The camera stays in a box in front of the layout, above the floor, and looks into the middle of it.
const box = new Box3().setFromObject(view.equipment);
const c = box.getCenter(new Vector3());
const s = box.getSize(new Vector3());
const spec: RandomiseSpec = {
  lights: { count: [1, 3], intensity: [0.6, 2], kelvin: [3000, 6500], existing: [0.5, 1.2] },
  materials: { loads: { hue: 15, lightness: 0.08 }, equipment: { hue: 8, roughness: 0.25 } },
  camera: {
    volume: { min: { x: c.x - s.x * 0.3, y: 4, z: box.max.z + 3 }, max: { x: c.x + s.x * 0.3, y: 9, z: box.max.z + 8 } },
    target: { min: { x: c.x - 3, y: 0.5, z: c.z - 1 }, max: { x: c.x + 3, y: 1.2, z: c.z + 2 } },
    roll: 4,
    fov: [40, 60],
  },
  // Unlabelled boxes, cylinders and balls on the floor between the camera and the stations.
  distractors: { count: [2, 5], volume: { min: { x: c.x - 4, y: 0.3, z: box.max.z + 1 }, max: { x: c.x + 4, y: 0.5, z: box.max.z + 3 } }, size: [0.4, 0.9] },
};
const classes = ['tote'];

/** Draw a frame's picture, classes and depth into three small canvases. */
function show(f: SynthFrame, i: number) {
  const host = document.getElementById('frames')!;
  const label = document.createElement('div');
  const vis = f.objects.map((o) => o.visibility);
  label.textContent = `Frame ${i}: ${f.objects.length} totes labelled (${f.metadata.filters.dropped.length} dropped as mostly hidden), ${f.metadata.randomisation.lights?.added.length ?? 0} added lights, fov ${f.metadata.camera.fov?.toFixed(1)}°, mean visibility ${(vis.reduce((a, b) => a + b, 0) / (vis.length || 1)).toFixed(2)}`;
  host.append(label);
  const paint = (fill: (px: Uint8ClampedArray, k: number) => void) => {
    const cv = document.createElement('canvas');
    cv.width = f.width;
    cv.height = f.height;
    const img = new ImageData(f.width, f.height);
    for (let k = 0; k < f.width * f.height; k++) fill(img.data, k);
    cv.getContext('2d')!.putImageData(img, 0, 0);
    host.append(cv);
  };
  paint((px, k) => px.set(f.rgb!.subarray(k * 4, k * 4 + 4), k * 4));
  paint((px, k) => px.set(f.semantic[k] ? [240, 160, 40, 255] : [30, 36, 48, 255], k * 4));
  const far = Math.max(...f.depth.filter((d) => d > 0).slice(0, 100000), 1);
  paint((px, k) => {
    const d = f.depth[k]!;
    const g = d > 0 ? Math.round(255 * (1 - d / far)) : 0;
    px.set([g, g, g, 255], k * 4);
  });
}

const b64 = (a: ArrayBufferView) => {
  const u = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
};

const out = document.getElementById('out')!;
const lines: string[] = [];
for (let i = 0; i < count; i++) {
  const f = renderSynthFrame(view, { time: 600 + 120 * i, seed, frame: i, randomise: spec, classes, minVisibility: 0.25, depthScale: 0.002 });
  if (!post) show(f, i);
  else {
    const body = JSON.stringify({ width: f.width, height: f.height, rgb: b64(f.rgb!), semantic: b64(f.semantic), depth16: b64(f.depth16), objects: f.objects, metadata: f.metadata });
    const res = await fetch('frame', { method: 'POST', headers: { 'content-type': 'application/json' }, body });
    if (!res.ok) throw new Error(`the server refused frame ${i}: ${res.status}`);
  }
  lines.push(`frame ${i}: ${f.objects.length} objects, depth at the centre ${f.depth[(f.height >> 1) * f.width + (f.width >> 1)]!.toFixed(3)} m`);
}
// Same seed and frame: the same frame again.
const again = renderSynthFrame(view, { time: 600, seed, frame: 0, randomise: spec, classes, minVisibility: 0.25, depthScale: 0.002 });
const first = renderSynthFrame(view, { time: 600, seed, frame: 0, randomise: spec, classes, minVisibility: 0.25, depthScale: 0.002 });
lines.push(`repeat of frame 0 identical: ${b64(again.rgb!) === b64(first.rgb!) && JSON.stringify(again.metadata) === JSON.stringify(first.metadata)}`);
out.textContent = lines.join('\n');
if (post) await fetch('done', { method: 'POST', body: out.textContent });
(globalThis as unknown as { view: FlowView }).view = view;
