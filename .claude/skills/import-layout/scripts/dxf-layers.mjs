#!/usr/bin/env node
// List what is in a DXF plan, per layer, before `openflow3d import`: entity types
// and counts, the drawing units ($INSUNITS) and the extent, and which layers the
// importer's default patterns pick as conveyors and stations. Then suggests the
// --conveyor-layer / --station-layer / --scale flags.
//
//   node dxf-layers.mjs plan.dxf [--conveyor-layer regex] [--station-layer regex] [--json]
import { readFileSync } from 'node:fs';
import { openflow3d } from './of3d.mjs';

const args = process.argv.slice(2);
const file = args.find((a, i) => !a.startsWith('--') && !['--conveyor-layer', '--station-layer'].includes(args[i - 1]));
const flag = (n) => {
  const i = args.indexOf(n);
  return i >= 0 ? args[i + 1] : undefined;
};
if (!file) {
  console.error('Usage: node dxf-layers.mjs <plan.dxf> [--conveyor-layer regex] [--station-layer regex] [--json]');
  process.exit(1);
}

let parseDxf;
try {
  ({ parseDxf } = await openflow3d());
} catch (e) {
  console.error(e.message);
  process.exit(1);
}

let bytes;
try {
  bytes = readFileSync(file);
} catch (e) {
  console.error(`${file}: ${e.code === 'ENOENT' ? 'no such file' : e.code === 'EISDIR' ? 'is a directory, not a DXF file' : `cannot be read (${e.code ?? e.message})`}`);
  process.exit(1);
}
const head = bytes.subarray(0, 32).toString('latin1');
if (/^AC10\d\d/.test(head)) {
  console.error(`${file} is a DWG file (${head.slice(0, 6)}). openflow3d reads ASCII DXF only. Convert it first, for example:
  ODA File Converter (free, GUI or CLI):  ODAFileConverter <in-dir> <out-dir> ACAD2018 DXF 0 1 "*.DWG"
  LibreDWG:                               dwg2dxf -o plan.dxf ${file}
  or in your CAD tool: Save As > DXF (ASCII), any version from R12.`);
  process.exit(2);
}
if (head.startsWith('AutoCAD Binary DXF')) {
  console.error(`${file} is a binary DXF. Save it again as ASCII DXF (or run it through ODA File Converter with output type DXF; DXB is the binary one).`);
  process.exit(2);
}

// An ASCII DXF is group-code/value line pairs starting with "0 / SECTION" (after any 999 comments).
const text = bytes.toString('utf8');
if (!/^(\s*999\s*\r?\n[^\n]*\n)*\s*0\s*\r?\n\s*SECTION\s*\r?\n/.test(text.slice(0, 65536))) {
  console.error(`${file} is not an ASCII DXF file (it should start with the group code 0 and SECTION). Export the plan from your CAD tool as DXF (ASCII).`);
  process.exit(1);
}
let conv;
let stat;
try {
  conv = new RegExp(flag('--conveyor-layer') ?? 'conv|belt|roller', 'i');
  stat = new RegExp(flag('--station-layer') ?? 'stat|pick|pack|work', 'i');
} catch (e) {
  console.error(`bad layer pattern: ${e.message}`);
  process.exit(1);
}
let parsed;
try {
  parsed = parseDxf(text);
} catch (e) {
  console.error(`${file}: ${e.message}`);
  process.exit(1);
}
const { entities, insunits } = parsed;
const UNIT_NAMES = { 0: 'unitless', 1: 'inches', 2: 'feet', 4: 'millimetres', 5: 'centimetres', 6: 'metres' };
const UNIT_SCALE = { 1: 0.0254, 2: 0.3048, 4: 0.001, 5: 0.01, 6: 1 };
const LINEAR = new Set(['LINE', 'LWPOLYLINE', 'POLYLINE', 'ARC']);
const POINTY = new Set(['INSERT', 'CIRCLE', 'POINT', 'LWPOLYLINE', 'POLYLINE']);

const layers = new Map();
const min = [Infinity, Infinity];
const max = [-Infinity, -Infinity];
for (const e of entities) {
  const l = layers.get(e.layer) ?? { layer: e.layer, total: 0, types: {}, blocks: {} };
  l.total++;
  l.types[e.type] = (l.types[e.type] ?? 0) + 1;
  if (e.type === 'INSERT') {
    const name = e.codes.find((c) => c[0] === 2)?.[1];
    if (name) l.blocks[name] = (l.blocks[name] ?? 0) + 1;
  }
  layers.set(e.layer, l);
  for (const [c, v] of e.codes) {
    const n = Number(v);
    if (!Number.isFinite(n)) continue;
    if (c === 10 || c === 11) (min[0] = Math.min(min[0], n)), (max[0] = Math.max(max[0], n));
    if (c === 20 || c === 21) (min[1] = Math.min(min[1], n)), (max[1] = Math.max(max[1], n));
  }
}

const rows = [...layers.values()].sort((a, b) => b.total - a.total);
for (const r of rows) {
  r.role = conv.test(r.layer) ? 'conveyor' : stat.test(r.layer) ? 'station' : 'ignored';
  r.usable = r.role === 'conveyor' ? Object.keys(r.types).some((t) => LINEAR.has(t)) : r.role === 'station' ? Object.keys(r.types).some((t) => POINTY.has(t)) : false;
}
const extent = Number.isFinite(min[0]) ? [max[0] - min[0], max[1] - min[1]] : null;
const scale = insunits !== null ? UNIT_SCALE[insunits] : undefined;
const suggestions = [];
if (!rows.some((r) => r.role === 'conveyor')) {
  const cand = rows.filter((r) => Object.keys(r.types).some((t) => LINEAR.has(t))).slice(0, 3).map((r) => r.layer);
  suggestions.push(`No layer matches the conveyor pattern. Layers with lines: ${cand.join(', ') || 'none'}. Pass --conveyor-layer "^(${cand.map((c) => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') || 'NAME'})$"`);
}
if (!rows.some((r) => r.role === 'station')) suggestions.push('No layer matches the station pattern: stations are optional, or pass --station-layer "regex" for the layer with station blocks/circles.');
if (scale === undefined) {
  const big = extent ? Math.max(...extent) : 0;
  const guess = big > 5000 ? 0.001 : big > 500 ? 0.01 : 1;
  suggestions.push(`No usable $INSUNITS (${insunits === null ? 'missing' : UNIT_NAMES[insunits] ?? insunits}). The drawing spans ${extent ? extent.map((v) => v.toFixed(0)).join(' × ') : '?'} units: pass --scale (metres per unit), probably ${guess}.`);
} else if (extent) {
  const m = extent.map((v) => v * scale);
  if (Math.max(...m) > 2000 || Math.max(...m) < 2) suggestions.push(`At ${UNIT_NAMES[insunits]} the plan is ${m.map((v) => v.toFixed(1)).join(' × ')} m: does that look right? If not, override with --scale.`);
}

if (args.includes('--json')) {
  console.log(JSON.stringify({ file, insunits, units: UNIT_NAMES[insunits] ?? null, metresPerUnit: scale ?? null, extent, layers: rows, suggestions }, null, 2));
} else {
  console.log(`${file}: ${entities.length} entities on ${rows.length} layers; units ${insunits === null ? 'not set' : `${UNIT_NAMES[insunits] ?? insunits}`}${extent ? `; extent ${extent.map((v) => v.toFixed(1)).join(' × ')} drawing units` : ''}`);
  for (const r of rows) {
    const types = Object.entries(r.types).map(([t, n]) => `${t} ${n}`).join(', ');
    const blocks = Object.keys(r.blocks).length ? `; blocks ${Object.entries(r.blocks).slice(0, 5).map(([b, n]) => `${b}×${n}`).join(', ')}` : '';
    console.log(`  ${r.role === 'ignored' ? ' ' : r.usable ? '✓' : '!'} ${r.layer.padEnd(24)} ${r.role.padEnd(9)} ${types}${blocks}`);
  }
  for (const s of suggestions) console.log(`→ ${s}`);
}
