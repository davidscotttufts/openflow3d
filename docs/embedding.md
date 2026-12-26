# Embedding and video

One scene can drive a live demo, an embed in another app, and a rendered video, because the same simulation time always gives the same picture.

## One self-contained file

```sh
npx openflow3d build scenario.json -o scene.html --models models.json --heat utilisation --lighting studio
```

`scene.html` contains everything: the runtime, the scenario, and the models (base64). It makes no network requests, so it works offline and from `file://`. It sets a strict content security policy:

```text
default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; connect-src data: blob:
```

Hosts that allow only inline scripts can show it unchanged. The page reports its size and fails the build past `--budget` (default 2048 KiB). `-o` must name an `.html` file other than the scenario, `--models` or `--strings` file: `build` refuses to write the page over one of its inputs. The runtime is about 990 KiB, or about 287 KiB gzipped (measured on 26 December 2026; the build fails past 301 KiB gzipped). Most of that is three.js. The runtime leaves the scenario validator out: `build` validates the scenario before it writes the page. The goods-to-person example page is about 995 KiB without models and about 1,050 KiB with the four sample models.

`models.json` maps model slots to files next to it, in the same format as `loadModels` (see [assets.md](assets.md)). Meshopt-compressed models add `'wasm-unsafe-eval'` to the policy, because the decoder is WebAssembly. Draco and KTX2 files need external decoder files, so `build` refuses them. Use `assets optimize` without `--ktx2` for embedded scenes.

A page can also hold a signed, encrypted model bundle instead of a scenario: `openflow3d build --bundle model.bundle.json --trust maker.pub.json -o page.html` asks the viewer for the key in a form on the page before it runs. See [bundles.md](bundles.md) for what that protects and what it does not.

Options: `--title`, `--lighting daylight|studio|warehouse|flat`, `--heat congestion|utilisation`, `--speed n`, `--plan` (start in plan view) and `--dark`. From code, `buildScenePage({ view: { view } })` takes any view `FlowView.setView` takes: `orbit`, `plan`, `ride` (rides the first load once there is one) or `walk`.

## The frame-by-frame contract

Pages made by `build`, and any page that calls `installRenderHook(view, { ready, duration })`, expose:

| Global | Meaning |
|---|---|
| `renderReady` | Promise; resolves when frames can be drawn (models loaded) |
| `render(t)` | Draws exactly simulation time `t` (seconds) and resolves once the frame is on the canvas. The first call pauses live playback. `t` must be a finite number (else it rejects with a RangeError); it is not converted, so `null`, `''`, `true` and `"42"` are rejected, as on the postMessage path. It is clamped to `[0, duration]`. |
| `duration` | Run length in seconds |
| `fps` | Suggested frames per second (30) |

Add `?capture` to a built page's URL to hide its controls.

The same `t` gives the same pixels, wherever `render(t)` is called from:
- Loads, equipment and animations come from the simulation.
- Heat maps sample from time 0 in every run. A Timeline already past 0 when the view is made is run again from 0 to the same time, so that its heat map does too.
- Seeking backward continues from a checkpoint that is itself a deterministic replay.

## Fast seeking: checkpoints

<!-- ts-prelude
import { Timeline, type ScenarioBuilder } from 'openflow3d';
import type { SceneFrame } from 'openflow3d/embed';
declare const build: ScenarioBuilder;
declare function updateKpis(kpis: SceneFrame['kpis']): void;
-->

```ts
const timeline = new Timeline(build, { checkpoints: { every: 600, keep: 8 } });
```

A simulation can't be copied, because its pending work holds closures. Instead, the timeline keeps spare runs parked at checkpoint times. `FlowView` prepares them while the browser is idle, using `timeline.warm(ms)`. A backward seek continues from the nearest parked run at or before the target, so it doesn't replay from zero. After 8 checkpoints (`keep`, at most 1000: each one is a whole simulation in memory) the spacing doubles. `warm(ms)` builds spare runs one at a time and advances them 250 steps at a time, so a call overruns its budget by at most one scenario build or 250 steps. Pages made by `build` use checkpoints every 1/8 of the run.

`timeline.onBuild(fn)` runs `fn` on every simulation the timeline creates, including the spare runs. Use it for observers that must start at time 0. Adding the same `fn` again doesn't run it twice. `timeline.offBuild(fn)` undoes one `onBuild(fn)`. A `FlowView` adds its heat-map hook once per timeline and removes it when the last view of that timeline is disposed.

## Controlling a framed scene

A page made by `openflow3d build` answers `postMessage` commands from the page that frames it. It works in a sandboxed frame (`sandbox="allow-scripts"`, opaque origin): messages are matched by their source window, not their origin.

```html
<iframe id="scene" src="scene.html?embed" sandbox="allow-scripts"></iframe>
```

```ts
import { connectScene } from 'openflow3d/embed';

const scene = connectScene(document.getElementById('scene') as HTMLIFrameElement);
await scene.ready;                 // { title, duration, kpis }
scene.play();
scene.setSpeed(20);
scene.setView('plan');
scene.setHeat('congestion');       // or 'utilisation', or null
await scene.render(900);           // pause and draw exactly t = 900 s
const stop = scene.onFrame((f) => updateKpis(f.kpis), 500);
scene.onError((message) => console.warn(message));
```

`onFrame(fn, ms)` calls `fn` about every `ms` milliseconds (default 250). The scene can only send on an animation frame, so a subscriber may get a frame up to 16 ms early, never more. With several subscribers, the scene sends at the smallest interval and each subscriber gets frames at its own; when one unsubscribes, the interval goes back up to the smallest of those left (and frames stop when none are left).

`?embed` hides the scene's own controls; `showControls(true)` brings them back. Commands sent before the scene is ready are queued. The host sends `hello` when it connects (and when the frame loads), and a scene that is already ready answers with `ready` again, so a host that connects late doesn't wait forever. If the frame reloads or is pointed at another scene, the host queues commands until the new page is ready, then sends it the frame subscription again; `scene.info` holds the latest title, duration and KPI names, and `scene.onReady(fn)` is called for every scene that becomes ready (`scene.ready` resolves once, for the first). Each `ready` carries a per-page `session` id, so a reload is told apart from a repeat answer to `hello`; renders that the old page never answered reject. The host checks its arguments before sending: `seek`, `render` and `setSpeed` need finite numbers (speed >= 0), `setView`, `setHeat` and `select` need known values, and anything else throws a `RangeError` (or rejects, for `render`) at the call. The scene checks what it is sent too, for hosts that speak the protocol without this helper: `seek` and `render` need finite times, `speed` a finite number >= 0 (a string such as `"7"` is not converted), `select` a load id (a whole number >= 0) or null, `controls` a boolean `show`, and `subscribe` a finite `ms` >= 0; anything else is answered with an `error` message and changes nothing. The scene answers an unknown message type with an `error`. Seek and render times are clamped to `[0, duration]` by the scene. A `render` needs an `id` (a whole number >= 0) to answer with; without one it is answered with an `error`. An error for a `render` request carries its `id`, and `scene.render(t)` rejects with it; `disconnect()` rejects any render still pending. A KPI whose `value()` throws doesn't stop the scene: its value is `NaN` in `frame` messages, and the host gets one `error` naming it (`KPI "name" failed: …`). Frame KPI values carry a `unit` when the KPI has one (`percent` values are fractions 0–1; scenario KPIs are `count`, `perHour` or `percent`, and `mean` KPIs have none). Every message carries `of3d: 1`, and the types are exported from `openflow3d/embed` for hosts that speak the protocol without this helper. `examples/browser/embed.html` is a working host page.

To answer the protocol in a page of your own, call `serveEmbed(view, { title, duration, kpis })`.

## As an OpenWOP plugin

```sh
npx openflow3d build --target openwop-plugin -o entry.html
```

This writes the entry page of an OpenWOP `frontend-plugin` pack (`surface: "artifact-viewer"`, `hostApi: ["artifact.read"]`). It holds no scene. On `host.init` it reads the artifact over `ui-plugin/1`, expects a twin artifact (type `community.openflow3d.canvas.twin3d`, or the legacy `canvas.twin3d`): a payload of `{ scenario, title?, view?, models?, files? }`. It checks it with `validateTwinArtifact` ([twin.md](twin.md); `schema/twin-artifact-v1.json`) and shows it. If the payload is invalid, it shows the problems in the frame, each with its path. It makes no network requests and is about 1,022 KiB, under the 2 MiB entry limit. It keeps the full validator, because its scenarios come from the host. `examples/browser/openwop-host.html` is a stand-in host that runs the handshake.

## Filming: a scripted camera

`openflow3d build scenario.json --cinema film.json` adds a camera path, a sky, docking trucks and a building cutaway to the page, all read from `t`, so `render(t)` and the capture script below work the same. Its models and logo come from `--assets <folder>`. See [cinema.md](cinema.md).

## Capturing video

[`examples/capture/capture.mjs`](../examples/capture/capture.mjs) opens a page with Playwright, blocks every request except the page itself, calls `render(t)` for each frame, and pipes the frames into ffmpeg:

```sh
npm install playwright && npx playwright install chromium
node examples/capture/capture.mjs scene.html out.mp4 --from 0 --to 600 --fps 30 --speed 20
```

`--speed` is simulated seconds per video second. By default headless Chrome renders on the CPU (SwiftShader): about 1.2 s per 1080p frame. `--gpu` uses hardware WebGL instead: about 0.14 s per frame on an Apple-silicon Mac. Capture is deterministic, so it can run on any machine and be split across several.

## Inside another React app

A host app (an app shell, a dashboard, a design tool) can mount `<OpenFlowView>` or `<LayoutEditor>` in a chunk it loads on demand, unmount it, and mount it again as often as it likes.

**Unmounting gives everything back.** `FlowView.dispose()` (which `<OpenFlowView>` calls on unmount) stops the frame loop, removes every listener it added (pointer, keyboard, resize observer, the context events), frees the scene's geometry, materials and textures, and, when the view made its own renderer, disposes it and releases its WebGL context (`forceContextLoss()`). Browsers keep only a handful of WebGL contexts per page, so a host that mounts and unmounts views no longer has to release them itself. Calling `dispose()` again does nothing. A renderer you pass in (`renderer` option) is left alone: it is yours to reuse or release. The layout editor's `dispose()` does the same for the one renderer its views share. React's StrictMode, which mounts, unmounts and mounts again in development, makes two renderers and releases the first. Each view has its own renderer and context, and nothing on the GPU is shared between views at module level, so disposing one never frees what another draws (a `ModelLibrary` you pass to several views is shared on purpose, and stays yours to dispose).

**A lost context.** When the GPU resets or the browser takes the context back, the view pauses and draws nothing (no error, no broken frame), `view.contextLost` is true and the view calls `onContextLost`. When the context comes back, three.js uploads geometry and textures again as they are drawn, the view makes its environment map again (studio and warehouse lighting), draws, plays on if it was playing, and calls `onContextRestored`. A host that would rather start over can remount the view from `onContextLost`.

```tsx
import { OpenFlowView } from 'openflow3d/react';
import type { Simulation } from 'openflow3d';

declare const sim: Simulation;
declare function showNotice(text: string | null): void;

<OpenFlowView source={sim} onContextLost={() => showNotice('3D view paused: the graphics card was reset')} onContextRestored={() => showNotice(null)} />;
```

Without React, the same two callbacks are `FlowView` options.

**Picture quality.** `quality` ('auto', 'high' or 'low') picks a preset, `qualityOptions` adds a third preset and overrides, and `view.setQuality()` changes them on the live view, so a host has no need to walk the scene:

| Setting | high | medium | low | What it does |
|---|---|---|---|---|
| `shadows` | on | on | off | Sun shadows (also need `theme.shadows` and a lighting preset with a sun) |
| `shadowMapSize` | 2048 | 1024 | 1024 | Shadow map size, px: a power of two from 256 to 8192, drawn at most at the GPU's largest texture size |
| `pixelRatio` | 2 | 1.5 | 1 | Highest device pixel ratio drawn, 0.25 to 4 (at 1 or below, exactly that ratio) |
| `anisotropy` | 0 | 0 | 0 | Anisotropic filtering of model textures, 0 to 16, capped at the GPU's maximum; 0 leaves textures as loaded |
| `lodScale` | 1 | 0.75 | 1 | Multiplies the `lod` distances of load models, 0.05 to 20: below 1, simpler models nearer the camera |

Antialiasing and the GPU power preference follow the preset the view is built with ('low': no antialiasing, low power) and do not change later. 'high' and 'low' render exactly as `quality` always did. Equipment has no level of detail of its own (only load model slots have `lod`), and the view draws no post-processing of its own: to add some, draw through `view.renderWith(fn)`. `view.qualitySettings` gives the settings in use.

```ts
import { FlowView } from 'openflow3d/three';
import type { Simulation } from 'openflow3d';

declare const sim: Simulation;
const view = new FlowView({ container: document.getElementById('view')!, source: sim, qualityOptions: { preset: 'medium', anisotropy: 8 } });
view.setQuality('low'); // a preset
view.setQuality({ shadows: true, shadowMapSize: 512 }); // overrides on the settings in use
view.setQuality({ preset: 'high', pixelRatio: 1.25 }); // a preset with overrides
```

**One three.js, in a chunk of its own.** three is a peer dependency: your app installs it once and openflow3d imports it from there (its few three.js add-ons, such as `OrbitControls`, come from the same package), so a bundler makes one copy. three is most of the 3D chunk, so give it a chunk of its own; the engine and the view then load in a much smaller one. Measured with a stand-in host (React, a button, and `<OpenFlowView>` behind `React.lazy`) built by Vite 8 (`node scripts/host-chunks.mjs` after `npm run build`; openflow3d 1.2.0, three r187, gzipped):

| Chunk | three.js in the lazy chunk | three.js in its own chunk |
|---|---|---|
| Main frame (React, the app) | 66.5 KiB | 66.6 KiB |
| three.js | (in the lazy chunk) | 141.4 KiB |
| Lazy 3D chunk (openflow3d, the engine) | 234.6 KiB | 93.6 KiB |
| Copies of three.js | 1 | 1 |

Vite (Rollup or Rolldown):

```js
// vite.config.js
export default {
  build: {
    rollupOptions: {
      output: { manualChunks: (id) => (/[\\/]node_modules[\\/]three[\\/]/.test(id) ? 'three' : undefined) },
    },
  },
};
```

webpack:

```js
// webpack.config.js
module.exports = {
  optimization: {
    splitChunks: { cacheGroups: { three: { test: /[\\/]node_modules[\\/]three[\\/]/, name: 'three', chunks: 'all' } } },
  },
};
```

To load three.js from a CDN or a script the page already has, mark `three` (and `three/examples/jsm/*`, `three/addons/*`) as external instead (`build.rollupOptions.external`, webpack `externals`), and map it with an import map. Whatever you do, keep one version of three in the app: two copies (say, a second `three` in a nested `node_modules`) mean two `WebGLRenderer` classes and objects that don't recognise each other; `npm ls three` shows them.

## Without a bundler

Two scripts, from `dist/standalone/` (or `openflow3d/standalone/*` in the npm package):

- `openflow3d.js` (about 307 KiB gzipped) puts the library, with three.js, in one global, `OpenFlow3D`: the simulation, scenarios, the 3D view, models and the worker pool. Everything a page needs to show and run a scenario.
- `openflow3d-tools.js` (about 38 KiB gzipped) adds the authoring tools a page rarely needs: the JSON Schema (`scenarioJsonSchema`), DXF and layout import (`dxfToLayout`, `dxfLayers`, `parseDxf`, `layoutToScenario`), `conveyorGraph` and `graphToScenario`, `staticChecks`, `validateKpis`, USDZ export (`exportUSDZ`, `flattenForExport`), glTF inspection (`inspectGltf`, `formatReport`) the GLB writer (`writeGlb`, `boxMesh`) and the resource-state recorder (`recordStates`, `summarizeStates`, `statesCSV`, `stateSummaryCSV`). Load it after `openflow3d.js`. It uses that script's library and three.js rather than a copy, and the tools appear on `OpenFlow3D` under the same names. Without it, those names throw an error that says which script to add.
- `openflow3d-equipment-extra.js` (about 14 KiB gzipped) adds stacker cranes, cube-grid storage and tugger trains ([openflow3d/equipment-extra](equipment-extra.md), experimental). Load it after `openflow3d.js`; like the tools script it uses that script's library, and its classes are on `OpenFlow3DExtra`.

The npm package and the `openflow3d` CLI have all of it.

```html
<script src="openflow3d.js"></script>
<script>
  const timeline = OpenFlow3D.scenarioTimeline(scenarioJson);
  const view = new OpenFlow3D.FlowView({ container: document.getElementById('view'), source: timeline });
  OpenFlow3D.installRenderHook(view);
</script>
```
