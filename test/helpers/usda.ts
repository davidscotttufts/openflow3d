// A small USDA reader for tests: prim paths, and each attribute's default value
// and time samples, as text. Enough for the files openflow3d writes (one prim
// header or attribute per line, time samples one per line); not a USD parser.

export interface UsdaAttr {
  type: string;
  value?: string;
  samples?: Map<number, string>;
}

export interface UsdaPrim {
  path: string;
  specifier: string;
  type: string;
  attrs: Map<string, UsdaAttr>;
  /** Text of the prim's metadata block (between its parentheses). */
  meta: string;
}

export interface UsdaStage {
  /** The layer's metadata block. */
  meta: string;
  prims: Map<string, UsdaPrim>;
}

export function readUsda(text: string): UsdaStage {
  const lines = text.split('\n');
  if (lines[0] !== '#usda 1.0') throw new Error(`not a USDA layer: ${lines[0]}`);
  const prims = new Map<string, UsdaPrim>();
  const stack: UsdaPrim[] = [];
  let pending: UsdaPrim | null = null;
  let meta = '';
  let i = 1;
  // Layer metadata.
  if (lines[i] === '(') {
    for (i++; lines[i] !== ')'; i++) meta += `${lines[i]}\n`;
    i++;
  }
  for (; i < lines.length; i++) {
    const line = lines[i]!.trim();
    if (!line || line.startsWith('#')) continue;
    const head = /^(def|class|over)\s+(?:(\w+)\s+)?"([^"]+)"(\s*\()?$/.exec(line);
    if (head) {
      const parent = stack.length ? stack[stack.length - 1]!.path : '';
      pending = { path: `${parent}/${head[3]}`, specifier: head[1]!, type: head[2] ?? '', attrs: new Map(), meta: '' };
      if (head[4]) for (i++; lines[i]!.trim() !== ')'; i++) pending.meta += `${lines[i]!.trim()}\n`;
      continue;
    }
    if (line === '{') {
      if (!pending) throw new Error(`line ${i + 1}: "{" without a prim`);
      if (prims.has(pending.path)) throw new Error(`line ${i + 1}: prim ${pending.path} twice`);
      prims.set(pending.path, pending);
      stack.push(pending);
      pending = null;
      continue;
    }
    if (line === '}') {
      if (!stack.pop()) throw new Error(`line ${i + 1}: "}" closes nothing`);
      continue;
    }
    const prim = stack[stack.length - 1];
    if (!prim) throw new Error(`line ${i + 1}: an attribute outside any prim: ${line}`);
    const ts = /^(?:(?:uniform|custom)\s+)*([\w[\]]+)\s+([\w:]+)\.timeSamples = \{$/.exec(line);
    if (ts) {
      const samples = new Map<number, string>();
      for (i++; lines[i]!.trim() !== '}'; i++) {
        const s = /^(\d+): (.*),$/.exec(lines[i]!.trim());
        if (!s) throw new Error(`line ${i + 1}: not a time sample: ${lines[i]}`);
        if (samples.has(Number(s[1]))) throw new Error(`line ${i + 1}: time ${s[1]} twice`);
        samples.set(Number(s[1]), s[2]!);
      }
      const a = prim.attrs.get(ts[2]!) ?? { type: ts[1]! };
      a.samples = samples;
      prim.attrs.set(ts[2]!, a);
      continue;
    }
    const attr = /^(?:(?:uniform|custom)\s+)*([\w[\]]+)\s+([\w:]+)(?: = (.*?))?(\s*\()?$/.exec(line);
    if (!attr) throw new Error(`line ${i + 1}: can't read: ${line}`);
    if (attr[4]) for (i++; lines[i]!.trim() !== ')'; i++);
    const a = prim.attrs.get(attr[2]!) ?? { type: attr[1]! };
    if (attr[3] !== undefined) a.value = attr[3];
    prim.attrs.set(attr[2]!, a);
  }
  if (stack.length) throw new Error(`${stack.length} prims not closed`);
  return { meta, prims };
}

/** Numbers of a tuple or of a one-element tuple array: "(1, 2, 3)", "[(1, 2, 3)]". */
export const nums = (v: string): number[] => v.replace(/[[\]()]/g, '').split(',').map((x) => Number(x.trim()));

/**
 * An attribute's value at time code k, as USD gives it: the sample at k, else
 * the one before (held) when the one after is equal, else interpolated linearly
 * (numbers only); before the first sample, the first; after the last, the last.
 * Returns undefined when the attribute has neither samples nor a value.
 */
export function valueAt(a: UsdaAttr | undefined, k: number): string | undefined {
  if (!a) return undefined;
  if (!a.samples) return a.value;
  const times = [...a.samples.keys()].sort((x, y) => x - y);
  if (a.samples.has(k)) return a.samples.get(k);
  const after = times.find((t) => t > k);
  const before = [...times].reverse().find((t) => t < k);
  if (before === undefined) return a.samples.get(after!);
  if (after === undefined) return a.samples.get(before);
  const lo = a.samples.get(before)!;
  const hi = a.samples.get(after)!;
  if (lo === hi || a.type === 'token') return lo;
  const f = (k - before) / (after - before);
  const x = nums(lo);
  const y = nums(hi);
  return `(${x.map((v, j) => v + (y[j]! - v) * f).join(', ')})`;
}
