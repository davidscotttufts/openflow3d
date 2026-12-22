// The surfaces of a photoreal render: which kind of real surface each of the
// scene's procedural materials stands for (by an explicit tag, the object's
// name, the view's theme colours, then the material's own numbers), and the
// physically based material each kind becomes. The scene's own materials are
// never changed: the traced scene is a copy (trace.ts).
import { Color, type Material, MeshPhysicalMaterial, type Object3D, type Side, type Texture } from 'three';

/** A kind of real surface. */
export type SurfaceKind =
  | 'rack-metal'
  | 'painted-steel'
  | 'galvanised'
  | 'rubber-belt'
  | 'cardboard'
  | 'plastic'
  | 'concrete'
  | 'asphalt'
  | 'glass'
  | 'wood'
  | 'emissive'
  | 'generic';

/** How a kind of surface is drawn (MeshPhysicalMaterial numbers). */
export interface SurfaceSpec {
  roughness: number;
  metalness: number;
  /** Keep the scene's colour (true), or use `color`. */
  keepColor: boolean;
  /** Colour (0xRRGGBB) when keepColor is false. */
  color: number;
  clearcoat: number;
  clearcoatRoughness: number;
  /** Specular strength of a dielectric (0 to 1). */
  specularIntensity: number;
  /** Light passing through (glass), 0 to 1. */
  transmission: number;
  ior: number;
}

const base = { keepColor: true, color: 0xffffff, clearcoat: 0, clearcoatRoughness: 0, specularIntensity: 1, transmission: 0, ior: 1.5 };

/**
 * The surface table: each kind's physically based numbers. These are
 * assumptions, chosen to look plausible, not measured from any product:
 * rough metal racking, painted steel with a thin clear coat, worn rubber
 * belting, cardboard, sealed concrete. Change them with the `surfaces` option.
 */
export const PHOTOREAL_SURFACES: Readonly<Record<SurfaceKind, Readonly<SurfaceSpec>>> = {
  'rack-metal': { ...base, roughness: 0.55, metalness: 0.75 },
  'painted-steel': { ...base, roughness: 0.42, metalness: 0, clearcoat: 0.3, clearcoatRoughness: 0.35 },
  galvanised: { ...base, roughness: 0.35, metalness: 0.9 },
  'rubber-belt': { ...base, roughness: 0.9, metalness: 0, specularIntensity: 0.35 },
  cardboard: { ...base, roughness: 0.93, metalness: 0, specularIntensity: 0.4 },
  plastic: { ...base, roughness: 0.45, metalness: 0 },
  concrete: { ...base, roughness: 0.85, metalness: 0, specularIntensity: 0.5 },
  asphalt: { ...base, roughness: 0.95, metalness: 0, specularIntensity: 0.3 },
  glass: { ...base, roughness: 0.04, metalness: 0, transmission: 0.95, ior: 1.5 },
  wood: { ...base, roughness: 0.8, metalness: 0, specularIntensity: 0.5 },
  emissive: { ...base, roughness: 1, metalness: 0 },
  generic: { ...base, roughness: 0.6, metalness: 0 },
};

/** Every surface kind. */
export const SURFACE_KINDS = Object.keys(PHOTOREAL_SURFACES) as SurfaceKind[];

/**
 * Which surface each FlowView theme colour stands for: belts are rubber,
 * rack uprights rough metal, beams and frames painted steel, loads cardboard,
 * the floor concrete. A material whose colour is a theme colour gets that
 * kind (a frame colour that is clearly metallic, such as rollers, is galvanised).
 */
export const PHOTOREAL_THEME_SURFACES: Readonly<Record<string, SurfaceKind>> = {
  belt: 'rubber-belt',
  upright: 'rack-metal',
  beam: 'painted-steel',
  frame: 'painted-steel',
  shuttle: 'painted-steel',
  lift: 'painted-steel',
  station: 'painted-steel',
  operator: 'painted-steel',
  load: 'cardboard',
  floor: 'concrete',
};

/** Object names (the object's or a parent's) that say what it is. */
const NAMED: Readonly<Record<string, SurfaceKind>> = {
  floor: 'concrete',
  'dock-well': 'asphalt',
};
/** Names that say what only the object itself is: the built-in load boxes (load models keep their own materials). */
const OWN_NAME: Readonly<Record<string, SurfaceKind>> = { loads: 'cardboard' };

const SAFETY_YELLOW = 0xf2c230;

interface MaterialLike {
  color?: Color;
  emissive?: Color;
  emissiveIntensity?: number;
  metalness?: number;
  roughness?: number;
  transparent?: boolean;
  opacity?: number;
  map?: Texture | null;
  side?: Side;
  vertexColors?: boolean;
  userData?: Record<string, unknown>;
}

const isKind = (v: unknown): v is SurfaceKind => typeof v === 'string' && v in PHOTOREAL_SURFACES;

/**
 * The surface kind of a mesh's material. In order: a `photoreal` tag in the
 * material's or the object's `userData` (a kind name), the object's or a
 * parent's name (`floor`, `dock-well`; `loads` for the load boxes), see-through (glass) and
 * glowing (emissive) materials, the theme colours
 * (`PHOTOREAL_THEME_SURFACES`), then the material's own metalness.
 */
export function classifySurface(object: Object3D, material: Material, theme?: Readonly<Record<string, unknown>>): SurfaceKind {
  const m = material as Material & MaterialLike;
  if (isKind(m.userData?.photoreal)) return m.userData.photoreal;
  if (OWN_NAME[object.name]) return OWN_NAME[object.name]!;
  for (let o: Object3D | null = object; o; o = o.parent) {
    if (isKind(o.userData?.photoreal)) return o.userData.photoreal as SurfaceKind;
    const named = NAMED[o.name];
    if (named) return named;
  }
  if (m.transparent && (m.opacity ?? 1) < 0.6) return 'glass';
  if (m.emissive && (m.emissiveIntensity ?? 1) > 0 && (m.emissive.r > 0.05 || m.emissive.g > 0.05 || m.emissive.b > 0.05)) return 'emissive';
  const hex = m.color?.getHex();
  if (hex !== undefined && theme) {
    for (const [key, kind] of Object.entries(PHOTOREAL_THEME_SURFACES)) {
      if (theme[key] !== hex) continue;
      if (key === 'frame' && (m.metalness ?? 0) >= 0.5) return 'galvanised';
      return kind;
    }
  }
  if (hex === SAFETY_YELLOW) return 'painted-steel';
  if ((m.metalness ?? 0) >= 0.6) return 'galvanised';
  return 'generic';
}

/** A kind's numbers with the `surfaces` option's changes. */
export function surfaceSpec(kind: SurfaceKind, changes?: Partial<Record<SurfaceKind, Partial<SurfaceSpec>>>): SurfaceSpec {
  const own = changes?.[kind];
  const spec = { ...PHOTOREAL_SURFACES[kind], ...own };
  for (const [k, v] of Object.entries(own ?? {})) {
    if (!(k in PHOTOREAL_SURFACES.generic)) throw new RangeError(`photoreal: surfaces.${kind} has no setting ${JSON.stringify(k)}`);
    if (k === 'keepColor' ? typeof v !== 'boolean' : typeof v !== 'number' || !Number.isFinite(v)) throw new RangeError(`photoreal: surfaces.${kind}.${k} must be a ${k === 'keepColor' ? 'boolean' : 'finite number'}, got ${JSON.stringify(v)}`);
  }
  return spec;
}

/** Check the `surfaces` option's kinds and settings (throws RangeError naming the problem). */
export function checkSurfaces(changes: Partial<Record<SurfaceKind, Partial<SurfaceSpec>>> | undefined): void {
  if (!changes) return;
  for (const kind of Object.keys(changes)) {
    if (!isKind(kind)) throw new RangeError(`photoreal: surfaces has no kind ${JSON.stringify(kind)} (kinds: ${SURFACE_KINDS.join(', ')})`);
    surfaceSpec(kind, changes);
  }
}

/**
 * The physically based material a kind of surface becomes, keeping the
 * source material's colour (unless the kind sets one), texture, sides,
 * vertex colours and glow. `color` overrides the colour (instanced meshes
 * with a colour per instance).
 */
export function physicalMaterial(kind: SurfaceKind, source: Material, opts: { spec?: SurfaceSpec; color?: Color } = {}): MeshPhysicalMaterial {
  const s = opts.spec ?? PHOTOREAL_SURFACES[kind];
  const m = source as Material & MaterialLike;
  const out = new MeshPhysicalMaterial({
    color: opts.color ?? (s.keepColor && m.color ? m.color : new Color(s.color)),
    roughness: s.roughness,
    metalness: s.metalness,
    clearcoat: s.clearcoat,
    clearcoatRoughness: s.clearcoatRoughness,
    specularIntensity: s.specularIntensity,
    transmission: s.transmission,
    ior: s.ior,
    side: m.side ?? 0,
    vertexColors: !!m.vertexColors,
    map: m.map ?? null,
  });
  if (kind === 'emissive' && m.emissive) {
    out.emissive.copy(m.emissive);
    out.emissiveIntensity = m.emissiveIntensity ?? 1;
  }
  if (kind === 'generic') {
    // Keep the source's own numbers, a little rougher: procedural materials are often too shiny traced.
    if (typeof m.roughness === 'number') out.roughness = Math.max(0.3, m.roughness);
    if (typeof m.metalness === 'number') out.metalness = m.metalness;
  }
  out.name = `photoreal:${kind}`;
  out.userData.photorealKind = kind;
  return out;
}

/**
 * The material traced for a source material when the scene's own are kept
 * (`materials: 'keep'`): standard and physical materials as they are, other
 * kinds (basic, Lambert, Phong) as a standard-like physical material of the
 * same colour, since the path tracer reads only those two.
 */
export function keptMaterial(source: Material): Material {
  const m = source as Material & { isMeshStandardMaterial?: boolean };
  if (m.isMeshStandardMaterial) return source;
  return physicalMaterial('generic', source);
}
