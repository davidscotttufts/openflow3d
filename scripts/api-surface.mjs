// Lists every public export of every entry point (from the built dist/), so a
// change to the public API shows up as a diff in api/exports.json.
// `node scripts/api-surface.mjs` prints it; `--write` updates the file.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

export function surface() {
  const out = {};
  // File-only exports (e.g. ./standalone/*) have no types and no API surface.
  const entries = Object.entries(pkg.exports).filter(([, v]) => typeof v === 'object' && v.types).map(([k, v]) => [k, join(root, v.types)]);
  const program = ts.createProgram(entries.map((e) => e[1]), { skipLibCheck: true, jsx: ts.JsxEmit.ReactJSX });
  const checker = program.getTypeChecker();
  for (const [name, file] of entries) {
    const sf = program.getSourceFile(file);
    if (!sf) throw new Error(`missing ${file}: run npm run build`);
    const mod = checker.getSymbolAtLocation(sf);
    const items = {};
    for (const sym of checker.getExportsOfModule(mod)) {
      const real = sym.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(sym) : sym;
      const f = real.flags;
      const kind =
        f & ts.SymbolFlags.Class ? 'class' : f & ts.SymbolFlags.Function ? 'function' : f & ts.SymbolFlags.Interface ? 'interface'
        : f & ts.SymbolFlags.TypeAlias ? 'type' : f & ts.SymbolFlags.Enum ? 'enum' : 'const';
      items[sym.getName()] = kind;
    }
    out[name] = Object.fromEntries(Object.entries(items).sort(([a], [b]) => a.localeCompare(b)));
  }
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const text = `${JSON.stringify(surface(), null, 2)}\n`;
  if (process.argv.includes('--write')) {
    writeFileSync(join(root, 'api/exports.json'), text);
    console.log('api/exports.json updated');
  } else if (process.argv.includes('--check')) {
    const now = readFileSync(join(root, 'api/exports.json'), 'utf8');
    if (now !== text) {
      console.error('The public API changed. If that is intended, run `npm run api -- --write`, add it to CHANGELOG.md, and follow docs/api.md for the version bump.');
      const a = JSON.parse(now), b = JSON.parse(text);
      for (const e of new Set([...Object.keys(a), ...Object.keys(b)]))
        for (const n of new Set([...Object.keys(a[e] ?? {}), ...Object.keys(b[e] ?? {})]))
          if (a[e]?.[n] !== b[e]?.[n]) console.error(`  ${e}  ${n}: ${a[e]?.[n] ?? '(none)'} -> ${b[e]?.[n] ?? 'removed'}`);
      process.exit(1);
    }
    console.log('Public API matches api/exports.json');
  } else process.stdout.write(text);
}
