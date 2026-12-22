// Path-traced stills and a short film of a simulation (openflow3d/photoreal).
// Left: the live view (move the camera there). Right: the path-traced result.
// Needs a browser with WebGL 2. The path tracer (three-gpu-pathtracer) is
// bundled into this page by scripts/build-demo.mjs.
//
// For capture tools (examples/capture/photoreal-frames.mjs) the page also
// sets window.photorealReady and window.photorealFilm(options, sinkName):
// each frame's PNG data URL goes to window[sinkName](index, t, dataUrl).
import { scenarioTimeline } from '../../src/core/index.js';
import { type PhotorealFrame, type PhotorealLightingPreset, type PhotorealProgress, renderPhotoreal, renderPhotorealFilm } from '../../src/photoreal/index.js';
import { FlowView, formatDuration } from '../../src/three/index.js';
import { goodsToPersonSpec } from '../scenarios/goods-to-person.js';

document.body.innerHTML = `
<div id="bar">
  <div class="group"><label>Time <input id="t" type="number" min="0" step="1" value="300"> s</label></div>
  <div class="group"><label>Samples <select id="samples"><option>16</option><option selected>64</option><option>256</option><option>1024</option></select></label></div>
  <div class="group"><label>Light <select id="light"><option value="high-bay">High-bay hall</option><option value="daylight">Daylight</option><option value="scene">The view's own</option></select></label></div>
  <div class="group"><label><input id="denoise" type="checkbox" checked> Denoise</label></div>
  <div class="group"><button id="still">Render still</button><button id="film">Short film (2 s, 12 fps)</button><button id="cancel" disabled>Cancel</button></div>
  <div class="group"><progress id="progress" max="1" value="0"></progress><span id="status">Ready.</span></div>
</div>
<div class="pane"><h2>Live view</h2><div id="view"></div></div>
<div class="pane"><h2>Path traced</h2><img id="out" alt="The path-traced image appears here"></div>`;
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const view = new FlowView({ container: $('view'), source: scenarioTimeline(goodsToPersonSpec()), autoplay: false });
view.renderAt(300);

const status = (text: string) => ($('status').textContent = text);
const onProgress = (p: PhotorealProgress) => {
  ($('progress') as HTMLProgressElement).value = p.fraction;
  status(`${p.frames > 1 ? `Frame ${p.frame + 1}/${p.frames}, ` : ''}${p.phase === 'prepare' ? 'preparing' : `${Math.floor(p.samples)}/${p.of} samples`} (${(p.elapsedMs / 1000).toFixed(1)} s)`);
};
// Only the width: the image keeps the live view's shape (and its camera exactly).
const common = () => ({
  width: 960,
  samples: Number(($('samples') as HTMLSelectElement).value),
  lighting: ($('light') as HTMLSelectElement).value as PhotorealLightingPreset,
  denoise: ($('denoise') as HTMLInputElement).checked,
  seed: 1,
  onProgress,
});

let controller: AbortController | null = null;
async function busy<T>(work: (signal: AbortSignal) => Promise<T>): Promise<T | undefined> {
  controller = new AbortController();
  for (const id of ['still', 'film']) ($(id) as HTMLButtonElement).disabled = true;
  ($('cancel') as HTMLButtonElement).disabled = false;
  try {
    return await work(controller.signal);
  } catch (e) {
    status(e instanceof Error ? `${e.name}: ${e.message}` : String(e));
    return undefined;
  } finally {
    controller = null;
    for (const id of ['still', 'film']) ($(id) as HTMLButtonElement).disabled = false;
    ($('cancel') as HTMLButtonElement).disabled = true;
  }
}

$('cancel').onclick = () => controller?.abort();

$('still').onclick = () =>
  busy(async (signal) => {
    const t = Number(($('t') as HTMLInputElement).value);
    const still = await renderPhotoreal(view, { ...common(), t, signal });
    ($('out') as HTMLImageElement).src = still.dataUrl;
    status(`Still at ${formatDuration(t)}: ${still.samples} samples, ${still.stats.meshes} meshes, ${(still.elapsedMs / 1000).toFixed(1)} s${still.seeded ? '' : ' (sampler not seeded)'}.`);
  });

let playing = 0;
$('film').onclick = () =>
  busy(async (signal) => {
    const start = Number(($('t') as HTMLInputElement).value);
    const frames: string[] = [];
    const film = await renderPhotorealFilm(view, {
      ...common(),
      samples: Math.min(64, common().samples),
      fps: 12,
      start,
      frames: 24,
      speed: 5,
      signal,
      sink: (f: PhotorealFrame) => {
        frames.push(f.dataUrl);
        ($('out') as HTMLImageElement).src = f.dataUrl;
      },
    });
    status(`Film: ${film.frames} frames at ${film.fps} fps from ${formatDuration(start)}, in ${(film.elapsedMs / 1000).toFixed(1)} s. Playing it back.`);
    // Play the frames back in a loop until the next render.
    const id = ++playing;
    let k = 0;
    const timer = setInterval(() => {
      if (id !== playing) return clearInterval(timer);
      ($('out') as HTMLImageElement).src = frames[k++ % frames.length]!;
    }, 1000 / film.fps);
  });

// For capture tools: render a film and send each frame to a function the tool put on window.
const w = window as unknown as Record<string, unknown>;
w.view = view;
w.photorealReady = Promise.resolve();
w.photorealFilm = (opts: Record<string, unknown>, sinkName: string) =>
  renderPhotorealFilm(view, {
    ...opts,
    fps: Number(opts.fps ?? 30),
    sink: (f: PhotorealFrame) => (w[sinkName] as (i: number, t: number, url: string) => Promise<void>)(f.index, f.t, f.dataUrl),
  } as never).then((r) => ({ frames: r.frames, fps: r.fps, seeded: r.seeded, elapsedMs: r.elapsedMs }));
