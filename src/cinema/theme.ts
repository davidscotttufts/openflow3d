// The look of a filmed site as data: colours, a logo, and the materials of its
// big surfaces, so a caller can dress the generic buildings, yard and trucks in
// its own brand. Plain JSON (no three.js here): src/cinema/surface.ts turns it
// into materials.

/** A colour: 0xRRGGBB as a whole number, or "#rrggbb" text. */
export type ThemeColor = number | string;

/** The colours of a theme. Every one has a neutral default (`DEFAULT_COLORS`). */
export interface ThemeColors {
  /** The building's cladding, its band under the parapet, its base, roof and dock doors. */
  wall: ThemeColor;
  band: ThemeColor;
  plinth: ThemeColor;
  roof: ThemeColor;
  door: ThemeColor;
  /** The hall floor, the lines painted on it, and its walkways. */
  floor: ThemeColor;
  line: ThemeColor;
  walkway: ThemeColor;
  /** Columns, roof trusses and other structure. */
  steel: ThemeColor;
  /** Pallet racking: uprights and beams. */
  rack: ThemeColor;
  beam: ThemeColor;
  /** Yard surface and the lines on it. */
  yard: ThemeColor;
  yardLine: ThemeColor;
  /** Guards, bollards and barriers. */
  safety: ThemeColor;
  /** The brand colour: signs, door numbers and machines. */
  accent: ThemeColor;
  /** People's hi-vis vests. */
  vest: ThemeColor;
  /** Trucks: the cab, the trailer's body and its stripe. */
  cab: ThemeColor;
  trailer: ThemeColor;
  stripe: ThemeColor;
}

/** The surfaces whose material can be replaced. */
export type SurfaceName = 'floor' | 'wall' | 'yard' | 'apron' | 'grass';

/** A surface's material: an image tiled over it in metres, or the built-in texture with other settings. */
export interface SurfaceSpec {
  /** An image to tile over the surface (a file name, URL or data: URL). Without one, the built-in procedural texture. */
  map?: string;
  /** Metres one tile of the image covers. Default 4. */
  tile?: number;
  roughness?: number;
  metalness?: number;
  /** How strong the built-in texture's relief and colour variation are, 0 (plain) to 1. Default 1. */
  texture?: number;
}

/** A logo on the building and the trailers. */
export interface LogoSpec {
  /** The image (a file name, URL or data: URL); its transparent parts show the wall. */
  src: string;
  /** Width over height of the image. Default: read from the image. */
  aspect?: number;
  /** Width on the building, m. Default 9. */
  width?: number;
  /** Also on the trailers' sides. Default true. */
  trailers?: boolean;
}

/** A theme: anything left out keeps its neutral default. */
export interface CinemaTheme {
  colors?: Partial<ThemeColors>;
  surfaces?: Partial<Record<SurfaceName, SurfaceSpec>>;
  logo?: LogoSpec;
  /** Hi-vis vests on openflow3d's own people. Default true. */
  vests?: boolean;
}

/** The neutral default colours. */
export const DEFAULT_COLORS: Readonly<Record<keyof ThemeColors, number>> = {
  wall: 0xd9dde0,
  band: 0x2c3e50,
  plinth: 0x6d7276,
  roof: 0x8d9399,
  door: 0xe8eaec,
  floor: 0xb4b5b2,
  line: 0xe8b51e,
  walkway: 0x3f7d5a,
  steel: 0x8c959e,
  rack: 0x1f4e8c,
  beam: 0xd9691e,
  yard: 0x56585b,
  yardLine: 0xe6e6e0,
  safety: 0xe9b417,
  accent: 0xd9691e,
  vest: 0xd3e021,
  cab: 0x27496d,
  trailer: 0xeceeef,
  stripe: 0xd9691e,
};

/** The surfaces a theme can change. */
export const SURFACE_NAMES: readonly SurfaceName[] = ['floor', 'wall', 'yard', 'apron', 'grass'];

/** A theme colour as 0xRRGGBB, or null when it isn't one. */
export function parseColor(c: unknown): number | null {
  if (typeof c === 'number') return Number.isInteger(c) && c >= 0 && c <= 0xffffff ? c : null;
  if (typeof c !== 'string') return null;
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(c.trim());
  if (!m) return null;
  const h = m[1]!;
  return parseInt(h.length === 3 ? [...h].map((x) => x + x).join('') : h, 16);
}

/** Every colour of a theme as a number, defaults filled in. Throws on a colour it can't read. */
export function themeColors(theme?: CinemaTheme | null): Record<keyof ThemeColors, number> {
  const out = { ...DEFAULT_COLORS };
  for (const [k, v] of Object.entries(theme?.colors ?? {})) {
    if (v === undefined) continue;
    if (!(k in out)) throw new RangeError(`theme: unknown colour "${k}" (expected ${Object.keys(out).join(', ')})`);
    const c = parseColor(v);
    if (c === null) throw new RangeError(`theme: colour "${k}" must be 0xRRGGBB or "#rrggbb", got ${JSON.stringify(v)}`);
    out[k as keyof ThemeColors] = c;
  }
  return out;
}
