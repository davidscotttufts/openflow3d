// openflow3d/kinematics/three: an arm from its file drawn as plain links, posed
// by a trajectory at a time, the same picture for the same time.
import { readFileSync } from 'node:fs';
import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { loadArm, moveJoints } from '../src/kinematics/index.js';
import { armLinks } from '../src/kinematics/three.js';

const file = JSON.parse(readFileSync(new URL('../examples/kinematics/generic-arm.json', import.meta.url), 'utf8'));
const world = (o: { getWorldPosition(v: Vector3): Vector3 }) => o.getWorldPosition(new Vector3()).toArray().map((v) => +v.toFixed(9) + 0);

describe('openflow3d/kinematics/three', () => {
  it('draws the arm of a file: a ball at each point of the arm, a link between each two, z up turned to y up', () => {
    const arm = loadArm(file);
    const v = armLinks(file);
    const pts = arm.points(arm.rest);
    const balls = v.object.children.filter((c) => c.name === 'base' || c.name === 'tool' || c.name.startsWith('joint:'));
    const links = v.object.children.filter((c) => c.name.startsWith('link:'));
    expect(balls.length).toBe(pts.length);
    expect(links.length).toBe(pts.length - 1);
    v.object.updateMatrixWorld(true);
    // The arm's (x, y, z) is three's (x, z, −y).
    const tip = pts.at(-1)!;
    expect(world(v.object.getObjectByName('tool')!)).toEqual([tip[0], tip[2], -tip[1]].map((x) => +x.toFixed(9) + 0));
    v.dispose();
  });

  it('poses by a trajectory at a time: the same time is the same pose, however often and in whatever order it is drawn', () => {
    const arm = loadArm(file);
    const motion = moveJoints(arm, arm.rest, [0.6, -0.3, 0.4, 0.2, 0.5, -0.4]);
    const v = armLinks(arm);
    const snap = () => (v.object.updateMatrixWorld(true), v.object.children.map((c) => [...c.matrixWorld.elements]));
    const t = motion.duration / 2;
    v.poseAt(motion, t);
    const once = snap();
    const tipThen = world(v.object.getObjectByName('tool')!);
    v.poseAt(motion, t).poseAt(motion, t).poseAt(motion, t);
    expect(snap()).toEqual(once);
    v.poseAt(motion, 0).poseAt(motion, motion.duration).poseAt(motion, t);
    expect(snap()).toEqual(once);
    // And it moved: the tool is somewhere else at the end.
    v.poseAt(motion, motion.duration);
    expect(world(v.object.getObjectByName('tool')!)).not.toEqual(tipThen);
    expect(() => v.poseAt(motion, Number.NaN)).toThrow(/finite time/);
    expect(() => v.setJoints([0, 0])).toThrow(/6 finite joint angles/);
    expect(() => armLinks({ arm: 2 })).toThrow(/arm file is not valid/);
    expect(() => armLinks(arm, { radius: 0 })).toThrow(/radius/);
  });
});
