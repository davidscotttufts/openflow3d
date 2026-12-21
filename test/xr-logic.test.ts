import { describe, expect, it } from 'vitest';
import { Matrix4, Quaternion, Vector3 } from 'three';
import {
  ComfortFade,
  MENU_COLUMNS,
  SnapTurn,
  XRClock,
  XR_SPEEDS,
  faceRig,
  forwardOf,
  headingOf,
  menuButtonAt,
  menuButtonRect,
  menuButtons,
  nextSpeed,
  rayFloor,
  raySegment,
  rideDue,
  rideRig,
  rigOffset,
  rigToScene,
  sceneToRig,
  sceneToTable,
  tableInFront,
  tableToScene,
  tabletopFit,
  teleportRig,
  turnRig,
  wrapAngle,
} from '../src/xr/logic.js';

const close = (a: { x: number; y?: number; z: number }, b: { x: number; y?: number; z: number }, d = 9) => {
  expect(a.x).toBeCloseTo(b.x, d);
  if (a.y !== undefined && b.y !== undefined) expect(a.y).toBeCloseTo(b.y, d);
  expect(a.z).toBeCloseTo(b.z, d);
};

describe('xr rig maths', () => {
  const rig = { x: 3, y: 0.4, z: -7, yaw: 0.9 };

  it('rigToScene and sceneToRig are inverse, and match three.js rotation about +y', () => {
    const p = { x: 0.3, y: 1.6, z: -0.5 };
    const s = rigToScene(rig, p);
    close(sceneToRig(rig, s), p);
    // three.js: rotate about +y by yaw, then translate.
    const m = new Matrix4().compose(new Vector3(rig.x, rig.y, rig.z), new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), rig.yaw), new Vector3(1, 1, 1));
    close(s, new Vector3(p.x, p.y, p.z).applyMatrix4(m));
  });

  it('rigOffset is the inverse of the rig: what getOffsetReferenceSpace needs', () => {
    const o = rigOffset(rig);
    const off = new Matrix4().compose(new Vector3(o.position.x, o.position.y, o.position.z), new Quaternion(o.orientation.x, o.orientation.y, o.orientation.z, o.orientation.w), new Vector3(1, 1, 1));
    // WebXR: pose in the offset space = inverse(offset) × pose in the base space; that must be the rig's transform.
    const head = new Vector3(0.2, 1.7, 0.1);
    close(head.clone().applyMatrix4(off.clone().invert()), rigToScene(rig, head));
    expect(Math.hypot(o.orientation.x, o.orientation.y, o.orientation.z, o.orientation.w)).toBeCloseTo(1, 12);
    expect(o.position.w).toBe(1);
  });

  it('teleport puts the head (not the tracked origin) over the target, feet on the floor', () => {
    const head = { x: 0.4, y: 1.65, z: -0.3 };
    const r = teleportRig(rig, head, { x: 10, z: 20 });
    const h = rigToScene(r, head);
    close(h, { x: 10, y: 1.65, z: 20 });
    expect(r.yaw).toBe(rig.yaw);
    // On a 'local' space (origin at the head), lift raises the floor to eye height.
    expect(teleportRig(rig, head, { x: 0, z: 0 }, 0, 1.6).y).toBe(1.6);
  });

  it('a turn keeps the head where it is and turns by the angle', () => {
    const head = { x: 0.4, y: 1.6, z: -0.3 };
    const r = turnRig(rig, head, Math.PI / 6);
    close(rigToScene(r, head), rigToScene(rig, head));
    expect(wrapAngle(r.yaw - rig.yaw)).toBeCloseTo(Math.PI / 6, 12);
  });

  it('faceRig turns the viewer to face a simulation heading (0: +x, π/2: +z)', () => {
    const head = { x: 0, y: 1.6, z: 0 };
    for (const heading of [0, Math.PI / 2, -2.5, 3]) {
      const r = faceRig({ x: 0, y: 0, z: 0, yaw: 0 }, head, { x: 0, z: -1 }, heading);
      const a = rigToScene(r, { x: 0, y: 0, z: 0 });
      const b = rigToScene(r, { x: 0, y: 0, z: -1 });
      expect(wrapAngle(headingOf({ x: b.x - a.x, z: b.z - a.z }) - heading)).toBeCloseTo(0, 9);
    }
  });

  it('forwardOf reads −z through a quaternion; headingOf follows the simulation sense', () => {
    close(forwardOf({ x: 0, y: 0, z: 0, w: 1 }), { x: 0, z: -1 });
    const q = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), Math.PI / 2);
    const f = forwardOf(q);
    close(f, new Vector3(0, 0, -1).applyQuaternion(q));
    expect(headingOf({ x: 0, z: 1 })).toBeCloseTo(Math.PI / 2, 12);
  });
});

describe('xr rays', () => {
  it('rayFloor: where a downward ray meets the floor, within reach', () => {
    close(rayFloor({ x: 0, y: 1.5, z: 0 }, { x: 0, y: -1, z: -1 })!, { x: 0, y: 0, z: -1.5 });
    expect(rayFloor({ x: 0, y: 1.5, z: 0 }, { x: 0, y: 0.1, z: -1 })).toBeNull();
    expect(rayFloor({ x: 0, y: 1.5, z: 0 }, { x: 0, y: -0.01, z: -1 }, 0, 30)).toBeNull();
    close(rayFloor({ x: 0, y: 3, z: 0 }, { x: 1, y: -1, z: 0 }, 1)!, { x: 2, y: 1, z: 0 });
  });

  it('raySegment: distance from a ray to a person (eye to feet) and how far along', () => {
    const r = raySegment({ x: 0, y: 1.5, z: 0 }, { x: 0, y: 0, z: -1 }, { x: 0.2, y: 1.7, z: -4 }, { x: 0.2, y: 0, z: -4 });
    expect(r.distance).toBeCloseTo(0.2, 9);
    expect(r.along).toBeCloseTo(4, 9);
    // Behind the ray's origin: the distance to the origin.
    const b = raySegment({ x: 0, y: 1.5, z: 0 }, { x: 0, y: 0, z: -1 }, { x: 0, y: 1.5, z: 3 }, { x: 0, y: 0, z: 3 });
    expect(b.distance).toBeCloseTo(3, 9);
    expect(b.along).toBe(0);
    // Above the eye: clamped to the segment's end.
    expect(raySegment({ x: 0, y: 5, z: 0 }, { x: 0, y: 0, z: -1 }, { x: 0, y: 1.7, z: -2 }, { x: 0, y: 0, z: -2 }).distance).toBeCloseTo(3.3, 9);
  });
});

describe('xr table', () => {
  const bounds = { min: { x: -10, y: 0, z: 4 }, max: { x: 30, y: 6, z: 24 } };

  it('fits the larger side into the table size, the layout centre at the table point', () => {
    const at = { x: 1, y: 0.8, z: -2 };
    const p = tabletopFit(bounds, at, 1.2, 0.7);
    expect(p.scale).toBeCloseTo(1.2 / 40, 12);
    close(tableToScene(p, { x: 10, y: 0, z: 14 }), at);
    const corner = tableToScene(p, { x: 30, y: 0, z: 24 });
    expect(Math.hypot(corner.x - at.x, corner.z - at.z)).toBeCloseTo(Math.hypot(20, 10) * p.scale, 9);
    close(sceneToTable(p, tableToScene(p, { x: 3, y: 2, z: 5 })), { x: 3, y: 2, z: 5 });
  });

  it('in front of the viewer, below the eyes, the site facing them', () => {
    const t = tableInFront({ x: 2, y: 1.6, z: 0 }, { x: 0, z: -2 }, 0.9, 0.55);
    close(t.at, { x: 2, y: 1.05, z: -0.9 });
    // The site's +z side turns towards the viewer (+z from the table).
    const p = { scale: 1, position: { x: 0, y: 0, z: 0 }, yaw: t.yaw };
    close(tableToScene(p, { x: 0, y: 0, z: 1 }), { x: 0, y: 0, z: 1 });
    expect(tableInFront({ x: 0, y: 0.5, z: 0 }, { x: 0, z: 0 }).at.y).toBe(0.3);
  });
});

describe('xr snap turn and fade', () => {
  it('one turn per push, none again until the stick comes back', () => {
    const s = new SnapTurn();
    expect(s.update(0.5)).toBe(0);
    expect(s.update(0.8)).toBe(1);
    expect(s.update(0.95)).toBe(0);
    expect(s.update(0.5)).toBe(0);
    expect(s.update(0.9)).toBe(0); // not back inside release yet
    expect(s.update(0.1)).toBe(0);
    expect(s.update(-0.9)).toBe(-1);
    expect(s.update(Number.NaN)).toBe(0);
  });

  it('a cut fades out, moves at black, fades in; duration 0 moves at once', () => {
    const f = new ComfortFade(0.2);
    let moved = 0;
    f.begin(10, () => moved++);
    expect(f.busy).toBe(true);
    expect(f.update(10.1)).toBeCloseTo(0.5, 6);
    expect(moved).toBe(0);
    expect(f.update(10.2)).toBeCloseTo(1, 6);
    expect(moved).toBe(1);
    expect(f.update(10.3)).toBeCloseTo(0.5, 6);
    expect(f.update(10.45)).toBe(0);
    expect(f.busy).toBe(false);
    expect(moved).toBe(1);
    const cut = new ComfortFade(0);
    cut.begin(0, () => moved++);
    expect(moved).toBe(2);
    expect(cut.update(0)).toBe(0);
    // A second cut during a fade does the first move first.
    f.begin(20, () => moved++);
    f.begin(20.05, () => (moved += 10));
    expect(moved).toBe(3);
    f.flush();
    expect(moved).toBe(13);
  });
});

describe('xr clock: the view frame loop rule', () => {
  const sim = { time: 100, dt: 0.05 };

  it('adds real time × speed, at most 0.1 s of real time a frame', () => {
    const c = new XRClock();
    c.playing = true;
    c.start(1000, 100);
    expect(c.target(1016, sim, 10, 5000)).toBeCloseTo(100.16, 9);
    // A long pause (headset off) counts as 0.1 s.
    expect(c.target(5016, sim, 10, 5000)).toBeCloseTo(101.16, 9);
  });

  it('paused, the time stays; at most maxSteps steps a frame; a backlog is dropped', () => {
    const c = new XRClock();
    c.start(0, 100);
    expect(c.target(50, sim, 10, 5000)).toBe(100);
    c.playing = true;
    expect(c.target(100, sim, 1000, 4)).toBeCloseTo(100 + 4 * 0.05, 9);
    // The simulation only got as far as 100.2: the rest is dropped, not carried.
    c.settle({ time: 100.2, dt: 0.05 });
    expect(c.target(116, { time: 100.2, dt: 0.05 }, 1, 5000)).toBeCloseTo(100.216, 9);
  });

  it('speeds step as the view keyboard does', () => {
    expect(XR_SPEEDS).toEqual([1, 2, 5, 10, 20, 50, 100, 200, 500]);
    expect(nextSpeed(1, 1)).toBe(2);
    expect(nextSpeed(3, 1)).toBe(5);
    expect(nextSpeed(3, -1)).toBe(2);
    expect(nextSpeed(500, 1)).toBe(500);
    expect(nextSpeed(800, 1)).toBe(800);
    expect(nextSpeed(1, -1)).toBe(1);
    expect(nextSpeed(0.5, -1)).toBe(0.5);
  });
});

describe('xr riding along', () => {
  const head = { x: 0.3, y: 1.5, z: 0.2 };

  it("steps only after stepDistance; smooth every frame; turns over 45° count with 'turns'", () => {
    const a = { x: 0, y: 0, z: 0, heading: 0 };
    expect(rideDue('steps', null, a, 3, false)).toBe(true);
    expect(rideDue('steps', a, { ...a, x: 2.9 }, 3, false)).toBe(false);
    expect(rideDue('steps', a, { ...a, x: 3 }, 3, false)).toBe(true);
    expect(rideDue('smooth', a, { ...a, x: 0.01 }, 3, false)).toBe(true);
    expect(rideDue('steps', a, { ...a, heading: 1 }, 3, false)).toBe(false);
    expect(rideDue('steps', a, { ...a, heading: 1 }, 3, true)).toBe(true);
  });

  it('puts the head at the eye; with turns the view turns with the rider', () => {
    const rig = { x: 1, y: 0, z: 2, yaw: 0.3 };
    const eye = { x: 8, y: 2.2, z: -3, heading: 1 };
    const r = rideRig(rig, head, eye, 0.5, false);
    close(rigToScene(r, head), eye);
    expect(r.yaw).toBe(rig.yaw);
    const t = rideRig(rig, head, eye, 0.5, true);
    close(rigToScene(t, head), eye);
    expect(wrapAngle(t.yaw - rig.yaw)).toBeCloseTo(-0.5, 12);
  });
});

describe('xr menu', () => {
  const state = { playing: false, speed: 1, scale: 'life' as const, canRide: false, riding: false, ar: false };

  it('buttons follow the state', () => {
    const b = menuButtons(state);
    expect(b.map((x) => x.action)).toEqual(['play', 'ride', 'slower', 'faster', 'turnLeft', 'turnRight', 'tabletop', 'exit']);
    expect(b.find((x) => x.action === 'ride')!.enabled).toBe(false);
    expect(b.find((x) => x.action === 'slower')!.enabled).toBe(false);
    const p = menuButtons({ ...state, playing: true, canRide: true, speed: 500, scale: 'table' });
    expect(p[0]!.action).toBe('pause');
    // At table scale there is no riding, turning or teleporting.
    expect(p.find((x) => x.action === 'ride')!.enabled).toBe(false);
    expect(p.find((x) => x.action === 'turnLeft')!.enabled).toBe(false);
    expect(p.find((x) => x.action === 'faster')!.enabled).toBe(false);
    expect(p.find((x) => x.action === 'lifeSize')!.enabled).toBe(true);
    expect(menuButtons({ ...state, ar: true, scale: 'table' }).find((x) => x.action === 'lifeSize')!.enabled).toBe(false);
    expect(menuButtons({ ...state, riding: true })[1]).toEqual({ action: 'stopRide', enabled: true });
  });

  it('a point on the panel finds the button drawn there', () => {
    const n = 8;
    for (let i = 0; i < n; i++) {
      const r = menuButtonRect(i, n);
      // Rect is top-left origin; menuButtonAt takes v from the bottom (texture coordinates).
      expect(menuButtonAt(r.x + r.w / 2, 1 - (r.y + r.h / 2), n)).toBe(i);
    }
    expect(MENU_COLUMNS).toBe(2);
    expect(menuButtonAt(0.5, 0.95, n)).toBeNull(); // the title
    expect(menuButtonAt(1.2, 0.5, n)).toBeNull();
    expect(menuButtonAt(0.75, 0.01, 7)).toBeNull(); // no 8th button
  });
});
