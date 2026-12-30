# Photoreal stills and films (path tracing)

`openflow3d/photoreal` renders a simulation with a path tracer: light bounces
round the hall, metal reflects, shadows are soft. Give it a `FlowView` (or any
three.js scene and camera) and a time `t`: you get a still. Give it a frame
rate and a span: you get a film, frame by frame, through the same
deterministic seek that [cinema](cinema.md) and video capture use.

It runs in a browser with WebGL 2. The path tracer is the optional package
[three-gpu-pathtracer](https://github.com/gkjohnson/three-gpu-pathtracer)
(MIT), loaded with `import()` only when a render starts. Nothing of it is in
`openflow3d.js` or any page script.

The module is experimental (v1.x): it may change in a minor release, with a
CHANGELOG note. See [how the API can grow](api.md#experimental).

## Install

```sh
npm install openflow3d three three-gpu-pathtracer@0.0.28 three-mesh-bvh@0.9.18
```

0.0.28 is the version openflow3d is tested with; any version from 0.0.26 up
to (not including) 0.0.29 is accepted. 0.0.29 and later dropped the WebGL 2
path tracer and are WebGPU only, so they are refused with a clear error.
npm also installs xatlas-web (MIT, a peer of the path tracer for UV
unwrapping; openflow3d never loads it).

Without the package a render fails with `PathTracerMissingError`, whose
message says what to install. A version outside the range, or a module
without the classes openflow3d calls, gives `PathTracerVersionError`
(`found`, `tested`, `range`, `missing`). In Node the version is read from the
package's `package.json`; in a page only the classes can be checked. You can
also load the module yourself and pass it: `{ pathTracer: await import('three-gpu-pathtracer') }`.

## A still

<!-- ts-prelude
import type { Timeline } from 'openflow3d';
import { renderPhotoreal } from 'openflow3d/photoreal';
import type { FlowView } from 'openflow3d/three';
declare const container: HTMLElement;
declare const timeline: Timeline;
declare const view: FlowView;
declare const bar: HTMLProgressElement;
declare const img: HTMLImageElement;
declare function upload(index: number, dataUrl: string): Promise<void>;
-->

```ts
import { FlowView } from 'openflow3d/three';
import { renderPhotoreal } from 'openflow3d/photoreal';

const view = new FlowView({ container, source: timeline, autoplay: false });
const still = await renderPhotoreal(view, {
  t: 600, // simulation seconds; leave it out to render the view as it is
  width: 1920,
  height: 1080,
  samples: 512,
  lighting: 'high-bay',
  onProgress: (p) => (bar.value = p.fraction),
});
img.src = still.dataUrl; // a PNG
```

The camera is the view's own, exactly: its world matrix, field of view, near
and far, zoom, view offset and projection matrix, so the image frames the site
as the live view does. The view itself is not changed: the path tracer gets a
copy of the scene and of the camera.

| Option | Default | What it does |
|---|---|---|
| `t` | the view as it is | Simulation time to draw. The source's `renderAt(t)` seeks there (a `FlowView` has it); `seek` replaces it |
| `width`, `height` | the view's shape, longer side 1280 | Image size in pixels, 16 to 8192. The image keeps the view's aspect ratio: give one side and the other follows; give both to choose another shape (the projection is then widened or narrowed, keeping the vertical field of view) |
| `samples` | 256 | Samples per pixel, 1 to 65536. Noise falls as the square root of this |
| `maxBounces` | 5 | Bounces of each light path, 1 to 32 |
| `denoise` | true | The path tracer's edge-preserving denoise pass on the result (WebGL 2 only) |
| `seed` | 1 | Seed of the sampler, 0 to 2³¹ − 1 |
| `timeoutMs` | none | Stop with `PhotorealTimeoutError` (`samples`, `framesDone`) after this long |
| `signal` | none | An `AbortSignal`: abort it to stop with `PhotorealCancelledError` (`framesDone`) |
| `onProgress` | none | `{ phase, frame, frames, t, samples, of, fraction, elapsedMs }` while it works |
| `lighting` | `high-bay` | `high-bay`, `daylight`, `scene`, or `{ preset, intensity, environment, sunElevation, sunAzimuth, spacing }` |
| `exposure` | 1 | Exposure of the tone mapping (ACES filmic) |
| `materials` | `physical` | `physical` maps surfaces (below); `keep` traces the scene's own materials |
| `surfaces` | none | Changes to the surface table, by kind: `{ 'rack-metal': { roughness: 0.3 } }` |
| `classify` | none | `(mesh, material) => kind`: your own choice of surface, or null for openflow3d's |
| `include` | visible meshes, no overlays | `(object) => boolean`: what is traced |
| `seek` | `source.renderAt` | How to draw time t, for example a page's capture contract: `(t) => window.render(t)` |
| `canvas` | a new one | The canvas to draw into |
| `tiles` | from the size | Tiles per side traced per sample (1 to 8). By default enough that a tile has at most about 2 million pixels: 1 up to about 1448 × 1448, 2 at 1920 × 2247, 6 at 8192 × 8192. More keeps the page responsive at large sizes |
| `backend` | `webgl2` | `webgpu` uses the package's WebGPU tracer: see [WebGPU](#webgpu) |
| `pathTracer` | `import('three-gpu-pathtracer')` | The module, if you load it yourself |

The result has `dataUrl`, `canvas`, `width`, `height`, `t`, `samples`, `seed`,
`seeded`, `denoised`, `backend`, `elapsedMs` and `stats` (meshes traced, by
surface kind; instanced and skinned meshes baked; meshes left out).

Every option is checked before anything is drawn, with an error that names
it: `renderPhotoreal: samples must be an integer from 1 to 65536, got 0`.

## A film

```ts
import { renderPhotorealFilm } from 'openflow3d/photoreal';

const film = await renderPhotorealFilm(view, {
  fps: 30,
  start: 120, // simulation seconds
  frames: 90, // or end: 123
  samples: 128,
  sink: async (frame) => upload(frame.index, frame.dataUrl), // awaited before the next frame
});
```

Frame `k` is drawn at simulation time `start + k / fps`, computed from `k`
(never by adding frame times up, which drifts). `speed` runs the simulation
faster than the film (`start + (k / fps) × speed`), and `timeAt(filmSeconds)`
follows a cinema cut instead: `timeAt: filmEdit(script.edit).simTime`. Each
frame seeks the source, copies the scene, samples it to the end and hands the
PNG to `sink`; without a sink the result keeps every image in `images`.
`photorealFrameTimes(options)` gives the times without rendering.

One path tracer serves the whole film. Meshes that did not move between
frames are not copied again, and the lights are placed once, from the first
frame, so they do not move.

A cinema director draws exact times between simulation steps; to use it, pass
its seek: `{ seek: (t) => cinema.renderAt(t) }`. A page built with
`openflow3d build` has the capture contract: `{ seek: (t) => window.render(t) }`.

### From Node, to a video

Path tracing needs a GPU, so Node drives a page with Playwright and the page
sends each frame back. [`examples/capture/photoreal-frames.mjs`](../examples/capture/photoreal-frames.mjs)
does that with the example page (below) and writes `frames/frame-00000.png`
and on. Then ffmpeg makes the video:

```sh
npm run demo
node examples/capture/photoreal-frames.mjs site/photoreal.html frames --start 300 --frames 48 --fps 24 --samples 128 --gpu
ffmpeg -framerate 24 -i frames/frame-%05d.png -c:v libx264 -pix_fmt yuv420p -crf 18 film.mp4
```

Without `--gpu`, Chromium renders WebGL on the CPU (SwiftShader): it works
anywhere, but path tracing is then very slow, so keep the size and samples
small.

## Surfaces

The view's materials are procedural: a colour and two numbers. For path
tracing each one is mapped to a kind of real surface, and the kind sets the
physically based numbers. The table is `PHOTOREAL_SURFACES`; its numbers are
assumptions chosen to look plausible, not measurements of any product.

| Kind | Roughness | Metalness | Other | Used for |
|---|---|---|---|---|
| `rack-metal` | 0.55 | 0.75 | | Rack uprights and rails: rough metal |
| `painted-steel` | 0.42 | 0 | clear coat 0.3 | Beams, conveyor frames, shuttles, lifts, stations, safety yellow |
| `galvanised` | 0.35 | 0.9 | | Rollers, anything clearly metallic |
| `rubber-belt` | 0.9 | 0 | weak specular | Belts |
| `cardboard` | 0.93 | 0 | weak specular | Loads (totes and cartons) |
| `plastic` | 0.45 | 0 | | Tag it yourself |
| `concrete` | 0.85 | 0 | | The floor |
| `asphalt` | 0.95 | 0 | | The dock well and yard |
| `glass` | 0.04 | 0 | transmission 0.95, IOR 1.5 | See-through materials |
| `wood` | 0.8 | 0 | | Tag it yourself |
| `emissive` | 1 | 0 | keeps its glow | Lamps, screens |
| `generic` | the material's own (at least 0.3) | the material's own | | Anything else |

Each surface keeps the scene's colour (set `keepColor: false` and `color` to
change that) and texture. A material is classified in this order
(`classifySurface`):

1. a tag: `material.userData.photoreal = 'wood'` (or on the object or a parent);
2. the object's name: `floor` is concrete, `dock-well` asphalt, the load boxes (`loads`) cardboard;
3. see-through (opacity under 0.6) is glass; glowing is emissive;
4. the view's theme colours (`PHOTOREAL_THEME_SURFACES`): `belt` is rubber,
   `upright` rack metal, `beam`, `frame`, `shuttle`, `lift`, `station` and
   `operator` painted steel (a `frame` colour with metalness 0.5 or more, such as
   rollers, galvanised), `load` cardboard, `floor` concrete;
5. metalness 0.6 or more is galvanised; anything else generic.

Your own models keep their materials' numbers (generic) unless you tag them.

In a page, `traced.update(view.scene).kinds` counts the kinds a view's
meshes became (`TracingScene` is the copy the path tracer sees). Without a
page, the tables and the frame schedule work anywhere:

```ts run
import { PHOTOREAL_SURFACES, PHOTOREAL_THEME_SURFACES, photorealFrameTimes } from 'openflow3d/photoreal';

console.log(PHOTOREAL_THEME_SURFACES.belt, PHOTOREAL_SURFACES['rubber-belt'].roughness); // rubber-belt 0.9
console.log(PHOTOREAL_THEME_SURFACES.upright, PHOTOREAL_SURFACES['rack-metal'].metalness); // rack-metal 0.75

// A film's frame times: frame k at start + k / fps.
const times = photorealFrameTimes({ fps: 4, start: 10, frames: 4 });
console.log(times); // [10, 10.25, 10.5, 10.75]
if (times[3] !== 10 + 3 / 4) throw new Error('frame 3 is not at start + 3 / fps');
```

The path tracer reads plain meshes only, so the copy bakes each instanced mesh
into plain geometry (one mesh per instance colour) and poses each skinned
mesh (people) as it stands at t. Overlays are left out: the heat map, the
selection and hover markers, lines and labels, and anything with
`userData.photoreal = false`.

## Light

| Preset | What it is |
|---|---|
| `high-bay` | An even grid of rectangular ceiling fixtures (2 × 0.6 m, neutral white) over the layout and a margin round it (a fifth of its size, at least 8 m), at most `spacing` apart (6 m), at 10 m or 2 m above the tallest thing, at most 512. Their brightness is set so the floor under the layout gets the same light on average whatever its size (`floorIrradiance`); a soft warm-grey hall all round fills the shadows. With the default exposure the floor reads as light grey concrete |
| `daylight` | A sun at `sunElevation` (50°) and `sunAzimuth` (35°, 0 is +X, 90 is +Z) and a clear sky environment (also the background) over sunlit ground |
| `scene` | The scene's own directional, point, spot and rectangular lights; a hemisphere or ambient light becomes the sky, as the path tracer has neither |

`intensity` scales the fixtures or the sun; `environment` the sky or hall.
The numbers are in `PHOTOREAL_LIGHTING`; they are assumptions to start from.

## Same seed, same image

Path tracing is random: each sample follows random light paths, and the image
is their average. openflow3d makes the randomness repeatable:

- the scene at time t is the same whichever way t was reached (the simulation
  is deterministic and `renderAt(t)` seeks exactly);
- the path tracer runs with stable noise, which starts its random sequence
  from a fixed state, and openflow3d sets that state from `seed`. The same
  seed, t, options and size then give the same samples.

The limits:

- **The same machine, browser and GPU give the same pixels** with WebGL 2:
  on an Apple M5 the same still rendered again, in the same page or the
  first render in a new browser, differed by 0 levels in every pixel, with
  and without denoise, and each frame of a film held still matched the
  still at its time exactly, and so did each frame of a moving film. For
  that, openflow3d makes the path tracer's blue-noise texture under a seeded
  `Math.random`; gives the traced meshes uuids from the mesh they copy and
  the part of it, and the lights uuids in the order they are made (the path
  tracer sorts by uuid); starts every frame's sampler afresh; and builds each
  frame's BVH afresh, as for a still, rather than refitting the last frame's
  (a refit tree traces the same scene slightly differently). Another GPU or driver can
  differ slightly: floating-point results on GPUs are not identical
  everywhere. Differences are within the image's noise.
- **WebGPU** is not seeded (below), but repeats too: three 64-sample stills
  in one page on the M5 were identical, pixel for pixel, and so were a held
  film's frames and the still at their time.
- **Another seed** gives different noise, not a different picture: the
  images agree to within noise, which falls as samples go up.
- **Seeding reaches inside the path tracer.** three-gpu-pathtracer has no seed
  option; openflow3d sets the seed after each of its resets, through parts of
  0.0.28 it checks are there. If a version lacks them, the render still works
  and is still repeatable, but every seed gives the same noise: `seeded` is
  false in the result. A test checks that 0.0.28 has them.
- **Timing never changes the picture**: a frame is done when it has its
  samples, however long that takes.
- **`timeoutMs`** stops the render; it does not hand over a less sampled
  image.

## WebGPU

`backend: 'webgpu'` uses three-gpu-pathtracer's WebGPU tracer
(`three-gpu-pathtracer/webgpu`, with `three/webgpu`). Pass the modules
(`webgpu: { pathTracer, three }`) to use it from a bundled page; otherwise they
are imported by name at run time. On it, the seed is not applied (the result
says `seeded: false`; stable noise still repeats) and there is no denoise pass
(its denoiser downloads its weights from the network).

It was tried once on a real GPU (below, "Tested on real hardware"); the
tests here run without one.
**Manual test (real GPU needed).** On a machine whose Chrome has WebGPU
(`!!navigator.gpu` is true), in a page built with a bundler that has
openflow3d, three, three-gpu-pathtracer@0.0.28 and three-mesh-bvh@0.9.18:

```ts
const webgpu = { pathTracer: await import('three-gpu-pathtracer/webgpu'), three: await import('three/webgpu') };
const still = await renderPhotoreal(view, { backend: 'webgpu', webgpu, samples: 64 });
```

Expect an image like the WebGL 2 one with the same lighting, and
`still.backend` to be `'webgpu'`. Note the time and anything that differs.

**Manual test of the WebGL 2 path (real GPU needed).** Open
`site/photoreal.html`, render a still at 64 samples with each lighting
preset, and a short film; render the same still twice, the first time
straight after the page loads, and compare the PNGs (they should be
identical on one machine); render stills 1100, 1280, 1920 and 4096 wide
(none may come back black); render a film of a few frames with the scene
held still (a tiny `speed`), and one moving: every frame should match the
still at its time; render with `lighting: { preset: 'high-bay', intensity: 0,
environment: 0 }` (black, no error); and with `backend: 'webgpu'` render
8192 × 8192 (an image or a `PhotorealSizeError`, never black).

## Tested on real hardware

The manual checks above were run on 30 December 2026 on one machine. They
found three problems; an independent second check found three more on both
backends. All are fixed and checked again there: see "What was fixed". The
figures are from the run after the second round of fixes.

| | |
|---|---|
| Machine | Apple M5 (macOS) |
| Browser | Chromium 147.0.7727.15 (Playwright 1.59.1), headless, `--use-angle=metal --enable-gpu --ignore-gpu-blocklist` |
| WebGL renderer | `ANGLE (Apple, ANGLE Metal Renderer: Apple M5, Unspecified Version)` |
| WebGPU adapter | vendor `apple`, architecture `metal-3` |
| Page | `site/photoreal.html` (goods-to-person), t = 300 s, seed 1 |

Times are from `elapsedMs`, one run each, so they include building the
path tracer for that render (about 0.25 s; 0.5 s for the first WebGPU one).
Tiles are chosen from the size unless stated.

| Render (WebGL 2 unless stated) | Size | Samples | Time |
|---|---|---|---|
| Still, `high-bay`, denoised | 960 × 1123 | 64 | 4.0 s |
| Still, `daylight`, denoised | 960 × 1123 | 64 | 3.3 s |
| Still, `scene`, denoised | 960 × 1123 | 64 | 3.3 s |
| Still, `high-bay`, no denoise | 960 × 1123 | 1024 | 61.3 s (about 16.7 samples per second) |
| Still | 640 × 749 | 128 | 4.1 s |
| Still (1 tile) | 1100 × 1287 | 128 | 9.8 s |
| Still (1 tile) | 1280 × 1498 | 128 | 13.1 s |
| Still (2 tiles) | 1920 × 2247 | 128 | 29.1 s |
| Still (4 tiles), no denoise | 4096 × 4793 | 16 | 18.0 s |
| Still (6 tiles), no denoise | 8192 × 8192 | 4 | 15.2 s |
| Film, 24 frames at 12 fps, speed 5 (the page's button) | 960 × 1123 | 64 | 92.1 s (3.8 s a frame) |
| Still, `backend: 'webgpu'` | 960 × 1122 | 1 | 0.4 s |
| Still, `backend: 'webgpu'` | 960 × 1122 | 64 | 4.4 s |
| Still, `backend: 'webgpu'` | 960 × 1122 | 256 | 19.1 s |
| Still, `backend: 'webgpu'` | 4096 × 4787 | 16 | 32.9 s |
| Still, `backend: 'webgpu'` | 8192 × 8192 | 4 | 59.0 s |
| Still, clear coat 1 (close-up below), first render after a browser launch | 960 × 640 | 32 | 0.85 s |
| Still, clear coat 1 (close-up below), first render after a browser launch, `backend: 'webgpu'` | 960 × 640 | 32 | 1.1 s |
| Still, no GPU (SwiftShader), before the fixes | 320 × 374 | 16 | 31.0 s |
| Still, no GPU (SwiftShader), before the fixes | 960 × 1123 | 16 | 43.5 s |

Waiting for the GPU after each draw (the second fix below) costs some
speed: 1,024 samples at 960 wide took 58 to 61 s, against 49.6 s before the
fixes (about 21 samples per second), when the images that size and smaller
came out right. Without a GPU most of the time goes on setting the render
up (about 30 s each time), and then about 0.85 s a sample at 960 wide.

- **Repeats.** The same 64-sample still, rendered first in a new browser
  and again twice later in the page, with and without denoise: identical,
  0 levels of difference in every pixel. WebGPU: three 64-sample stills
  identical too, and the same as before the second round of fixes, pixel
  for pixel (as were the WebGL 2 stills).
- **Films.** With the scene held still, each frame of a film matched the
  still at its time exactly, for each lighting preset and on WebGPU. With
  the scene and camera moving, each of six frames matched the still at its
  time exactly too. In the page's film
  the frames' mean level stayed within 174.20 to 174.24 (of 255).
- **Convergence.** Without denoise, the error against a 1,024-sample image
  of another seed (root mean square, in levels of 255) was 19.7 at 4
  samples, 11.6 at 16, 5.4 at 64, 2.8 at 256 and 1.9 at 1,024 (two 1,024-sample
  images of different seeds differ by about as much): noise falls with
  samples, roughly as the square root.
- **Images.** Materials and lights look right: orange beams, blue totes,
  metal uprights and conveyor rollers, soft shadows under the racks, a
  cooler sky with `daylight`. No NaN or white pixels; no black pixels from
  64 samples up (4 samples leave about 0.1% black). WebGPU gives the same
  picture as WebGL 2, with less noise at the same samples.
- **Console.** No errors; only deprecation warnings from three.js,
  three-mesh-bvh and three-gpu-pathtracer (and, on WebGPU, that
  `adaptiveFrameBudget` needs timestamp queries).
- **Clear coat on the first render** (checked again on 30 December 2026,
  1.8.0). A host reported beams and people coming out black with clear
  coat in the first path-traced picture after a browser start. A close-up
  of orange beams, blue uprights and three people, all
  `MeshPhysicalMaterial` with `clearcoat` 1 (people 0.5 to 1), rendered as
  the very first picture in each of three fresh browser launches, on each
  backend, both with the materials replaced (`painted-steel` with
  `surfaces: { 'painted-steel': { clearcoat: 1 } }`) and kept
  (`materials: 'keep'`): no black surfaces, no black pixels, and the first
  render identical to the second in the page and to the first of the other
  launches, pixel for pixel. The same holds for the page's goods-to-person
  scene (beams and operators are `painted-steel`, clear coat 0.3 or 1).
  Clear coat need not be switched off; if a host still sees black
  surfaces, they are not from clear coat on this machine.
- **WebGPU without its largest buffers.** With the adapter's device
  request made to refuse the larger limits (a page-level mock), the still
  renders with the default limits and is identical to the normal one;
  refusing every device gives `PhotorealUnsupportedError` with WebGPU's
  reason, where 1.8.0 failed with three.js's
  `Uniform "storageTexture" not implemented`.
- **Dark scenes.** `high-bay` and `daylight` with `intensity: 0,
  environment: 0`, and `'scene'` with the view's lamps at intensity 0,
  render black with no error, on both backends.
- **Memory.** JavaScript heap about 54 MB on WebGL 2 and about 290 MB on
  WebGPU; Chromium's GPU process 300 to 480 MB over ten 1280-wide stills on
  each backend (no growth), 800 MB at 4096 wide,
  2.2 GB at 8192 × 8192 on WebGPU (1.4 GB with SwiftShader). Four 24-frame
  films in a row: 142 to 144 MB.

### What was fixed

The first run found three problems. Their causes, and the fixes:

- **The same still twice was not identical** (WebGL 2: PSNR 33.7 dB between
  two; WebGPU: 43.5 dB). Three causes, all fixed in openflow3d, none of
  them the GPU's arithmetic: three-gpu-pathtracer 0.0.28 fills each
  tracer's blue-noise texture with `Math.random` (now made under a
  seeded one); it sorts meshes and lights by uuid, which three.js makes at
  random, and picks a light to sample by its place in that order (the
  traced meshes and lights now get uuids in the order made); and the first
  path tracer a browser made drew some surfaces in another material's
  colour (orange beams came out blue), every time, while later ones were
  right. The cause of that is below openflow3d (the M5's Metal driver or
  ANGLE); openflow3d now makes a throwaway 16 × 16 tracer with one sample
  before the first render in a page, which costs about 0.2 s once.
- **Large stills came back black, with no error** (every pixel, at
  1100 × 1286 and 1280 × 1498 from 64 samples with `tiles: 1`, and at
  1920 × 2247 with 128 samples and `tiles: 2`). Not a size limit: the M5
  allows 16,384 pixels a side, and 4096 × 4793 worked once synchronised.
  openflow3d drew samples as fast as the page let it, so many seconds of
  GPU work queued up, and the GPU dropped it all. It now waits after each
  draw until the one before is done (at most two in flight), chooses
  `tiles` from the size, throws `PhotorealSizeError` when the image is
  past `MAX_TEXTURE_SIZE`, `MAX_RENDERBUFFER_SIZE`, `MAX_VIEWPORT_DIMS` or
  the canvas drawing buffer, and checks each finished frame: black where
  there is light throws `PhotorealBlackFrameError` instead of handing it
  over.
- **A film's first frame was brighter than the rest** (mean 172.6 against
  156.4 with `high-bay`). Frame 0 was right; the others were too dark. The
  tracer shuffles its stratified samples only when it makes its sampler;
  its reset at each later frame put the strata back in order, unshuffled,
  so those frames drew every sample from the first few strata of some
  dimensions. openflow3d now drops the sampler at each reset, so every
  frame gets a fresh, seeded, shuffled one, as frame 0 does.

The second check, on both backends, found three more:

- **A genuinely dark scene threw `PhotorealBlackFrameError`** (`high-bay`
  or `daylight` with `intensity: 0, environment: 0`; `'scene'` with the
  lamps at intensity 0). The check counted lights that were there, not
  lights that gave light. It now counts only those that do (see "What
  counts as light" under Errors).
- **WebGPU at 8192 × 8192 returned a black image**, with only a
  `GPUValidationError` in the console: the path tracer's pixel queue
  (268,435,464 bytes) was over the device's default `maxBufferSize`
  (268,435,456), though the adapter allows 4 GB. openflow3d now asks the
  adapter for its largest buffers (8192 × 8192 then renders, 59 s at 4
  samples), checks the size against the device's limits
  (`PhotorealSizeError`), turns validation and out-of-memory errors into
  `PhotorealGpuError`, and checks for a black frame as on WebGL 2. That
  check also found a 1-sample WebGPU render always came back empty: the
  tracer draws nothing until the average pixel has `minSamples` samples,
  which a 1-sample render may never report; openflow3d now sets
  `minSamples: 0` (64- and 256-sample images are unchanged, pixel for
  pixel).
- **Film frames after the first differed slightly from the still at the
  same time** (about 60 pixels, by up to 24 levels). The path tracer
  refits the last frame's BVH when meshes only move, and a refit tree
  traces slightly differently from one built afresh. Each frame now builds
  it afresh, as a still does, which costs no time measurably (the film
  took 92 s, against 104 s); and traced meshes get uuids from the mesh
  they copy rather than the order made, so the tracer's order cannot
  depend on which frame a mesh first appeared in.

The tests (without a GPU) check each fix: the blue noise and the uuids are
the same twice, every frame's samples match the first frame's, the engine
waits for a draw's fence, and a black frame throws; lights that give none
do not count as light, WebGPU names the limit an image is over and turns a
GPU error into `PhotorealGpuError`, each frame builds a new BVH, and a mesh
gets the same uuid whenever it is copied.

## Example

`examples/browser/photoreal.html` (`npm run demo` writes `site/photoreal.html`):
the live view on the left, the path-traced result on the right, a time,
samples, light and denoise, a **Render still** button, a **Short film** button
(24 frames at 12 fps, played back in a loop) and **Cancel**. The page bundles
the path tracer, so it works offline.

## Errors

| Error | When |
|---|---|
| `PathTracerMissingError` | three-gpu-pathtracer is not installed (its `cause` is the loader's error) |
| `PathTracerVersionError` | the version is outside the range, or the module lacks a class or function used |
| `PhotorealUnsupportedError` | no WebGL 2 (or WebGPU), or no browser at all (Node: use Playwright, above). With `backend: 'webgpu'`, also when the adapter gives no device, with its largest buffers or without them: the message names WebGPU's reason. three.js's own fallback to WebGL 2 is not used, as the WebGPU path tracer cannot run on it, and openflow3d does not switch to `webgl2` by itself |
| `PhotorealCancelledError` | the `signal` was aborted |
| `PhotorealTimeoutError` | `timeoutMs` passed |
| `PhotorealSizeError` | the image is larger than the GPU or browser draws: `limit` names the limit and `max` its value. WebGL 2: `MAX_TEXTURE_SIZE`, `MAX_RENDERBUFFER_SIZE`, `MAX_VIEWPORT_DIMS` or the canvas drawing buffer. WebGPU: `maxTextureDimension2D`, or `maxBufferSize` or `maxStorageBufferBindingSize` (in bytes; the path tracer keeps 4 bytes a pixel in one buffer, and `pixels` gives the most it allows). openflow3d asks the WebGPU adapter for its largest buffers first, and for a device with the default limits if that is refused |
| `PhotorealGpuError` | WebGPU reported a validation or out-of-memory error while path tracing (the message is WebGPU's) |
| `PhotorealBlackFrameError` | a finished frame is black where there is light (every pixel checked is black or not a number): the GPU dropped the work. `frame`, `width`, `height`, `samples`, `tiles`. WebGL 2 checks the float image; WebGPU the finished image, and not below `exposure` 0.05. **What counts as light:** a visible light with intensity above 0 and a colour that is not black (a rectangle light also needs an area), an environment with intensity above 0 and some part not black, or a material that glows (emissive colour and intensity above 0). Lights that are there but give none, such as `lighting: { intensity: 0, environment: 0 }` or the view's lamps at intensity 0, do not count: that scene renders black with no error. A black image is never handed over otherwise |
| `TypeError`, `RangeError` | an option is wrong; the message names it |

In Node there is no WebGL, so a render stops at once and says what to do:

```ts run
import { PathTracerMissingError, PhotorealUnsupportedError, renderPhotoreal } from 'openflow3d/photoreal';

const scene = { isObject3D: true } as never; // a stand-in: nothing is drawn
try {
  await renderPhotoreal({ scene, camera: {} as never }, { samples: 16 });
} catch (e) {
  // PhotorealUnsupportedError where the package is installed, PathTracerMissingError where it is not.
  if (!(e instanceof PhotorealUnsupportedError || e instanceof PathTracerMissingError)) throw e;
  console.log((e as Error).message.split('\n')[0]);
}
```
