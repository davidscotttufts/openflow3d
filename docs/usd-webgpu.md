# OpenUSD export and WebGPU

## Export to OpenUSD (USDZ)

```ts
import { exportUSDZ } from 'openflow3d/three';

const bytes = await exportUSDZ(view.scene, { exclude: /^heat/ });
const url = URL.createObjectURL(new Blob([bytes], { type: 'model/vnd.usdz+zip' }));
```

The scene as it is at that moment (layout, equipment, loads in place) as a USDZ
file for NVIDIA Omniverse, Apple Quick Look and Reality Composer, Blender,
Houdini and other OpenUSD tools. It's a snapshot; for motion, see
[Animated export](#animated-export-time-sampled) below.

- Instanced meshes (loads, rollers, rack uprights) are written as one placed copy
  per instance, sharing geometry, so files stay small: the 5-station
  goods-to-person example is about 3.4 MB.
- Per-instance colours become materials, multiplied with the colour of the mesh's own
  material as on screen; basic materials become PBR.
- Skinned meshes (the bundled people and robots) are written in the pose they
  show at that moment, with the bone transforms applied to their vertices.
- Hidden objects are left out; `exclude` drops more by name (a `/g` or `/y`
  regex works too), and `maxInstances` caps very large instanced meshes (a
  whole number >= 0, default 20,000; a console warning names each mesh that
  was cut short). Bad options throw a `RangeError` or `TypeError`, and so
  does a root that isn't a three.js object. A misspelt option (`exlude`)
  gets a console warning with the likely one.
- A mesh with a NaN or infinite vertex, position, rotation, scale or instance
  placement would make an invalid file, so it is a `RangeError` naming the mesh
  (or, for an unnamed one, its nearest named parent), with the vertex or
  instance index. Fix the geometry, or leave the mesh out with `exclude`.
  Meshes with empty geometry (no vertices) have nothing to draw and are skipped.
- Output passes Apple's `usdchecker`: the test suite exports the bundled robot
  mid-animation and runs `usdchecker` on it where it is installed, and
  everywhere checks the package structurally (stored 64-byte-aligned zip
  entries, valid unique prim names, resolving paths and references, consistent
  finite mesh data).

`flattenForExport(scene)` gives the same flattened scene as plain three.js
meshes, for any other exporter (GLTFExporter, for example).

## Animated export (time-sampled)

```ts run
import { estimateAnimatedUSD, exportAnimatedUSD, exportAnimatedUSDZ } from 'openflow3d/usd';

// A 12 m conveyor to one station and out (an invented example).
const scenario = {
  version: 1 as const,
  name: 'One station',
  seed: 1,
  nodes: [
    { type: 'source' as const, id: 'in', output: 'belt', rate: 600 },
    { type: 'track' as const, id: 'belt', path: { start: [0, 0.8, 0] as [number, number, number], segments: [{ to: [12, 0.8, 0] as [number, number, number] }] }, speed: 0.8, exits: ['pack'] },
    { type: 'station' as const, id: 'pack', position: [13, 0.8, 0] as [number, number, number], processTime: 6, output: 'out' },
    { type: 'sink' as const, id: 'out' },
  ],
};

// 60 to 90 s of simulation at 30 frames a second: frame k is t = 60 + k / 30.
const opts = { start: 60, end: 90, fps: 30 };
const size = estimateAnimatedUSD(scenario, opts);
console.log(`about ${(size.bytes / 1024).toFixed(0)} KiB, ${size.frames} frames`);

const film = exportAnimatedUSD(scenario, opts); // { usda, bytes, frames, loads, moving, still, ... }
const usdz = exportAnimatedUSDZ(scenario, opts); // the same stage packed as .usdz
console.log(film.frames, film.loads, usdz.length > 0);
```

`openflow3d/usd` writes a whole stretch of a run as one OpenUSD stage that
plays in a USD viewer: the layout once, and every load and moving part of
equipment as a prim whose `xformOp:translate`, `xformOp:orient` (`quatd`) and
`xformOp:scale` have time samples. It runs in Node as well as in a page; it
needs three.js, but no `FlowView` and no GPU. From the command line:

```sh
openflow3d usd examples/scenarios/distribution-centre.json --animate -o film.usdz --start 240 --end 300 --fps 30
openflow3d usd examples/scenarios/distribution-centre.json --animate --estimate --end 3600   # size only, writes nothing
```

**Frame-exact.** Time code k is simulation time `start + k / fps`. The stage
says so: `timeCodesPerSecond` and `framesPerSecond` are the `fps`,
`startTimeCode` is 0, `endTimeCode` the last frame, and `customLayerData`
holds `simulationStart` and `simulationEnd` in seconds. Each frame is taken
with the code the 3D view draws with: the timeline seeks to that time
(`Timeline.seek`, as `view.renderAt(t)` does), loads are placed from
`forEachLoad` as the view's load layer places them (`writeMatrix`), and
equipment from the same renderers' `update`. The tests read the file back and
compare it, number for number, with a fresh run at those times. The engine moves
in steps of `dt` (0.02 s by default), so a frame shows the step nearest its time.

**What is in it** (`include`, default all three):

- `layout`: equipment that doesn't move in the exported stretch (conveyors,
  racks, stations, docks), written once without time samples, under
  `/World/Layout`.
- `equipment`: vehicles, aisle shuttles, lifts, sorter trays and trucks, under
  `/World/Equipment/<node id>`. Vehicles, shuttles and lifts are here even
  when they stand still the whole time. With `states: true` (`--state-colors`)
  vehicles, shuttles and lifts are coloured by what they are doing (busy,
  travel, blocked, starved, idle, off, down, the Gantt chart's colours) with a
  `primvars:displayColor` time sample whenever it changes, and carry their
  resource key (`openflow3d:resource`, as in `recordStates`).
- `loads`: one prim per load that is in the system on any frame,
  `/World/Loads/load_<id>`, with its id and kind (`openflow3d:id`,
  `openflow3d:kind`) and its colour. Its `visibility` is `invisible` before the
  first frame it is in the system and from the first frame it is gone.

**Small files.** Every part and load is an Xform with an *instanceable
reference* to a shared shape under `/Prototypes` (a `class`, so the shapes
aren't drawn themselves); one box serves every load. We chose instanceable
references over a `PointInstancer` because each load then is a prim with its own
`xformOp` time samples, visibility and colour, which is what the format asks for
and what viewers and scripts can select and follow. A value is written only on
the frames where it changes (with the frame before the change, so that
interpolation between samples gives the held value back): a parked load costs a
sample or two, not one per frame. As a guide, the invented distribution centre
from 240 to 300 s at 30 fps is about 10 MiB (about 50 loads, a fleet, a sorter
and docks).

**Options.** `fps` (1 to 240, default 30), `start` and `end` in seconds
(default 0 to 60), `include`, `states`, `precision` (decimal places of every
number, 0 to 12, default 6, or `'full'` for exact round-trip values),
`maxBytes` (default 256 MiB), `seed` (a scenario source only), and
`renderers` and `theme` as `FlowView` takes them. A misspelt option is an error
that names the likely one. The source is a scenario object or a `Timeline`
(which is left at the last frame). `estimateAnimatedUSD` runs the same frames
without keeping the text and gives the size, erring high (in tests 6% to 15%
over, most for short or small stages), and whether
it is over `maxBytes`. The export itself counts as it goes and stops with a
`RangeError` once the file would clearly pass `maxBytes` (saying at which frame
and, when it can tell, about how large the whole file would be); the finished
text is then measured exactly. `packUSDZ(files)` is the zip writer (stored,
64-byte aligned, the same bytes for the same files), for adding files of your own.

**What it leaves out.** Shapes are the built-in ones with plain colours
(`displayColor`), not materials or textures, and loads are boxes: models from
`models.json` (and so skinned people from `peopleSlot`) and `colorOf` are not
applied; the built-in people of a crew are written as their parts are drawn. The output is
deterministic: the same scenario and options give the same bytes.

**Playing it in a USD viewer.** Open the `.usdz` or `.usda` in a viewer such as
`usdview` (part of OpenUSD), NVIDIA Omniverse, Blender (File, Import, Universal
Scene Description) or Houdini. The viewer reads the time range and frame rate
from the stage, so its timeline runs from frame 0 to the last frame and plays
in simulation time at 1×; scrub to frame k to see second `start + k / fps`. The
stage is Y-up in metres. Colours are `displayColor`, which `usdview` and
Omniverse show directly; in Blender, use the colour attribute in the material
to see them. Apple Quick Look shows the layout but plays only animation made
with its own tools, so use one of the viewers above for the film.

## WebGPU

```ts
import { createFlowView } from 'openflow3d/three';

const view = await createFlowView({ source: sim, container, backend: 'auto' });
console.log(view.backend); // 'webgpu' or 'webgl'
```

`backend` is `'auto'` (the default), `'webgpu'` or `'webgl'`; anything else
rejects with a `RangeError`. `view.backend` always says what is drawing:

| Browser | `'auto'` | `'webgpu'` | `'webgl'` |
|---|---|---|---|
| WebGPU with a working adapter | three's WebGPURenderer; `backend` is `'webgpu'` | the same | WebGL |
| `navigator.gpu`, but no adapter (no GPU, a blocklisted driver) | warns, then plain WebGL; `backend` is `'webgl'` | three's WebGPURenderer on its own WebGL 2 backend; resolves, no warning, `backend` is `'webgl'` | WebGL |
| No `navigator.gpu` | plain WebGL, no warning | as with no adapter | WebGL |
| The WebGPU renderer throws while starting (a lost device) | warns, then plain WebGL | rejects with an error saying why | WebGL |

So `'webgpu'` means "use three's WebGPU renderer", not "fail without a GPU":
three switches that renderer to WebGL 2 by itself when it gets no adapter.
Check `view.backend === 'webgpu'` if you need a real WebGPU device. A renderer
that failed or was set aside is disposed without leaving an unhandled
rejection behind. So is one whose view options are wrong (`speed: -1`, say):
the promise rejects with the view's error and the renderer is freed.

`createFlowView` loads three's WebGPURenderer on demand from
`three/webgpu`. The view works
the same way on both; scenes with many draw calls gain the most. `new FlowView`
stays on WebGL, and video capture (`window.render(t)`) uses WebGL. The
`studio` and `warehouse` lighting presets have their environment map on both.
On WebGPU the backdrop behind the floor is a slightly darker grey, because three
applies tone mapping to it there. `renderIdPass` (`openflow3d/synth`) and
`seeThrough` (`openflow3d/operations/three`) need WebGL.
`view.dispose()` also frees the WebGPU renderer and removes its canvas.
`three/webgpu` first shipped in three r167, so openflow3d needs three 0.167 or
later. The no-bundler script (`dist/standalone/openflow3d.js`) leaves WebGPU, USDZ and KTX2 textures out to stay small; use the npm package for them.

**Testing.** The tests (`test/webgpu.test.ts`) cover everything that needs no
GPU, with three's WebGPU renderer replaced by a stand-in: backend choice with
and without `navigator.gpu`, three's internal WebGL 2 fallback when there is
no adapter (for both `'auto'` and `'webgpu'`), a renderer that
fails to start, a build without the WebGPU renderer, the quality settings passed
to it, and disposal. CI has no GPU, so drawing on a real WebGPU device is
checked by hand. Last time: 17 December 2026, Chrome 159 on an Apple M5
(Metal), the goods-to-person, distribution-centre and fulfilment-centre
examples against WebGL with the same camera and time. Between 0.01% and 0.16%
of pixels differed by more than 40 of 255 levels, with no console messages,
also with `studio` and `warehouse` lighting and at low quality. The fulfilment
centre, running at 5×, drew at the same frame rate on both (about 75 fps), with
560 draw calls on WebGPU and 1,339 on WebGL.
