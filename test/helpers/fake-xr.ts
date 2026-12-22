// A small fake of WebXR for tests without a headset: navigator.xr, an
// XRSession whose frames the test steps by hand, reference spaces with
// offsets, a head and controllers the test places, and a renderer stub
// carrying three.js's real WebXRManager (the part of WebGLRenderer that runs
// XR), so openflow3d/xr is tested against three's own session handling.
import { Matrix4, PerspectiveCamera, Quaternion, Vector3 } from 'three';
// three's build does not export it; its source does (a second copy of a few three classes, which is fine here).
import { WebXRManager } from 'three/src/renderers/webxr/WebXRManager.js';

type Listener = (e: { type: string; [k: string]: unknown }) => void;

class Events {
  private readonly ls = new Map<string, Listener[]>();
  addEventListener(type: string, fn: Listener): void {
    this.ls.set(type, [...(this.ls.get(type) ?? []), fn]);
  }
  removeEventListener(type: string, fn: Listener): void {
    this.ls.set(type, (this.ls.get(type) ?? []).filter((f) => f !== fn));
  }
  dispatchEvent(e: { type: string; [k: string]: unknown }): void {
    for (const f of [...(this.ls.get(e.type) ?? [])]) f(e);
  }
  count(type: string): number {
    return this.ls.get(type)?.length ?? 0;
  }
}

/** XRRigidTransform: position then orientation, as a matrix. */
export class FakeRigidTransform {
  readonly matrix: Matrix4;
  constructor(
    readonly position: { x: number; y: number; z: number; w?: number },
    readonly orientation: { x: number; y: number; z: number; w: number },
  ) {
    this.matrix = new Matrix4().compose(new Vector3(position.x, position.y, position.z), new Quaternion(orientation.x, orientation.y, orientation.z, orientation.w), new Vector3(1, 1, 1));
  }
}

/** A reference space: its origin in the root (the device's tracking) space. */
export class FakeSpace {
  constructor(
    readonly origin: Matrix4,
    readonly type: string,
  ) {}
  getOffsetReferenceSpace(t: FakeRigidTransform): FakeSpace {
    return new FakeSpace(this.origin.clone().multiply(t.matrix), this.type);
  }
}

const transform = (m: Matrix4) => {
  const p = new Vector3();
  const q = new Quaternion();
  m.decompose(p, q, new Vector3());
  return { matrix: Float32Array.from(m.elements), position: { x: p.x, y: p.y, z: p.z, w: 1 }, orientation: { x: q.x, y: q.y, z: q.z, w: q.w } };
};

/** A pose matrix from a position and a direction to look along (−z of the pose points along `dir`). */
export function poseLooking(at: { x: number; y: number; z: number }, dir: { x: number; y: number; z: number }): Matrix4 {
  // three's lookAt points +z from the target to the eye: target `dir` from the origin points −z along it.
  const m = new Matrix4().lookAt(new Vector3(0, 0, 0), new Vector3(dir.x, dir.y, dir.z), new Vector3(0, 1, 0));
  m.setPosition(at.x, at.y, at.z);
  return m;
}

/** An input source: a controller (with a thumbstick) or a hand, placed in the root space by the test. */
export class FakeInput {
  pose = new Matrix4();
  readonly targetRaySpace: { input: FakeInput } = { input: this };
  readonly gamepad = { axes: [0, 0, 0, 0], buttons: [] as unknown[] };
  readonly targetRayMode = 'tracked-pointer';
  readonly profiles: string[] = [];
  constructor(readonly handedness: 'left' | 'right') {}
}

export class FakeFrame {
  constructor(readonly session: FakeSession) {}
  getViewerPose(space: FakeSpace) {
    const m = space.origin.clone().invert().multiply(this.session.head);
    const t = transform(m);
    return { transform: t, views: [{ transform: t, projectionMatrix: Float32Array.from(this.session.projection.elements) }], emulatedPosition: false };
  }
  getPose(space: { input?: FakeInput; hit?: Matrix4 }, base: FakeSpace) {
    const src = space.input?.pose ?? space.hit;
    if (!src) return null;
    return { transform: transform(base.origin.clone().invert().multiply(src)), emulatedPosition: false };
  }
  getHitTestResults(_src: unknown) {
    const hit = this.session.hit;
    return hit ? [{ getPose: (base: FakeSpace) => this.getPose({ hit }, base) }] : [];
  }
}

export class FakeSession extends Events {
  /**
   * The head in the root space, looking along −z. Default: standing at the
   * origin, 1.6 m up; on a device with only a 'local' space (no floor level),
   * at that space's origin, as a 'local' origin is where the head starts.
   */
  head: Matrix4;
  /** Where hit testing meets a surface (AR), in the root space; null: nothing. */
  hit: Matrix4 | null = null;
  readonly projection = new PerspectiveCamera(90, 1, 0.05, 2000).projectionMatrix;
  readonly inputSources: FakeInput[] = [];
  readonly enabledFeatures: string[] = [];
  environmentBlendMode = 'opaque';
  visibilityState = 'visible';
  renderState: Record<string, unknown> = {};
  ended = false;
  hitSources = 0;
  private raf = new Map<number, (t: number, f: FakeFrame) => void>();
  private next = 1;

  constructor(
    readonly mode: string,
    readonly init: unknown,
    readonly spaces: readonly string[],
  ) {
    super();
    this.head = spaces.includes('local-floor') ? new Matrix4().makeTranslation(0, 1.6, 0) : new Matrix4();
  }

  requestAnimationFrame(fn: (t: number, f: FakeFrame) => void): number {
    const id = this.next++;
    this.raf.set(id, fn);
    return id;
  }
  cancelAnimationFrame(id: number): void {
    this.raf.delete(id);
  }
  /** Run one XR frame at `time` ms (what the browser does about 72-120 times a second). */
  frame(time: number): void {
    const fns = [...this.raf.values()];
    this.raf.clear();
    const f = new FakeFrame(this);
    for (const fn of fns) fn(time, f);
  }
  get waiting(): number {
    return this.raf.size;
  }
  async requestReferenceSpace(type: string): Promise<FakeSpace> {
    if (!this.spaces.includes(type) && type !== 'viewer') throw Object.assign(new Error(`${type} not supported`), { name: 'NotSupportedError' });
    return new FakeSpace(new Matrix4(), type);
  }
  async requestHitTestSource(_o: unknown) {
    this.hitSources++;
    return { cancel: () => this.hitSources-- };
  }
  updateRenderState(s: Record<string, unknown>): void {
    Object.assign(this.renderState, s);
  }
  async end(): Promise<void> {
    if (this.ended) throw Object.assign(new Error('ended'), { name: 'InvalidStateError' });
    this.ended = true;
    this.dispatchEvent({ type: 'end', session: this });
  }
  /** Connect an input source (as a device does when a controller wakes). */
  connect(input: FakeInput): void {
    this.inputSources.push(input);
    this.dispatchEvent({ type: 'inputsourceschange', added: [input], removed: [], session: this });
  }
  /** Pull an input source's trigger: three's manager turns it into a 'select' on its controller. */
  select(input: FakeInput, time: number): void {
    this.dispatchEvent({ type: 'select', inputSource: input, frame: new FakeFrame(this) });
    void time;
  }
  squeeze(input: FakeInput): void {
    this.dispatchEvent({ type: 'squeeze', inputSource: input, frame: new FakeFrame(this) });
  }
}

/** navigator.xr. */
export class FakeXRSystem {
  sessions: FakeSession[] = [];
  constructor(
    readonly modes: readonly string[] = ['immersive-vr'],
    readonly spaces: readonly string[] = ['local', 'local-floor'],
  ) {}
  async isSessionSupported(mode: string): Promise<boolean> {
    return this.modes.includes(mode);
  }
  async requestSession(mode: string, init?: unknown): Promise<FakeSession> {
    if (!this.modes.includes(mode)) throw Object.assign(new Error(`${mode} not supported`), { name: 'NotSupportedError' });
    // As the WebXR spec says: one immersive session at a time.
    if (this.sessions.some((x) => !x.ended)) throw Object.assign(new Error('an immersive session is already active'), { name: 'InvalidStateError' });
    const s = new FakeSession(mode, init, this.spaces);
    this.sessions.push(s);
    return s;
  }
  get session(): FakeSession {
    return this.sessions[this.sessions.length - 1]!;
  }
}

/** The globals three's manager looks for. Returns a function that removes them. */
export function installXRGlobals(): () => void {
  const g = globalThis as Record<string, unknown>;
  const before = { XRWebGLLayer: g.XRWebGLLayer, XRRigidTransform: g.XRRigidTransform };
  g.XRRigidTransform = FakeRigidTransform;
  g.XRWebGLLayer = class {
    framebufferWidth = 1832;
    framebufferHeight = 1920;
    framebuffer = {};
    ignoreDepthValues = false;
    getViewport() {
      return { x: 0, y: 0, width: 1832, height: 1920 };
    }
  };
  return () => Object.assign(g, before);
}

/**
 * A renderer that draws nothing, enough for FlowView in jsdom, with three's
 * real WebXRManager as `xr` and the parts of WebGLRenderer that run it: the
 * animation loop goes to the session while presenting, and render() takes the
 * XR camera as WebGLRenderer does. `draws` counts render calls, with the
 * camera each used.
 */
export function xrRenderer() {
  const canvas = document.createElement('canvas');
  const size = { w: 640, h: 480, ratio: 2 };
  const draws: { presenting: boolean; camera: unknown }[] = [];
  const sizes: [number, number][] = [];
  let target: unknown = null;
  const gl = { getContextAttributes: () => ({ xrCompatible: true, antialias: true, depth: true, stencil: false, alpha: false }), makeXRCompatible: async () => {} };
  const r: Record<string, unknown> = {
    domElement: canvas,
    shadowMap: { enabled: false, type: 0 },
    info: { render: { calls: 0, triangles: 0 } },
    outputColorSpace: '',
    toneMapping: 0,
    draws,
    sizes,
    size,
    setPixelRatio(v: number) {
      size.ratio = v;
    },
    getPixelRatio: () => size.ratio,
    setSize(w: number, h: number) {
      if ((r.xr as WebXRManager).isPresenting) return; // as WebGLRenderer: no resizing while presenting
      size.w = w;
      size.h = h;
      sizes.push([w, h]);
    },
    getSize(v: { set(x: number, y: number): unknown }) {
      return v.set(size.w, size.h);
    },
    getRenderTarget: () => target,
    setRenderTarget(t: unknown) {
      target = t;
    },
    setRenderTargetFramebuffer() {},
    render(scene: { updateMatrixWorld(): void }, camera: { updateMatrixWorld(): void }) {
      const xr = r.xr as WebXRManager;
      scene.updateMatrixWorld();
      const presenting = xr.enabled && xr.isPresenting;
      let cam: unknown = camera;
      if (presenting) {
        if (xr.cameraAutoUpdate) xr.updateCamera(camera as never);
        cam = xr.getCamera();
      }
      draws.push({ presenting, camera: cam });
    },
    loop: null as unknown,
    setAnimationLoop(fn: unknown) {
      r.loop = fn;
      (r.xr as WebXRManager).setAnimationLoop(fn as never);
    },
    dispose() {
      r.disposed = true;
    },
  };
  r.xr = new WebXRManager(r as never, gl as never);
  return r as never as import('three').WebGLRenderer & { draws: typeof draws; sizes: typeof sizes; size: typeof size; loop: unknown; disposed?: boolean };
}
