/**
 * A WebGL2 context that draws nothing but counts what is created and deleted,
 * so a test can see GPU resources left behind (buffers, textures, framebuffers…)
 * with a real three.js WebGLRenderer in jsdom.
 */
import { WebGLRenderer } from 'three';

export interface GLCounts {
  buffers: number;
  textures: number;
  framebuffers: number;
  renderbuffers: number;
  vertexArrays: number;
  programs: number;
}

const KINDS = { Buffer: 'buffers', Texture: 'textures', Framebuffer: 'framebuffers', Renderbuffer: 'renderbuffers', VertexArray: 'vertexArrays', Program: 'programs' } as const;

export function fakeWebGL(): { gl: WebGL2RenderingContext; live: GLCounts } {
  const live: GLCounts = { buffers: 0, textures: 0, framebuffers: 0, renderbuffers: 0, vertexArrays: 0, programs: 0 };
  // Constants: a distinct number per name (three uses them as keys and compares them).
  const consts = new Map<string, number>();
  const names = new Map<number, string>();
  const constant = (k: string) => {
    let n = consts.get(k);
    if (n === undefined) {
      n = 0x1000 + consts.size;
      consts.set(k, n);
      names.set(n, k);
    }
    return n;
  };
  const canvas = document.createElement('canvas');
  const fns: Record<string, (...a: unknown[]) => unknown> = {
    getParameter: (p) => {
      const k = names.get(p as number) ?? '';
      if (k === 'VERSION') return 'WebGL 2.0';
      if (k === 'SHADING_LANGUAGE_VERSION') return 'WebGL GLSL ES 3.00';
      if (k === 'VIEWPORT' || k === 'SCISSOR_BOX') return new Int32Array([0, 0, 300, 150]);
      if (k.startsWith('MAX_')) return 4096;
      return 0;
    },
    getContextAttributes: () => ({ alpha: true, antialias: false, depth: true, stencil: false, premultipliedAlpha: true, preserveDrawingBuffer: false, powerPreference: 'default', failIfMajorPerformanceCaveat: false }),
    getExtension: () => new Proxy({}, { get: (_t, k) => (typeof k === 'string' && /^[A-Z0-9_]+$/.test(k) ? constant(k) : () => {}) }),
    getSupportedExtensions: () => [],
    getShaderPrecisionFormat: () => ({ precision: 23, rangeMin: 127, rangeMax: 127 }),
    getShaderParameter: () => true,
    getProgramParameter: (_p, k) => (names.get(k as number) === 'LINK_STATUS' ? true : 0),
    getShaderInfoLog: () => '',
    getProgramInfoLog: () => '',
    getUniformLocation: () => ({}),
    getAttribLocation: () => -1,
    checkFramebufferStatus: () => constant('FRAMEBUFFER_COMPLETE'),
    isContextLost: () => false,
    getError: () => 0,
    fenceSync: () => ({}),
    clientWaitSync: () => constant('ALREADY_SIGNALED'),
  };
  for (const [kind, field] of Object.entries(KINDS)) {
    fns[`create${kind}`] = () => (live[field]++, {});
    fns[`delete${kind}`] = (x) => {
      if (x) live[field]--;
    };
  }
  const gl = new Proxy({ canvas, drawingBufferWidth: 300, drawingBufferHeight: 150 } as Record<string | symbol, unknown>, {
    get(t, k) {
      if (k in t) return t[k];
      if (typeof k !== 'string') return undefined;
      if (/^[A-Z0-9_]+$/.test(k)) return constant(k);
      return fns[k] ?? (() => {});
    },
  }) as unknown as WebGL2RenderingContext;
  return { gl, live };
}

/** A real three.js renderer over a counting fake context. */
export function countingRenderer(): { renderer: WebGLRenderer; live: GLCounts } {
  const { gl, live } = fakeWebGL();
  const renderer = new WebGLRenderer({ canvas: gl.canvas as HTMLCanvasElement, context: gl });
  return { renderer, live };
}
