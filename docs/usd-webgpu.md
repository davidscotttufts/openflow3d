# OpenUSD export and WebGPU

## Export to OpenUSD (USDZ)

```ts
import { exportUSDZ } from 'openflow3d/three';

const bytes = await exportUSDZ(view.scene, { exclude: /^heat/ });
const url = URL.createObjectURL(new Blob([bytes], { type: 'model/vnd.usdz+zip' }));
```

The scene as it is at that moment (layout, equipment, loads in place) as a USDZ
file for NVIDIA Omniverse, Apple Quick Look and Reality Composer, Blender,
Houdini and other OpenUSD tools. It's a snapshot; motion isn't exported.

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
