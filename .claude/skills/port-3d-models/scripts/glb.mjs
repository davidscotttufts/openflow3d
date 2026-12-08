// Small GLB helpers shared by normalize.mjs and check-models.mjs: read and write
// a GLB's JSON chunk (the binary chunk is kept byte for byte), and measure the
// model in world space (node transforms applied), which `inspectGltf` does not.
import { readFileSync, writeFileSync } from 'node:fs';

const MAGIC = 0x46546c67; // "glTF"
const JSON_CHUNK = 0x4e4f534a;
const BIN_CHUNK = 0x004e4942;

/** Read a .glb file: { json, bin } (bin is the BIN chunk or null). */
export function readGlb(file) {
  const buf = readFileSync(file);
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (buf.byteLength < 20 || dv.getUint32(0, true) !== MAGIC) {
    const head = buf.subarray(0, 64).toString('utf8').trimStart();
    if (head.startsWith('{')) throw new Error(`${file} is a .gltf (JSON) file: pack it into one .glb first, e.g. npx @gltf-transform/cli copy ${file} out.glb`);
    throw new Error(`${file} is not a GLB file (no "glTF" header). Convert it first (see the port-3d-models skill).`);
  }
  if (dv.getUint32(4, true) !== 2) throw new Error(`${file}: only glTF 2.0 is supported`);
  let offset = 12;
  let json;
  let bin = null;
  while (offset + 8 <= buf.byteLength) {
    const length = dv.getUint32(offset, true);
    const type = dv.getUint32(offset + 4, true);
    const body = buf.subarray(offset + 8, offset + 8 + length);
    if (type === JSON_CHUNK) json = JSON.parse(body.toString('utf8'));
    else if (type === BIN_CHUNK) bin = body;
    offset += 8 + length;
  }
  if (!json) throw new Error(`${file}: GLB has no JSON chunk`);
  return { json, bin };
}

const pad4 = (n) => (n + 3) & ~3;

/** Write { json, bin } as a .glb file; returns the bytes. */
export function writeGlbFile(file, { json, bin }) {
  const jsonBytes = Buffer.from(JSON.stringify(json), 'utf8');
  const jsonLen = pad4(jsonBytes.length);
  const binLen = bin ? pad4(bin.length) : 0;
  const total = 12 + 8 + jsonLen + (bin ? 8 + binLen : 0);
  const out = Buffer.alloc(total);
  out.writeUInt32LE(MAGIC, 0);
  out.writeUInt32LE(2, 4);
  out.writeUInt32LE(total, 8);
  out.writeUInt32LE(jsonLen, 12);
  out.writeUInt32LE(JSON_CHUNK, 16);
  jsonBytes.copy(out, 20);
  out.fill(0x20, 20 + jsonBytes.length, 20 + jsonLen); // JSON is padded with spaces
  if (bin) {
    const at = 20 + jsonLen;
    out.writeUInt32LE(binLen, at);
    out.writeUInt32LE(BIN_CHUNK, at + 4);
    bin.copy(out, at + 8);
  }
  writeFileSync(file, out);
  return new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
}

// 4x4 column-major matrices, as glTF stores them.
export const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

export function multiply(a, b) {
  const o = new Array(16).fill(0);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
  return o;
}

export function compose(t = [0, 0, 0], q = [0, 0, 0, 1], s = [1, 1, 1]) {
  const [x, y, z, w] = q;
  const [sx, sy, sz] = s;
  return [
    (1 - 2 * (y * y + z * z)) * sx, 2 * (x * y + z * w) * sx, 2 * (x * z - y * w) * sx, 0,
    2 * (x * y - z * w) * sy, (1 - 2 * (x * x + z * z)) * sy, 2 * (y * z + x * w) * sy, 0,
    2 * (x * z + y * w) * sz, 2 * (y * z - x * w) * sz, (1 - 2 * (x * x + y * y)) * sz, 0,
    t[0], t[1], t[2], 1,
  ];
}

export function apply(m, [x, y, z]) {
  return [m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14]];
}

const nodeMatrix = (n) => (n.matrix ? n.matrix : compose(n.translation, n.rotation, n.scale));

/**
 * Each mesh's bounds in model units, from openflow3d's `inspectGltf` (which
 * de-quantizes KHR_mesh_quantization positions: normalized integers stand for
 * −1…1 or 0…1, and gltfpack puts the real scale in the node transforms).
 * `assets` is the imported openflow3d/assets module; `bytes` the whole file.
 */
export function meshBoundsOf(assets, bytes) {
  return assets.inspectGltf(bytes).meshes.map((m) => m.bounds ?? null);
}

/**
 * World-space bounds of the default scene, from each mesh's bounds (the 8
 * corners, transformed). Skinned meshes are measured in their bind pose.
 * `root` is an extra matrix applied above the scene (for previewing a fix).
 * `meshBounds` (from `meshBoundsOf`) gives each mesh's de-quantized bounds;
 * without it the raw POSITION min/max are used, and a file with quantized
 * positions is an error rather than a wrong size.
 */
export function worldBounds(json, root = IDENTITY, meshBounds = null) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  const scene = json.scenes?.[json.scene ?? 0];
  const roots = scene?.nodes ?? (json.nodes ?? []).map((_, i) => i);
  const seen = new Set();
  const visit = (i, parent) => {
    if (seen.has(i)) return; // a broken file with a cycle
    seen.add(i);
    const node = json.nodes?.[i];
    if (!node) return;
    const m = multiply(parent, nodeMatrix(node));
    if (node.mesh !== undefined) {
      const boxes = meshBounds
        ? [meshBounds[node.mesh]].filter(Boolean)
        : (json.meshes?.[node.mesh]?.primitives ?? []).map((p) => {
            const a = json.accessors?.[p.attributes?.POSITION];
            if (a?.normalized) throw new Error('quantized positions (KHR_mesh_quantization): measure with meshBoundsOf(assets, bytes)');
            return a?.min && a?.max ? a : null;
          }).filter(Boolean);
      for (const acc of boxes) {
        for (let c = 0; c < 8; c++) {
          const v = apply(m, [c & 1 ? acc.max[0] : acc.min[0], c & 2 ? acc.max[1] : acc.min[1], c & 4 ? acc.max[2] : acc.min[2]]);
          for (let k = 0; k < 3; k++) {
            min[k] = Math.min(min[k], v[k]);
            max[k] = Math.max(max[k], v[k]);
          }
        }
      }
    }
    for (const c of node.children ?? []) visit(c, m);
  };
  for (const r of roots) visit(r, root);
  if (!Number.isFinite(min[0])) return null;
  return { min, max, size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]] };
}

export const fmt = (v) => (Math.abs(v) >= 100 ? v.toFixed(0) : Math.abs(v) >= 1 ? v.toFixed(2) : v.toFixed(3));
export const fmt3 = (a) => a.map(fmt).join(' × ');
