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

Hosts that allow only inline scripts can show it unchanged. The page reports its size and fails the build past `--budget` (default 2048 KiB). The runtime is about 830 KiB, or about 230 KiB gzipped. Most of that is three.js.

`models.json` maps model slots to files next to it, in the same format as `loadModels` (see [assets.md](assets.md)). Meshopt-compressed models add `'wasm-unsafe-eval'` to the policy, because the decoder is WebAssembly. Draco and KTX2 files need external decoder files, so `build` refuses them. Use `assets optimize` without `--ktx2` for embedded scenes.

Options: `--title`, `--lighting daylight|studio|warehouse|flat`, `--heat congestion|utilisation`, `--speed n`, `--plan` (start in plan view) and `--dark`.

## The frame-by-frame contract

Pages made by `build`, and any page that calls `installRenderHook(view, { ready, duration })`, expose:

| Global | Meaning |
|---|---|
| `renderReady` | Promise; resolves when frames can be drawn (models loaded) |
| `render(t)` | Draws exactly simulation time `t` (seconds) and resolves once the frame is on the canvas. The first call pauses live playback. |
| `duration` | Run length in seconds |
| `fps` | Suggested frames per second (30) |

Add `?capture` to a built page's URL to hide its controls.

The same `t` gives the same pixels, wherever `render(t)` is called from:
- Loads, equipment and animations come from the simulation.
- Heat maps sample from time 0 in every run.
- Seeking backward continues from a checkpoint that is itself a deterministic replay.

## Fast seeking: checkpoints

```ts
const timeline = new Timeline(build, { checkpoints: { every: 600, keep: 8 } });
```

A simulation can't be copied, because its pending work holds closures. Instead, the timeline keeps spare runs parked at checkpoint times. `FlowView` prepares them while the browser is idle, using `timeline.warm(ms)`. A backward seek continues from the nearest parked run at or before the target, so it doesn't replay from zero. After 8 checkpoints the spacing doubles. Pages made by `build` use checkpoints every 1/8 of the run.

`timeline.onBuild(fn)` runs `fn` on every simulation the timeline creates, including the spare runs. Use it for observers that must start at time 0.

## Capturing video

[`examples/capture/capture.mjs`](../examples/capture/capture.mjs) opens a page with Playwright, blocks every request except the page itself, calls `render(t)` for each frame, and pipes the frames into ffmpeg:

```sh
npm install playwright && npx playwright install chromium
node examples/capture/capture.mjs scene.html out.mp4 --from 0 --to 600 --fps 30 --speed 20
```

`--speed` is simulated seconds per video second. Headless Chrome renders on the CPU, at about 1 frame per second at 1280×720. Capture is deterministic, so it can run on any machine and be split across several.

## Without a bundler

`dist/standalone/openflow3d.js` puts the whole library, with three.js, in one global, `OpenFlow3D`:

```html
<script src="openflow3d.js"></script>
<script>
  const timeline = OpenFlow3D.scenarioTimeline(scenarioJson);
  const view = new OpenFlow3D.FlowView({ container: document.getElementById('view'), source: timeline });
  OpenFlow3D.installRenderHook(view);
</script>
```
