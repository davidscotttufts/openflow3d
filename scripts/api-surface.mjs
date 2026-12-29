// Lists every public export of every entry point (from the built dist/), so a
// change to the public API shows up as a diff in api/exports.json (names and
// kinds) and api/signatures.json (each export's type: function signatures,
// class and interface members, type aliases), so a changed parameter or a
// removed field is caught too, not just a removed name.
// `node scripts/api-surface.mjs` prints the names; `--write` updates both files;
// `--check` fails when either differs from the build, or when the build drops
// or changes anything in the last release tag's api files (additions only).
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
// TypeScript 7 (the native compiler) has no compiler API like this one, so the
// listing reads the build with TypeScript 5.9, kept as the `typescript-5` dev dependency.
import ts from 'typescript-5';
import { apiRemovals, canonicalOrder, lastReleaseWithApi } from './api-diff.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

const F = ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.WriteArrowStyleSignature | ts.TypeFormatFlags.UseAliasDefinedOutsideCurrentScope;

/** One export's public shape, as text: what a caller can depend on. */
function signatureOf(checker, real, kind) {
  const decl = real.valueDeclaration ?? real.declarations?.[0];
  const typeText = (t) => checker.typeToString(t, decl, F);
  const members = (type) =>
    checker
      .getPropertiesOfType(type)
      .filter((p) => !p.getName().startsWith('#') && !(ts.getDeclarationModifierFlagsFromSymbol(p) & (ts.ModifierFlags.Private | ts.ModifierFlags.Protected)))
      .map((p) => `${p.getName()}${p.flags & ts.SymbolFlags.Optional ? '?' : ''}: ${typeText(checker.getTypeOfSymbolAtLocation(p, decl))}`)
      .sort();
  if (kind === 'function') {
    const t = checker.getTypeOfSymbolAtLocation(real, decl);
    return t.getCallSignatures().map((sig) => checker.signatureToString(sig, decl, F));
  }
  if (kind === 'class') {
    const ctor = checker.getTypeOfSymbolAtLocation(real, decl);
    return [
      ...ctor.getConstructSignatures().map((sig) => `new ${checker.signatureToString(sig, decl, F)}`),
      ...members(ctor).filter((m) => !m.startsWith('prototype:')).map((m) => `static ${m}`),
      ...members(checker.getDeclaredTypeOfSymbol(real)),
    ];
  }
  if (kind === 'interface') return members(checker.getDeclaredTypeOfSymbol(real));
  if (kind === 'type') return [checker.typeToString(checker.getDeclaredTypeOfSymbol(real), decl, F | ts.TypeFormatFlags.InTypeAlias)];
  if (kind === 'enum') return (real.exports ? [...real.exports.keys()] : []).sort();
  const t = checker.getTypeOfSymbolAtLocation(real, decl);
  const text = typeText(t);
  // An object constant (SCENARIO_LIMITS, a table of names) member by member,
  // like an interface, so a new key is an added line, not a changed one.
  if (text.startsWith('{') && !t.getCallSignatures().length && !t.getConstructSignatures().length) return members(t);
  return [text];
}

export function surface(withSignatures = false) {
  const out = {};
  const sigs = {};
  // File-only exports (e.g. ./standalone/*) have no types and no API surface.
  const entries = Object.entries(pkg.exports).filter(([, v]) => typeof v === 'object' && v.types).map(([k, v]) => [k, join(root, v.types)]);
  // The same type packages as the build (tsconfig.json "types"): an @types package that a dev
  // dependency brings along (@types/node, say) must not change how the API reads.
  const { types } = JSON.parse(readFileSync(join(root, 'tsconfig.json'), 'utf8')).compilerOptions;
  const program = ts.createProgram(entries.map((e) => e[1]), { skipLibCheck: true, jsx: ts.JsxEmit.ReactJSX, ...(types ? { types } : {}) });
  const checker = program.getTypeChecker();
  for (const [name, file] of entries) {
    const sf = program.getSourceFile(file);
    if (!sf) throw new Error(`missing ${file}: run npm run build`);
    const mod = checker.getSymbolAtLocation(sf);
    const items = {};
    const types = {};
    for (const sym of checker.getExportsOfModule(mod)) {
      const real = sym.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(sym) : sym;
      const f = real.flags;
      const kind =
        f & ts.SymbolFlags.Class ? 'class' : f & ts.SymbolFlags.Function ? 'function' : f & ts.SymbolFlags.Interface ? 'interface'
        : f & ts.SymbolFlags.TypeAlias ? 'type' : f & ts.SymbolFlags.Enum ? 'enum' : 'const';
      items[sym.getName()] = kind;
      if (withSignatures) types[sym.getName()] = signatureOf(checker, real, kind);
    }
    const sorted = (o) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)));
    out[name] = sorted(items);
    if (withSignatures) sigs[name] = sorted(types);
  }
  return withSignatures ? { exports: out, signatures: sigs } : out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const both = surface(true);
  const text = `${JSON.stringify(both.exports, null, 2)}\n`;
  const sigText = `${JSON.stringify(both.signatures, null, 2)}\n`;
  if (process.argv.includes('--write')) {
    writeFileSync(join(root, 'api/exports.json'), text);
    writeFileSync(join(root, 'api/signatures.json'), sigText);
    console.log('api/exports.json and api/signatures.json updated');
  } else if (process.argv.includes('--check')) {
    const now = readFileSync(join(root, 'api/exports.json'), 'utf8');
    let nowSig = '';
    try {
      nowSig = readFileSync(join(root, 'api/signatures.json'), 'utf8');
    } catch {}
    // The order of an object type's members and of a union's parts is not part of a type (the compiler that
    // wrote dist/'s .d.ts files picks it), so lines are compared in one order (canonicalOrder); all else counts.
    const ordered = (sigs) => Object.fromEntries(Object.entries(sigs).map(([e, names]) => [e, Object.fromEntries(Object.entries(names).map(([n, lines]) => [n, lines.map(canonicalOrder)]))]));
    const sameSigs = nowSig === sigText || (nowSig !== '' && JSON.stringify(ordered(JSON.parse(nowSig))) === JSON.stringify(ordered(both.signatures)));
    if (!sameSigs && now === text) {
      console.error('A public signature changed (api/signatures.json). If that is intended, run `npm run api -- --write`, add it to CHANGELOG.md, and follow docs/api.md for the version bump.');
      const a = nowSig ? ordered(JSON.parse(nowSig)) : {};
      const b = ordered(both.signatures);
      for (const e of new Set([...Object.keys(a), ...Object.keys(b)]))
        for (const n of new Set([...Object.keys(a[e] ?? {}), ...Object.keys(b[e] ?? {})])) {
          const was = new Set(a[e]?.[n] ?? []);
          const is = new Set(b[e]?.[n] ?? []);
          for (const x of was) if (!is.has(x)) console.error(`  ${e}  ${n}  - ${x}`);
          for (const x of is) if (!was.has(x)) console.error(`  ${e}  ${n}  + ${x}`);
        }
      process.exit(1);
    }
    if (now !== text) {
      console.error('The public API changed. If that is intended, run `npm run api -- --write`, add it to CHANGELOG.md, and follow docs/api.md for the version bump.');
      const a = JSON.parse(now), b = JSON.parse(text);
      for (const e of new Set([...Object.keys(a), ...Object.keys(b)]))
        for (const n of new Set([...Object.keys(a[e] ?? {}), ...Object.keys(b[e] ?? {})]))
          if (a[e]?.[n] !== b[e]?.[n]) console.error(`  ${e}  ${n}: ${a[e]?.[n] ?? '(none)'} -> ${b[e]?.[n] ?? 'removed'}`);
      process.exit(1);
    }
    console.log(`Public API matches api/exports.json and api/signatures.json${nowSig === sigText ? '' : ' (in another member or union order)'}`);
    // Additions only since the last release, not just since the last --write:
    // compare with api/exports.json and api/signatures.json as tagged.
    const release = lastReleaseWithApi(root);
    if (!release)
      console.log('No release tag with api/exports.json found (none yet, or the tags are not fetched: CI checks out with fetch-depth 0): not checked against a release.');
    else {
      const gone = apiRemovals(release, both);
      if (gone.length) {
        console.error(`The public API removed or changed something since ${release.tag} (additions only between releases; see docs/api.md):`);
        for (const g of gone) console.error(`  ${g}`);
        process.exit(1);
      }
      console.log(`Public API only adds to ${release.tag}${Object.keys(release.signatures).length ? '' : ' (its exports; that release predates api/signatures.json)'}`);
    }
  } else process.stdout.write(text);
}
