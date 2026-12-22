// The alignment sidecar: a small JSON file next to the splat that says how it
// lines up with the layout (schema/splat-alignment-v1.json). It is its own
// file: the scenario format does not change. No three.js.
import { type AlignmentPair, type SplatTransform, alignmentResiduals, checkPairs, checkTransform, solveAlignment } from './align.js';
import { type CropBox, checkCrop } from './select.js';

/** The alignment file, version 1. */
export interface SplatAlignment {
  $schema?: string;
  version: 1;
  /** The splat file this alignment is for (its name or URL), for people. */
  splat?: string;
  /** Splat to layout. */
  transform: SplatTransform;
  /** The point pairs the transform was solved from (kept so it can be checked and solved again). */
  pairs?: AlignmentPair[];
  /** What to keep, in layout coordinates: cuts away the outside and the ceiling. */
  crop?: CropBox;
  /** How opaque the backdrop is drawn, 0–1. Default 1. */
  opacity?: number;
  /** Free text. */
  note?: string;
}

/** A read alignment, with the residual of each pair under its transform (metres). */
export interface ReadAlignment extends SplatAlignment {
  residuals: number[];
  /** Root mean square residual, metres (0 with no pairs). */
  rms: number;
  /** Largest residual, metres (0 with no pairs). */
  max: number;
}

export const SPLAT_ALIGNMENT_SCHEMA = 'https://github.com/davidscotttufts/openflow3d/schema/splat-alignment-v1.json';

const KEYS = ['$schema', 'version', 'splat', 'transform', 'pairs', 'crop', 'opacity', 'note'];
const TEXT_LIMIT = 2000;

/**
 * Check an alignment file (an object or its JSON text). It needs `version: 1`
 * and a `transform`, or at least 3 `pairs` to solve one from. Every error
 * names the field. Returns the alignment with the residual of each pair.
 */
export function readSplatAlignment(input: unknown): ReadAlignment {
  let j = input;
  if (typeof j === 'string') {
    try {
      j = JSON.parse(j);
    } catch (e) {
      throw new SyntaxError(`splat alignment: the text is not JSON (${(e as Error).message})`);
    }
  }
  if (!j || typeof j !== 'object' || Array.isArray(j)) throw new TypeError('splat alignment: must be an object { version: 1, transform, pairs?, crop?, opacity? }');
  const o = j as Record<string, unknown>;
  for (const k of Object.keys(o)) if (!KEYS.includes(k)) throw new TypeError(`splat alignment: unknown field "${k}" (fields: ${KEYS.join(', ')})`);
  if (o.version !== 1) throw new RangeError(`splat alignment: version must be 1, got ${JSON.stringify(o.version)}${typeof o.version === 'number' && o.version > 1 ? ' (a newer openflow3d wrote this file)' : ''}`);
  for (const k of ['$schema', 'splat', 'note'] as const)
    if (o[k] !== undefined && (typeof o[k] !== 'string' || (o[k] as string).length > TEXT_LIMIT)) throw new TypeError(`splat alignment: ${k} must be text of at most ${TEXT_LIMIT} characters`);
  const pairs = o.pairs === undefined ? undefined : checkPairs(o.pairs, 'splat alignment: pairs');
  if (pairs && pairs.length < 3) throw new RangeError(`splat alignment: pairs must hold at least 3 point pairs, got ${pairs.length}`);
  if (pairs) for (const [i, p] of pairs.entries()) if (p.label !== undefined && p.label.length > 200) throw new TypeError(`splat alignment: pairs[${i}].label must be at most 200 characters`);
  let transform: SplatTransform;
  if (o.transform !== undefined) transform = checkTransform(o.transform, 'splat alignment: transform');
  else if (pairs && pairs.length >= 3) transform = solveAlignment(pairs).transform;
  else throw new TypeError('splat alignment: needs a transform, or at least 3 pairs to solve one from');
  const crop = o.crop === undefined ? undefined : checkCrop(o.crop, 'splat alignment: crop');
  if (o.opacity !== undefined && !(typeof o.opacity === 'number' && o.opacity >= 0 && o.opacity <= 1)) throw new RangeError(`splat alignment: opacity must be a number from 0 to 1, got ${JSON.stringify(o.opacity)}`);
  const out: SplatAlignment = {
    ...(typeof o.$schema === 'string' ? { $schema: o.$schema } : {}),
    version: 1,
    ...(typeof o.splat === 'string' ? { splat: o.splat } : {}),
    transform,
    ...(pairs ? { pairs } : {}),
    ...(crop ? { crop } : {}),
    ...(o.opacity !== undefined ? { opacity: o.opacity as number } : {}),
    ...(typeof o.note === 'string' ? { note: o.note } : {}),
  };
  return { ...out, ...alignmentResiduals(transform, pairs ?? []) };
}

/**
 * An alignment file from point pairs (solved here) or a transform, ready for
 * `JSON.stringify`. Numbers are rounded to 0.1 mm (and 1e-9 for the rotation),
 * so the file stays small and diffs well.
 */
export function makeSplatAlignment(input: { pairs?: AlignmentPair[]; transform?: SplatTransform; crop?: CropBox; opacity?: number; splat?: string; note?: string; fixedScale?: number }): SplatAlignment {
  if (!input || typeof input !== 'object') throw new TypeError('makeSplatAlignment: needs { pairs } or { transform }');
  const pairs = input.pairs === undefined ? undefined : checkPairs(input.pairs);
  const t = input.transform !== undefined ? checkTransform(input.transform) : pairs ? solveAlignment(pairs, input.fixedScale !== undefined ? { fixedScale: input.fixedScale } : {}).transform : undefined;
  if (!t) throw new TypeError('makeSplatAlignment: needs pairs (3 or more) or a transform');
  const mm = (v: number) => Math.round(v * 1e4) / 1e4;
  const fine = (v: number) => Math.round(v * 1e9) / 1e9;
  const file: SplatAlignment = {
    $schema: SPLAT_ALIGNMENT_SCHEMA,
    version: 1,
    ...(input.splat !== undefined ? { splat: input.splat } : {}),
    transform: { scale: fine(t.scale), rotation: t.rotation.map(fine) as SplatTransform['rotation'], translation: t.translation.map(mm) as SplatTransform['translation'] },
    ...(pairs ? { pairs } : {}),
    ...(input.crop !== undefined ? { crop: checkCrop(input.crop) } : {}),
    ...(input.opacity !== undefined ? { opacity: input.opacity } : {}),
    ...(input.note !== undefined ? { note: input.note } : {}),
  };
  readSplatAlignment(file); // the same checks as reading it back
  return file;
}

const point = (description: string) => ({ type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3, description });

/** JSON Schema of the alignment file (schema/splat-alignment-v1.json). readSplatAlignment checks the same and more (a unit quaternion, min below max, points not in a line). */
export const splatAlignmentJsonSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: SPLAT_ALIGNMENT_SCHEMA,
  title: 'openflow3d splat alignment',
  description: 'How a captured Gaussian-splat file lines up with an openflow3d layout (docs/splat.md).',
  type: 'object',
  additionalProperties: false,
  required: ['version'],
  anyOf: [{ required: ['transform'] }, { required: ['pairs'] }],
  properties: {
    $schema: { type: 'string' },
    version: { const: 1 },
    splat: { type: 'string', maxLength: TEXT_LIMIT, description: 'The splat file this alignment is for (name or URL).' },
    transform: {
      type: 'object',
      additionalProperties: false,
      required: ['scale', 'rotation', 'translation'],
      description: 'Splat to layout: layout = scale * rotate(splat) + translation.',
      properties: {
        scale: { type: 'number', exclusiveMinimum: 0, description: 'Layout metres per splat unit.' },
        rotation: { type: 'array', items: { type: 'number' }, minItems: 4, maxItems: 4, description: 'Unit quaternion [x, y, z, w].' },
        translation: point('Metres, layout coordinates (y up).'),
      },
    },
    pairs: {
      type: 'array',
      minItems: 3,
      description: 'Points picked on the splat and the same points in the layout; the transform is solved from them.',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['splat', 'layout'],
        properties: { splat: point('In the splat file’s coordinates.'), layout: point('Metres, layout coordinates (y up).'), label: { type: 'string', maxLength: 200 } },
      },
    },
    crop: {
      type: 'object',
      additionalProperties: false,
      required: ['min', 'max'],
      description: 'Only splats inside this box (layout metres) are shown: cut away the outside and the ceiling.',
      properties: { min: point('Lowest x, y, z.'), max: point('Highest x, y, z.') },
    },
    opacity: { type: 'number', minimum: 0, maximum: 1, description: 'How opaque the backdrop is drawn. Default 1.' },
    note: { type: 'string', maxLength: TEXT_LIMIT },
  },
} as const;
