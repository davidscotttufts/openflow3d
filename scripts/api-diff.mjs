// "Additions only" between two API surfaces (api/exports.json and
// api/signatures.json, as scripts/api-surface.mjs writes them): what a caller
// of the older one could depend on that the newer one no longer has. A new
// export, member or overload is fine; a removed export, a changed kind or a
// changed or removed signature line is listed.
import { execFileSync } from 'node:child_process';
// The parser of TypeScript 5.9 (as scripts/api-surface.mjs uses): TypeScript 7 has no such API.
import ts from 'typescript-5';

/**
 * A signature line with each run of string literals in a union in alphabetical
 * order. TypeScript prints them in the order it first met each literal, so a new
 * type anywhere can reorder one that nobody touched; the type is the same.
 * A run next to an `&` is left alone.
 */
const unionOrder = (line) =>
  line.replace(/"[^"]*"(?: \| "[^"]*")*/g, (run, at) => (line.slice(0, at).endsWith('& ') || line.slice(at + run.length).startsWith(' &') ? run : run.match(/"[^"]*"/g).sort().join(' | ')));

/**
 * A signature line without the wording of its `description` texts: the JSON
 * Schema constants (scenarioJsonSchema) carry their help texts as literal
 * types, and a reworded one changes nothing a caller depends on.
 */
const withoutDescriptions = (line) => line.replace(/\bdescription: "(?:[^"\\]|\\.)*"/g, 'description: string');

const printer = ts.createPrinter({ removeComments: true });

/**
 * A type printed with the members of each object type (when all are plain
 * properties) in name order and the parts of each union in text order, or null
 * when `text` doesn't parse as a type. Neither order is part of a type: the
 * compiler that writes the .d.ts files (TypeScript 5.9 or 7) decides it, and
 * TypeScript prints a type read from them in that order. Everything else
 * (names, optionality, `readonly`, literal values, parameter and tuple order,
 * overload order, intersections) stays as it was.
 */
function orderedType(text) {
  const sf = ts.createSourceFile('t.ts', `type T = ${text};`, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  if (sf.parseDiagnostics.length || sf.statements.length !== 1 || !ts.isTypeAliasDeclaration(sf.statements[0])) return null;
  const print = (n) => printer.printNode(ts.EmitHint.Unspecified, n, sf);
  const order = (context) => {
    const visit = (node) => {
      node = ts.visitEachChild(node, visit, context);
      if (ts.isTypeLiteralNode(node)) {
        // Call, construct and index signatures and methods keep their order (an overload's place matters).
        const keyed = node.members.every((m) => ts.isPropertySignature(m)) ? node.members.map((m) => [print(m.name), m]) : [];
        const members = keyed.length && new Set(keyed.map(([k]) => k)).size === keyed.length ? keyed.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, m]) => m) : [...node.members];
        return ts.setEmitFlags(ts.factory.updateTypeLiteralNode(node, ts.factory.createNodeArray(members)), ts.EmitFlags.SingleLine);
      }
      if (ts.isTupleTypeNode(node) || ts.isMappedTypeNode(node)) return ts.setEmitFlags(node, ts.EmitFlags.SingleLine);
      if (ts.isUnionTypeNode(node)) {
        const types = node.types.map((t) => [print(t), t]).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, t]) => t);
        return ts.factory.updateUnionTypeNode(node, ts.factory.createNodeArray(types));
      }
      return node;
    };
    return (root) => ts.visitNode(root, visit);
  };
  const type = ts.transform(sf.statements[0].type, [order]).transformed[0];
  return print(type);
}

function orderedLine(line) {
  const statik = line.startsWith('static ') ? 'static ' : '';
  const rest = line.slice(statik.length);
  const whole = orderedType(rest);
  if (whole !== null) return statik + whole;
  // A member: printed inside an object type, `{ name: type; }`, then unwrapped.
  const inObject = orderedType(`{ ${rest} }`);
  if (inObject !== null && inObject.startsWith('{ ') && inObject.endsWith('; }')) return statik + inObject.slice(2, -3);
  // A member whose name isn't an identifier (api-surface.mjs prints names unquoted: `high-bay: {…}`): its type alone.
  const named = /^((?:readonly )?[^\s"'{}()[\];,:]+(?::[^\s"'{}()[\];,:]+)*\??: )(.*)$/s.exec(rest);
  const type = named && orderedType(named[2]);
  if (type !== null && type !== undefined) return statik + named[1] + type;
  return null;
}

/**
 * A signature line (as scripts/api-surface.mjs writes it: a type, a function
 * signature, `new` and a signature, or a member `name: type`, maybe `static`)
 * in the order orderedType gives; the line as it was where it doesn't parse.
 */
export const canonicalOrder = (line) => orderedLine(line) ?? line;

const comparable = (line) => {
  const plain = withoutDescriptions(line);
  return orderedLine(plain) ?? unionOrder(plain);
};

/**
 * Where a member (`readonly name?: type; `) printed in an object type starts at
 * `j` in `s`, the index just past it (past its `; `); -1 where none does.
 */
function memberEnd(s, j) {
  const head = /^(?:readonly )?(?:[A-Za-z_$][\w$]*|"(?:[^"\\]|\\.)*")\??: /.exec(s.slice(j));
  if (!head) return -1;
  let depth = 0;
  for (let k = j + head[0].length; k < s.length; k++) {
    const c = s[k];
    if (c === '"') {
      for (k++; k < s.length && s[k] !== '"'; k++) if (s[k] === '\\') k++;
    } else if (c === '{' || c === '[' || c === '(') depth++;
    else if (c === '}' || c === ']' || c === ')') {
      if (--depth < 0) return -1;
    } else if (c === ';' && depth === 0) return s[k + 1] === ' ' ? k + 2 : -1;
  }
  return -1;
}

/**
 * Where a member is added at `pos` in the signature line `s`: `params`, how
 * many parameter lists (open parentheses) it is inside; `fn`, whether a
 * function type lies along the way to it other than those parameter lists (an
 * arrow before it, or a method's parameters closed before it).
 */
function placeOf(s, pos) {
  const stack = [];
  let fn = false; // along the path to the current level
  let member = false; // in the member being read at the current level
  let params = 0;
  for (let k = 0; k < pos; k++) {
    const c = s[k];
    if (c === '"') {
      for (k++; k < pos && s[k] !== '"'; k++) if (s[k] === '\\') k++;
    } else if (c === '{' || c === '[' || c === '(') {
      stack.push({ c, fn, member });
      fn = fn || member;
      member = false;
      if (c === '(') params++;
    } else if (c === '}' || c === ']' || c === ')') {
      const f = stack.pop();
      if (!f) break;
      ({ fn, member } = f);
      // A closed parameter list: what follows is a function's return type.
      if (c === ')') {
        params--;
        member = true;
      }
    } else if (c === '=' && s[k + 1] === '>') member = true;
    else if (c === ';') member = false;
  }
  return { params, fn: fn || member };
}

/** A signature line printed as a member, `name: type` (each property of a constant whose type is an object literal). */
const memberLine = (line) => /^(?:readonly )?(?:[A-Za-z_$][\w$]*|"(?:[^"\\]|\\.)*")\??: /.test(line);

/**
 * True when the type `now` is the type `was` with only members added that a
 * caller of `was` can't be broken by, and nothing else changed:
 * - a member in an output position (one a caller reads) of a constant whose type
 *   is an object literal, with no function type along the way: a value with
 *   more properties still is everything it was. The JSON Schema constants
 *   (scenarioJsonSchema) gain optional fields of the scenario format this way.
 * - an optional member of an object in a function's parameter list (directly,
 *   not inside another function type there): callers that leave it out still
 *   type-check. A required one there breaks them, so it is not accepted.
 * Anything else (a member added to a function's return type, inside a callback's
 * parameters, a required parameter member) counts as a change.
 */
export function addsMembersOnly(was, now) {
  const object = memberLine(was);
  let i = 0;
  let j = 0;
  while (i < was.length || j < now.length) {
    if (i < was.length && was[i] === now[j]) {
      i++;
      j++;
      continue;
    }
    // Back to where a member starts in both (they are the same up to here), and take one out of `now` there.
    let b = 0;
    while (b <= j && b <= i && !(j - b === 0 || now.slice(j - b - 2, j - b) === '; ' || now.slice(j - b - 2, j - b) === '{ ')) b++;
    if (b > j || b > i) return false;
    const at = j - b;
    // A member of the constant itself is a line of its own, never inserted into one.
    if (at === 0) return false;
    const end = memberEnd(now, at);
    if (end < 0) return false;
    const { params, fn } = placeOf(now, at);
    const optional = /^(?:readonly )?(?:[A-Za-z_$][\w$]*|"(?:[^"\\]|\\.)*")\?: /.test(now.slice(at));
    const output = params === 0 && !fn && object;
    const input = params === 1 && !fn && optional;
    if (!output && !input) return false;
    i -= b;
    j = end;
  }
  return true;
}

/**
 * Lines describing each removal or change, empty when `now` only adds to `was`.
 * `was` and `now` are { exports, signatures } (signatures may be missing in `was`).
 */
export function apiRemovals(was, now) {
  const out = [];
  for (const [entry, names] of Object.entries(was.exports ?? {}))
    for (const [name, kind] of Object.entries(names)) {
      const is = now.exports?.[entry]?.[name];
      if (is === undefined) out.push(`${entry}  ${name}: removed (was a ${kind})`);
      else if (is !== kind) out.push(`${entry}  ${name}: was a ${kind}, now a ${is}`);
    }
  for (const [entry, names] of Object.entries(was.signatures ?? {}))
    for (const [name, lines] of Object.entries(names)) {
      const is = now.signatures?.[entry]?.[name];
      if (!is) continue; // a removed export is listed above
      const have = new Set(is.map(comparable));
      const constant = was.exports?.[entry]?.[name] === 'const' && now.exports?.[entry]?.[name] === 'const';
      // A version constant (VERSION, PROOF_ENGINE) is the release's own version as a literal type:
      // it changes at every release by design, so the old release's version giving way to another
      // version string is not a removal. Any other change to it still is.
      if (was.tag && lines.length === 1 && lines[0] === JSON.stringify(was.tag.replace(/^v/, '')) && is.length === 1 && /^"\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?"$/.test(is[0])) continue;
      for (const l of lines) {
        const c = comparable(l);
        if (have.has(c) || (constant && [...have].some((h) => addsMembersOnly(c, h)))) continue;
        out.push(`${entry}  ${name}: no longer has  ${l}`);
      }
    }
  return out;
}

/** The newest release tag (vX.Y.Z or vX.Y.Z-pre.N) whose tree holds api/exports.json, or null. */
// versionsort.suffix=-: a pre-release (v1.0.0-rc.10) sorts before its release (v1.0.0), not after it.
export function lastReleaseWithApi(cwd) {
  let tags;
  try {
    tags = execFileSync('git', ['-c', 'versionsort.suffix=-', 'tag', '--list', 'v*', '--sort=-v:refname'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split('\n').filter(Boolean);
  } catch {
    return null;
  }
  for (const tag of tags) {
    const exports = gitJson(cwd, tag, 'api/exports.json');
    if (exports) return { tag, exports, signatures: gitJson(cwd, tag, 'api/signatures.json') ?? {} };
  }
  return null;
}

function gitJson(cwd, ref, file) {
  try {
    return JSON.parse(execFileSync('git', ['show', `${ref}:${file}`], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 }));
  } catch {
    return null;
  }
}
