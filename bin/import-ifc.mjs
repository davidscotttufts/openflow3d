// `openflow3d import-ifc`: read an IFC building model (IFC2x3 or IFC4) into a
// layout file with the building beside it (walls, columns and racks as
// obstacles, doors with dock doors marked, spaces as zones, storeys), and
// optionally a .glb backdrop. Needs the optional package web-ifc. The file is
// read in pieces, so a large model is not held twice in memory. Called from
// bin/openflow3d.mjs, which checks the flags.
import { closeSync, fstatSync, openSync, readSync, writeFileSync } from 'node:fs';

/**
 * @param {object} o
 * @param {string} o.file                 the IFC file
 * @param {Record<string, any>} o.flags   the parsed flags
 * @param {(msg: string) => never} o.fail print and exit 1
 * @param {(k: string) => number | undefined} o.num a checked number flag
 */
export async function importIfcCommand({ file, flags, fail, num }) {
  // Loaded here, so the other commands never load the IFC reader.
  const { importIfc, backdropGlb } = await import('../dist/ifc/index.js');
  let origin;
  if (flags.origin !== undefined) {
    if (flags.origin === 'auto' || flags.origin === 'keep') origin = flags.origin;
    else {
      const p = flags.origin.split(',').map((s) => s.trim());
      if (p.length !== 3 || p.some((s) => !/^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/.test(s))) fail(`--origin must be auto, keep or x,y,z in metres (such as 512000,4100000,0), not "${flags.origin}"`);
      origin = p.map(Number);
    }
  }
  const maxTriangles = num('max-triangles');
  if (maxTriangles !== undefined && !(Number.isInteger(maxTriangles) && maxTriangles >= 12)) fail(`--max-triangles must be a whole number of at least 12, not ${flags['max-triangles']}`);
  const maxMb = num('max-mb');
  const maxSeconds = num('max-seconds');
  let fd;
  try {
    fd = openSync(file, 'r');
  } catch (e) {
    fail(`${file}: ${e.message}`);
  }
  try {
    const size = fstatSync(fd).size;
    const reader = {
      size,
      read(offset, length) {
        const buf = new Uint8Array(length);
        const n = readSync(fd, buf, 0, length, offset);
        return n === length ? buf : buf.subarray(0, n);
      },
    };
    let lastShown = 0;
    const r = await importIfc(reader, {
      backdrop: flags.backdrop !== undefined,
      ...(maxTriangles !== undefined ? { backdropOptions: { maxTriangles } } : {}),
      ...(origin !== undefined ? { origin } : {}),
      ...(maxMb !== undefined ? { maxBytes: Math.round(maxMb * 1024 * 1024) } : {}),
      ...(maxSeconds !== undefined ? { maxSeconds } : {}),
      onWarning: (m) => console.error(`⚠ ${file}: ${m}`),
      onProgress: (p) => {
        // A line every 10% on a terminal, for a large model.
        if (!process.stderr.isTTY || p.phase !== 'geometry' || p.total < 2000) return;
        const tenth = Math.floor((p.done / p.total) * 10);
        if (tenth > lastShown) {
          lastShown = tenth;
          console.error(`  ${tenth * 10}% of ${p.total} elements`);
        }
      },
    });
    const b = r.layout.building;
    // A point, and an outline of points, on one line each.
    const json = JSON.stringify(r.layout, null, 1)
      .replace(/\[[-\d.eE+,\s]*\]/g, (m) => m.replace(/\s+/g, ''))
      .replace(/\[(\s*\[[-\d.eE+,]*\],?)+\s*\]/g, (m) => m.replace(/\s+/g, ''));
    writeFileSync(flags.out, `${json}\n`);
    const docks = b.doors.filter((d) => d.dock).length;
    console.log(
      `${flags.out}: ${r.schema}, ${r.unit.name}s; ${b.storeys.length} storey${b.storeys.length === 1 ? '' : 's'}, ${b.obstacles.length} obstacles, ${b.doors.length} doors (${docks} dock door${docks === 1 ? '' : 's'}), ${b.zones.length} zones`,
    );
    if (r.offset.some((v) => v !== 0)) console.log(`  moved by (${r.offset.map((v) => -v).join(', ')}) m from the file's coordinates (--origin keep keeps them)`);
    if (flags.backdrop !== undefined) {
      writeFileSync(flags.backdrop, backdropGlb(r.backdrop));
      const bd = r.backdrop;
      console.log(`${flags.backdrop}: ${bd.meshes.length} meshes, ${bd.triangles} triangles${bd.boxed || bd.dropped ? ` (of ${bd.sourceTriangles}: ${bd.boxed} shapes as boxes, ${bd.dropped} left out)` : ''}`);
    }
    console.log(`Next: add conveyors and stations to ${flags.out}, then \`openflow3d import ${flags.out} -o scenario.json\`.`);
  } finally {
    closeSync(fd);
  }
}
