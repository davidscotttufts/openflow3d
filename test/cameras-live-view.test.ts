// @vitest-environment jsdom
// openflow3d/cameras' live switch in a FlowView (stub renderer, a recording
// painter, timers moved by hand): Simulation | Live | Blend | Split, stall
// and failure falling back to the simulation (never a frozen frame shown as
// live), the recorded twin over MJPEG from a local test server, the picture's
// geometry, check mode, the Line up panel, "sync on this event", recordings
// following the twin, and video never leaving the page.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { Simulation } from '../src/core/index.js';
import { buildScenario } from '../src/scenario/build.js';
import { FlowView } from '../src/three/index.js';
import {
  type CameraLayer,
  type CameraPoint,
  type CamerasFile,
  type LiveVideo,
  type VideoPainter,
  attachCameras,
  attachLiveVideo,
  cameraCoverageAnswer,
  camerasStageUsda,
  equipmentBoxes,
  exportCameras,
  fileSource,
  frustumTangents,
  hostSource,
  mjpegSource,
  overlayPixel,
  projectCamera,
  projectOutlines,
  solveCameraPose,
  toCamera,
} from '../src/cameras/index.js';
import { attachView } from '../src/share/view.js';
import { cameraSiteScenario } from '../examples/cameras/site.js';
import { RECORDED_CAMERA, floorMarkCorners, recordedCamera, recordedCamerasFile, renderCameraFrame, truePose } from '../examples/cameras/recording.js';
import { World } from './helpers/share-net.js';
import { FakeVideo, ManualTimers } from './helpers/fake-media.js';
import { decodePng, encodePng } from './helpers/png.js';
import { type CameraServer, startCameraServer } from './helpers/camera-server.js';

function stubRenderer() {
  const canvas = document.createElement('canvas');
  let target: unknown = null;
  return {
    domElement: canvas,
    setPixelRatio() {},
    setSize() {},
    render() {},
    dispose() {},
    getRenderTarget: () => target,
    setRenderTarget: (t: unknown) => void (target = t),
    readRenderTargetPixels() {},
    shadowMap: { enabled: false, type: 0 },
    info: { render: { calls: 0, triangles: 0 } },
    outputColorSpace: '',
    toneMapping: 0,
  };
}

/** A painter that records what it is asked to draw. */
function recordingPainter() {
  const p = { draws: [] as { image: unknown; width: number; height: number; fx: number }[], clears: 0, disposed: false };
  const painter: VideoPainter = {
    draw: (image, width, height, lens) => void p.draws.push({ image, width, height, fx: lens.fx }),
    clear: () => void p.clears++,
    dispose: () => void (p.disposed = true),
  };
  return { p, painter };
}

const W = 1280;
const H = 720;
const views: FlowView[] = [];
function setup(file: CamerasFile = recordedCamerasFile()) {
  const container = document.createElement('div');
  Object.defineProperty(container, 'clientWidth', { value: W });
  Object.defineProperty(container, 'clientHeight', { value: H });
  container.getBoundingClientRect = () => ({ left: 0, top: 0, width: W, height: H, right: W, bottom: H, x: 0, y: 0, toJSON() {} });
  document.body.append(container);
  const sim = new Simulation({ seed: 7 });
  buildScenario(sim, cameraSiteScenario());
  const v = new FlowView({ container, source: sim, renderer: stubRenderer() as never, autoplay: false, reducedMotion: true });
  views.push(v);
  const cams = attachCameras(v, file, { scenario: cameraSiteScenario() });
  return { v, cams, sim, container, file };
}
afterEach(() => {
  for (const v of views.splice(0)) v.dispose();
  document.body.innerHTML = '';
});

function live(cams: CameraLayer, extra: Partial<Parameters<typeof attachLiveVideo>[1]> = {}) {
  const t = new ManualTimers();
  const { p, painter } = recordingPainter();
  const host = hostSource({ timers: t, staleMs: 600000 });
  const lv = attachLiveVideo(cams, { sources: { [RECORDED_CAMERA]: host }, painter: () => painter, timers: t, staleMs: 500, epoch: t.wall(), ...extra });
  return { lv, t, p, host };
}
const frame = (host: ReturnType<typeof hostSource>, extra: { wallTime?: number } = {}) => host.push({ tag: 'frame' } as unknown as CanvasImageSource, { width: 640, height: 360, ...extra });
const q = (c: HTMLElement, sel: string) => c.querySelector<HTMLElement>(sel)!;

/** The client point where a world point shows in the active camera's view (pinhole, as drawn). */
function clientOf(cams: CameraLayer, id: string, w: CameraPoint): [number, number] {
  const pose = cams.poseOf(id);
  const lens = cams.lensOf(id);
  const [x, y, z] = toCamera(pose, w);
  const r = cams.pictureRect()!;
  const [px, py] = overlayPixel(frustumTangents(lens), r.width, r.height, x / z, y / z);
  return [r.left + px, r.top + py];
}

describe('the switch in a camera view', () => {
  it('shows Simulation | Live | Blend | Split in the bar of a camera with video, and the video over the picture', async () => {
    const { cams, container } = setup();
    const { lv, t, p, host } = live(cams);
    expect(container.querySelector('.of3d-cam-live')).toBeNull();
    await cams.enter(RECORDED_CAMERA);
    const box = q(container, '.of3d-cam-bar .of3d-cam-live');
    expect([...box.querySelectorAll('button[data-mode]')].map((b) => b.textContent)).toEqual(['Simulation', 'Live', 'Blend', 'Split']);
    expect(q(box, '[data-mode=simulation]').getAttribute('aria-pressed')).toBe('true');
    // Back stays last in the bar.
    expect(q(container, '.of3d-cam-bar').lastElementChild!.textContent).toBe('Back');
    q(box, '[data-mode=live]').click();
    expect(lv.mode).toBe('live');
    expect(host.state).toBe('connecting');
    expect(lv.shown).toBe('simulation');
    expect(q(container, '.of3d-cam-banner').textContent).toBe('Connecting to the camera…');
    frame(host);
    t.advance(16);
    expect(lv.shown).toBe('live');
    const video = q(container, 'canvas.of3d-cam-video') as HTMLCanvasElement;
    expect(video.hidden).toBe(false);
    expect(p.draws.at(-1)).toMatchObject({ width: 640, height: 360, fx: 262 });
    // Placed exactly over the camera's picture.
    const r = cams.pictureRect()!;
    expect(video.style.left).toBe(`${Math.round(r.left)}px`);
    expect(video.style.width).toBe(`${Math.round(r.width)}px`);
    expect(q(box, 'em').textContent).toBe('Live');
    expect((q(container, '.of3d-cam-banner') as HTMLElement).hidden).toBe(true);
    q(box, '[data-mode=blend]').click();
    lv.setOpacity(0.3);
    expect(video.style.opacity).toBe('0.3');
    expect((q(box, 'input') as HTMLInputElement).hidden).toBe(false);
    lv.setMode('split');
    lv.setSplit(0.25);
    expect(video.style.opacity).toBe('1');
    // jsdom 31 serializes the value as a browser does (inset(0px 75% 0px 0px)); older jsdom kept it as set.
    expect(video.style.clipPath).toMatch(/^inset\(0(px)? 75(\.00)?% 0(px)? 0(px)?\)$/);
    expect(q(container, '.of3d-cam-split').hidden).toBe(false);
    expect(q(container, '.of3d-cam-split').style.left).toBe(`${Math.round(r.left + r.width * 0.25) - 1}px`);
    lv.setMode('simulation');
    expect(video.hidden).toBe(true);
    expect(() => lv.setOpacity(2)).toThrow(/from 0 to 1/);
    expect(() => lv.setMode('night' as never)).toThrow(/mode must be one of/);
  });

  it('a camera without video has no switch', async () => {
    const { cams, container } = setup();
    const { lv } = live(cams);
    await cams.enter('trk-aisles');
    expect(q(container, '.of3d-cam-live').hidden).toBe(true);
    expect(() => lv.setMode('live')).toThrow(/camera "trk-aisles" has no video source/);
    expect(lv.status).toBeNull();
  });

  it('falls back to the simulation with a banner when frames stop, and never draws a frozen frame', async () => {
    const { cams, container } = setup();
    const { lv, t, p, host } = live(cams);
    await cams.enter(RECORDED_CAMERA);
    lv.setMode('live');
    frame(host);
    t.advance(16);
    expect(lv.shown).toBe('live');
    const draws = p.draws.length;
    const clears = p.clears;
    // The source itself is slow to say so (staleMs 600000), but the switch's own timer is not.
    t.advance(600);
    expect(host.state).toBe('live');
    expect(lv.shown).toBe('simulation');
    expect(lv.mode).toBe('live');
    expect(q(container, '.of3d-cam-banner').textContent).toBe('Live video unavailable (no new frame for 0.6 s): showing the simulation.');
    expect(q(container, 'canvas.of3d-cam-video').hidden).toBe(true);
    expect(p.clears).toBeGreaterThan(clears);
    t.advance(16);
    t.advance(16);
    expect(p.draws.length).toBe(draws);
    // Frames again: live again.
    frame(host);
    t.advance(16);
    expect(lv.shown).toBe('live');
    // A failure: said, and the simulation shown.
    host.hostFailed('the gateway is down');
    expect(lv.shown).toBe('simulation');
    expect(lv.status).toEqual({ state: 'failed', message: 'the gateway is down' });
    expect(q(container, '.of3d-cam-banner').textContent).toBe('Live video unavailable (the gateway is down): showing the simulation.');
    // Choosing Live again starts it again.
    lv.setMode('live');
    expect(host.state).toBe('connecting');
  });

  it('stops the video on leaving the camera, and removes everything on dispose', async () => {
    const { cams, container } = setup();
    const { lv, t, p, host } = live(cams);
    await cams.enter(RECORDED_CAMERA);
    lv.setMode('blend');
    frame(host);
    t.advance(16);
    await cams.back();
    expect(host.state).toBe('idle');
    expect(lv.mode).toBe('simulation');
    expect(q(container, 'canvas.of3d-cam-video').hidden).toBe(true);
    lv.dispose();
    expect(container.querySelector('.of3d-cam-live, .of3d-cam-video, .of3d-cam-banner, .of3d-cam-check')).toBeNull();
    expect(p.disposed).toBe(true);
    expect(() => lv.setMode('live')).toThrow(/disposed/);
  });

  it('checks its options', () => {
    const { cams } = setup();
    expect(() => attachLiveVideo({} as never, { sources: {} })).toThrow(/layer must be a CameraLayer/);
    expect(() => attachLiveVideo(cams, { sources: {}, wobble: 1 } as never)).toThrow(/unknown option "wobble"/);
    expect(() => attachLiveVideo(cams, { sources: { nope: hostSource() } })).toThrow(/sources has "nope", which is not a camera here/);
    expect(() => attachLiveVideo(cams, { sources: {}, staleMs: 5 })).toThrow(/staleMs must be/);
    expect(() => attachLiveVideo(cams, { sources: 7 as never })).toThrow(/sources must be/);
  });
});

describe('where the camera bar and the banner go', () => {
  // jsdom has no layout: give the bar and the banner sizes (as a browser would
  // measure them), and read back where the library put them.
  const SIZES: Record<string, [number, number]> = { 'of3d-cam-bar': [760, 36], 'of3d-cam-banner': [430, 28] };
  const sizeOf = (el: HTMLElement): [number, number] => {
    const s = SIZES[[...el.classList].find((c) => c in SIZES) ?? ''];
    if (!s) return [0, 0];
    const max = parseFloat(el.style.maxWidth);
    // A bar wider than its max-width wraps onto a second row.
    return Number.isFinite(max) && s[0] > max ? [max, s[1] * 2] : s;
  };
  let restore: (() => void) | null = null;
  beforeAll(() => {
    const proto = HTMLElement.prototype;
    const w = Object.getOwnPropertyDescriptor(proto, 'offsetWidth')!;
    const h = Object.getOwnPropertyDescriptor(proto, 'offsetHeight')!;
    Object.defineProperty(proto, 'offsetWidth', { configurable: true, get(this: HTMLElement) { return sizeOf(this)[0]; } });
    Object.defineProperty(proto, 'offsetHeight', { configurable: true, get(this: HTMLElement) { return sizeOf(this)[1]; } });
    restore = () => {
      Object.defineProperty(proto, 'offsetWidth', w);
      Object.defineProperty(proto, 'offsetHeight', h);
    };
  });
  afterAll(() => restore?.());

  const rectOf = (el: HTMLElement) => {
    const [w, h] = sizeOf(el);
    const left = parseFloat(el.style.left);
    const top = parseFloat(el.style.top);
    return { left, top, right: left + w, bottom: top + h };
  };
  type R = ReturnType<typeof rectOf>;
  const inside = (r: R, w: number, h: number) => r.left >= 0 && r.top >= 0 && r.right <= w && r.bottom <= h;
  const overlap = (a: R, b: R) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

  for (const position of [undefined, 'bottom', 'top'] as const) {
    it(`bar ${position ?? '(default)'}: inside the view, and the banner beside it without overlapping`, async () => {
      const container = document.createElement('div');
      Object.defineProperty(container, 'clientWidth', { value: W });
      Object.defineProperty(container, 'clientHeight', { value: H });
      document.body.append(container);
      const sim = new Simulation({ seed: 7 });
      buildScenario(sim, cameraSiteScenario());
      const v = new FlowView({ container, source: sim, renderer: stubRenderer() as never, autoplay: false, reducedMotion: true });
      views.push(v);
      const cams = attachCameras(v, recordedCamerasFile(), { scenario: cameraSiteScenario(), ...(position ? { barPosition: position } : {}) });
      const { lv, t } = live(cams);
      await cams.enter(RECORDED_CAMERA);
      lv.setMode('live');
      t.advance(700); // never a frame: the banner says so
      const bar = q(container, '.of3d-cam-bar');
      const banner = q(container, '.of3d-cam-banner');
      expect(banner.hidden).toBe(false);
      const b = rectOf(bar);
      const n = rectOf(banner);
      expect(inside(b, W, H)).toBe(true);
      expect(inside(n, W, H)).toBe(true);
      expect(overlap(b, n)).toBe(false);
      if (position === 'top') {
        expect(b.top).toBe(10);
        expect(n.top).toBe(b.bottom + 8);
      } else {
        expect(b.bottom).toBe(H - 10);
        expect(n.bottom).toBe(b.top - 8); // just above the bar
      }
      // Centred.
      expect(Math.abs(b.left + b.right - W)).toBeLessThanOrEqual(1);
      expect(Math.abs(n.left + n.right - W)).toBeLessThanOrEqual(1);
      expect(cams.placeBar()).toMatchObject({ position: position ?? 'bottom' });
    });
  }

  it('a narrow view: the bar wraps within it, and the banner still clears it', async () => {
    const container = document.createElement('div');
    Object.defineProperty(container, 'clientWidth', { value: 520 });
    Object.defineProperty(container, 'clientHeight', { value: 400 });
    document.body.append(container);
    const sim = new Simulation({ seed: 7 });
    buildScenario(sim, cameraSiteScenario());
    const v = new FlowView({ container, source: sim, renderer: stubRenderer() as never, autoplay: false, reducedMotion: true });
    views.push(v);
    const cams = attachCameras(v, recordedCamerasFile(), { scenario: cameraSiteScenario() });
    const { lv, t } = live(cams);
    await cams.enter(RECORDED_CAMERA);
    lv.setMode('live');
    t.advance(700);
    const b = rectOf(q(container, '.of3d-cam-bar'));
    const n = rectOf(q(container, '.of3d-cam-banner'));
    expect(b).toEqual({ left: 10, top: 400 - 72 - 10, right: 510, bottom: 390 });
    expect(inside(n, 520, 400)).toBe(true);
    expect(overlap(b, n)).toBe(false);
  });

  it('refuses another bar position', () => {
    const { v } = setup();
    expect(() => attachCameras(v, recordedCamerasFile(), { barPosition: 'left' as never })).toThrow(/barPosition must be 'top' or 'bottom', got "left"/);
  });
});

describe('the recorded twin over MJPEG, from the local test server', () => {
  let server: CameraServer;
  beforeAll(async () => {
    server = await startCameraServer();
    const sim = new Simulation({ seed: 7 });
    buildScenario(sim, cameraSiteScenario());
    const file = recordedCamerasFile();
    const { pose, lens } = recordedCamera(file);
    const frames = [0, 1, 2].map((k) => encodePng(renderCameraFrame(sim, file, pose, lens, 160, 90, { seed: k }), 160, 90));
    server.stream('rec', { frames, fps: 20, stallAfter: 6 });
  });
  afterAll(() => server.close());

  it('plays in the switch, and falls back when the stream stalls', async () => {
    const { cams, container } = setup();
    const t = new ManualTimers();
    const { p, painter } = recordingPainter();
    // jsdom's AbortSignal is not Node's: this test's fetch leaves it out (a browser's fetch takes it).
    const src = mjpegSource({ url: `${server.url}/stream/rec`, staleMs: 250, fetch: (u, i) => fetch(u, { ...i, signal: undefined }), decode: async (b) => ({ image: decodePng(b) as never, width: 160, height: 90 }) });
    const lv = attachLiveVideo(cams, { sources: { [RECORDED_CAMERA]: src }, painter: () => painter, timers: t });
    await cams.enter(RECORDED_CAMERA);
    lv.setMode('live');
    const until = async (f: () => boolean, what: string) => {
      for (let i = 0; i < 300 && !f(); i++) await new Promise((r) => setTimeout(r, 10));
      if (!f()) throw new Error(`timed out: ${what}`);
    };
    await until(() => src.state === 'live', 'live');
    t.t = performance.now();
    lv.step();
    expect(lv.shown).toBe('live');
    expect(p.draws.at(-1)).toMatchObject({ width: 160, height: 90 });
    await until(() => src.state === 'stalled', 'stalled');
    t.t = performance.now();
    lv.step();
    expect(lv.shown).toBe('simulation');
    expect(q(container, '.of3d-cam-banner').textContent).toMatch(/^Live video unavailable \(no new frame for 0\.\d s\): showing the simulation\.$/);
    lv.dispose();
  });
});

describe("the picture's geometry, check mode and lining up", () => {
  it('finds the video pixel and the model point under the pointer', async () => {
    const { cams } = setup();
    const { lv } = live(cams);
    await cams.enter(RECORDED_CAMERA);
    const pose = cams.poseOf(RECORDED_CAMERA);
    const lens = cams.lensOf(RECORDED_CAMERA);
    for (const w of [[-3, 0, 7], [-2, 0, 0], [-6, 0, -1]] as CameraPoint[]) {
      const [cx, cy] = clientOf(cams, RECORDED_CAMERA, w);
      const want = projectCamera(pose, lens, w)!;
      const got = lv.videoPixelAt(cx, cy)!;
      expect(got[0]).toBeCloseTo(want.u, 6);
      expect(got[1]).toBeCloseTo(want.v, 6);
      const m = lv.modelPointAt(cx, cy)!;
      for (let k = 0; k < 3; k++) expect(m[k]!).toBeCloseTo(w[k]!, 6);
    }
    expect(lv.videoPixelAt(-5000, -5000)).toBeNull();
    // Behind a rack from here: the point clicked is on the rack, along the same line of sight.
    const [bx, by] = clientOf(cams, RECORDED_CAMERA, [12, 0, 7]);
    const onRack = lv.modelPointAt(bx, by)!;
    expect(onRack[1]).toBeGreaterThan(1);
    const a = toCamera(pose, onRack);
    const b = toCamera(pose, [12, 0, 7]);
    expect(a[0] / a[2]).toBeCloseTo(b[0] / b[2], 9);
    expect(a[1] / a[2]).toBeCloseTo(b[1] / b[2], 9);
    // Check mode: the boxes' edges, in overlay pixels.
    const lines = lv.checkOutlines(640, 360);
    const t = frustumTangents(lens);
    const want = projectOutlines(equipmentBoxes(cams.view.sim, lv.file), pose, lens, { distorted: false }).flatMap((b) => b.lines.map((l) => l.map(([u, v]) => overlayPixel(t, 640, 360, (u - lens.cx) / lens.fx, (v - lens.cy) / lens.fy))));
    expect(lines).toEqual(want);
    lv.setCheck(true);
    expect(lv.check).toBe(true);
  });

  it('the Line up panel: pairs of clicks, Solve with the error in pixels, Save into the cameras file', async () => {
    const { cams, container } = setup();
    const saved: CamerasFile[] = [];
    const { lv, host, t } = live(cams, { onAlign: (f) => void saved.push(f) });
    await cams.enter(RECORDED_CAMERA);
    frame(host);
    q(container, '[data-role=line-up]').click();
    const panel = q(container, '.of3d-cam-align');
    expect(panel.getAttribute('role')).toBe('dialog');
    expect(lv.mode).toBe('live');
    const click = (x: number, y: number) => container.dispatchEvent(new MouseEvent('click', { clientX: x, clientY: y, bubbles: true }));
    const pts: CameraPoint[] = [[-4, 0, 0], [4, 0, 0], [8, 0, 4], [0, 0, 8], [-8, 0, 4], [4, 0.0, 8]];
    for (const w of pts) {
      t.advance(16);
      const [x, y] = clientOf(cams, RECORDED_CAMERA, w);
      click(x, y); // in the video
      expect(lv.mode).toBe('simulation');
      expect(q(panel, '[data-role=say]').textContent).toMatch(/same point in the model/);
      click(x, y); // in the model
      expect(lv.mode).toBe('live');
    }
    expect(panel.querySelectorAll('li')).toHaveLength(6);
    expect((q(panel, '[data-role=save]') as HTMLButtonElement).disabled).toBe(true);
    q(panel, '[data-role=solve]').click();
    expect(q(panel, '[data-role=say]').textContent).toBe('6 pairs: the pictures match to 0.00 px.');
    expect(panel.querySelector('li')!.textContent).toMatch(/: 0\.00 px$/);
    q(panel, '[data-role=save]').click();
    expect(container.querySelector('.of3d-cam-align')).toBeNull();
    expect(saved).toHaveLength(1);
    const cam = saved[0]!.list.find((c) => c.id === RECORDED_CAMERA)!;
    expect(cam.alignment!.points).toHaveLength(6);
    expect(cam.alignment!.error).toBe(0);
    expect(cams.cameras.find((c) => c.id === RECORDED_CAMERA)).toBe(cam);
  });

  it('saving a pose solved from the real picture moves the camera to where it really is', async () => {
    const { cams } = setup();
    const { lv } = live(cams);
    await cams.enter(RECORDED_CAMERA);
    const { lens } = recordedCamera();
    const real = truePose(cams.cameras.find((c) => c.id === RECORDED_CAMERA)!);
    const pts = floorMarkCorners([-4, 0, 4, 8], [0, 4, 8]).flatMap((w) => {
      const q2 = projectCamera(real, lens, w);
      return q2 && q2.u > 0 && q2.v > 0 && q2.u < 640 && q2.v < 360 ? [{ image: [q2.u, q2.v] as [number, number], world: w }] : [];
    });
    const sol = lv.solve(pts);
    expect(sol.rms).toBeLessThan(1e-3);
    lv.saveAlignment(sol, pts);
    const now = cams.poseOf(RECORDED_CAMERA);
    expect(Math.hypot(now.position[0] - real.position[0], now.position[1] - real.position[1], now.position[2] - real.position[2])).toBeLessThan(1e-3);
    // The view moved with it.
    expect(cams.view.perspective.position.toArray().map((x) => Math.round(x * 1000) / 1000)).toEqual(now.position.map((x) => Math.round(x * 1000) / 1000));
    expect(solveCameraPose(pts, lens).rms).toBeLessThan(1e-3);
  });

  it('"sync on this event" sets the delay from a picked frame and the twin time, and saves it', async () => {
    const { cams } = setup();
    const saved: CamerasFile[] = [];
    const { lv, host, t } = live(cams, { onAlign: (f) => void saved.push(f) });
    await cams.enter(RECORDED_CAMERA);
    lv.setMode('live');
    // The frame on screen shows the moment the twin reaches 12 s, delivered 0.4 s late.
    frame(host, { wallTime: lv.epoch + (12 + 0.4) * 1000 });
    t.advance(16);
    expect(lv.syncOnEvent(12)).toBeCloseTo(0.4, 9);
    expect(lv.frameSimTime()).toBeCloseTo(12, 9);
    lv.saveDelay();
    expect(saved.at(-1)!.list.find((c) => c.id === RECORDED_CAMERA)!.alignment!.delay).toBeCloseTo(0.4, 9);
    lv.setDelay(1.5);
    expect(lv.delayOf(RECORDED_CAMERA)).toBe(1.5);
    expect(() => lv.setDelay(Number.NaN)).toThrow(/seconds/);
  });

  it("a recording follows the twin's time, speed and pause", async () => {
    const { cams, sim } = setup();
    const video = new FakeVideo();
    const t = new ManualTimers();
    const rec = fileSource({ url: '/rec.mp4', start: '2026-12-01T08:00:30Z', video: video as never, timers: t });
    const { painter } = recordingPainter();
    // The twin's time 0 is 08:00:00, so the recording starts at the twin's 30 s.
    const lv = attachLiveVideo(cams, { sources: { [RECORDED_CAMERA]: rec }, painter: () => painter, timers: t, epoch: Date.parse('2026-12-01T08:00:00Z') });
    await cams.enter(RECORDED_CAMERA);
    lv.setMode('blend');
    video.duration = 120;
    video.frameAt(0);
    sim.advanceTo(40);
    t.advance(300);
    expect(video.currentTime).toBeCloseTo(10, 6);
    expect(video.paused).toBe(true);
    expect(video.playbackRate).toBe(cams.view.speed);
    expect(lv.shown).toBe('blend');
    t.advance(5000);
    // Paused on purpose: still shown (it is a recording, labelled so), not a stall.
    expect(lv.shown).toBe('blend');
    expect(q(cams.container, '.of3d-cam-live em').textContent).toBe('Recording');
  });
});

describe('video never leaves the page', () => {
  const STREAM = 'mjpeg:https://gw.example.test/site-cam-path-77/stream';
  const withStream = () => {
    const f = recordedCamerasFile(STREAM);
    return f;
  };

  it('the overlay is its own element, never the view canvas, and marked private', async () => {
    const { cams, container } = setup(withStream());
    const { lv, host, t } = live(cams);
    await cams.enter(RECORDED_CAMERA);
    lv.setMode('live');
    frame(host);
    t.advance(16);
    const video = q(container, 'canvas.of3d-cam-video');
    expect(video).not.toBe(cams.view.renderer.domElement);
    expect(cams.view.renderer.domElement.contains(video)).toBe(false);
    expect(video.dataset.of3dPrivate).toBe('video');
    expect(q(container, 'canvas.of3d-cam-check').dataset.of3dPrivate).toBe('video');
  });

  it('exports, USD and the assistant carry no video, token or frame; page bundles drop the stream address', async () => {
    const { cams } = setup(withStream());
    const { lv, host, t } = live(cams);
    await cams.enter(RECORDED_CAMERA);
    lv.setMode('live');
    frame(host);
    t.advance(16);
    lv.syncOnEvent(1);
    const file = lv.saveDelay();
    const saved = exportCameras(file, { includeSensitive: true });
    expect(saved).toContain(STREAM); // a saved file keeps its (credential-free) stream reference
    expect(saved).not.toMatch(/data:|blob:|"tag"|frame/);
    expect(exportCameras(file, { includeStreams: false })).not.toContain('site-cam-path-77');
    expect(camerasStageUsda(file, { includeSensitive: true, sim: cams.view.sim })).not.toContain('site-cam-path-77');
    const answer = JSON.stringify(cameraCoverageAnswer({ cell: 2 }, { scenario: cameraSiteScenario(), cameras: file, includeSensitive: true }));
    expect(answer).not.toContain('site-cam-path-77');
    expect(answer).not.toMatch(/data:|blob:/);
  });

  describe('in a share session', () => {
    afterEach(() => vi.useRealTimers());
    it('sends which camera, never its stream, token or frames', async () => {
      vi.useFakeTimers({ toFake: ['performance', 'setInterval', 'clearInterval'] });
      const w = new World();
      const a = w.join('a');
      const b = w.join('b');
      w.advance(3000);
      const { v, cams } = setup(withStream());
      const { lv, host, t } = live(cams);
      const detach = attachView(a, v, {});
      a.present();
      await cams.enter(RECORDED_CAMERA);
      lv.setMode('blend');
      frame(host);
      t.advance(16);
      expect(lv.shown).toBe('blend');
      vi.advanceTimersByTime(200);
      v.speed = 2;
      w.advance(400);
      const sent = w.log.filter((m) => m.from === 'a').map((m) => m.text).join('\n');
      expect(sent).toContain('"camera"');
      for (const leak of ['site-cam-path-77', 'gw.example.test', '"tag"', 'data:', 'blob:', 'blend', 'mjpeg']) expect(sent).not.toContain(leak);
      detach();
      a.close();
      b.close();
    });
  });
});

export type { LiveVideo };
