---
name: port-3d-models
description: Bring someone's own 3D models (GLB/glTF, FBX, OBJ, STEP/IGES, IFC, USD, SketchUp, Revit, Unreal or Unity assets, STL) into openflow3d model slots so the scene shows their real equipment, loads and people. Use when converting CAD or game assets to GLB, fixing units, up axis, facing, origin or pivots, reducing triangles or making LODs, writing models.json, or when a model looks huge, tiny, lying down, floating or misplaced in the view.
---

# Port 3D models into openflow3d

openflow3d draws everything with built-in shapes; **model slots** swap them for GLB files. Read
[docs/assets.md](../../../docs/assets.md) first: slots, fit modes, animation, LOD, budgets. Every model must end up:

- **GLB** (binary glTF 2.0), one file per slot;
- shown in **metres**, **+Y up**, its **length along +X**, standing on **y = 0** with its base centred on the origin
  (either the file is like that, or its models.json entry says how: `scale`, `up: "z"`, `rotation`, `rotateY`, `offset`);
- within budget: loads under 1,000 triangles (no or one small texture), equipment under 50,000, the whole
  scene under 1-2 million and 100 MB of GPU texture memory.

The CLI does the main work (from a clone after `npm run build`; from npm as `npx -p openflow3d@latest openflow3d ...`):

| Command | Does |
|---|---|
| `openflow3d assets inspect model.glb` | Size, bounds with node transforms, a units guess (with the size under each unit), the up axis, base height, origin offset, triangles, clips, and a suggested models.json entry |
| `openflow3d models add <slot> model.glb --models models.json [--scenario s.json] [--units mm\|cm\|in\|m] [--up y\|z]` | Inspects the model and writes its entry (`src`, `scale`, `up`, `offset`); checks the slot name and `node:<id>` against the scenario |
| `openflow3d build s.json -o scene.html --models models.json --strict` | Fails on slots that are never drawn (typos, `node:<id>` not in the scenario) |

Helper scripts in `scripts/` cover what the CLI does not (Node 20+, with openflow3d built or installed):

| Script | Adds |
|---|---|
| `check-models.mjs models.json [--scenario s.json]` | What `build --strict` does not check: animation clip names named in a slot exist in the file, LOD files exist, per-slot triangle budgets (loads vs equipment), Draco/KTX2 files a page cannot embed, sizes in world space |
| `normalize.mjs in.glb -o out.glb [--units mm\|cm\|in\|ft\|m\|auto] [--up z] [--forward x\|-x\|z\|-z\|auto] [--rotate-y deg] [--origin base\|center\|keep] [--slot name]` | Bakes the fix into the **file** (one root node; meshes, skins and clips untouched; re-runnable), and turns the length onto +X (`--forward auto`), which `models add` does not. Use it when the GLB is also used outside models.json, or with an openflow3d older than the `up` option |
| `blender_to_glb.py` | FBX, OBJ, USD/USDA/USDC/USDZ, Collada, STL, PLY, Alembic, .blend → GLB, headless Blender 3.3+ |
| `step_to_glb.py` | STEP/IGES → GLB with CadQuery (tessellation tolerance, drops fasteners) |
| `ifc_to_glb.py` | IFC → GLB with IfcOpenShell + trimesh, filtered by IFC class |

Paths below are relative to the repo root; in Claude Code `${CLAUDE_SKILL_DIR}/scripts/...` is the same folder.

## 1. Decide which slot each model fills

Slot names come from `MODEL_SLOTS` in `src/three/models.ts`; a misspelt slot is never drawn.

| Slot | For | Fit |
|---|---|---|
| `load`, `load:<kind>` (e.g. `load:tote`) | every load / loads of one `kind` | `unit`: scaled to each load's size; one tote model serves all sizes |
| `node:<id>` | the whole visual of one scenario node (a vendor station, a robot cell) | `none`: own size, at the node's frame |
| `station` | each station's table and operator | `none` |
| `operator` | the operator figure only (rig with clips) | `none` |
| `vehicle`, `vehicle:<kind>` | fleet vehicles (forklift, amr, agv) | `none` |
| `aisle.shuttle`, `aisle.lift` | storage shuttles, lift carriages | `unit` |
| `lift.vertical` | a vertical lift's mast | `none` |
| `track.roller` | the repeating roller pair of `style: 'roller'` conveyors (axis along z, top at y = 0) | `none` |
| `track.support` | each conveyor support, both legs (across along z) | `unit` |

There is no slot for a whole building: in code add it with `view.scene.add(gltf.scene)`.

## 2. Convert to GLB

| Source | Route |
|---|---|
| **GLB / glTF** | Use as is. A `.gltf` with separate files: `npx -y @gltf-transform/cli copy in.gltf out.glb` |
| **FBX** (3ds Max, Maya, Unity, Unreal, SketchUp Pro, vendors) | `blender -b -P scripts/blender_to_glb.py -- in.fbx out.glb`. FBX records units, so Blender scales it; Unreal/Max exports are often centimetres: check the size in step 3 |
| **OBJ, STL, PLY** (no units) | `blender -b -P scripts/blender_to_glb.py -- in.obj out.glb --scale 0.001` (mm) or `0.01` (cm). Or `npx -y obj2gltf -i in.obj -o out.glb` |
| **USD / USDZ** (Omniverse, Apple) | `blender -b -P scripts/blender_to_glb.py -- in.usd out.glb` (Blender reads `metersPerUnit` and `upAxis`). MDL materials do not carry over |
| **STEP / IGES** (SolidWorks, Inventor, Creo, NX, Fusion) | `pip install cadquery`, then `python scripts/step_to_glb.py in.step out.glb --tolerance 2 --min-part 20` (mm). Without CadQuery, FreeCAD (untested here): `freecadcmd -c "import Part, MeshPart; s = Part.read('in.step'); MeshPart.meshFromShape(Shape=s, LinearDeflection=2, AngularDeflection=0.5).write('out.stl')"`, then the STL through Blender with `--scale 0.001` |
| **IFC** (Revit, ArchiCAD, Tekla) | `pip install ifcopenshell trimesh`, then `python scripts/ifc_to_glb.py in.ifc --list` to see the classes, and `python scripts/ifc_to_glb.py in.ifc out.glb --include IfcWall,IfcSlab,IfcColumn,IfcBeam,IfcRoof`. Or `IfcConvert in.ifc out.glb` |
| **Revit (.rvt)** | Export IFC (or FBX) from Revit, then as above |
| **SketchUp (.skp)** | Export Collada (.dae) or FBX from SketchUp, then Blender. SketchUp works in **inches** and Z-up |
| **Unreal** | Asset → Export → glTF (glTF Exporter plugin) or FBX. Centimetres, Z-up, left-handed: check facing |
| **Unity** | glTFast export or FBX Exporter. Metres, Y-up; mirrored X is possible: check facing |

Blender on macOS is `/Applications/Blender.app/Contents/MacOS/Blender`. Add `--decimate 0.5` to halve the
triangles, `--join` to merge static meshes into one (not for rigged models or models whose part names matter),
`--no-animation` to drop clips.

## 3. Inspect, then fix units, up axis, facing and origin

```sh
node bin/openflow3d.mjs assets inspect out.glb
```

Read the **placement** line and the size under each unit, and ask: is that the real size of this thing? A
conveyor module is 1-3 m long and about 0.8 m high; a tote about 0.6 × 0.4 × 0.3; a person 1.6-1.9 m tall.
The units and up-axis guesses can be wrong (it says how confident it is): you decide.

Then write the entry, giving what you know rather than relying on the guess:

```sh
node bin/openflow3d.mjs models add node:pack1 out.glb --models models.json --scenario plant.json --units mm --up z
```

- **Units:** `--units mm|cm|in|m` (or `--scale` metres per file unit). STEP, IFC and most CAD: mm; FBX from
  Unreal, 3ds Max, Maya: cm; SketchUp: inches.
- **Up axis:** `--up z` (writes `"up": "z"`) for Z-up exports (CAD, SketchUp, Unreal, IFC, raw OBJ/STL). Any other
  turn: `"rotation": [x, y, z]` in degrees (applied after `up`, before `scale` and `rotateY`).
- **Facing:** the length must run along +X. `models add` does not turn models: add `"rotateY": 90` (degrees) to
  the entry and run `models add` again (it keeps the turn and works the offset out with it), or bake it with `normalize.mjs out.glb -o fixed.glb --forward auto` (turns the longer horizontal
  side onto X). Note: `rotateY` in models.json is degrees, while yaw in code is radians.
- **Origin:** for `fit: none` slots `models add` writes an `offset` that puts the base on the floor, centred
  on the node's position, with the `rotation` and `rotateY` the entry has. `fit: unit` slots (loads, shuttles,
  lifts, supports) get none: they are recentred when drawn.
- **Pivots and moving parts:** openflow3d moves whole slots (a shuttle, a lift carriage, a vehicle), not parts
  inside a model. Split moving parts into their own files for their own slots. For people, the clips play:
  name them, and map them with `animation: { clip, states: { walking, working, idle } }`.
- **Materials:** loads are tinted by multiplying colours: make tintable parts light grey, or set `tint: false`
  for textured models. People models use material names `skin`, `hair`, `brows`, `clothes`, `accent` for
  variation (`peopleSlot`).

## 4. Reduce and compress

```sh
npx -y gltfpack -i fixed.glb -o fixed.web.glb -cc                 # meshopt compression, nothing to install
npx -y gltfpack -i fixed.glb -o fixed.lod1.glb -cc -si 0.25       # a quarter of the triangles, for lod
node bin/openflow3d.mjs assets optimize fixed.glb fixed.web.glb   # the same through openflow3d (needs gltfpack on PATH)
```

Add `--keep-names` (openflow3d) or `-kn` (gltfpack) when node names matter. KTX2 textures (`--ktx2`, `-tc`)
need `ktx2: { transcoderPath, renderer }` in `loadModels`; `openflow3d build` pages do not decode them, so
keep PNG/JPEG/WebP textures there. Prefer meshopt over Draco (meshopt is built in).

## 5. Finish models.json

`models add` writes entries; edit the file for what it does not: `lod`, `animation`, `rotateY`, `rotation`,
`tint`. Paths are relative to models.json. Example:

```json
{
  "load:tote": { "src": "tote.web.glb", "lod": [{ "distance": 45, "src": null }] },
  "node:pack1": { "src": "pack-station.web.glb", "scale": 0.001, "up": "z", "rotateY": 90, "offset": [0, 0, 0] },
  "operator": { "src": "picker.glb", "animation": { "clip": "Work", "states": { "walking": "Walk", "working": "Work", "idle": "Idle" } } },
  "vehicle:forklift": "forklift.web.glb"
}
```

Function-valued options (`animation.drive`, `variant`, `vary`, `peopleSlot`) work only from code
(`loadModels` in `openflow3d/three`), not in models.json.

## 6. Validate (all must pass)

```sh
node bin/openflow3d.mjs build scenario.json -o scene.html --models models.json --strict          # no slot warnings
node .claude/skills/port-3d-models/scripts/check-models.mjs models.json --scenario scenario.json   # clips, LODs, budgets: "models.json OK"
node bin/openflow3d.mjs assets inspect *.glb
node .claude/skills/build-scenario/scripts/snapshot.mjs scenario.json -o look.png --models models.json
```

Read `look.png`: models upright, to scale against the conveyors and people, facing along their lines, on the
floor, none missing (a missing model shows the built-in shape). Report each model's source format, the
conversions and fixes applied (units, axis, turn, decimation), its triangles and size, and the page path.
