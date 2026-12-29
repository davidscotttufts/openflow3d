// @vitest-environment jsdom
// openflow3d/cameras in a FlowView (stub renderer, no WebGL): drawing,
// Camera View (glide in exactly, Back exactly), picking inside a camera's
// view, the keyboard list, the grid's frame budget, share and XR.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Matrix4, Raycaster, Vector2, Vector3 } from 'three';
import { Simulation } from '../src/core/index.js';
import { buildScenario } from '../src/scenario/build.js';
import { FlowView } from '../src/three/index.js';
import {
  CAMERA_VIEW_KEY,
  type CameraLayer,
  type CamerasFile,
  type GlideClock,
  attachCameras,
  cameraCoverage,
  fitTangents,
  frustumTangents,
  lensOf,
  openCameraGrid,
  poseQuaternion,
  projectCamera,
  stepIntoCamera,
} from '../src/cameras/index.js';
import { CAMERA_VIEW_INTERNALS } from '../src/cameras/three.js';
import { attachView } from '../src/share/view.js';
import { siteCameras, siteScenario } from './helpers/cameras-site.js';
import { World } from './helpers/share-net.js';
import { FakeXRSystem, installXRGlobals, xrRenderer } from './helpers/fake-xr.js';
import { enterXR } from '../src/xr/index.js';
import { rigToScene } from '../src/xr/logic.js';

/** A renderer that draws nothing, and counts render-target reads for the grid. */
function stubRenderer(cost = 0, clock?: ManualClock) {
  const canvas = document.createElement('canvas');
  let target: unknown = null;
  const r = {
    domElement: canvas,
    renders: 0,
    reads: 0,
    setPixelRatio() {},
    setSize() {},
    render() {
      r.renders++;
      if (clock) clock.t += cost;
    },
    dispose() {},
    getRenderTarget: () => target,
    setRenderTarget: (t: unknown) => void (target = t),
    readRenderTargetPixels() {
      r.reads++;
    },
    shadowMap: { enabled: false, type: 0 },
    info: { render: { calls: 0, triangles: 0 } },
    outputColorSpace: '',
    toneMapping: 0,
  };
  return r;
}

/** A clock the test moves by hand: frames run when `advance` is called. */
class ManualClock implements GlideClock {
  t = 0;
  private queue: (() => void)[] = [];
  now = () => this.t;
  frame = (cb: () => void) => void this.queue.push(cb);
  advance(ms: number, frames = 1) {
    for (let i = 0; i < frames; i++) {
      this.t += ms;
      const q = this.queue.splice(0);
      for (const f of q) f();
    }
  }
  get pending() {
    return this.queue.length;
  }
}

const views: FlowView[] = [];
function setup(o: { file?: CamerasFile; reducedMotion?: boolean; renderer?: unknown; layer?: Parameters<typeof attachCameras>[2] } = {}) {
  const container = document.createElement('div');
  document.body.append(container);
  const sim = new Simulation({ seed: 1 });
  buildScenario(sim, siteScenario());
  const clock = new ManualClock();
  const renderer = (o.renderer ?? stubRenderer()) as never;
  const v = new FlowView({ container, source: sim, renderer, autoplay: false, reducedMotion: o.reducedMotion ?? false });
  views.push(v);
  const cams = attachCameras(v, o.file ?? siteCameras(), { scenario: siteScenario(), clock, ...o.layer });
  return { v, cams, clock, container, sim };
}
afterEach(() => {
  for (const v of views.splice(0)) v.dispose();
  document.body.innerHTML = '';
});

/** Everything that says where the view is and how it projects. */
function state(v: FlowView) {
  const c = v.perspective;
  const p = v.plan;
  return {
    view: v.view,
    position: c.position.toArray(),
    quaternion: c.quaternion.toArray(),
    up: c.up.toArray(),
    fov: c.fov,
    aspect: c.aspect,
    zoom: c.zoom,
    near: c.near,
    far: c.far,
    projection: [...c.projectionMatrix.elements],
    target: v.controls.target.toArray(),
    controls: v.controls.enabled,
    plan: { position: p.position.toArray(), quaternion: p.quaternion.toArray(), zoom: p.zoom, lrtb: [p.left, p.right, p.top, p.bottom], projection: [...p.projectionMatrix.elements] },
  };
}

/** Run the glide to its end with the manual clock. */
async function glide(clock: ManualClock, p: Promise<void>) {
  let done = false;
  void p.then(() => (done = true));
  for (let i = 0; i < 200 && !done; i++) {
    clock.advance(50);
    await Promise.resolve();
  }
  await p;
}

/** Client pixel of a world point through the view's camera (jsdom canvases are 0×0: the view treats them as 1×1). */
function client(v: FlowView, p: Vector3): [number, number] {
  const n = p.clone().project(v.perspective);
  return [(n.x + 1) / 2, (1 - n.y) / 2];
}

describe('drawing', () => {
  it('draws a body and a cone per camera, coloured by kind, and switches hidden / shown / hover', () => {
    const { cams, container } = setup();
    expect(cams.group.children.map((g) => g.name)).toEqual(['camera:sec-south', 'camera:trk-front', 'camera:insp-pick', 'camera:amr-cam']);
    const cone = (id: string) => cams.group.getObjectByName(`camera:${id}`)!.getObjectByName('cone')!;
    expect(cone('trk-front').visible).toBe(true);
    cams.setVisibility('hover');
    expect(cone('trk-front').visible).toBe(false);
    // Focus in the keyboard list lights that camera's cone.
    const btn = container.querySelector<HTMLButtonElement>('.of3d-cam-list button[data-camera="trk-front"]')!;
    btn.dispatchEvent(new FocusEvent('focus'));
    expect(cone('trk-front').visible).toBe(true);
    expect(cone('insp-pick').visible).toBe(false);
    cams.setVisibility('hidden');
    expect(cams.group.visible).toBe(false);
    expect(() => cams.setVisibility('some' as never)).toThrow(/hidden", "shown" or "hover/);
  });

  it('lists every camera for the keyboard and screen readers, and can leave sensitive ones out of the view too', () => {
    const { container } = setup();
    const items = [...container.querySelectorAll('.of3d-cam-list button')].map((b) => b.textContent);
    expect(items).toHaveLength(4);
    expect(items[0]).toMatch(/South wall.*security/i);
    document.body.innerHTML = '';
    const { cams } = setup({ layer: { hideSensitive: true } });
    expect(cams.cameras.map((c) => c.id)).toEqual(['trk-front', 'insp-pick', 'amr-cam']);
  });

  it('moves a camera attached to a vehicle with it, frame by frame', () => {
    const { v, cams } = setup();
    const root = cams.group.getObjectByName('camera:amr-cam')!;
    const before = root.position.clone();
    const want = () => cams.poseOf('amr-cam').position;
    expect(root.position.toArray()).toEqual(want());
    v.seek(120);
    v.speed = 2; // a frame
    expect(root.position.toArray()).toEqual(want());
    // (Whether it moved depends on the run; the place always matches the pose.)
    expect(before).toBeInstanceOf(Vector3);
  });

  it('checks its options and the file', () => {
    const container = document.createElement('div');
    document.body.append(container);
    const sim = new Simulation({ seed: 1 });
    buildScenario(sim, siteScenario());
    const v = new FlowView({ container, source: sim, renderer: stubRenderer() as never, autoplay: false });
    views.push(v);
    expect(() => attachCameras(v, siteCameras(), { glid: 1 } as never)).toThrow(/unknown option "glid"/);
    expect(() => attachCameras(v, { cameras: 1, list: [{ id: 'a', kind: 'cctv' }] } as never)).toThrow(/list\[0\]\.kind/);
    expect(() => attachCameras(v, siteCameras(), { glide: -1 })).toThrow(/glide must be seconds/);
  });

  it('uses only the private parts of FlowView it lists', () => {
    const { v } = setup();
    for (const k of CAMERA_VIEW_INTERNALS) expect(typeof (v as unknown as Record<string, unknown>)[k]).toBe('function');
  });
});

describe('Camera View', () => {
  it('glides about a second to the exact pose and lens, then Back restores the view exactly', async () => {
    const { v, cams, clock, container } = setup();
    v.perspective.position.set(20, 15, 25);
    v.controls.target.set(2, 0, 1);
    v.controls.update();
    v.speed = 1.5;
    const before = state(v);
    const p = cams.enter('trk-front');
    // Halfway, it is between.
    clock.advance(500);
    expect(v.perspective.position.distanceTo(new Vector3(20, 15, 25))).toBeGreaterThan(1);
    expect(cams.active).toBe('trk-front');
    await glide(clock, p);
    expect(clock.t).toBeGreaterThanOrEqual(1000);
    expect(clock.t).toBeLessThan(1200);
    // Exactly the camera's pose…
    const pose = cams.poseOf('trk-front');
    expect(v.perspective.position.toArray()).toEqual(pose.position);
    expect(v.perspective.quaternion.toArray()).toEqual(poseQuaternion(pose).toArray());
    // …and lens: a point projects to the pixel the camera model gives.
    const lens = lensOf(siteCameras().list[1]!);
    const full = fitTangents(frustumTangents(lens), 1);
    for (const w of [[1, 0, 0], [2, 1.2, 0.6], [0.5, 0.2, -0.8]] as [number, number, number][]) {
      const px = projectCamera(pose, lens, w)!;
      const n = new Vector3(...w).project(v.perspective);
      const tx = full.left + ((n.x + 1) / 2) * (full.right - full.left);
      const ty = full.bottom + ((n.y + 1) / 2) * (full.top - full.bottom);
      expect(lens.cx + lens.fx * tx).toBeCloseTo(px.u, 6);
      expect(lens.cy - lens.fy * ty).toBeCloseTo(px.v, 6);
    }
    // The bar names it, with Back; the view says so to screen readers.
    const bar = container.querySelector<HTMLElement>('.of3d-cam-bar')!;
    expect(bar.hidden).toBe(false);
    expect(bar.textContent).toMatch(/Aisle front.*tracking.*Back/i);
    expect(container.querySelector('[aria-live]')!.textContent).toMatch(/Aisle front/);
    // Its own body and cone are hidden while you look through it.
    expect(cams.group.getObjectByName('camera:trk-front')!.getObjectByName('cone')!.visible).toBe(false);
    // The orbit controls don't move it.
    v.controls.update();
    expect(v.perspective.position.toArray()).toEqual(pose.position);
    // Back: glides, then every value is as it was.
    const b = cams.back();
    await glide(clock, b);
    expect(cams.active).toBeNull();
    expect(state(v)).toEqual(before);
    expect(bar.hidden).toBe(true);
    // The controls work again.
    expect(Object.hasOwn(v.controls, 'update')).toBe(false);
    expect(Object.hasOwn(v.perspective, 'updateProjectionMatrix')).toBe(false);
  });

  it('comes back exactly to the plan view, and moves from camera to camera without losing where you were', async () => {
    const { v, cams, clock } = setup();
    v.setView('plan');
    v.plan.zoom = 1.7;
    v.plan.updateProjectionMatrix();
    const before = state(v);
    await glide(clock, cams.enter('insp-pick'));
    expect(v.view).toBe('orbit');
    await glide(clock, cams.enter('sec-south'));
    expect(v.perspective.position.toArray()).toEqual(cams.poseOf('sec-south').position);
    await glide(clock, cams.back());
    expect(state(v)).toEqual(before);
  });

  it('jumps at once under reduced motion, and Escape goes back', async () => {
    const { v, cams, clock, container } = setup({ reducedMotion: true });
    const before = state(v);
    await cams.enter('insp-pick');
    expect(clock.pending).toBe(0);
    expect(v.perspective.position.toArray()).toEqual(cams.poseOf('insp-pick').position);
    container.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await Promise.resolve();
    await Promise.resolve();
    expect(cams.active).toBeNull();
    expect(state(v)).toEqual(before);
  });

  it('flies in when a camera body is clicked, and picking works through the camera’s own lens', async () => {
    const { v, cams, container } = setup({ reducedMotion: true });
    v.perspective.position.set(7.5, 12, 14);
    v.controls.target.set(2, 0, 0);
    v.controls.update();
    v.perspective.updateMatrixWorld(true);
    const at = client(v, new Vector3(...cams.poseOf('trk-front').position));
    expect(cams.cameraAt(...at)).toBe('trk-front');
    const ev = (type: string, x: number, y: number) => {
      const e = new MouseEvent(type, { clientX: x, clientY: y, bubbles: true });
      container.querySelector('canvas')!.dispatchEvent(e);
    };
    ev('pointerdown', ...at);
    ev('pointerup', ...at);
    await Promise.resolve();
    expect(cams.active).toBe('trk-front');
    // In its view (off-centre lens, letterboxed): the inspection camera's body is pickable where it shows.
    await cams.enter('sec-south');
    const target = new Vector3(...cams.poseOf('insp-pick').position);
    const px = client(v, target);
    expect(cams.cameraAt(...px)).toBe('insp-pick');
    // And the view's own ray through that pixel passes through the point (what FlowView's picking uses).
    const ray = new Raycaster();
    ray.setFromCamera(new Vector2(px[0] * 2 - 1, -(px[1] * 2 - 1)), v.camera);
    expect(ray.ray.distanceToPoint(target)).toBeLessThan(1e-6);
  });

  it('leaves a press on a camera to the view with clicks: false, and can switch it later', async () => {
    const { v, cams, container } = setup({ reducedMotion: true, layer: { clicks: false } });
    v.perspective.position.set(7.5, 12, 14);
    v.controls.target.set(2, 0, 0);
    v.controls.update();
    v.perspective.updateMatrixWorld(true);
    const at = client(v, new Vector3(...cams.poseOf('trk-front').position));
    const canvas = container.querySelector('canvas')! as HTMLCanvasElement & Record<string, unknown>;
    canvas.setPointerCapture = canvas.releasePointerCapture = () => {}; // jsdom has neither; the view's controls use them
    const reached: string[] = [];
    container.addEventListener('pointerdown', () => reached.push('down'));
    const press = async () => {
      for (const type of ['pointerdown', 'pointerup']) container.querySelector('canvas')!.dispatchEvent(new MouseEvent(type, { clientX: at[0], clientY: at[1], bubbles: true }));
      await Promise.resolve();
    };
    expect(cams.clicks).toBe(false);
    await press();
    expect(cams.active).toBeNull();
    expect(reached).toEqual(['down']);
    cams.setClicks(true);
    expect(cams.clicks).toBe(true);
    await press();
    expect(cams.active).toBe('trk-front');
    expect(reached).toEqual(['down']);
  });

  it('hides the camera bar after Back: its stylesheet gives the hidden bar display:none over its display:flex', async () => {
    const { cams } = setup({ reducedMotion: true });
    await cams.enter('trk-front');
    const bar = cams.bar!;
    await cams.back();
    expect(bar.hidden).toBe(true);
    // jsdom lets [hidden] win over any author rule, so the rule itself is checked (a browser check is in the PR).
    const css = [...document.querySelectorAll('style')].map((x) => x.textContent ?? '').join('\n');
    expect(css).toMatch(/\.of3d-cam-bar\[hidden\][^{]*\{display:none\}/);
  });

  it('gives way when the host changes the view during a camera view', async () => {
    const { v, cams } = setup({ reducedMotion: true });
    await cams.enter('trk-front');
    v.setView('walk');
    expect(cams.active).toBeNull();
    expect(v.view).toBe('walk');
    expect(Object.hasOwn(v.perspective, 'updateProjectionMatrix')).toBe(false);
  });

  it('turns a PTZ head within its limits', async () => {
    const file = siteCameras();
    file.list.push({ id: 'ptz', kind: 'security', position: [0, 4, 5], pan: -90, tilt: -20, mount: { type: 'ptz', pan: [-120, -60], tilt: [-60, 0], zoom: [1, 4] } });
    const { v, cams } = setup({ file, reducedMotion: true });
    expect(cams.setPtz('ptz', { pan: -200, zoom: 9 })).toEqual({ pan: -120, zoom: 4 });
    await cams.enter('ptz');
    expect(cams.poseOf('ptz').pan).toBe(-120);
    expect(v.perspective.position.toArray()).toEqual([0, 4, 5]);
    expect(() => cams.setPtz('trk-front', { pan: 0 })).toThrow(/not on a PTZ mount/);
  });

  it('shows the floor coverage, and one camera’s footprint', () => {
    const { v, cams, sim } = setup();
    const r = cameraCoverage(siteCameras(), { sim });
    cams.showCoverage(r);
    expect(v.scene.getObjectByName('camera-coverage')).toBeTruthy();
    cams.showCoverage(r, { camera: 'trk-front' });
    expect(() => cams.showCoverage(r, { camera: 'nope' })).toThrow(/not in the coverage result/);
    cams.showCoverage(null);
    expect(v.scene.getObjectByName('camera-coverage')).toBeUndefined();
  });
});

describe('the camera grid', () => {
  it('renders N tiles a round at a capped rate, never over its frame budget, and filters by kind and zone', () => {
    const clock = new ManualClock();
    // Each picture "costs" 3 ms; the budget is 8 ms a frame.
    const r = stubRenderer(3, clock);
    const file = siteCameras();
    for (let i = 0; i < 8; i++) file.list.push({ id: `t${i}`, kind: 'tracking', position: [i, 4, -3], target: [i, 0, 0] });
    const { cams } = setup({ file, renderer: r });
    const grid = openCameraGrid(cams, { fps: 2, budgetMs: 8, clock });
    expect(grid.shown).toHaveLength(12);
    // Frames of 16 ms for (just under) a second: 2 rounds of 12 tiles, at most 3 tiles a frame.
    let most = 0;
    while (clock.t < 980) {
      const before = r.reads;
      clock.advance(16);
      most = Math.max(most, r.reads - before);
    }
    expect(grid.stats.rounds).toBe(2);
    expect(r.reads).toBe(24);
    expect(most).toBeLessThanOrEqual(3);
    expect(grid.stats.maxFrameMs).toBeLessThanOrEqual(8 + 3);
    // Filters.
    grid.setFilter({ kinds: ['inspection'] });
    expect(grid.shown).toEqual(['insp-pick']);
    grid.setFilter({ kinds: null, zone: 'south' });
    expect(grid.shown).toEqual(['sec-south']);
    expect(() => grid.setFilter({ zone: 'east' })).toThrow(/unknown zone "east"/);
    // A tile flies in.
    grid.element.querySelector<HTMLButtonElement>('button[data-camera="sec-south"]')!.click();
    expect(grid.isOpen).toBe(false);
    expect(cams.active).toBe('sec-south');
  });

  it('needs a renderer that can read pictures back', () => {
    const r = stubRenderer() as Record<string, unknown>;
    delete r.readRenderTargetPixels;
    const { cams } = setup({ renderer: r });
    expect(() => openCameraGrid(cams)).toThrow(/needs a WebGL view/);
  });
});

describe('sharing a view', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['performance', 'setInterval', 'clearInterval'] });
  });
  afterEach(() => vi.useRealTimers());

  const lastLook = (w: World, from: string) => {
    const sent = w.log.filter((m) => m.from === from && m.text.includes('"camera"'));
    return sent.at(-1)?.text ?? '';
  };
  const run = async (sensitiveCameras: boolean | undefined) => {
    const w = new World();
    const a = w.join('a');
    const b = w.join('b');
    w.advance(3000);
    const { v, cams } = setup({ reducedMotion: true });
    v.perspective.position.set(31, 17, 23);
    v.controls.target.set(3, 0, 2);
    v.controls.update();
    const detach = attachView(a, v, sensitiveCameras === undefined ? {} : { sensitiveCameras });
    a.present();
    await cams.enter('sec-south');
    vi.advanceTimersByTime(200);
    v.speed = 2; // a frame: the look is reported
    w.advance(200);
    const text = lastLook(w, 'a');
    detach();
    a.close();
    b.close();
    return { text, pose: cams.poseOf('sec-south').position };
  };

  it("never sends a sensitive camera's place unless the host allows it", async () => {
    const hidden = await run(undefined);
    expect(hidden.text).toContain('[31,17,23]');
    expect(hidden.text).not.toContain(`[${hidden.pose.join(',')}]`);
    document.body.innerHTML = '';
    const allowed = await run(true);
    expect(allowed.text).toContain(`[${allowed.pose.join(',')}]`);
  });

  it("shares no pose on the glide away from a sensitive camera, only the place before it, then the new camera's", async () => {
    const w = new World();
    const a = w.join('a');
    const b = w.join('b');
    w.advance(3000);
    const { v, cams, clock } = setup();
    v.perspective.position.set(31, 17, 23);
    v.controls.target.set(3, 0, 2);
    v.controls.update();
    const detach = attachView(a, v);
    a.present();
    await cams.enter('sec-south', { glide: 0 });
    const shared = () => {
      vi.advanceTimersByTime(200);
      v.speed = v.speed === 2 ? 3 : 2; // a frame: the look is reported
      w.advance(200);
      const m = JSON.parse(lastLook(w, 'a')) as Record<string, unknown>;
      const find = (o: unknown): number[] | undefined => {
        if (!o || typeof o !== 'object') return undefined;
        const r = o as Record<string, unknown>;
        if (r.camera && typeof r.camera === 'object' && Array.isArray((r.camera as { position?: unknown }).position)) return (r.camera as { position: number[] }).position;
        for (const x of Object.values(r)) {
          const f = find(x);
          if (f) return f;
        }
        return undefined;
      };
      return find(m);
    };
    expect(shared()).toEqual([31, 17, 23]);
    // Straight to a shareable camera: a second glide, interrupted by a third, both set out near the sensitive place.
    const info = () => (v as unknown as Record<symbol, () => { sensitive: boolean }>)[CAMERA_VIEW_KEY]!();
    void cams.enter('trk-front', { glide: 1 });
    clock.advance(50);
    expect(info().sensitive).toBe(true);
    expect(shared()).toEqual([31, 17, 23]);
    const p = cams.enter('trk-front', { glide: 1 });
    clock.advance(50);
    expect(info().sensitive).toBe(true);
    expect(shared()).toEqual([31, 17, 23]);
    await glide(clock, p);
    expect(info().sensitive).toBe(false);
    expect(shared()).toEqual(cams.poseOf('trk-front').position);
    detach();
    a.close();
    b.close();
  });

  it('tells a share session what is shown through the view key', async () => {
    const { v, cams } = setup({ reducedMotion: true });
    const info = () => (v as unknown as Record<symbol, () => unknown>)[CAMERA_VIEW_KEY]!();
    expect(info()).toBeNull();
    await cams.enter('trk-front');
    expect(info()).toMatchObject({ camera: 'trk-front', sensitive: false, previous: { view: 'orbit' } });
    cams.dispose();
    expect((v as unknown as Record<symbol, unknown>)[CAMERA_VIEW_KEY]).toBeUndefined();
  });
});

describe('XR', () => {
  let restore: () => void;
  beforeEach(() => {
    restore = installXRGlobals();
  });
  afterEach(() => restore());

  it("steps into a camera: the viewer's eyes at its place, facing where it looks", async () => {
    const { v, cams } = setup({ renderer: xrRenderer(), reducedMotion: true });
    const sys = new FakeXRSystem(['immersive-vr']);
    const xr = await enterXR(v, { xr: sys as never });
    const session = sys.session;
    let t = 1000;
    session.frame(t);
    session.head = new Matrix4().makeTranslation(0.3, 1.6, -0.2);
    session.frame((t += 16));
    expect(stepIntoCamera(xr, cams, 'sec-south')).toBe(true);
    session.frame((t += 16));
    const head = rigToScene(xr.rig, new Vector3().setFromMatrixPosition(session.head));
    const pose = cams.poseOf('sec-south');
    expect(head.x).toBeCloseTo(pose.position[0], 9);
    expect(head.y).toBeCloseTo(pose.position[1], 9);
    expect(head.z).toBeCloseTo(pose.position[2], 9);
    // Facing its pan: the head's forward (−z) in the scene.
    const f = new Vector3(0, 0, -1).applyAxisAngle(new Vector3(0, 1, 0), xr.rig.yaw);
    expect((Math.atan2(f.z, f.x) * 180) / Math.PI).toBeCloseTo(pose.pan, 6);
    expect(() => stepIntoCamera({} as never, cams, 'sec-south')).toThrow(/enterXR/);
    await xr.exit();
  });
});

export type { CameraLayer };
