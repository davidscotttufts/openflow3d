# Using your own 3D models

openflow3d draws every piece of equipment and every load with built-in shapes. Model slots swap any of them for your own glTF/GLB models, so the scene can look like the real equipment.

## Slots

| Slot | Replaces | Default fit |
|---|---|---|
| `load` | every load | `unit` |
| `load:<kind>` | loads of one kind, such as `load:tote` (wins over `load`) | `unit` |
| `node:<id>` | the whole visual of one node, placed at its position and heading; for a workstation, its tables and its operator | `none` |
| `station` | each station's table and operator | `none` |
| `operator` | the operator figure only | `none` |
| `aisle.shuttle` | the shuttle on every level of every storage aisle | `unit` |
| `aisle.lift` | lift carriages | `unit` |
| `track.roller` | what repeats every 0.15 m along a roller conveyor (`style: 'roller'`), such as a roller pair with its drive. Axis along z, centred, top of the rollers at y = 0. Only stretched across the bed; follows inclines | `none` |
| `track.support` | each conveyor support, both legs in one model, across along z. Stretched from the floor to under the bed | `unit` |
| `lift.vertical` | a vertical lift's mast (not the carriage), at its foot | `none` |
| `vehicle`, `vehicle:<kind>` | fleet vehicles (all, or one kind) | `none` |
| `scenery:<name>` | a fixed model that is no piece of equipment, such as `scenery:hall`: the building, a mezzanine, a machine that is not simulated. Drawn once, at its own place: `offset` is where it stands in the world (metres) and `rotateY` its heading. Never picked as a node | `none` |

<!-- ts-prelude
import type { Timeline } from 'openflow3d';
declare const container: HTMLElement;
declare const source: Timeline;
-->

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

A slot takes a URL, the file's bytes (`ArrayBuffer`) or a three.js `Object3D`. `modelLibrary()` wraps ready `Object3D`s without loading anything. A slot name no renderer looks up (a typo such as `opertor`) logs a console warning with the likely slot and the known slots (`MODEL_SLOTS`, `isKnownSlot`); so does a `node:<id>` slot for a node the view's simulation doesn't have (`node:statoin2`, "did you mean node:station2"). `checkModelSlots(slots, nodeIds)` (in `openflow3d/assets`, no three.js needed) gives the same findings as data. `openflow3d build --models` prints them as warnings, and fails on them with `--strict`. A file that fails to load rejects with the slot and file named: `slot "operator" (/models/picker.glb): …`. Meshes with several materials are drawn once per material group, as in the file.

## Conventions

- **Facing:** the model's length runs along **+x**, up is **+y**, and it stands on **y = 0**. Use `rotateY` (degrees) if yours faces another way.
- **Up axis:** most CAD, SketchUp, Unreal and IFC exports are Z-up. `up: "z"` stands such a model upright (file x, y, z becomes x, z, −y). For any other turn, `rotation: [x, y, z]` in degrees turns about x, then y, then z (fixed axes, like Blender's XYZ Euler). Both apply before `scale` and `rotateY`, so a per-axis `scale` acts on the upright model.
- **Units:** metres. CAD exports are often in millimetres (`scale: 0.001`), Unreal, 3ds Max and Maya in centimetres (`scale: 0.01`), SketchUp in inches (`scale: 0.0254`). `openflow3d assets inspect` says which it assumes, and why, with the size in metres for each.
- **Origin:** with fit `none` the model's origin goes to the node's position. `offset` (metres, after scale and turns) moves a model whose base is not on y = 0, or whose origin is at a corner.
- **Fit `unit`** (loads, shuttles, lifts): the model is scaled to a 1 × 1 × 1 box, base centred on the origin, then stretched to each load's `length × height × width` or to the part's size. One tote model serves every tote size.
- **Fit `none`** (stations, operators, whole nodes): the model is used at its own size, placed at the node's frame. `offset` shifts it.
- **Colour:** loads are tinted by their colour (`colorOf`, `load.color` or the theme), by multiplying the model's colours. Make tintable parts light grey. For textured models set `tint: false`: they keep their look, and only selection and hover tint them. A textured or brightly coloured model with the default `tint: true` looks washed out or off-colour, because its colours are multiplied by the load colour. `tint` is on by default and stays so (changing it would change every existing scene), but it only applies to load slots (`load`, `load:<kind>`). `node:<id>`, `vehicle:<kind>` and the fixed slots always draw the model's own colours, so they need no `tint: false`:

  ```ts
  import { loadModels } from 'openflow3d/three';

  const models = await loadModels({
    'load:carton': { src: '/models/carton-textured.glb', tint: false }, // keeps its printed texture
    load: '/models/tote-grey.glb', // light grey, so each load shows its colour
    'node:pack': { src: '/models/bench.glb', scale: 0.001, up: 'z' }, // its own colours, no tint option needed
  });
  ```

## Animation

A model with animation clips can play one, driven by simulation time rather than the wall clock, so seeking and frame-by-frame video show the same pose for the same time:

<!-- ts-prelude
import type { ModelSpec } from 'openflow3d/three';
-->

```ts
const operator: ModelSpec = { src: '/models/picker.glb', animation: { clip: 'pick', drive: (node, sim, duration) => sim.time % duration } };
```

Without `drive`, a station's model loops while the station has loads and rests on the first frame when it is empty. Skinned (rigged) models work too: each placed copy gets its own skeleton.

People (crew members) can play a clip per state: `animation: { clip: 'Work', states: { walking: 'Walk', working: 'Work', idle: 'Idle' } }`.

## Varied models (people)

One slot can show different people. `variants` lists other files with the same rig and clip names; `variant(key)` picks one per placement (0 is `src`), and `vary(copy, key)` changes the copy: scale for height, or swap a material for a skin or a shirt. Copies share materials, so replace a material rather than editing it. The key is stable (a station's id, a crew member's index), so a layout always shows the same people.

```ts
const people: ModelSpec = {
  src: '/models/man.glb',
  variants: ['/models/woman.glb'],
  variant: (key) => key % 2,
  vary: (copy, key) => copy.scale.setScalar([0.96, 1, 1.05][key % 3]!),
};
```

`peopleSlot(base)` (openflow3d/three) builds this from one MakeHuman figure: two builds, four skins, three heights, four outfits (overalls, T-shirts, a denim shirt, a work jacket) and four hairstyles per build, hair and clothes shades. `peopleSlot(base, { robots: 0.3 })` makes about 30% of them humanoid robots (`robot.glb`, an original design on the same rig): they play the same clips at the same pace, so a robot is never shown slower than a person. The robots are spread evenly through the stations and crew in the order the view places them, rather than at random, so they don't bunch up (`robotPicker(share)`).

## Level of detail

`lod` lists simpler versions for distant views. Each entry applies beyond its `distance` from the camera, in metres; `src: null` means the built-in box. Loads switch per load, every frame, and are still drawn with instancing: one draw call per model part. In the plan view, which zooms without moving its camera, the distance is that of the 3D camera seeing the same span from straight above: zooming in shows the detailed models, as moving closer does in 3D. Keep load models small (hundreds of triangles), because thousands of them can be on screen.

Only load slots (`load` and `load:<kind>`) use `lod`. Equipment, people and vehicles (`station`, `node:<id>`, `operator`, `aisle.*`, `vehicle:<kind>` and so on) always show their full model: there are far fewer of them than loads, and large layouts are batched instead (see [performance](performance.md)). `lod` on one of those slots is accepted but does nothing, and `loadModels` and `modelLibrary` warn about it.

## Preparing files

1. Export glTF binary (`.glb`) with only what the scene needs. Leave out hidden meshes, cameras and lights.
2. Check it:

   ```sh
   npx openflow3d assets inspect tote.glb
   ```

   This reports size, triangles, meshes, materials, embedded textures, animations, extensions and bounds (with node transforms), with advice (compression, texture format, LOD). It also says how the model sits against the conventions: the units it assumes (a 1200-unit bench is taken as millimetres: 1.2 m), the likely up axis (with how sure it is), where the base is and how far the origin is from the footprint's centre, and the models.json entry that fixes them:

   ```
   Placement: assumed mm, Z-up (high confidence): 1.20 × 0.90 × 0.80 m (x × height × z); base at y = 0 m; origin -0.6, 0.4 m off centre
   Suggested models.json entry: {"src":"<file>","scale":0.001,"up":"z","offset":[-0.6,0,0.4]}
   ```

   `openflow3d models add <slot> <file.glb>` writes that entry into models.json for you (`--models` for another file, `--units mm|cm|in|m` or `--scale` and `--up y|z` to override the guesses, `--scenario` to check a `node:<id>` slot against the scenario, and to warn when a `load:<kind>` or `vehicle:<kind>` slot names a kind the scenario never makes). It refuses, and leaves models.json as it was, a model with no size (every point in one place, or a node scaled to 0) and one over 100 km across with the units chosen; `assets inspect` flags both, says so when the positions give no bounds, and refuses a node tree with a cycle (node trees of any depth are fine). Look at the result in a page (`openflow3d build ... --models models.json`): the up-axis guess is only a guess when the model's base sits on both y = 0 and z = 0.
3. Compress it with [gltfpack](https://github.com/zeux/meshoptimizer) (install it separately):

   ```sh
   npx openflow3d assets optimize tote.glb tote.web.glb              # meshopt geometry compression
   npx openflow3d assets optimize rack.glb rack.web.glb --simplify 0.5 --ktx2
   ```

   `--simplify 0.5` keeps about half the triangles (a number > 0 and <= 1); use it to make `lod` versions. `--ktx2` converts textures to KTX2/Basis, which use much less GPU memory. `--keep-names` keeps node and material names. Before running gltfpack the command checks that the input is an existing `.glb`/`.gltf` file, that the output ends in `.glb` or `.gltf`, is not the input and goes into a folder that exists. Without gltfpack it says how to install it and prints the exact command it would have run. If gltfpack fails, or writes nothing, the command fails too. The tests check all of this with a stand-in gltfpack; the real one isn't installed in CI.
4. Load the compressed files with `loadModels`. The meshopt decoder is built in and needs no network. For KTX2 textures pass `ktx2: { transcoderPath, renderer }`, and for Draco geometry (for example from `gltf-transform draco`) pass `dracoDecoderPath`. Both point at decoder files that you host. KTX2 needs the npm package: the no-bundler script (`openflow3d.js`) leaves the KTX2 loader out and says so if you pass `ktx2`.

### Draco and KTX2

The package ships no Draco or KTX2 decoder: they are large, and a page fetches them from wherever it hosts them. There are two ways to give `loadModels` decoders:

- **Paths:** `dracoDecoderPath` (a folder with `draco_decoder.js`, `.wasm` and `draco_wasm_wrapper.js`, from `three/examples/jsm/libs/draco/`) and `ktx2: { transcoderPath, renderer }` (a folder with `basis_transcoder.js` and `.wasm`, from `three/examples/jsm/libs/basis/`, and the renderer the models are drawn with). `loadModels` then sets up three.js's `DRACOLoader` and `KTX2Loader` itself.
- **Your own loader:** pass `loader`, a `GLTFLoader` you have configured. Every file is read with it, and `loadModels` sets nothing on it, so `meshopt`, `dracoDecoderPath` and `ktx2` are ignored. Use it to share one decoder between several libraries, to serve decoders from your own store, or to add other plugins.

<!-- ts-prelude
declare const renderer: import('three').WebGLRenderer;
-->

```ts
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { KTX2Loader } from 'three/examples/jsm/loaders/KTX2Loader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { loadModels } from 'openflow3d/three';

const loader = new GLTFLoader()
  .setDRACOLoader(new DRACOLoader().setDecoderPath('/decoders/draco/'))
  .setKTX2Loader(new KTX2Loader().setTranscoderPath('/decoders/basis/').detectSupport(renderer))
  .setMeshoptDecoder(MeshoptDecoder); // your own loader gets no meshopt decoder unless you set it
const models = await loadModels({ 'node:press': '/models/press-draco.glb' }, { loader });
```

Without a decoder, a file that needs one fails to load with an error that names its slot and file. A host that can't host decoders can refuse such files at upload: `inspectGltf` (in `openflow3d/assets`) lists the extensions a file needs (`extensionsRequired`, such as `KHR_draco_mesh_compression` or `KHR_texture_basisu`).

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

## Imported models covering equipment

A `node:<id>` slot replaces one node's drawing with a model placed at the node. A big imported model, a whole hall or a line from CAD, is different: it is placed once, in layout coordinates, and already draws many nodes. Its conveyors, racks and lifts would show twice, the model's and the built-in shapes on top. Tell the view who draws each node instead of hiding meshes by name or by child index.

`view.setNodeDrawing(ids, drawing)` takes one node id or a list, and one of:

| `drawing` | What the view draws for the node |
|---|---|
| `'built-in'` | Its built-in shapes (the default) |
| `'imported'` | Nothing of its own: an imported model draws it |
| `'hidden'` | Nothing |

With `'imported'` or `'hidden'` the node's built-in shapes (rollers, frames, supports, racks, lifts and the rest) step aside. Loads still move over it, the heat map still colours it, its bottleneck label still shows, and clicking where it stands still picks it. `view.nodeDrawing(id)` says which applies. The `drawnByModel` option (a list of ids, or a test per node) puts nodes aside from the first frame. A node put aside is still framed by `frameAll`. In a batched view (`batch`), changing a node rebuilds the batches once per call, so pass every id in one call.

`openflow3d/three/imported` (experimental, not in any page script) does this for you. `importModel(view, { src, covers })` loads a model into the view, under `view.equipment`. The nodes in `covers` step aside when it has loaded. They come back if it fails to load or when it is disposed, unless another imported model still covers them:

<!-- ts-prelude
import type { FlowView } from 'openflow3d/three';
declare const view: FlowView;
-->

```ts
import { importModel } from 'openflow3d/three/imported';

const hall = importModel(view, {
  src: '/models/hall.glb',
  covers: ['infeed', 'c1', 'c2', 'aisle1'],
  up: 'z',
  merge: true,
});
await hall.ready; // never rejects: see hall.status ('ready' or 'failed') and hall.error
```

Placement options are those of a slot (`scale`, `rotateY`, `up`, `rotation`, `offset`). To avoid a frame with both drawings while the file loads, pass the same ids as `drawnByModel` too: a failed load still brings them back. `importModels(view, list)` takes several at once.

Parts of the model can stand for nodes. By default a part belongs to the node named by the nearest `userData.nodeId` up its tree, which is where glTF `extras: { "nodeId": "c1" }` lands. Pass `nodeOf: (object) => id` to decide otherwise. Such parts are picked as their node: the tooltip, the `pick` event and the gallery work as on the built-in shapes. `hall.nodes` lists the ids found, `hall.meshesOf(id)` gives a node's meshes and `hall.nodeAt(hit)` the node of a raycast hit.

## Whole-plant models: tiles, far model, merging

A whole plant can be too big to load as one file. Cut it into tiles, a GLB per area, in layout coordinates, and list them in a tile manifest (`schema/tiles-v1.json`):

```json
{
  "version": 1,
  "tiles": [
    { "id": "a1", "url": "tiles/a1.glb", "bounds": { "min": [0, 0, 0], "max": [50, 12, 50] } },
    { "id": "a2", "url": "tiles/a2.glb", "bounds": { "min": [50, 0, 0], "max": [100, 12, 50] } }
  ],
  "far": { "url": "plant-far.glb", "distance": 400, "near": 300 },
  "enter": 60,
  "exit": 80,
  "maxTiles": 16,
  "covers": ["infeed", "c1", "c2"]
}
```

```ts
import { loadPlantTiles } from 'openflow3d/three/imported';

const plant = loadPlantTiles(view, '/plant/tiles.json', { merge: true });
await plant.ready;
```

- **Tiles.** A tile is loaded when the camera comes within `enter` metres of its box (default 60), and let go beyond `exit` (default 1.25 × `enter`). The gap between the two keeps a tile from flickering in and out at one distance. At most `maxTiles` are held at once (default 16), the nearest first, and `concurrency` (default 2) load at a time. A tile that is let go has its geometries, materials and textures freed. A tile that fails to load is reported (`plant.failed`, `onError`) and not asked for again until the camera has gone beyond `exit` and come back. In the plan view the distance is that of the 3D camera seeing the same span from above, as for load models' `lod`.
- **Far model.** `far` is a low-detail stand-in for the whole plant. It shows when the camera is farther than `far.distance` from the plant's box, and gives way to tiles inside `far.near` (default 0.85 × `distance`). It stays until the tiles near the camera have arrived, so there is never a gap.
- **Covers.** The nodes in `covers` (and in the `covers` option) step aside once the far model or the first tile shows. They come back if the manifest fails, whenever nothing of the plant would draw them (no tile near and no far model showing, say zoomed out with no far model or after it failed to load), and on `plant.dispose()`; they step aside again when a tile arrives.
- **Merging.** With `merge: true`, static meshes that share a material are merged into one geometry per material when a model or tile loads: a few draw calls instead of thousands. Each merged mesh remembers which triangles came from which node, so picking still names the node. Transparent, skinned, morphing and multi-material meshes are left as they are, and merged copies keep only position, normal, UVs and colour. `merge: { cell: 40 }` merges per 40 m square instead, so the camera can still skip parts out of view. `mergeByMaterial(root)` does the same to any three.js object.

The view follows the camera every frame and when the controls move it while paused. `plant.update()` chooses tiles again after you move the camera some other way. `plant.loaded`, `plant.loading` and `plant.farVisible` say what shows, and `onChange` is called when that changes. A `load(url, signal)` option loads the files yourself, from a cache for example.

The parts without three.js are exported too, for tools that cut or check tiles in Node: `checkTileManifest` (every problem with its JSON path), `readTileManifest`, `tileManifestJsonSchema`, `tileLimits`, `selectTiles` (which tiles to hold for a camera position), `distanceToBox`, `tilesBounds` and `farShown`.
