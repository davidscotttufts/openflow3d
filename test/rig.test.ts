import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { boxMesh, writeGlb } from '../src/assets/index.js';
import { type Load, Path, Simulation, Sink, Source, VerticalLift, vec3 } from '../src/core/index.js';
import {
  RIG_DRIVER_TYPES,
  RIG_EQUIPMENT_SIGNALS,
  RIG_FIELDS,
  RIG_JOINT_FIELDS,
  RIG_JOINT_TYPES,
  RIG_LIMITS,
  RigError,
  assertRig,
  axisAngle,
  checkRig,
  clampedJoints,
  equipmentSignals,
  evaluateRig,
  jointValues,
  keysValue,
  pathLength,
  pathPoint,
  resolvePart,
  rigJsonSchema,
  rigWarnings,
  rotate,
  simulationSignals,
  validateRig,
  type Rig,
  type RigJoint,
  type RigPose,
} from '../src/rig/index.js';
import { applyRig, partPaths, restoreRig } from '../src/rig/three.js';
import { advanceYielding } from './helpers/yielding.js';

const here = (p: string) => fileURLToPath(new URL(`../${p}`, import.meta.url));
type Loose = Record<string, any>;
const S = Math.SQRT1_2;

/** An invented forklift mast: the inner mast rises on the outer, and the carriage rises on the inner mast. Both follow one height. */
const mast = (): Rig => ({
  rig: 1,
  title: 'Two-stage mast',
  model: 'mast.glb',
  joints: [
    { id: 'inner', part: 'InnerMast', type: 'prismatic', axis: [0, 1, 0], limits: { min: 0, max: 2, speed: 0.5 }, driver: { type: 'signal', signal: 'lift.height', scale: 0.5 } },
    { id: 'carriage', part: 'Carriage', parent: 'inner', type: 'prismatic', axis: [0, 2, 0], limits: { min: 0, max: 2 }, driver: { type: 'signal', signal: 'lift.height', scale: 0.5 } },
    { id: 'forks', part: 'Forks', parent: 'carriage', type: 'fixed' },
  ],
});

/** An invented door: hinged on a vertical line through x = 1, with a handle that turns on the door. */
const door = (): Rig => ({
  rig: 1,
  joints: [
    { id: 'door', part: 'Door', type: 'revolute', axis: [0, 1, 0], origin: [1, 0, 0], limits: { min: 0, max: 90 }, driver: { type: 'keys', keys: [[0, 0], [2, 90], [4, 90], [6, 0]] } },
    { id: 'handle', part: ['Door', 'Handle'], parent: 'door', type: 'revolute', axis: [0, 0, 1], origin: [0.1, 1, 0], limits: { min: -30, max: 0 }, driver: { type: 'constant', value: -30 } },
  ],
});

const by = (pose: RigPose, id: string) => pose.joints.find((j) => j.id === id)!;
const close = (got: readonly number[], want: readonly number[], digits = 12) => {
  expect(got).toHaveLength(want.length);
  got.forEach((v, i) => expect(v, `[${i}] of ${JSON.stringify(got)}`).toBeCloseTo(want[i]!, digits));
};
const paths = (rig: unknown) => validateRig(rig).map((i) => i.path);
const one = (joint: Loose, more: Loose[] = []) => validateRig({ rig: 1, joints: [{ id: 'a', part: 'A', type: 'prismatic', axis: [0, 1, 0], ...joint }, ...more] });

describe('validateRig', () => {
  it('takes the two sample rigs, and an empty one', () => {
    expect(validateRig(mast())).toEqual([]);
    expect(validateRig(door())).toEqual([]);
    expect(validateRig({ rig: 1, joints: [] })).toEqual([]);
    expect(assertRig(mast())).toEqual(mast());
    expect(rigWarnings(mast())).toEqual([]);
  });

  it('refuses what is not a rig', () => {
    expect(validateRig(null)).toEqual([{ path: '$', message: 'a rig must be a JSON object, not null' }]);
    expect(validateRig([])).toEqual([{ path: '$', message: 'a rig must be a JSON object, not a list' }]);
    expect(validateRig({})).toEqual([
      { path: 'rig', message: 'must be 1 (the rig format version), got nothing' },
      { path: 'joints', message: 'must be a list of joints, got nothing' },
    ]);
    expect(validateRig({ rig: 2, joints: [] })[0]!.message).toBe('must be 1 (the rig format version), got 2: a newer openflow3d wrote this file');
    expect(validateRig({ rig: 1, joints: [], jonts: [] })).toEqual([{ path: 'jonts', message: 'unknown field (did you mean "joints"?). Fields: $schema, rig, title, model, note, joints' }]);
    expect(() => assertRig({ rig: 1 })).toThrow(RigError);
    expect(() => assertRig({ rig: 1 })).toThrow('Invalid rig:\n  joints: must be a list of joints, got nothing');
  });

  it('checks each joint\'s fields', () => {
    expect(one({})).toEqual([]);
    expect(one({ axs: [0, 1, 0] })).toEqual([{ path: 'joints[0].axs', message: 'unknown field (did you mean "axis"?). Fields: id, part, parent, type, axis, origin, limits, rest, driver, note' }]);
    expect(one({ id: 'a b' })).toEqual([{ path: 'joints[0].id', message: 'may hold letters, digits, "_" and "-" only' }]);
    expect(one({ id: '' })[0]).toEqual({ path: 'joints[0].id', message: 'must be a name (text), got ""' });
    expect(one({ part: 7 })).toEqual([{ path: 'joints[0].part', message: 'must be a name (text), got 7' }]);
    expect(one({ part: [] })).toEqual([{ path: 'joints[0].part', message: 'must hold at least one name' }]);
    expect(one({ part: ['A', ''] })).toEqual([{ path: 'joints[0].part[1]', message: 'must be a name (text), got ""' }]);
    expect(one({ part: 'A\u0000' })).toEqual([{ path: 'joints[0].part', message: 'must not hold control characters' }]);
    expect(one({ type: 'prismatc' })[0]).toEqual({ path: 'joints[0].type', message: 'must be one of prismatic, revolute, continuous, fixed (did you mean "prismatic"?), got "prismatc"' });
    expect(one({ axis: undefined })).toEqual([{ path: 'joints[0].axis', message: 'is missing: the direction a prismatic joint slides along, like [0, 1, 0]' }]);
    expect(one({ type: 'revolute', axis: undefined })).toEqual([{ path: 'joints[0].axis', message: 'is missing: the direction a revolute joint turns about, like [0, 1, 0]' }]);
    expect(one({ axis: [0, 0, 0] })).toEqual([{ path: 'joints[0].axis', message: 'must have a length: [0, 0, 0] points nowhere' }]);
    expect(one({ axis: [0, 1] })).toEqual([{ path: 'joints[0].axis', message: 'must be [x, y, z], three finite numbers, got a list' }]);
    expect(one({ axis: [0, NaN, 1] })).toEqual([{ path: 'joints[0].axis', message: 'must be [x, y, z], three finite numbers, got a list' }]);
    expect(one({ origin: [0, 0, 0] })).toEqual([{ path: 'joints[0].origin', message: 'is the point a revolute or continuous joint turns about: leave it out here' }]);
    expect(one({ type: 'revolute', origin: 'here' })).toEqual([{ path: 'joints[0].origin', message: 'must be [x, y, z], three finite numbers, got "here"' }]);
    expect(RIG_JOINT_TYPES).toEqual(['prismatic', 'revolute', 'continuous', 'fixed']);
    expect(RIG_FIELDS).toEqual(['$schema', 'rig', 'title', 'model', 'note', 'joints']);
    expect(RIG_JOINT_FIELDS).toEqual(['id', 'part', 'parent', 'type', 'axis', 'origin', 'limits', 'rest', 'driver', 'note']);
  });

  it('checks limits and rest', () => {
    expect(one({ limits: { min: 0, max: 2, speed: 1 }, rest: 2 })).toEqual([]);
    expect(one({ limits: { min: 3, max: 2 }, rest: 3 }).map((i) => i.path)).toEqual(['joints[0].limits.min', 'joints[0].rest']);
    expect(one({ limits: { min: 0, max: 2 }, rest: 2.5 })).toEqual([{ path: 'joints[0].rest', message: '2.5 is outside the limits 0 to 2' }]);
    expect(one({ limits: { min: 1, max: 2 } })).toEqual([{ path: 'joints[0].rest', message: 'is missing, and the default 0 is outside the limits 1 to 2' }]);
    expect(one({ limits: { max: -1 } })).toEqual([{ path: 'joints[0].rest', message: 'is missing, and the default 0 is outside the limits −∞ to -1' }]);
    expect(one({ limits: { speed: 0 } })).toEqual([{ path: 'joints[0].limits.speed', message: 'must be a number over 0, got 0' }]);
    expect(one({ limits: { min: '0', top: 3 } }).map((i) => i.path)).toEqual(['joints[0].limits.top', 'joints[0].limits.min']);
    expect(one({ limits: 3 })).toEqual([{ path: 'joints[0].limits', message: 'must be { min, max, speed }, got 3' }]);
    expect(one({ rest: Infinity })).toEqual([{ path: 'joints[0].rest', message: 'must be a finite number, got Infinity' }]);
    // A continuous joint has no end stops; a speed is fine.
    expect(one({ type: 'continuous', limits: { speed: 90 }, rest: 720 })).toEqual([]);
    expect(one({ type: 'continuous', limits: { min: 0, max: 360 } }).map((i) => i.path)).toEqual(['joints[0].limits.min', 'joints[0].limits.max']);
  });

  it('keeps a fixed joint still', () => {
    expect(validateRig({ rig: 1, joints: [{ id: 'a', part: 'A', type: 'fixed' }] })).toEqual([]);
    expect(paths({ rig: 1, joints: [{ id: 'a', part: 'A', type: 'fixed', axis: [0, 1, 0], limits: { min: 0 }, rest: 0, driver: { type: 'constant', value: 1 } }] })).toEqual([
      'joints[0].axis', 'joints[0].limits', 'joints[0].rest', 'joints[0].driver',
    ]);
  });

  it('checks drivers', () => {
    expect(RIG_DRIVER_TYPES).toEqual(['constant', 'keys', 'signal', 'path']);
    const d = (driver: unknown, joint: Loose = {}) => one({ ...joint, driver });
    expect(d({ type: 'constant', value: 1 })).toEqual([]);
    expect(d({ type: 'constant' })).toEqual([{ path: 'joints[0].driver.value', message: 'must be a finite number, got nothing' }]);
    expect(d({ type: 'slider' })).toEqual([{ path: 'joints[0].driver.type', message: 'must be one of constant, keys, signal, path, got "slider"' }]);
    expect(d(4)).toEqual([{ path: 'joints[0].driver', message: 'must be a driver { type, … }, got 4' }]);
    expect(d({ type: 'constant', value: 1, scale: 2 })[0]!.path).toBe('joints[0].driver.scale');
    expect(d({ type: 'keys', keys: [[0, 0], [1, 1]], curve: 'step', loop: 2 })).toEqual([]);
    expect(d({ type: 'keys', keys: [] })[0]!.path).toBe('joints[0].driver.keys');
    expect(d({ type: 'keys', keys: [[0, 0], [1]] })).toEqual([{ path: 'joints[0].driver.keys[1]', message: 'must be [time, value], two finite numbers, got a list' }]);
    expect(d({ type: 'keys', keys: [[0, 0], [2, 1], [2, 3]] })).toEqual([{ path: 'joints[0].driver.keys[2]', message: 'its time 2 must be after the key before it (2)' }]);
    expect(d({ type: 'keys', keys: [[0, 0]], curve: 'ease', loop: 0 }).map((i) => i.path)).toEqual(['joints[0].driver.curve', 'joints[0].driver.loop']);
    expect(d({ type: 'signal', signal: 'lift.height', scale: 2, offset: 1, min: 0, max: 3 })).toEqual([]);
    expect(d({ type: 'signal' })).toEqual([{ path: 'joints[0].driver.signal', message: 'must be a name (text), got nothing' }]);
    expect(d({ type: 'signal', signal: 's', scale: 'x', min: 3, max: 1 }).map((i) => i.path)).toEqual(['joints[0].driver.scale', 'joints[0].driver.min']);
    const path = { type: 'path', points: [[0, 0, 0], [0, 1, 0], [1, 1, 0]], from: { type: 'signal', signal: 's' } };
    expect(d(path)).toEqual([]);
    // On a path the axis is not needed.
    expect(d(path, { axis: undefined })).toEqual([]);
    expect(d(path, { type: 'revolute' })).toEqual([{ path: 'joints[0].driver.type', message: 'a path drives a prismatic joint only' }]);
    expect(d({ ...path, points: [[0, 0, 0]] })[0]!.path).toBe('joints[0].driver.points');
    expect(d({ ...path, points: [[0, 0, 0], [0, 0]] })).toEqual([{ path: 'joints[0].driver.points[1]', message: 'must be [x, y, z], three finite numbers, got a list' }]);
    expect(d({ ...path, points: [[1, 1, 1], [1, 1, 1]] })).toEqual([{ path: 'joints[0].driver.points', message: 'the path has no length: every point is the same' }]);
    expect(d({ ...path, from: undefined })[0]!.path).toBe('joints[0].driver.from');
    expect(d({ ...path, from: path })).toEqual([{ path: 'joints[0].driver.from.type', message: 'a path is driven by a constant, keys or a signal, not by another path' }]);
    expect(d({ ...path, from: { type: 'constant' } })[0]!.path).toBe('joints[0].driver.from.value');
  });

  it('refuses duplicate ids, unknown parents, rings, and two joints on one part', () => {
    const j = (id: string, part: RigJoint['part'], parent?: string): Loose => ({ id, part, type: 'fixed', ...(parent ? { parent } : {}) });
    const rig = (...joints: Loose[]) => validateRig({ rig: 1, joints });
    expect(rig(j('a', 'A'), j('a', 'B'))).toEqual([{ path: 'joints[1].id', message: '"a" is also the id of joints[0]' }]);
    expect(rig(j('door', 'A', 'q7xw'))).toEqual([{ path: 'joints[0].parent', message: 'no joint has the id "q7xw"' }]);
    expect(rig(j('mast', 'A'), j('b', 'B', 'mest'))).toEqual([{ path: 'joints[1].parent', message: 'no joint has the id "mest" (did you mean "mast"?)' }]);
    expect(rig(j('a', 'A', 'a'))).toEqual([{ path: 'joints[0].parent', message: 'a joint cannot ride on itself' }]);
    expect(rig(j('a', 'A', 'b'), j('b', 'B', 'a'))).toEqual([{ path: 'joints[0].parent', message: 'the joints ride on each other in a ring: a → b → a' }]);
    // One issue for a ring, however many joints hang off it.
    expect(rig(j('x', 'X', 'c'), j('a', 'A', 'c'), j('b', 'B', 'a'), j('c', 'C', 'b'), j('y', 'Y', 'x'))).toEqual([{ path: 'joints[1].parent', message: 'the joints ride on each other in a ring: a → c → b → a' }]);
    expect(rig(j('a', 'A'), j('b', 'A'))).toEqual([{ path: 'joints[1].part', message: '"A" is already moved by joints[0]: one joint to a part' }]);
    expect(rig(j('a', 'A'), j('b', ['A']))).toEqual([{ path: 'joints[1].part', message: '"A" is already moved by joints[0]: one joint to a part' }]);
    expect(rig(j('a', ['Left', 'Door']), j('b', ['Left', 'Door']))[0]!.message).toBe('"Left > Door" is already moved by joints[0]: one joint to a part');
    // The same name under two ancestors is two parts.
    expect(rig(j('a', ['Left', 'Door']), j('b', ['Right', 'Door']))).toEqual([]);
    // A long chain is fine, in any order.
    const chain = Array.from({ length: 200 }, (_, i) => j(`j${i}`, `P${i}`, i ? `j${i - 1}` : undefined)).reverse();
    expect(rig(...chain)).toEqual([]);
  });
});

describe('size limits', () => {
  const L = RIG_LIMITS;
  const joints = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `j${i}`, part: `P${i}`, type: 'fixed' }));
  const keys = (n: number) => Array.from({ length: n }, (_, i) => [i, i % 2]);
  const points = (n: number) => Array.from({ length: n }, (_, i) => [i, 0, 0]);
  const x = (n: number) => 'x'.repeat(n);

  it('has the caps the schema has, and every list and text in the schema has one', () => {
    const s = rigJsonSchema as Loose;
    const joint = s.properties.joints.items.properties;
    expect(L).toEqual({ maxJoints: 1000, maxKeys: 10_000, maxPathPoints: 10_000, maxPartPath: 32, maxName: 200, maxText: 10_000 });
    expect(s.properties.joints.maxItems).toBe(L.maxJoints);
    expect(joint.id.maxLength).toBe(L.maxName);
    expect(joint.parent.maxLength).toBe(L.maxName);
    expect(joint.part.oneOf[0].maxLength).toBe(L.maxName);
    expect(joint.part.oneOf[1].maxItems).toBe(L.maxPartPath);
    expect(joint.note.maxLength).toBe(L.maxText);
    expect(s.properties.title.maxLength).toBe(L.maxName);
    const [, keysDriver, signal, path] = joint.driver.oneOf;
    expect(keysDriver.properties.keys.maxItems).toBe(L.maxKeys);
    expect(signal.properties.signal.maxLength).toBe(L.maxName);
    expect(path.properties.points.maxItems).toBe(L.maxPathPoints);
    const uncapped: string[] = [];
    const walk = (node: unknown, at: string) => {
      if (!node || typeof node !== 'object') return;
      const o = node as Loose;
      if (o.type === 'string' && typeof o.maxLength !== 'number') uncapped.push(at);
      if (o.type === 'array' && typeof o.maxItems !== 'number') uncapped.push(at);
      for (const [k, v] of Object.entries(o)) walk(v, `${at}/${k}`);
    };
    walk(rigJsonSchema, '');
    expect(uncapped).toEqual([]);
  });

  it('takes lists at their limits and refuses one more, once', () => {
    expect(validateRig({ rig: 1, joints: joints(L.maxJoints) })).toEqual([]);
    expect(validateRig({ rig: 1, joints: joints(L.maxJoints + 1) })).toEqual([{ path: 'joints', message: 'has 1001 joints: the most is 1000' }]);
    expect(validateRig({ rig: 1, joints: new Array(2_000_000).fill(null) })).toEqual([{ path: 'joints', message: 'has 2000000 joints: the most is 1000' }]);
    expect(one({ driver: { type: 'keys', keys: keys(L.maxKeys) } })).toEqual([]);
    expect(one({ driver: { type: 'keys', keys: keys(L.maxKeys + 1) } })).toEqual([{ path: 'joints[0].driver.keys', message: 'has 10001 keys: the most is 10000' }]);
    expect(one({ driver: { type: 'keys', keys: new Array(2_000_000).fill(null) } })).toHaveLength(1);
    const path = (n: number) => ({ type: 'path', points: points(n), from: { type: 'constant', value: 0 } });
    expect(one({ driver: path(L.maxPathPoints) })).toEqual([]);
    expect(one({ driver: path(L.maxPathPoints + 1) })).toEqual([{ path: 'joints[0].driver.points', message: 'has 10001 points: the most is 10000' }]);
    const part = (n: number) => Array.from({ length: n }, (_, i) => `N${i}`);
    expect(one({ part: part(L.maxPartPath) })).toEqual([]);
    expect(one({ part: part(L.maxPartPath + 1) })).toEqual([{ path: 'joints[0].part', message: 'has 33 names: the most is 32' }]);
  }, 60_000);

  it('takes text at its limit and refuses longer text', () => {
    const full = (d: number) => ({
      $schema: x(L.maxText + d),
      rig: 1,
      title: x(L.maxName + d),
      model: x(L.maxText + d),
      note: x(L.maxText + d),
      joints: [
        { id: x(L.maxName + d), part: [x(L.maxName + d), 'B'], type: 'prismatic', axis: [0, 1, 0], note: x(L.maxText + d), driver: { type: 'signal', signal: x(L.maxName + d) } },
        { id: 'b', part: x(L.maxName + d), parent: x(L.maxName), type: 'fixed' },
      ],
    });
    expect(validateRig(full(0))).toEqual([]);
    expect(validateRig(full(1))).toEqual([
      { path: '$schema', message: 'is 10001 characters long: the most is 10000' },
      { path: 'title', message: 'is 201 characters long: the most is 200' },
      { path: 'model', message: 'is 10001 characters long: the most is 10000' },
      { path: 'note', message: 'is 10001 characters long: the most is 10000' },
      { path: 'joints[0].id', message: 'is 201 characters long: the most is 200' },
      { path: 'joints[0].part[0]', message: 'is 201 characters long: the most is 200' },
      { path: 'joints[0].note', message: 'is 10001 characters long: the most is 10000' },
      { path: 'joints[0].driver.signal', message: 'is 201 characters long: the most is 200' },
      { path: 'joints[1].part', message: 'is 201 characters long: the most is 200' },
      // Its parent's id was refused, so there is no such joint.
      { path: 'joints[1].parent', message: `no joint has the id "${x(40)}…"` },
    ]);
    // A value of any size is not copied into a message.
    expect(JSON.stringify(validateRig({ rig: x(100_000), joints: [{ id: 'a', part: 'A', type: x(100_000), [x(100_000)]: 1 }] })).length).toBeLessThan(1200);
  });
});

describe('rigWarnings', () => {
  it('are apart from the issues: a rig with warnings is valid', () => {
    const rig: Rig = {
      rig: 1,
      joints: [
        { id: 'fast', part: 'A', type: 'prismatic', axis: [0, 1, 0], limits: { min: 0, max: 2, speed: 0.5 }, driver: { type: 'keys', keys: [[0, 0], [4, 2], [5, 0.5], [6, 3]] } },
        { id: 'far', part: 'B', type: 'revolute', axis: [0, 1, 0], limits: { min: 0, max: 90 }, driver: { type: 'constant', value: 120 } },
        { id: 'step', part: 'C', type: 'prismatic', axis: [0, 1, 0], limits: { speed: 0.1 }, driver: { type: 'keys', keys: [[0, 0], [1, 5]], curve: 'step' } },
        { id: 'spin', part: 'D', type: 'continuous', axis: [0, 1, 0], limits: { speed: 360 }, driver: { type: 'keys', keys: [[0, 0], [1, 360], [2, 1080]] } },
        { id: 'slide', part: 'E', type: 'prismatic', limits: { min: 0, max: 1 }, driver: { type: 'path', points: [[0, 0, 0], [3, 0, 0]], from: { type: 'constant', value: 2 } } },
      ],
    };
    expect(validateRig(rig)).toEqual([]);
    expect(rigWarnings(rig)).toEqual([
      { path: 'joints[0].driver.keys[3]', message: "3 is outside the joint's limits 0 to 2: the joint stops at the limit" },
      { path: 'joints[0].driver.keys[2]', message: "asks for 1.5 a second from the key before it: the joint's limits.speed is 0.5" },
      { path: 'joints[1].driver.value', message: "120 is outside the joint's limits 0 to 90: the joint stops at the limit" },
      { path: 'joints[3].driver.keys[2]', message: "asks for 720 a second from the key before it: the joint's limits.speed is 360" },
      { path: 'joints[4].driver.from.value', message: "2 is outside the joint's limits 0 to 1: the joint stops at the limit" },
    ]);
    for (const w of rigWarnings(rig)) expect(Object.keys(w).sort()).toEqual(['message', 'path']);
    expect(rigWarnings(door())).toEqual([]);
    expect(rigWarnings(null as never)).toEqual([]);
  });
});

describe('checkRig', () => {
  const names = ['Base', 'OuterMast', 'InnerMast', 'Carriage', 'Forks'];

  it('finds every part of the mast, in any order of names', () => {
    expect(checkRig(mast(), names)).toEqual([]);
    expect(checkRig(mast(), [...names].reverse())).toEqual([]);
    expect(checkRig(mast(), names.map((n) => ['Truck', n]))).toEqual([]);
  });

  it('reports a missing part with the nearest name', () => {
    expect(checkRig(mast(), ['Base', 'InnerMast', 'Cariage', 'Forks'])).toEqual([
      { path: 'joints[1].part', joint: 'carriage', message: 'the model has no node "Carriage" (did you mean "Cariage"?)', suggestion: 'Cariage' },
    ]);
    const none = checkRig(mast(), ['Wheel']);
    expect(none.map((i) => i.joint)).toEqual(['inner', 'carriage', 'forks']);
    expect(none[0]).toEqual({ path: 'joints[0].part', joint: 'inner', message: 'the model has no node "InnerMast"' });
    expect(checkRig(mast(), [])).toHaveLength(3);
    expect(() => checkRig(mast(), 'Base' as never)).toThrow(TypeError);
  });

  it('wants a path where a name repeats', () => {
    const model = [['Left'], ['Left', 'Door'], ['Left', 'Door', 'Handle'], ['Right'], ['Right', 'Hinge', 'Door'], ['Right', 'Hinge', 'Door', 'Handle']];
    const rig = (part: RigJoint['part']) => ({ joints: [{ id: 'd', part, type: 'fixed' as const }] });
    expect(checkRig(rig('Door'), model)).toEqual([{ path: 'joints[0].part', joint: 'd', message: '"Door" is the name of 2 nodes in the model: give a path of names, from an ancestor down to the part' }]);
    expect(checkRig(rig(['Left', 'Door']), model)).toEqual([]);
    // The names need not be parent and child: "Hinge" lies between.
    expect(checkRig(rig(['Right', 'Door']), model)).toEqual([]);
    expect(checkRig(rig(['Right', 'Handle']), model)).toEqual([]);
    expect(checkRig(rig(['Door', 'Handle']), model)[0]!.message).toBe('"Door > Handle" is the name of 2 nodes in the model: give a path of names, from an ancestor down to the part');
    expect(checkRig(rig(['Middle', 'Door']), model)).toEqual([{ path: 'joints[0].part', joint: 'd', message: 'the model has a node "Door", but not under "Middle"' }]);
    // Order matters: Door is not above Left.
    expect(checkRig(rig(['Door', 'Left']), model)).toHaveLength(1);
    expect(resolvePart(['Right', 'Door'], model)).toEqual([4]);
    expect(resolvePart('Handle', model)).toEqual([2, 5]);
    expect(resolvePart('Nope', model)).toEqual([]);
    // With plain names only, a path can be told from its last name alone.
    expect(resolvePart(['Left', 'Door'], ['Door'])).toEqual([]);
  });
});

describe('evaluateRig: a two-stage mast', () => {
  it('lifts each stage half the height, the carriage riding on the inner mast', () => {
    const pose = evaluateRig(mast(), { signals: { 'lift.height': 3 } });
    expect(pose.joints.map((j) => j.id)).toEqual(['inner', 'carriage', 'forks']);
    expect(pose.missing).toEqual([]);
    const inner = by(pose, 'inner');
    expect(inner).toEqual({ id: 'inner', part: ['InnerMast'], type: 'prismatic', value: 1.5, wanted: 1.5, translation: [0, 1.5, 0], quaternion: [0, 0, 0, 1], total: { translation: [0, 1.5, 0], quaternion: [0, 0, 0, 1] } });
    const carriage = by(pose, 'carriage');
    // Its axis is [0, 2, 0]: only the direction counts.
    expect(carriage.translation).toEqual([0, 1.5, 0]);
    expect(carriage.total.translation).toEqual([0, 3, 0]);
    expect(carriage.parent).toBe('inner');
    // The forks do not move on the carriage, and go where it goes.
    const forks = by(pose, 'forks');
    expect(forks.value).toBe(0);
    expect(forks.translation).toEqual([0, 0, 0]);
    expect(forks.total).toEqual({ translation: [0, 3, 0], quaternion: [0, 0, 0, 1] });
    expect(jointValues(pose)).toEqual({ inner: 1.5, carriage: 1.5, forks: 0 });
    expect(clampedJoints(pose)).toEqual([]);
  });

  it('stops at the limits, and says which joints were stopped', () => {
    // At the limit: not clamped.
    const at = evaluateRig(mast(), { signals: { 'lift.height': 4 } });
    expect(jointValues(at)).toEqual({ inner: 2, carriage: 2, forks: 0 });
    expect(clampedJoints(at)).toEqual([]);
    expect(by(at, 'forks').total.translation).toEqual([0, 4, 0]);
    // Over it.
    const over = evaluateRig(mast(), { signals: { 'lift.height': 5 } });
    expect(jointValues(over)).toEqual({ inner: 2, carriage: 2, forks: 0 });
    expect(by(over, 'forks').total.translation).toEqual([0, 4, 0]);
    expect(clampedJoints(over)).toEqual([
      { id: 'inner', wanted: 2.5, value: 2, limit: 'max' },
      { id: 'carriage', wanted: 2.5, value: 2, limit: 'max' },
    ]);
    // Under it.
    const under = evaluateRig(mast(), { signals: { 'lift.height': -1 } });
    expect(jointValues(under)).toEqual({ inner: 0, carriage: 0, forks: 0 });
    expect(clampedJoints(under).map((c) => [c.id, c.limit, c.wanted])).toEqual([['inner', 'min', -0.5], ['carriage', 'min', -0.5]]);
  });

  it('stays at rest without its signal, and names it', () => {
    for (const signals of [undefined, {}, { 'lift.height': NaN }, { 'lift.height': Infinity }, { 'lift.height': '3' as never }, new Map<string, number>()]) {
      const pose = evaluateRig(mast(), { signals });
      expect(jointValues(pose)).toEqual({ inner: 0, carriage: 0, forks: 0 });
      expect(pose.missing).toEqual(['lift.height']);
      expect(by(pose, 'carriage').total).toEqual({ translation: [0, 0, 0], quaternion: [0, 0, 0, 1] });
    }
    // A Map works as signals too, and a name like "__proto__" is only a name.
    expect(jointValues(evaluateRig(mast(), { signals: new Map([['lift.height', 2]]) })).inner).toBe(1);
    const odd = mast();
    (odd.joints[0]!.driver as Loose).signal = '__proto__';
    expect(evaluateRig(odd, { signals: {} }).missing).toEqual(['__proto__', 'lift.height']);
  });

  it('moves by the difference from the rest value', () => {
    const rig = mast();
    rig.joints[0]!.rest = 0.5; // the model was made with the inner mast half a metre up
    const pose = evaluateRig(rig, { signals: { 'lift.height': 3 } });
    expect(by(pose, 'inner').value).toBe(1.5);
    expect(by(pose, 'inner').translation).toEqual([0, 1, 0]);
    expect(by(pose, 'carriage').total.translation).toEqual([0, 2.5, 0]);
    expect(by(evaluateRig(rig), 'inner').value).toBe(0.5);
    expect(by(evaluateRig(rig), 'inner').translation).toEqual([0, 0, 0]);
  });

  it('takes values from outside in place of a driver, inside the limits', () => {
    const pose = evaluateRig(mast(), { signals: { 'lift.height': 3 }, values: { carriage: 0.25, inner: 9, forks: 4 } });
    expect(jointValues(pose)).toEqual({ inner: 2, carriage: 0.25, forks: 0 });
    expect(clampedJoints(pose)).toEqual([{ id: 'inner', wanted: 9, value: 2, limit: 'max' }]);
    expect(by(pose, 'carriage').total.translation).toEqual([0, 2.25, 0]);
    // A joint with no driver is at rest unless a value is given.
    const bare: Rig = { rig: 1, joints: [{ id: 'a', part: 'A', type: 'prismatic', axis: [1, 0, 0], rest: 0.2 }] };
    expect(jointValues(evaluateRig(bare))).toEqual({ a: 0.2 });
    close(by(evaluateRig(bare, { values: { a: 1 } }), 'a').translation, [0.8, 0, 0]);
  });
});

describe('evaluateRig: a door hinge', () => {
  it('turns the door about the hinge line', () => {
    const pose = evaluateRig(door(), { t: 2 });
    const d = by(pose, 'door');
    expect(d.value).toBe(90);
    // 90° about +y, right-handed: +x goes to −z.
    close(d.quaternion, [0, S, 0, S]);
    // origin − R·origin = [1, 0, 0] − [0, 0, −1].
    close(d.translation, [1, 0, 1]);
    // A point of the door at the model's origin is 1 m from the hinge: it swings to [1, 0, 1].
    close(rotate(d.quaternion, [0, 0, 0]).map((v, i) => v + d.translation[i]!), [1, 0, 1]);
    // The hinge line itself does not move.
    close(rotate(d.quaternion, [1, 0.7, 0]).map((v, i) => v + d.translation[i]!), [1, 0.7, 0]);
    // A point at [0, 0, 1] ends at [2, 0, 1].
    close(rotate(d.quaternion, [0, 0, 1]).map((v, i) => v + d.translation[i]!), [2, 0, 1]);
  });

  it('halfway, and at rest', () => {
    const half = by(evaluateRig(door(), { t: 1 }), 'door');
    expect(half.value).toBe(45);
    close(half.quaternion, [0, Math.sin(Math.PI / 8), 0, Math.cos(Math.PI / 8)]);
    // [1, 0, 0] − R(45°)·[1, 0, 0] = [1 − cos 45°, 0, sin 45°].
    close(half.translation, [1 - S, 0, S]);
    const shut = by(evaluateRig(door(), { t: 0 }), 'door');
    expect(shut.translation).toEqual([0, 0, 0]);
    expect(shut.quaternion).toEqual([0, 0, 0, 1]);
    expect(by(evaluateRig(door(), { t: 5 }), 'door').value).toBe(45);
    expect(by(evaluateRig(door(), { t: -3 }), 'door').value).toBe(0);
    expect(by(evaluateRig(door(), { t: 99 }), 'door').value).toBe(0);
  });

  it('carries the handle with the door', () => {
    const pose = evaluateRig(door(), { t: 2 });
    const h = by(pose, 'handle');
    expect(h.part).toEqual(['Door', 'Handle']);
    expect(h.value).toBe(-30);
    // On its own: −30° about +z through [0.1, 1, 0].
    close(h.quaternion, [0, 0, -Math.sin(Math.PI / 12), Math.cos(Math.PI / 12)]);
    const c = Math.cos(Math.PI / 6);
    const s = -Math.sin(Math.PI / 6);
    // R·o = [0.1c − 1s, 0.1s + 1c, 0].
    close(h.translation, [0.1 - (0.1 * c - s), 1 - (0.1 * s + c), 0]);
    // With the door: the handle's pivot [0.1, 1, 0] stays on the handle and swings with the door to [1, 1, 0.9].
    const moved = rotate(h.total.quaternion, [0.1, 1, 0]).map((v, i) => v + h.total.translation[i]!);
    close(moved, [1, 1, 0.9]);
    // A point 0.2 m along the handle from its pivot, [0.3, 1, 0]: first turned down 30° on the door, then swung with it.
    const tip = rotate(h.total.quaternion, [0.3, 1, 0]).map((v, i) => v + h.total.translation[i]!);
    // On the door it is at [0.1 + 0.2 cos 30°, 1 − 0.2 sin 30°, 0]; the door then takes x to 1 + z... about the hinge at x = 1.
    const onDoor = [0.1 + 0.2 * c, 1 + 0.2 * s, 0];
    close(tip, [1, onDoor[1]!, 1 - onDoor[0]!]);
  });

  it('a continuous joint is not stopped, and keeps its angle', () => {
    const fan: Rig = { rig: 1, joints: [{ id: 'fan', part: 'Fan', type: 'continuous', axis: [0, 0, 1], driver: { type: 'signal', signal: 'time', scale: 360 } }] };
    expect(validateRig(fan)).toEqual([]);
    const p = by(evaluateRig(fan, { signals: { time: 2.25 } }), 'fan');
    expect(p.value).toBe(810);
    expect(clampedJoints({ joints: [p] })).toEqual([]);
    // 810° is 90° twice round: the quaternion may differ in sign, the turn does not.
    close(rotate(p.quaternion, [1, 0, 0]), [0, 1, 0], 9);
    close(axisAngle([0, 0, 5], 90), [0, 0, S, S]);
  });
});

describe('drivers', () => {
  it('keys: a line or a step between keys, the nearest key outside, a loop', () => {
    const keys: [number, number][] = [[1, 10], [3, 20], [4, 0]];
    expect([0, 1, 2, 3, 3.5, 4, 9].map((t) => keysValue({ keys }, t))).toEqual([10, 10, 15, 20, 10, 0, 0]);
    expect([0, 1, 2, 2.999, 3, 3.5, 4].map((t) => keysValue({ keys, curve: 'step' }, t))).toEqual([10, 10, 10, 10, 20, 20, 0]);
    expect([0, 2, 5, 7, -3, 10].map((t) => keysValue({ keys, loop: 5 }, t))).toEqual([10, 15, 10, 15, 15, 10]);
    expect(keysValue({ keys: [[2, 7]] }, 100)).toBe(7);
    // Many keys: the right pair is found.
    const many: [number, number][] = Array.from({ length: 1000 }, (_, i) => [i, i * i]);
    expect(keysValue({ keys: many }, 500.5)).toBe((500 * 500 + 501 * 501) / 2);
  });

  it('a signal: scale, then offset, then the driver\'s own range', () => {
    const rig = (driver: Loose): Rig => ({ rig: 1, joints: [{ id: 'a', part: 'A', type: 'prismatic', axis: [1, 0, 0], limits: { min: -10, max: 10 }, driver: driver as never }] });
    const v = (driver: Loose, s: number) => evaluateRig(rig({ type: 'signal', signal: 's', ...driver }), { signals: { s } });
    expect(by(v({}, 3), 'a').value).toBe(3);
    expect(by(v({ scale: 2, offset: 1 }, 3), 'a').value).toBe(7);
    expect(by(v({ scale: -1 }, 3), 'a').value).toBe(-3);
    // The driver's range is not the joint's limit: nothing is reported as clamped.
    const kept = v({ scale: 2, min: 0, max: 5 }, 3);
    expect(by(kept, 'a').value).toBe(5);
    expect(clampedJoints(kept)).toEqual([]);
    expect(by(v({ min: 0 }, -4), 'a').value).toBe(0);
    // The joint's limit is.
    expect(clampedJoints(v({ scale: 10 }, 3))).toEqual([{ id: 'a', wanted: 30, value: 10, limit: 'max' }]);
  });

  it('a path: the part moves along the polyline, by the difference from rest', () => {
    const points: [number, number, number][] = [[0, 0, 0], [0, 2, 0], [3, 2, 0], [3, 2, 4]];
    expect(pathLength(points)).toBe(9);
    expect([-1, 0, 1, 2, 3.5, 5, 7, 9, 12].map((d) => pathPoint(points, d))).toEqual([[0, 0, 0], [0, 0, 0], [0, 1, 0], [0, 2, 0], [1.5, 2, 0], [3, 2, 0], [3, 2, 2], [3, 2, 4], [3, 2, 4]]);
    const rig = (rest: number): Rig => ({ rig: 1, joints: [{ id: 'cab', part: 'Cab', type: 'prismatic', rest, driver: { type: 'path', points, from: { type: 'signal', signal: 'd' } } }] });
    expect(validateRig(rig(0))).toEqual([]);
    const at = (d: number, rest = 0) => by(evaluateRig(rig(rest), { signals: { d } }), 'cab');
    expect(at(3.5).translation).toEqual([1.5, 2, 0]);
    expect(at(3.5).quaternion).toEqual([0, 0, 0, 1]);
    // The model was made with the cab 2 m along: it moves from there.
    expect(at(7, 2).translation).toEqual([3, 0, 2]);
    expect(at(2, 2).translation).toEqual([0, 0, 0]);
    // The ends of the path are limits too.
    expect(at(20).value).toBe(9);
    expect(clampedJoints(evaluateRig(rig(0), { signals: { d: 20 } }))).toEqual([{ id: 'cab', wanted: 20, value: 9, limit: 'max' }]);
    expect(at(-2).value).toBe(0);
    // A value from outside moves along the path as well.
    expect(by(evaluateRig(rig(0), { values: { cab: 1 } }), 'cab').translation).toEqual([0, 1, 0]);
  });
});

describe('evaluateRig is a pure function', () => {
  /** A small generator, so the shuffles are the same every run. */
  const rng = (seed: number) => () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const shuffled = <T,>(list: readonly T[], next: () => number): T[] => {
    const a = [...list];
    for (let i = a.length - 1; i > 0; i--) {
      const k = Math.floor(next() * (i + 1));
      [a[i], a[k]] = [a[k]!, a[i]!];
    }
    return a;
  };
  /** A chain and a branch, with every driver. */
  const crane = (): Rig => ({
    rig: 1,
    joints: [
      { id: 'slew', part: 'Slew', type: 'continuous', axis: [0, 1, 0], driver: { type: 'keys', keys: [[0, 0], [10, 720]], loop: 10 } },
      { id: 'boom', part: 'Boom', parent: 'slew', type: 'revolute', axis: [0, 0, 1], origin: [0, 3, 0], limits: { min: 0, max: 70 }, driver: { type: 'keys', keys: [[0, 0], [3, 80], [7, 20]] } },
      { id: 'jib', part: 'Jib', parent: 'boom', type: 'prismatic', axis: [1, 0, 0], limits: { min: 0, max: 4 }, driver: { type: 'signal', signal: 'reach', scale: 2 } },
      { id: 'hook', part: 'Hook', parent: 'jib', type: 'prismatic', axis: [0, -1, 0], limits: { min: 0, max: 6 }, driver: { type: 'keys', keys: [[0, 0], [5, 6], [9, 1]], curve: 'step' } },
      { id: 'cab', part: 'Cab', parent: 'slew', type: 'fixed' },
      { id: 'trolley', part: 'Trolley', type: 'prismatic', driver: { type: 'path', points: [[0, 0, 0], [5, 0, 0], [5, 0, 5]], from: { type: 'keys', keys: [[0, 0], [8, 10]] } } },
    ],
  });
  const record = (pose: RigPose) => Object.fromEntries(pose.joints.map((j) => [j.id, j]));

  it('the order of the joints in the file changes no joint\'s result', () => {
    const rig = crane();
    expect(validateRig(rig)).toEqual([]);
    const want = record(evaluateRig(rig, { t: 4.2, signals: { reach: 1.3 } }));
    const next = rng(7);
    for (let n = 0; n < 40; n++) {
      const mixed = { rig: 1 as const, joints: shuffled(rig.joints, next) };
      expect(validateRig(mixed)).toEqual([]);
      const pose = evaluateRig(mixed, { t: 4.2, signals: { reach: 1.3 } });
      expect(record(pose)).toEqual(want);
      // A parent is always before what rides on it.
      const seen = new Set<string>();
      for (const j of pose.joints) {
        if (j.parent !== undefined) expect(seen.has(j.parent), `${j.parent} before ${j.id}`).toBe(true);
        seen.add(j.id);
      }
    }
    // Reversed, the file's order would put every child first.
    expect(evaluateRig({ joints: [...rig.joints].reverse() }).joints.map((j) => j.id)).toEqual(['trolley', 'slew', 'cab', 'boom', 'jib', 'hook']);
  });

  it('times asked in any order give the same poses, and nothing given is changed', () => {
    const rig = crane();
    const frozen = JSON.stringify(rig);
    const times = Array.from({ length: 200 }, (_, i) => i * 0.137 - 3);
    const signals = (t: number) => ({ reach: Math.sin(t) + 1 });
    const inOrder = times.map((t) => JSON.stringify(evaluateRig(rig, { t, signals: signals(t) })));
    const next = rng(99);
    for (let round = 0; round < 3; round++) {
      for (const i of shuffled(times.map((_, k) => k), next)) {
        const t = times[i]!;
        expect(JSON.stringify(evaluateRig(rig, { t, signals: signals(t) })), `t = ${t}`).toBe(inOrder[i]);
      }
    }
    expect(JSON.stringify(rig)).toBe(frozen);
    // Two calls share nothing: changing one result leaves the next whole.
    const a = evaluateRig(rig, { t: 1 });
    a.joints[0]!.translation[0] = 99;
    a.joints[0]!.total.translation[1] = 99;
    expect(JSON.stringify(evaluateRig(rig, { t: 1 }))).toBe(inOrder[times.length] ?? JSON.stringify(evaluateRig(rig, { t: 1 })));
    expect(evaluateRig(rig, { t: 1 }).joints[0]!.translation[0]).not.toBe(99);
  });

  it('refuses a time that is not finite, and a rig that was not checked', () => {
    for (const t of [NaN, Infinity, -Infinity, '1' as never]) expect(() => evaluateRig(mast(), { t })).toThrow(RangeError);
    expect(() => evaluateRig(mast(), { t: NaN })).toThrow('evaluateRig: t must be a finite number of seconds, got NaN');
    const ring = { joints: [{ id: 'a', part: 'A', type: 'fixed' as const, parent: 'b' }, { id: 'b', part: 'B', type: 'fixed' as const, parent: 'a' }] };
    expect(() => evaluateRig(ring)).toThrow(/rides on itself through its parents/);
    expect(() => evaluateRig({ joints: [{ id: 'a', part: 'A', type: 'fixed', parent: 'zz' }] })).toThrow(/unknown parent "zz"/);
  });

  it('every quaternion has length 1', () => {
    const rig = crane();
    for (let t = 0; t < 12; t += 0.37) {
      for (const j of evaluateRig(rig, { t, signals: { reach: t / 5 } }).joints) {
        expect(Math.hypot(...j.quaternion)).toBeCloseTo(1, 12);
        expect(Math.hypot(...j.total.quaternion)).toBeCloseTo(1, 12);
      }
    }
  });
});

describe('openflow3d/rig/three', () => {
  const load = async (bytes: Uint8Array) => {
    const { GLTFLoader } = await import('three/examples/jsm/loaders/GLTFLoader.js');
    const gltf: any = await new Promise((ok, fail) => new GLTFLoader().parse(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer, '', ok, fail));
    return gltf.scene as import('three').Object3D;
  };
  /** An invented mast as writeGlb makes it: every part beside the others, none inside another. */
  const mastGlb = () =>
    writeGlb([
      boxMesh('Base', [-0.5, 0, -0.5], [0.5, 0.2, 0.5]),
      boxMesh('OuterMast', [-0.1, 0, -0.1], [0.1, 2.2, 0.1], { translation: [0, 0.2, 0.3] }),
      boxMesh('InnerMast', [-0.08, 0, -0.08], [0.08, 2.2, 0.08], { translation: [0, 0.2, 0.2] }),
      boxMesh('Carriage', [-0.3, 0, -0.05], [0.3, 0.4, 0.05], { translation: [0, 0.3, 0.1] }),
      boxMesh('Forks', [-0.3, 0, 0], [0.3, 0.05, 1], { translation: [0, 0.3, 0] }),
    ]);
  const worldOf = async (o: import('three').Object3D, name: string) => {
    const { Vector3 } = await import('three');
    o.updateMatrixWorld(true);
    const p = o.getObjectByName(name)!.getWorldPosition(new Vector3());
    return [p.x, p.y, p.z];
  };

  it('moves the parts of a model made by writeGlb, and puts them back', async () => {
    const scene = await load(mastGlb());
    expect(partPaths(scene).map((p) => p.join('/'))).toEqual(['Base', 'OuterMast', 'InnerMast', 'Carriage', 'Forks']);
    expect(checkRig(mast(), partPaths(scene))).toEqual([]);
    const before = JSON.stringify(scene.toJSON().object);
    expect(applyRig(scene, evaluateRig(mast(), { signals: { 'lift.height': 3 } }))).toEqual([]);
    close(await worldOf(scene, 'Base'), [0, 0, 0]);
    close(await worldOf(scene, 'OuterMast'), [0, 0.2, 0.3]);
    close(await worldOf(scene, 'InnerMast'), [0, 1.7, 0.2]);
    // The parts are siblings, so the carriage and the forks are carried by the rig.
    close(await worldOf(scene, 'Carriage'), [0, 3.3, 0.1]);
    close(await worldOf(scene, 'Forks'), [0, 3.3, 0]);
    // Each pose starts from the model as it was made: twice is the same as once, and a lower pose comes down.
    applyRig(scene, evaluateRig(mast(), { signals: { 'lift.height': 3 } }));
    close(await worldOf(scene, 'Forks'), [0, 3.3, 0]);
    applyRig(scene, evaluateRig(mast(), { signals: { 'lift.height': 1 } }));
    close(await worldOf(scene, 'Forks'), [0, 1.3, 0]);
    close(await worldOf(scene, 'InnerMast'), [0, 0.7, 0.2]);
    restoreRig(scene);
    scene.updateMatrixWorld(true);
    expect(JSON.stringify(scene.toJSON().object)).toBe(before);
    restoreRig(scene); // nothing to do
  }, 60_000);

  it('gives the same picture whether the model nests its parts or lays them side by side', async () => {
    const { Group, Object3D, Quaternion, Vector3 } = await import('three');
    const part = (name: string, at: [number, number, number]) => {
      const o = new Object3D();
      o.name = name;
      o.position.set(...at);
      return o;
    };
    // The crane of a yard, invented: a slewing column, a boom that luffs on it, a hook that runs along the boom.
    const rig: Rig = {
      rig: 1,
      joints: [
        { id: 'slew', part: 'Column', type: 'continuous', axis: [0, 1, 0], origin: [2, 0, 1], driver: { type: 'signal', signal: 'slew' } },
        { id: 'boom', part: 'Boom', parent: 'slew', type: 'revolute', axis: [0, 0, 1], origin: [2, 4, 1], limits: { min: 0, max: 90 }, driver: { type: 'signal', signal: 'luff' } },
        { id: 'hook', part: 'Hook', parent: 'boom', type: 'prismatic', axis: [1, 0, 0], limits: { min: 0, max: 5 }, driver: { type: 'signal', signal: 'reach' } },
      ],
    };
    // Flat: three siblings under a root that is itself moved, turned and scaled.
    const flat = new Group();
    flat.add(part('Column', [2, 0, 1]), part('Boom', [2, 4, 1]), part('Hook', [3, 4, 1]));
    // Nested: the same places, each part inside the one it rides on; so each joint's axis and origin are in its parent part's coordinates.
    const nested = new Group();
    const column = part('Column', [2, 0, 1]);
    const boom = part('Boom', [0, 4, 0]);
    const hook = part('Hook', [1, 0, 0]);
    nested.add(column);
    column.add(boom);
    boom.add(hook);
    const nestedRig: Rig = { rig: 1, joints: [rig.joints[0]!, { ...rig.joints[1]!, origin: [0, 4, 0] }, rig.joints[2]!] };
    // Mixed: the boom inside the column, the hook beside the column.
    const mixed = new Group();
    const column2 = part('Column', [2, 0, 1]);
    column2.add(part('Boom', [0, 4, 0]));
    mixed.add(column2, part('Hook', [3, 4, 1]));
    const mixedRig: Rig = { rig: 1, joints: [rig.joints[0]!, { ...rig.joints[1]!, origin: [0, 4, 0] }, rig.joints[2]!] };
    for (const root of [flat, nested, mixed]) {
      root.position.set(10, 1, -4);
      root.quaternion.setFromAxisAngle(new Vector3(0, 1, 0), 0.7);
      root.scale.setScalar(2);
    }
    const world = (root: import('three').Object3D, name: string) => {
      root.updateMatrixWorld(true);
      const o = root.getObjectByName(name)!;
      const p = o.getWorldPosition(new Vector3());
      const q = o.getWorldQuaternion(new Quaternion());
      return [p.x, p.y, p.z, ...(q.w < 0 ? [-q.x, -q.y, -q.z, -q.w] : [q.x, q.y, q.z, q.w])];
    };
    for (const signals of [{ slew: 0, luff: 0, reach: 0 }, { slew: 90, luff: 0, reach: 2 }, { slew: 0, luff: 90, reach: 2 }, { slew: 130, luff: 35, reach: 3.5 }, { slew: -400, luff: 200, reach: 9 }]) {
      expect(applyRig(flat, evaluateRig(rig, { signals }))).toEqual([]);
      expect(applyRig(nested, evaluateRig(nestedRig, { signals }))).toEqual([]);
      expect(applyRig(mixed, evaluateRig(mixedRig, { signals }))).toEqual([]);
      for (const name of ['Column', 'Boom', 'Hook']) {
        close(world(nested, name), world(flat, name), 9);
        close(world(mixed, name), world(flat, name), 9);
      }
    }
    // By hand, in the root's own coordinates: slew 90° takes the boom's +x to −z; the hook, 1 m out plus 2 m of reach, is 3 m along −z from the column's axis at height 4.
    applyRig(flat, evaluateRig(rig, { signals: { slew: 90, luff: 0, reach: 2 } }));
    const h = flat.getObjectByName('Hook')!;
    close([h.position.x, h.position.y, h.position.z], [2, 4, -2], 9);
    // Luffed 90° with no slew: +x goes to +y, so the hook is 3 m above the boom's pivot.
    applyRig(flat, evaluateRig(rig, { signals: { slew: 0, luff: 90, reach: 2 } }));
    close([h.position.x, h.position.y, h.position.z], [2, 7, 1], 9);
    // The scale of the parts is untouched.
    expect([h.scale.x, h.scale.y, h.scale.z]).toEqual([1, 1, 1]);
  });

  it('skips a joint whose part is missing or named twice, and says so', async () => {
    const { Group, Object3D } = await import('three');
    const root = new Group();
    for (const [name, x] of [['InnerMast', 0], ['Wheel', 1], ['Wheel', 2]] as const) {
      const o = new Object3D();
      o.name = name;
      o.position.x = x;
      root.add(o);
    }
    const rig: Rig = { rig: 1, joints: [...mast().joints, { id: 'wheel', part: 'Wheel', type: 'continuous', axis: [1, 0, 0], driver: { type: 'constant', value: 90 } }] };
    expect(applyRig(root, evaluateRig(rig, { signals: { 'lift.height': 2 } }))).toEqual(['carriage', 'forks', 'wheel']);
    expect(root.children.map((c) => [c.position.x, c.position.y, c.quaternion.w])).toEqual([[0, 1, 1], [1, 0, 1], [2, 0, 1]]);
    expect(checkRig(rig, partPaths(root)).map((i) => i.joint)).toEqual(['carriage', 'forks', 'wheel']);
    // A part with matrixAutoUpdate off gets its matrix written.
    const still = root.children[0]!;
    restoreRig(root);
    still.matrixAutoUpdate = false;
    still.updateMatrix();
    applyRig(root, evaluateRig(rig, { signals: { 'lift.height': 2 } }));
    expect(still.matrix.elements[13]).toBe(1);
  });
});

describe('a simulated lift drives a rigged part', () => {
  /** A lift between three levels, fed from two floors. */
  function build(seed: number) {
    const sim = new Simulation({ seed });
    const got: Load[] = [];
    const sink = (id: string) => new Sink(sim, { id, onConsume: (l) => got.push(l) });
    const lift = new VerticalLift(sim, { id: 'lift', position: vec3(0, 0, 0), levels: [0.8, 4.0, 8.0] });
    lift.setOutput(0, sim.track({ id: 'out0', path: Path.line(vec3(1, 0.8, 0), vec3(6, 0.8, 0)) }).connect(sink('ground')));
    lift.setOutput(2, sim.track({ id: 'out2', path: Path.line(vec3(1, 8, 0), vec3(6, 8, 0)) }).connect(sink('top')));
    const in1 = sim.track({ id: 'in1', path: Path.line(vec3(-8, 4, 0), vec3(-1, 4, 0)) }).connect(lift.inlet(1));
    const in0 = sim.track({ id: 'in0', path: Path.line(vec3(-8, 0.8, 0), vec3(-1, 0.8, 0)) }).connect(lift.inlet(0));
    new Source(sim, { id: 's1', output: in1, interval: 12, make: (s) => ({ dest: s.rng.next() < 0.5 ? 'ground' : 'top' }) });
    new Source(sim, { id: 's0', output: in0, interval: 18, make: () => ({ dest: 'top' }) });
    return { sim, lift, got };
  }
  /** The model's carriage, made with its floor at the ground level, 0.8 m up; and a lamp that turns with the loads aboard. */
  const rig: Rig = {
    rig: 1,
    joints: [
      { id: 'carriage', part: 'Carriage', type: 'prismatic', axis: [0, 1, 0], rest: 0.8, limits: { min: 0.5, max: 6 }, driver: { type: 'signal', signal: 'lift.height' } },
      { id: 'loads', part: 'Lamp', type: 'revolute', axis: [1, 0, 0], limits: { min: 0, max: 90 }, driver: { type: 'signal', signal: 'lift.loads', scale: 90 } },
    ],
  };

  async function film(seed: number) {
    const { sim, lift, got } = build(seed);
    const frames: { t: number; height: number; y: number; value: number; clamped: string[]; loads: number }[] = [];
    for (let t = 0.5; t <= 240; t += 0.5) {
      await advanceYielding(sim, t);
      const signals = simulationSignals(sim);
      const pose = evaluateRig(rig, { t: sim.time, signals });
      expect(pose.missing).toEqual([]);
      const carriage = by(pose, 'carriage');
      frames.push({ t: sim.time, height: signals['lift.height']!, y: carriage.translation[1], value: carriage.value, clamped: clampedJoints(pose).map((c) => c.id), loads: signals['lift.loads']! });
      // The signal is the engine's own figure, above the lift's base.
      expect(signals['lift.height']).toBe(lift.carriageY(sim.time));
      expect(signals).toMatchObject({ time: sim.time, 'lift.down': 0, 'lift.loads': lift.onCarriage.length });
    }
    return { frames, delivered: got.length };
  }

  it('the part follows the carriage, stops at the rig\'s limit, and the run is the same twice', async () => {
    const a = await film(5);
    const b = await film(5);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    expect(a.delivered).toBeGreaterThan(10);
    const heights = a.frames.map((f) => f.height);
    // The carriage really went between the levels, 0.8 m to 8 m.
    expect(Math.min(...heights)).toBeCloseTo(0.8, 9);
    expect(Math.max(...heights)).toBeCloseTo(8, 9);
    expect(new Set(heights.map((h) => h.toFixed(3))).size).toBeGreaterThan(20);
    for (const f of a.frames) {
      // The part is moved by the height over its rest height, up to the rig's 6 m.
      expect(f.value).toBe(Math.min(6, f.height));
      expect(f.y).toBeCloseTo(f.value - 0.8, 12);
      expect(f.clamped).toEqual(f.height > 6 ? ['carriage'] : []);
    }
    expect(a.frames.some((f) => f.clamped.length)).toBe(true);
    expect(a.frames.some((f) => f.loads > 0)).toBe(true);
    // Another seed is another run.
    expect(JSON.stringify((await film(6)).frames)).not.toBe(JSON.stringify(a.frames));
  }, 120_000);

  it('lists the signals each kind of equipment gives, and knows nothing of anything else', () => {
    const { sim, lift } = build(1);
    expect(Object.keys(equipmentSignals(lift, sim.time))).toEqual(Object.keys(RIG_EQUIPMENT_SIGNALS.lift!));
    expect(equipmentSignals(lift, 0)).toEqual({ height: 0.8, loads: 0, down: 0 });
    for (const other of [null, undefined, 3, {}, { carriage: () => ({ x: 1, y: 2 }) }]) expect(equipmentSignals(other, 0)).toEqual({});
    // A stacker crane is told by its shape.
    expect(equipmentSignals({ energyKind: 'stacker', carriage: (t: number) => ({ x: t, y: 2 }), down: true }, 4)).toEqual({ x: 4, height: 2, down: 1 });
    expect(Object.keys(RIG_EQUIPMENT_SIGNALS)).toEqual(['lift', 'storage-aisle', 'dock', 'palletizer', 'station', 'workstation', 'sorter', 'fleet', 'stacker-crane']);
    const all = simulationSignals(sim);
    expect(Object.keys(all).filter((k) => k.startsWith('lift.'))).toEqual(['lift.height', 'lift.loads', 'lift.down']);
    expect(all.time).toBe(0);
  });
});

describe('the module', () => {
  it('is headless: the main entry loads no package and no three.js', async () => {
    const { build } = await import('esbuild');
    const r = await build({ entryPoints: [here('src/rig/index.ts')], bundle: true, write: false, metafile: true, format: 'esm', platform: 'neutral', logLevel: 'silent' });
    const inputs = Object.keys(r.metafile.inputs);
    expect(inputs.filter((f) => f.includes('node_modules'))).toEqual([]);
    expect(inputs.filter((f) => /src\/(three|react|r3f|standalone|editor|equipment-extra)\//.test(f))).toEqual([]);
    expect(inputs).not.toContain('src/rig/three.ts');
    const text = r.outputFiles[0]!.text;
    for (const word of ['document.', 'window.', 'node:fs', 'Math.random', 'Date.now']) expect(text.includes(word), word).toBe(false);
    // The files that are not about equipment do not load the engine either.
    const light = await build({ entryPoints: ['evaluate', 'validate', 'parts', 'schema'].map((f) => here(`src/rig/${f}.ts`)), bundle: true, write: false, metafile: true, format: 'esm', platform: 'neutral', outdir: 'out', logLevel: 'silent' });
    expect(Object.keys(light.metafile.inputs).filter((f) => f.startsWith('src/core/'))).toEqual(['src/core/keys.ts']);
  }, 60_000);

  it('is in no page script', () => {
    const dir = here('src/standalone');
    const using = readdirSync(dir).filter((f) => /\.tsx?$/.test(f) && /['"]\.\.\/rig\//.test(readFileSync(`${dir}/${f}`, 'utf8')));
    expect(using).toEqual([]);
    // And three.js is only in the three entry.
    const rigDir = here('src/rig');
    const withThree = readdirSync(rigDir).filter((f) => /from 'three/.test(readFileSync(`${rigDir}/${f}`, 'utf8')));
    expect(withThree).toEqual(['three.ts']);
  });
});

describe('the JSON Schema', () => {
  it('is the committed file, and agrees with the validator on names', () => {
    expect(JSON.parse(readFileSync(here('schema/rig-v1.json'), 'utf8'))).toEqual(JSON.parse(JSON.stringify(rigJsonSchema)));
    const s = rigJsonSchema as Loose;
    const joint = s.properties.joints.items;
    expect(Object.keys(s.properties)).toEqual([...RIG_FIELDS]);
    expect(Object.keys(joint.properties)).toEqual([...RIG_JOINT_FIELDS]);
    expect(joint.properties.type.enum).toEqual([...RIG_JOINT_TYPES]);
    expect(joint.properties.driver.oneOf.map((d: Loose) => d.properties.type.const)).toEqual([...RIG_DRIVER_TYPES]);
    expect(s.required).toEqual(['rig', 'joints']);
    expect(joint.required).toEqual(['id', 'part', 'type']);
  });
});
