// An animated OpenUSD film of the invented distribution centre: one minute
// (240 to 300 s of simulation) at 30 frames a second, with the forklifts
// coloured by what they are doing. Open the file in usdview, Omniverse,
// Blender or Houdini and press play (docs/usd-webgpu.md).
// Run with:  npm run build && node examples/usd/film.mjs [out.usdz]
import { readFileSync, writeFileSync } from 'node:fs';
import { estimateAnimatedUSD, exportAnimatedUSD, packUSDZ } from '../../dist/usd/index.js';

const scenario = JSON.parse(readFileSync(new URL('../scenarios/distribution-centre.json', import.meta.url), 'utf8'));
const opts = { start: 240, end: 300, fps: 30, states: true };
const out = process.argv[2] ?? 'distribution-centre.usdz';

const size = estimateAnimatedUSD(scenario, opts);
console.log(`about ${(size.bytes / 1024 / 1024).toFixed(1)} MiB for ${size.frames} frames`);

const film = exportAnimatedUSD(scenario, opts);
writeFileSync(out, out.endsWith('.usda') ? film.usda : packUSDZ([['scene.usda', film.usda]]));
console.log(`${out}: ${film.frames} frames, ${film.loads} loads, ${film.moving} moving parts, ${film.still} still parts`);
