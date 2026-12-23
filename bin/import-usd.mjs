// `openflow3d import-usd`: read an OpenUSD layout (a .usda text layer, or a
// .usdz package with a USDA root layer) into a layout file: the scenario nodes
// its prims carry (openflow3d:node), walls, columns and racks as obstacles, and
// the problems with their prim paths; optionally the scenario a stage from
// `usd --embed-scenario` carries, and a .glb backdrop of its static meshes.
// Reads only the one file it is given. Called from bin/openflow3d.mjs, which
// checks the flags.
import { readFileSync, writeFileSync } from 'node:fs';
import { importUsd, UsdImportError } from '../dist/usd/import/index.js';
import { backdropGlb } from '../dist/ifc/index.js';

/**
 * @param {object} o
 * @param {string} o.file                 the USD file
 * @param {Record<string, any>} o.flags   the parsed flags
 * @param {(msg: string) => never} o.fail print and exit 1
 * @param {(k: string) => number | undefined} o.num a checked number flag
 */
export function importUsdCommand({ file, flags, fail, num }) {
  const maxTriangles = num('max-triangles');
  if (maxTriangles !== undefined && !(Number.isInteger(maxTriangles) && maxTriangles >= 1)) fail(`--max-triangles must be a whole number of at least 1, not ${flags['max-triangles']}`);
  const maxMb = num('max-mb');
  const maxBytes = maxMb !== undefined ? Math.round(maxMb * 1024 * 1024) : undefined;
  let bytes;
  try {
    bytes = readFileSync(file);
  } catch (e) {
    fail(`${file}: ${e.message}`);
  }
  if (maxBytes !== undefined && bytes.length > maxBytes) fail(`${file}: ${(bytes.length / 1024 / 1024).toFixed(1)} MiB, larger than --max-mb ${maxMb}`);
  let r;
  try {
    r = importUsd(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength), {
      backdrop: flags.backdrop !== undefined,
      ...(maxTriangles !== undefined ? { maxTriangles } : {}),
      ...(maxBytes !== undefined ? { maxBytes } : {}),
    });
  } catch (e) {
    if (e instanceof UsdImportError) fail(`${file}: ${e.message.replace(/^importUsd: /, '')}`);
    throw e;
  }
  for (const p of r.problems) console.error(`${p.severity === 'error' ? '✗' : '⚠'} ${file} ${p.path}: ${p.message}`);
  if (flags.scenario !== undefined && !r.scenario) fail(`${file}: the stage carries no scenario (export it with \`openflow3d usd … --animate --embed-scenario\`); the layout was not written`);
  const json = JSON.stringify(r.layout, null, 1)
    .replace(/\[[-\d.eE+,\s]*\]/g, (m) => m.replace(/\s+/g, ''))
    .replace(/\[(\s*\[[-\d.eE+,]*\],?)+\s*\]/g, (m) => m.replace(/\s+/g, ''));
  writeFileSync(flags.out, `${json}\n`);
  const l = r.layout;
  const placed = l.nodes.filter((n) => n.position).length;
  console.log(
    `${flags.out}: ${r.stage.format.toUpperCase()}, ${r.stage.upAxis}-up, ${r.stage.metersPerUnit} m per unit; ${l.nodes.length} node${l.nodes.length === 1 ? '' : 's'} (${placed} placed), ${l.conveyors.length} conveyors, ${l.stations.length} stations, ${l.building.obstacles.length} obstacles`,
  );
  const unfollowed = r.references.filter((x) => !x.followed).length;
  if (unfollowed) console.log(`  ${unfollowed} reference${unfollowed === 1 ? '' : 's'} not followed (only the file itself is read)`);
  let invalid = false;
  if (flags.scenario !== undefined) {
    writeFileSync(flags.scenario, `${JSON.stringify(r.scenario, null, 2)}\n`);
    // The importer validates the scenario it rebuilds: its issues are the problems under scenario:.
    const issues = r.problems.filter((p) => p.path.startsWith('scenario:'));
    console.log(`${flags.scenario}: ${r.scenario.nodes.length} nodes`);
    if (issues.length) {
      invalid = true;
      console.error(`✗ ${flags.scenario} is not a valid scenario (${issues.length} problem${issues.length > 1 ? 's' : ''}): see above`);
    }
  }
  if (flags.backdrop !== undefined) {
    writeFileSync(flags.backdrop, backdropGlb(r.backdrop));
    console.log(`${flags.backdrop}: ${r.backdrop.meshes.length} meshes, ${r.backdrop.triangles} triangles${r.counts.animated ? ` (${r.counts.animated} animated meshes left out)` : ''}`);
  }
  if (invalid) process.exit(1);
}
