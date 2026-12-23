// A small, strict USDA (OpenUSD text layer) parser for the part of the format a
// layout needs: prims (def, over, class) with their metadata (references,
// payloads, inherits, variant selections, customData, kind, active,
// instanceable), attributes with default values and time samples,
// relationships, variant sets, and the layer's metadata. Anything else is an
// error with its line and column: nothing is guessed. Pure TypeScript, no
// dependency, no file or network access: it reads the text it is given.

/** An asset path (`@file.usda@`), with the prim path that may follow it in a reference. */
export class UsdAsset {
  constructor(
    readonly asset: string,
    readonly prim?: string,
  ) {}
}

/** A prim or property path (`</World/Layout>`). */
export class UsdPathValue {
  constructor(readonly path: string) {}
}

/** A bare word in a value (`None`, a token without quotes). */
export class UsdWord {
  constructor(readonly word: string) {}
}

/** A parsed value. Dictionaries are Maps, so no key can reach an object prototype. */
export type UsdValue = number | string | boolean | null | UsdAsset | UsdPathValue | UsdWord | UsdValue[] | Map<string, UsdValue>;

/** Metadata of a prim, property or layer: key → value, with list operations (`prepend references`) kept apart. */
export interface UsdMeta {
  values: Map<string, UsdValue>;
  /** `prepend`, `append`, `add`, `delete`, `reorder` or `explicit` (no prefix), per key. */
  ops: Map<string, string>;
  /** A bare string in the block. */
  doc?: string;
}

export interface UsdaProperty {
  name: string;
  /** The value type (`double3`, `token`, `point3f`) with `[]` for arrays, or `rel` for a relationship. */
  type: string;
  custom: boolean;
  /** `uniform`, `varying` or `config`, when written. */
  variability?: string;
  /** The default value, when there is one (`None` is null). */
  value?: UsdValue;
  /** Time samples in file order: [time code, value]. */
  samples?: [number, UsdValue][];
  /** A connection (`.connect`), when there is one. */
  connect?: UsdValue;
  meta?: UsdMeta;
  line: number;
}

export interface UsdaVariantSet {
  name: string;
  /** Variant name → the prim body that variant adds. */
  variants: Map<string, UsdaPrimSpec>;
}

export interface UsdaPrimSpec {
  specifier: 'def' | 'over' | 'class';
  /** The schema type (`Xform`, `Mesh`, `Scope`), or '' for a typeless prim. */
  type: string;
  name: string;
  /** Path in its own layer, such as `/World/Layout/belt`. */
  path: string;
  meta: UsdMeta;
  properties: Map<string, UsdaProperty>;
  children: UsdaPrimSpec[];
  variantSets: UsdaVariantSet[];
  line: number;
}

export interface UsdaLayer {
  /** The version after `#usda`, such as "1.0". */
  version: string;
  meta: UsdMeta;
  prims: UsdaPrimSpec[];
  /** Prims counted, at every depth (variants included). */
  primCount: number;
}

export interface UsdaLimits {
  /** Most nesting of prims and of values. */
  maxDepth: number;
  /** Most prims in the layer. */
  maxPrims: number;
  /** Most values in all arrays together (a point is 4: the tuple and its three numbers). */
  maxValues: number;
}

/** A parse error, with where it is. */
export class UsdaSyntaxError extends Error {
  constructor(
    message: string,
    readonly line: number,
    readonly column: number,
  ) {
    super(`line ${line}, column ${column}: ${message}`);
    this.name = 'UsdaSyntaxError';
  }
}

/** Keys that would reach an object's prototype if a dictionary were ever copied into a plain object. */
export const UNSAFE_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

type TokKind = 'punct' | 'num' | 'str' | 'word' | 'asset' | 'path' | 'eof';
interface Tok {
  kind: TokKind;
  text: string;
  num?: number;
  line: number;
  col: number;
}

const SPECIFIERS = new Set(['def', 'over', 'class']);
const LIST_OPS = new Set(['prepend', 'append', 'add', 'delete', 'reorder']);
const VARIABILITY = new Set(['uniform', 'varying', 'config']);
const NUMBER = /[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/y;
const WORD = /[A-Za-z_][A-Za-z0-9_:.]*/y;

class Lexer {
  pos = 0;
  line = 1;
  lineStart = 0;
  private peeked: Tok[] = [];
  constructor(private readonly s: string) {}

  private err(msg: string, line = this.line, col = this.pos - this.lineStart + 1): never {
    throw new UsdaSyntaxError(msg, line, col);
  }

  peek(n = 0): Tok {
    while (this.peeked.length <= n) this.peeked.push(this.read());
    return this.peeked[n]!;
  }

  next(): Tok {
    return this.peeked.length ? this.peeked.shift()! : this.read();
  }

  private skip(): void {
    const s = this.s;
    for (;;) {
      const c = s.charCodeAt(this.pos);
      if (c === 10) {
        this.pos++;
        this.line++;
        this.lineStart = this.pos;
      } else if (c === 32 || c === 9 || c === 13 || c === 0xfeff) this.pos++;
      else if (c === 35) {
        // # comment to the end of the line
        const e = s.indexOf('\n', this.pos);
        this.pos = e < 0 ? s.length : e;
      } else return;
    }
  }

  private read(): Tok {
    this.skip();
    const s = this.s;
    const line = this.line;
    const col = this.pos - this.lineStart + 1;
    if (this.pos >= s.length) return { kind: 'eof', text: '', line, col };
    const c = s[this.pos]!;
    if ('()[]{}=,:;'.includes(c)) {
      this.pos++;
      return { kind: 'punct', text: c, line, col };
    }
    if (c === '"' || c === "'") return { kind: 'str', text: this.string(c), line, col };
    if (c === '@') {
      if (s.startsWith('@@@', this.pos)) {
        const e = s.indexOf('@@@', this.pos + 3);
        if (e < 0) this.err('an asset path opened with @@@ is never closed', line, col);
        const text = s.slice(this.pos + 3, e);
        this.advance(e + 3);
        return { kind: 'asset', text, line, col };
      }
      const e = s.indexOf('@', this.pos + 1);
      const nl = s.indexOf('\n', this.pos + 1);
      if (e < 0 || (nl >= 0 && nl < e)) this.err('an asset path opened with @ is never closed on its line', line, col);
      const text = s.slice(this.pos + 1, e);
      this.pos = e + 1;
      return { kind: 'asset', text, line, col };
    }
    if (c === '<') {
      const e = s.indexOf('>', this.pos + 1);
      const nl = s.indexOf('\n', this.pos + 1);
      if (e < 0 || (nl >= 0 && nl < e)) this.err('a path opened with < is never closed on its line', line, col);
      const text = s.slice(this.pos + 1, e);
      this.pos = e + 1;
      return { kind: 'path', text, line, col };
    }
    NUMBER.lastIndex = this.pos;
    const m = NUMBER.exec(s);
    if (m) {
      this.pos += m[0].length;
      return { kind: 'num', text: m[0], num: Number(m[0]), line, col };
    }
    if ((c === '-' || c === '+') && /^[-+](inf|nan)\b/.test(s.slice(this.pos, this.pos + 5))) {
      const w = s.slice(this.pos + 1, this.pos + 4);
      this.pos += 4;
      return { kind: 'num', text: c + w, num: w === 'nan' ? NaN : c === '-' ? -Infinity : Infinity, line, col };
    }
    if (c === '!') {
      // !resetXformStack! and !invert! appear only inside strings; a bare one is not USDA.
      this.err('unexpected "!"', line, col);
    }
    WORD.lastIndex = this.pos;
    const w = WORD.exec(s);
    if (w) {
      this.pos += w[0].length;
      return { kind: 'word', text: w[0], line, col };
    }
    this.err(`unexpected character ${JSON.stringify(c)}`, line, col);
  }

  private advance(to: number): void {
    for (let i = this.pos; i < to; i++)
      if (this.s.charCodeAt(i) === 10) {
        this.line++;
        this.lineStart = i + 1;
      }
    this.pos = to;
  }

  private string(q: string): string {
    const s = this.s;
    const line = this.line;
    const col = this.pos - this.lineStart + 1;
    const triple = s.startsWith(q + q + q, this.pos);
    let i = this.pos + (triple ? 3 : 1);
    let out = '';
    for (;;) {
      if (i >= s.length) this.err('a string is never closed', line, col);
      const ch = s[i]!;
      if (ch === '\\') {
        const n = s[i + 1];
        if (n === undefined) this.err('a string ends in a backslash', line, col);
        const esc: Record<string, string> = { n: '\n', t: '\t', r: '\r', '\\': '\\', '"': '"', "'": "'", '0': '\0', a: '\x07', b: '\b', f: '\f', v: '\v' };
        if (n in esc) {
          out += esc[n];
          i += 2;
        } else if (n === 'x' && /^[0-9a-fA-F]{2}$/.test(s.slice(i + 2, i + 4))) {
          out += String.fromCharCode(parseInt(s.slice(i + 2, i + 4), 16));
          i += 4;
        } else {
          out += n;
          i += 2;
        }
        continue;
      }
      if (triple ? s.startsWith(q + q + q, i) : ch === q) break;
      if (!triple && ch === '\n') this.err('a string runs past the end of its line (use """ for text over several lines)', line, col);
      out += ch;
      i++;
    }
    this.advance(i + (triple ? 3 : 1));
    return out;
  }
}

/**
 * Parse USDA text into its layer: prims, properties and metadata. Strict:
 * anything outside the grammar is a `UsdaSyntaxError` naming its line and
 * column, and the limits are checked as it goes.
 */
export function parseUsda(text: string, limits: UsdaLimits): UsdaLayer {
  const head = /^﻿?#usda[ \t]+([0-9]+(?:\.[0-9]+)*)[ \t]*(?:\r?\n|$)/.exec(text);
  if (!head) throw new UsdaSyntaxError('a USDA layer starts with "#usda 1.0"', 1, 1);
  const lx = new Lexer(text);
  // Past the header line (the lexer would read it as a comment anyway).
  let primCount = 0;
  let values = 0;

  const fail = (t: Tok, msg: string): never => {
    throw new UsdaSyntaxError(msg, t.line, t.col);
  };
  const desc = (t: Tok) => (t.kind === 'eof' ? 'the end of the file' : t.kind === 'str' ? `the string ${JSON.stringify(t.text.slice(0, 40))}` : `"${t.text}"`);
  const expect = (p: string): Tok => {
    const t = lx.next();
    if (t.kind !== 'punct' || t.text !== p) fail(t, `expected "${p}", found ${desc(t)}`);
    return t;
  };
  const isP = (t: Tok, p: string) => t.kind === 'punct' && t.text === p;
  const depthCheck = (t: Tok, depth: number) => {
    if (depth > limits.maxDepth) fail(t, `nested more than ${limits.maxDepth} levels deep (maxDepth)`);
  };
  const count = (t: Tok, n = 1) => {
    values += n;
    if (values > limits.maxValues) fail(t, `more than ${limits.maxValues} values in arrays (maxValues)`);
  };

  function value(depth: number): UsdValue {
    const t = lx.next();
    depthCheck(t, depth);
    switch (t.kind) {
      case 'num':
        return t.num!;
      case 'str':
        return t.text;
      case 'asset': {
        const p = lx.peek();
        if (p.kind === 'path') {
          lx.next();
          return new UsdAsset(t.text, p.text);
        }
        return new UsdAsset(t.text);
      }
      case 'path':
        return new UsdPathValue(t.text);
      case 'word':
        if (t.text === 'true') return true;
        if (t.text === 'false') return false;
        if (t.text === 'None') return null;
        if (t.text === 'inf') return Infinity;
        if (t.text === 'nan') return NaN;
        return new UsdWord(t.text);
      case 'punct':
        if (t.text === '(' || t.text === '[') {
          const close = t.text === '(' ? ')' : ']';
          const out: UsdValue[] = [];
          for (;;) {
            if (isP(lx.peek(), close)) {
              lx.next();
              break;
            }
            out.push(value(depth + 1));
            count(t);
            // A layer offset after an asset in a list: @a.usda@ (offset = 10)
            if (out[out.length - 1] instanceof UsdAsset && isP(lx.peek(), '(')) {
              lx.next();
              metaBody(')', depth + 1);
            }
            const sep = lx.next();
            if (isP(sep, close)) break;
            if (!isP(sep, ',')) fail(sep, `expected "," or "${close}", found ${desc(sep)}`);
          }
          return out;
        }
        if (t.text === '{') return dictionary(depth + 1);
    }
    return fail(t, `expected a value, found ${desc(t)}`);
  }

  /** A dictionary `{ type key = value ... }`, after its "{". */
  function dictionary(depth: number): Map<string, UsdValue> {
    const out = new Map<string, UsdValue>();
    for (;;) {
      const t = lx.next();
      depthCheck(t, depth);
      if (isP(t, '}')) return out;
      if (isP(t, ';')) continue;
      if (t.kind !== 'word') fail(t, `expected a type in a dictionary, found ${desc(t)}`);
      if (isP(lx.peek(), '[')) {
        lx.next();
        expect(']');
      }
      const k = lx.next();
      if (k.kind !== 'word' && k.kind !== 'str') fail(k, `expected a key in a dictionary, found ${desc(k)}`);
      if (UNSAFE_KEYS.has(k.text)) fail(k, `the key "${k.text}" is not allowed`);
      expect('=');
      out.set(k.text, value(depth + 1));
    }
  }

  /** Time samples `{ 0: v, 1: v }`, after the "=". */
  function samples(depth: number): [number, UsdValue][] {
    expect('{');
    const out: [number, UsdValue][] = [];
    for (;;) {
      const t = lx.next();
      depthCheck(t, depth);
      if (isP(t, '}')) return out;
      if (t.kind !== 'num' || !Number.isFinite(t.num)) fail(t, `expected a time code, found ${desc(t)}`);
      expect(':');
      out.push([t.num!, value(depth + 1)]);
      count(t);
      const sep = lx.peek();
      if (isP(sep, ',')) lx.next();
      else if (!isP(sep, '}')) fail(sep, `expected "," or "}", found ${desc(sep)}`);
    }
  }

  /** A metadata block's entries up to `close` (the "(" already read). */
  function metaBody(close: string, depth: number): UsdMeta {
    const meta: UsdMeta = { values: new Map(), ops: new Map() };
    for (;;) {
      const t = lx.next();
      depthCheck(t, depth);
      if (isP(t, close)) return meta;
      if (isP(t, ';')) continue;
      if (t.kind === 'str') {
        meta.doc = t.text;
        continue;
      }
      if (t.kind !== 'word') fail(t, `expected a metadata name, found ${desc(t)}`);
      let op = 'explicit';
      let key = t;
      if (LIST_OPS.has(t.text) && lx.peek().kind === 'word' && isP(lx.peek(1), '=')) {
        op = t.text;
        key = lx.next();
      }
      if (UNSAFE_KEYS.has(key.text)) fail(key, `the key "${key.text}" is not allowed`);
      expect('=');
      const v = value(depth + 1);
      // A single asset reference with a layer offset: references = @a.usda@ (offset = 10)
      if (v instanceof UsdAsset && isP(lx.peek(), '(')) {
        lx.next();
        metaBody(')', depth + 1);
      }
      meta.values.set(key.text, v);
      meta.ops.set(key.text, op);
    }
  }

  function primSpec(parent: string, depth: number): UsdaPrimSpec {
    const spec = lx.next();
    depthCheck(spec, depth);
    let type = '';
    if (lx.peek().kind === 'word') type = lx.next().text;
    const nameTok = lx.next();
    if (nameTok.kind !== 'str') fail(nameTok, `expected the prim's name in quotes, found ${desc(nameTok)}`);
    const name = nameTok.text;
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) fail(nameTok, `"${name}" is not a valid prim name (letters, digits and _, not starting with a digit)`);
    if (++primCount > limits.maxPrims) fail(nameTok, `more than ${limits.maxPrims} prims (maxPrims)`);
    const path = `${parent}/${name}`;
    let meta: UsdMeta = { values: new Map(), ops: new Map() };
    if (isP(lx.peek(), '(')) {
      lx.next();
      meta = metaBody(')', depth + 1);
    }
    expect('{');
    const prim: UsdaPrimSpec = { specifier: spec.text as UsdaPrimSpec['specifier'], type, name, path, meta, properties: new Map(), children: [], variantSets: [], line: spec.line };
    primBody(prim, depth + 1);
    return prim;
  }

  /** A prim's body up to its "}". */
  function primBody(prim: UsdaPrimSpec, depth: number): void {
    for (;;) {
      const t = lx.peek();
      depthCheck(t, depth);
      if (isP(t, '}')) {
        lx.next();
        return;
      }
      if (isP(t, ';')) {
        lx.next();
        continue;
      }
      if (t.kind === 'eof') fail(t, `prim ${prim.path} is never closed with "}"`);
      if (t.kind !== 'word') fail(t, `expected a prim, property or "}", found ${desc(t)}`);
      if (SPECIFIERS.has(t.text) && (lx.peek(1).kind === 'str' || (lx.peek(1).kind === 'word' && lx.peek(2).kind === 'str'))) {
        const child = primSpec(prim.path, depth + 1);
        prim.children.push(child);
        continue;
      }
      if (t.text === 'variantSet' && lx.peek(1).kind === 'str') {
        lx.next();
        prim.variantSets.push(variantSet(prim, depth + 1));
        continue;
      }
      if (t.text === 'reorder' && lx.peek(1).kind === 'word' && (lx.peek(1).text === 'nameChildren' || lx.peek(1).text === 'properties')) {
        lx.next();
        lx.next();
        expect('=');
        value(depth + 1);
        continue;
      }
      property(prim, depth);
    }
  }

  function variantSet(prim: UsdaPrimSpec, depth: number): UsdaVariantSet {
    const name = lx.next().text;
    expect('=');
    expect('{');
    const set: UsdaVariantSet = { name, variants: new Map() };
    for (;;) {
      const t = lx.next();
      depthCheck(t, depth);
      if (isP(t, '}')) return set;
      if (t.kind !== 'str') fail(t, `expected a variant name in quotes, found ${desc(t)}`);
      let meta: UsdMeta = { values: new Map(), ops: new Map() };
      if (isP(lx.peek(), '(')) {
        lx.next();
        meta = metaBody(')', depth + 1);
      }
      expect('{');
      if (++primCount > limits.maxPrims) fail(t, `more than ${limits.maxPrims} prims (maxPrims)`);
      const body: UsdaPrimSpec = { specifier: 'over', type: '', name: prim.name, path: prim.path, meta, properties: new Map(), children: [], variantSets: [], line: t.line };
      primBody(body, depth + 1);
      set.variants.set(t.text, body);
    }
  }

  function property(prim: UsdaPrimSpec, depth: number): void {
    const first = lx.peek();
    let custom = false;
    let variability: string | undefined;
    let t = lx.next();
    if (LIST_OPS.has(t.text) && lx.peek().kind === 'word') t = lx.next(); // prepend rel …
    if (t.text === 'custom') {
      custom = true;
      t = lx.next();
    }
    if (VARIABILITY.has(t.text)) {
      variability = t.text;
      t = lx.next();
    }
    if (t.kind !== 'word') fail(t, `expected a property type, found ${desc(t)}`);
    let type = t.text;
    if (type !== 'rel' && isP(lx.peek(), '[')) {
      lx.next();
      expect(']');
      type += '[]';
    }
    const nameTok = lx.next();
    if (nameTok.kind !== 'word') fail(nameTok, `expected a property name after "${type}", found ${desc(nameTok)}`);
    let name = nameTok.text;
    let part: 'value' | 'samples' | 'connect' = 'value';
    if (name.endsWith('.timeSamples')) {
      name = name.slice(0, -'.timeSamples'.length);
      part = 'samples';
    } else if (name.endsWith('.connect')) {
      name = name.slice(0, -'.connect'.length);
      part = 'connect';
    } else if (name.endsWith('.spline')) fail(nameTok, 'spline animation is not read; bake it to time samples');
    if (!/^[A-Za-z_][A-Za-z0-9_:]*$/.test(name)) fail(nameTok, `"${name}" is not a valid property name`);
    if (UNSAFE_KEYS.has(name)) fail(nameTok, `the property name "${name}" is not allowed`);
    const prop: UsdaProperty = prim.properties.get(name) ?? { name, type, custom, line: first.line };
    if (variability) prop.variability = variability;
    if (isP(lx.peek(), '=')) {
      lx.next();
      if (part === 'samples') prop.samples = samples(depth + 1);
      else if (part === 'connect') prop.connect = value(depth + 1);
      else prop.value = value(depth + 1);
    }
    if (isP(lx.peek(), '(')) {
      lx.next();
      prop.meta = metaBody(')', depth + 1);
    }
    prim.properties.set(name, prop);
  }

  const layer: UsdaLayer = { version: head[1]!, meta: { values: new Map(), ops: new Map() }, prims: [], primCount: 0 };
  if (isP(lx.peek(), '(')) {
    lx.next();
    layer.meta = metaBody(')', 1);
  }
  for (;;) {
    const t = lx.peek();
    if (t.kind === 'eof') break;
    if (t.kind === 'word' && SPECIFIERS.has(t.text)) {
      layer.prims.push(primSpec('', 1));
      continue;
    }
    fail(t, `expected a prim (def, over or class), found ${desc(t)}`);
  }
  layer.primCount = primCount;
  return layer;
}
