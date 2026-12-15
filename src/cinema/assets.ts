// The files a cinema script names: models that replace the built-in truck,
// forklift, people or equipment, the theme's logo and surface pictures. They
// are loaded before the script is put on a view, from a folder of the
// caller's, so a company's own models never have to be published with the
// film. Each model's own credit line is read from the file and handed back.
import { Group, type Object3D, type Texture, TextureLoader, SRGBColorSpace } from 'three';
import { peopleSlot } from '../three/people.js';
import { ModelLibrary, type ModelSource, type ModelSpec, fitModel, loadModels } from '../three/models.js';
import { type CinemaModelSpec, type CinemaScript, PEOPLE_FILES, modelCredit } from './script.js';
import { SURFACE_NAMES, type SurfaceName, themeColors } from './theme.js';
import { vested } from './vest.js';
import { type TractorModel, tractorFrom } from './truck.js';

/** A credit to show with the film: a model's licence may ask for it. */
export interface ModelCredit {
  /** The model's key in the script. */
  key: string;
  file: string;
  credit: string;
}

/** A trailer from a model file: its rear doors at the origin, front along +X. */
export interface TrailerModel {
  object: Object3D;
  /** Names of the parts that turn see-through (walls and roof). */
  shell: string[];
}

/** Everything a script's files gave. Pass it to `applyCinemaScript`. */
export interface CinemaAssets {
  /** Models for the view's own slots (`vehicle:forklift`, `load:pallet`, `node:<id>`...), and the people. */
  library: ModelLibrary;
  tractor: TractorModel | null;
  trailer: TrailerModel | null;
  /** Where the forklift model carries a load, and the part that lifts it. */
  forklift: { reach?: number; forks?: string | number };
  logo: { texture: Texture; aspect: number } | null;
  surfaces: Partial<Record<SurfaceName, Texture>>;
  credits: ModelCredit[];
}

export interface CinemaAssetOptions {
  /** The folder the script's file names are in, as a URL ending in "/". Default '' (beside the page). */
  base?: string;
  /** Gives each named file instead: its URL, or its bytes. */
  file?: (name: string) => string | ArrayBuffer;
  /** Decode meshopt-compressed models (WebAssembly). Default true. */
  meshopt?: boolean;
}

/** Short keys for the view's own model slots. */
const ALIASES: Readonly<Record<string, string>> = { forklift: 'vehicle:forklift', agv: 'vehicle:agv', person: 'operator', pallet: 'load:pallet', case: 'load:case' };
/** Load every file a script names. */
export async function loadCinemaAssets(script: CinemaScript, o: CinemaAssetOptions = {}): Promise<CinemaAssets> {
  const at = o.file ?? ((name: string) => (/^(data|blob|https?):|^\//i.test(name) ? name : (o.base ?? '') + name));
  const credits: ModelCredit[] = [];
  const bytes = new Map<string, Promise<ArrayBuffer>>();
  const read = (name: string, key: string) => {
    let p = bytes.get(name);
    if (!p) {
      p = (async () => {
        const src = at(name);
        let b: ArrayBuffer;
        if (typeof src !== 'string') b = src;
        else {
          const r = await fetch(src);
          if (!r.ok) throw new Error(`models.${key}: ${name} could not be loaded (${r.status})`);
          b = await r.arrayBuffer();
        }
        const credit = modelCredit(b);
        if (credit) credits.push({ key, file: name, credit });
        return b;
      })();
      bytes.set(name, p);
    }
    return p;
  };

  const library = new ModelLibrary();
  let tractor: TractorModel | null = null;
  let trailer: TrailerModel | null = null;
  let forklift: CinemaAssets['forklift'] = {};
  const slots: Record<string, ModelSpec | ModelSource> = {};
  const raw = async (key: string, spec: CinemaModelSpec) => {
    const src = [spec.src].flat()[0]!;
    // Any slot will do to read the file; what comes back is unfitted.
    const lib = await loadModels({ [`node:${key}`]: await read(src, key) }, { meshopt: o.meshopt });
    return lib.get(`node:${key}`)!.root;
  };
  await Promise.all(
    Object.entries(script.models ?? {}).map(async ([key, given]) => {
      const spec: CinemaModelSpec = typeof given === 'string' ? { src: given } : given;
      const { node, hitch, steer, wheels, wheelbase, shell, reach, forks, src, ...fit } = spec;
      const list = [src].flat();
      if (ALIASES[key] === 'vehicle:forklift' || key === 'vehicle:forklift') forklift = { ...(reach !== undefined ? { reach } : {}), ...(forks !== undefined ? { forks } : {}) };
      if (key === 'tractor') {
        const root = fitModel(await raw(key, spec), { ...fit, rotateY: 0, scale: 1, src: new Group() }, 'none');
        tractor = tractorFrom(root, { node, hitch, steer, wheels, wheelbase, rotateY: fit.rotateY, scale: typeof fit.scale === 'number' ? fit.scale : 1 });
      } else if (key === 'trailer') {
        const root = await raw(key, spec);
        const part = node ? root.getObjectByName(node) : root;
        if (!part) throw new Error(`models.trailer: the model has no node "${node}"`);
        const held = new Group();
        root.updateMatrixWorld(true);
        held.attach(part);
        trailer = { object: fitModel(held, { ...fit, src: held }, 'none'), shell: shell ?? [] };
      } else {
        const slot = ALIASES[key] ?? key;
        const folder = list[0]!.endsWith('/') ? list[0]! : null;
        if (folder) {
          // The skins are pictures; the two builds are read here for their credits.
          const people = new Map<string, ArrayBuffer>();
          for (const f of PEOPLE_FILES.slice(0, 2)) people.set(f, await read(folder + f, key));
          const slotSpec = peopleSlot(folder, { file: (n) => people.get(n) ?? at(folder + n) });
          slots[slot] = script.theme?.vests === false ? slotSpec : vested(slotSpec, themeColors(script.theme).vest);
        } else {
          const [first, ...rest] = await Promise.all(list.map((s) => read(s, key)));
          const animation = slot === 'operator' ? { states: { walking: 'Walk', working: 'Work', idle: 'Idle' } } : undefined;
          slots[slot] = { tint: false, ...(animation ? { animation } : {}), ...fit, src: first!, ...(rest.length ? { variants: rest, variant: (k: number) => k % (rest.length + 1) } : {}) };
        }
      }
    }),
  );
  if (Object.keys(slots).length) {
    const lib = await loadModels(slots, { meshopt: o.meshopt });
    for (const s of lib.slots) library.set(s, lib.get(s)!);
  }

  const textures = new TextureLoader();
  const picture = async (name: string, key: string): Promise<Texture> => {
    const src = at(name);
    const url = typeof src === 'string' ? src : URL.createObjectURL(new Blob([src], { type: /\.svg$/i.test(name) ? 'image/svg+xml' : undefined }));
    try {
      const t = await textures.loadAsync(url);
      t.colorSpace = SRGBColorSpace;
      t.anisotropy = 8;
      return t;
    } catch (e) {
      throw new Error(`${key}: ${name.slice(0, 80)} could not be loaded as a picture`, { cause: e });
    }
  };
  const surfaces: CinemaAssets['surfaces'] = {};
  await Promise.all(SURFACE_NAMES.map(async (n) => {
    const map = script.theme?.surfaces?.[n]?.map;
    if (map) surfaces[n] = await picture(map, `theme.surfaces.${n}`);
  }));
  const l = script.theme?.logo;
  let logo: CinemaAssets['logo'] = null;
  if (l) {
    const texture = await picture(l.src, 'theme.logo');
    const img = texture.image as { width?: number; height?: number } | undefined;
    logo = { texture, aspect: l.aspect ?? (img?.width && img.height ? img.width / img.height : 3) };
  }
  credits.sort((a, b) => a.key.localeCompare(b.key) || a.file.localeCompare(b.file));
  return { library, tractor, trailer, forklift, logo, surfaces, credits };
}
