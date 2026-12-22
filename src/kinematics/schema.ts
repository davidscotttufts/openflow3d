// The arm file: a JSON description of a six-axis arm (schema/arm-v1.json).
// Angles in degrees, lengths in metres, times in seconds.
import { type ArmGeometry, type JointLimits, KinematicArm, KinematicsError } from './arm.js';
import { rotationFromRpy, rpyOf } from './math.js';

/** One joint in an arm file: limits in degrees, deg/s, deg/s² and deg/s³. */
export interface ArmFileJoint {
  min: number;
  max: number;
  velocity: number;
  acceleration: number;
  jerk?: number;
}

/** An arm file (`schema/arm-v1.json`). Angles in degrees, lengths in metres. */
export interface ArmFile {
  $schema?: string;
  /** The format version: 1. */
  arm: 1;
  name?: string;
  description?: string;
  /** Where the figures come from, and which are assumed. */
  assumptions?: string;
  geometry:
    | { kind: 'spherical-wrist'; a1: number; a2: number; b: number; c1: number; c2: number; c3: number; c4: number; offsets?: number[] }
    | { kind: 'dh'; links: { a: number; alpha: number; d: number; offset?: number }[] };
  joints: ArmFileJoint[];
  /** The tool in the flange frame: position in metres and roll, pitch, yaw in degrees (fixed X, Y, Z axes). */
  tool?: { position?: [number, number, number]; rpy?: [number, number, number] };
  /** Joint angles of the home pose, degrees. */
  home?: number[];
}

const num = { type: 'number' } as const;
const deg6 = { type: 'array', items: num, minItems: 6, maxItems: 6 } as const;
const vec3 = { type: 'array', items: num, minItems: 3, maxItems: 3 } as const;

/** JSON Schema of the arm file (written to `schema/arm-v1.json` by `npm run scenarios`). */
export const armJsonSchema: Record<string, unknown> = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://github.com/davidscotttufts/openflow3d/schema/arm-v1.json',
  title: 'openflow3d arm',
  description: 'A six-axis robot arm for openflow3d/kinematics: its geometry, joint limits, tool and home pose. Experimental (v1.x). Angles in degrees, lengths in metres, times in seconds.',
  type: 'object',
  required: ['arm', 'geometry', 'joints'],
  additionalProperties: false,
  properties: {
    $schema: { type: 'string' },
    arm: { const: 1 },
    name: { type: 'string' },
    description: { type: 'string' },
    assumptions: { type: 'string', description: 'Where the figures come from, and which are assumed.' },
    geometry: {
      oneOf: [
        {
          type: 'object',
          description: 'An arm with a spherical wrist: the last three axes cross in one point. Lengths with every joint at 0 (arm pointing straight up).',
          required: ['kind', 'a1', 'a2', 'b', 'c1', 'c2', 'c3', 'c4'],
          additionalProperties: false,
          properties: {
            kind: { const: 'spherical-wrist' },
            a1: { ...num, description: 'Forward offset of the shoulder (joint 2) from the joint-1 axis, m.' },
            a2: { ...num, description: 'Offset of the wrist centre across the forearm, m.' },
            b: { ...num, description: 'Sideways offset of the arm from the joint-1 axis, m.' },
            c1: { ...num, description: 'Height of the shoulder axis above the base, m.' },
            c2: { type: 'number', exclusiveMinimum: 0, description: 'Upper arm: shoulder to elbow, m.' },
            c3: { ...num, description: 'Forearm: elbow to wrist centre, m.' },
            c4: { ...num, description: 'Wrist centre to flange, m.' },
            offsets: { ...deg6, description: 'Added to each joint angle before the geometry is applied, degrees.' },
          },
        },
        {
          type: 'object',
          description: 'Six standard Denavit–Hartenberg links: Rz(θ + offset) · Tz(d) · Tx(a) · Rx(alpha). Inverse kinematics is numerical.',
          required: ['kind', 'links'],
          additionalProperties: false,
          properties: {
            kind: { const: 'dh' },
            links: {
              type: 'array',
              minItems: 6,
              maxItems: 6,
              items: { type: 'object', required: ['a', 'alpha', 'd'], additionalProperties: false, properties: { a: { ...num, description: 'm' }, alpha: { ...num, description: 'degrees' }, d: { ...num, description: 'm' }, offset: { ...num, description: 'degrees' } } },
            },
          },
        },
      ],
    },
    joints: {
      type: 'array',
      minItems: 6,
      maxItems: 6,
      items: {
        type: 'object',
        required: ['min', 'max', 'velocity', 'acceleration'],
        additionalProperties: false,
        properties: {
          min: { ...num, description: 'degrees' },
          max: { ...num, description: 'degrees' },
          velocity: { type: 'number', exclusiveMinimum: 0, description: 'deg/s' },
          acceleration: { type: 'number', exclusiveMinimum: 0, description: 'deg/s²' },
          jerk: { type: 'number', exclusiveMinimum: 0, description: 'deg/s³ (S-curve moves only)' },
        },
      },
    },
    tool: {
      type: 'object',
      additionalProperties: false,
      properties: { position: { ...vec3, description: 'm, in the flange frame' }, rpy: { ...vec3, description: 'roll, pitch, yaw in degrees (fixed X, Y, Z axes)' } },
    },
    home: { ...deg6, description: 'Joint angles of the home pose, degrees.' },
  },
};

const D = Math.PI / 180;
const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const shown = (x: unknown) => (typeof x === 'string' ? JSON.stringify(x) : (JSON.stringify(x) ?? String(x)));

/** Every problem with an arm file, each as `path: message`; empty when it is valid. Checks the shape here and the figures through `KinematicArm`. */
export function validateArmFile(file: unknown): string[] {
  const errs: string[] = [];
  const err = (path: string, msg: string) => errs.push(`${path}: ${msg}`);
  if (!file || typeof file !== 'object' || Array.isArray(file)) return [`arm file: must be a JSON object, got ${shown(file)}`];
  const f = file as Record<string, unknown>;
  const known = new Set(Object.keys(armJsonSchema.properties as object));
  for (const k of Object.keys(f)) if (!known.has(k)) err(k, `unknown field (fields: ${[...known].join(', ')})`);
  if (f.arm !== 1) err('arm', `must be 1 (the format version), got ${shown(f.arm)}`);
  for (const k of ['name', 'description', 'assumptions'] as const) if (f[k] !== undefined && typeof f[k] !== 'string') err(k, 'must be a string');
  const g = f.geometry as Record<string, unknown> | undefined;
  if (!g || typeof g !== 'object') err('geometry', 'is missing; give { "kind": "spherical-wrist", ... } or { "kind": "dh", "links": [...] }');
  else if (g.kind === 'spherical-wrist') {
    for (const k of Object.keys(g)) if (!['kind', 'a1', 'a2', 'b', 'c1', 'c2', 'c3', 'c4', 'offsets'].includes(k)) err(`geometry.${k}`, 'unknown field');
    for (const k of ['a1', 'a2', 'b', 'c1', 'c2', 'c3', 'c4']) if (!isNum(g[k])) err(`geometry.${k}`, `must be a number of metres, got ${shown(g[k])}`);
    if (isNum(g.c2) && g.c2 <= 0) err('geometry.c2', `the upper arm must be longer than 0 m, got ${g.c2}`);
    if (g.offsets !== undefined && !(Array.isArray(g.offsets) && g.offsets.length === 6 && g.offsets.every(isNum))) err('geometry.offsets', `must be 6 angles in degrees, got ${shown(g.offsets)}`);
  } else if (g.kind === 'dh') {
    for (const k of Object.keys(g)) if (!['kind', 'links'].includes(k)) err(`geometry.${k}`, 'unknown field');
    if (!Array.isArray(g.links) || g.links.length !== 6) err('geometry.links', `must be 6 Denavit–Hartenberg links, got ${Array.isArray(g.links) ? `${g.links.length}` : shown(g.links)}`);
    else
      g.links.forEach((l: unknown, i: number) => {
        const o = (l ?? {}) as Record<string, unknown>;
        if (!l || typeof l !== 'object') return err(`geometry.links[${i}]`, 'must be { "a", "alpha", "d" }');
        for (const k of Object.keys(o)) if (!['a', 'alpha', 'd', 'offset'].includes(k)) err(`geometry.links[${i}].${k}`, 'unknown field');
        for (const k of ['a', 'alpha', 'd']) if (!isNum(o[k])) err(`geometry.links[${i}].${k}`, `must be a number (${k === 'alpha' ? 'degrees' : 'metres'}), got ${shown(o[k])}`);
        if (o.offset !== undefined && !isNum(o.offset)) err(`geometry.links[${i}].offset`, `must be a number of degrees, got ${shown(o.offset)}`);
      });
  } else err('geometry.kind', `must be "spherical-wrist" or "dh", got ${shown(g.kind)}`);
  if (!Array.isArray(f.joints) || f.joints.length !== 6) err('joints', `must list 6 joints, got ${Array.isArray(f.joints) ? f.joints.length : shown(f.joints)}`);
  else
    f.joints.forEach((j: unknown, i: number) => {
      const p = `joints[${i}]`;
      if (!j || typeof j !== 'object') return err(p, 'must be { "min", "max", "velocity", "acceleration" }');
      const o = j as Record<string, unknown>;
      for (const k of Object.keys(o)) if (!['min', 'max', 'velocity', 'acceleration', 'jerk'].includes(k)) err(`${p}.${k}`, 'unknown field');
      for (const k of ['min', 'max']) if (!isNum(o[k])) err(`${p}.${k}`, `must be a number of degrees, got ${shown(o[k])}`);
      if (isNum(o.min) && isNum(o.max) && !(o.max > o.min)) err(p, `max (${o.max}) must be above min (${o.min})`);
      const units: Record<string, string> = { velocity: 'deg/s', acceleration: 'deg/s²', jerk: 'deg/s³' };
      for (const k of ['velocity', 'acceleration', 'jerk']) {
        if (k === 'jerk' && o[k] === undefined) continue;
        if (!(isNum(o[k]) && o[k] > 0)) err(`${p}.${k}`, `must be a number above 0 (${units[k]}), got ${shown(o[k])}`);
      }
    });
  const t = f.tool as Record<string, unknown> | undefined;
  if (t !== undefined) {
    if (!t || typeof t !== 'object') err('tool', 'must be { "position", "rpy" }');
    else {
      for (const k of Object.keys(t)) if (!['position', 'rpy'].includes(k)) err(`tool.${k}`, 'unknown field');
      for (const k of ['position', 'rpy']) if (t[k] !== undefined && !(Array.isArray(t[k]) && (t[k] as unknown[]).length === 3 && (t[k] as unknown[]).every(isNum))) err(`tool.${k}`, `must be 3 numbers, got ${shown(t[k])}`);
    }
  }
  if (f.home !== undefined && !(Array.isArray(f.home) && f.home.length === 6 && f.home.every(isNum))) err('home', `must be 6 joint angles in degrees, got ${shown(f.home)}`);
  if (errs.length) return errs;
  try {
    armFromFile(f as unknown as ArmFile);
  } catch (e) {
    errs.push(e instanceof Error ? e.message : String(e));
  }
  return errs;
}

function armFromFile(f: ArmFile): KinematicArm {
  const g = f.geometry;
  const geometry: ArmGeometry =
    g.kind === 'spherical-wrist'
      ? { kind: 'spherical-wrist', a1: g.a1, a2: g.a2, b: g.b, c1: g.c1, c2: g.c2, c3: g.c3, c4: g.c4, ...(g.offsets && { offsets: g.offsets.map((x) => x * D) }) }
      : { kind: 'dh', links: g.links.map((l) => ({ a: l.a, alpha: l.alpha * D, d: l.d, offset: (l.offset ?? 0) * D })) };
  const joints: JointLimits[] = f.joints.map((j) => ({ min: j.min * D, max: j.max * D, velocity: j.velocity * D, acceleration: j.acceleration * D, ...(j.jerk !== undefined && { jerk: j.jerk * D }) }));
  const rpy = f.tool?.rpy ?? [0, 0, 0];
  return new KinematicArm({
    ...(f.name !== undefined && { name: f.name }),
    geometry,
    joints,
    tool: { position: f.tool?.position ?? [0, 0, 0], rotation: rotationFromRpy(rpy[0] * D, rpy[1] * D, rpy[2] * D) },
    ...(f.home && { home: f.home.map((x) => x * D) }),
  });
}

/** A `KinematicArm` from an arm file (already parsed JSON). Throws a `KinematicsError` listing every problem. */
export function loadArm(file: unknown): KinematicArm {
  const errs = validateArmFile(file);
  if (errs.length) throw new KinematicsError(`arm file is not valid:\n  ${errs.join('\n  ')}`, 'invalid');
  return armFromFile(file as ArmFile);
}

/** An arm as an arm file (degrees), which `loadArm` reads back to the same arm. */
export function armToFile(arm: KinematicArm, extra: { description?: string; assumptions?: string } = {}): ArmFile {
  const R = 180 / Math.PI;
  const g = arm.geometry;
  const rpy = rpyOf(arm.tool.rotation);
  return {
    arm: 1,
    name: arm.name,
    ...(extra.description !== undefined && { description: extra.description }),
    ...(extra.assumptions !== undefined && { assumptions: extra.assumptions }),
    geometry:
      g.kind === 'spherical-wrist'
        ? { kind: 'spherical-wrist', a1: g.a1, a2: g.a2, b: g.b, c1: g.c1, c2: g.c2, c3: g.c3, c4: g.c4, ...(g.offsets && { offsets: g.offsets.map((x) => x * R) }) }
        : { kind: 'dh', links: g.links.map((l) => ({ a: l.a, alpha: l.alpha * R, d: l.d, offset: (l.offset ?? 0) * R })) },
    joints: arm.joints.map((j) => ({ min: j.min * R, max: j.max * R, velocity: j.velocity * R, acceleration: j.acceleration * R, ...(j.jerk !== undefined && { jerk: j.jerk * R }) })),
    tool: { position: [...arm.tool.position], rpy: [rpy[0] * R, rpy[1] * R, rpy[2] * R] },
    home: arm.home.map((x) => x * R),
  };
}
