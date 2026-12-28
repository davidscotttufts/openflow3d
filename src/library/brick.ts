// A brick's checks, and filling in its parameters (`instantiateBrick`).
import { closest } from '../assets/slots.js';
import { composeScenario, validateComposeFile } from '../compose/compose.js';
import { ComposeError } from '../compose/error.js';
import { DEFAULT_TOLERANCE } from '../compose/limits.js';
import type { FragmentSpec, PortSpec } from '../compose/spec.js';
import { angleBetween, endOf, liftEnd, nodeRefs, pathEnds } from '../compose/transform.js';
import { canonicalJson, sha256Hex } from '../scenario/fingerprint.js';
import { validateScenario } from '../scenario/validate.js';
import type { PathSpec, Point } from '../scenario/spec.js';
import { badSdName } from '../sd/expr.js';
import { libraryPath, libraryUrl } from './ref.js';
import {
  BRICK_BASIS_FIELDS,
  BRICK_BASIS_LIMITS,
  BRICK_CONFIDENCE,
  BRICK_FIELDS,
  BRICK_FIGURE_FIELDS,
  BRICK_KEYS,
  BRICK_MODEL_FIELDS,
  BRICK_PARAM_KEYS,
  BRICK_PORT_FIELDS,
  LIBRARY_LIMITS,
  BRICK_PARAM_TYPES,
  PORT_KINDS,
  isNodeParam,
  type Brick,
  type BrickBasis,
  type BrickFigure,
  type BrickProvenance,
  type BrickModel,
  type BrickNodeRef,
  type BrickParam,
  type BrickParamType,
  type BrickPort,
  type BrickValues,
  type InstantiatedBrick,
  type LibraryIssue,
} from './spec.js';
import { evalBrickExpr, fillText, followPointer, parseBrickExpr, parsePointer, textParams } from './template.js';

type Obj = Record<string, unknown>;
const L = LIBRARY_LIMITS;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const what = (v: unknown) => (v === null ? 'null' : Array.isArray(v) ? 'a list' : typeof v);
/** A value in a message, cut short: a file may hold anything. */
export const show = (v: unknown): string => {
  if (v === undefined) return 'nothing';
  if (typeof v === 'number' || typeof v === 'boolean' || v === null) return String(v);
  return typeof v === 'string' ? JSON.stringify(v.length > 40 ? `${v.slice(0, 40)}…` : v) : what(v);
};
const reason = (e: unknown) => (e instanceof Error ? e.message : String(e));
const round = (v: number) => +v.toFixed(3);
/** Rounded to a nanometre, as composing does; never -0. */
const clean = (v: number) => Math.round(v * 1e9) / 1e9 || 0;
const join = (base: string, path: string) => (base ? (path.startsWith('[') ? `${base}${path}` : `${base}.${path}`) : path);

/** A library's or a brick's id: lower-case letters, digits and "-". */
export const ID = /^[a-z0-9][a-z0-9-]*$/;
const VERSION = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-[0-9A-Za-z][0-9A-Za-z.-]*)?$/;
/** Port ids, as compose's port names: letters, digits, "_" and "-". */
const NAME = /^[A-Za-z0-9_-]+$/;
const KEY = /^[A-Za-z0-9][A-Za-z0-9._/:@+-]*$/;
/** Values looked at in one fragment before giving up: more than any fragment under the size cap holds. */
const MAX_VALUES = 400_000;
const MAX_DEPTH = 64;

/** Thrown by `instantiateBrick`, `loadLibrary`, the solver and the bundle functions with every problem found. */
export class LibraryError extends Error {
  constructor(
    readonly issues: LibraryIssue[],
    what = 'Invalid library',
  ) {
    super(`${what}:\n${issues.map((i) => `  ${i.path}: ${i.message}`).join('\n')}`);
    this.name = 'LibraryError';
  }
}

type Err = (path: string, message: string) => void;

/** `more`: fields also taken and suggested, left out of the list the message gives (those added after 1.3, whose messages stay as they were). */
function unknownFields(o: Obj, fields: readonly string[], at: string, err: Err, more: readonly string[] = []): void {
  const all = [...fields, ...more];
  for (const k of Object.keys(o)) {
    if (all.includes(k)) continue;
    // A key of any length may come in: only a short one is compared with the fields.
    const near = k.length > 60 ? null : closest(k, all);
    err(join(at, k.length > 60 ? `${k.slice(0, 60)}…` : k), `unknown field${near ? ` (did you mean "${near}"?)` : ''}. Fields: ${fields.join(', ')}`);
  }
}

/** A text field: text, not over `most`, and not empty when `needed`. True when it is there and sound. */
function text(v: unknown, path: string, most: number, err: Err, needed = false): v is string {
  if (v === undefined) {
    if (needed) err(path, 'is missing');
    return false;
  }
  if (typeof v !== 'string') return err(path, `must be text, got ${what(v)}`), false;
  if (v.length > most) return err(path, `is ${v.length} characters long: the most is ${most}`), false;
  if (needed && !v) return err(path, 'must not be empty'), false;
  return true;
}

function words(v: unknown, path: string, most: number, err: Err): void {
  if (v === undefined) return;
  if (!Array.isArray(v)) return err(path, `must be a list of words, got ${what(v)}`);
  if (v.length > most) return err(path, `has ${v.length} entries: the most is ${most}`);
  v.forEach((w, i) => {
    if (text(w, `${path}[${i}]`, L.maxId, err, true) && v.indexOf(w) !== i) err(`${path}[${i}]`, `${show(w)} is listed twice`);
  });
}

/** A `path` or `url` reference: one of the two, and sound. */
function reference(o: Obj, at: string, err: Err): void {
  if (o.path !== undefined && o.url !== undefined) return err(at, 'has both "path" and "url": give one');
  if (o.path === undefined && o.url === undefined) return err(at, 'needs a "path" (a file beside the library) or a "url": a model or picture is named, never held');
  try {
    if (o.path !== undefined) libraryPath(o.path);
    else libraryUrl(o.url);
  } catch (e) {
    err(`${at}.${o.path !== undefined ? 'path' : 'url'}`, reason(e));
  }
}

/** Is `v` a sound value for the parameter? The reason it is not, or null. */
function valueProblem(p: BrickParam, v: unknown): string | null {
  if (p.type === 'boolean') return typeof v === 'boolean' ? null : `must be true or false, got ${show(v)}`;
  if (isNodeParam(p)) {
    if (typeof v !== 'string' || !v) return `must be the id of a node of the site, like "pack:bench", got ${show(v)}`;
    if (v.length > L.maxTitle) return `is ${v.length} characters long: the most is ${L.maxTitle}`;
    // eslint-disable-next-line no-control-regex
    const parts = v.split(':');
    const node = parts.pop()!;
    if (v.includes('/') || !node || v !== v.trim() || /[\u0000-\u001f\u007f]/.test(v) || !parts.every((part) => NAME.test(part))) {
      return `must be a node's id as it is in the composed site, like "pack:bench": the ids of the placed bricks joined by ":", then the node's id, with no "/" in front or inside, no space at either end and no control character, got ${show(v)}`;
    }
    return null;
  }
  if (p.type === 'string') {
    if (typeof v !== 'string') return `must be text, got ${show(v)}`;
    const most = Math.min(isNum(p.maxLength) ? p.maxLength : L.maxString, L.maxString);
    if (v.length > most) return `is ${v.length} characters long: the most is ${most}`;
  } else {
    if (typeof v !== 'number') return `must be a number, got ${show(v)}`;
    if (!Number.isFinite(v)) return `must be a finite number, got ${v}`;
    if (p.type === 'integer' && !Number.isInteger(v)) return `must be a whole number, got ${v}`;
    if (isNum(p.minimum) && v < p.minimum) return `must be at least ${p.minimum}, got ${v}`;
    if (isNum(p.maximum) && v > p.maximum) return `must be at most ${p.maximum}, got ${v}`;
  }
  if (Array.isArray(p.enum) && !p.enum.includes(v as number | string)) return `must be one of ${p.enum.slice(0, 12).map(show).join(', ')}${p.enum.length > 12 ? ', …' : ''}, got ${show(v)}`;
  return null;
}

const B = BRICK_BASIS_LIMITS;
const DATE = /^(?!0000)(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

/** The checks of a basis: where a figure comes from. */
function checkBasis(v: unknown, at: string, err: Err): void {
  if (!isObj(v)) return err(at, `must be an object { confidence, source?, date?, url?, note? }, got ${what(v)}`);
  unknownFields(v, BRICK_BASIS_FIELDS, at, err);
  const c = v.confidence;
  if (c === undefined) err(`${at}.confidence`, `is missing: one of ${BRICK_CONFIDENCE.map(show).join(', ')}`);
  else if (typeof c !== 'string' || !(BRICK_CONFIDENCE as readonly string[]).includes(c)) err(`${at}.confidence`, `${show(c)} is not one of ${BRICK_CONFIDENCE.map(show).join(', ')}`);
  if (v.source !== undefined) text(v.source, `${at}.source`, B.maxSource, err, true);
  else if (c !== 'estimate') err(`${at}.source`, 'is missing: say where the figure comes from (only an estimate may leave it out)');
  text(v.note, `${at}.note`, B.maxSource, err);
  if (text(v.date, `${at}.date`, 10, err)) {
    const m = DATE.exec(v.date);
    if (!m || new Date(`${v.date}T00:00:00Z`).getUTCDate() !== Number(m[3])) err(`${at}.date`, `must be a date YYYY-MM-DD, got ${show(v.date)}`);
  }
  if (text(v.url, `${at}.url`, B.maxUrl, err)) {
    const m = /^https:\/\/([^\s@/?#]+)([/?#]\S*)?$/i.exec(v.url);
    const port = m && /:(\d*)$/.exec(m[1]!);
    if (!m) err(`${at}.url`, `must be an https URL with no user name or password, got ${show(v.url)}`);
    // eslint-disable-next-line no-control-regex
    else if (/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/.test(v.url)) err(`${at}.url`, 'must not hold a control character or a bidirectional-text mark');
    else if (port && !(Number(port[1]) >= 1 && Number(port[1]) <= 65535)) err(`${at}.url`, `has port ${show(port[1])}: a port is a number from 1 to 65535`);
  }
}

/** The checks of a brick's `figures`. */
function checkFigures(v: unknown, at: string, err: Err): void {
  if (v === undefined) return;
  if (!Array.isArray(v)) return err(at, `must be a list of figures { id, title, value, unit?, basis }, got ${what(v)}`);
  if (v.length > B.maxFigures) return err(at, `has ${v.length} figures: the most is ${B.maxFigures}`);
  const seen = new Set<string>();
  v.forEach((f: unknown, i: number) => {
    const fa = `${at}[${i}]`;
    if (!isObj(f)) return err(fa, `must be an object { id, title, value, unit?, basis }, got ${what(f)}`);
    unknownFields(f, BRICK_FIGURE_FIELDS, fa, err);
    if (text(f.id, `${fa}.id`, L.maxId, err, true)) {
      if (!NAME.test(f.id)) err(`${fa}.id`, `must be letters, digits, "_" and "-", got ${show(f.id)}`);
      else if (seen.has(f.id)) err(`${fa}.id`, `${show(f.id)} is listed twice`);
      seen.add(f.id);
    }
    text(f.title, `${fa}.title`, L.maxTitle, err, true);
    if (f.value === undefined) err(`${fa}.value`, 'is missing: a number or a text');
    else if (typeof f.value === 'string') text(f.value, `${fa}.value`, L.maxString, err);
    else if (!isNum(f.value)) err(`${fa}.value`, `must be a finite number or a text, got ${show(f.value)}`);
    text(f.unit, `${fa}.unit`, L.maxId, err);
    if (f.basis === undefined) err(`${fa}.basis`, 'is missing: say where the figure comes from');
    else checkBasis(f.basis, `${fa}.basis`, err);
  });
}

/** The checks of `params`. Gives the parameters that are sound, by name. */
function checkParams(params: unknown, at: string, err: Err): Map<string, BrickParam> {
  const out = new Map<string, BrickParam>();
  if (params === undefined) return err(at, 'is missing: a JSON Schema of the brick\'s parameters, { "type": "object", "properties": {} } for none'), out;
  if (!isObj(params)) return err(at, `must be an object { type: "object", properties }, got ${what(params)}`), out;
  unknownFields(params, ['type', 'properties', 'required', 'additionalProperties'], at, err);
  if (params.type !== 'object') err(`${at}.type`, `must be "object", got ${show(params.type)}`);
  if (params.additionalProperties !== undefined && params.additionalProperties !== false) err(`${at}.additionalProperties`, 'may only be false: a value for a parameter the brick does not have is always an error');
  if (!isObj(params.properties)) return err(`${at}.properties`, `must be an object of parameters by name, got ${what(params.properties)}`), out;
  const names = Object.keys(params.properties);
  let required: unknown[] = [];
  if (params.required !== undefined) {
    if (!Array.isArray(params.required)) err(`${at}.required`, `must be a list of parameter names, got ${what(params.required)}`);
    else if (params.required.length > L.maxParams) err(`${at}.required`, `has ${params.required.length} entries: the most is ${L.maxParams}`);
    else {
      required = params.required;
      required.forEach((r, i) => {
        if (typeof r !== 'string' || !Object.hasOwn(params.properties as Obj, r)) err(`${at}.required[${i}]`, `${show(r)} is not a parameter of the brick`);
        else if (required.indexOf(r) !== i) err(`${at}.required[${i}]`, `${show(r)} is listed twice`);
      });
    }
  }
  if (names.length > L.maxParams) return err(`${at}.properties`, `has ${names.length} parameters: the most is ${L.maxParams}`), out;
  for (const name of names) {
    const p = (params.properties as Obj)[name];
    const pa = `${at}.properties.${name.length > 60 ? `${name.slice(0, 60)}…` : name}`;
    if (name.length > L.maxId) {
      err(pa, `the name is ${name.length} characters long: the most is ${L.maxId}`);
      continue;
    }
    const bad = badSdName(name);
    if (bad) {
      err(pa, bad);
      continue;
    }
    if (!isObj(p)) {
      err(pa, `must be an object { type, title?, default?, … }, got ${what(p)}`);
      continue;
    }
    let ok = true;
    const e: Err = (path, message) => {
      ok = false;
      err(path, message);
    };
    unknownFields(p, BRICK_PARAM_KEYS, pa, e);
    // A parameter with a faulty basis is still a parameter: what names it is checked as usual.
    if (p.basis !== undefined) checkBasis(p.basis, `${pa}.basis`, err);
    if (typeof p.type !== 'string' || !(BRICK_PARAM_TYPES as readonly string[]).includes(p.type)) {
      e(`${pa}.type`, `must be one of ${BRICK_PARAM_TYPES.join(', ')}, got ${show(p.type)}`);
      continue;
    }
    const numeric = p.type === 'number' || p.type === 'integer';
    const node = p.type === 'node';
    if (p.optional !== undefined && typeof p.optional !== 'boolean') e(`${pa}.optional`, `must be true or false, got ${show(p.optional)}`);
    const optional = p.optional === true;
    text(p.title, `${pa}.title`, L.maxTitle, e);
    text(p.description, `${pa}.description`, L.maxText, e);
    for (const k of ['minimum', 'maximum'] as const) {
      if (p[k] === undefined) continue;
      if (!numeric) e(`${pa}.${k}`, `is for a number or an integer, not a ${p.type}`);
      else if (!isNum(p[k])) e(`${pa}.${k}`, `must be a finite number, got ${show(p[k])}`);
    }
    if (isNum(p.minimum) && isNum(p.maximum) && p.minimum > p.maximum) e(`${pa}.minimum`, `is ${p.minimum}, more than the maximum, ${p.maximum}`);
    if (p.maxLength !== undefined) {
      if (p.type !== 'string') e(`${pa}.maxLength`, `is for text, not a ${p.type}`);
      else if (!(Number.isInteger(p.maxLength) && (p.maxLength as number) >= 0 && (p.maxLength as number) <= L.maxString)) e(`${pa}.maxLength`, `must be a whole number from 0 to ${L.maxString}, got ${show(p.maxLength)}`);
    }
    if (p.enum !== undefined) {
      if (node) e(`${pa}.enum`, 'is for numbers and text: a library cannot know the ids of a site');
      else if (p.type === 'boolean') e(`${pa}.enum`, 'is for numbers and text: a boolean is already true or false');
      else if (!Array.isArray(p.enum) || !p.enum.length) e(`${pa}.enum`, 'must be a list of at least one value');
      else if (p.enum.length > L.maxEnum) e(`${pa}.enum`, `has ${p.enum.length} entries: the most is ${L.maxEnum}`);
      else
        p.enum.forEach((v, i) => {
          const problem = valueProblem({ ...(p as unknown as BrickParam), enum: undefined }, v);
          if (problem) e(`${pa}.enum[${i}]`, problem);
          else if ((p.enum as unknown[]).indexOf(v) !== i) e(`${pa}.enum[${i}]`, `${show(v)} is listed twice`);
        });
    }
    if (optional && required.includes(name)) e(`${pa}.optional`, 'is true, and the parameter is in "required": it is one or the other');
    if (p.default === undefined) {
      if (!required.includes(name) && !optional) e(pa, node ? 'a node parameter has no default: put it in "required", or give it "optional": true' : 'needs a "default", or to be in "required", or "optional": true');
    } else if (node) e(`${pa}.default`, 'a node parameter has no default: a library cannot know the ids of a site');
    else if (optional) e(`${pa}.default`, 'an optional parameter has no default: with one it would never be left out');
    else if (ok) {
      const problem = valueProblem(p as unknown as BrickParam, p.default);
      if (problem) e(`${pa}.default`, problem);
    }
    if (ok) out.set(name, p as unknown as BrickParam);
  }
  return out;
}

/** Walk a fragment: numbers that are not finite, text that names no parameter, depth and size. */
function checkFragmentValues(fragment: Obj, at: string, params: Map<string, BrickParam> | null, err: Err): boolean {
  let seen = 0;
  let ok = true;
  const walk = (v: unknown, path: string, depth: number): void => {
    if (!ok) return;
    if (++seen > MAX_VALUES) {
      ok = false;
      return err(at, `holds more than ${MAX_VALUES} values: too large for a brick`);
    }
    if (typeof v === 'number') {
      if (!Number.isFinite(v)) err(path, `must be a finite number, got ${v}`);
    } else if (typeof v === 'string') {
      if (params && v.includes('${')) {
        const found = textParams(v);
        for (const name of new Set(found.names)) if (isNodeParam(params.get(name))) err(path, `\${${name}} is a node parameter: it goes in through a "bind" entry, whole, not inside a text`);
        for (const name of new Set(found.names)) if (!params.has(name)) err(path, `\${${name.length > 40 ? `${name.slice(0, 40)}…` : name}} names no parameter of the brick${near(name, params.keys())} (write "$\${" for a plain "\${")`);
        if (found.unclosed >= 0) err(path, `has a "\${" at character ${found.unclosed + 1} with no "}" after a name (write "$\${" for a plain "\${")`);
      }
    } else if (v && typeof v === 'object') {
      if (depth >= MAX_DEPTH) {
        ok = false;
        return err(path, `is nested more than ${MAX_DEPTH} deep`);
      }
      if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${path}[${i}]`, depth + 1));
      else
        for (const k of Object.keys(v)) {
          // JSON may hold a key "__proto__"; writing to it would set a prototype, not a field.
          if (k === '__proto__') err(path, 'may not have a field named "__proto__"');
          else walk((v as Obj)[k], `${path}.${k}`, depth + 1);
        }
    }
  };
  walk(fragment, at, 0);
  return ok;
}

const near = (word: string, options: Iterable<string>): string => {
  if (word.length > 60) return '';
  const c = closest(word, [...options]);
  return c ? ` (did you mean "${c}"?)` : '';
};

function checkPoint(v: unknown, path: string, err: Err): v is Point {
  if (!(Array.isArray(v) && v.length === 3 && v.every(isNum))) return err(path, `must be [x, y, z] in metres, three finite numbers, got ${Array.isArray(v) ? `a list of ${v.length}` : show(v)}`), false;
  if (v.some((x) => Math.abs(x as number) > L.maxExtent)) return err(path, `must be within ±${L.maxExtent} m of the brick's origin`), false;
  return true;
}

/** The checks a brick's ports get before and after its parameters are filled in. */
function checkPorts(ports: unknown, fragment: unknown, at: string, err: Err): void {
  if (ports === undefined) return err(at, 'is missing: the list of the brick\'s ports ([] for none)');
  if (!Array.isArray(ports)) return err(at, `must be a list of ports, got ${what(ports)}`);
  if (ports.length > L.maxPorts) return err(at, `has ${ports.length} ports: the most is ${L.maxPorts}`);
  const fragPorts = isObj(fragment) && isObj(fragment.ports) ? fragment.ports : {};
  const ids = new Map<string, number>();
  ports.forEach((p: unknown, i: number) => {
    const pa = `${at}[${i}]`;
    if (!isObj(p)) return err(pa, `must be an object { id, kind, key, position, heading, tolerance }, got ${what(p)}`);
    unknownFields(p, BRICK_PORT_FIELDS, pa, err);
    if (text(p.id, `${pa}.id`, L.maxId, err, true)) {
      if (!NAME.test(p.id)) err(`${pa}.id`, `must be letters, digits, "_" and "-", got ${show(p.id)}`);
      else if (ids.has(p.id)) err(`${pa}.id`, `${show(p.id)} is also the id of ${at}[${ids.get(p.id)}]`);
      else ids.set(p.id, i);
    }
    const kindOk = typeof p.kind === 'string' && (PORT_KINDS as readonly string[]).includes(p.kind);
    if (!kindOk) err(`${pa}.kind`, `must be one of ${PORT_KINDS.join(', ')}${typeof p.kind === 'string' ? near(p.kind, PORT_KINDS) : ''}, got ${show(p.kind)}`);
    if (text(p.key, `${pa}.key`, L.maxId, err, true) && !KEY.test(p.key)) err(`${pa}.key`, `must be letters, digits and . _ / : @ + -, starting with a letter or digit, got ${show(p.key)}`);
    text(p.title, `${pa}.title`, L.maxTitle, err);
    checkPoint(p.position, `${pa}.position`, err);
    if (!isNum(p.heading) || Math.abs(p.heading) > 36_000) err(`${pa}.heading`, `must be degrees, a finite number within ±36000, got ${show(p.heading)}`);
    if (!isObj(p.tolerance)) err(`${pa}.tolerance`, `must be { distance, angle }, got ${what(p.tolerance)}`);
    else {
      unknownFields(p.tolerance, ['distance', 'angle'], `${pa}.tolerance`, err);
      if (!(isNum(p.tolerance.distance) && p.tolerance.distance >= 0 && p.tolerance.distance <= L.maxDistance)) err(`${pa}.tolerance.distance`, `must be metres from 0 to ${L.maxDistance}, got ${show(p.tolerance.distance)}`);
      if (!(isNum(p.tolerance.angle) && p.tolerance.angle >= 0 && p.tolerance.angle <= 180)) err(`${pa}.tolerance.angle`, `must be degrees from 0 to 180, got ${show(p.tolerance.angle)}`);
    }
    if (!kindOk) return;
    const flow = p.kind === 'flow-in' || p.kind === 'flow-out';
    if (!flow) {
      for (const k of ['port', 'track']) if (p[k] !== undefined) err(`${pa}.${k}`, `is for a flow port: a ${p.kind as string} port stands for no track`);
      return;
    }
    if (p.port !== undefined && p.track !== undefined) return err(pa, 'has both "port" and "track": give one');
    if (p.port === undefined && p.track === undefined) return err(pa, 'a flow port needs "track" (a track of the fragment) or "port" (a port of the fragment), so placing can join it');
    const want = p.kind === 'flow-in' ? 'in' : 'out';
    if (p.port !== undefined) {
      if (!text(p.port, `${pa}.port`, L.maxId, err, true)) return;
      const def = Object.hasOwn(fragPorts, p.port) ? fragPorts[p.port] : undefined;
      if (!isObj(def)) return err(`${pa}.port`, `the fragment has no port ${show(p.port)}${near(p.port, Object.keys(fragPorts))}`);
      if (def.direction !== want) err(`${pa}.port`, `the fragment's port ${show(p.port)} is an ${String(def.direction)} port; a ${p.kind as string} port needs an ${want} port`);
    } else if (text(p.track, `${pa}.track`, L.maxTitle, err, true) && typeof p.id === 'string' && Object.hasOwn(fragPorts, p.id)) {
      err(`${pa}.track`, `the fragment already has a port ${show(p.id)}: name it with "port", or give this port another id`);
    }
  });
}

/** Where a `node` parameter may go, as compose reads a reference to a node of the whole site. */
const NODE_REF_AT = /^fragment\/.*(\/(dest|route\/(0|[1-9][0-9]*))(\/(0|[1-9][0-9]*))?|\/release\/(from|to)\/(0|[1-9][0-9]*))$/;

/**
 * Why `parts` (a pointer that NODE_REF_AT takes) is no place where compose
 * reads a node of the site, or null when it is one: a load's destination of
 * a node of a type that sends loads, or a release of the fragment's demand.
 */
function notSentTo(brick: Obj, parts: string[]): string | null {
  const f = brick.fragment as Obj;
  if (parts[1] === 'demand') return /^fragment\/demand\/(0|[1-9][0-9]*)\/release\/(from|to)\/(0|[1-9][0-9]*)$/.test(parts.join('/')) ? null : 'an order stream is released only through its "release"';
  const n = parts[1] === 'nodes' && Array.isArray(f.nodes) ? f.nodes[Number(parts[2])] : undefined;
  if (!isObj(n)) return 'it goes only into a node\'s destination or a release of the fragment\'s demand';
  // Where compose looks: set a mark there, and see whether it reads it as a destination.
  const copy = clone(n);
  const rest = parts.slice(3);
  const { parent, key } = followPointer(copy, rest);
  (parent as Obj)[key as string] = '/';
  const want = rest.reduce((p, part) => (/^(0|[1-9][0-9]*)$/.test(part) ? `${p}[${part}]` : `${p}.${part}`), '');
  let found = false;
  nodeRefs(copy, '', (v, path) => ((found ||= path === want && /\.(dest|route\[\d+\])(\[\d+\])?$/.test(path)), v));
  return found ? null : `${String(n.type)} ${show(n.id)} sends no load from "/${rest.join('/')}": it goes only into a load's "dest" or "route" (a source's "load", a dock's "load", an aisle's "fill.load", a palletizer's "pallet", a depalletizer's "case")`;
}

/**
 * The whole pointer of a `bind` entry that names its node or port by id.
 * `parts` starts inside that node or port, or is the whole pointer already
 * (it starts with "fragment" for a node, "ports" for a port) and must then
 * lead into the one with that id. Throws an Error that says what is wrong.
 */
function withinById(brick: Obj, kind: 'node' | 'port', id: unknown, parts: string[]): string[] {
  const list: unknown = kind === 'node' ? (isObj(brick.fragment) ? brick.fragment.nodes : undefined) : brick.ports;
  const items = Array.isArray(list) ? list : [];
  const where = kind === 'node' ? 'the fragment' : 'the brick';
  if (typeof id !== 'string' || !id) throw new Error(`"${kind}" must be the id of a ${kind} of ${where}, got ${show(id)}`);
  const found: number[] = [];
  items.forEach((x, i) => isObj(x) && x.id === id && found.push(i));
  if (!found.length) throw new Error(`${where} has no ${kind} ${show(id)}${near(id, items.flatMap((x) => (isObj(x) && typeof x.id === 'string' ? [x.id] : [])))}`);
  if (found.length > 1) throw new Error(`${where} has ${found.length} ${kind}s with the id ${show(id)}`);
  const index = found[0]!;
  const prefix = kind === 'node' ? ['fragment', 'nodes'] : ['ports'];
  if (parts[0] !== prefix[0]) return [...prefix, String(index), ...parts];
  // A whole pointer and an id: the two must name the same thing.
  const given = parts[prefix.length];
  if (!prefix.every((part, i) => parts[i] === part) || given === undefined || !/^(0|[1-9][0-9]*)$/.test(given)) throw new Error(`starts with "/${prefix[0]}", so it must be a whole pointer into "/${prefix.join('/')}/<index>" to go with "${kind}": ${show(id)}; or start it inside the ${kind}`);
  if (Number(given) !== index) {
    const other = items[Number(given)];
    throw new Error(`leads into ${prefix[prefix.length - 1]}[${given}]${isObj(other) && typeof other.id === 'string' ? `, ${show(other.id)}` : ''}, but "${kind}" says ${show(id)}, which is ${prefix[prefix.length - 1]}[${index}]`);
  }
  return parts;
}

/** The placed id and fragment of the sinks that stand in for the nodes a brick names when it is composed alone. */
const STUB = 'site';
const STUB_FRAGMENT = 'site-nodes';

/** Stands where a value was left out, until `sweep` takes it away. */
const GONE = { gone: true };

/** Take out every field and list entry marked `GONE`. */
function sweep(v: unknown): void {
  if (Array.isArray(v)) {
    for (let i = v.length - 1; i >= 0; i--) {
      if (v[i] === GONE) v.splice(i, 1);
      else sweep(v[i]);
    }
  } else if (v && typeof v === 'object') {
    for (const k of Object.keys(v)) {
      if ((v as Obj)[k] === GONE) delete (v as Obj)[k];
      else sweep((v as Obj)[k]);
    }
  }
}

/** One sound entry of `bind`: where it goes and what goes there. */
interface Binding {
  index: number;
  parts: string[];
  param?: string;
  expr?: ReturnType<typeof parseBrickExpr>;
}

function checkBind(brick: Obj, params: Map<string, BrickParam>, at: string, err: Err): Binding[] {
  const out: Binding[] = [];
  const bind = brick.bind;
  if (bind === undefined) return out;
  if (!Array.isArray(bind)) return err(at, `must be a list of { pointer, param } or { pointer, expr }, got ${what(bind)}`), out;
  if (bind.length > L.maxBind) return err(at, `has ${bind.length} entries: the most is ${L.maxBind}`), out;
  const seen = new Map<string, number>();
  bind.forEach((b: unknown, i: number) => {
    const ba = `${at}[${i}]`;
    if (!isObj(b)) return err(ba, `must be { pointer, param } or { pointer, expr }, got ${what(b)}`);
    let ok = true;
    const e: Err = (path, message) => {
      ok = false;
      err(path, message);
    };
    unknownFields(b, ['pointer', 'node', 'port', 'param', 'expr'], ba, e);
    let parts: string[] = [];
    let numeric = false;
    if (b.node !== undefined && b.port !== undefined) e(ba, 'has both "node" and "port": give one');
    else if (text(b.pointer, `${ba}.pointer`, L.maxPointer, e, true)) {
      try {
        parts = parsePointer(b.pointer);
        if (b.node !== undefined) parts = withinById(brick, 'node', b.node, parts);
        else if (b.port !== undefined) parts = withinById(brick, 'port', b.port, parts);
        if (parts[0] !== 'fragment' && parts[0] !== 'ports') throw new Error('must lead into "/fragment" or "/ports"');
        if (parts[0] === 'fragment' && parts.length === 2 && (parts[1] === 'compose' || parts[1] === 'kind')) throw new Error(`may not replace the fragment's "${parts[1]}"`);
        if (parts[0] === 'ports') {
          numeric = true;
          const field = parts[2];
          if (!((parts.length === 3 && field === 'heading') || (parts.length === 4 && field === 'position'))) throw new Error('may replace only a port\'s position ("/ports/0/position/0") or heading ("/ports/0/heading")');
        }
        const { parent, key } = followPointer(brick, parts);
        const target = (parent as Obj)[key as string];
        if (target !== null && typeof target === 'object') throw new Error('leads to an object or a list: bind one value (a number, text, true or false)');
        const canonical = parts.join('\n');
        if (seen.has(canonical)) throw new Error(`leads to the same value as ${at}[${seen.get(canonical)}]`);
        seen.set(canonical, i);
      } catch (x) {
        e(`${ba}.pointer`, reason(x));
      }
    }
    const one: Binding = { index: i, parts };
    if (b.param !== undefined && b.expr !== undefined) e(ba, 'has both "param" and "expr": give one');
    else if (b.param === undefined && b.expr === undefined) e(ba, 'needs "param" (a parameter\'s name) or "expr" (arithmetic over parameters)');
    else if (b.param !== undefined) {
      if (typeof b.param !== 'string' || !params.has(b.param)) e(`${ba}.param`, `${show(b.param)} is not a parameter of the brick${typeof b.param === 'string' ? near(b.param, params.keys()) : ''}`);
      else {
        const t = params.get(b.param)!.type as BrickParamType;
        if (numeric && t !== 'number' && t !== 'integer') e(`${ba}.param`, `a port's position and heading are numbers; "${b.param}" is a ${t}`);
        else if (numeric && params.get(b.param)!.optional) e(`${ba}.param`, `"${b.param}" is optional, and a port's position and heading can't be left out`);
        else if (t === 'node' && parts.length && !NODE_REF_AT.test(parts.join('/'))) e(`${ba}.pointer`, `"${b.param}" is a node parameter: it goes only where a load is sent ("…/dest", "…/dest/0", "…/route/0") or orders are released ("…/release/to/0", "…/release/from/0")`);
        else if (t === 'node' && ok) {
          const wrong = notSentTo(brick, parts);
          if (wrong) e(`${ba}.pointer`, `"${b.param}" is a node parameter, and ${wrong}`);
        }
        one.param = b.param;
      }
    } else if (text(b.expr, `${ba}.expr`, L.maxExpr, e, true)) {
      try {
        one.expr = parseBrickExpr(b.expr);
        for (const name of one.expr.names) {
          const p = params.get(name);
          if (!p) throw new Error(`"${name}" is not a parameter of the brick${near(name, params.keys())}`);
          if (p.type !== 'number' && p.type !== 'integer') throw new Error(`"${name}" is a ${p.type}: an expression takes numbers`);
          if (numeric && p.optional) throw new Error(`"${name}" is optional, and a port's position and heading can't be left out`);
        }
      } catch (x) {
        e(`${ba}.expr`, reason(x));
      }
    }
    if (ok) out.push(one);
  });
  return out;
}

/** What the checks of a brick as written find, and what filling it in needs. */
interface Checked {
  params: Map<string, BrickParam>;
  bind: Binding[];
}

/** Every check that needs no parameter values. */
function checkBrick(json: unknown, base: string, issues: LibraryIssue[]): Checked | null {
  const err: Err = (path, message) => void issues.push({ path: path || '$', message });
  const at = (p: string) => join(base, p);
  if (!isObj(json)) return err(base, `a brick must be a JSON object, not ${what(json)}`), null;
  const before = issues.length;
  unknownFields(json, BRICK_FIELDS, base, err, BRICK_KEYS.slice(BRICK_FIELDS.length));
  text(json.$schema, at('$schema'), L.maxUrl, err);
  if (text(json.id, at('id'), L.maxId, err, true) && !ID.test(json.id)) err(at('id'), `must be lower-case letters, digits and "-", starting with a letter or digit, got ${show(json.id)}`);
  if (text(json.version, at('version'), L.maxVersion, err, true) && !VERSION.test(json.version)) err(at('version'), `must be MAJOR.MINOR.PATCH, like "1.0.0", got ${show(json.version)}`);
  text(json.title, at('title'), L.maxTitle, err, true);
  text(json.description, at('description'), L.maxText, err);
  text(json.category, at('category'), L.maxId, err);
  words(json.tags, at('tags'), L.maxTags, err);
  words(json.keywords, at('keywords'), L.maxKeywords, err);
  checkFigures(json.figures, at('figures'), err);

  const beforeParams = issues.length;
  const params = checkParams(json.params, at('params'), err);
  const paramsOk = issues.length === beforeParams;

  const f = json.fragment;
  let fragmentOk = false;
  if (f === undefined) err(at('fragment'), 'is missing: the compose fragment the brick is made of');
  else if (!isObj(f)) err(at('fragment'), `must be a compose fragment (an object), got ${what(f)}`);
  else {
    const n = issues.length;
    if (Array.isArray(f.nodes) && f.nodes.length > L.maxNodes) err(at('fragment.nodes'), `has ${f.nodes.length} nodes: the most in a brick is ${L.maxNodes}`);
    else if (checkFragmentValues(f, at('fragment'), paramsOk ? params : null, err)) {
      const chars = JSON.stringify(f).length;
      if (chars > L.maxFragmentChars) err(at('fragment'), `is ${chars} characters of JSON: the most is ${L.maxFragmentChars}`);
      else {
        for (const i of validateComposeFile(f)) err(at(`fragment${i.path === '$' ? '' : `.${i.path.replace(/^\$\./, '')}`}`), i.message);
        if (f.kind === 'site') err(at('fragment.kind'), 'must be "fragment": a brick is a piece, not a site');
        for (const k of ['use', 'connect']) if (f[k] !== undefined) err(at(`fragment.${k}`), 'a brick\'s fragment places no fragments of its own: put the nodes in the brick');
      }
    }
    fragmentOk = issues.length === n;
  }

  checkPorts(json.ports, fragmentOk ? f : undefined, at('ports'), err);
  const bind = paramsOk && fragmentOk && Array.isArray(json.ports) ? checkBind(json, params, at('bind'), err) : [];

  if (json.models === undefined) err(at('models'), 'is missing: the list of model references ([] for none)');
  else if (!Array.isArray(json.models)) err(at('models'), `must be a list of model references, got ${what(json.models)}`);
  else if (json.models.length > L.maxModels) err(at('models'), `has ${json.models.length} models: the most is ${L.maxModels}`);
  else
    json.models.forEach((m: unknown, i: number) => {
      const ma = at(`models[${i}]`);
      if (!isObj(m)) return err(ma, `must be an object { path or url, slot?, node? }, got ${what(m)}`);
      unknownFields(m, BRICK_MODEL_FIELDS, ma, err);
      reference(m, ma, err);
      text(m.slot, `${ma}.slot`, L.maxId, err, m.slot !== undefined);
      text(m.node, `${ma}.node`, L.maxTitle, err, m.node !== undefined);
      text(m.title, `${ma}.title`, L.maxTitle, err);
    });

  if (json.thumbnail !== undefined) {
    if (!isObj(json.thumbnail)) err(at('thumbnail'), `must be { path } or { url }, got ${what(json.thumbnail)}`);
    else {
      unknownFields(json.thumbnail, ['path', 'url'], at('thumbnail'), err);
      reference(json.thumbnail, at('thumbnail'), err);
    }
  }
  if (json.signature !== undefined) {
    const s = json.signature;
    if (!isObj(s)) err(at('signature'), `must be { keyId, sha256 }, got ${what(s)}`);
    else {
      unknownFields(s, ['keyId', 'sha256'], at('signature'), err);
      if (typeof s.keyId !== 'string' || !/^[0-9a-f]{16}$/.test(s.keyId)) err(at('signature.keyId'), 'must be 16 lower-case hex digits');
      if (typeof s.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(s.sha256)) err(at('signature.sha256'), 'must be 64 lower-case hex digits');
    }
  }
  return issues.length === before ? { params, bind } : null;
}

/** The values of every parameter: those given, checked, and the defaults of the rest. */
function resolveValues(params: Map<string, BrickParam>, required: readonly string[], values: unknown, base: string, err: Err): BrickValues {
  const out: BrickValues = {};
  const given: Obj = values === undefined ? {} : isObj(values) ? values : (err(base, `must be an object of parameter values by name, got ${what(values)}`), {});
  for (const k of Object.keys(given)) if (!params.has(k)) err(`${base}.${k.length > 60 ? `${k.slice(0, 60)}…` : k}`, `unknown parameter${near(k, params.keys())}. The brick has: ${[...params.keys()].join(', ') || 'none'}`);
  for (const [name, p] of params) {
    const v = Object.hasOwn(given, name) ? given[name] : undefined;
    if (v === undefined) {
      if (p.optional === true) continue;
      if (required.includes(name) || p.default === undefined) err(`${base}.${name}`, 'is required: the brick needs a value for it');
      else out[name] = p.default;
      continue;
    }
    const problem = valueProblem(p, v);
    if (problem) err(`${base}.${name}`, problem);
    else out[name] = v as number | boolean | string;
  }
  return out;
}

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

/** Fill every text of a fragment in place. */
function fillFragment(v: unknown, path: string, values: BrickValues, err: Err): unknown {
  if (typeof v === 'string') {
    // A text that needs an optional parameter left out goes with it.
    if (v.includes('${') && textParams(v).names.some((n) => !Object.hasOwn(values, n))) return GONE;
    const s = fillText(v, values);
    // Only a text its parameters made longer: "$${" alone makes one shorter.
    if (s.length > v.length && s.length > L.maxText) err(path, `is ${s.length} characters long once its parameters are filled in: the most is ${L.maxText}`);
    return s;
  }
  if (Array.isArray(v)) for (let i = 0; i < v.length; i++) v[i] = fillFragment(v[i], `${path}[${i}]`, values, err);
  else if (v && typeof v === 'object') for (const k of Object.keys(v)) (v as Obj)[k] = fillFragment((v as Obj)[k], `${path}.${k}`, values, err);
  return v;
}

/** The name a brick's fragment has in a site: the same brick, version and values give the same name. */
function fragmentNameOf(id: string, version: string, values: BrickValues): string {
  return `${id}-${version.replace(/[^A-Za-z0-9_-]/g, '-')}-${sha256Hex(canonicalJson({ id, version, values })).slice(0, 8)}`;
}

/** Put the values in. `base` is the brick's path, for issues. */
function build(brick: Brick, checked: Checked, values: BrickValues, base: string, issues: LibraryIssue[]): InstantiatedBrick | null {
  const err: Err = (path, message) => void issues.push({ path, message });
  const at = (p: string) => join(base, p);
  const before = issues.length;
  const filled = { fragment: clone(brick.fragment) as unknown as Obj, ports: clone(brick.ports) };
  fillFragment(filled.fragment, at('fragment'), values, err);
  const nodeRefs: BrickNodeRef[] = [];
  for (const b of checked.bind) {
    const ba = at(`bind[${b.index}]`);
    let v: number | boolean | string;
    // An optional parameter left out: what it would fill is left out too.
    if ((b.expr ? b.expr.names : [b.param!]).some((n) => !Object.hasOwn(values, n))) {
      const { parent, key } = followPointer(filled, b.parts);
      (parent as Obj)[key as string] = GONE;
      continue;
    }
    if (b.expr) {
      v = evalBrickExpr(b.expr.node, values);
      if (!Number.isFinite(v)) {
        err(`${ba}.expr`, `gives ${String(v)} with these values (${b.expr.names.map((n) => `${n} = ${String(values[n])}`).join(', ') || 'no parameters'}): it must give a finite number`);
        continue;
      }
    } else v = values[b.param!]!;
    if (!b.expr && isNodeParam(checked.params.get(b.param!))) {
      // Compose reads "/id" there as a node of the whole site.
      nodeRefs.push({ param: b.param!, node: v as string, path: b.parts.slice(1).reduce((path, part) => (/^(0|[1-9][0-9]*)$/.test(part) ? `${path}[${part}]` : path ? `${path}.${part}` : part), '') });
      v = `/${v as string}`;
    }
    const { parent, key } = followPointer(filled, b.parts);
    (parent as Obj)[key as string] = v;
  }
  sweep(filled.fragment);
  if (issues.length > before) return null;

  // The fragment must still be one compose reads, and the ports still sound.
  const fragment = filled.fragment;
  for (const i of validateComposeFile(fragment)) err(at(`fragment${i.path === '$' ? '' : `.${i.path.replace(/^\$\./, '')}`}`), `${i.message} (with these values)`);
  checkPorts(filled.ports, fragment, at('ports'), err);
  if (issues.length > before) return null;

  const nodes = new Map<string, Obj>();
  (Array.isArray(fragment.nodes) ? (fragment.nodes as unknown[]) : []).forEach((n, i) => {
    if (!isObj(n) || typeof n.id !== 'string') return;
    if (nodes.has(n.id)) err(at(`fragment.nodes[${i}].id`), `duplicate id ${show(n.id)}`);
    nodes.set(n.id, n);
  });
  const fragPorts: Record<string, PortSpec> = { ...((fragment.ports as Record<string, PortSpec> | undefined) ?? {}) };
  const ports: BrickPort[] = [];
  filled.ports.forEach((p, i) => {
    const pa = at(`ports[${i}]`);
    if (p.kind !== 'flow-in' && p.kind !== 'flow-out') return void ports.push(p);
    const direction = p.kind === 'flow-in' ? 'in' : 'out';
    const name = p.port ?? p.id;
    if (p.port === undefined) fragPorts[name] = { direction, track: p.track! };
    const def = fragPorts[name]!;
    const field = p.port === undefined ? `${pa}.track` : `${pa}.port`;
    // One level's end of a lift, or one front lane's end of an aisle (docs/compose.md): only its height is fixed by the node.
    const le = nodes.has(def.track) ? null : liftEnd(def.track);
    const host = le ? nodes.get(le.lift) : undefined;
    if (le && host) {
      const kind = le.lane ? 'an aisle with front lanes' : 'a lift';
      const end = endOf(host, le);
      if (!end) return err(field, `${show(def.track)}: ${show(le.lift)} is not ${kind} (type ${show(host.type)})`);
      if ('problem' in end) return err(field, end.problem);
      if (le.direction !== direction) return err(`${pa}.kind`, `${show(def.track)} is an ${le.direction} end: the port must be flow-${le.direction}`);
      if (!Number.isFinite(end.height)) return err(field, `the height of ${end.name} of ${show(le.lift)} is not a finite number`);
      const off = Math.abs(end.height - p.position[1]);
      if (off > p.tolerance.distance) err(`${pa}.position`, `is ${round(off)} m from the height of ${end.name} of ${show(le.lift)}, ${round(end.height)} m (tolerance ${p.tolerance.distance} m)`);
      const { track: _end, ...rest } = p;
      return void ports.push({ ...rest, position: [p.position[0], clean(end.height), p.position[2]], port: name });
    }
    const track = nodes.get(def.track);
    if (!track) return err(field, `the fragment has no node ${show(def.track)}${near(def.track, nodes.keys())}`);
    if (track.type !== 'track') return err(field, `${show(def.track)} is a ${String(track.type)}: a flow port is the end of a track`);
    let ends;
    try {
      ends = pathEnds(track.path as PathSpec);
    } catch (e) {
      // What is wrong with the path, as the scenario's checks say it (a value left out can take a segment's only field).
      const why = validateScenario({ version: 1, nodes: [track] } as never).filter((i) => i.path.startsWith('nodes[0].path'));
      const index = (fragment.nodes as unknown[]).indexOf(track);
      for (const i of why) err(at(`fragment.nodes[${index}]${i.path.slice('nodes[0]'.length)}`), `${i.message} (with these values)`);
      return err(field, `the path of track ${show(def.track)} can't be followed${why.length ? '' : `: ${e instanceof TypeError ? 'it is not a sound path' : reason(e)}`}`);
    }
    const pos = direction === 'in' ? ends.start : ends.end;
    const heading = direction === 'in' ? ends.startHeading : ends.endHeading;
    if (!pos.every(Number.isFinite) || !Number.isFinite(heading)) return err(field, `the path of track ${show(def.track)} can't be followed`);
    const end = direction === 'in' ? 'starts' : 'ends';
    const gap = Math.hypot(pos[0] - p.position[0], pos[1] - p.position[1], pos[2] - p.position[2]);
    if (gap > p.tolerance.distance) err(`${pa}.position`, `is ${round(gap)} m from where track ${show(def.track)} ${end}, [${pos.map(round).join(', ')}] (tolerance ${p.tolerance.distance} m)`);
    const angle = angleBetween(heading, p.heading);
    if (angle > p.tolerance.angle) err(`${pa}.heading`, `is ${round(angle)}° from the heading of track ${show(def.track)} where it ${end}, ${round(heading)}° (tolerance ${p.tolerance.angle}°)`);
    // What the fragment's own port says is checked when composing: say so now.
    if (Array.isArray(def.position) && Math.hypot(pos[0] - def.position[0], pos[1] - def.position[1], pos[2] - def.position[2]) > DEFAULT_TOLERANCE.gap)
      err(at(`fragment.ports.${name}.position`), `is not where track ${show(def.track)} ${end}, [${pos.map(round).join(', ')}]: composing would refuse it`);
    if (isNum(def.heading) && angleBetween(heading, def.heading) > DEFAULT_TOLERANCE.angle) err(at(`fragment.ports.${name}.heading`), `is not the heading of track ${show(def.track)} where it ${end}, ${round(heading)}°: composing would refuse it`);
    const { track: _track, ...rest } = p;
    ports.push({ ...rest, position: [clean(pos[0]), clean(pos[1]), clean(pos[2])], heading: clean(heading), port: name });
  });
  const models = clone(brick.models) as BrickModel[];
  models.forEach((m, i) => {
    if (m.node !== undefined && !nodes.has(m.node)) err(at(`models[${i}].node`), `the fragment has no node ${show(m.node)}${near(m.node, nodes.keys())}`);
  });
  if (issues.length > before) return null;
  if (Object.keys(fragPorts).length) fragment.ports = fragPorts;
  const fragmentName = fragmentNameOf(brick.id, brick.version, values);
  // Placed alone in a site it must compose: that runs the scenario's own checks over its nodes.
  // A node of the site it names is not there until the site is (`composeBricks` checks that): a sink stands in for each.
  if (nodes.size) {
    const named = [...new Set(nodeRefs.map((r) => r.node))];
    const stub = new Map(named.map((n, k) => [n, `${STUB}:n${k + 1}`]));
    const alone = named.length ? (JSON.parse(JSON.stringify(fragment, (_k, v: unknown) => (typeof v === 'string' && stub.has(v.slice(1)) && v[0] === '/' ? `/${stub.get(v.slice(1))}` : v))) as Obj) : fragment;
    const fragments: Obj = { [fragmentName]: alone };
    const use = [{ id: 'brick', fragment: fragmentName }];
    if (named.length) {
      fragments[STUB_FRAGMENT] = { compose: 1, kind: 'fragment', nodes: named.map((_, k) => ({ type: 'sink', id: `n${k + 1}` })) };
      use.push({ id: STUB, fragment: STUB_FRAGMENT });
    }
    try {
      composeScenario({ compose: 1, kind: 'site', fragments, use } as never);
    } catch (e) {
      if (!(e instanceof ComposeError)) throw e;
      const inside = `fragments.${fragmentName}.`;
      // What only the stand-ins bring (a sink where an aisle is named) is for the site to say: the rest is the brick's.
      const back = (m: string) => m.replace(/\bsite:n([1-9]\d*)(?!\d)/g, (x, k: string) => named[Number(k) - 1] ?? x);
      const own = e.issues.filter((i) => !named.length || !(/\bsite:n[1-9]/.test(i.message) || i.path.includes(STUB_FRAGMENT) || i.message.includes(`fragments.${STUB_FRAGMENT}`)));
      for (const i of own) {
        if (i.path.startsWith(inside)) err(at(`fragment.${i.path.slice(inside.length)}`), back(i.message));
        else err(at('fragment'), `${i.path}: ${back(i.message).split(inside).join('fragment.')}`);
      }
      if (own.length) return null;
    }
  }
  const out: InstantiatedBrick = { id: brick.id, version: brick.version, title: brick.title, values, fragment: fragment as unknown as FragmentSpec, fragmentName, ports, models, nodeRefs };
  // Where its figures come from, only when the brick says: a brick without them gives what it always gave.
  if (brick.figures?.length) out.figures = clone(brick.figures);
  const basis = paramBasis(brick);
  if (Object.keys(basis).length) out.basis = basis;
  return out;
}

/** The basis of each parameter that has one, by name. */
function paramBasis(brick: Brick): Record<string, BrickBasis> {
  const out: Record<string, BrickBasis> = {};
  for (const [name, p] of Object.entries(brick.params.properties)) if (p.basis) out[name] = clone(p.basis);
  return out;
}

/**
 * Where a valid brick's figures come from: its named `figures`, the basis of
 * each parameter that has one, and the parameters without one. Null for a
 * brick `validateBrick` refuses.
 */
export function brickProvenance(brick: Brick): BrickProvenance | null {
  if (!checkBrick(brick, '', [])) return null;
  const params = paramBasis(brick);
  return { id: brick.id, version: brick.version, figures: clone(brick.figures ?? []) as BrickFigure[], params, unsourced: Object.keys(brick.params.properties).filter((n) => !params[n]) };
}

const requiredOf = (brick: Brick): readonly string[] => brick.params.required ?? [];

/** `validateBrick` with the brick's path in front of every issue's path. */
export function brickIssues(json: unknown, base: string): LibraryIssue[] {
  const issues: LibraryIssue[] = [];
  const checked = checkBrick(json, base, issues);
  if (!checked) return issues;
  // Filled in with its defaults, when every parameter has one: what only shows then (a port off its track's end).
  const brick = json as Brick;
  // A required node parameter names a node of the site: a stand-in, so the rest of the brick is checked too.
  if ([...checked.params.values()].every((p) => p.default !== undefined || p.optional === true || isNodeParam(p)) && requiredOf(brick).every((n) => isNodeParam(checked.params.get(n)))) {
    const values = resolveValues(checked.params, [], undefined, join(base, 'values'), () => undefined);
    for (const [name, p] of checked.params) if (isNodeParam(p) && p.optional !== true) values[name] = name;
    build(brick, checked, values, base, issues);
  }
  return issues;
}

/**
 * Every problem with one brick, each with the path to the field
 * (`ports[1].tolerance.angle`). An empty list means it is valid. Errors only;
 * `brickWarnings` gives what is odd but allowed.
 *
 * It checks the fields, ids, the parameters' schema, every `${name}` and
 * `bind` entry, the ports, that models and the thumbnail are named by a
 * relative path or an http(s) URL, that no number is NaN or infinite, and
 * that nothing is over `LIBRARY_LIMITS`. When every parameter has a default
 * it also fills the brick in with them, which checks each flow port against
 * its track's real end and the nodes with the scenario's own checks.
 */
export function validateBrick(json: unknown): LibraryIssue[] {
  return brickIssues(json, '');
}

/**
 * A brick with its parameters filled in: a plain compose fragment, and ports
 * in numbers. `values` gives parameters by name; the rest take their
 * defaults. The same brick and values always give the same result, down to
 * the fragment's name, and nothing of the brick is changed.
 *
 * Each `${param}` inside a text of the fragment is replaced by the value, and
 * each `bind` entry puts a value, or the result of its expression, where its
 * pointer says. The result is then checked: the fragment as compose reads
 * it, every flow port against the real end of its track, within the port's
 * tolerance, and the nodes by composing the fragment alone, which runs the
 * scenario's own checks. A flow port of the result holds its track's own
 * end, so placing by it is exact.
 *
 * Throws a `LibraryError` listing every problem with its path: the brick's
 * own (`ports[0].key`), a value for a parameter the brick does not have
 * (`values.lenght`), a required one left out, a value of the wrong type, out
 * of range or not in the `enum`.
 */
export function instantiateBrick(brick: Brick, values?: BrickValues): InstantiatedBrick {
  const issues: LibraryIssue[] = [];
  const checked = checkBrick(brick, '', issues);
  if (!checked) throw new LibraryError(issues, 'Invalid brick');
  const filled = resolveValues(checked.params, requiredOf(brick), values, 'values', (path, message) => void issues.push({ path, message }));
  const what = `Cannot instantiate brick "${brick.id}"`;
  if (issues.length) throw new LibraryError(issues, what);
  const out = build(brick, checked, filled, '', issues);
  if (!out) throw new LibraryError(issues, what);
  return out;
}

/**
 * What is odd about a valid brick but allowed, each with its path: a
 * parameter nothing uses, no ports at all, a model or thumbnail fetched over
 * plain http, and one line ("2 of the 3 parameters have no basis") for a
 * brick that gives a basis or figures but leaves some parameters without a
 * basis (`node` parameters are ids, not figures, and are not counted). Gives
 * nothing for a brick `validateBrick` refuses. `base` goes in front of every
 * path (`bricks[2]`).
 */
export function brickWarnings(json: unknown, base = ''): LibraryIssue[] {
  const scratch: LibraryIssue[] = [];
  const checked = checkBrick(json, base, scratch);
  if (!checked) return [];
  const brick = json as Brick;
  const out: LibraryIssue[] = [];
  const at = (p: string) => join(base, p);
  const used = new Set<string>();
  for (const b of checked.bind) {
    if (b.param) used.add(b.param);
    for (const n of b.expr?.names ?? []) used.add(n);
  }
  const walk = (v: unknown): void => {
    if (typeof v === 'string') for (const n of textParams(v).names) used.add(n);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') Object.values(v).forEach(walk);
  };
  walk(brick.fragment);
  for (const name of checked.params.keys()) if (!used.has(name)) out.push({ path: at(`params.properties.${name}`), message: 'is used nowhere: no ${…} in the fragment and no "bind" entry names it' });
  if (!brick.ports.length) out.push({ path: at('ports'), message: 'is empty: the brick clicks onto nothing' });
  brick.models.forEach((m, i) => {
    if (typeof m.url === 'string' && /^http:/i.test(m.url)) out.push({ path: at(`models[${i}].url`), message: 'is fetched over plain http: use https' });
  });
  if (typeof brick.thumbnail?.url === 'string' && /^http:/i.test(brick.thumbnail.url)) out.push({ path: at('thumbnail.url'), message: 'is fetched over plain http: use https' });
  // A brick that says where some of its figures come from, and not others: one line for the brick. A node parameter is an id, no figure.
  const names = [...checked.params.keys()].filter((n) => !isNodeParam(checked.params.get(n)));
  const bare = names.filter((n) => !checked.params.get(n)!.basis);
  if (bare.length && (bare.length < names.length || brick.figures?.length))
    out.push({ path: at('params'), message: `${bare.length} of the ${names.length} parameters have no basis (${bare.slice(0, 8).join(', ')}${bare.length > 8 ? ', …' : ''}): say where their figures come from` });
  return out;
}

