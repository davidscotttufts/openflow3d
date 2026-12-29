// @vitest-environment jsdom
// openflow3d/xr against a fake WebXR (test/helpers/fake-xr.ts) and three.js's
// real WebXRManager, on a real FlowView. Not tried here: a real headset.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Box3, InstancedMesh, Matrix4, Quaternion, Vector3 } from 'three';
import { Crew, Path, Simulation, Sink, Source, Station, Timeline, vec3 } from '../src/core/index.js';
import { FlowView, defaultStrings } from '../src/three/index.js';
import { type FlowXR, type XROptions, currentXR, defaultXRStrings, enterXR, exitXR, xrSupport } from '../src/xr/index.js';
import { rigToScene } from '../src/xr/logic.js';
import { INTERNAL_KEYS } from '../src/xr/internals.js';
import { FakeInput, FakeXRSystem, installXRGlobals, poseLooking, xrRenderer } from './helpers/fake-xr.js';

function build(sim: Simulation) {
  const sink = new Sink(sim, { id: 'sink' });
  const st = new Station(sim, { id: 'st', position: vec3(5, 0.8, 0), processTime: 3, output: sink });
  const t = sim.track({ id: 't', path: Path.line(vec3(0, 0.8, 0), vec3(5, 0.8, 0)) }).connect(st);
  new Source(sim, { id: 'in', output: t, interval: () => sim.rng.exp(4) });
  new Crew(sim, { id: 'crew', home: vec3(2, 0, -4), size: 1, speed: 1 });
}

const views: FlowView[] = [];
function view(opts: Partial<ConstructorParameters<typeof FlowView>[0]> = {}) {
  const container = document.createElement('div');
  document.body.append(container);
  const sim = new Simulation({ seed: 3 });
  build(sim);
  const renderer = xrRenderer();
  const v = new FlowView({ container, source: sim, renderer, autoplay: false, ...opts });
  views.push(v);
  return { v, renderer, sim };
}

let restore: () => void;
beforeEach(() => {
  restore = installXRGlobals();
});
afterEach(() => {
  for (const v of views.splice(0)) v.dispose();
  document.body.innerHTML = '';
  restore();
  vi.restoreAllMocks();
});

const live = (v: FlowView) => v.renderer.domElement.parentElement!.querySelector('[aria-live]')!.textContent;

/** Enter with a fake system and run the first frame. */
async function enter(v: FlowView, opts: XROptions = {}, sys = new FakeXRSystem(['immersive-vr', 'immersive-ar'])) {
  const xr = await enterXR(v, { xr: sys as never, ...opts });
  const session = sys.session;
  let t = 1000;
  const step = (ms = 16) => session.frame((t += ms));
  step(0);
  return { xr, session, sys, step, now: () => t };
}

/** The rig as a matrix (tracked space → scene). */
const rigM = (xr: FlowXR) => {
  const r = xr.rig;
  return new Matrix4().compose(new Vector3(r.x, r.y, r.z), new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), r.yaw), new Vector3(1, 1, 1));
};

/** Point a controller from a scene point along a scene direction. */
function aim(xr: FlowXR, input: FakeInput, from: { x: number; y: number; z: number }, to: { x: number; y: number; z: number }) {
  const dir = { x: to.x - from.x, y: to.y - from.y, z: to.z - from.z };
  input.pose = rigM(xr).invert().multiply(poseLooking(from, dir));
}

/** The head's place in the scene. */
const headScene = (xr: FlowXR, session: { head: Matrix4 }) => {
  const p = new Vector3().setFromMatrixPosition(session.head);
  return rigToScene(xr.rig, p);
};

/** Every instanced buffer of the load layer, for exact comparison. */
function loadBuffers(v: FlowView): number[][] {
  const out: number[][] = [];
  v.loads.object.traverse((o) => {
    if (o instanceof InstancedMesh) out.push([o.count], Array.from(o.instanceMatrix.array.slice(0, o.count * 16)));
  });
  return out;
}

describe('openflow3d/xr: support and refusals', () => {
  it('FlowView still has every private part the module reads (a rename in view.ts fails here)', () => {
    const { v } = view();
    for (const k of INTERNAL_KEYS) expect(k in v, k).toBe(true);
    expect(typeof (v as unknown as { setPicked: unknown }).setPicked).toBe('function');
  });

  it('says clearly when WebXR is missing, and leaves the view as it was', async () => {
    const { v, renderer } = view();
    vi.stubGlobal('navigator', { ...navigator, xr: undefined });
    await expect(enterXR(v)).rejects.toThrow(/no WebXR \(navigator\.xr is missing\)/);
    expect(live(v)).toBe(defaultXRStrings.noXR);
    expect(renderer.xr.enabled).toBe(false);
    expect(currentXR(v)).toBeNull();
    expect(await xrSupport()).toEqual({ vr: false, ar: false, reason: defaultXRStrings.noXR, code: 'no-webxr' });
    vi.stubGlobal('isSecureContext', false);
    await expect(enterXR(v)).rejects.toThrow(/secure page/);
    vi.unstubAllGlobals();
  });

  it('says when the device cannot start that kind of session', async () => {
    const { v } = view();
    const sys = new FakeXRSystem(['immersive-vr']);
    await expect(enterXR(v, { xr: sys as never, mode: 'ar' })).rejects.toThrow("can't start an immersive AR session");
    expect(await xrSupport(sys as never)).toEqual({ vr: true, ar: false, reason: null, code: null });
    expect(currentXR(v)).toBeNull();
  });

  it('refuses a WebGPU view with a clear message', async () => {
    const { v, renderer } = view();
    (renderer as unknown as { isWebGPURenderer: boolean }).isWebGPURenderer = true;
    await expect(enterXR(v, { xr: new FakeXRSystem() as never })).rejects.toThrow(/WebXR in three\.js needs the WebGL renderer/);
  });

  it('checks its options, naming the problem', async () => {
    const { v } = view();
    const sys = new FakeXRSystem() as never;
    await expect(enterXR(v, { xr: sys, mode: 'xr' as never })).rejects.toThrow("mode must be 'vr' or 'ar'");
    await expect(enterXR(v, { xr: sys, mode: 'ar', scale: 'life' })).rejects.toThrow('in AR the site is always on a table');
    await expect(enterXR(v, { xr: sys, snapAngle: 0 })).rejects.toThrow('snapAngle must be a number from 5 to 180, got 0');
    await expect(enterXR(v, { xr: sys, tableSize: -1 })).rejects.toThrow('tableSize must be a number from 0.2 to 10');
    await expect(enterXR(v, { xr: sys, ride: { motion: 'fly' as never } })).rejects.toThrow("ride.motion must be 'steps' or 'smooth'");
    await expect(enterXR(v, { xr: sys, smoothMove: 'yes' as never })).rejects.toThrow('smoothMove must be true or false');
    await expect(enterXR(v, { xr: {} as never })).rejects.toThrow('xr must be a WebXR system');
    await expect(enterXR(v, { xr: sys, strings: { menu: { jump: 'x' } as never } })).rejects.toThrow('strings.menu.jump is not a menu button');
    await expect(enterXR({} as never)).rejects.toThrow('view must be a FlowView');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { xr } = await enter(v, { snapAngel: 45 } as never);
    expect(warn.mock.calls.flat().join(' ')).toMatch(/snapAngel.*snapAngle/);
    await expect(enterXR(v, { xr: new FakeXRSystem() as never })).rejects.toThrow('already in an XR session');
    await xr.exit();
  });
});

describe('openflow3d/xr: a VR session', () => {
  it('starts immersive-vr on the view’s renderer, floor-level space, and draws only in XR frames', async () => {
    const { v, renderer } = view();
    const { xr, session, step } = await enter(v);
    expect(session.mode).toBe('immersive-vr');
    expect((session.init as { optionalFeatures: string[] }).optionalFeatures).toEqual(['local-floor', 'hand-tracking']);
    expect(renderer.xr.enabled).toBe(true);
    expect(renderer.xr.isPresenting).toBe(true);
    expect(currentXR(v)).toBe(xr);
    expect(live(v)).toBe('Entered VR');
    const before = renderer.draws.length;
    step();
    step();
    expect(renderer.draws.length).toBe(before + 2);
    expect(renderer.draws.slice(-2).every((d) => d.presenting && d.camera === renderer.xr.getCamera())).toBe(true);
    // Something that would draw between frames (a selection from the page) waits for the next XR frame.
    v.select(null);
    expect(renderer.draws.length).toBe(before + 2);
    expect(session.waiting).toBe(1);
    await xr.exit();
  });

  it('stands on the floor at eye height, where the 3D view was looking, clear of equipment', async () => {
    const { v } = view();
    v.setCamera({ x: 2, y: 10, z: 12 }, { x: 2, y: 0, z: 4 });
    const { xr, session } = await enter(v);
    const h = headScene(xr, session);
    expect(h.y).toBeCloseTo(1.6, 9);
    expect(Math.hypot(h.x - 2, h.z - 4)).toBeLessThan(1e-9);
    expect(xr.rig.y).toBe(0);
    // Facing the way the 3D view looked (−z here: from z 12 towards z 4).
    const fwd = new Vector3(0, 0, -1).applyMatrix4(new Matrix4().extractRotation(rigM(xr).multiply(session.head)));
    expect(fwd.z).toBeCloseTo(-1, 6);
    await xr.exit();
  });

  it("without a floor-level space, a 'local' space is lifted to the walk view's eye height", async () => {
    const { v } = view();
    const { xr, session } = await enter(v, {}, new FakeXRSystem(['immersive-vr'], ['local']));
    session.head = new Matrix4(); // a 'local' origin is at the head
    session.frame(2000);
    expect(xr.rig.y).toBeCloseTo(1.6, 9);
    expect(headScene(xr, session).y).toBeCloseTo(1.6, 9);
    await xr.exit();
  });

  it('teleports to the floor point a controller ray points at, with a comfort fade', async () => {
    const { v } = view();
    const { xr, session, step } = await enter(v);
    const hand = new FakeInput('right');
    session.connect(hand);
    // The person has stepped off the tracked origin: the head, not the origin, must land on the target.
    session.head = new Matrix4().makeTranslation(0.4, 1.6, -0.3);
    step();
    const h0 = headScene(xr, session);
    const target = { x: h0.x + 3, y: 0, z: h0.z - 6 };
    aim(xr, hand, { x: h0.x, y: 1.2, z: h0.z }, target);
    step();
    session.select(hand, 0);
    // The move waits for black.
    expect(headScene(xr, session).x).toBeCloseTo(h0.x, 9);
    const black = (xr as unknown as { blackout: unknown }).blackout as { visible: boolean; material: { opacity: number } };
    step(100);
    expect(black.visible).toBe(true);
    expect(black.material.opacity).toBeGreaterThan(0.3);
    step(120);
    const h1 = headScene(xr, session);
    expect(Math.hypot(h1.x - target.x, h1.z - target.z)).toBeLessThan(1e-6);
    expect(h1.y).toBeCloseTo(1.6, 9);
    step(250);
    expect(black.visible).toBe(false);
    await xr.exit();
  });

  it('refuses a teleport into equipment; reduced motion cuts without a fade', async () => {
    const { v } = view({ reducedMotion: true });
    const { xr, session } = await enter(v);
    // The station stands at (5, 0, 0): no room there.
    expect(xr.teleport({ x: 5, z: 0 })).toBe(true); // a free spot within a metre
    const h = headScene(xr, session);
    expect(Math.hypot(h.x - 5, h.z)).toBeGreaterThan(0.2);
    // Moved at once: no fade under reduced motion.
    expect(Math.hypot(h.x - 5, h.z)).toBeLessThan(1.01);
    await xr.exit();
  });

  it('snap turns 30° per push of the thumbstick, about the head', async () => {
    const { v } = view();
    const { xr, session, step } = await enter(v);
    const pad = new FakeInput('right');
    session.connect(pad);
    const yaw = xr.rig.yaw;
    const h = headScene(xr, session);
    pad.gamepad.axes[2] = 0.9;
    step();
    step();
    expect(xr.rig.yaw - yaw).toBeCloseTo(-Math.PI / 6, 9);
    const h1 = headScene(xr, session);
    expect(Math.hypot(h1.x - h.x, h1.z - h.z)).toBeLessThan(1e-9);
    pad.gamepad.axes[2] = 0;
    step();
    pad.gamepad.axes[2] = -0.9;
    step();
    expect(xr.rig.yaw).toBeCloseTo(yaw, 9);
    await xr.exit();
  });

  it('no smooth movement by default; smoothMove with the left stick when asked, never under reduced motion', async () => {
    const { v } = view();
    const a = await enter(v);
    const left = new FakeInput('left');
    a.session.connect(left);
    const h0 = headScene(a.xr, a.session);
    left.gamepad.axes[3] = -1;
    for (let i = 0; i < 10; i++) a.step(50);
    expect(headScene(a.xr, a.session)).toEqual(h0);
    await a.xr.exit();
    const b = await enter(v, { smoothMove: true });
    const l2 = new FakeInput('left');
    b.session.connect(l2);
    const h1 = headScene(b.xr, b.session);
    l2.gamepad.axes[3] = -1;
    for (let i = 0; i < 10; i++) b.step(50);
    const h2 = headScene(b.xr, b.session);
    expect(Math.hypot(h2.x - h1.x, h2.z - h1.z)).toBeCloseTo(1.4 * 0.5, 6);
    await b.xr.exit();
    const { v: rv } = view({ reducedMotion: true });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const c = await enter(rv, { smoothMove: true });
    expect(warn.mock.calls.flat().join(' ')).toMatch(/reduced motion/);
    const l3 = new FakeInput('left');
    c.session.connect(l3);
    const h3 = headScene(c.xr, c.session);
    l3.gamepad.axes[3] = -1;
    for (let i = 0; i < 5; i++) c.step(50);
    expect(headScene(c.xr, c.session)).toEqual(h3);
    await c.xr.exit();
  });

  it('switches between life size and a tabletop model, and back to where you stood', async () => {
    const { v } = view({ reducedMotion: true });
    const { xr, session, step } = await enter(v);
    const floor = v.scene.children.find((c) => c.name === 'floor')!;
    const rig = xr.rig;
    expect(xr.press('tabletop')).toBe(true);
    step();
    expect(xr.scale).toBe('table');
    const p = xr.placement!;
    expect(v.scene.scale.x).toBeCloseTo(p.scale, 12);
    expect(p.scale).toBeLessThan(0.5);
    expect(floor.visible).toBe(false);
    // The table is in front of the head, below the eyes.
    const h = headScene(xr, session);
    expect(p.position.y).toBeCloseTo(h.y - 0.55, 9);
    // The controllers and menu are not scaled with the site.
    const ui = v.scene.getObjectByName('openflow3d-xr')!;
    ui.updateWorldMatrix(true, false);
    expect(new Vector3().setFromMatrixScale(ui.matrixWorld).x).toBeCloseTo(1, 9);
    expect(xr.menuText).toContain('[Life size]');
    expect(xr.menuText).toContain('(Ride along)');
    xr.press('lifeSize');
    step();
    expect(xr.scale).toBe('life');
    expect(v.scene.scale.x).toBe(1);
    expect(floor.visible).toBe(true);
    expect(xr.rig).toEqual(rig);
    await xr.exit();
  });
});

describe('openflow3d/xr: picking and riding along', () => {
  it('a controller ray picks a load (and shows its description), a person, then equipment, as the mouse does', async () => {
    const { v } = view({ reducedMotion: true });
    v.seek(40);
    const { xr, session, step } = await enter(v);
    const hand = new FakeInput('right');
    session.connect(hand);
    const load = [...v.sim.loads].find((l) => l.holder?.id === 't')!;
    expect(load).toBeTruthy();
    const p = v.sim.poseOf(load)!;
    aim(xr, hand, { x: p.x, y: 3, z: p.z + 3 }, { x: p.x, y: p.y + load.height / 2, z: p.z });
    step();
    const picks: unknown[] = [];
    v.on('pick', (x) => picks.push(x));
    session.select(hand, 0);
    expect(v.selected?.id).toBe(load.id);
    expect(xr.inspectorText).toBe((v as unknown as { describe: (l: unknown, s: unknown) => string }).describe(v.selected!, v.sim));
    await Promise.resolve();
    expect(live(v)).toMatch(/^Selected: /);
    step(300);
    // The inspector panel shows it, with the hint.
    const info = (xr as unknown as { info: { lines: string[]; mesh: { visible: boolean } } }).info;
    expect(info.mesh.visible).toBe(true);
    expect(info.lines[0]).toBe(xr.inspectorText!.split('\n')[0]);
    // A person: the crew member at (2, 0, -4).
    aim(xr, hand, { x: 2, y: 1.2, z: 2 }, { x: 2, y: 1.2, z: -4 });
    session.select(hand, 0);
    expect(v.rider?.id).toBe('crew/member/0');
    expect(xr.inspectorText).toBe(v.rider!.label);
    // Equipment: the station's body.
    aim(xr, hand, { x: 5, y: 1, z: 4 }, { x: 5, y: 0.5, z: 0 });
    session.select(hand, 0);
    expect(v.picked).toEqual({ kind: 'equipment', id: 'st', label: 'st' });
    expect(xr.inspectorText).toBe((v as unknown as { describeNode: (n: unknown, s: unknown) => string }).describeNode(v.sim.node('st'), v.sim));
    expect(picks.at(-1)).toEqual({ kind: 'equipment', id: 'st', label: 'st' });
    // Up at nothing: clears, as a click on nothing.
    aim(xr, hand, { x: 0, y: 1.5, z: 20 }, { x: 0, y: 5, z: 30 });
    session.select(hand, 0);
    expect(v.selected).toBeNull();
    expect(xr.inspectorText).toBeNull();
    await xr.exit();
  });

  it('presses menu buttons with the ray; the grip shows and hides the menu', async () => {
    const { v } = view({ reducedMotion: true });
    const { xr, session, step } = await enter(v);
    const hand = new FakeInput('right');
    session.connect(hand);
    expect(xr.menuOpen).toBe(true);
    const menu = (xr as unknown as { menu: { mesh: import('three').Mesh } }).menu.mesh;
    step();
    menu.updateWorldMatrix(true, false);
    // The Play button: top-left of the grid (u 0.25, v just under the header).
    const at = new Vector3(-0.36 / 4, 0.3 / 2 - 0.3 * 0.22 - 0.02, 0).applyMatrix4(menu.matrixWorld);
    const from = new Vector3(0, 0, 0.5).applyMatrix4(menu.matrixWorld);
    aim(xr, hand, from, at);
    step();
    expect(xr.playing).toBe(false);
    session.select(hand, 0);
    expect(xr.playing).toBe(true);
    expect(xr.menuText).toContain('[Pause]');
    session.squeeze(hand);
    expect(xr.menuOpen).toBe(false);
    session.squeeze(hand);
    expect(xr.menuOpen).toBe(true);
    await xr.exit();
  });

  it('rides along with a selected person in steps (comfort), the body hidden from the XR cameras', async () => {
    const { v } = view({ reducedMotion: true });
    const { xr, session, step } = await enter(v);
    v.selectRider('crew/member/0');
    expect(xr.menuText).toContain('[Ride along]');
    expect(xr.press('ride')).toBe(true);
    step();
    const eye = () => {
      const I = v as unknown as { riderIndex: Map<string, { rider: { eye(n: unknown, o: unknown): { x: number; y: number; z: number } | null; object: import('three').Object3D }; node: string }> };
      const e = I.riderIndex.get('crew/member/0')!;
      return { e: e.rider.eye(v.sim.node(e.node), { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 })!, body: e.rider.object };
    };
    const h = headScene(xr, session);
    const { e, body } = eye();
    expect(Math.hypot(h.x - e.x, h.y - e.y, h.z - e.z)).toBeLessThan(1e-6);
    let hidden = false;
    body.traverse((o) => (hidden ||= o.layers.isEnabled(3)));
    expect(hidden).toBe(true);
    expect(xr.ridingAlong).toBe(true);
    await xr.exit();
    let back = true;
    body.traverse((o) => (back &&= o.layers.mask === 1));
    expect(back).toBe(true);
  });

  it("follows a load in 'steps': only after stepDistance metres; stops (feet back on the floor) when asked", async () => {
    const { v } = view({ reducedMotion: true });
    v.seek(40);
    const { xr, session, step } = await enter(v, { ride: { stepDistance: 2 } });
    // The load furthest back on the conveyor: it has the most metres still to go.
    const load = [...v.sim.loads].filter((l) => l.holder?.id === 't').sort((a, b) => v.sim.poseOf(a)!.x - v.sim.poseOf(b)!.x)[0]!;
    v.select(load.id);
    v.speed = 2;
    xr.play();
    xr.ride(true);
    step();
    const at0 = headScene(xr, session);
    const p0 = v.sim.poseOf(load)!;
    expect(at0.x).toBeCloseTo(p0.x - 1.5, 6);
    const jumps: number[] = [];
    let last = at0.x;
    let still = 0;
    for (let i = 0; i < 100 && v.sim.getLoad(load.id)?.holder?.id === 't'; i++) {
      step(100);
      const x = headScene(xr, session).x;
      if (Math.abs(x - last) > 1e-9) {
        jumps.push(x - last);
        last = x;
      } else still++;
    }
    // It moved in jumps of at least stepDistance, and stayed put in between.
    expect(jumps.length).toBeGreaterThanOrEqual(1);
    expect(Math.min(...jumps)).toBeGreaterThanOrEqual(2 - 1e-6);
    expect(still).toBeGreaterThan(jumps.length);
    xr.ride(false);
    step();
    expect(xr.ridingAlong).toBe(false);
    expect(xr.rig.y).toBe(0);
    await xr.exit();
  });
});

describe('openflow3d/xr: the simulation clock', () => {
  it('XR frames show the time the view would, and the same picture as renderAt(t)', async () => {
    const { v } = view();
    v.speed = 5;
    const { xr, step } = await enter(v);
    expect(xr.playing).toBe(false);
    step(500);
    expect(v.time).toBe(0);
    xr.play();
    const times: number[] = [];
    for (let i = 0; i < 30; i++) {
      step(16);
      times.push(v.time);
    }
    // 30 frames of 16 ms at 5×: 2.4 s (to a step).
    expect(v.time).toBeGreaterThan(2.4 - v.sim.dt - 1e-9);
    expect(v.time).toBeLessThan(2.4 + v.sim.dt);
    expect(times.every((t, i) => i === 0 || t >= times[i - 1]!)).toBe(true);
    // A long gap (the headset taken off) counts as 0.1 s, as in the view's own loop.
    const t0 = v.time;
    step(5000);
    expect(v.time - t0).toBeLessThan(0.5 + v.sim.dt);
    const shown = loadBuffers(v);
    const t = v.time;
    await xr.exit();
    const { v: fresh } = view();
    fresh.renderAt(t);
    expect(loadBuffers(fresh)).toEqual(shown);
  });

  it('play, pause and speed from the menu; play() on the view plays in XR instead', async () => {
    const { v } = view();
    const { xr, step } = await enter(v);
    xr.press('faster');
    expect(v.speed).toBe(2);
    xr.press('slower');
    expect(v.speed).toBe(1);
    expect(xr.press('slower')).toBe(false);
    v.play();
    step();
    expect(v.playing).toBe(false);
    expect(xr.playing).toBe(true);
    xr.press('pause');
    const t = v.time;
    step(100);
    expect(v.time).toBe(t);
    expect(() => xr.press('fly' as never)).toThrow('no menu button "fly"');
    await xr.exit();
  });
});

describe('openflow3d/xr: exit and dispose', () => {
  it('exitXR puts the camera, size, view, render step and loop back exactly', async () => {
    const { v, renderer } = view();
    v.setCamera({ x: 7, y: 9, z: 11 }, { x: 1, y: 0, z: 2 });
    v.setView('plan');
    const plan = { p: v.plan.position.clone(), zoom: v.plan.zoom, l: v.plan.left, t: v.plan.top };
    const cam = { p: v.perspective.position.clone(), q: v.perspective.quaternion.clone(), fov: v.perspective.fov, near: v.perspective.near };
    const target = v.controls.target.clone();
    const size = { ...renderer.size };
    const drawn: unknown[] = [];
    v.renderWith((r, s, c) => drawn.push(c));
    const children = v.scene.children.length;
    v.play();
    const { xr, session, step } = await enter(v);
    expect(v.view).toBe('orbit');
    expect(v.playing).toBe(false);
    expect(xr.playing).toBe(true);
    expect(renderer.size.w).toBe(1832);
    step();
    xr.press('tabletop');
    step(500);
    const hand = new FakeInput('left');
    session.connect(hand);
    step();
    await exitXR(v);
    expect(session.ended).toBe(true);
    expect(currentXR(v)).toBeNull();
    expect(v.view).toBe('plan');
    expect(v.perspective.position.toArray()).toEqual(cam.p.toArray());
    expect(v.perspective.quaternion.toArray()).toEqual(cam.q.toArray());
    expect(v.perspective.fov).toBe(cam.fov);
    expect(v.perspective.near).toBe(cam.near);
    expect(v.plan.position.toArray()).toEqual(plan.p.toArray());
    expect([v.plan.zoom, v.plan.left, v.plan.top]).toEqual([plan.zoom, plan.l, plan.t]);
    expect(v.controls.target.toArray()).toEqual(target.toArray());
    expect(renderer.size).toEqual(size);
    expect(renderer.xr.enabled).toBe(false);
    expect(renderer.xr.isPresenting).toBe(false);
    expect(renderer.loop).toBeNull();
    expect(v.scene.scale.toArray()).toEqual([1, 1, 1]);
    expect(v.scene.position.toArray()).toEqual([0, 0, 0]);
    expect(v.scene.children.length).toBe(children);
    expect(v.scene.children.find((c) => c.name === 'floor')!.visible).toBe(true);
    // Its own render step and its own loop again (it was playing, and still was in XR).
    expect(v.playing).toBe(true);
    v.pause();
    drawn.length = 0;
    v.resize();
    expect(drawn).toEqual([v.plan]);
    expect(live(v)).toBe('Left VR');
    expect(Object.hasOwn(v, 'dispose')).toBe(false);
    // Exiting again is harmless; a new session can start.
    await xr.exit();
    const again = await enter(v);
    await again.xr.exit();
  });

  it('the session ending on its own (headset off) restores the view too', async () => {
    const { v, renderer } = view();
    const { xr, session } = await enter(v);
    await session.end();
    await xr.ended;
    expect(currentXR(v)).toBeNull();
    expect(renderer.xr.enabled).toBe(false);
    expect(v.view).toBe('orbit');
  });

  it('disposing the view during a session ends it cleanly', async () => {
    const { v, renderer } = view();
    const { xr, session, step } = await enter(v);
    const err = vi.spyOn(console, 'error');
    v.dispose();
    views.splice(views.indexOf(v), 1);
    await xr.ended;
    expect(session.ended).toBe(true);
    expect(renderer.loop).toBeNull();
    expect(renderer.disposed).toBeUndefined(); // a caller's renderer is the caller's
    expect(() => step()).not.toThrow();
    expect(err).not.toHaveBeenCalled();
    await expect(enterXR(v, { xr: new FakeXRSystem() as never })).rejects.toThrow('disposed');
  });

  it("keeps the view's strings for play and pause, and takes translated XR strings", async () => {
    const { v } = view();
    const { xr } = await enter(v, { strings: { menu: { play: 'Abspielen' } as never, title: 'Halle 3' } });
    expect(xr.menuText[0]).toBe('Halle 3');
    expect(xr.menuText).toContain('[Abspielen]');
    xr.play();
    await Promise.resolve();
    expect(live(v)).toBe(defaultStrings.playing);
    await xr.exit();
  });
});

describe('openflow3d/xr: an AR tabletop', () => {
  it('starts immersive-ar with hit testing, the site on a table in front, no background; restores it', async () => {
    const { v } = view();
    const bg = v.scene.background;
    const b = new Box3().setFromObject(v.equipment);
    const { xr, session, step } = await enter(v, { mode: 'ar' });
    expect(session.mode).toBe('immersive-ar');
    expect((session.init as { optionalFeatures: string[] }).optionalFeatures).toContain('hit-test');
    await Promise.resolve();
    await Promise.resolve();
    expect(session.hitSources).toBe(1);
    expect(v.scene.background).toBeNull();
    expect(xr.scale).toBe('table');
    const p = xr.placement!;
    expect(p.scale).toBeCloseTo(0.8 / Math.max(b.max.x - b.min.x, b.max.z - b.min.z), 6);
    expect(p.position.z).toBeLessThan(0);
    expect(xr.menuText).toContain('(Life size)');
    expect(() => xr.setScale('life')).toThrow('in AR the site stays on the table');
    // Point at the room where hit testing finds a surface and press: the table moves there.
    session.hit = new Matrix4().makeTranslation(0.5, 0.72, -1.4);
    step();
    const hand = new FakeInput('right');
    session.connect(hand);
    aim(xr, hand, { x: 0, y: 1.5, z: 0 }, { x: 0, y: 3, z: -5 });
    session.select(hand, 0);
    step(300);
    step(300);
    const q = xr.placement!;
    expect(q.position.y).toBeCloseTo(0.72, 6);
    await xr.exit();
    expect(v.scene.background).toBe(bg);
    expect(session.hitSources).toBe(0);
  });
});

// Round 12: findings of the independent grade, and breaks no test caught.
describe('openflow3d/xr: round 12', () => {
  it('a backward seek from the page while XR plays stays (a Timeline source)', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const v = new FlowView({ container, source: new Timeline(build, { seed: 3 }), renderer: xrRenderer(), autoplay: false });
    views.push(v);
    v.speed = 10;
    const { xr, step } = await enter(v);
    xr.play();
    for (let i = 0; i < 60; i++) step(50);
    expect(v.time).toBeGreaterThan(29);
    v.seek(1);
    expect(v.time).toBeCloseTo(1, 6);
    step(16);
    // One 16 ms frame at 10×: 0.16 s on from the seek, not back where it was.
    expect(v.time).toBeGreaterThan(1 - 1e-9);
    expect(v.time).toBeLessThan(1.16 + v.sim.dt + 1e-9);
    // A forward seek from the page stays too, and play goes on from there.
    v.seek(12);
    step(16);
    expect(v.time).toBeGreaterThan(12 - 1e-9);
    expect(v.time).toBeLessThan(12.16 + v.sim.dt + 1e-9);
    await xr.exit();
  });

  it("in AR with only a 'local' space (origin at the head), the table starts below the eyes", async () => {
    const { v } = view();
    const sys = new FakeXRSystem(['immersive-ar'], ['local']);
    const { xr, session } = await enter(v, { mode: 'ar' }, sys);
    const head = headScene(xr, session);
    expect(head.y).toBeCloseTo(0, 9);
    expect(xr.placement!.position.y).toBeCloseTo(head.y - 0.55, 9);
    await xr.exit();
  });

  it('press() returns false for a real action that is not on the menu now, and throws only for unknown names', async () => {
    const { v } = view({ reducedMotion: true });
    const { xr, step } = await enter(v);
    xr.play();
    expect(xr.press('play')).toBe(false);
    expect(xr.playing).toBe(true);
    expect(xr.press('lifeSize')).toBe(false);
    expect(xr.press('stopRide')).toBe(false);
    xr.pause();
    expect(xr.press('pause')).toBe(false);
    expect(xr.press('play')).toBe(true);
    step();
    expect(() => xr.press('fly' as never)).toThrow('no menu button "fly"');
    await xr.exit();
    const ar = await enter(view().v, { mode: 'ar' });
    expect(ar.xr.press('tabletop')).toBe(false);
    await ar.xr.exit();
  });

  it('a second enterXR while the first is starting is refused at once, saying so', async () => {
    const { v } = view();
    const sys = new FakeXRSystem(['immersive-vr']);
    const both = await Promise.allSettled([enterXR(v, { xr: sys as never }), enterXR(v, { xr: sys as never })]);
    expect(both[0].status).toBe('fulfilled');
    expect(both[1].status).toBe('rejected');
    expect(String((both[1] as PromiseRejectedResult).reason.message)).toMatch(/already starting an XR session/);
    expect(sys.sessions.length).toBe(1);
    const xr = (both[0] as PromiseFulfilledResult<FlowXR>).value;
    expect(currentXR(v)).toBe(xr);
    await xr.exit();
    // Starting failed: the next press may try again.
    const none = new FakeXRSystem([]);
    await expect(enterXR(v, { xr: none as never })).rejects.toThrow("can't start");
    const again = await enter(v);
    await again.xr.exit();
  });

  it('xrSupport gives a reason when neither VR nor AR can start', async () => {
    expect(await xrSupport(new FakeXRSystem([]) as never)).toEqual({ vr: false, ar: false, reason: defaultXRStrings.noMode('vr'), code: 'no-device' });
    expect((await xrSupport(new FakeXRSystem(['immersive-ar']) as never)).reason).toBeNull();
  });

  it('xrSupport takes translated strings and gives a code beside the reason', async () => {
    const strings = { noMode: () => 'Keine VR-Sitzung möglich', noXR: 'Kein WebXR', insecure: 'Nur über https' };
    expect(await xrSupport(new FakeXRSystem([]) as never, { strings })).toEqual({ vr: false, ar: false, reason: 'Keine VR-Sitzung möglich', code: 'no-device' });
    vi.stubGlobal('navigator', { ...navigator, xr: undefined });
    expect(await xrSupport(undefined, { strings })).toEqual({ vr: false, ar: false, reason: 'Kein WebXR', code: 'no-webxr' });
    vi.stubGlobal('isSecureContext', false);
    expect(await xrSupport(undefined, { strings })).toEqual({ vr: false, ar: false, reason: 'Nur über https', code: 'insecure' });
    vi.unstubAllGlobals();
    const bad = await xrSupport(new FakeXRSystem([]) as never, { strings: 7 as never });
    expect(bad).toMatchObject({ vr: false, ar: false, code: 'bad-xr' });
  });

  it('xrSupport never rejects, even for an xr that is not a WebXR system', async () => {
    for (const bad of [null, {}, { requestSession() {} }]) {
      const r = await xrSupport(bad as never);
      expect(r).toMatchObject({ vr: false, ar: false });
      expect(r.reason).toMatch(/^xrSupport: xr must be a WebXR system/);
      expect(r.code).toBe('bad-xr');
    }
    await expect(enterXR(view().v, { xr: null as never })).rejects.toThrow(/^enterXR: xr must be a WebXR system/);
  });

  it('puts the walk view and the walker back exactly', async () => {
    const { v } = view();
    v.setView('walk');
    Object.assign(v.walker, { x: 1.25, z: -2.5, yaw: 0.7, pitch: -0.2 });
    const before = { x: v.walker.x, y: v.walker.y, z: v.walker.z, yaw: v.walker.yaw, pitch: v.walker.pitch };
    const { xr, step } = await enter(v);
    step();
    xr.teleport({ x: 3, z: 3 });
    step(500);
    await xr.exit();
    expect(v.view).toBe('walk');
    expect({ x: v.walker.x, y: v.walker.y, z: v.walker.z, yaw: v.walker.yaw, pitch: v.walker.pitch }).toEqual(before);
  });
});

describe('openflow3d/xr: round 12, riding along', () => {
  const eyeOf = (v: FlowView, id: number) => {
    const p = v.sim.poseOf(v.sim.getLoad(id)!)!;
    return { x: p.x - Math.cos(p.yaw) * 1.5, y: Math.max(1.2, p.y + 0.8), z: p.z - Math.sin(p.yaw) * 1.5 };
  };
  const furthestBack = (v: FlowView) => [...v.sim.loads].filter((l) => l.holder?.id === 't').sort((a, b) => v.sim.poseOf(a)!.x - v.sim.poseOf(b)!.x)[0]!;

  it("'smooth' follows the load every frame, with no fade after getting on", async () => {
    const { v } = view();
    v.seek(40);
    const { xr, session, step } = await enter(v, { ride: { motion: 'smooth' } });
    const load = furthestBack(v);
    v.select(load.id);
    v.speed = 2;
    xr.play();
    xr.ride(true);
    // Getting on fades (0.2 s out, the move, 0.2 s in).
    for (let i = 0; i < 30; i++) step(16);
    let checked = 0;
    for (let i = 0; i < 20 && v.sim.getLoad(load.id)?.holder?.id === 't'; i++) {
      // The ride moves before the frame's seek: the head is where the eye was when the frame began.
      const e = eyeOf(v, load.id);
      step(16);
      const h = headScene(xr, session);
      expect(Math.hypot(h.x - e.x, h.y - e.y, h.z - e.z)).toBeLessThan(1e-6);
      checked++;
    }
    expect(checked).toBeGreaterThan(5);
    await xr.exit();
  });

  it('a teleport, or selecting something else, stops the ride', async () => {
    const { v } = view({ reducedMotion: true });
    v.seek(40);
    const { xr, step } = await enter(v);
    const [a, b] = [...v.sim.loads].filter((l) => l.holder?.id === 't');
    v.select(a!.id);
    xr.ride(true);
    step();
    expect(xr.ridingAlong).toBe(true);
    expect(xr.teleport({ x: 2, z: 3 })).toBe(true);
    expect(xr.ridingAlong).toBe(false);
    xr.ride(true);
    step();
    expect(xr.ridingAlong).toBe(true);
    v.select(b!.id);
    step();
    expect(xr.ridingAlong).toBe(false);
    expect(xr.rig.y).toBe(0);
    await xr.exit();
  });

  it('riding with a load near the floor keeps the eyes at a standing height (1.2 m at least)', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const sim = new Simulation({ seed: 3 });
    const sink = new Sink(sim, { id: 'sink' });
    const t = sim.track({ id: 't', path: Path.line(vec3(0, 0.05, 0), vec3(30, 0.05, 0)) }).connect(sink);
    new Source(sim, { id: 'in', output: t, interval: () => 5 });
    const v = new FlowView({ container, source: sim, renderer: xrRenderer(), autoplay: false });
    views.push(v);
    v.seek(8);
    const { xr, session, step } = await enter(v, { fade: 0 });
    const load = [...v.sim.loads].find((l) => l.holder?.id === 't')!;
    expect(v.sim.poseOf(load)!.y + 0.8).toBeLessThan(1.2);
    v.select(load.id);
    xr.ride(true);
    step();
    expect(headScene(xr, session).y).toBeCloseTo(1.2, 6);
    await xr.exit();
  });
});
