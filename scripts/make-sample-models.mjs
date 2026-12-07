// Writes small procedural sample models (GLB) to examples/assets/ for the demos and docs.
// They show the model-slot conventions: models face +x, stand on y = 0, units in metres.
import { build } from 'esbuild';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'node_modules/.cache/glb-writer.mjs');
await build({ entryPoints: [join(root, 'src/assets/glb.ts')], bundle: true, platform: 'node', format: 'esm', outfile: out, logLevel: 'error' });
const { writeGlb, boxMesh } = await import(pathToFileURL(out).href);

const dir = join(root, 'examples/assets');
mkdirSync(dir, { recursive: true });
const save = (name, bytes) => {
  writeFileSync(join(dir, name), bytes);
  console.log(`examples/assets/${name}  ${bytes.byteLength} bytes`);
};
const grey = (v) => [v, v, v];

// Tote, 0.6 × 0.32 × 0.4 m: base, four walls, a rim and hand holes suggested by darker blocks.
// Light grey so the load colour (instance colour) tints it.
const L = 0.3, W = 0.2, H = 0.32, t = 0.015;
save(
  'tote.glb',
  writeGlb([
    boxMesh('base', [-L, 0, -W], [L, 0.02, W], { color: grey(0.8) }),
    boxMesh('wall-front', [L - t, 0, -W], [L, H, W], { color: grey(0.95) }),
    boxMesh('wall-back', [-L, 0, -W], [-L + t, H, W], { color: grey(0.95) }),
    boxMesh('wall-left', [-L, 0, -W], [L, H, -W + t], { color: grey(0.92) }),
    boxMesh('wall-right', [-L, 0, W - t], [L, H, W], { color: grey(0.92) }),
    // Open top: the rim is four thin edges around it.
    boxMesh('rim-front', [L - 0.005, H - 0.025, -W - 0.01], [L + 0.01, H, W + 0.01], { color: grey(0.7) }),
    boxMesh('rim-back', [-L - 0.01, H - 0.025, -W - 0.01], [-L + 0.005, H, W + 0.01], { color: grey(0.7) }),
    boxMesh('rim-left', [-L - 0.01, H - 0.025, -W - 0.01], [L + 0.01, H, -W + 0.005], { color: grey(0.7) }),
    boxMesh('rim-right', [-L - 0.01, H - 0.025, W - 0.005], [L + 0.01, H, W + 0.01], { color: grey(0.7) }),
    boxMesh('handle-front', [L, H - 0.09, -0.07], [L + 0.004, H - 0.05, 0.07], { color: grey(0.25) }),
    boxMesh('handle-back', [-L - 0.004, H - 0.09, -0.07], [-L, H - 0.05, 0.07], { color: grey(0.25) }),
  ]),
);

// Picker, 1.75 m, facing -x (toward the station table), arms reaching in a 3 s pick cycle.
const skin = [0.88, 0.75, 0.62];
const vest = [0.98, 0.72, 0.1];
const dark = [0.2, 0.23, 0.28];
const q = (deg) => {
  const r = (deg * Math.PI) / 360;
  return [0, 0, Math.sin(r), Math.cos(r)];
};
const reach = [0, -20, -75, -60, -75, -20, 0];
const times = [0, 0.4, 1.0, 1.5, 2.0, 2.6, 3.0];
const armKeys = reach.flatMap(q);
save(
  'picker.glb',
  writeGlb(
    [
      boxMesh('legs', [-0.11, 0, -0.16], [0.11, 0.86, 0.16], { color: dark }),
      boxMesh('torso', [-0.13, 0.86, -0.21], [0.13, 1.42, 0.21], { color: vest, roughness: 0.7 }),
      boxMesh('head', [-0.1, 1.48, -0.09], [0.1, 1.72, 0.09], { color: skin }),
      boxMesh('neck', [-0.05, 1.42, -0.05], [0.05, 1.49, 0.05], { color: skin }),
      boxMesh('arm-left', [-0.05, -0.58, -0.05], [0.05, 0, 0.05], { color: vest, translation: [0, 1.38, -0.26] }),
      boxMesh('arm-right', [-0.05, -0.58, -0.05], [0.05, 0, 0.05], { color: vest, translation: [0, 1.38, 0.26] }),
    ],
    [
      {
        name: 'pick',
        channels: [
          { mesh: 4, path: 'rotation', times, values: armKeys },
          { mesh: 5, path: 'rotation', times, values: armKeys },
        ],
      },
    ],
  ),
);

// Shuttle, 1 × 0.14 × 0.8 m: chassis, load deck, telescopic arms, wheels.
save(
  'shuttle.glb',
  writeGlb([
    boxMesh('chassis', [-0.5, 0.02, -0.4], [0.5, 0.11, 0.4], { color: [0.18, 0.2, 0.24], metalness: 0.4, roughness: 0.4 }),
    boxMesh('deck', [-0.36, 0.11, -0.34], [0.36, 0.125, 0.34], { color: grey(0.55), metalness: 0.6, roughness: 0.35 }),
    boxMesh('arm-a', [-0.42, 0.11, -0.36], [0.42, 0.14, -0.33], { color: [0.95, 0.75, 0.1], metalness: 0.3 }),
    boxMesh('arm-b', [-0.42, 0.11, 0.33], [0.42, 0.14, 0.36], { color: [0.95, 0.75, 0.1], metalness: 0.3 }),
    ...[-0.42, 0.42].flatMap((x) => [-0.41, 0.41].map((z, i) => boxMesh(`wheel-${x}-${i}`, [x - 0.04, 0, z - 0.02], [x + 0.04, 0.06, z + 0.02], { color: grey(0.1) }))),
  ]),
);

// Lift carriage, 0.8 × 0.12 × 0.66 m: platform with side guides.
save(
  'lift.glb',
  writeGlb([
    boxMesh('platform', [-0.4, 0, -0.33], [0.4, 0.06, 0.33], { color: [0.36, 0.4, 0.45], metalness: 0.5, roughness: 0.4 }),
    boxMesh('guide-a', [-0.4, 0.06, -0.33], [0.4, 0.12, -0.3], { color: [0.95, 0.75, 0.1] }),
    boxMesh('guide-b', [-0.4, 0.06, 0.3], [0.4, 0.12, 0.33], { color: [0.95, 0.75, 0.1] }),
  ]),
);
