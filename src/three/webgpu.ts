import type { WebGLRenderer } from 'three';
import { FlowView, type FlowViewOptions } from './view.js';

export interface CreateViewOptions extends Omit<FlowViewOptions, 'renderer'> {
  /**
   * 'webgpu' (falls back to WebGL 2 inside three's WebGPU renderer where WebGPU
   * is missing; rejects if the renderer can't start at all), 'webgl', or 'auto'
   * (WebGPU where the browser has it, and WebGL if WebGPU fails to start).
   * Default 'auto'.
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
  const want = opts.backend ?? 'auto';
  if (want !== 'auto' && want !== 'webgpu' && want !== 'webgl')
    throw new RangeError(`createFlowView: backend must be 'auto', 'webgpu' or 'webgl', got ${JSON.stringify(want)}`);
  if (want === 'webgl' || (want === 'auto' && !hasWebGPU())) return Object.assign(new FlowView(opts), { backend: 'webgl' as const });
  const mod = (await import('three/webgpu')) as unknown as { WebGPURenderer?: new (o: object) => WebGLRenderer & { init(): Promise<void>; backend?: { isWebGPUBackend?: boolean } } };
  // The standalone script leaves the WebGPU build out.
  if (!mod.WebGPURenderer) return Object.assign(new FlowView(opts), { backend: 'webgl' as const });
  const low = opts.quality === 'low';
  const r = new mod.WebGPURenderer({ antialias: !low, powerPreference: low ? 'low-power' : 'high-performance' });
  try {
    await r.init();
  } catch (e) {
    // No adapter, a lost device, a blocklisted driver…: 'auto' carries on with WebGL.
    r.dispose?.();
    const why = e instanceof Error ? e.message : String(e);
    if (want === 'webgpu') throw new Error(`createFlowView: WebGPU could not start (${why}); use backend 'auto' to fall back to WebGL`, { cause: e });
    console.warn(`openflow3d createFlowView: WebGPU could not start (${why}); using WebGL`);
    return Object.assign(new FlowView(opts), { backend: 'webgl' as const });
  }
  const view = new FlowView({ ...opts, renderer: r });
  const dispose = view.dispose.bind(view);
  view.dispose = () => {
    dispose();
    r.dispose();
    // The view only removes canvases of renderers it made; this one was made here.
    r.domElement.remove();
  };
  return Object.assign(view, { backend: (r.backend?.isWebGPUBackend ? 'webgpu' : 'webgl') as 'webgpu' | 'webgl' });
}
