// The expression language of a stock-and-flow model: a small parser of its
// own, so a model file can never run code. It reads numbers, names, + - * / ^,
// comparisons, and, or, not, if … then … else …, and a fixed list of
// functions. Nothing is ever passed to eval or Function.

/** A mistake in an expression, with where it is (`column`, counted from 1). */
export class SdExpressionError extends Error {
  constructor(
    message: string,
    /** Where the mistake is in the expression, counted from 1. */
    readonly column: number,
    /** The expression. */
    readonly expression: string,
  ) {
    super(`${message} at column ${column}`);
    this.name = 'SdExpressionError';
  }
}

/** A parsed expression. Positions are columns, counted from 1. */
export type SdNode =
  | { type: 'number'; value: number; pos: number }
  | { type: 'name'; name: string; pos: number }
  | { type: 'unary'; op: '-' | '+' | 'not'; arg: SdNode; pos: number }
  | { type: 'binary'; op: '+' | '-' | '*' | '/' | '^' | '<' | '<=' | '>' | '>=' | '==' | '!=' | 'and' | 'or'; left: SdNode; right: SdNode; pos: number }
  | { type: 'if'; cond: SdNode; then: SdNode; else: SdNode; pos: number }
  | { type: 'call'; name: string; args: SdNode[]; pos: number };

/** The functions an expression may call, with the number of arguments each takes. */
export const SD_FUNCTIONS: Readonly<Record<string, readonly [min: number, max: number]>> = {
  min: [1, Infinity],
  max: [1, Infinity],
  abs: [1, 1],
  exp: [1, 1],
  ln: [1, 1],
  sqrt: [1, 1],
  floor: [1, 1],
  ceil: [1, 1],
  pulse: [2, 3],
  step: [2, 2],
  ramp: [2, 3],
  delay1: [2, 3],
  smooth: [2, 3],
};

/** Words an expression gives a meaning of its own, so no variable may be called them. */
export const SD_KEYWORDS: readonly string[] = ['if', 'then', 'else', 'and', 'or', 'not', 'time', 'dt'];

/** Names that could reach an object's prototype in JavaScript: never a variable's name. */
const UNSAFE = new Set(['__proto__', 'constructor', 'prototype', 'hasOwnProperty', 'toString', 'valueOf', '__defineGetter__', '__defineSetter__', '__lookupGetter__', '__lookupSetter__', 'isPrototypeOf', 'propertyIsEnumerable', 'toLocaleString']);

/** Longest expression, in characters, and deepest nesting: a file can't make the parser run out of stack. */
const MAX_LENGTH = 10_000;
const MAX_DEPTH = 200;

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Why `name` can't name a variable, or null if it can. */
export function badSdName(name: string): string | null {
  if (typeof name !== 'string' || !NAME.test(name)) return `"${name}" is not a name: use letters, digits and _, starting with a letter or _`;
  if (UNSAFE.has(name)) return `"${name}" can't be used as a name`;
  if (SD_KEYWORDS.includes(name)) return `"${name}" is a word of the expression language and can't be used as a name`;
  if (Object.hasOwn(SD_FUNCTIONS, name)) return `"${name}" is a function and can't be used as a name`;
  return null;
}

type Token =
  | { kind: 'num'; value: number; pos: number }
  | { kind: 'name'; text: string; pos: number }
  | { kind: 'op'; text: string; pos: number }
  | { kind: 'end'; pos: number };

const OPS = ['<=', '>=', '==', '!=', '<>', '+', '-', '*', '/', '^', '<', '>', '=', '(', ')', ','];

function tokenize(src: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  const fail = (m: string, at: number): never => {
    throw new SdExpressionError(m, at + 1, src);
  };
  while (i < src.length) {
    const c = src[i]!;
    if (c === ' ' || c === '\t' || c === '\n' || c === '\r') {
      i++;
      continue;
    }
    if ((c >= '0' && c <= '9') || (c === '.' && /[0-9]/.test(src[i + 1] ?? ''))) {
      const m = /^(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?/.exec(src.slice(i))!;
      const after = src[i + m[0].length];
      if (after !== undefined && /[A-Za-z_.]/.test(after)) fail(`"${m[0]}${after}" is not a number`, i);
      out.push({ kind: 'num', value: Number(m[0]), pos: i + 1 });
      i += m[0].length;
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i))!;
      out.push({ kind: 'name', text: m[0], pos: i + 1 });
      i += m[0].length;
      continue;
    }
    const op = OPS.find((o) => src.startsWith(o, i));
    if (!op) fail(`unexpected character "${c}"`, i);
    out.push({ kind: 'op', text: op!, pos: i + 1 });
    i += op!.length;
  }
  out.push({ kind: 'end', pos: src.length + 1 });
  return out;
}

/**
 * Parse an expression. Throws an `SdExpressionError` naming the column of the
 * first mistake. Precedence, from loosest: `if … then … else …`; `or`; `and`;
 * `not`; comparisons (`<`, `<=`, `>`, `>=`, `==` or `=`, `!=` or `<>`, which
 * don't chain); `+ -`; `* /`; unary `-` and `+`; `^` (to the right, so
 * `-2^2` is -4 and `2^3^2` is 512). True is 1, false 0.
 */
export function parseSdExpression(src: string): SdNode {
  if (typeof src !== 'string') throw new SdExpressionError(`an expression must be a string, got ${src === null ? 'null' : typeof src}`, 1, String(src));
  if (src.length > MAX_LENGTH) throw new SdExpressionError(`the expression is longer than ${MAX_LENGTH} characters`, MAX_LENGTH + 1, src);
  const toks = tokenize(src);
  let k = 0;
  let depth = 0;
  const peek = () => toks[k]!;
  const fail = (m: string, at: number): never => {
    throw new SdExpressionError(m, at, src);
  };
  const what = (t: Token) => (t.kind === 'end' ? 'the end' : t.kind === 'num' ? `the number ${t.value}` : `"${t.text}"`);
  const isOp = (t: Token, ...ops: string[]) => t.kind === 'op' && ops.includes(t.text);
  const isWord = (t: Token, w: string) => t.kind === 'name' && t.text === w;
  const expectOp = (op: string, why: string) => {
    const t = peek();
    if (!isOp(t, op)) fail(`expected "${op}" ${why}, found ${what(t)}`, t.pos);
    k++;
  };
  const deeper = (pos: number) => {
    if (++depth > MAX_DEPTH) fail(`the expression is nested more than ${MAX_DEPTH} deep`, pos);
  };

  function expr(): SdNode {
    const t = peek();
    deeper(t.pos);
    let n: SdNode;
    if (isWord(t, 'if')) {
      k++;
      const cond = expr();
      if (!isWord(peek(), 'then')) fail(`expected "then", found ${what(peek())}`, peek().pos);
      k++;
      const a = expr();
      if (!isWord(peek(), 'else')) fail(`expected "else" (every if needs one), found ${what(peek())}`, peek().pos);
      k++;
      const b = expr();
      n = { type: 'if', cond, then: a, else: b, pos: t.pos };
    } else n = or();
    depth--;
    return n;
  }
  function or(): SdNode {
    let l = and();
    while (isWord(peek(), 'or')) {
      const pos = peek().pos;
      k++;
      l = { type: 'binary', op: 'or', left: l, right: and(), pos };
    }
    return l;
  }
  function and(): SdNode {
    let l = not();
    while (isWord(peek(), 'and')) {
      const pos = peek().pos;
      k++;
      l = { type: 'binary', op: 'and', left: l, right: not(), pos };
    }
    return l;
  }
  function not(): SdNode {
    const t = peek();
    if (isWord(t, 'not')) {
      k++;
      deeper(t.pos);
      const n: SdNode = { type: 'unary', op: 'not', arg: not(), pos: t.pos };
      depth--;
      return n;
    }
    return cmp();
  }
  function cmp(): SdNode {
    const l = add();
    const t = peek();
    if (!isOp(t, '<', '<=', '>', '>=', '==', '=', '!=', '<>')) return l;
    k++;
    const op = t.kind === 'op' ? (t.text === '=' ? '==' : t.text === '<>' ? '!=' : t.text) : '';
    const r = add();
    const t2 = peek();
    if (isOp(t2, '<', '<=', '>', '>=', '==', '=', '!=', '<>')) fail(`comparisons don't chain: write "a < b and b < c"`, t2.pos);
    return { type: 'binary', op: op as '<', left: l, right: r, pos: t.pos };
  }
  function add(): SdNode {
    let l = mul();
    for (let t = peek(); isOp(t, '+', '-'); t = peek()) {
      k++;
      l = { type: 'binary', op: (t as { text: '+' | '-' }).text, left: l, right: mul(), pos: t.pos };
    }
    return l;
  }
  function mul(): SdNode {
    let l = unary();
    for (let t = peek(); isOp(t, '*', '/'); t = peek()) {
      k++;
      l = { type: 'binary', op: (t as { text: '*' | '/' }).text, left: l, right: unary(), pos: t.pos };
    }
    return l;
  }
  function unary(): SdNode {
    const t = peek();
    if (isOp(t, '-', '+')) {
      k++;
      deeper(t.pos);
      const n: SdNode = { type: 'unary', op: (t as { text: '-' | '+' }).text, arg: unary(), pos: t.pos };
      depth--;
      return n;
    }
    return power();
  }
  function power(): SdNode {
    const base = primary();
    const t = peek();
    if (!isOp(t, '^')) return base;
    k++;
    deeper(t.pos);
    const n: SdNode = { type: 'binary', op: '^', left: base, right: unary(), pos: t.pos };
    depth--;
    return n;
  }
  function primary(): SdNode {
    const t = peek();
    if (t.kind === 'num') {
      k++;
      return { type: 'number', value: t.value, pos: t.pos };
    }
    if (isOp(t, '(')) {
      k++;
      const n = expr();
      expectOp(')', 'to close the "(" at column ' + t.pos);
      return n;
    }
    if (t.kind === 'name') {
      if (['then', 'else', 'and', 'or'].includes(t.text)) fail(`unexpected "${t.text}"`, t.pos);
      if (t.text === 'if' || t.text === 'not') fail(`"${t.text}" needs brackets here: write (${t.text} …)`, t.pos);
      k++;
      if (isOp(peek(), '(')) {
        const open = peek().pos;
        k++;
        const args: SdNode[] = [];
        if (!isOp(peek(), ')')) {
          args.push(expr());
          while (isOp(peek(), ',')) {
            k++;
            args.push(expr());
          }
        }
        expectOp(')', `to close the call of ${t.text} at column ${open}`);
        return { type: 'call', name: t.text, args, pos: t.pos };
      }
      return { type: 'name', name: t.text, pos: t.pos };
    }
    if (t.kind === 'end') return fail(src.trim() ? 'the expression ends too soon' : 'the expression is empty', t.pos);
    return fail(`unexpected ${what(t)}`, t.pos);
  }

  const root = expr();
  const t = peek();
  if (t.kind !== 'end') fail(`unexpected ${what(t)} after a complete expression`, t.pos);
  return root;
}

/** Every name an expression refers to (variables, lookups and functions it calls are told apart by `calls`). */
export function sdNames(node: SdNode, out: { names: { name: string; pos: number }[]; calls: { name: string; pos: number; args: number }[] } = { names: [], calls: [] }) {
  switch (node.type) {
    case 'name':
      out.names.push({ name: node.name, pos: node.pos });
      break;
    case 'unary':
      sdNames(node.arg, out);
      break;
    case 'binary':
      sdNames(node.left, out);
      sdNames(node.right, out);
      break;
    case 'if':
      sdNames(node.cond, out);
      sdNames(node.then, out);
      sdNames(node.else, out);
      break;
    case 'call':
      out.calls.push({ name: node.name, pos: node.pos, args: node.args.length });
      for (const a of node.args) sdNames(a, out);
      break;
  }
  return out;
}
