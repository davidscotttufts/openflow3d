// What a page can reach in dist/standalone/openflow3d.js, as text to diff between two
// builds: node scripts/standalone-surface.mjs <repo> <out.txt>
// Loads the script in jsdom and lists the globals it adds and every property path under
// OpenFlow3D: descriptor flags, kind, function arity, statics, prototype members and
// primitive values. Function names (the minifier's, which change from build to build)
// go to <out.txt>.names.
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync } from 'node:fs';
const [root, out] = process.argv.slice(2);
const require = createRequire(root + '/package.json');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');
const dom = new JSDOM('<!doctype html><body></body>', { runScripts: 'outside-only', pretendToBeVisual: true, url: 'http://localhost/' });
const before = new Set(Object.getOwnPropertyNames(dom.window));
new vm.Script(readFileSync(root + '/dist/standalone/openflow3d.js', 'utf8'), { filename: 'openflow3d.js' }).runInContext(dom.getInternalVMContext());
const w = dom.window;
const added = Object.getOwnPropertyNames(w).filter((k) => !before.has(k));
const lines = [`window globals added: ${added.join(',')}`];
const names = [];
const seen = new Map();
const W = w; // realm builtins to stop at
const builtinProtos = new Set([W.Object.prototype, W.Function.prototype, W.Array.prototype, W.EventTarget?.prototype, Object.prototype, Function.prototype]);
function desc(v) { try { return desc0(v); } catch (e) { return 'throws ' + e.message; } }
function desc0(v) {
  if (v === null) return 'null';
  const t = typeof v;
  if (t === 'function') return `function(len=${v.length})${/^class[\s{]/.test(Function.prototype.toString.call(v)) ? ' class' : ''}${Function.prototype.toString.call(v).includes('[native code]') ? ' native' : ''}`;
  if (t === 'object') return `object<${Object.prototype.toString.call(v)}>${Object.isFrozen(v) ? ' frozen' : ''}`;
  if (t === 'string') return `string ${JSON.stringify(v.length > 200 ? v.slice(0, 200) + '…(' + v.length + ')' : v)}`;
  return `${t} ${String(v)}`;
}
function walk(v, path, depth) {
  if (v === null || (typeof v !== 'object' && typeof v !== 'function')) return;
  if (builtinProtos.has(v)) return;
  if (seen.has(v)) { lines.push(`${path} = <same as ${seen.get(v)}>`); return; }
  seen.set(v, path);
  if (depth > 8) { lines.push(`${path} <depth limit>`); return; }
  if (typeof v === 'function') names.push(`${path}.name = ${JSON.stringify(v.name)}`);
  let keys;
  try { keys = Reflect.ownKeys(v); } catch (e) { lines.push(`${path} ownKeys throws: ${e.message}`); return; }
  if (Array.isArray(v) && v.length > 50) { lines.push(`${path} array length ${v.length} json-hash ${hash(v)}`); return; }
  for (const k of keys.sort((a, b) => String(a).localeCompare(String(b)))) {
    if (typeof v === 'function' && (k === 'name' || k === 'length' || k === 'arguments' || k === 'caller')) continue;
    const p = `${path}.${String(k)}`;
    const d = Object.getOwnPropertyDescriptor(v, k);
    const attrs = `${d.enumerable ? 'e' : '-'}${d.configurable ? 'c' : '-'}${'writable' in d ? (d.writable ? 'w' : '-') : 'a'}`;
    if (d.get || d.set) {
      let val, err;
      if (d.get) try { val = d.get.call(v); } catch (e) { err = e.message; }
      lines.push(`${p} [${attrs}] accessor${d.get ? ' get' : ''}${d.set ? ' set' : ''}${d.get ? ' -> ' + (err ? 'throws ' + err : desc(val)) : ''}`);
      if (d.get && !err && path.split('.').length < 3) walk(val, p, depth + 1); // export bindings are getters
      continue;
    }
    lines.push(`${p} [${attrs}] ${desc(d.value)}`);
    if (k === 'constructor' && path.endsWith('.prototype')) continue;
    walk(d.value, p, depth + 1);
  }
  const proto = Object.getPrototypeOf(v);
  if (proto && !builtinProtos.has(proto)) {
    lines.push(`${path} [[Prototype]] = ${seen.has(proto) ? seen.get(proto) : '(new)'}`);
    walk(proto, `${path}.[[Prototype]]`, depth + 1);
  }
}
import { createHash } from 'node:crypto';
function hash(v) { try { return createHash('sha1').update(JSON.stringify(v)).digest('hex').slice(0, 12); } catch { return 'unhashable'; } }
walk(w.OpenFlow3D, 'OpenFlow3D', 0);
writeFileSync(out, lines.join('\n') + '\n');
writeFileSync(out + '.names', names.join('\n') + '\n');
console.log(`${lines.length} paths, ${names.length} function names; top-level exports: ${Object.keys(w.OpenFlow3D).length}`);
