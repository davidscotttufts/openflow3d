// Erase the MakeHuman logos from the white T-shirt (male_casualsuit06) in packed people models.
// Inside each logo's box, pixels that are coloured or darker than the fabric around them take a
// wide median of the fabric; then every pixel in the box gets the fabric's tint, keeping its
// shading. Run after pack.mjs:
//   node scripts/people/no-logo.mjs examples/assets/human-male.glb examples/assets/human-female.glb
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer';
import sharp from 'sharp';

const TEXTURE = 'male_casualsuit06_diffuse';
const BOXES = [[195, 118, 100, 55], [450, 122, 195, 95], [745, 150, 30, 40]]; // back, front, a speck; x, y, w, h on the 1024 texture

async function clean(buf) {
  const img = sharp(buf);
  const { width, height } = await img.metadata();
  const s = width / 1024;
  const { data, info } = await img.clone().removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const ch = info.channels;
  for (const [bx, by, bw, bh] of BOXES) {
    const inBox = (gx, gy) => gx >= bx * s && gx < (bx + bw) * s && gy >= by * s && gy < (by + bh) * s;
    const pad = Math.round(40 * s);
    const x0 = Math.max(0, Math.round(bx * s) - pad), y0 = Math.max(0, Math.round(by * s) - pad);
    const w = Math.min(width - x0, Math.round(bw * s) + 2 * pad), h = Math.min(height - y0, Math.round(bh * s) + 2 * pad);
    const med = await sharp(data, { raw: info }).extract({ left: x0, top: y0, width: w, height: h }).median(Math.round(45 * s) | 1).raw().toBuffer();
    // The logo: coloured, or darker than the fabric's median.
    const mask = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      if (!inBox(x0 + x, y0 + y)) continue;
      const i = ((y0 + y) * width + x0 + x) * ch, j = (y * w + x) * 3;
      const r = data[i], g = data[i + 1], b = data[i + 2];
      const lum = (r + g + b) / 3, mlum = (med[j] + med[j + 1] + med[j + 2]) / 3;
      if (Math.max(r, g, b) - Math.min(r, g, b) > 18 || lum < mlum - 12) mask[y * w + x] = 1;
    }
    // Grow it 2 px so anti-aliased edges go too.
    const grown = mask.slice();
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (mask[y * w + x])
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
        const yy = y + dy, xx = x + dx;
        if (yy >= 0 && yy < h && xx >= 0 && xx < w) grown[yy * w + xx] = 1;
      }
    // The fabric's tint, from the light pixels around the box (not seams or shadows).
    const tint = [0, 0, 0];
    let n = 0;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      if (inBox(x0 + x, y0 + y)) continue;
      const i = ((y0 + y) * width + x0 + x) * ch, l = (data[i] + data[i + 1] + data[i + 2]) / 3;
      if (l < 150) continue;
      for (let c = 0; c < 3; c++) tint[c] += data[i + c] - l;
      n++;
    }
    for (let c = 0; c < 3; c++) tint[c] /= n || 1;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = ((y0 + y) * width + x0 + x) * ch, j = (y * w + x) * 3;
      if (grown[y * w + x]) for (let c = 0; c < 3; c++) data[i + c] = med[j + c];
      if (!inBox(x0 + x, y0 + y)) continue;
      const l = (data[i] + data[i + 1] + data[i + 2]) / 3;
      for (let c = 0; c < 3; c++) data[i + c] = Math.max(0, Math.min(255, Math.round(l + tint[c])));
    }
  }
  return sharp(data, { raw: info });
}

await MeshoptDecoder.ready;
await MeshoptEncoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });
for (const file of process.argv.slice(2)) {
  const doc = await io.read(file);
  const texture = doc.getRoot().listTextures().find((t) => t.getName() === TEXTURE);
  if (!texture) { console.log(`${file}: no ${TEXTURE}`); continue; }
  let image = texture.getImage();
  // Two passes: the first pass's median still carries some of the larger logo.
  for (let pass = 0; pass < 2; pass++) image = await (await clean(image)).webp({ quality: 82 }).toBuffer();
  texture.setImage(image);
  await io.write(file, doc);
  console.log(`${file}: ${TEXTURE} cleaned`);
}
