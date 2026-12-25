// Putting a brick's parameter values into its fragment and ports: `${param}`
// inside text, and whole values by JSON pointer (`bind`), where a value may be
// a small arithmetic expression. The expression parser is the system-dynamics
// one (src/sd/expr.ts); this file walks what it parsed. Nothing is ever passed
// to eval or Function, and no code of a brick runs.
import { SdExpressionError, parseSdExpression, type SdNode } from '../sd/expr.js';
import { BRICK_FUNCTIONS, LIBRARY_LIMITS, type BrickValues } from './spec.js';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);

/** Keys that could reach an object's prototype: never followed. */
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** A parsed `bind` expression and the parameters it names. */
export interface BrickExpr {
  node: SdNode;
  names: string[];
}

/**
 * Parse a `bind` expression: numbers, parameter names, `+ - * / ^`, brackets,
 * and `min`, `max`, `abs`, `sqrt`, `floor` and `ceil`. Throws an Error that
 * says what is wrong (with the column) for anything else: a comparison,
 * `if`, `and`, `or`, `not`, or another function.
 */
export function parseBrickExpr(src: string): BrickExpr {
  let node: SdNode;
  try {
    node = parseSdExpression(src);
  } catch (e) {
    throw new Error(e instanceof SdExpressionError ? e.message : String(e));
  }
  const names = new Set<string>();
  const walk = (n: SdNode): void => {
    switch (n.type) {
      case 'number':
        return;
      case 'name':
        names.add(n.name);
        return;
      case 'unary':
        if (n.op === 'not') throw new Error(`"not" at column ${n.pos} is not part of a brick expression: it is arithmetic only`);
        return walk(n.arg);
      case 'binary':
        if (!['+', '-', '*', '/', '^'].includes(n.op)) throw new Error(`"${n.op}" at column ${n.pos} is not part of a brick expression: it is arithmetic only (+ - * / ^)`);
        walk(n.left);
        return walk(n.right);
      case 'if':
        throw new Error(`"if" at column ${n.pos} is not part of a brick expression: it is arithmetic only`);
      case 'call':
        if (!(BRICK_FUNCTIONS as readonly string[]).includes(n.name)) throw new Error(`"${n.name}" at column ${n.pos} is not a function of a brick expression: use ${BRICK_FUNCTIONS.join(', ')}`);
        if (!n.args.length || (n.name !== 'min' && n.name !== 'max' && n.args.length !== 1)) throw new Error(`${n.name} at column ${n.pos} takes ${n.name === 'min' || n.name === 'max' ? 'one or more values' : 'one value'}`);
        return n.args.forEach(walk);
    }
  };
  walk(node);
  return { node, names: [...names] };
}

/** The value of a parsed expression. Every name must be a number in `values`. May give a number that is not finite (`1 / 0`). */
export function evalBrickExpr(node: SdNode, values: BrickValues): number {
  const go = (n: SdNode): number => {
    switch (n.type) {
      case 'number':
        return n.value;
      case 'name': {
        const v = Object.hasOwn(values, n.name) ? values[n.name] : undefined;
        return typeof v === 'number' ? v : NaN;
      }
      case 'unary':
        return n.op === '-' ? -go(n.arg) : n.op === '+' ? go(n.arg) : NaN;
      case 'binary': {
        const a = go(n.left);
        const b = go(n.right);
        return n.op === '+' ? a + b : n.op === '-' ? a - b : n.op === '*' ? a * b : n.op === '/' ? a / b : n.op === '^' ? a ** b : NaN;
      }
      case 'call': {
        const a = n.args.map(go);
        switch (n.name) {
          case 'min':
            return Math.min(...a);
          case 'max':
            return Math.max(...a);
          case 'abs':
            return Math.abs(a[0]!);
          case 'sqrt':
            return Math.sqrt(a[0]!);
          case 'floor':
            return Math.floor(a[0]!);
          case 'ceil':
            return Math.ceil(a[0]!);
        }
        return NaN;
      }
      case 'if':
        return NaN;
    }
  };
  return go(node);
}

/** The longest name a `${name}` can hold: a parameter's name is no longer (`LIBRARY_LIMITS.maxId`). */
const MAX_NAME = LIBRARY_LIMITS.maxId;

/**
 * Walk a text's `${name}` from left to right, in time that grows with the
 * text's length only: a "${" is looked at once, and its "}" is searched for
 * no further than a name can be long. (A regular expression for this goes
 * quadratic on a text of many "${" and no "}".) `lit` gets the text between,
 * with "$${" already turned into "${"; `name` gets each name; `open` gets the
 * place of a "${" that is not closed in time, which is then left as text.
 */
function walkText(text: string, lit: (s: string) => void, name: (n: string, raw: string) => void, open: (at: number) => void): void {
  let from = 0;
  for (;;) {
    const i = text.indexOf('${', from);
    if (i < 0) break;
    if (i > from && text[i - 1] === '$') {
      lit(`${text.slice(from, i - 1)}\${`);
      from = i + 2;
      continue;
    }
    const limit = Math.min(text.length, i + 2 + MAX_NAME + 1);
    let j = i + 2;
    while (j < limit && text[j] !== '}') j++;
    if (j < limit) {
      lit(text.slice(from, i));
      name(text.slice(i + 2, j), text.slice(i, j + 1));
      from = j + 1;
    } else {
      open(i);
      lit(text.slice(from, i + 2));
      from = i + 2;
    }
  }
  lit(text.slice(from));
}

/**
 * The names in the `${name}` of a text (`$${` is a plain `${` and names
 * nothing), and where the first `${` with no `}` within a name's length is
 * (counted from 0), or -1.
 */
export function textParams(text: string): { names: string[]; unclosed: number } {
  const names: string[] = [];
  let unclosed = -1;
  if (text.includes('${'))
    walkText(
      text,
      () => undefined,
      (n) => void names.push(n),
      (at) => {
        if (unclosed < 0) unclosed = at;
      },
    );
  return { names, unclosed };
}

/** A text with each `${name}` replaced by that parameter's value, and `$${` by `${`. A name not in `values` is left as it is. */
export function fillText(text: string, values: BrickValues): string {
  if (!text.includes('${')) return text;
  const out: string[] = [];
  walkText(
    text,
    (s) => void out.push(s),
    (n, raw) => void out.push(Object.hasOwn(values, n) ? String(values[n]) : raw),
    () => undefined,
  );
  return out.join('');
}

/**
 * The parts of an RFC 6901 JSON pointer (`/fragment/nodes/0/speed` is
 * `['fragment', 'nodes', '0', 'speed']`; `~1` is `/` and `~0` is `~`).
 * Throws an Error that says what is wrong.
 */
export function parsePointer(pointer: string): string[] {
  if (!pointer.startsWith('/')) throw new Error('must be a JSON pointer starting with "/", like "/fragment/nodes/0/speed"');
  const parts = pointer
    .slice(1)
    .split('/')
    .map((p) => {
      if (/~(?![01])/.test(p)) throw new Error('has a "~" that is not "~0" or "~1"');
      return p.replace(/~1/g, '/').replace(/~0/g, '~');
    });
  for (const p of parts) if (UNSAFE_KEYS.has(p)) throw new Error(`may not go through "${p}"`);
  return parts;
}

/** Where a pointer leads: the object or list that holds the value, and its key there. Throws an Error naming the part that is not there. */
export function followPointer(root: unknown, parts: readonly string[]): { parent: Obj | unknown[]; key: string | number } {
  let at: unknown = root;
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i]!;
    const last = i === parts.length - 1;
    const seen = `/${parts.slice(0, i + 1).join('/')}`;
    if (Array.isArray(at)) {
      if (!/^(0|[1-9][0-9]*)$/.test(p) || Number(p) >= at.length) throw new Error(`${seen} is not there: the list has ${at.length} ${at.length === 1 ? 'entry' : 'entries'}`);
      if (last) return { parent: at, key: Number(p) };
      at = at[Number(p)];
    } else if (isObj(at)) {
      if (!Object.hasOwn(at, p)) throw new Error(`${seen} is not there: write a value there for the parameter to replace`);
      if (last) return { parent: at, key: p };
      at = at[p];
    } else throw new Error(`${seen} is not there: what holds it is not an object or a list`);
  }
  throw new Error('names the whole brick');
}
