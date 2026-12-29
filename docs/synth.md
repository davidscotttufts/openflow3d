# Synthetic training data for cameras

`openflow3d/synth` labels what a camera sees in the 3D view, so you can train
detection and segmentation models on simulated scenes. NVIDIA Replicator does
this for Omniverse; this does it in the browser. `renderIdPass` gives boxes and
masks for the current frame; `renderSynthFrame` (below) adds class masks, depth,
visibility and randomised lights, materials, camera and distractors.

<!-- ts-prelude
import type { FlowView } from 'openflow3d/three';
declare const view: FlowView;
-->

```ts
import { renderIdPass, cocoDataset } from 'openflow3d/synth';

const frames = [];
for (const t of [600, 1200, 1800]) {
  await view.seek(t);
  const shot = view.renderer.domElement.toDataURL('image/png'); // the RGB image
  // Leave out width and height: the ID pass then matches the canvas, so the
  // masks line up with the RGB image pixel for pixel.
  const { labels, width, height } = renderIdPass(view);
  frames.push({ file: `frame-${t}.png`, width, height, objects: labels });
}
const coco = cocoDataset(frames); // images, annotations (box, area, RLE mask), categories
```

**Image size.** The ID pass renders at the canvas size unless you give
`width` and `height`. If you want 1280 × 720 labels, size the canvas (or a
screenshot render) to 1280 × 720 as well; otherwise the boxes and masks are in a
different pixel grid from the RGB image.

**How the ID pass works.** `renderIdPass` draws the current frame twice into
an offscreen target:

1. The whole scene in black, so racks, conveyors and people hide what is
   behind them.
2. Every load as a box in its own colour.

Reading the pixels back gives, for each visible load:

- its visible area;
- a box in COCO `[x, y, width, height]`;
- a COCO run-length mask.

Each annotation also carries the load's id, kind and destination. A load
mostly hidden behind a rack keeps only its visible part. Loads smaller than
`minArea` pixels are dropped. `regionsFromIds` takes only `bottomUp` (true or
false) and `minArea` (0 or more); `cocoDataset` needs a different `file` for
each frame. Anything else throws naming it.

**Reproducibility.** The same scenario, seed, time and camera give the same
labels.

**Test.** In Chrome 159 on an Apple M5 (17 December 2026), on the
goods-to-person example at 15 minutes, framed with `view.frameAll()` at
2560 × 1440 pixels, 286 of 326 loads were visible. The rest were behind the
racks. Two passes gave identical labels.

**WebGL only.** On a WebGPU view (`createFlowView`) `renderIdPass` throws an
error saying so: three's WebGPU renderer can't read pixels back in one go.

The mask and COCO helpers (`regionsFromIds`, `cocoDataset`, `idColour`) don't
need WebGL and run in Node.

## Full training frames: masks, classes, depth, visibility, randomisation

`renderSynthFrame(view, options)` makes one complete training frame from a
WebGL view, the size of its canvas:

- **the picture** (`rgb`, RGBA, top row first), drawn from the frame's camera;
- **instance masks** from the ID pass, one per visible load, in COCO's
  compressed run-length form (the strings pycocotools reads and writes);
- **a semantic class mask** (`semantic`): 0 is background, then the classes
  from 1, in the order of `classes`;
- **a depth image** (`depth` in metres as 32-bit floats, `depth16` as 16-bit
  samples for a PNG);
- **visibility** of every object: the share of its pixels in the image that
  nothing hides;
- **metadata**: every randomised value, the camera (position, rotation, field
  of view, pinhole intrinsics), the depth scale and the class list, so the frame
  can be made again exactly.

```ts
import { renderSynthFrame, synthFrameFiles, cocoDataset, compressCoco, type RandomiseSpec } from 'openflow3d/synth';

const spec: RandomiseSpec = {
  lights: { count: [1, 3], kelvin: [3000, 6500], existing: [0.5, 1.2] },
  materials: { loads: { hue: 15 }, equipment: { roughness: 0.25 } },
  camera: {
    volume: { min: { x: -4, y: 4, z: 12 }, max: { x: 4, y: 9, z: 18 } },
    target: { min: { x: -2, y: 0.5, z: 0 }, max: { x: 2, y: 1.2, z: 3 } },
    roll: 4,
    fov: [40, 60],
  },
  distractors: { count: [1, 4], volume: { min: { x: -4, y: 0.3, z: 6 }, max: { x: 4, y: 0.5, z: 9 } } },
};
const frames = [];
for (let i = 0; i < 4; i++) {
  const f = renderSynthFrame(view, { time: 600 + 120 * i, seed: 7, frame: i, randomise: spec, classes: ['tote'], minVisibility: 0.25 });
  const files = synthFrameFiles(f); // frame-00000i.png, .semantic.png, .depth.png, .json
  frames.push({ file: `frame-${String(i).padStart(6, '0')}.png`, width: f.width, height: f.height, objects: f.objects });
}
const coco = compressCoco(cocoDataset(frames)); // masks as compressed RLE, visibility in each annotation's attributes
```

`examples/synth/write-dataset.mjs` writes such a dataset to a folder: it
serves `examples/browser/synth.html` on 127.0.0.1, opens it in headless Chrome
and writes the frames the page posts back, plus `coco.json`. Run it with
`npm run build && node examples/synth/write-dataset.mjs out --frames 4`, or add
`--no-launch` to open the page in a browser yourself.

**Same seed, same frame.** The same scenario, time, seed, frame number and
canvas size give the same frame: the same picture bytes and the same metadata.
Each part (lights, materials, camera, distractors) draws from its own stream
mixed from the seed and frame number, so widening the distractor range leaves
the camera and lights of every frame as they were. To make a frame again from
its written metadata, pass it back:
`renderSynthFrame(view, { time: meta.time, params: meta.randomisation })`.
Byte-identical pictures also need the same browser and GPU, as for any WebGL
rendering; the labels, masks and metadata only need the same inputs.

### What is randomised

Leave a group out and that part of the scene stays as it is. Each range is
`[min, max]`; jitter values are drawn between −x and +x.

| Group | Fields (defaults) | Written in `metadata.randomisation` |
|---|---|---|
| `lights` | `count` [1, 3], `intensity` [0.5, 2.5], `kelvin` [2700, 6500], `elevation` [20, 80] degrees, `azimuth` [0, 360], `existing` [1, 1] (a factor on the view's own lights) | each added directional light's direction, intensity, colour temperature and its RGB; the factor |
| `materials` | `loads`, `equipment`: `hue` 10 degrees, `saturation` 0.1, `lightness` 0.1, `roughness` 0.2 | the jitter of every material, in scene order |
| `camera` | `volume` (where the camera may be), `target` (the point it looks at is drawn in this box), `roll` 0 degrees, `fov` (default: the view's) | position, target, roll, field of view |
| `distractors` | `count` (required), `volume`, `size` [0.2, 1] metres, `shapes` box, cylinder, sphere | shape, position, size, turn, colour, roughness of each |

Distractors are unlabelled: like racks and conveyors they hide what is behind
them, and they are background in the masks. Added lights cast no shadows.
`randomiseFrame(spec, seed, frame, counts)` gives the values without
rendering, and `applyRandomisation(view, params)` sets them on a view and
returns a function that puts the view back. `renderSynthFrame` puts everything
back itself (camera, lights, materials, the scene) once the frame is drawn.

### The files

`synthFrameFiles(frame, { name })` gives each frame's files as bytes, encoded
with Node's zlib (no package needed; in a browser pass `deflate`, a
zlib-format compressor that gives the bytes at once). A browser's own
compressor, `CompressionStream('deflate')`, answers with a promise: use
`await synthFrameFilesAsync(frame, { name })` (and `encodePngAsync` for one
image), which uses it when there is one, or takes a `deflate` that returns a
promise. The same compressor gives the same bytes; another gives other bytes
of the same picture:

| File | Content |
|---|---|
| `<name>.png` | the picture, 8-bit RGB |
| `<name>.semantic.png` | 8-bit grey: 0 background, then the class numbers (16-bit above 254 classes) |
| `<name>.depth.png` | 16-bit grey: depth = sample × `depth.scale` metres; 0 = nothing drawn there (sky) |
| `<name>.json` | the metadata, with the three file names |

**Depth** is planar depth: the distance along the camera's line of sight (the
z of a point in camera space), not the distance from the camera, so a wall
facing the camera has one depth across it. The GPU writes whole millimetres;
the PNG stores them at `depthScale` metres a step, 0.001 by default (up to
65.535 m). Farther pixels are written as 65,535 and counted in
`metadata.depth.clipped`; for a long hall use, say, `depthScale: 0.002` (up to
131 m in 2 mm steps). In Python: `cv2.imread(path, cv2.IMREAD_UNCHANGED) * scale`.
With the intrinsics in `metadata.camera.intrinsics` (`fx`, `fy`, `cx`, `cy`,
pixels, image y down) each pixel becomes a 3D point.

**Visibility.** For each labelled load, `visibility` is its visible pixels over
the pixels its box would cover in the image with nothing in front, and
`inFrame` the share of its projected box inside the image (below 1 when the
image edge cuts it). `minVisibility` (0 to 1, default 0, so nothing is dropped)
leaves out objects mostly hidden; they are listed in
`metadata.filters.dropped` and are not in the class mask.

**Classes.** Give `classes` so the numbers mean the same thing in every frame;
without it a frame numbers its own categories in name order, and the list is in
`metadata.semantic.classes`. Only labelled loads have classes; equipment is
background.

**Test.** In headless Chrome (SwiftShader WebGL) on the goods-to-person
example at 480 × 300 pixels (21 December 2026, four frames), the depth of
floor pixels 7 to 18 m away matched the floor plane worked out from the written
camera and intrinsics to within 0.1 per cent (1 cm), the class mask had exactly
the pixels of the instance masks, and drawing frame 0 twice gave the same
picture and metadata. `npm run demo` builds the page as `site/synth.html`,
which shows each frame's picture, classes and depth side by side.

### Helpers that run in Node

```ts run
import { rleFromMask, maskFromRle, rleArea, rleCompress, rleDecompress, encodePng, quantiseDepth, randomiseFrame } from 'openflow3d/synth';

// A 3 × 2 mask (top row first): COCO compressed RLE and back.
const mask = Uint8Array.from([0, 1, 1, 0, 1, 0]);
const rle = rleFromMask(mask, 3, 2);
console.log(rle.counts, rleArea(rle), [...maskFromRle(rle)].join(''));
console.log(rleCompress([5, 2, 2, 2, 9]), rleDecompress('52207'));

// Depth in metres as a 16-bit PNG, in millimetres.
const { data, clipped } = quantiseDepth(Float32Array.from([0, 1.25, 9, 70]), 0.001);
const png = encodePng({ width: 4, height: 1, channels: 1, bitDepth: 16, data });
console.log([...data], clipped, png.length, 'bytes');

// The randomised values of frame 3 of a run with seed 42.
const p = randomiseFrame({ lights: { count: [1, 2] }, camera: { volume: { min: { x: 0, y: 4, z: 10 }, max: { x: 4, y: 6, z: 14 } }, target: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } }, fov: [40, 60] } }, 42, 3);
console.log(p.lights?.added.length, p.camera?.position.map((v) => v.toFixed(2)), p.camera?.fov?.toFixed(1));
```

`rleFromMask`, `maskFromRle`, `rleArea`, `rleCompress`, `rleDecompress`,
`encodePng`, `quantiseDepth`, `randomiseFrame`, `colourTemperature` and
`compressCoco` don't need WebGL. Options and spec fields are checked: an
unknown name, a range with min above max, a value out of its bounds or a
replayed `params` that does not fit the view (another scene) throws, naming
it.
