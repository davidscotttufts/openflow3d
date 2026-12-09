// The parts of asset inspection the renderer needs at run time (loadModels
// checks a GLB's container before three.js parses it), apart from inspectGltf,
// which is an authoring tool: openflow3d.js leaves inspect.ts to
// openflow3d-tools.js (scripts/standalone-tools.mjs).

/** Units a file may be in, with metres per file unit. */
export const FILE_UNITS = { m: 1, cm: 0.01, mm: 0.001, in: 0.0254 } as const;
export type FileUnit = keyof typeof FILE_UNITS;

/**
 * What is wrong with a GLB file's container (truncated, a bad chunk), or null
 * when it looks whole (or is not a GLB at all: JSON glTF is checked elsewhere).
 */
export function glbProblem(data: Uint8Array): string | null {
  const n = data.byteLength;
  const dv = new DataView(data.buffer, data.byteOffset, n);
  if (n < 4 || dv.getUint32(0, true) !== 0x46546c67) return null;
  if (n < 20) return `GLB is truncated: ${n} bytes, too short for its header`;
  const version = dv.getUint32(4, true);
  if (version !== 2) return `GLB version ${version} is not supported (glTF 2.0 only)`;
  const total = dv.getUint32(8, true);
  if (n < total) return `GLB is truncated: its header says ${total} bytes, the file has ${n}`;
  const jsonLen = dv.getUint32(12, true);
  if (dv.getUint32(16, true) !== 0x4e4f534a) return 'GLB: first chunk is not JSON';
  if (20 + jsonLen > total) return `GLB is corrupt: its JSON chunk (${jsonLen} bytes) runs past the end of the file (${total} bytes)`;
  let p = 20 + jsonLen + ((4 - (jsonLen % 4)) % 4);
  while (p + 8 <= total) {
    const len = dv.getUint32(p, true);
    if (p + 8 + len > total) return `GLB is truncated: a chunk of ${len} bytes at offset ${p} runs past the end of the file (${total} bytes)`;
    p += 8 + len;
  }
  return null;
}
