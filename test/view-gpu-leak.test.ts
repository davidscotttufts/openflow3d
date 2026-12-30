// @vitest-environment jsdom
// FlowView gives back every GPU resource it made: views made in turn on one
// shared renderer, setModels back and forth, and dispose twice. Counted with a
// real three.js WebGLRenderer over a fake WebGL context (test/helpers/fake-webgl.ts).
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { BoxGeometry, Mesh, MeshStandardMaterial } from 'three';
import { Simulation, buildScenario } from '../src/core/index.js';
import { FlowView, modelLibrary } from '../src/three/index.js';
import { type GLCounts, countingRenderer } from './helpers/fake-webgl.js';

function example(name: string) {
  const spec = JSON.parse(readFileSync(`${process.cwd()}/examples/scenarios/${name}.json`, 'utf8'));
  const sim = new Simulation({ seed: 1, dt: spec.dt });
  buildScenario(sim, spec);
  return sim;
}

function container() {
  const c = document.createElement('div');
  for (const [k, n] of [['clientWidth', 800], ['clientHeight', 600]] as const) Object.defineProperty(c, k, { value: n });
  document.body.append(c);
  return c;
}

afterEach(() => {
  document.body.innerHTML = '';
});

/** Draw a frame now (the view draws on its own only when playing). */
const draw = (v: FlowView) => (v as unknown as { render(): void }).render();

const gpu = (live: GLCounts) => ({ buffers: live.buffers, textures: live.textures, framebuffers: live.framebuffers, renderbuffers: live.renderbuffers, vertexArrays: live.vertexArrays });

describe('FlowView frees its GPU resources', () => {
  for (const batch of ['auto', true, false] as const) {
    it(`views made in turn on one shared renderer leave nothing behind (batch ${batch})`, () => {
      const { renderer, live } = countingRenderer();
      const before = gpu(live);
      for (let i = 0; i < 3; i++) {
        const v = new FlowView({ container: container(), source: example('distribution-centre'), renderer, autoplay: false, batch });
        draw(v);
        expect(live.buffers).toBeGreaterThan(100);
        v.dispose();
        // Instanced meshes' instanceMatrix / instanceColor buffers too.
        expect(gpu(live), `after view ${i + 1}`).toEqual(before);
      }
    });

    it(`setModels back and forth keeps the GPU buffers level and leaves the library's own alone (batch ${batch})`, () => {
      const { renderer, live } = countingRenderer();
      const sim = example('distribution-centre');
      const v = new FlowView({ container: container(), source: sim, renderer, autoplay: false, batch });
      draw(v);
      const geometry = new BoxGeometry(1, 1, 1);
      const material = new MeshStandardMaterial();
      let libFreed = 0;
      geometry.addEventListener('dispose', () => libFreed++);
      material.addEventListener('dispose', () => libFreed++);
      const node = [...sim.nodes][3]!.id;
      const lib = modelLibrary({ load: { src: new Mesh(geometry, material) }, [`node:${node}`]: { src: new Mesh(geometry, material) } });
      const levels: GLCounts[] = [];
      for (let i = 0; i < 4; i++) {
        v.setModels(lib);
        draw(v);
        v.setModels(null);
        draw(v);
        levels.push(gpu(live) as GLCounts);
      }
      expect(levels.slice(1)).toEqual([levels[0], levels[0], levels[0]]);
      expect(libFreed).toBe(0);
      v.dispose();
      // Only the library's own buffers stay: they are the caller's to free.
      const libBuffers = live.buffers;
      expect(libBuffers).toBeLessThanOrEqual(8);
      expect(libFreed).toBe(0);
      // Calling dispose again changes nothing and does not throw.
      v.dispose();
      expect(live.buffers).toBe(libBuffers);
      geometry.dispose();
      material.dispose();
      expect(live.buffers).toBe(0);
    });
  }
});
