// Reading the files of a zip archive (an FMU is one): stored and deflated
// entries, with the CRC checked. The inflate function is passed in (Node's
// zlib.inflateRawSync in openflow3d/cosim/node), so this file needs no Node
// module. Refused: ZIP64, encryption, other compression methods, paths that
// climb out of the folder (`..`, absolute paths, drive letters, backslashes),
// symbolic links, and archives past the size limits.
import { crc32 } from '../usd/zip.js';

/** One file read from an archive. */
export interface ZipFile {
  /** Its path inside the archive, with `/` between folders. */
  name: string;
  data: Uint8Array;
}

/** Sizes a zip archive is held to. */
export interface ZipLimits {
  /** Most entries. Default 10,000. */
  maxEntries?: number;
  /** Most bytes of all files together, unpacked. Default 1 GiB. */
  maxTotalBytes?: number;
}

/** Inflates raw deflate data; must not give more than `maxOutputLength` bytes. */
export type InflateRaw = (data: Uint8Array, maxOutputLength: number) => Uint8Array;

/** Thrown for an archive that is not a zip this reader accepts, or breaks a limit. */
export class ZipError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ZipError';
  }
}

/** True for a relative path that stays inside the folder it is unpacked into. */
export function safeZipPath(name: string): boolean {
  if (!name || name.length > 1024 || name.includes('\\') || name.includes('\0')) return false;
  if (name.startsWith('/') || /^[A-Za-z]:/.test(name)) return false;
  return name.split('/').every((part) => part !== '..');
}

/**
 * The files of a zip archive (folders are left out). Throws `ZipError` for an
 * archive it refuses; nothing is written anywhere.
 */
export function readZip(bytes: Uint8Array, inflateRaw: InflateRaw, limits: ZipLimits = {}): ZipFile[] {
  const maxEntries = limits.maxEntries ?? 10_000;
  const maxTotal = limits.maxTotalBytes ?? 1024 * 1024 * 1024;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = (o: number) => dv.getUint16(o, true);
  const u32 = (o: number) => dv.getUint32(o, true);
  // The end of central directory record: within the last 64 KiB + 22 bytes.
  let eocd = -1;
  for (let o = bytes.length - 22; o >= Math.max(0, bytes.length - 22 - 0xffff); o--) {
    if (u32(o) === 0x06054b50) {
      eocd = o;
      break;
    }
  }
  if (eocd < 0) throw new ZipError('not a zip archive (no end of central directory record)');
  const count = u16(eocd + 10);
  const cdSize = u32(eocd + 12);
  const cdOffset = u32(eocd + 16);
  if (count === 0xffff || cdOffset === 0xffffffff || cdSize === 0xffffffff) throw new ZipError('ZIP64 archives are not read');
  if (count > maxEntries) throw new ZipError(`the archive has ${count} entries, more than ${maxEntries}`);
  if (cdOffset + cdSize > eocd) throw new ZipError('the central directory runs past its end');
  const decoder = new TextDecoder('utf-8', { fatal: false });
  const out: ZipFile[] = [];
  const seen = new Set<string>();
  let total = 0;
  let p = cdOffset;
  for (let k = 0; k < count; k++) {
    if (p + 46 > eocd || u32(p) !== 0x02014b50) throw new ZipError(`central directory entry ${k + 1} is damaged`);
    const madeBy = u16(p + 4) >> 8;
    const flags = u16(p + 8);
    const method = u16(p + 10);
    const crc = u32(p + 16);
    const csize = u32(p + 20);
    const usize = u32(p + 24);
    const nlen = u16(p + 28);
    const xlen = u16(p + 30);
    const clen = u16(p + 32);
    const external = u32(p + 38);
    const local = u32(p + 42);
    const name = decoder.decode(bytes.subarray(p + 46, p + 46 + nlen));
    p += 46 + nlen + xlen + clen;
    if (!safeZipPath(name)) throw new ZipError(`entry ${JSON.stringify(name)} has an unsafe path (absolute, with .., a drive letter or a backslash)`);
    if (name.endsWith('/')) continue;
    if (madeBy === 3 && ((external >>> 16) & 0o170000) === 0o120000) throw new ZipError(`entry ${JSON.stringify(name)} is a symbolic link; links are not unpacked`);
    if (flags & 1) throw new ZipError(`entry ${JSON.stringify(name)} is encrypted`);
    if (method !== 0 && method !== 8) throw new ZipError(`entry ${JSON.stringify(name)} uses compression method ${method}; only stored (0) and deflate (8) are read`);
    if (seen.has(name)) throw new ZipError(`entry ${JSON.stringify(name)} appears twice`);
    seen.add(name);
    total += usize;
    if (total > maxTotal) throw new ZipError(`the archive unpacks to more than ${maxTotal} bytes`);
    if (local + 30 > bytes.length || u32(local) !== 0x04034b50) throw new ZipError(`the local header of ${JSON.stringify(name)} is damaged`);
    const start = local + 30 + u16(local + 26) + u16(local + 28);
    if (start + csize > bytes.length) throw new ZipError(`the data of ${JSON.stringify(name)} runs past the end of the archive`);
    const raw = bytes.subarray(start, start + csize);
    let data: Uint8Array;
    if (method === 0) {
      if (csize !== usize) throw new ZipError(`stored entry ${JSON.stringify(name)} has different packed and unpacked sizes`);
      data = raw;
    } else {
      try {
        data = inflateRaw(raw, usize);
      } catch (e) {
        throw new ZipError(`entry ${JSON.stringify(name)} does not inflate (${e instanceof Error ? e.message : String(e)})`);
      }
    }
    if (data.length !== usize) throw new ZipError(`entry ${JSON.stringify(name)} unpacks to ${data.length} bytes, not the ${usize} its header gives`);
    if (crc32(data) !== crc) throw new ZipError(`entry ${JSON.stringify(name)} fails its CRC check`);
    out.push({ name, data });
  }
  return out;
}
