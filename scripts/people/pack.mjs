// Packs the people and the robot for examples/assets: rotation-only clips (they never fight the
// figure's proportions), meshopt, quantized; people get WebP textures at 1024 (hair at 512) and four
// skins per sex.
//
//   node scripts/people/pack.mjs <built-dir> <mpfb-skins-dir> [out-dir = examples/assets]
//
// <built-dir> holds human-male.glb, human-female.glb and robot.glb from the Blender scripts.
// <mpfb-skins-dir> is MPFB's data/skins folder (the MakeHuman system skins, CC0).
// Needs: npm i --no-save @gltf-transform/core @gltf-transform/extensions @gltf-transform/functions meshoptimizer sharp
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS, EXTMeshoptCompression } from '@gltf-transform/extensions';
import { dedup, prune, quantize, reorder, resample, simplify, textureCompress, weld } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';
import sharp from 'sharp';

const [IN, SKINS, OUT = new URL('../../examples/assets', import.meta.url).pathname] = process.argv.slice(2);
if (!IN || !SKINS) {
  console.error('usage: node scripts/people/pack.mjs <built-dir> <mpfb-skins-dir> [out-dir]');
  process.exit(1);
}
await Promise.all([MeshoptEncoder.ready, MeshoptDecoder.ready, MeshoptSimplifier.ready]);
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });

async function pack(name, credit, transforms) {
  const doc = await io.read(`${IN}/${name}.glb`);
  const root = doc.getRoot();
  for (const m of root.listMaterials()) {
    const n = m.getName();
    if (n === 'hair' || n === 'brows') {
      m.setAlphaMode('MASK');
      m.setAlphaCutoff(0.4);
      m.setDoubleSided(true);
    } else m.setAlphaMode('OPAQUE');
  }
  for (const a of root.listAnimations())
    for (const c of a.listChannels())
      if (c.getTargetPath() !== 'rotation') {
        c.getSampler()?.dispose();
        c.dispose();
      }
  await doc.transform(...transforms(doc), reorder({ encoder: MeshoptEncoder }), quantize());
  doc.createExtension(EXTMeshoptCompression).setRequired(true).setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.QUANTIZE });
  root.getAsset().extras = { credit };
  await io.write(`${OUT}/${name}.glb`, doc);
  console.log(name, root.listAnimations().map((a) => a.getName()).join(' '));
}

const people = 'Made with MakeHuman / MPFB (makehumancommunity.org): base mesh, proxy, clothes, hair, skins and eyes from the MakeHuman system assets, CC0 1.0. Rig: MakeHuman game_engine. Idle, Walk and Work motions and packing by openflow3d (CC0).';
for (const sex of ['male', 'female']) {
  await pack(`human-${sex}`, people, (doc) => {
    for (const m of doc.getRoot().listMaterials()) {
      m.setRoughnessFactor(m.getName() === 'eyes' ? 0.2 : 0.8);
      m.setMetallicFactor(0);
    }
    return [weld(), simplify({ simplifier: MeshoptSimplifier, ratio: 0.55, error: 0.002 }), resample(), dedup(), prune(),
      // Hair is seen small and its textures are the heaviest: 512 is enough.
      textureCompress({ encoder: sharp, targetFormat: 'webp', pattern: /^(short|afro|ponytail|bob|braid)/, resize: [512, 512], quality: 82 }),
      textureCompress({ encoder: sharp, targetFormat: 'webp', resize: [1024, 1024], quality: 82 })];
  });
  // Skins: african, east asian, european, and a medium tone (latino / middle eastern) from the european skin.
  const src = { african: `young_african_${sex}/young_darkskinned_${sex}_diffuse.png`, asian: `young_asian_${sex}/young_lightskinned_${sex}_diffuse3.png`, european: `young_caucasian_${sex}/young_lightskinned_${sex}_diffuse.png` };
  for (const [skin, f] of Object.entries(src)) await sharp(`${SKINS}/${f}`).resize(1024, 1024).webp({ quality: 82 }).toFile(`${OUT}/skin-${sex}-${skin}.webp`);
  await sharp(`${SKINS}/${src.european}`).resize(1024, 1024).modulate({ brightness: 0.74, saturation: 1.15, hue: -4 }).webp({ quality: 82 }).toFile(`${OUT}/skin-${sex}-medium.webp`);
}
await pack('robot', 'Humanoid robot by openflow3d (CC0 1.0), on the MakeHuman game_engine rig (CC0); the same Idle, Walk and Work motions as the people.', () => [weld(), resample(), dedup(), prune()]);
