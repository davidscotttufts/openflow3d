# Synthetic training data for cameras

`openflow3d/synth` labels what a camera sees in the 3D view, so you can train
detection and segmentation models on simulated scenes. NVIDIA Replicator does
this for Omniverse; this does it in the browser.

```ts
import { renderIdPass, cocoDataset } from 'openflow3d/synth';

const frames = [];
for (const t of [600, 1200, 1800]) {
  await view.seek(t);
  const shot = view.renderer.domElement.toDataURL('image/png'); // the RGB image
  // Leave out width and height: the ID pass then matches the canvas, so the
  // masks line up with the RGB image pixel for pixel.
  const { labels, width, height } = renderIdPass(view);
  frames.push({ file: `frame-${t}.png`, width, height, objects: labels });
}
const coco = cocoDataset(frames); // images, annotations (box, area, RLE mask), categories
```

**Image size.** The ID pass renders at the canvas size unless you give
`width` and `height`. If you want 1280 × 720 labels, size the canvas (or a
screenshot render) to 1280 × 720 as well; otherwise the boxes and masks are in a
different pixel grid from the RGB image.

**How the ID pass works.** `renderIdPass` draws the current frame twice into
an offscreen target:

1. The whole scene in black, so racks, conveyors and people hide what is
   behind them.
2. Every load as a box in its own colour.

Reading the pixels back gives, for each visible load:

- its visible area;
- a box in COCO `[x, y, width, height]`;
- a COCO run-length mask.

Each annotation also carries the load's id, kind and destination. A load
mostly hidden behind a rack keeps only its visible part. Loads smaller than
`minArea` pixels are dropped. `regionsFromIds` takes only `bottomUp` (true or
false) and `minArea` (0 or more); `cocoDataset` needs a different `file` for
each frame. Anything else throws naming it.

**Reproducibility.** The same scenario, seed, time and camera give the same
labels.

**Test.** In Chrome 159 on an Apple M5 (17 December 2026), on the
goods-to-person example at 15 minutes, framed with `view.frameAll()` at
2560 × 1440 pixels, 286 of 326 loads were visible. The rest were behind the
racks. Two passes gave identical labels.

**WebGL only.** On a WebGPU view (`createFlowView`) `renderIdPass` throws an
error saying so: three's WebGPU renderer can't read pixels back in one go.

The mask and COCO helpers (`regionsFromIds`, `cocoDataset`, `idColour`) don't
need WebGL and run in Node.
