// Reading a USDZ package: a zip archive whose files are stored (not
// compressed), as the USDZ specification asks. Only the central directory and
// the stored files are read; nothing is extracted to disk. Names that could
// leave the package (absolute, `..`, backslashes, drive letters) are refused.
import { crc32 } from '../zip.js';

export interface PackageFile {
  name: string;
  /** Stored files only: their bytes (a view into the package). */
  data?: Uint8Array;
  /** Why the file can't be read, when it can't (compressed, encrypted). */
  unreadable?: string;
}

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;

/** True for a name that stays inside the package. */
export function safeName(name: string): boolean {
  if (!name || name.length > 1024 || name.startsWith('/') || name.includes('\\') || /^[A-Za-z]:/.test(name) || name.includes('\0')) return false;
  return !name.split('/').some((p) => p === '..');
}

/**
 * The files of a zip archive, in central-directory order (the first is the
 * USDZ package's root layer). Throws on a damaged archive.
 */
export function readPackage(bytes: Uint8Array, maxFiles: number): PackageFile[] {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // The end-of-central-directory record: in the last 64 KiB + 22 bytes.
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 65535); i--) {
    if (dv.getUint32(i, true) === EOCD) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('not a zip archive (no end-of-central-directory record): the USDZ package is damaged');
  const count = dv.getUint16(eocd + 10, true);
  const cdSize = dv.getUint32(eocd + 12, true);
  const cdOffset = dv.getUint32(eocd + 16, true);
  if (count === 0xffff || cdOffset === 0xffffffff) throw new Error('the USDZ package is a 64-bit zip (over 4 GiB or 65535 files), which is not read');
  if (count > maxFiles) throw new Error(`the USDZ package has ${count} files, more than ${maxFiles}`);
  if (cdOffset + cdSize > eocd) throw new Error('the USDZ package is damaged (its directory runs past its end)');
  const out: PackageFile[] = [];
  const dec = new TextDecoder('utf-8', { fatal: false });
  let p = cdOffset;
  for (let n = 0; n < count; n++) {
    if (p + 46 > bytes.length || dv.getUint32(p, true) !== CENTRAL) throw new Error('the USDZ package is damaged (a directory entry is missing)');
    const flags = dv.getUint16(p + 8, true);
    const method = dv.getUint16(p + 10, true);
    const crc = dv.getUint32(p + 16, true);
    const csize = dv.getUint32(p + 20, true);
    const usize = dv.getUint32(p + 24, true);
    const nameLen = dv.getUint16(p + 28, true);
    const extraLen = dv.getUint16(p + 30, true);
    const commentLen = dv.getUint16(p + 32, true);
    const local = dv.getUint32(p + 42, true);
    const name = dec.decode(bytes.subarray(p + 46, p + 46 + nameLen));
    p += 46 + nameLen + extraLen + commentLen;
    if (!safeName(name)) throw new Error(`the USDZ package holds a file named ${JSON.stringify(name.slice(0, 80))}, which would leave the package; it is refused`);
    if (name.endsWith('/')) continue; // a folder entry
    if (flags & 1) {
      out.push({ name, unreadable: 'encrypted' });
      continue;
    }
    if (method !== 0) {
      out.push({ name, unreadable: 'compressed (USDZ files are stored uncompressed)' });
      continue;
    }
    if (local + 30 > bytes.length || dv.getUint32(local, true) !== LOCAL) throw new Error(`the USDZ package is damaged (no local header for ${name})`);
    const start = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
    if (csize !== usize || start + usize > bytes.length) throw new Error(`the USDZ package is damaged (${name} runs past its end)`);
    const data = bytes.subarray(start, start + usize);
    if (crc32(data) !== crc) throw new Error(`the USDZ package is damaged (${name} fails its checksum)`);
    out.push({ name, data });
  }
  return out;
}
