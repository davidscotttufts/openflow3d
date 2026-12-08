#!/usr/bin/env node
// Normalise a GLB for openflow3d model slots: metres, +Y up, length along +X,
// standing on y = 0 with its base centred on the origin. The fix is one new root
// node (named "openflow3d-root") above the scene; meshes, skins, animations and
// the binary data are kept as they are, so it is lossless and can be re-run.
//
//   node normalize.mjs in.glb -o out.glb [--units auto|m|cm|mm|in|ft] [--scale n]
//        [--up y|z] [--forward x|-x|z|-z|auto] [--rotate-y deg] [--origin base|center|keep]
//        [--slot name] [--json]
//   node normalize.mjs in.glb --check [--slot name]     report only, write nothing
//
// Needs openflow3d built or installed (it imports openflow3d/assets).
import { basename } from 'node:path';
import { openflow3d } from './of3d.mjs';
import { IDENTITY, compose, fmt, fmt3, meshBoundsOf, multiply, readGlb, worldBounds as rawBounds, writeGlbFile } from './glb.mjs';
import { readFileSync } from 'node:fs';

const USAGE = `Usage: node normalize.mjs <in.glb> (-o <out.glb> | --check) [--units auto|m|cm|mm|in|ft] [--scale n]
       [--up y|z] [--forward x|-x|z|-z|auto] [--rotate-y deg] [--origin base|center|keep] [--slot name] [--json]`;
const UNITS = { m: 1, cm: 0.01, mm: 0.001, in: 0.0254, ft: 0.3048 };
const ROOT_NAME = 'openflow3d-root';

const args = process.argv.slice(2);
const opt = { units: 'm', up: 'y', forward: 'x', origin: 'base', rotateY: 0 };
let input;
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  const val = () => {
    const v = args[++i];
    if (v === undefined) die(`${a} needs a value\n${USAGE}`);
    return v;
  };
  if (a === '-o' || a === '--out') opt.out = val();
  else if (a === '--check') opt.check = true;
  else if (a === '--json') opt.json = true;
  else if (a === '--units') opt.units = val();
  else if (a === '--scale') opt.scale = Number(val());
  else if (a === '--up') opt.up = val();
  else if (a === '--forward') opt.forward = val();
  else if (a === '--rotate-y') opt.rotateY = Number(val());
  else if (a === '--origin') opt.origin = val();
  else if (a === '--slot') opt.slot = val();
  else if (a === '-h' || a === '--help') {
    console.log(USAGE);
    process.exit(0);
  } else if (a.startsWith('-')) die(`unknown option ${a}\n${USAGE}`);
  else if (!input) input = a;
  else die(`one input file only\n${USAGE}`);
}
if (!input || (!opt.out && !opt.check)) die(USAGE);
if (opt.units !== 'auto' && !(opt.units in UNITS)) die(`--units must be auto, ${Object.keys(UNITS).join(', ')}; not "${opt.units}"`);
if (opt.scale !== undefined && !(opt.scale > 0)) die('--scale must be a positive number (metres per file unit)');
if (!['y', 'z'].includes(opt.up)) die('--up must be y or z');
if (!['x', '-x', 'z', '-z', 'auto'].includes(opt.forward)) die('--forward must be x, -x, z, -z or auto');
if (!['base', 'center', 'keep'].includes(opt.origin)) die('--origin must be base, center or keep');
if (!Number.isFinite(opt.rotateY)) die('--rotate-y must be a number of degrees');

function die(msg) {
  console.error(msg);
  process.exit(1);
}

let assets;
try {
  assets = await openflow3d('assets');
} catch (e) {
  die(e.message);
}

let glb;
try {
  glb = readGlb(input);
} catch (e) {
  die(e.message);
}
const { json } = glb;
// Mesh bounds as openflow3d measures them (quantized positions de-quantized), so sizes are true.
let meshBounds;
try {
  meshBounds = meshBoundsOf(assets, new Uint8Array(readFileSync(input)));
} catch (e) {
  die(`${input}: ${e.message}`);
}
const worldBounds = (j, root) => rawBounds(j, root, meshBounds);

// Re-running: reuse our root node rather than nesting another one.
const scene = json.scenes?.[json.scene ?? 0];
if (!scene) die(`${input}: the file has no scene`);
let rootIndex = -1;
let existing = IDENTITY;
if (scene.nodes?.length === 1 && json.nodes[scene.nodes[0]]?.name === ROOT_NAME) {
  rootIndex = scene.nodes[0];
  const n = json.nodes[rootIndex];
  existing = n.matrix ?? compose(n.translation, n.rotation, n.scale);
  // Measured below with this matrix in place; the new fix goes on top of it.
  delete n.translation;
  delete n.rotation;
  delete n.scale;
  n.matrix = existing;
}

const before = worldBounds(json);
if (!before) die(`${input}: no mesh with position bounds in the default scene`);

// 1. Scale to metres.
let scale = opt.scale;
let unitNote = '';
if (scale === undefined) {
  if (opt.units === 'auto') {
    const d = Math.max(...before.size);
    const guess = d > 500 ? 'mm' : d > 60 ? 'cm' : 'm';
    scale = UNITS[guess];
    unitNote = `units guessed as ${guess} (largest side ${fmt(d)} file units); pass --units to be sure`;
  } else scale = UNITS[opt.units];
}

// 2. Rotations: Z-up to Y-up, then turn the length onto +X.
const quatX = (deg) => [Math.sin((deg * Math.PI) / 360), 0, 0, Math.cos((deg * Math.PI) / 360)];
const quatY = (deg) => [0, Math.sin((deg * Math.PI) / 360), 0, Math.cos((deg * Math.PI) / 360)];
let m = compose(undefined, undefined, [scale, scale, scale]);
if (opt.up === 'z') m = multiply(compose(undefined, quatX(-90)), m); // (x, y, z) -> (x, z, -y)
let yaw = { x: 0, '-x': 180, z: 90, '-z': -90 }[opt.forward];
if (opt.forward === 'auto') {
  const b = worldBounds(json, m);
  yaw = b.size[2] > b.size[0] * 1.05 ? 90 : 0;
}
yaw += opt.rotateY;
if (yaw % 360 !== 0) m = multiply(compose(undefined, quatY(yaw)), m);

// 3. Origin: base centred on (0, 0, 0), or the box centre.
const mid = worldBounds(json, m);
if (opt.origin !== 'keep') {
  const t = [-(mid.min[0] + mid.max[0]) / 2, opt.origin === 'base' ? -mid.min[1] : -(mid.min[1] + mid.max[1]) / 2, -(mid.min[2] + mid.max[2]) / 2];
  m = multiply(compose(t), m);
}
const after = worldBounds(json, m);

// Checks and advice, before and after.
const advice = [];
if (unitNote) advice.push(unitNote);
const big = Math.max(...after.size);
if (big > 60) advice.push(`largest side is ${fmt(big)} m after scaling: is the unit right? (--units mm|cm|in)`);
if (big < 0.05) advice.push(`largest side is ${fmt(big)} m after scaling: too small? (check --units / --scale)`);
if (opt.check) {
  if (Math.abs(before.min[1]) > 0.01 * Math.max(1, before.size[1])) advice.push(`does not stand on y = 0 (lowest y ${fmt(before.min[1])}): use --origin base`);
  const cx = (before.min[0] + before.max[0]) / 2;
  const cz = (before.min[2] + before.max[2]) / 2;
  if (Math.hypot(cx, cz) > 0.02 * Math.max(...before.size)) advice.push(`base is off-centre (centre x ${fmt(cx)}, z ${fmt(cz)}): use --origin base`);
  if (before.size[2] > before.size[0] * 1.05) advice.push('longer along z than x: openflow3d expects the length along +x (--forward z or -z, or --forward auto)');
  if (before.size[1] > Math.max(before.size[0], before.size[2]) * 1.5 && !/operator|station|lift|person|human/i.test(opt.slot ?? '')) advice.push('much taller than it is long: is it Z-up? (try --up z)');
}

// Slot-specific checks.
let tris;
const report = (bytes) => {
  const r = assets.inspectGltf(bytes);
  tris = r.triangles;
  return r;
};
async function slotAdvice(r) {
  if (!opt.slot) return;
  try {
    const three = await openflow3d('three');
    if (!three.isKnownSlot(opt.slot)) advice.push(`slot "${opt.slot}" is not one openflow3d draws. Known: ${three.MODEL_SLOTS.join(', ')}, and load:<kind>, node:<id>, vehicle:<kind>`);
  } catch {
    // three.js not installed: skip the slot-name check.
  }
  const isLoad = opt.slot === 'load' || opt.slot.startsWith('load:');
  if (isLoad && r.triangles > 1000) advice.push(`${r.triangles} triangles: loads should stay under 1,000 (thousands are drawn at once); add a simpler lod or decimate`);
  if (isLoad && r.textures.length > 1) advice.push(`${r.textures.length} textures: loads should have none or one small one`);
  if (!isLoad && r.triangles > 50000) advice.push(`${r.triangles} triangles: equipment should stay under 50,000; decimate or add lod levels`);
  if (opt.slot === 'operator' && (after.size[1] < 1.3 || after.size[1] > 2.2)) advice.push(`operator is ${fmt(after.size[1])} m tall: people are about 1.6-1.9 m`);
  if (['operator', 'station'].includes(opt.slot) && !r.animations.length) advice.push('no animation clips: the figure will stand still (fine for a station table)');
}

let outBytes;
if (!opt.check) {
  if (rootIndex < 0) {
    json.nodes ??= [];
    rootIndex = json.nodes.push({ name: ROOT_NAME, children: scene.nodes ?? [] }) - 1;
    scene.nodes = [rootIndex];
  }
  const total = multiply(m, existing);
  if (total.every((v, i) => Math.abs(v - IDENTITY[i]) < 1e-12)) delete json.nodes[rootIndex].matrix;
  else json.nodes[rootIndex].matrix = total;
  json.asset ??= { version: '2.0' };
  outBytes = writeGlbFile(opt.out, glb);
}
const r = report(outBytes ?? new Uint8Array(readFileSync(input)));
await slotAdvice(r);

if (opt.json) {
  console.log(JSON.stringify({ input, out: opt.out ?? null, scale, yaw, sizeBefore: before.size, sizeAfter: opt.check ? before.size : after.size, boundsAfter: opt.check ? before : after, triangles: tris, advice }, null, 2));
} else {
  console.log(`${basename(input)}: ${fmt3(before.size)} file units (x × y × z)`);
  if (!opt.check) console.log(`${basename(opt.out)}: ${fmt3(after.size)} m, y ${fmt(after.min[1])}..${fmt(after.max[1])}, scale ${scale}, turned ${yaw}° about y${opt.up === 'z' ? ', Z-up → Y-up' : ''}`);
  console.log(assets.formatReport(r));
  if (!opt.check || rootIndex >= 0) console.log('(the report\'s Bounds line and its unit advice ignore node transforms; the sizes above are in world space)');
  for (const a of advice) console.log(`! ${a}`);
}
