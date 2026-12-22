import { describe, expect, it } from 'vitest';
import { type Load, Rng, Simulation, Sink, Source, Workstation, buildScenario, vec3 } from '../src/core/index.js';
import {
  type ArmPose,
  KinematicArm,
  type KinematicArmOptions,
  KinematicsError,
  Profile,
  armJsonSchema,
  armPickTime,
  armToFile,
  cycleTime,
  dwell,
  joinMotions,
  loadArm,
  motionAt,
  moveJoints,
  moveLinear,
  moveTo,
  pickAndPlace,
  rotationFromRpy,
  taskTimes,
  timesAsDist,
  toolDown,
  trajectoryCsv,
  validateArmFile,
} from '../src/kinematics/index.js';

const { readFileSync } = await ((m: string) => import(m) as Promise<any>)('node:fs');
const read = (f: string) => JSON.parse(readFileSync(new URL(`../${f}`, import.meta.url), 'utf8'));
const D = Math.PI / 180;
const exampleFile = read('examples/kinematics/generic-arm.json');
const arm = loadArm(exampleFile);

/** A second invented arm that uses every part of the closed form: sideways offset, negative a2, joint offsets, a tool turned and offset. */
const oddArm = new KinematicArm({
  name: 'odd',
  geometry: { kind: 'spherical-wrist', a1: 0.2, a2: -0.08, b: 0.12, c1: 0.5, c2: 0.7, c3: 0.75, c4: 0.09, offsets: [0.1, -0.2, 0.3, 0, 0.15, -0.4] },
  joints: [
    { min: -3, max: 3, velocity: 2, acceleration: 8, jerk: 60 },
    { min: -2, max: 2.5, velocity: 2, acceleration: 8, jerk: 60 },
    { min: -2.5, max: 3, velocity: 2.5, acceleration: 9, jerk: 60 },
    { min: -3.1, max: 3.1, velocity: 5, acceleration: 20, jerk: 150 },
    { min: -2.2, max: 2.2, velocity: 5, acceleration: 20, jerk: 150 },
    { min: -6.2, max: 6.2, velocity: 7, acceleration: 30, jerk: 200 },
  ],
  tool: { position: [0.02, -0.01, 0.15], rotation: rotationFromRpy(0.1, -0.2, 0.3) },
});

/** A Denavit–Hartenberg arm (numerical inverse kinematics), not a spherical wrist: the last link has a sideways offset. */
const dhArm = new KinematicArm({
  name: 'dh',
  geometry: {
    kind: 'dh',
    links: [
      { a: 0.15, alpha: -Math.PI / 2, d: 0.45 },
      { a: 0.6, alpha: 0, d: 0, offset: -Math.PI / 2 },
      { a: 0.1, alpha: -Math.PI / 2, d: 0 },
      { a: 0, alpha: Math.PI / 2, d: 0.64 },
      { a: 0.03, alpha: -Math.PI / 2, d: 0.02 },
      { a: 0, alpha: 0, d: 0.1 },
    ],
  },
  joints: arm.joints.map((j) => ({ ...j })),
});

function poseDiff(a: ArmPose, b: ArmPose): { dp: number; dr: number } {
  const dp = Math.hypot(a.position[0] - b.position[0], a.position[1] - b.position[1], a.position[2] - b.position[2]);
  let dr = 0;
  for (let i = 0; i < 9; i++) dr = Math.max(dr, Math.abs(a.rotation[i]! - b.rotation[i]!));
  return { dp, dr };
}

function randomJoints(a: KinematicArm, rng: Rng, margin = 0.02): number[] {
  return a.joints.map((j) => j.min + margin + rng.next() * (j.max - j.min - 2 * margin));
}

describe('forward and inverse kinematics', () => {
  it.each([
    ['the example arm', arm],
    ['an arm with offsets, a sideways offset and a turned tool', oddArm],
  ])('every closed-form solution maps back to the pose, over many random reachable poses: %s', (_, a) => {
    const rng = new Rng(7);
    let total = 0;
    for (let n = 0; n < 400; n++) {
      const q = randomJoints(a, rng);
      const pose = a.forward(q);
      const sols = a.solutions(pose, { near: q });
      expect(sols.length).toBeGreaterThan(0);
      // The pose's own joints are one of the solutions, and the nearest.
      expect(Math.max(...sols[0]!.map((x, i) => Math.abs(x - q[i]!)))).toBeLessThan(1e-6);
      for (const s of sols) {
        const { dp, dr } = poseDiff(a.forward(s), pose);
        expect(dp).toBeLessThan(1e-6);
        expect(dr).toBeLessThan(1e-6);
        expect(a.withinLimits(s)).toBe(true);
      }
      total += sols.length;
    }
    // Several configurations per pose on average (shoulder, elbow, wrist, whole turns of joint 6).
    expect(total / 400).toBeGreaterThan(2);
  });

  it('finds up to 8 configurations for a pose when the limits allow them', () => {
    const wide = new KinematicArm({ ...(armToOptions(arm) as KinematicArmOptions), joints: arm.joints.map(() => ({ min: -Math.PI, max: Math.PI, velocity: 1, acceleration: 1 })) });
    // The wrist centre close to the base, so the arm can also reach it leaning back over its shoulder.
    const pose = wide.forward([0.3, -0.2, 1.9, 0.5, 0.8, -0.3]);
    const sols = wide.solutions(pose);
    const distinct = new Set(sols.map((s) => s.map((x) => Math.round((((x % (2 * Math.PI)) + 3 * Math.PI) % (2 * Math.PI)) * 1e5)).join(',')));
    expect(distinct.size).toBe(8);
    for (const s of sols) expect(poseDiff(wide.forward(s), pose).dp).toBeLessThan(1e-6);
  });

  it('chooses the solution nearest the current joints', () => {
    const q = [0.4, 0.3, 1.4, 0.6, 0.9, -0.5];
    const pose = arm.forward(q);
    expect(Math.max(...arm.inverse(pose, { near: q }).map((x, i) => Math.abs(x - q[i]!)))).toBeLessThan(1e-9);
    // Joint 6 can also be a whole turn away; near that, the other is chosen.
    const far = [...q];
    far[5] = q[5]! + 2 * Math.PI;
    expect(arm.inverse(pose, { near: far })[5]).toBeCloseTo(far[5]!, 9);
  });

  it('handles a straight wrist (joint 5 at 0) by keeping joint 4 where it is', () => {
    const q = [0.2, 0.3, 1.1, 0.7, 0, -0.2];
    const pose = arm.forward(q);
    const s = arm.inverse(pose, { near: q });
    expect(poseDiff(arm.forward(s), pose).dp).toBeLessThan(1e-9);
    expect(s[3]).toBeCloseTo(0.7, 9);
  });

  it('a Denavit–Hartenberg arm solves numerically back to the pose', () => {
    const rng = new Rng(3);
    for (let n = 0; n < 40; n++) {
      const q = randomJoints(dhArm, rng, 0.3);
      const pose = dhArm.forward(q);
      const near = q.map((x) => x + (rng.next() - 0.5) * 0.4);
      const s = dhArm.inverse(pose, { near });
      const { dp, dr } = poseDiff(dhArm.forward(s), pose);
      expect(dp).toBeLessThan(1e-6);
      expect(dr).toBeLessThan(1e-6);
      expect(dhArm.withinLimits(s)).toBe(true);
    }
  });

  it('reports an unreachable target with a clear error', () => {
    const far = toolDown([3, 0, 0.5]);
    expect(arm.solutions(far)).toEqual([]);
    const e = catchErr(() => arm.inverse(far));
    expect(e).toBeInstanceOf(KinematicsError);
    expect(e.reason).toBe('out-of-reach');
    expect(e.message).toMatch(/out of reach/);
    expect(e.message).toMatch(/\[3, 0, 0\.5\]/);
  });

  it('reports a target reachable only outside the joint limits', () => {
    const narrow = new KinematicArm({ ...(armToOptions(arm) as KinematicArmOptions), joints: arm.joints.map((j, i) => (i === 0 ? { ...j, min: -0.1, max: 0.1 } : { ...j })) });
    const side = toolDown([0, 0.8, 0.3]);
    expect(arm.solutions(side).length).toBeGreaterThan(0);
    const e = catchErr(() => narrow.inverse(side));
    expect(e.reason).toBe('joint-limits');
    expect(e.message).toMatch(/joint 1/);
  });

  it('a DH arm that cannot reach says the solver did not converge', () => {
    const e = catchErr(() => dhArm.inverse(toolDown([4, 0, 0])));
    expect(e.reason).toBe('no-convergence');
  });
});

/** The options a KinematicArm was built from (enough to rebuild it). */
function armToOptions(a: KinematicArm): KinematicArmOptions {
  return { name: a.name, geometry: a.geometry, joints: a.joints.map((j) => ({ ...j })), tool: a.tool, home: [...a.home] };
}

function catchErr(f: () => unknown): KinematicsError {
  try {
    f();
  } catch (e) {
    return e as KinematicsError;
  }
  throw new Error('expected an error');
}

describe('motion profiles', () => {
  const lim = { velocity: 2, acceleration: 4 };
  it('trapezoid times match the closed form, short moves (no top speed) included', () => {
    // Full speed is reached beyond V²/A = 1.
    for (const d of [0, 0.01, 0.2, 0.99, 1, 1.5, 3, 10]) {
      const expected = d === 0 ? 0 : d >= 1 ? d / 2 + 2 / 4 : 2 * Math.sqrt(d / 4);
      const p = Profile.make('trapezoid', d, lim);
      expect(p.duration).toBeCloseTo(expected, 12);
      expect(p.at(p.duration).p).toBe(d);
      expect(p.at(p.duration - 1e-9).p).toBeCloseTo(d, 6);
      expect(p.peakVelocity).toBeCloseTo(d >= 1 ? 2 : Math.sqrt(d * 4), 12);
      for (let t = 0; t <= p.duration; t += p.duration / 200 || 1) {
        const s = p.at(t);
        expect(Math.abs(s.v)).toBeLessThanOrEqual(2 + 1e-9);
        expect(Math.abs(s.a)).toBeLessThanOrEqual(4 + 1e-9);
      }
    }
  });

  it('a stretched trapezoid takes exactly the given time and still ends at the distance', () => {
    const p = Profile.make('trapezoid', 1.5, lim, 4);
    expect(p.duration).toBe(4);
    expect(p.at(4 - 1e-9).p).toBeCloseTo(1.5, 6);
    expect(p.peakVelocity).toBeLessThan(2);
    expect(() => Profile.make('trapezoid', 1.5, lim, 0.5)).toThrow(/shorter than the shortest/);
  });

  it('S-curve times match the closed form', () => {
    const l = { velocity: 1, acceleration: 2, jerk: 10 };
    // Long: ta = V/A + A/J = 0.7, T = ta + D/V.
    expect(Profile.minTime('s-curve', 2, l)).toBeCloseTo(2.7, 12);
    // Very short: pure jerk phases, T = 4 ∛(D / 2J).
    expect(Profile.minTime('s-curve', 0.01, l)).toBeCloseTo(4 * Math.cbrt(0.01 / 20), 12);
    for (const d of [0.01, 0.3, 2]) {
      const p = Profile.make('s-curve', d, l);
      expect(p.at(p.duration - 1e-9).p).toBeCloseTo(d, 6);
      let prevA = 0;
      const n = 400;
      for (let k = 1; k <= n; k++) {
        const s = p.at((k * p.duration) / n);
        expect(s.v).toBeLessThanOrEqual(1 + 1e-9);
        expect(Math.abs(s.a)).toBeLessThanOrEqual(2 + 1e-9);
        // Acceleration changes no faster than the jerk limit.
        expect(Math.abs(s.a - prevA)).toBeLessThanOrEqual((10 * p.duration) / n + 1e-9);
        prevA = s.a;
      }
    }
    // An S-curve takes longer than the trapezoid with the same speed and acceleration.
    expect(Profile.minTime('s-curve', 2, l)).toBeGreaterThan(Profile.minTime('trapezoid', 2, l));
  });
});

describe('point-to-point joint moves', () => {
  const from = [0, 0, 1.5, 0, 1.5, 0];
  it('the slowest joint sets the time; every joint starts and stops together', () => {
    const to = [1, 0.2, 1.3, 2, 1.0, 1];
    const m = moveJoints(arm, from, to);
    const own = to.map((x, i) => Profile.minTime('trapezoid', Math.abs(x - from[i]!), arm.joints[i]!));
    expect(m.duration).toBeCloseTo(Math.max(...own), 12);
    // Joint 1 is the slowest here (1 rad at 150°/s); the others are stretched, so none arrives early.
    expect(own.indexOf(Math.max(...own))).toBe(0);
    const just = motionAt(m, m.duration * 0.98);
    for (let i = 0; i < 6; i++) if (to[i] !== from[i]) expect(Math.abs(just[i]! - to[i]!)).toBeGreaterThan(1e-6);
    expect(m.end).toEqual(to);
    expect(m.samples.at(-1)!.q).toEqual(to);
    // Making a fast joint go further (still not the slowest) leaves the time alone; the slowest going further adds time.
    expect(moveJoints(arm, from, [1, 0.2, 1.3, 2.1, 1.0, 1]).duration).toBeCloseTo(m.duration, 12);
    expect(moveJoints(arm, from, [1.2, 0.2, 1.3, 2, 1.0, 1]).duration).toBeGreaterThan(m.duration + 0.05);
  });

  it('a single-joint move takes the closed-form trapezoid time', () => {
    const j = arm.joints[0]!;
    for (const d of [0.05, 0.5, 2]) {
      const to = [...from];
      to[0] = d;
      const exp = d >= (j.velocity * j.velocity) / j.acceleration ? d / j.velocity + j.velocity / j.acceleration : 2 * Math.sqrt(d / j.acceleration);
      expect(moveJoints(arm, from, to).duration).toBeCloseTo(exp, 12);
    }
  });

  it('samples keep every joint inside its position, speed and acceleration limits', () => {
    for (const profile of ['trapezoid', 's-curve'] as const) {
      const m = moveJoints(arm, from, [-2.5, 1.2, -0.5, 3, -2, 6], { profile, dt: 0.005 });
      checkSamples(m.samples, 1.02);
    }
  });

  it('an S-curve move needs jerk limits', () => {
    expect(() => moveJoints(dhArm, from, from, { profile: 's-curve' })).not.toThrow();
    const noJerk = new KinematicArm({ ...armToOptions(arm), joints: arm.joints.map(({ jerk: _, ...j }) => j) });
    expect(() => moveJoints(noJerk, from, [1, 0, 1.5, 0, 1.5, 0], { profile: 's-curve' })).toThrow(/jerk limit on every joint; joints\[0\]/);
  });

  it('rejects joints outside the limits', () => {
    expect(() => moveJoints(arm, from, [4, 0, 0, 0, 0, 0])).toThrow(/to: joint 1 at 4 rad is outside its limits/);
  });
});

/** Every sample within position limits; speed and acceleration between samples within limits (× slack for sampling). */
function checkSamples(samples: { t: number; q: number[] }[], slack: number) {
  for (const s of samples) expect(arm.withinLimits(s.q)).toBe(true);
  for (let k = 1; k < samples.length; k++) {
    const h = samples[k]!.t - samples[k - 1]!.t;
    for (let i = 0; i < 6; i++) {
      const v = Math.abs(samples[k]!.q[i]! - samples[k - 1]!.q[i]!) / h;
      expect(v).toBeLessThanOrEqual(arm.joints[i]!.velocity * slack);
      if (k > 1) {
        const h0 = samples[k - 1]!.t - samples[k - 2]!.t;
        const a = Math.abs((samples[k]!.q[i]! - samples[k - 1]!.q[i]!) / h - (samples[k - 1]!.q[i]! - samples[k - 2]!.q[i]!) / h0) / ((h + h0) / 2);
        expect(a).toBeLessThanOrEqual(arm.joints[i]!.acceleration * slack);
      }
    }
  }
}

describe('straight-line tool moves', () => {
  const start = (() => {
    try {
      return arm.inverse(toolDown([0.7, -0.3, 0.3]), { near: arm.home });
    } catch {
      return [...arm.home]; // reported by the tests below
    }
  })();
  it('keeps the tool on the line and every joint within its limits', () => {
    const m = moveLinear(arm, start, toolDown([0.7, 0.3, 0.3]), { speed: 1, acceleration: 3 });
    for (const s of m.samples) {
      const p = arm.forward(s.q).position;
      expect(Math.abs(p[0] - 0.7)).toBeLessThan(1e-9);
      expect(Math.abs(p[2] - 0.3)).toBeLessThan(1e-9);
    }
    checkSamples(m.samples, 1 + 1e-9);
    // 0.6 m at 1 m/s and 3 m/s², unless a joint limit makes it slower.
    expect(m.duration).toBeGreaterThanOrEqual(0.6 / 1 + 1 / 3 - 1e-9);
  });

  it('is slowed down when a joint would go too fast', () => {
    const slow = new KinematicArm({ ...armToOptions(arm), joints: arm.joints.map((j, i) => (i === 0 ? { ...j, velocity: 0.2 } : { ...j })) });
    const target = toolDown([0.7, 0.3, 0.3]);
    const fast = moveLinear(arm, start, target, { speed: 1, acceleration: 3 });
    const m = moveLinear(slow, start, target, { speed: 1, acceleration: 3 });
    expect(m.duration).toBeGreaterThan(fast.duration * 1.5);
    for (let k = 1; k < m.samples.length; k++) {
      const v = Math.abs(m.samples[k]!.q[0]! - m.samples[k - 1]!.q[0]!) / (m.samples[k]!.t - m.samples[k - 1]!.t);
      expect(v).toBeLessThanOrEqual(0.2 + 1e-9);
    }
  });

  it('says where a line leaves the reach of the arm', () => {
    const e = catchErr(() => moveLinear(arm, start, toolDown([2.5, -0.3, 0.3])));
    expect(e.reason).toBe('path');
    expect(e.message).toMatch(/leaves the reach of the arm or its joint limits at \d+% of the way/);
  });
});

describe('pick-and-place cycles', () => {
  const pick = [0.75, -0.45, 0.05] as [number, number, number];
  const place = [0.75, 0.45, 0.05] as [number, number, number];
  it('the cycle time is the sum of its phases, which follow one another', () => {
    const m = pickAndPlace(arm, { from: arm.home, pick, place });
    expect(m.phases.map((p) => p.name)).toEqual(['approach', 'descend', 'grip', 'lift', 'move', 'lower', 'release', 'retract']);
    const sum = m.phases.reduce((s, p) => s + p.duration, 0);
    expect(m.duration).toBeCloseTo(sum, 12);
    for (let i = 1; i < m.phases.length; i++) expect(m.phases[i]!.start).toBeCloseTo(m.phases[i - 1]!.start + m.phases[i - 1]!.duration, 12);
    expect(m.phases.find((p) => p.name === 'grip')!.duration).toBe(0.3);
    // The same as its moves one by one.
    const above = (p: number[]) => toolDown([p[0]!, p[1]!, p[2]! + 0.1]);
    const parts = [] as ReturnType<typeof moveTo>[];
    let q: number[] = [...arm.home];
    for (const step of [
      () => moveTo(arm, q, above(pick)),
      () => moveLinear(arm, q, toolDown(pick)),
      () => dwell(q, 0.3),
      () => moveLinear(arm, q, above(pick)),
      () => moveTo(arm, q, above(place)),
      () => moveLinear(arm, q, toolDown(place)),
      () => dwell(q, 0.2),
      () => moveLinear(arm, q, above(place)),
    ]) {
      const p = step();
      parts.push(p);
      q = p.end;
    }
    expect(joinMotions(parts).duration).toBeCloseTo(m.duration, 12);
    // Longer grip, longer cycle by exactly as much.
    expect(pickAndPlace(arm, { from: arm.home, pick, place, gripTime: 1.3 }).duration).toBeCloseTo(m.duration + 1, 12);
    // The tool ends above the place point.
    const end = arm.forward(m.end).position;
    expect(Math.hypot(end[0] - 0.75, end[1] - 0.45, end[2] - 0.15)).toBeLessThan(1e-9);
  });

  it('a farther place point takes longer; an S-curve takes longer than a trapezoid', () => {
    const near = cycleTime(arm, { pick, place }).time;
    expect(cycleTime(arm, { pick, place: [0.2, 0.8, 0.05] }).time).toBeGreaterThan(near);
    expect(cycleTime(arm, { pick, place }, { profile: 's-curve' }).time).toBeGreaterThan(near);
  });

  it('is deterministic: the same inputs give the same trajectory', () => {
    const a = trajectoryCsv(arm, pickAndPlace(arm, { from: arm.home, pick, place }));
    const b = trajectoryCsv(loadArm(exampleFile), pickAndPlace(loadArm(exampleFile), { from: arm.home, pick, place }));
    expect(a).toBe(b);
  });
});

describe('trajectory CSV', () => {
  it('has one row per sample with time, joints, tool position, quaternion, angles and phase', () => {
    const m = pickAndPlace(arm, { from: arm.home, pick: [0.75, -0.45, 0.05], place: [0.75, 0.45, 0.05] });
    const lines = trajectoryCsv(arm, m).trimEnd().split('\n');
    expect(lines[0]).toBe('t_s,q1_deg,q2_deg,q3_deg,q4_deg,q5_deg,q6_deg,x_m,y_m,z_m,qw,qx,qy,qz,roll_deg,pitch_deg,yaw_deg,phase');
    expect(lines).toHaveLength(m.samples.length + 1);
    const last = lines.at(-1)!.split(',');
    expect(Number(last[0])).toBeCloseTo(m.duration, 6);
    expect(last.at(-1)).toBe('retract');
    expect(Number(last[9])).toBeCloseTo(0.15, 6);
    const first = lines[1]!.split(',');
    expect(first.at(-1)).toBe('approach');
    // Joint angles match the samples, in degrees.
    first.slice(1, 7).forEach((x, i) => expect(Number(x)).toBeCloseTo((m.samples[0]!.q[i]! * 180) / Math.PI, 5));
    // Tool pointing down (home has it turned half a turn): a half turn about a level axis, so w = 0 and z = 0.
    expect(Number(first[10])).toBeCloseTo(0, 6);
    expect(Number(first[13])).toBeCloseTo(0, 6);
    expect(Math.hypot(Number(first[11]), Number(first[12]))).toBeCloseTo(1, 6);
    const rad = trajectoryCsv(arm, m, { angles: 'rad', digits: 9 }).split('\n');
    expect(rad[0]).toMatch(/^t_s,q1_rad,.*roll_rad,pitch_rad,yaw_rad,phase$/);
    expect(Number(rad[1]!.split(',')[1])).toBeCloseTo(m.samples[0]!.q[0]!, 9);
    expect(() => trajectoryCsv(arm, m, { angles: 'grad' as 'deg' })).toThrow(/angles must be "deg" or "rad"/);
  });
});

describe('arm file', () => {
  it('the example arm file is valid, invented and marked as assumptions', () => {
    expect(validateArmFile(exampleFile)).toEqual([]);
    expect(exampleFile.assumptions).toMatch(/assumption/);
    expect(arm.name).toBe('Generic 6-axis arm (example)');
    expect(arm.home.map((x) => Math.round(x / D))).toEqual([0, 0, 90, 0, 90, 0]);
  });

  it('schema/arm-v1.json is the schema in the code', () => {
    expect(read('schema/arm-v1.json')).toEqual(JSON.parse(JSON.stringify(armJsonSchema)));
  });

  it('writes back to a file that loads as the same arm', () => {
    const again = loadArm(JSON.parse(JSON.stringify(armToFile(arm))));
    const q = [0.3, 0.2, 1.1, -0.4, 0.7, 0.9];
    expect(poseDiff(again.forward(q), arm.forward(q)).dp).toBeLessThan(1e-12);
    expect(again.joints[2]!.jerk).toBeCloseTo(arm.joints[2]!.jerk!, 12);
    const odd = loadArm(armToFile(oddArm));
    expect(poseDiff(odd.forward(q), oddArm.forward(q)).dr).toBeLessThan(1e-12);
  });

  it('lists every problem with its path', () => {
    const bad = JSON.parse(JSON.stringify(exampleFile));
    bad.arm = 2;
    bad.geometry.c2 = -1;
    bad.joints[1].velocity = 0;
    bad.joints[3].max = -200;
    bad.joints.push(bad.joints[0]);
    bad.colour = 'red';
    const errs = validateArmFile(bad);
    expect(errs).toEqual(expect.arrayContaining([expect.stringMatching(/^arm: must be 1/), expect.stringMatching(/^geometry\.c2: the upper arm/), expect.stringMatching(/^joints: must list 6 joints, got 7/), expect.stringMatching(/^colour: unknown field/)]));
    bad.joints.pop();
    expect(validateArmFile(bad)).toEqual(expect.arrayContaining([expect.stringMatching(/^joints\[1\]\.velocity: must be a number above 0/), expect.stringMatching(/^joints\[3\]: max \(-200\) must be above min/)]));
    expect(() => loadArm(bad)).toThrow(/arm file is not valid:\n {2}colour: unknown field[\s\S]*\n {2}arm: must be 1/);
    // A home pose outside the limits is caught by the arm itself.
    expect(validateArmFile({ ...exampleFile, home: [0, 0, 170, 0, 0, 0] })).toEqual([expect.stringMatching(/home: joint 3 at .* is outside its limits/)]);
    expect(validateArmFile({ ...exampleFile, geometry: { kind: 'scara' } })).toEqual(['geometry.kind: must be "spherical-wrist" or "dh", got "scara"']);
  });

  it('the constructor names bad figures', () => {
    const o = armToOptions(arm);
    expect(() => new KinematicArm({ ...o, joints: o.joints.slice(0, 5) })).toThrow(/joints must list 6 joints/);
    expect(() => new KinematicArm({ ...o, joints: o.joints.map((j, i) => (i === 4 ? { ...j, acceleration: Number.NaN } : j)) })).toThrow(/joints\[4\]\.acceleration must be a number above 0 \(rad\/s²\), got NaN/);
    expect(() => new KinematicArm({ ...o, tool: { rotation: [2, 0, 0, 0, 1, 0, 0, 0, 1] } })).toThrow(/tool\.rotation is not a rotation/);
    expect(() => arm.inverse({ position: [0.5, 0, 0.5], rotation: [1, 0, 0] as never })).toThrow(/target\.rotation must be a rotation matrix of 9 finite numbers/);
    expect(() => arm.forward([0, 0, 0])).toThrow(/forward needs 6 finite joint angles/);
  });
});

describe('robot pick cell task times', () => {
  const pickA = [0.75, -0.45, 0.05] as [number, number, number];
  const pickB = [0.45, -0.7, 0.05] as [number, number, number];
  const place = [0.75, 0.45, 0.05] as [number, number, number];

  it('taskTimes gives each task its cycle time; timesAsDist turns them into a scenario distribution', () => {
    const times = taskTimes(arm, [{ pick: pickA, place }, { pick: pickB, place }, { pick: pickA, place }]);
    expect(times[0]).toBe(times[2]);
    expect(times[0]).toBe(cycleTime(arm, { pick: pickA, place }).time);
    expect(times[1]).not.toBe(times[0]);
    const d = timesAsDist(times);
    expect(d).toEqual({ choice: [...[[Math.round(times[0]! * 1000) / 1000, 2], [Math.round(times[1]! * 1000) / 1000, 1]]].sort((a, b) => a[0]! - b[0]!) });
    expect(timesAsDist([2.5, 2.5])).toBe(2.5);
    expect(() => taskTimes(arm, [{ pick: [3, 0, 0], place }])).toThrow(/tasks\[0\]: .*out of reach/);
  });

  it('a scenario workstation runs with the distribution as its pickTime', () => {
    const times = taskTimes(arm, [{ pick: pickA, place }, { pick: pickB, place }]);
    const spec = {
      version: 1 as const,
      seed: 4,
      nodes: [
        { type: 'source' as const, id: 'orders', output: 'cell.order', interval: 2, load: { kind: 'order' } },
        { type: 'source' as const, id: 'totes', output: 'cell.source', interval: 2, load: { kind: 'tote' } },
        { type: 'workstation' as const, id: 'cell', position: [0, 0.8, 0] as [number, number, number], operator: 'robot' as const, pickTime: timesAsDist(times), orderOutput: 'out', sourceOutput: 'back' },
        { type: 'sink' as const, id: 'out' },
        { type: 'sink' as const, id: 'back' },
      ],
    };
    const run = () => {
      const sim = new Simulation({ seed: 4 });
      buildScenario(sim, spec);
      sim.run(600);
      return sim.metrics.count('cell.picks');
    };
    const n = run();
    expect(n).toBeGreaterThan(100);
    expect(run()).toBe(n);
  });

  it('armPickTime gives a workstation its time per unit from the arm, per pair of loads, deterministically', () => {
    const run = (pickTime: (s: Load, o: Load) => number) => {
      const sim = new Simulation({ seed: 1 });
      const ws = new Workstation(sim, { id: 'ws', position: vec3(), operator: 'robot', pickTime: (s, o) => pickTime(s, o) });
      const done: number[] = [];
      ws.orderOutput = new Sink(sim, { id: 'orders-out', onConsume: () => done.push(sim.time) });
      ws.sourceOutput = new Sink(sim, { id: 'totes-out' });
      new Source(sim, { id: 'orders', output: ws.orderPort, interval: 1, limit: 30, make: () => ({ kind: 'order', data: { need: { A: 1, B: 1 } } }) });
      new Source(sim, { id: 'totes', output: ws.sourcePort, interval: 1, make: (_s, i) => ({ kind: 'tote', data: { sku: i % 2 ? 'A' : 'B' } }) });
      sim.run(900);
      return { done, picks: sim.metrics.count('ws.picks'), busy: ws.busy.busyTime(sim.time) };
    };
    const at = { A: pickA, B: pickB } as Record<string, [number, number, number]>;
    const fromArm = armPickTime(arm, { pick: (s) => at[s.data.sku as string]!, place });
    const [tA, tB] = taskTimes(arm, [{ pick: pickA, place }, { pick: pickB, place }]);
    const byHand = (s: Load) => (s.data.sku === 'A' ? tA! : tB!);
    const a = run(fromArm);
    expect(a.picks).toBe(60);
    expect(a).toEqual(run(byHand));
    expect(a).toEqual(run(armPickTime(arm, { pick: (s) => at[s.data.sku as string]!, place })));
    // A slower arm finishes later.
    const slow = new KinematicArm({ ...armToOptions(arm), joints: arm.joints.map((j) => ({ ...j, velocity: j.velocity / 2 })) });
    expect(run(armPickTime(slow, { pick: (s) => at[s.data.sku as string]!, place })).done.at(-1)!).toBeGreaterThan(a.done.at(-1)!);
    expect(() => armPickTime(arm, { pick: [9, 9, 9, 9] as never, place })).toThrow(/armPickTime: pick must be \[x, y, z\]/);
  });
});
