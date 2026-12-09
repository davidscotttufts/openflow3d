// Checks on a model slot's options (scale, rotation, up, offset, lod, …), shared by
// the renderer (loadModels, modelLibrary, fitModel) and `openflow3d build` (models.json).
// No three.js here, so Node tools can use it.

const KEYS = ['src', 'fit', 'scale', 'rotateY', 'up', 'rotation', 'offset', 'tint', 'lod', 'animation', 'variants', 'variant', 'vary'];

const show = (v: unknown): string => {
  if (typeof v === 'string') return JSON.stringify(v);
  if (typeof v === 'function') return 'a function';
  if (v instanceof ArrayBuffer) return `${v.byteLength} bytes`;
  try {
    return JSON.stringify(v) ?? String(v);
  } catch {
    return String(v);
  }
};
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isVec3 = (v: unknown, ok: (n: number) => boolean = () => true): boolean =>
  Array.isArray(v) && v.length === 3 && v.every((n) => isNum(n) && ok(n));

/** True for what a model `src` may be: a URL or path, a file's bytes, or a three.js object. */
export function isModelSource(v: unknown): boolean {
  return (typeof v === 'string' && v.length > 0) || v instanceof ArrayBuffer || (!!v && typeof v === 'object' && (v as { isObject3D?: unknown }).isObject3D === true);
}

/**
 * Problems with a model slot's options (not its file), each a sentence naming
 * the option and the value given. A `src` (and each lod or variant model) is
 * checked when given; `checkSrc` also makes `src` required.
 * An empty list means the options are usable.
 */
export function checkModelOptions(spec: unknown, opts: { checkSrc?: boolean } = {}): string[] {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return [`must be a model (a file name) or an object with "src", got ${show(spec)}`];
  const s = spec as Record<string, unknown>;
  const bad: string[] = [];
  for (const k of Object.keys(s)) if (!KEYS.includes(k)) bad.push(`unknown option "${k}" (options: ${KEYS.join(', ')})`);
  if ((opts.checkSrc || s.src != null) && !isModelSource(s.src)) bad.push(`src must be a model file (a URL or path), its bytes or a three.js object, got ${show(s.src)}`);
  if (s.fit !== undefined && s.fit !== 'unit' && s.fit !== 'none') bad.push(`fit must be "unit" or "none", got ${show(s.fit)}`);
  if (s.scale !== undefined && !(isNum(s.scale) ? s.scale > 0 : isVec3(s.scale, (n) => n > 0)))
    bad.push(`scale must be a number > 0 or [x, y, z] of numbers > 0, got ${show(s.scale)}`);
  if (s.rotateY !== undefined && !isNum(s.rotateY)) bad.push(`rotateY must be a finite number of degrees, got ${show(s.rotateY)}`);
  if (s.up !== undefined && s.up !== 'y' && s.up !== 'z') bad.push(`up must be "y" or "z", got ${show(s.up)}`);
  if (s.rotation !== undefined && !isVec3(s.rotation)) bad.push(`rotation must be [x, y, z] in degrees (three finite numbers), got ${show(s.rotation)}`);
  if (s.offset !== undefined && !isVec3(s.offset)) bad.push(`offset must be [x, y, z] (three finite numbers), got ${show(s.offset)}`);
  if (s.tint !== undefined && typeof s.tint !== 'boolean') bad.push(`tint must be true or false, got ${show(s.tint)}`);
  if (s.lod !== undefined) {
    if (!Array.isArray(s.lod)) bad.push(`lod must be a list of { distance, src }, got ${show(s.lod)}`);
    else
      s.lod.forEach((l: unknown, i) => {
        const e = l as { distance?: unknown; src?: unknown } | null;
        if (!e || typeof e !== 'object') return void bad.push(`lod[${i}] must be { distance, src }, got ${show(l)}`);
        for (const k of Object.keys(e)) if (k !== 'distance' && k !== 'src') bad.push(`lod[${i}]: unknown option "${k}" (options: distance, src)`);
        if (!(isNum(e.distance) && e.distance >= 0)) bad.push(`lod[${i}].distance must be a number of metres >= 0, got ${show(e.distance)}`);
        if (e.src !== null && (opts.checkSrc || e.src !== undefined) && !isModelSource(e.src)) bad.push(`lod[${i}].src must be a model or null, got ${show(e.src)}`);
      });
  }
  if (s.animation !== undefined) {
    const a = s.animation as { clip?: unknown; drive?: unknown; states?: unknown } | null;
    if (!a || typeof a !== 'object' || Array.isArray(a)) bad.push(`animation must be an object ({ clip?, drive?, states? }), got ${show(a)}`);
    else {
      for (const k of Object.keys(a)) if (!['clip', 'drive', 'states'].includes(k)) bad.push(`animation: unknown option "${k}" (options: clip, drive, states)`);
      if (a.clip !== undefined && typeof a.clip !== 'string') bad.push(`animation.clip must be a clip name, got ${show(a.clip)}`);
      if (a.drive !== undefined && typeof a.drive !== 'function') bad.push(`animation.drive must be a function, got ${show(a.drive)}`);
      if (a.states !== undefined && (!a.states || typeof a.states !== 'object' || Object.values(a.states).some((v) => typeof v !== 'string')))
        bad.push(`animation.states must map states to clip names, got ${show(a.states)}`);
    }
  }
  if (s.variants !== undefined) {
    if (!Array.isArray(s.variants)) bad.push(`variants must be a list of models, got ${show(s.variants)}`);
    else s.variants.forEach((v, i) => !isModelSource(v) && bad.push(`variants[${i}] must be a model, got ${show(v)}`));
  }
  for (const k of ['variant', 'vary'] as const) if (s[k] !== undefined && typeof s[k] !== 'function') bad.push(`${k} must be a function, got ${show(s[k])}`);
  return bad;
}
