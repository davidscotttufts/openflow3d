// A USDZ package: a zip archive whose files are stored (not compressed) and
// whose data each start on a 64-byte boundary, as the USDZ specification asks,
// so a USD reader can map them straight from the file. No dependency.

let table: Uint32Array | null = null;

/** CRC-32 (the zip polynomial) of some bytes. */
export function crc32(data: Uint8Array): number {
  if (!table) {
    table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = table[(c ^ data[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Where each file's data starts must be a multiple of this (USDZ specification). */
export const USDZ_ALIGN = 64;
/** The extra field that pads a local header out to the boundary: an id no zip tool gives meaning to. */
const PAD_ID = 0x1986;
/** Most a zip without the 64-bit extension holds. */
const ZIP_MAX = 0xffffffff;

/**
 * Pack files into a USDZ package: a zip archive with every file stored
 * uncompressed and its data 64-byte aligned. The first file is the stage a USD
 * reader opens, so give the `.usda` or `.usdc` layer first. Names must be
 * relative paths of plain ASCII letters, digits, `_`, `-`, `.` and `/`.
 * Same files in, same bytes out (the date in every header is 1 January 1980).
 *
 * ```ts
 * const bytes = packUSDZ([['scene.usda', usdaText]]);
 * ```
 */
export function packUSDZ(files: ReadonlyArray<readonly [string, string | Uint8Array]>): Uint8Array {
  if (!Array.isArray(files) || !files.length) throw new TypeError('packUSDZ: files must be a non-empty list of [name, data] pairs');
  const seen = new Set<string>();
  const enc = new TextEncoder();
  const entries = files.map((f, i) => {
    if (!Array.isArray(f) || f.length !== 2) throw new TypeError(`packUSDZ: files[${i}] must be a [name, data] pair`);
    const [name, data] = f;
    if (typeof name !== 'string' || !/^[A-Za-z0-9_][A-Za-z0-9_.\-/]*$/.test(name) || name.includes('..') || name.endsWith('/'))
      throw new TypeError(`packUSDZ: files[${i}] has the name ${JSON.stringify(name)}; use a relative path of ASCII letters, digits, _ - . and /`);
    if (seen.has(name)) throw new TypeError(`packUSDZ: the name "${name}" is given twice`);
    seen.add(name);
    if (i === 0 && !/\.usd[ac]?$/.test(name)) throw new TypeError(`packUSDZ: the first file is the stage a reader opens and must be .usda, .usdc or .usd, not "${name}"`);
    const bytes = typeof data === 'string' ? enc.encode(data) : data instanceof Uint8Array ? data : null;
    if (!bytes) throw new TypeError(`packUSDZ: the data of "${name}" must be a string or a Uint8Array`);
    return { name: enc.encode(name), bytes, crc: crc32(bytes) };
  });
  // Lay out the local headers, padding each so its data starts on the boundary.
  let offset = 0;
  const placed = entries.map((e) => {
    const head = 30 + e.name.length;
    let pad = (USDZ_ALIGN - ((offset + head) % USDZ_ALIGN)) % USDZ_ALIGN;
    // An extra field needs 4 bytes for its id and length.
    if (pad > 0 && pad < 4) pad += USDZ_ALIGN;
    const at = offset;
    offset += head + pad + e.bytes.length;
    return { ...e, at, pad };
  });
  const central = placed.reduce((n, e) => n + 46 + e.name.length + e.pad, 0);
  const total = offset + central + 22;
  if (offset > ZIP_MAX || placed.length > 0xffff) throw new RangeError(`packUSDZ: ${placed.length} files of ${offset} bytes are more than a zip without the 64-bit extension can hold (4 GiB, 65,535 files)`);
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  const DOS_DATE = (0 << 9) | (1 << 5) | 1; // 1980-01-01
  const header = (p: number, e: (typeof placed)[number], local: boolean): number => {
    dv.setUint32(p, local ? 0x04034b50 : 0x02014b50, true);
    let q = p + 4;
    if (!local) (dv.setUint16(q, 20, true), (q += 2)); // made by
    dv.setUint16(q, 20, true); // version needed: 2.0
    dv.setUint16(q + 2, 0, true); // flags
    dv.setUint16(q + 4, 0, true); // stored
    dv.setUint16(q + 6, 0, true); // time
    dv.setUint16(q + 8, DOS_DATE, true);
    dv.setUint32(q + 10, e.crc, true);
    dv.setUint32(q + 14, e.bytes.length, true);
    dv.setUint32(q + 18, e.bytes.length, true);
    dv.setUint16(q + 22, e.name.length, true);
    dv.setUint16(q + 24, e.pad, true);
    q += 26;
    if (!local) {
      dv.setUint16(q, 0, true); // comment length
      dv.setUint16(q + 2, 0, true); // disk
      dv.setUint16(q + 4, 0, true); // internal attributes
      dv.setUint32(q + 6, 0, true); // external attributes
      dv.setUint32(q + 10, e.at, true);
      q += 14;
    }
    out.set(e.name, q);
    q += e.name.length;
    if (e.pad) {
      dv.setUint16(q, PAD_ID, true);
      dv.setUint16(q + 2, e.pad - 4, true);
    }
    return q + e.pad;
  };
  for (const e of placed) {
    const p = header(e.at, e, true);
    out.set(e.bytes, p);
  }
  let p = offset;
  for (const e of placed) p = header(p, e, false);
  dv.setUint32(p, 0x06054b50, true);
  dv.setUint16(p + 8, placed.length, true);
  dv.setUint16(p + 10, placed.length, true);
  dv.setUint32(p + 12, central, true);
  dv.setUint32(p + 16, offset, true);
  return out;
}
