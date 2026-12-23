// Checks for the scenario nodes of openflow3d/equipment-extra, in the words and
// with the JSON paths the core validator uses (src/scenario/validate.ts).
import { checkDist } from '../core/dist.js';
import { SCENARIO_LIMITS } from '../scenario/limits.js';
import type { NodeKindCheck } from '../scenario/kinds.js';

type Obj = Record<string, unknown>;
export const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** The checks one node needs, bound to its path and the validator's `err`. */
export function checker(n: Obj, p: string, c: NodeKindCheck, known: string[]) {
  const { err } = c;
  for (const k of Object.keys(n)) if (!known.includes(k)) err(`${p}.${k}`, `unknown field (expected ${known.filter((x) => x !== 'type').join(', ')})`);
  const num = (o: Obj, key: string, path: string, opts: { int?: boolean; min?: number; max?: number; above?: boolean } = {}) => {
    const v = o[key];
    if (v === undefined) return;
    const min = opts.min ?? 0;
    const bad = !isNum(v) || (opts.above ? v <= min : v < min) || (opts.int && !Number.isInteger(v)) || (opts.max !== undefined && v > opts.max);
    if (bad) err(`${path}.${key}`, `must be ${opts.int ? 'a whole number' : 'a number'} ${opts.above ? `> ${min}` : `≥ ${min}`}${opts.max !== undefined ? ` and ≤ ${opts.max}` : ''}`);
  };
  return {
    err,
    /** A number field of this node. */
    num: (key: string, opts?: Parameters<typeof num>[3]) => num(n, key, p, opts),
    /** A number field of a sub-object. */
    numIn: num,
    /** Position and yaw. */
    placed: () => {
      const v = n.position;
      if (!(Array.isArray(v) && v.length === 3 && v.every((x) => isNum(x) && Math.abs(x) <= SCENARIO_LIMITS.maxExtent))) err(`${p}.position`, 'must be [x, y, z] in metres');
      if (n.yaw !== undefined && !isNum(n.yaw)) err(`${p}.yaw`, 'must be degrees');
    },
    /** A time distribution (seconds, never negative). */
    dist: (key: string, o: Obj = n, path = p) => {
      if (o[key] === undefined) return;
      const m = checkDist(o[key], { nonNegative: true });
      if (m) err(`${path}.${key}`, m);
    },
    oneOf: (key: string, allowed: string[]) => {
      if (n[key] !== undefined && !allowed.includes(n[key] as string)) err(`${p}.${key}`, `must be one of ${allowed.map((a) => `"${a}"`).join(', ')}`);
    },
    bool: (key: string) => {
      if (n[key] !== undefined && typeof n[key] !== 'boolean') err(`${p}.${key}`, 'must be true or false');
    },
    /** Two shares from 0 to 1 that add up to 1 at most. */
    shares: (key: string) => {
      const v = n[key];
      if (v === undefined) return;
      if (!(Array.isArray(v) && v.length === 2 && v.every((x) => isNum(x) && x >= 0 && x <= 1) && v[0] + v[1] <= 1 + 1e-9)) err(`${p}.${key}`, 'must be [share A, share B], each from 0 to 1, adding up to 1 at most');
    },
    /** A node id loads are sent to. */
    out: (key: string, o: Obj = n, path = p) => {
      if (o[key] !== undefined) c.ref(o[key], `${path}.${key}`, c.flowTargets);
    },
    /** A load description (kind, sizes, data). */
    load: (v: unknown, path: string) => {
      if (v === undefined) return;
      if (!isObj(v)) return err(path, 'must be an object');
      for (const k of Object.keys(v)) if (!['kind', 'length', 'width', 'height', 'dest', 'color', 'data'].includes(k)) err(`${path}.${k}`, 'unknown field (expected kind, length, width, height, dest, color, data)');
      for (const k of ['length', 'width', 'height']) num(v, k, path, { above: true });
      if (v.kind !== undefined && typeof v.kind !== 'string') err(`${path}.kind`, 'must be a string');
      if (v.data !== undefined && !isObj(v.data)) err(`${path}.data`, 'must be an object');
      if (v.dest !== undefined && typeof v.dest !== 'string') err(`${path}.dest`, 'must be a node id');
    },
  };
}
