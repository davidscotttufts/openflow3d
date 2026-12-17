// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Texture } from 'three';
import { Path, Simulation, Sink, Station, vec3 } from '../src/core/index.js';

// three/webgpu needs a GPU; stand in for its renderer. `webgpuBackend` decides what it reports.
const state = vi.hoisted(() => ({ webgpuBackend: true, made: 0, inits: 0, initError: null as Error | null, noRenderer: false, noPmrem: false, pmrem: [] as object[], options: [] as object[], webgl: 0, last: null as { disposed: boolean; domElement: HTMLCanvasElement } | null }));
// jsdom has no WebGL either: a WebGL fallback gets a renderer that draws nothing.
vi.mock('three', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  WebGLRenderer: class {
    domElement = document.createElement('canvas');
    shadowMap = { enabled: false, type: 0 };
    info = { render: { calls: 0, triangles: 0 } };
    outputColorSpace = '';
    toneMapping = 0;
    constructor() {
      state.webgl++;
    }
    setPixelRatio() {}
    setSize() {}
    render() {}
    dispose() {}
  },
}));
const WebGPURenderer = class {
    domElement = document.createElement('canvas');
    shadowMap = { enabled: false, type: 0 };
    info = { render: { calls: 0, triangles: 0 } };
    outputColorSpace = '';
    toneMapping = 0;
    backend = { isWebGPUBackend: state.webgpuBackend };
    disposed = false;
    constructor(o: object) {
      state.last = this;
      state.made++;
      state.options.push(o);
    }
    async init() {
      state.inits++;
      if (state.initError) throw state.initError;
    }
    setPixelRatio() {}
    setSize() {}
    render() {}
    dispose() {
      this.disposed = true;
      // Like three's: dispose() waits for init() again, so after a failed start it rejects too.
      if (state.initError) return this.init();
    }
  };
const PMREMGenerator = class {
  constructor(renderer: object) {
    state.pmrem.push(renderer);
  }
  fromScene() {
    return { texture: new Texture() };
  }
  dispose() {}
};
vi.mock('three/webgpu', () => ({
  // The standalone build has no WebGPU renderer: `noRenderer` stands in for that.
  get WebGPURenderer() {
    return state.noRenderer ? undefined : WebGPURenderer;
  },
  // three/webgpu has an environment-map generator of its own; an older three may not.
  get PMREMGenerator() {
    return state.noPmrem ? undefined : PMREMGenerator;
  },
}));

const { createFlowView, hasWebGPU } = await import('../src/three/webgpu.js');
const { renderIdPass } = await import('../src/synth/render.js');

function sim() {
  const s = new Simulation();
  const sink = new Sink(s, { id: 'sink' });
  const st = new Station(s, { id: 'st', position: vec3(5, 0.8, 0), processTime: 3, output: sink });
  s.track({ id: 't', path: Path.line(vec3(0, 0.8, 0), vec3(5, 0.8, 0)) }).connect(st);
  return s;
}

function withGpu(on: boolean) {
  if (on) Object.defineProperty(navigator, 'gpu', { value: {}, configurable: true });
  else delete (navigator as { gpu?: unknown }).gpu;
}

afterEach(() => {
  withGpu(false);
  state.made = 0;
  state.inits = 0;
  state.webgpuBackend = true;
  state.initError = null;
  state.noRenderer = false;
  state.options = [];
  state.webgl = 0;
  state.noPmrem = false;
  state.pmrem = [];
});

describe('createFlowView backend selection', () => {
  it('a misspelt backend is a RangeError, not a silent WebGPU attempt', async () => {
    withGpu(true);
    const container = document.createElement('div');
    await expect(createFlowView({ container, source: sim(), autoplay: false, backend: 'vulkan' as 'webgpu' })).rejects.toThrow(
      /createFlowView: backend must be 'auto', 'webgpu' or 'webgl', got "vulkan"/,
    );
    await expect(createFlowView({ container, source: sim(), autoplay: false, backend: 'WebGL' as 'webgl' })).rejects.toThrow(RangeError);
    expect(state.made).toBe(0);
  });

  it('hasWebGPU follows navigator.gpu', () => {
    expect(hasWebGPU()).toBe(false);
    withGpu(true);
    expect(hasWebGPU()).toBe(true);
  });

  it("'auto' with navigator.gpu uses three's WebGPURenderer; dispose removes the canvas it made", async () => {
    withGpu(true);
    const container = document.createElement('div');
    const view = await createFlowView({ container, source: sim(), autoplay: false, lighting: 'studio' });
    expect(view.backend).toBe('webgpu');
    expect(state.made).toBe(1);
    expect(state.inits).toBe(1);
    const canvas = view.renderer.domElement;
    expect(canvas.parentElement).toBe(container);
    // The environment map comes from three/webgpu's own generator, on this renderer (plain three's is WebGL-only).
    expect(state.pmrem).toEqual([view.renderer]);
    expect(view.scene.environment).not.toBeNull();
    expect(view.scene.environmentIntensity).toBe(0.9);
    view.dispose();
    expect((view.renderer as unknown as { disposed: boolean }).disposed).toBe(true);
    expect(canvas.parentElement).toBeNull();
    expect(container.children.length).toBe(0);
  });

  it('without an environment-map generator in three/webgpu, studio lighting still starts', async () => {
    withGpu(true);
    state.noPmrem = true;
    const view = await createFlowView({ container: document.createElement('div'), source: sim(), autoplay: false, lighting: 'studio' });
    expect(view.backend).toBe('webgpu');
    expect(view.scene.environment).toBeNull();
    view.dispose();
  });

  it('renderIdPass says it needs WebGL, not that a function is missing', async () => {
    withGpu(true);
    const view = await createFlowView({ container: document.createElement('div'), source: sim(), autoplay: false });
    expect(() => renderIdPass(view)).toThrow(/renderIdPass needs a WebGL view.*backend 'webgl'/);
    view.dispose();
  });

  it("reports 'webgl' when three's renderer fell back to its WebGL 2 backend", async () => {
    withGpu(true);
    state.webgpuBackend = false;
    const view = await createFlowView({ container: document.createElement('div'), source: sim(), autoplay: false, backend: 'webgpu' });
    expect(view.backend).toBe('webgl');
    view.dispose();
  });

  // What three r187 really does in a browser with navigator.gpu but no adapter:
  // init() resolves, and the renderer runs on its WebGL 2 backend.
  it("'auto' with navigator.gpu but no adapter uses the plain WebGL renderer, with a warning", async () => {
    withGpu(true);
    state.webgpuBackend = false;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const container = document.createElement('div');
    const view = await createFlowView({ container, source: sim(), autoplay: false });
    expect(view.backend).toBe('webgl');
    expect(state.made).toBe(1);
    expect(state.webgl).toBe(1);
    expect(view.renderer).not.toBeInstanceOf(WebGPURenderer);
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/WebGPU could not start \(no WebGPU adapter\); using WebGL/));
    expect(container.querySelectorAll('canvas')).toHaveLength(1);
    warn.mockRestore();
    view.dispose();
  });

  it("'webgpu' with no adapter resolves on three's WebGL 2 backend, says so in backend, and doesn't warn", async () => {
    withGpu(true);
    state.webgpuBackend = false;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const view = await createFlowView({ container: document.createElement('div'), source: sim(), autoplay: false, backend: 'webgpu' });
    expect(view.backend).toBe('webgl');
    expect(view.renderer).toBeInstanceOf(WebGPURenderer);
    expect(state.webgl).toBe(0);
    expect(warn.mock.calls.filter((c) => /WebGPU/.test(String(c[0])))).toEqual([]);
    warn.mockRestore();
    view.dispose();
  });

  it("'webgpu' is honoured without navigator.gpu (three falls back inside)", async () => {
    const view = await createFlowView({ container: document.createElement('div'), source: sim(), autoplay: false, backend: 'webgpu' });
    expect(state.made).toBe(1);
    view.dispose();
  });
});

describe('createFlowView without a GPU (capability paths)', () => {
  it("'auto' falls back to WebGL with a warning when WebGPU fails to start (no adapter)", async () => {
    withGpu(true);
    state.initError = new Error('No WebGPU adapter');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const view = await createFlowView({ container: document.createElement('div'), source: sim(), autoplay: false });
    expect(view.backend).toBe('webgl');
    expect(state.webgl).toBe(1);
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/WebGPU could not start \(No WebGPU adapter\); using WebGL/));
    warn.mockRestore();
    view.dispose();
  });

  it("'webgpu' rejects with a clear error when the renderer can't start", async () => {
    withGpu(true);
    state.initError = new Error('device lost');
    await expect(createFlowView({ container: document.createElement('div'), source: sim(), autoplay: false, backend: 'webgpu' })).rejects.toThrow(
      /createFlowView: WebGPU could not start \(device lost\); use backend 'auto' to fall back to WebGL/,
    );
    expect(state.webgl).toBe(0);
  });

  it('a renderer that failed to start leaves no unhandled rejection behind (its dispose rejects too)', async () => {
    withGpu(true);
    state.initError = new Error('device lost');
    const unhandled: unknown[] = [];
    const proc = (globalThis as unknown as { process: { on(e: string, f: (r: unknown) => void): void; off(e: string, f: (r: unknown) => void): void } }).process;
    const onUnhandled = (r: unknown) => unhandled.push(r);
    proc.on('unhandledRejection', onUnhandled);
    await expect(createFlowView({ container: document.createElement('div'), source: sim(), autoplay: false, backend: 'webgpu' })).rejects.toThrow(/device lost/);
    await new Promise((r) => setTimeout(r, 20));
    proc.off('unhandledRejection', onUnhandled);
    expect(unhandled).toEqual([]);
  });

  it('the backend option is not passed on to FlowView (no unknown-option warning)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const view = await createFlowView({ container: document.createElement('div'), source: sim(), autoplay: false, backend: 'webgl' });
    expect(warn.mock.calls.filter((c) => /unknown option/.test(String(c[0])))).toEqual([]);
    warn.mockRestore();
    view.dispose();
  });

  it('a bad view option after WebGPU started disposes the renderer made for it', async () => {
    withGpu(true);
    const container = document.createElement('div');
    await expect(createFlowView({ container, source: sim(), autoplay: false, speed: -1 })).rejects.toThrow(/speed/);
    expect(state.made).toBe(1);
    expect(state.last!.disposed).toBe(true);
    expect(state.last!.domElement.parentElement).toBeNull();
    expect(container.children.length).toBe(0);
  });

  it("'webgl' never loads the WebGPU renderer, even where the browser has WebGPU", async () => {
    withGpu(true);
    const view = await createFlowView({ container: document.createElement('div'), source: sim(), autoplay: false, backend: 'webgl' });
    expect(view.backend).toBe('webgl');
    expect(state.made).toBe(0);
    expect(state.webgl).toBe(1);
    view.dispose();
  });

  it("'auto' without navigator.gpu uses WebGL without trying WebGPU", async () => {
    const view = await createFlowView({ container: document.createElement('div'), source: sim(), autoplay: false });
    expect(view.backend).toBe('webgl');
    expect(state.made).toBe(0);
    view.dispose();
  });

  it('a build without the WebGPU renderer (the standalone script) uses WebGL', async () => {
    withGpu(true);
    state.noRenderer = true;
    const view = await createFlowView({ container: document.createElement('div'), source: sim(), autoplay: false, backend: 'webgpu' });
    expect(view.backend).toBe('webgl');
    view.dispose();
  });

  it("quality 'low' asks WebGPU for a low-power adapter without antialiasing", async () => {
    withGpu(true);
    (await createFlowView({ container: document.createElement('div'), source: sim(), autoplay: false, quality: 'low' })).dispose();
    (await createFlowView({ container: document.createElement('div'), source: sim(), autoplay: false, quality: 'high' })).dispose();
    expect(state.options).toEqual([
      { antialias: false, powerPreference: 'low-power' },
      { antialias: true, powerPreference: 'high-performance' },
    ]);
  });
});

