// A small JSON Schema checker for tests: the keywords schema/vda5050-order-subset.json
// uses (type, const, enum, required, properties, additionalProperties, items,
// minItems, minimum, maximum, exclusiveMinimum, multipleOf, minLength,
// pattern, allOf, oneOf, $ref to #/$defs/...). Returns problems as
// "path: what", empty when the value conforms. Test-only; no dependency.
type Schema = boolean | Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const typeOf = (v: unknown): string => (v === null ? 'null' : Array.isArray(v) ? 'array' : Number.isInteger(v) ? 'integer' : typeof v);
const isType = (v: unknown, t: string) => typeOf(v) === t || (t === 'number' && typeof v === 'number' && Number.isFinite(v));

export function checkSchema(root: Schema, value: unknown): string[] {
  const check = (s: Schema, v: unknown, path: string): string[] => {
    const out: string[] = [];
    walk(s, v, path, out);
    return out;
  };
  const walk = (s: Schema, v: unknown, path: string, out: string[]): void => {
    if (s === true) return;
    if (s === false) {
      out.push(`${path}: not allowed`);
      return;
    }
    if (s.$ref) {
      const m = /^#\/\$defs\/(\w+)$/.exec(s.$ref);
      if (!m || !(root as Record<string, any>).$defs?.[m[1]!]) throw new Error(`checkSchema: unsupported $ref ${s.$ref}`); // eslint-disable-line @typescript-eslint/no-explicit-any
      walk((root as Record<string, any>).$defs[m[1]!], v, path, out); // eslint-disable-line @typescript-eslint/no-explicit-any
    }
    if (s.allOf) for (const sub of s.allOf) walk(sub, v, path, out);
    if (s.oneOf) {
      const passing = s.oneOf.filter((sub: Schema) => check(sub, v, path).length === 0);
      if (passing.length !== 1) {
        out.push(`${path}: matches ${passing.length} of the oneOf schemas, not exactly 1`);
        // Say what is wrong with the nearest one.
        if (!passing.length) out.push(...s.oneOf.map((sub: Schema) => check(sub, v, path)).sort((a: string[], b: string[]) => a.length - b.length)[0]);
      }
    }
    if (s.type !== undefined) {
      const types = Array.isArray(s.type) ? s.type : [s.type];
      if (!types.some((t: string) => isType(v, t))) {
        out.push(`${path}: expected ${types.join(' or ')}, got ${typeOf(v)}`);
        return;
      }
    }
    if ('const' in s && v !== s.const) out.push(`${path}: must be ${JSON.stringify(s.const)}`);
    if (s.enum && !s.enum.includes(v)) out.push(`${path}: must be one of ${JSON.stringify(s.enum)}, got ${JSON.stringify(v)}`);
    if (typeof v === 'number') {
      if (s.minimum !== undefined && v < s.minimum) out.push(`${path}: below ${s.minimum}`);
      if (s.maximum !== undefined && v > s.maximum) out.push(`${path}: above ${s.maximum}`);
      if (s.exclusiveMinimum !== undefined && v <= s.exclusiveMinimum) out.push(`${path}: must be over ${s.exclusiveMinimum}`);
      if (s.multipleOf !== undefined && v % s.multipleOf !== 0) out.push(`${path}: not a multiple of ${s.multipleOf}`);
    }
    if (typeof v === 'string') {
      if (s.minLength !== undefined && v.length < s.minLength) out.push(`${path}: shorter than ${s.minLength}`);
      if (s.pattern !== undefined && !new RegExp(s.pattern).test(v)) out.push(`${path}: does not match ${s.pattern}`);
    }
    if (Array.isArray(v)) {
      if (s.minItems !== undefined && v.length < s.minItems) out.push(`${path}: fewer than ${s.minItems} items`);
      if (s.items !== undefined) v.forEach((x, i) => walk(s.items, x, `${path}[${i}]`, out));
    }
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const o = v as Record<string, unknown>;
      for (const k of s.required ?? []) if (!(k in o)) out.push(`${path}: missing ${k}`);
      for (const [k, x] of Object.entries(o)) {
        if (s.properties && k in s.properties) walk(s.properties[k], x, `${path}.${k}`, out);
        else if (s.additionalProperties === false) out.push(`${path}: unknown field ${k}`);
      }
    }
  };
  return check(root, value, '$');
}
