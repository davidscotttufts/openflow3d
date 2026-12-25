# Splat backdrop of the real building

`openflow3d/splat` (experimental) shows a captured Gaussian splat of the real building behind a simulation, in a `FlowView`. A splat is a photo-like 3D capture made from a phone video or a scan: millions of small coloured blobs. It looks like the real hall, so people can see the planned equipment in the space they know.

What it does:

- Loads `.ply` (as 3D Gaussian Splatting trainers write it), `.splat`, `.ksplat` and `.spz`.
- Lines the splat up with the layout from three or more point pairs. It solves the scale, turn and move, and shows the error of each pair in metres.
- Saves that alignment in a small sidecar file with its own schema (`schema/splat-alignment-v1.json`).
- Cuts away the outside and the ceiling with a crop box.
- Draws the backdrop with an opacity and turns it on or off. In the plan view it is faded or hidden.
- Caps the work: a most-splats limit, decimation, a file-size limit, progress and cancel.
- Is never picked: clicks reach the loads and equipment through it.

Nothing else changes. The scenario format is not touched, no existing result changes, and no page script includes it.

## Install

Drawing splats needs one optional package, `@sparkjsdev/spark` (MIT licence), next to openflow3d and three.js:

```sh
npm install openflow3d three @sparkjsdev/spark@2.4.0
```

- openflow3d is tested with 2.4.0. Any version `>=2.4.0 <3.0.0` is accepted, with a console note when it is not 2.4.0.
- It is loaded with `import()` only when a backdrop is loaded.
- When the package is missing, `loadSplatBackdrop` throws a `SplatRendererMissingError` that says how to install it.
- When the package is the wrong version, or lacks a class or method openflow3d calls, it throws a `SplatRendererVersionError` that names what is wrong.
- A page that already loaded the package can pass it in: `loadSplatBackdrop(view, url, { spark })`.

The solver, the sidecar file, the `.ply` and `.splat` readers and the crop and caps do not need the package. They run in Node too, as the example below does.

The renderer draws with WebGL. A view drawn with the WebGPU renderer is refused with a clear error.

## Capture a building

Any app or scanner that exports Gaussian splats will do. Most work the same way:

1. **Light.** Turn the hall lights on and keep them steady. Avoid strong sun patches that move during the capture.
2. **Walk slowly.** Record a video (or many photos) walking the aisles, with the camera at chest height. Then walk a second loop with the camera tilted up to the roof and down to the floor. Overlap a lot: every spot should be seen from several places.
3. **Avoid moving things.** People, forklifts and doors that open make smudges. Capture in a quiet hour.
4. **Mark points to align on.** Column feet, floor corners and dock-door corners are good points. They are on the floor plan and easy to see in the splat. Pick points far apart: across the whole hall, not in one corner.
5. **Process and export.** Phone apps usually process in the cloud or on the device. Scanner software or a desktop trainer processes on a PC with a graphics card. Export as `.ply` (the 3DGS layout), `.spz` or `.splat`. `.spz` is about ten times smaller than `.ply`.
6. **Trim it.** A splat editor can delete the car park and the sky before you export. That makes the file smaller. openflow3d's crop box does the same at load time.

Captures from phone apps are often not in metres and not level: one unit may be anything. The alignment below takes care of that.

## Formats

| Format | Read by | Notes |
|---|---|---|
| `.ply` | openflow3d | Binary little-endian, the 3DGS layout: `x y z`, `f_dc_0..2`, `opacity`, `scale_0..2`, `rot_0..3`. View-dependent colour (`f_rest_*`) is ignored. A coloured point cloud is read as small round splats. |
| `.ply`, compressed | the renderer package | The packed "chunk" layout some splat editors write. |
| `.splat` | openflow3d | 32 bytes a splat. |
| `.ksplat` | the renderer package | |
| `.spz` | the renderer package | Gzip-compressed. |

- The format comes from the file name, or from the `format` option, or from the file's first bytes (`ply`, gzip).
- `.ply` and `.splat` are read in chunks, so a page stays responsive and a cancel is seen.
- The packed formats are read by the renderer package in a Web Worker, so only in a page.

## Line it up with the layout

Pick the same point on the splat and in the layout, three times or more. The layout is in metres with y up: the same coordinates as the scenario.

`solveAlignment(pairs)` finds the scale, rotation and translation that fits the pairs best, in the least-squares sense. It uses Horn's quaternion method for the rotation and Umeyama's formula for the scale.

It returns:

- `transform`: `layout = scale * rotate(splat) + translation`, with the rotation as a unit quaternion `[x, y, z, w]`;
- `residuals`: for each pair, the distance in metres between the moved splat point and its layout point;
- `rms` and `max` of the residuals.

How to read the residuals:

- One pair much larger than the others usually means that point was paired with the wrong one.
- Residuals of a few centimetres are normal picking error.
- Use `fixedScale: 1` when the capture is already in metres (as a laser scan is).
- Points in a line are refused: they cannot fix the rotation about that line.

```ts run
import { applyTransform, invertTransform, makeSplatAlignment, readSplatAlignment, selectSplats, solveAlignment, syntheticHall, transformSplats } from 'openflow3d/splat';

// An invented hall stands in for a capture: 40 × 24 m, columns on an 8 m grid.
const hall = syntheticHall({ seed: 1 });
// The "capture" is in other units and turned (as a phone app gives it).
const truth = { scale: 2.5, rotation: [0.5, 0.5, 0.5, 0.5] as [number, number, number, number], translation: [4, 0, -2] as [number, number, number] };
const capture = transformSplats(hall.splats, invertTransform(truth));

// Four points picked by eye: floor corners and a column foot, about 2 cm off.
const picks = [hall.corners[0]!, hall.corners[1]!, hall.corners[2]!, hall.columns[0]!];
const pairs = picks.map((layout, i) => ({
  label: `point ${i + 1}`,
  splat: applyTransform(invertTransform(truth), layout).map((v) => v + 0.008 * (i % 2 ? 1 : -1)) as [number, number, number],
  layout,
}));
const solved = solveAlignment(pairs);
console.log(`rms ${(solved.rms * 100).toFixed(1)} cm, worst ${(solved.max * 100).toFixed(1)} cm`);
if (solved.max > 0.1) throw new Error('alignment off');

// Save it as the sidecar file, with a crop box that cuts off the ceiling.
const file = makeSplatAlignment({ pairs, crop: { min: [-0.5, -0.5, -0.5], max: [40.5, 6, 24.5] }, splat: 'hall.ply' });
const json = JSON.stringify(file, null, 2);
const read = readSplatAlignment(json);

// What would be shown, under a cap of 4,000 splats.
const shown = await selectSplats(capture, { transform: read.transform, crop: read.crop ?? null, maxSplats: 4000 });
console.log(`${shown.total} splats, ${shown.inCrop} inside the crop box, ${shown.kept} shown`);
```

## The sidecar file

The alignment is saved next to the splat, for example `hall.ply` and `hall.alignment.json`. It is its own file, so the scenario format does not change.

```json
{
  "$schema": "https://github.com/davidscotttufts/openflow3d/schema/splat-alignment-v1.json",
  "version": 1,
  "splat": "hall.ply",
  "transform": { "scale": 2.38, "rotation": [-0.7076, -0.1062, 0.0706, 0.695], "translation": [3.11, -0.71, 2.39] },
  "pairs": [{ "label": "column 1 foot", "splat": [-6.22, 2.76, 1.93], "layout": [-12, 0, -5] }],
  "crop": { "min": [-12.2, -0.3, -5.2], "max": [24.2, 7.2, 15.2] },
  "opacity": 0.8
}
```

(The pairs are cut short here: a file needs three or more.)

- `version` must be 1. A file from a newer openflow3d is refused with a note saying so.
- `transform` is splat to layout. With `pairs` and no `transform`, the transform is solved from the pairs when the file is read.
- `pairs` are kept so the alignment can be checked and solved again. `label` says what each point is.
- `crop` is a box in layout metres. `opacity` is 0 to 1.
- `splat` and `note` are free text.
- Unknown fields are refused.

`readSplatAlignment` checks a file (an object or JSON text) and returns it with the residual of each pair. Every error names the field. `makeSplatAlignment` writes one from pairs or a transform, rounded to 0.1 mm. `examples/splat/hall-alignment.json` is a full example.

## In a page

<!-- ts-prelude
import type { Timeline } from 'openflow3d';
declare const container: HTMLElement;
declare const source: Timeline;
declare const bar: HTMLProgressElement;
declare function download(text: string): void;
-->

```ts
import { FlowView } from 'openflow3d/three';
import { loadSplatBackdrop, readSplatAlignment } from 'openflow3d/splat';

const view = new FlowView({ container, source });
const alignment = readSplatAlignment(await (await fetch('hall.alignment.json')).text());
const controller = new AbortController();
const backdrop = await loadSplatBackdrop(view, 'hall.spz', {
  alignment,
  maxSplats: 1_000_000,
  signal: controller.signal,
  onProgress: (p) => (bar.value = p.fraction),
});
backdrop.opacity = 0.7;
backdrop.visible = false; // on/off
backdrop.plan = 'hide'; // or 'fade' (default) or 'show'
await backdrop.setCrop({ min: [-12, -0.3, -5], max: [24, 6, 15] });
download(JSON.stringify(backdrop.toAlignmentFile('hall.spz'), null, 2));
```

- **Source.** A URL (fetched with progress, `fetchInit` for headers), an `ArrayBuffer`, a `Uint8Array` or a `File` from an input.
- **Alignment.** An alignment file (object or text) or a bare transform. Without one, the splat is drawn in its own coordinates.
- **`crop`, `opacity`.** These override the alignment file's.
- **`setAlignment`, `setCrop` and `setCaps`.** Each selects the splats again from the decoded file. `stats` says how many are in the file, inside the crop box, and shown.
- **Plan view.** The plan view looks down from above. Cutting the ceiling away with the crop box shows the floor. By default the backdrop is faded there (`planOpacity`, 0.35), so the equipment stays readable.
- **Not pickable.** The backdrop is added to the view's scene, not to its equipment, and none of its objects answer a raycast. Clicks and hovers reach loads and equipment as before, even inside the hall's walls.
- **`dispose()`.** Removes it. One renderer object is shared by the backdrops of a view, and is removed with the last one.

## Limits and performance

The caps, each an option with an error that names it:

| Option | Default | What it does |
|---|---|---|
| `maxBytes` | 512 MiB | Refuses a larger file. A URL is checked from its length header before download, and again while reading. |
| `maxFileSplats` | 20,000,000 | Refuses a file that holds more splats than this. |
| `maxSplats` | 1,500,000 | Most splats drawn. Over it, the least visible ones are left out: opacity times area. The same file always gives the same choice. |
| `decimate` | 1 | Keep this share of the splats after cropping (0.25 keeps a quarter, the least visible go first). |
| `lod` | false | Let the renderer build its level-of-detail tree: fewer splats far from the camera. |

- `onProgress` reports a phase (`renderer`, `download`, `decode`, `select`, `upload`, `done`) and a fraction from 0 to 1.
- `signal` cancels a load. The promise then rejects with an error named `AbortError`, and nothing is left in the scene.
- The renderer sorts splats by depth in a Web Worker, so the page keeps drawing while the camera moves.
- The decoded splats are kept in memory, about 44 bytes each, so the crop box can change without reading the file again.
- The default of 1.5 million is an assumption. It is about what a laptop's built-in graphics keeps at a usable frame rate. A desktop graphics card takes several million.

## Live camera view

A backdrop is part of the view's scene, so it shows in every view that draws that scene. That would include a live camera view (the real camera image over the 3D view, a separate roadmap item), where the camera image and the splat could be compared. openflow3d does not do anything special for that: it is not tested, and the camera's lens model is not applied to the splat.

## Example

`examples/browser/splat.html` (`npm run demo`) shows the goods-to-person layout inside an invented hall made of 60,000 splats. The hall is in other units and turned, as a phone capture would be. It is aligned from eight picked points with a few centimetres of error, and the page shows each point's residual. It has opacity, on/off, plan-view mode, crop and cap controls, and a progress bar with cancel. The hall is generated in the page: no capture is downloaded.

## API

| Export | What it is |
|---|---|
| `loadSplatBackdrop(view, source, options)` | Loads a backdrop into a FlowView; returns a `SplatBackdrop` |
| `solveAlignment(pairs, { fixedScale })` | The similarity transform and residuals from point pairs |
| `applyTransform`, `invertTransform`, `transformMatrix`, `alignmentResiduals`, `IDENTITY_TRANSFORM` | Working with a `SplatTransform` |
| `readSplatAlignment`, `makeSplatAlignment`, `splatAlignmentJsonSchema`, `SPLAT_ALIGNMENT_SCHEMA` | The sidecar file |
| `selectSplats(data, options)` | Crop and caps, without drawing |
| `decodePly`, `decodeSplat`, `encodeSplatFile`, `SplatFileError`, `SPLAT_FORMATS` | Plain splat files |
| `syntheticHall`, `transformSplats` | An invented hall for tests and examples, and moving splats |
| `loadSpark`, `SPARK_VERSION`, `SPARK_RANGE`, `SplatRendererMissingError`, `SplatRendererVersionError` | The optional renderer package |
| `DEFAULT_MAX_SPLATS`, `DEFAULT_MAX_BYTES` | The default caps |
