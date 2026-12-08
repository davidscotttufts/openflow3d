# Using your own 3D models

openflow3d draws every piece of equipment and every load with built-in shapes. Model slots swap any of them for your own glTF/GLB models, so the scene can look like the real equipment.

## Slots

| Slot | Replaces | Default fit |
|---|---|---|
| `load` | every load | `unit` |
| `load:<kind>` | loads of one kind, such as `load:tote` (wins over `load`) | `unit` |
| `node:<id>` | the whole visual of one node, placed at its position and heading | `none` |
| `station` | each station's table and operator | `none` |
| `operator` | the operator figure only | `none` |
| `aisle.shuttle` | the shuttle on every level of every storage aisle | `unit` |
| `aisle.lift` | lift carriages | `unit` |
| `track.roller` | what repeats every 0.15 m along a roller conveyor (`style: 'roller'`), such as a roller pair with its drive. Axis along z, centred, top of the rollers at y = 0. Only stretched across the bed; follows inclines | `none` |
| `track.support` | each conveyor support, both legs in one model, across along z. Stretched from the floor to under the bed | `unit` |
| `lift.vertical` | a vertical lift's mast (not the carriage), at its foot | `none` |
| `vehicle`, `vehicle:<kind>` | fleet vehicles (all, or one kind) | `none` |

```ts
import { FlowView, loadModels } from 'openflow3d/three';

const models = await loadModels({
  'load:tote': { src: '/models/tote.glb', lod: [{ distance: 45, src: null }] },
  operator: { src: '/models/picker.glb', animation: { clip: 'pick' } },
  'aisle.shuttle': '/models/shuttle.glb',
});
const view = new FlowView({ container, source, models, lighting: 'studio' });
// Later: view.setModels(null) goes back to built-in shapes.
```

A slot takes a URL, the file's bytes (`ArrayBuffer`) or a three.js `Object3D`. `modelLibrary()` wraps ready `Object3D`s without loading anything. A slot name no renderer looks up (a typo such as `opertor`) logs a console warning listing the known slots (`MODEL_SLOTS`, `isKnownSlot`). A file that fails to load rejects with the slot and file named: `slot "operator" (/models/picker.glb): …`. Meshes with several materials are drawn once per material group, as in the file.

## Conventions

- **Facing:** the model's length runs along **+x**, up is **+y**, and it stands on **y = 0**. Use `rotateY` (degrees) if yours faces another way.
- **Units:** metres. Exports from tools that work in centimetres need `scale: 0.01`; `openflow3d assets inspect` warns when a model looks too big.
- **Fit `unit`** (loads, shuttles, lifts): the model is scaled to a 1 × 1 × 1 box, base centred on the origin, then stretched to each load's `length × height × width` or to the part's size. One tote model serves every tote size.
- **Fit `none`** (stations, operators, whole nodes): the model is used at its own size, placed at the node's frame. `offset` shifts it.
- **Colour:** loads are tinted by their colour (`colorOf`, `load.color` or the theme), by multiplying the model's colours. Make tintable parts light grey. For textured models set `tint: false`: they keep their look, and only selection and hover tint them.

## Animation

A model with animation clips can play one, driven by simulation time rather than the wall clock, so seeking and frame-by-frame video show the same pose for the same time:

```ts
operator: { src: '/models/picker.glb', animation: { clip: 'pick', drive: (node, sim, duration) => sim.time % duration } }
```

Without `drive`, a station's model loops while the station has loads and rests on the first frame when it is empty. Skinned (rigged) models work too: each placed copy gets its own skeleton.

People (crew members) can play a clip per state: `animation: { clip: 'Work', states: { walking: 'Walk', working: 'Work', idle: 'Idle' } }`.

## Varied models (people)

One slot can show different people. `variants` lists other files with the same rig and clip names; `variant(key)` picks one per placement (0 is `src`), and `vary(copy, key)` changes the copy: scale for height, or swap a material for a skin or a shirt. Copies share materials, so replace a material rather than editing it. The key is stable (a station's id, a crew member's index), so a layout always shows the same people.

```ts
operator: {
  src: '/models/man.glb',
  variants: ['/models/woman.glb'],
  variant: (key) => key % 2,
  vary: (copy, key) => copy.scale.setScalar([0.96, 1, 1.05][key % 3]),
}
```

`peopleSlot(base)` (openflow3d/three) builds this from one MakeHuman figure: two builds, four skins, three heights, hair and clothes shades. `peopleSlot(base, { robots: 0.3 })` makes about 30% of them humanoid robots (`robot.glb`, an original design on the same rig): they play the same clips at the same pace, so a robot is never shown slower than a person. Which places get robots follows from the key (`isRobot(key, share)`).

## Level of detail

`lod` lists simpler versions for distant views. Each entry applies beyond its `distance` from the camera, in metres; `src: null` means the built-in box. Loads switch per load, every frame, and are still drawn with instancing: one draw call per model part. Keep load models small (hundreds of triangles), because thousands of them can be on screen.

## Preparing files

1. Export glTF binary (`.glb`) with only what the scene needs. Leave out hidden meshes, cameras and lights.
2. Check it:

   ```sh
   npx openflow3d assets inspect tote.glb
   ```

   This reports size, triangles, meshes, materials, embedded textures, animations, extensions and bounds, with advice (compression, texture format, LOD, units).
3. Compress it with [gltfpack](https://github.com/zeux/meshoptimizer) (install it separately):

   ```sh
   npx openflow3d assets optimize tote.glb tote.web.glb              # meshopt geometry compression
   npx openflow3d assets optimize rack.glb rack.web.glb --simplify 0.5 --ktx2
   ```

   `--simplify 0.5` keeps about half the triangles; use it to make `lod` versions. `--ktx2` converts textures to KTX2/Basis, which use much less GPU memory.
4. Load the compressed files with `loadModels`. The meshopt decoder is built in and needs no network. For KTX2 textures pass `ktx2: { transcoderPath, renderer }`, and for Draco geometry (for example from `gltf-transform draco`) pass `dracoDecoderPath`. Both point at decoder files that you host. KTX2 needs the npm package: the no-bundler script (`openflow3d.js`) leaves the KTX2 loader out and says so if you pass `ktx2`.

**Budgets that work well in the browser:** loads under 1,000 triangles and no textures, or one small texture; equipment under 50,000 triangles each; the whole scene under 1–2 million triangles and 100 MB of GPU texture memory.

## Lighting and materials

`lighting` on `FlowView` picks a preset. All presets are built in code and need no files.

| Preset | Use |
|---|---|
| `daylight` (default) | Sky light and a sun with soft shadows |
| `studio` | An indoor environment map, so metal and glossy PBR materials reflect properly |
| `warehouse` | Cooler, flatter overhead light |
| `flat` | No shadows or reflections: the fastest, for very large sites |

`PBR` holds material settings for common surfaces, such as `galvanised`, `paintedSteel`, `rubberBelt`, `plasticTote` and `cardboard`, for your own renderers: `new MeshStandardMaterial({ ...PBR.galvanised })`.

## Writing simple models in code

`openflow3d/assets` has `writeGlb` and `boxMesh`. They write small untextured GLB files, optionally with keyframe animation. `scripts/make-sample-models.mjs` uses them to build the demo's tote, picker, shuttle and lift.
