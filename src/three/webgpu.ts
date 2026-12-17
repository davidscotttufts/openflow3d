import type { PMREMGenerator, WebGLRenderer } from 'three';
import { pmremFor } from './lighting.js';
import { FlowView, type FlowViewOptions } from './view.js';

export interface CreateViewOptions extends Omit<FlowViewOptions, 'renderer'> {
  /**
   * 'webgpu' (always three's WebGPU renderer: where it gets no WebGPU adapter
   * it runs on its own WebGL 2 backend and `view.backend` is 'webgl'; rejects
   * only if the renderer can't start at all), 'webgl', or 'auto' (WebGPU where
   * the browser has it and an adapter starts, else the plain WebGL renderer,
   * with a warning saying why). Default 'auto'.
   */
  backend?: 'webgpu' | 'webgl' | 'auto';
}

/** True where the browser offers WebGPU. */
export function hasWebGPU(): boolean {
  return typeof navigator !== 'undefined' && 'gpu' in navigator;
}

/**
 * Create a FlowView on WebGPU where the browser has it (three's WebGPURenderer,
 * loaded on demand from `three/webgpu`), else on WebGL. The view is the same
 * either way; `view.backend` says which was used. WebGPU helps most with very
 * large scenes (many draw calls); WebGL stays the default for `new FlowView`.
 * Frame capture for video (`window.render(t)`) uses WebGL.
 */
export async function createFlowView(opts: CreateViewOptions): Promise<FlowView & { backend: 'webgpu' | 'webgl' }> {
  const { backend, ...viewOpts } = opts;
  const want = backend ?? 'auto';
  if (want !== 'auto' && want !== 'webgpu' && want !== 'webgl')
    throw new RangeError(`createFlowView: backend must be 'auto', 'webgpu' or 'webgl', got ${JSON.stringify(want)}`);
  if (want === 'webgl' || (want === 'auto' && !hasWebGPU())) return Object.assign(new FlowView(viewOpts), { backend: 'webgl' as const });
  const mod = (await import('three/webgpu')) as unknown as {
    WebGPURenderer?: new (o: object) => WebGLRenderer & { init(): Promise<void>; backend?: { isWebGPUBackend?: boolean } };
    PMREMGenerator?: typeof PMREMGenerator;
  };
  // The standalone script leaves the WebGPU build out.
  if (!mod.WebGPURenderer) return Object.assign(new FlowView(viewOpts), { backend: 'webgl' as const });
  const low = opts.quality === 'low';
  const r = new mod.WebGPURenderer({ antialias: !low, powerPreference: low ? 'low-power' : 'high-performance' });
  try {
    await r.init();
  } catch (e) {
    // No adapter, a lost device, a blocklisted driver…: 'auto' carries on with WebGL.
    // three's dispose() waits for init() again, so it rejects with the same error (reported below).
    Promise.resolve(r.dispose?.()).catch(() => {});
    const why = e instanceof Error ? e.message : String(e);
    if (want === 'webgpu') throw new Error(`createFlowView: WebGPU could not start (${why}); use backend 'auto' to fall back to WebGL`, { cause: e });
    console.warn(`openflow3d createFlowView: WebGPU could not start (${why}); using WebGL`);
    return Object.assign(new FlowView(viewOpts), { backend: 'webgl' as const });
  }
  // No adapter (navigator.gpu present, but no usable GPU): three's init()
  // doesn't fail, it switches to its own WebGL 2 backend. 'auto' would rather
  // have the plain WebGL renderer, the one new FlowView and video capture use.
  if (want === 'auto' && !r.backend?.isWebGPUBackend) {
    Promise.resolve(r.dispose?.()).catch(() => {});
    console.warn('openflow3d createFlowView: WebGPU could not start (no WebGPU adapter); using WebGL');
    return Object.assign(new FlowView(viewOpts), { backend: 'webgl' as const });
  }
  // The environment map of the 'studio' and 'warehouse' lighting.
  if (mod.PMREMGenerator) pmremFor.set(r, mod.PMREMGenerator);
  let view: FlowView;
  try {
    view = new FlowView({ ...viewOpts, renderer: r });
  } catch (e) {
    // A bad view option: free the renderer made here, then report it.
    r.dispose();
    r.domElement.remove();
    throw e;
  }
  const dispose = view.dispose.bind(view);
  view.dispose = () => {
    dispose();
    r.dispose();
    // The view only removes canvases of renderers it made; this one was made here.
    r.domElement.remove();
  };
  return Object.assign(view, { backend: (r.backend?.isWebGPUBackend ? 'webgpu' : 'webgl') as 'webgpu' | 'webgl' });
}
