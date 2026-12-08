/**
 * Structural checks on a USDZ file, close to what Apple's `usdchecker` looks at,
 * for machines without it: the zip layout (stored, 64-byte aligned, a USD layer
 * first), each .usda layer's syntax (balanced blocks, valid and unique prim
 * names, a defaultPrim that exists), that every prim path and asset reference
 * resolves, and that meshes are consistent (face counts add up, indexes in
 * range, numbers finite, primvars sized to match). Returns the problems found.
 */
export function checkUsdz(bytes: Uint8Array): string[] {
  const problems: string[] = [];
  const files = readZip(bytes, problems);
  const names = [...files.keys()];
  if (!names.length) return [...problems, 'zip has no files'];
  if (!/\.usd[ac]?$/.test(names[0]!)) problems.push(`first file must be a USD layer, got ${names[0]}`);
  const dec = new TextDecoder();
  for (const [name, data] of files) {
    if (name.endsWith('.usda')) checkLayer(name, dec.decode(data), files, problems, name === names[0]);
  }
  return problems;
}

function readZip(b: Uint8Array, problems: string[]): Map<string, Uint8Array> {
  const out = new Map<string, Uint8Array>();
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let p = 0;
  while (p + 30 <= b.length && dv.getUint32(p, true) === 0x04034b50) {
    const method = dv.getUint16(p + 8, true);
    const size = dv.getUint32(p + 18, true);
    const nameLen = dv.getUint16(p + 26, true);
    const extraLen = dv.getUint16(p + 28, true);
    const name = new TextDecoder().decode(b.subarray(p + 30, p + 30 + nameLen));
    const start = p + 30 + nameLen + extraLen;
    if (method !== 0) problems.push(`${name}: must be stored uncompressed (method ${method})`);
    if (start % 64 !== 0) problems.push(`${name}: data must start on a 64-byte boundary (offset ${start})`);
    if (out.has(name)) problems.push(`${name}: appears twice in the zip`);
    out.set(name, b.subarray(start, start + size));
    p = start + size;
  }
  if (!out.size) problems.push('not a zip file');
  return out;
}

interface Prim {
  path: string;
  type: string;
  body: string[];
}

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

function checkLayer(file: string, text: string, files: Map<string, Uint8Array>, problems: string[], isRoot: boolean): void {
  const at = (m: string) => problems.push(`${file}: ${m}`);
  if (!text.startsWith('#usda 1.0')) at('must start with "#usda 1.0"');
  // Balanced (), [], {} outside strings and asset paths.
  const stack: string[] = [];
  const pairs: Record<string, string> = { ')': '(', ']': '[', '}': '{' };
  let quote: string | null = null;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === '@') quote = ch;
    else if (ch === '#' && i > 0) {
      while (i < text.length && text[i] !== '\n') i++;
    }
    else if ('([{'.includes(ch)) stack.push(ch);
    else if (ch in pairs && stack.pop() !== pairs[ch]) {
      at(`unbalanced "${ch}" at offset ${i}`);
      return;
    }
  }
  if (stack.length || quote) {
    at('unclosed bracket or string at end of file');
    return;
  }

  // Prims: `def [Type] "name"`, nested by braces.
  const prims = new Map<string, Prim>();
  const lines = text.split('\n');
  const path: string[] = [];
  const open: { prim: Prim | null; depth: number }[] = [];
  let depth = 0;
  let pendingPrim: Prim | null = null;
  for (const raw of lines) {
    const line = raw.trim();
    const def = /^(def|over|class)\s+(?:(\w+)\s+)?"([^"]*)"/.exec(line);
    if (def) {
      const name = def[3]!;
      if (!IDENT.test(name)) at(`prim name "${name}" is not a valid identifier`);
      const full = '/' + [...path, name].join('/');
      if (prims.has(full)) at(`two prims at ${full}`);
      pendingPrim = { path: full, type: def[2] ?? '', body: [] };
      prims.set(full, pendingPrim);
      // The prim's metadata may be in parentheses before its `{`.
    }
    for (const ch of line.replace(/"[^"]*"|@[^@]*@/g, '')) {
      if (ch === '{') {
        depth++;
        if (pendingPrim) {
          path.push(pendingPrim.path.split('/').pop()!);
          open.push({ prim: pendingPrim, depth });
          pendingPrim = null;
        } else open.push({ prim: null, depth });
      } else if (ch === '}') {
        const top = open.pop();
        if (top?.prim) path.pop();
        depth--;
      }
    }
    const cur = [...open].reverse().find((o) => o.prim)?.prim;
    if (cur && !def) cur.body.push(line);
  }
  const header = /defaultPrim = "([^"]*)"/.exec(text.slice(0, text.indexOf('\ndef ')));
  // Only the package's root layer is opened as a stage; referenced layers are reached by explicit prim paths.
  if (isRoot && header && !prims.has('/' + header[1])) at(`defaultPrim "${header[1]}" is not a root prim`);

  // Relationship and connection targets must resolve; asset paths must be in the zip.
  for (const m of text.matchAll(/(?<![@\w])<(\/[^>]*)>/g)) {
    const target = m[1]!.split('.')[0]!;
    if (!prims.has(target)) at(`target <${m[1]}> does not resolve to a prim`);
  }
  for (const m of text.matchAll(/@([^@]+)@/g)) {
    const ref = m[1]!.replace(/^\.\//, '');
    if (!files.has(ref)) at(`asset @${m[1]}@ is not in the package`);
  }

  for (const prim of prims.values()) {
    if (prim.type !== 'Mesh') continue;
    const body = prim.body.join('\n');
    const arr = (name: string): string | undefined => new RegExp(`\\b${name.replace(/[[\]]/g, '\\$&')} = \\[([^\\]]*)\\]`).exec(body)?.[1];
    const ints = (s: string | undefined) => (s ? s.split(',').map((x) => Number(x.trim())) : []);
    const tuples = (s: string | undefined) => (s ? [...s.matchAll(/\(([^)]*)\)/g)].map((t) => t[1]!.split(',').map((x) => Number(x.trim()))) : []);
    const counts = ints(arr('int[] faceVertexCounts'));
    const idx = ints(arr('int[] faceVertexIndices'));
    const points = tuples(arr('point3f[] points'));
    const where = `${prim.path}`;
    if (!points.length) at(`${where}: mesh has no points`);
    if (counts.reduce((a, b) => a + b, 0) !== idx.length) at(`${where}: faceVertexCounts add up to ${counts.reduce((a, b) => a + b, 0)}, faceVertexIndices has ${idx.length}`);
    if (counts.some((c) => !Number.isInteger(c) || c < 3)) at(`${where}: a face has fewer than 3 vertices`);
    const bad = idx.find((i) => !Number.isInteger(i) || i < 0 || i >= points.length);
    if (bad !== undefined) at(`${where}: face index ${bad} out of range (${points.length} points)`);
    if (points.some((p) => p.length !== 3 || p.some((v) => !Number.isFinite(v)))) at(`${where}: points must be finite (x, y, z)`);
    for (const [decl, len] of [['normal3f[] normals', 3], ['texCoord2f[] primvars:st', 2]] as const) {
      const vals = tuples(arr(decl));
      if (!vals.length) continue;
      if (vals.some((p) => p.length !== len || p.some((v) => !Number.isFinite(v)))) at(`${where}: ${decl} has non-finite values`);
      if (vals.length !== points.length && vals.length !== idx.length) at(`${where}: ${decl} has ${vals.length} values for ${points.length} points`);
    }
  }
}
