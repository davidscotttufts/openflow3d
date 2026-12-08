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
  const { labels, width, height } = renderIdPass(view, { width: 1280, height: 720 });
  frames.push({ file: `frame-${t}.png`, width, height, objects: labels });
}
const coco = cocoDataset(frames); // images, annotations (box, area, RLE mask), categories
```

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
`minArea` pixels are dropped.

**Reproducibility.** The same scenario, seed, time and camera give the same
labels.

**Test.** In Chrome, on the goods-to-person example at 15 minutes, 262 of 326
loads were visible. The rest were behind the racks. Two passes gave identical
labels.

The mask and COCO helpers (`regionsFromIds`, `cocoDataset`, `idColour`) don't
need WebGL and run in Node.
