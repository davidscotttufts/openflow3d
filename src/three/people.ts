// People with "DNA": one MakeHuman figure (CC0, in examples/assets) varied per person. Two
// builds (man, woman) share a rig and clip names; each person gets a skin (four), a height
// (three), one of four outfits and four hairstyles, hair and clothes shades, all from a stable key, so the same layout always has the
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
  /**
   * Outfit 0..3 and hairstyle 0..3: the figure's `outfit_<n>` and `hair_<n>` meshes. Men: overalls,
   * T-shirt, denim shirt, work jacket; short cuts and an afro. Women: T-shirt, overalls, white
   * T-shirt, denim shirt; ponytail, bob, braid, short.
   */
  outfit: number;
  hairStyle: number;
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
  const sex = SEXES[h & 1]!;
  return {
    sex,
    skin,
    height: ((h >>> 3) % 3) as 0 | 1 | 2,
    // Darker hair is more common for every skin; light hair only with the european skin.
    hair: skin === 'european' ? (h >>> 5) % 4 : (h >>> 5) % 2,
    clothes: (h >>> 7) % 3,
    outfit: (h >>> 9) % 4,
    // The afro (the man's style 3) only with the african skin.
    hairStyle: (h >>> 11) % (sex === 'male' && skin !== 'african' ? 3 : 4),
  };
}

const HAIR = [0.22, 0.38, 0.7, 1.0];
const CLOTHES: [number, number, number][] = [[1, 1, 1], [0.82, 0.88, 0.95], [1, 0.93, 0.82]];

/** Accent colours of the humanoid robots (chest plate, knee caps, ear pods). */
const ACCENTS: [number, number, number][] = [[0.15, 0.36, 0.85], [0.95, 0.45, 0.08], [0.1, 0.62, 0.42]];
/** The robot as modelled (soles to top of the head). */
const ROBOT_HEIGHT = 1.71;

/**
 * Picks which people are humanoid robots so that `share` of them are, spread evenly in the
 * order people are first asked about (the order a view places them: station by station), not
 * clustered as independent coin flips would be. The same key always gets the same answer, and
 * the same layout placed in the same order gets the same robots.
 */
export function robotPicker(share: number): (key: number) => boolean {
  share = Math.min(1, Math.max(0, share));
  const seen = new Map<number, boolean>();
  let acc = -1;
  return (key) => {
    let r = seen.get(key);
    if (r === undefined) {
      // Start the count at a phase from the first key, so layouts differ in where robots begin.
      if (acc < 0) acc = (mix(key ^ 0x51ed270b) % 1000) / 1000;
      acc += share;
      r = share > 0 && acc >= 1;
      if (r) acc -= 1;
      seen.set(key, r);
    }
    return r;
  };
}

export interface PeopleOptions {
  /**
   * Fraction of the people who are humanoid robots (robot.glb, on the same rig and clips),
   * 0 to 1. Default 0. They are spread evenly through the crew and stations (see `robotPicker`), and stay the same for the same layout.
   */
  robots?: number;
  /** Where each file really is, for files that aren't in a folder by their own names (embedded in a page, say): gives a URL, or a model's bytes. Default `base` + the name. */
  file?: (name: string) => string | ArrayBuffer;
}

/**
 * The `operator` model slot: both builds, varied per person. `base` is where the files are
 * (human-male.glb, human-female.glb, robot.glb and the skin-<sex>-<skin>.webp textures from
 * openflow3d's examples/assets; CC0). Clips: Walk, Work and Idle, by what each person is doing.
 * A robot plays the same clips at the same pace as the people: it is never shown slower.
 *
 * ```ts
 * const models = await loadModels({ operator: peopleSlot('/assets/', { robots: 0.25 }) });
 * ```
 */
export function peopleSlot(base: string, opts: PeopleOptions = {}): ModelSpec {
  const share = Math.min(1, Math.max(0, opts.robots ?? 0));
  const isRobot = robotPicker(share);
  const at = opts.file ?? ((name: string) => base + name);
  const loader = new TextureLoader();
  const skins = new Map<string, Texture>();
  const skinTexture = (sex: string, skin: string) => {
    const k = `${sex}-${skin}`;
    let t = skins.get(k);
    if (!t) {
      t = loader.load(textureUrl(at(`skin-${k}.webp`)));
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
    src: at('human-male.glb'),
    variants: share > 0 ? [at('human-female.glb'), at('robot.glb')] : [at('human-female.glb')],
    rotateY: 90,
    animation: { clip: 'Work', states: { walking: 'Walk', working: 'Work', idle: 'Idle', break: 'Idle', off: 'Idle' } },
    variant: (key) => (isRobot(key) ? 2 : dnaOf(key).sex === 'male' ? 0 : 1),
    vary(copy: Object3D, key: number) {
      if (isRobot(key)) {
        const a = (mix(key) >>> 11) % ACCENTS.length;
        copy.scale.setScalar(1.75 / ROBOT_HEIGHT);
        copy.traverse((o) => {
          const mesh = o as Mesh;
          if (!mesh.isMesh) return;
          const m = mesh.material as MeshStandardMaterial;
          if (m.name === 'accent') mesh.material = variantOf(m, `accent:${a}`, (c) => c.color.setRGB(...ACCENTS[a]!));
        });
        return;
      }
      const d = dnaOf(key);
      copy.scale.setScalar(HEIGHTS[d.sex][d.height] / MODELLED[d.sex]);
      // One outfit and one hairstyle show; a figure without them (an older model) shows all it has.
      copy.traverse((o) => {
        const part = /^(outfit|hair)_(\d)/.exec(o.name);
        if (part) o.visible = Number(part[2]) === (part[1] === 'outfit' ? d.outfit : d.hairStyle);
      });
      copy.traverse((o) => {
        const mesh = o as Mesh;
        if (!mesh.isMesh || !mesh.visible) return;
        const m = mesh.material as MeshStandardMaterial;
        const item = /^(outfit|hair)_\d/.exec(mesh.name)?.[0] ?? /^(outfit|hair)_\d/.exec(mesh.parent?.name ?? '')?.[0] ?? '';
        if (m.name === 'skin') {
          mesh.material = variantOf(m, `skin:${d.sex}:${d.skin}`, (c) => (c.map = skinTexture(d.sex, d.skin)));
        } else if (m.name === 'hair' || m.name === 'brows') {
          mesh.material = variantOf(m, `${m.name}:${item}:${d.sex}:${d.hair}`, (c) => c.color.setScalar(HAIR[d.hair]!));
        } else if (m.name === 'clothes') {
          mesh.material = variantOf(m, `clothes:${item}:${d.sex}:${d.clothes}`, (c) => c.color.setRGB(...CLOTHES[d.clothes]!));
        }
      });
    },
  };
}

/** A URL for an image given as a URL or as bytes. */
function textureUrl(src: string | ArrayBuffer): string {
  return typeof src === 'string' ? src : URL.createObjectURL(new Blob([src]));
}
