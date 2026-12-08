#!/usr/bin/env node
// Check a models.json (the file `openflow3d build --models` reads) before building a page:
// every slot is one openflow3d draws, every file exists and is a GLB, animation
// clips named in the slot exist in the file, LOD files exist, and each model is
// within the browser budgets in docs/assets.md. Sizes are measured in world space
// (node transforms applied). Exit code 1 when there is an error.
//
//   node check-models.mjs path/to/models.json [--scenario scenario.json] [--json]
//   --scenario: also check that every node:<id> slot names a node in that scenario
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { openflow3d } from './of3d.mjs';
import { fmt3, meshBoundsOf, readGlb, worldBounds } from './glb.mjs';

const argv = process.argv.slice(2);
const file = argv[0];
const asJson = argv.includes('--json');
const scenarioFile = argv.includes('--scenario') ? argv[argv.indexOf('--scenario') + 1] : undefined;
if (!file || file.startsWith('-') || (argv.includes('--scenario') && !scenarioFile)) {
  console.error('Usage: node check-models.mjs <models.json> [--scenario scenario.json] [--json]');
  process.exit(1);
}

let assets;
let three = null;
try {
  assets = await openflow3d('assets');
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
try {
  three = await openflow3d('three');
} catch {
  // three.js not installed: the slot names are checked against the list in docs/assets.md instead.
}
const MODEL_SLOTS = three?.MODEL_SLOTS ?? ['load', 'station', 'operator', 'vehicle', 'aisle.shuttle', 'aisle.lift', 'lift.vertical', 'track.roller', 'track.support'];
const PREFIXES = ['load:', 'node:', 'vehicle:'];
const known = (s) => (three ? three.isKnownSlot(s) : MODEL_SLOTS.includes(s) || PREFIXES.some((p) => s.startsWith(p) && s.length > p.length));

let models;
try {
  models = JSON.parse(readFileSync(file, 'utf8'));
} catch (e) {
  console.error(`${file}: ${e.message}`);
  process.exit(1);
}
const base = dirname(resolve(file));
/** Levenshtein distance, for "did you mean". */
function distance(a, b) {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}
let nodeIds = null;
if (scenarioFile) {
  try {
    nodeIds = new Set(JSON.parse(readFileSync(scenarioFile, 'utf8')).nodes.map((n) => n.id));
  } catch (e) {
    console.error(`${scenarioFile}: ${e.message}`);
    process.exit(1);
  }
}
const results = [];
let errors = 0;

for (const [slot, raw] of Object.entries(models)) {
  const spec = typeof raw === 'string' ? { src: raw } : raw;
  const out = { slot, errors: [], warnings: [] };
  results.push(out);
  const err = (m) => (out.errors.push(m), errors++);
  const warn = (m) => out.warnings.push(m);
  if (!known(slot)) {
    err(`unknown slot "${slot}": never drawn. Known: ${MODEL_SLOTS.join(', ')}, and ${PREFIXES.map((p) => `${p}<…>`).join(', ')}`);
    continue;
  }
  if (nodeIds && slot.startsWith('node:') && !nodeIds.has(slot.slice(5))) {
    const near = [...nodeIds].filter((id) => distance(id, slot.slice(5)) <= 2).slice(0, 5);
    err(`no node "${slot.slice(5)}" in ${scenarioFile}${near.length ? ` (did you mean ${near.join(', ')}?)` : ''}; ids change when a DXF is re-imported`);
  }
  if (!spec || typeof spec.src !== 'string') {
    err('needs "src": a .glb path relative to models.json');
    continue;
  }
  const isLoad = slot === 'load' || slot.startsWith('load:');
  const check = (src, label) => {
    const path = resolve(base, src);
    if (!existsSync(path)) return err(`${label}: ${src} does not exist`);
    let glb;
    try {
      glb = readGlb(path);
    } catch (e) {
      return err(`${label}: ${e.message}`);
    }
    const bytes = new Uint8Array(readFileSync(path));
    let report;
    try {
      report = assets.inspectGltf(bytes);
    } catch (e) {
      return err(`${label}: ${e.message}`);
    }
    const b = worldBounds(glb.json, undefined, meshBoundsOf(assets, bytes));
    const r = { src, triangles: report.triangles, textures: report.textures.length, animations: report.animations.map((a) => a.name), size: b?.size };
    if (!b) err(`${label}: no geometry`);
    if (isLoad && report.triangles > 1000) warn(`${label}: ${report.triangles} triangles; loads should stay under 1,000`);
    if (!isLoad && report.triangles > 50000) warn(`${label}: ${report.triangles} triangles; equipment should stay under 50,000`);
    if (b && Math.max(...b.size) > 60 && spec.scale === undefined) warn(`${label}: ${fmt3(b.size)} units: centimetres or millimetres? normalise it or set "scale"`);
    if (b && Math.abs(b.min[1]) > 0.02 * Math.max(1, b.size[1]) && !isLoad) warn(`${label}: lowest point is y = ${b.min[1].toFixed(3)}, not 0 (normalize.mjs --origin base)`);
    // `openflow3d build` refuses both (its pages fetch nothing); loadModels in code can take decoder paths.
    if (report.extensionsUsed.includes('KHR_texture_basisu')) err(`${label}: KTX2 textures: openflow3d build cannot embed them (in code, pass ktx2 { transcoderPath, renderer } to loadModels). Re-export with PNG/JPEG/WebP textures`);
    if (report.extensionsRequired.includes('KHR_draco_mesh_compression')) err(`${label}: Draco geometry: openflow3d build cannot embed it; use meshopt instead (npx -y gltfpack -i in.glb -o out.glb -cc)`);
    return r;
  };
  const main = check(spec.src, spec.src);
  out.model = main;
  const clips = main?.animations ?? [];
  const wanted = [spec.animation?.clip, ...Object.values(spec.animation?.states ?? {})].filter(Boolean);
  for (const c of wanted) if (main && !clips.includes(c)) err(`animation clip "${c}" is not in ${spec.src} (it has: ${clips.join(', ') || 'none'})`);
  for (const [i, l] of (spec.lod ?? []).entries()) {
    if (typeof l?.distance !== 'number') err(`lod[${i}] needs a "distance" in metres`);
    if (l?.src) check(l.src, `lod[${i}] ${l.src}`);
  }
  if (spec.variants?.length) warn('variants are not embedded by openflow3d build (only src and lod are); use them from code with loadModels');
  for (const v of spec.variants ?? []) if (typeof v === 'string') check(v, `variant ${v}`);
}

if (asJson) console.log(JSON.stringify({ file, errors, results }, null, 2));
else {
  for (const r of results) {
    const m = r.model;
    console.log(`${r.errors.length ? '✗' : '✓'} ${r.slot}${m ? `: ${m.src}, ${m.triangles} triangles${m.size ? `, ${fmt3(m.size)}` : ''}${m.animations.length ? `, clips ${m.animations.join(', ')}` : ''}` : ''}`);
    for (const e of r.errors) console.log(`  ✗ ${e}`);
    for (const w of r.warnings) console.log(`  ! ${w}`);
  }
  console.log(errors ? `${errors} error${errors > 1 ? 's' : ''}` : 'models.json OK');
}
process.exit(errors ? 1 : 0);
