# The twin artifact

An OpenWOP host (OpenFlow3D Studio, say) stores a simulation for its 3D viewer as a **twin artifact**: a JSON payload that `openwop-viewer.js` (the page `openflow3d build --target openwop-plugin` writes) reads over `ui-plugin/1` and shows. `openflow3d/twin` holds the payload's format and its checks, with no DOM and no three.js, so a host's backend can check an artifact before it stores it. **Experimental (v1.x).**

```
{ scenario, title?, view?, models?, files?, meshopt?, type? }
```

| Field | What it is |
|---|---|
| `scenario` | The scenario (openflow3d scenario JSON, version 1). Required |
| `title` | A title for the view. Default: the scenario's `name` |
| `view` | View settings at start: `lighting` (`daylight`, `studio`, `warehouse`, `flat`), `heat` (`congestion`, `utilisation` or `null`), `speed` (times real time, > 0), `autoplay`, `view` (`orbit`, `plan`, `ride`, `walk`), `dark`, `bottlenecks` |
| `models` | Model slots (`load`, `load:<kind>`, `station`, ...): model settings whose `src` (and each `lod` entry's `src`) names an entry of `files` |
| `files` | Embedded files, base64, by name |
| `meshopt` | Decode meshopt-compressed models |
| `type` | The artifact's type id, when the payload carries it |

Other top-level fields are allowed and ignored, so a host can add its own.

## Type ids

`TWIN_ARTIFACT_TYPES` lists the type ids a host may give the artifact kind: `community.openflow3d.canvas.twin3d` (the current id, `TWIN_ARTIFACT_TYPE`) and the legacy `canvas.twin3d`, still accepted. `isTwinArtifactType(t)` tells whether `t` is one of them.

## Checking a payload

`validateTwinArtifact(payload, { type?, hostedViewer? })` returns every problem with a path: scenario problems under `scenario` (`scenario.nodes[1].speed`, as `validateScenario` gives them), then `view.heat`, `models.load.src` (a name not in `files`), `files["box.glb"]`, and `type` (the host's type id, or the payload's, when it is neither id). Model settings are checked as the viewer's `loadModels` checks them (`models.load.scale`), and each file must be base64 a browser decodes (not empty). With `{ hostedViewer: true }` the list is empty exactly when `openwop-viewer.js` can show the artifact: it also reports nodes of `openflow3d/equipment-extra` at `scenario.nodes[i].type`, which the hosted viewer does not draw (a page made with `openflow3d build` does). The viewer runs that check and shows the first problems in its frame.

```ts run
import { TWIN_ARTIFACT_TYPES, validateTwinArtifact } from 'openflow3d/twin';
import type { ScenarioSpec } from 'openflow3d';

// An invented line: cartons along a belt to a pack station.
const scenario: ScenarioSpec = {
  version: 1,
  name: 'Pack line',
  nodes: [
    { type: 'source', id: 'in', output: 'belt', rate: 120, load: { kind: 'carton', dest: 'pack' } },
    { type: 'track', id: 'belt', path: { start: [0, 0.8, 0], segments: [{ to: [8, 0.8, 0] }] }, speed: 1, exits: ['pack'] },
    { type: 'station', id: 'pack', position: [8.6, 0.8, 0], processTime: 25, output: 'out' },
    { type: 'sink', id: 'out' },
  ],
};
for (const type of TWIN_ARTIFACT_TYPES) {
  const issues = validateTwinArtifact({ scenario, title: 'Pack line', view: { heat: 'utilisation', speed: 20 } }, { type });
  if (issues.length) throw new Error(`${type}: ${JSON.stringify(issues)}`);
}

const bad = validateTwinArtifact({ scenario, view: { heat: 'hot' }, models: { load: { src: 'tote.glb' } } });
console.log(bad.map((i) => `${i.path}: ${i.message}`));
// [ 'view.heat: must be congestion or utilisation, or null', 'models.load.src: names "tote.glb", which is not in files' ]
if (bad.length !== 2) throw new Error('expected two problems');
```

## Node kinds

The scenario may use every node kind the engine has: the core's and `openflow3d/equipment-extra`'s stacker cranes, cube-grid storage and tugger trains. Importing `openflow3d/twin` imports `openflow3d/equipment-extra`, which registers those kinds, so scenarios with them validate.

**Unknown node kinds are errors, never skipped.** The engine builds every node or refuses the scenario: a node whose `type` is neither a core type nor registered with `registerNodeKind` in the checking process is reported at `nodes[i].type` (`scenario.nodes[i].type` in an artifact), "must be one of track, station, …". A host's own kinds, registered with `registerNodeKind` in that process, pass `validateTwinArtifact`. `registerNodeSchema` alone only describes a kind (for `scenario_schema`); it does not make it valid.

The hosted viewer itself does not draw the equipment-extra kinds (they don't fit its size budget): it refuses such a scenario with a message pointing to `openflow3d build`, whose pages run `scene-extra.js` ([equipment-extra.md](equipment-extra.md)).

## The JSON Schema

`schema/twin-artifact-v1.json` (in the package; `twinArtifactJsonSchema` is the same object) describes the payload. Its `scenario` is `anyOf` a `$ref` to `scenario-v1.json` and to `scenario-extra-v1.json`, so node kinds are listed once, in the scenario schemas, and the twin schema covers every kind the engine has. A host's own registered kinds are not in it: for those, use `validateTwinArtifact` in the process that registers them.

See also: [embedding.md](embedding.md) (the OpenWOP viewer page) and [ai.md](ai.md#from-a-backend) (running the simulation tools from a host's backend).
