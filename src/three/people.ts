// People with "DNA": one MakeHuman figure (CC0, in examples/assets) varied per person. Two
// builds (man, woman) share a rig and clip names; each person gets a skin (four), a height
// (three), hair and clothes shades, all from a stable key, so the same layout always has the
// same people and a new layout gets a new mix.
import type { ModelSpec } from './models.js';
import { type Material, type Mesh, type MeshStandardMaterial, type Object3D, SRGBColorSpace, type Texture, TextureLoader } from 'three';

export const SEXES = ['male', 'female'] as const;
export const SKINS = ['african', 'asian', 'european', 'medium'] as const;
/** Heights in metres: short, average, tall (adults working on a warehouse floor). */
export const HEIGHTS = { male: [1.68, 1.77, 1.86], female: [1.56, 1.64, 1.72] } as const;
/** The figures as modelled (soles to top of the hair). */
const MODELLED = { male: 1.7, female: 1.56 };

/** A person's DNA, from a key. */
export interface Dna {
  sex: (typeof SEXES)[number];
  skin: (typeof SKINS)[number];
  height: 0 | 1 | 2;
  /** Hair shade 0..3 (dark to light); clothes shade 0..2. */
  hair: number;
  clothes: number;
}

/** Spread a key's bits so neighbouring keys give unrelated people. */
function mix(k: number): number {
  k = Math.imul(k ^ (k >>> 16), 0x7feb352d);
  k = Math.imul(k ^ (k >>> 15), 0x846ca68b);
  return (k ^ (k >>> 16)) >>> 0;
}

export function dnaOf(key: number): Dna {
  const h = mix(key);
  const skin = SKINS[(h >>> 1) % 4]!;
  return {
    sex: SEXES[h & 1]!,
    skin,
    height: ((h >>> 3) % 3) as 0 | 1 | 2,
    // Darker hair is more common for every skin; light hair only with the european skin.
    hair: skin === 'european' ? (h >>> 5) % 4 : (h >>> 5) % 2,
    clothes: (h >>> 7) % 3,
  };
}

const HAIR = [0.22, 0.38, 0.7, 1.0];
const CLOTHES: [number, number, number][] = [[1, 1, 1], [0.82, 0.88, 0.95], [1, 0.93, 0.82]];

/**
 * The `operator` model slot: both builds, varied per person. `base` is where the files are
 * (human-male.glb, human-female.glb and the skin-<sex>-<skin>.webp textures from
 * openflow3d's examples/assets; CC0). Clips: Walk, Work and Idle, by what each person is doing.
 *
 * ```ts
 * const models = await loadModels({ operator: peopleSlot('/assets/') });
 * ```
 */
export function peopleSlot(base: string): ModelSpec {
  const loader = new TextureLoader();
  const skins = new Map<string, Texture>();
  const skinTexture = (sex: string, skin: string) => {
    const k = `${sex}-${skin}`;
    let t = skins.get(k);
    if (!t) {
      t = loader.load(`${base}skin-${k}.webp`);
      t.colorSpace = SRGBColorSpace;
      t.flipY = false; // glTF texture convention
      skins.set(k, t);
    }
    return t;
  };
  // Copies share materials; people who look alike share the same replacements.
  const made = new Map<string, Material>();
  const variantOf = (m: MeshStandardMaterial, k: string, change: (c: MeshStandardMaterial) => void) => {
    let c = made.get(k);
    if (!c) {
      const n = m.clone();
      change(n);
      made.set(k, (c = n));
    }
    return c;
  };
  return {
    src: `${base}human-male.glb`,
    variants: [`${base}human-female.glb`],
    rotateY: 90,
    animation: { clip: 'Work', states: { walking: 'Walk', working: 'Work', idle: 'Idle', break: 'Idle', off: 'Idle' } },
    variant: (key) => (dnaOf(key).sex === 'male' ? 0 : 1),
    vary(copy: Object3D, key: number) {
      const d = dnaOf(key);
      copy.scale.setScalar(HEIGHTS[d.sex][d.height] / MODELLED[d.sex]);
      copy.traverse((o) => {
        const mesh = o as Mesh;
        if (!mesh.isMesh) return;
        const m = mesh.material as MeshStandardMaterial;
        if (m.name === 'skin') {
          mesh.material = variantOf(m, `skin:${d.sex}:${d.skin}`, (c) => (c.map = skinTexture(d.sex, d.skin)));
        } else if (m.name === 'hair' || m.name === 'brows') {
          mesh.material = variantOf(m, `${m.name}:${d.sex}:${d.hair}`, (c) => c.color.setScalar(HAIR[d.hair]!));
        } else if (m.name === 'clothes') {
          mesh.material = variantOf(m, `clothes:${d.sex}:${d.clothes}`, (c) => c.color.setRGB(...CLOTHES[d.clothes]!));
        }
      });
    },
  };
}
