// The checks of a rig file. Errors in `validateRig`; what works but is
// probably not meant in `rigWarnings`.
import { closest } from '../assets/slots.js';
import { pathLength } from './driver.js';
import { norm } from './math.js';
import { partLabel, partPath } from './parts.js';
import { RIG_DRIVER_TYPES, RIG_FIELDS, RIG_JOINT_FIELDS, RIG_JOINT_TYPES, RIG_LIMITS, type Rig, type RigIssue, type RigJoint, type RigVec3 } from './spec.js';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isVec3 = (v: unknown): v is RigVec3 => Array.isArray(v) && v.length === 3 && v.every(isNum);
const what = (v: unknown) => (v === undefined ? 'nothing' : v === null ? 'null' : Array.isArray(v) ? 'a list' : typeof v === 'number' || typeof v === 'boolean' ? String(v) : typeof v === 'string' ? JSON.stringify(v.length > 40 ? `${v.slice(0, 40)}…` : v) : typeof v);
const ID = /^[A-Za-z0-9_-]+$/;
const CONTROL = /[\u0000-\u001f\u007f]/;

const DRIVER_FIELDS: Record<string, readonly string[]> = {
  constant: ['type', 'value'],
  keys: ['type', 'keys', 'curve', 'loop'],
  signal: ['type', 'signal', 'scale', 'offset', 'min', 'max'],
  path: ['type', 'points', 'from'],
};

/**
 * Every problem with a rig file, each with the path to the field
 * (`joints[2].limits.max`). An empty list means it is valid. Errors only:
 * `rigWarnings` lists what works but is probably not meant.
 *
 * It checks the fields and their ranges, that ids are unique, that every
 * parent is a joint of the file and no joint rides on itself, that no two
 * joints move the same part, and that nothing is over `RIG_LIMITS` (a list
 * that is too long is reported once and not looked into). It does not look
 * at a model: `checkRig` does.
 */
export function validateRig(json: unknown): RigIssue[] {
  const issues: RigIssue[] = [];
  const err = (path: string, message: string) => void issues.push({ path, message });
  if (!isObj(json)) return [{ path: '$', message: `a rig must be a JSON object, not ${json === null ? 'null' : Array.isArray(json) ? 'a list' : typeof json}` }];
  const L = RIG_LIMITS;
  const unknown = (o: Obj, fields: readonly string[], base: string) => {
    for (const k of Object.keys(o)) {
      if (fields.includes(k)) continue;
      const near = closest(k, [...fields]);
      err(base ? `${base}.${k.slice(0, 60)}` : k.slice(0, 60), `unknown field${near ? ` (did you mean "${near}"?)` : ''}. Fields: ${fields.join(', ')}`);
    }
  };
  const text = (v: unknown, path: string, most: number) => {
    if (v === undefined) return;
    if (typeof v !== 'string') err(path, `must be text, got ${what(v)}`);
    else if (v.length > most) err(path, `is ${v.length} characters long: the most is ${most}`);
  };
  /** A name: text that is not empty, not too long and has no control characters. */
  const name = (v: unknown, path: string): v is string => {
    if (typeof v !== 'string' || !v) return err(path, `must be a name (text), got ${what(v)}`), false;
    if (v.length > L.maxName) return err(path, `is ${v.length} characters long: the most is ${L.maxName}`), false;
    if (CONTROL.test(v)) return err(path, 'must not hold control characters'), false;
    return true;
  };
  const num = (v: unknown, path: string, unit = 'a finite number'): v is number => (isNum(v) ? true : (err(path, `must be ${unit}, got ${what(v)}`), false));

  unknown(json, RIG_FIELDS, '');
  if (json.rig !== 1) err('rig', `must be 1 (the rig format version), got ${what(json.rig)}${isNum(json.rig) && json.rig > 1 ? ': a newer openflow3d wrote this file' : ''}`);
  text(json.$schema, '$schema', L.maxText);
  text(json.title, 'title', L.maxName);
  text(json.model, 'model', L.maxText);
  text(json.note, 'note', L.maxText);
  if (!Array.isArray(json.joints)) {
    err('joints', `must be a list of joints, got ${what(json.joints)}`);
    return issues;
  }
  if (json.joints.length > L.maxJoints) {
    err('joints', `has ${json.joints.length} joints: the most is ${L.maxJoints}`);
    return issues;
  }

  /** The length of each valid path driver, by where it is in the file. */
  const pathLengths = new Map<string, number>();
  const driver = (d: unknown, at: string, type: unknown, inPath: boolean) => {
    if (!isObj(d)) return err(at, `must be a driver { type, … }, got ${what(d)}`);
    const kinds = inPath ? RIG_DRIVER_TYPES.filter((k) => k !== 'path') : RIG_DRIVER_TYPES;
    if (typeof d.type !== 'string' || !(kinds as readonly string[]).includes(d.type)) {
      return err(`${at}.type`, d.type === 'path' ? 'a path is driven by a constant, keys or a signal, not by another path' : `must be one of ${kinds.join(', ')}, got ${what(d.type)}`);
    }
    unknown(d, DRIVER_FIELDS[d.type]!, at);
    if (d.type === 'constant') num(d.value, `${at}.value`);
    else if (d.type === 'keys') {
      if (!Array.isArray(d.keys) || !d.keys.length) err(`${at}.keys`, `must be a list of at least one [time, value] pair, got ${what(d.keys)}`);
      else if (d.keys.length > L.maxKeys) err(`${at}.keys`, `has ${d.keys.length} keys: the most is ${L.maxKeys}`);
      else {
        let last = -Infinity;
        d.keys.every((k: unknown, i: number) => {
          if (!(Array.isArray(k) && k.length === 2 && isNum(k[0]) && isNum(k[1]))) return err(`${at}.keys[${i}]`, `must be [time, value], two finite numbers, got ${what(k)}`), false;
          if (!(k[0] > last)) return err(`${at}.keys[${i}]`, `its time ${k[0]} must be after the key before it (${last})`), false;
          last = k[0];
          return true;
        });
      }
      if (d.curve !== undefined && d.curve !== 'linear' && d.curve !== 'step') err(`${at}.curve`, `must be "linear" or "step", got ${what(d.curve)}`);
      if (d.loop !== undefined && !(isNum(d.loop) && d.loop > 0)) err(`${at}.loop`, `must be a number of seconds over 0, got ${what(d.loop)}`);
    } else if (d.type === 'signal') {
      name(d.signal, `${at}.signal`);
      for (const k of ['scale', 'offset', 'min', 'max'] as const) if (d[k] !== undefined) num(d[k], `${at}.${k}`);
      if (isNum(d.min) && isNum(d.max) && d.min > d.max) err(`${at}.min`, `${d.min} is over max ${d.max}`);
    } else {
      if (type !== 'prismatic') err(`${at}.type`, 'a path drives a prismatic joint only');
      if (!Array.isArray(d.points) || d.points.length < 2) err(`${at}.points`, `must be a list of at least two [x, y, z] points, got ${what(d.points)}`);
      else if (d.points.length > L.maxPathPoints) err(`${at}.points`, `has ${d.points.length} points: the most is ${L.maxPathPoints}`);
      else if (d.points.every((p: unknown, i: number) => (isVec3(p) ? true : (err(`${at}.points[${i}]`, `must be [x, y, z], three finite numbers, got ${what(p)}`), false)))) {
        const length = pathLength(d.points as RigVec3[]);
        if (!(length > 0)) err(`${at}.points`, 'the path has no length: every point is the same');
        else if (!Number.isFinite(length)) err(`${at}.points`, 'the path is too long to measure: its points are too far apart');
        else pathLengths.set(at, length);
      }
      if (d.from === undefined) err(`${at}.from`, 'is missing: the driver that gives the distance along the path');
      else driver(d.from, `${at}.from`, type, true);
    }
  };

  const ids = new Map<string, number>();
  const parts = new Map<string, number>();
  json.joints.forEach((j: unknown, i: number) => {
    const at = `joints[${i}]`;
    if (!isObj(j)) return err(at, `must be a joint { id, part, type, … }, got ${what(j)}`);
    unknown(j, RIG_JOINT_FIELDS, at);
    if (name(j.id, `${at}.id`)) {
      if (!ID.test(j.id)) err(`${at}.id`, 'may hold letters, digits, "_" and "-" only');
      else if (ids.has(j.id)) err(`${at}.id`, `"${j.id}" is also the id of joints[${ids.get(j.id)}]`);
      else ids.set(j.id, i);
    }
    let partOk = false;
    if (Array.isArray(j.part)) {
      if (!j.part.length) err(`${at}.part`, 'must hold at least one name');
      else if (j.part.length > L.maxPartPath) err(`${at}.part`, `has ${j.part.length} names: the most is ${L.maxPartPath}`);
      else partOk = j.part.map((p: unknown, k: number) => name(p, `${at}.part[${k}]`)).every(Boolean);
    } else partOk = name(j.part, `${at}.part`);
    if (partOk) {
      const key = JSON.stringify(partPath(j.part as RigJoint['part']));
      const first = parts.get(key);
      if (first !== undefined) err(`${at}.part`, `"${partLabel(j.part as RigJoint['part'])}" is already moved by joints[${first}]: one joint to a part`);
      else parts.set(key, i);
    }
    const type = j.type;
    if (typeof type !== 'string' || !(RIG_JOINT_TYPES as readonly string[]).includes(type)) {
      const near = typeof type === 'string' ? closest(type, [...RIG_JOINT_TYPES]) : null;
      err(`${at}.type`, `must be one of ${RIG_JOINT_TYPES.join(', ')}${near ? ` (did you mean "${near}"?)` : ''}, got ${what(type)}`);
    }
    if (j.parent !== undefined && name(j.parent, `${at}.parent`) && j.parent === j.id) err(`${at}.parent`, 'a joint cannot ride on itself');
    text(j.note, `${at}.note`, L.maxText);
    const fixed = type === 'fixed';
    const turns = type === 'revolute' || type === 'continuous';
    const onPath = type === 'prismatic' && isObj(j.driver) && j.driver.type === 'path';

    if (j.axis !== undefined) {
      if (fixed) err(`${at}.axis`, 'a fixed joint does not move: leave the axis out');
      else if (!isVec3(j.axis)) err(`${at}.axis`, `must be [x, y, z], three finite numbers, got ${what(j.axis)}`);
      else if (!(norm(j.axis) > 1e-9)) err(`${at}.axis`, 'must have a length: [0, 0, 0] points nowhere');
    } else if ((turns || type === 'prismatic') && !onPath) err(`${at}.axis`, `is missing: the direction a ${type} joint ${turns ? 'turns about' : 'slides along'}, like [0, 1, 0]`);
    if (j.origin !== undefined) {
      if (!turns) err(`${at}.origin`, 'is the point a revolute or continuous joint turns about: leave it out here');
      else if (!isVec3(j.origin)) err(`${at}.origin`, `must be [x, y, z], three finite numbers, got ${what(j.origin)}`);
    }
    let min: number | undefined;
    let max: number | undefined;
    if (j.limits !== undefined) {
      const lim = j.limits;
      if (fixed) err(`${at}.limits`, 'a fixed joint does not move: leave the limits out');
      else if (!isObj(lim)) err(`${at}.limits`, `must be { min, max, speed }, got ${what(lim)}`);
      else {
        unknown(lim, ['min', 'max', 'speed'], `${at}.limits`);
        for (const k of ['min', 'max'] as const) {
          if (lim[k] === undefined) continue;
          if (type === 'continuous') err(`${at}.limits.${k}`, 'a continuous joint has no end stops: use a revolute joint, or leave it out');
          else num(lim[k], `${at}.limits.${k}`);
        }
        if (isNum(lim.min)) min = lim.min;
        if (isNum(lim.max)) max = lim.max;
        if (min !== undefined && max !== undefined && min > max) err(`${at}.limits.min`, `${min} is over max ${max}`);
        if (lim.speed !== undefined && !(isNum(lim.speed) && lim.speed > 0)) err(`${at}.limits.speed`, `must be a number over 0, got ${what(lim.speed)}`);
      }
    }
    if (j.rest !== undefined) {
      if (fixed) err(`${at}.rest`, 'a fixed joint has no value: leave rest out');
      else if (num(j.rest, `${at}.rest`) && type !== 'continuous' && ((min !== undefined && j.rest < min) || (max !== undefined && j.rest > max))) err(`${at}.rest`, `${j.rest} is outside the limits ${min ?? '−∞'} to ${max ?? '∞'}`);
    } else if (!fixed && type !== 'continuous' && ((min !== undefined && min > 0) || (max !== undefined && max < 0))) err(`${at}.rest`, `is missing, and the default 0 is outside the limits ${min ?? '−∞'} to ${max ?? '∞'}`);
    if (j.driver !== undefined) {
      if (fixed) err(`${at}.driver`, 'a fixed joint does not move: leave the driver out');
      else driver(j.driver, `${at}.driver`, type, false);
    }
    // On a path, the value is a distance along it: a rest beyond its ends would be cut quietly.
    const along = pathLengths.get(`${at}.driver`);
    if (onPath && along !== undefined && isNum(j.rest) && (j.rest < 0 || j.rest > along)) err(`${at}.rest`, `${j.rest} is not on the path, which is ${+along.toPrecision(6)} m long: give a distance from 0 to that`);
  });

  // Parents: each a joint of the file, and no joint above itself.
  const parentOf = new Map<string, string>();
  json.joints.forEach((j: unknown, i: number) => {
    if (!isObj(j) || typeof j.id !== 'string' || typeof j.parent !== 'string' || j.parent === j.id || ids.get(j.id) !== i) return;
    if (!ids.has(j.parent)) {
      const near = closest(j.parent, [...ids.keys()]);
      err(`joints[${i}].parent`, `no joint has the id ${what(j.parent)}${near ? ` (did you mean "${near}"?)` : ''}`);
    } else parentOf.set(j.id, j.parent);
  });
  const reported = new Set<string>();
  for (const start of parentOf.keys()) {
    const seen = [start];
    let at = parentOf.get(start);
    while (at !== undefined && !seen.includes(at)) {
      seen.push(at);
      at = parentOf.get(at);
    }
    if (at === undefined) continue;
    const ring = seen.slice(seen.indexOf(at));
    const first = ring.reduce((a, b) => (ids.get(a)! < ids.get(b)! ? a : b));
    if (reported.has(first)) continue;
    reported.add(first);
    const from = ring.indexOf(first);
    const order = [...ring.slice(from), ...ring.slice(0, from)];
    err(`joints[${ids.get(first)}].parent`, `the joints ride on each other in a ring: ${[...order, first].join(' → ')}`);
  }
  return issues;
}

/** Thrown by `assertRig` with every problem found. */
export class RigError extends Error {
  constructor(readonly issues: RigIssue[]) {
    super(`Invalid rig:\n${issues.map((i) => `  ${i.path}: ${i.message}`).join('\n')}`);
    this.name = 'RigError';
  }
}

/** The rig, or a `RigError` listing every problem with its path. */
export function assertRig(json: unknown): Rig {
  const issues = validateRig(json);
  if (issues.length) throw new RigError(issues);
  return json as Rig;
}

/**
 * What works in a rig but is probably not meant, with paths: a constant or a
 * key outside its joint's limits (the joint stops at the limit), and two keys
 * that ask for more than the joint's `limits.speed`. These are not problems:
 * `validateRig` does not list them. Give it a valid rig.
 */
export function rigWarnings(rig: Pick<Rig, 'joints'>): RigIssue[] {
  const out: RigIssue[] = [];
  if (!rig || !Array.isArray(rig.joints)) return out;
  rig.joints.forEach((j, i) => {
    if (!j || typeof j !== 'object' || !j.driver || j.type === 'fixed') return;
    const at = `joints[${i}].driver`;
    const min = j.type === 'continuous' ? undefined : j.limits?.min;
    const max = j.type === 'continuous' ? undefined : j.limits?.max;
    const outside = (v: number) => (min !== undefined && v < min) || (max !== undefined && v > max);
    const range = `${min ?? '−∞'} to ${max ?? '∞'}`;
    const d = j.driver.type === 'path' ? j.driver.from : j.driver;
    const base = j.driver.type === 'path' ? `${at}.from` : at;
    if (d.type === 'constant' && outside(d.value)) out.push({ path: `${base}.value`, message: `${d.value} is outside the joint's limits ${range}: the joint stops at the limit` });
    if (d.type === 'keys' && Array.isArray(d.keys)) {
      const k = d.keys.findIndex((key) => outside(key[1]));
      if (k >= 0) out.push({ path: `${base}.keys[${k}]`, message: `${d.keys[k]![1]} is outside the joint's limits ${range}: the joint stops at the limit` });
      const speed = j.limits?.speed;
      if (speed !== undefined && d.curve !== 'step') {
        for (let n = 1; n < d.keys.length; n++) {
          const a = d.keys[n - 1]!;
          const b = d.keys[n]!;
          const asked = Math.abs(b[1] - a[1]) / (b[0] - a[0]);
          if (asked > speed * (1 + 1e-9)) {
            out.push({ path: `${base}.keys[${n}]`, message: `asks for ${Number(asked.toPrecision(4))} a second from the key before it: the joint's limits.speed is ${speed}` });
            break;
          }
        }
      }
    }
  });
  return out;
}
