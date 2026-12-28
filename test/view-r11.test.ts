// @vitest-environment jsdom
// Round-11 grading findings in the renderer: bottleneck callouts switched on
// while paused, strings entries left undefined, heat maps of a Timeline that
// was already under way, and breaks no test noticed: the film camera's exact
// time, picking the nearest load and the model LOD distance.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PerspectiveCamera, Raycaster, Vector3 } from 'three';
import { boxMesh, writeGlb } from '../src/assets/index.js';
import { Path, Simulation, Sink, Source, Station, Timeline, buildScenario, vec3 } from '../src/core/index.js';
import { FlowView, LoadLayer, defaultStrings, defaultTheme, loadModels } from '../src/three/index.js';
import { clock, resolveStrings } from '../src/three/strings.js';
import { applyCinemaScript } from '../src/cinema/index.js';
import { filmCentreScript, filmCentreSpec } from '../examples/cinema/film.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;

function stubRenderer() {
  const canvas = document.createElement('canvas');
  canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600, x: 0, y: 0, toJSON() {} }) as DOMRect;
  return {
    domElement: canvas,
    setPixelRatio() {},
    setSize() {},
    render: vi.fn(),
    dispose() {},
    shadowMap: { enabled: false, type: 0 },
    capabilities: { maxTextureSize: 16384 },
    info: { render: { calls: 0, triangles: 0 } },
    outputColorSpace: '',
    toneMapping: 0,
    toneMappingExposure: 1,
  };
}

/** Loads on a belt to a busy station. */
function plant(sim: Simulation) {
  const sink = new Sink(sim, { id: 'sink' });
  const st = new Station(sim, { id: 'st', position: vec3(10, 0.8, 0), processTime: 8, output: sink } as Loose);
  const t = sim.track({ id: 't', path: Path.line(vec3(0, 0.8, 0), vec3(10, 0.8, 0)) }).connect(st);
  new Source(sim, { id: 'in', output: t, interval: () => 2 });
}

const views: FlowView[] = [];
afterEach(() => {
  while (views.length) views.pop()!.dispose();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

function view(source: Simulation | Timeline<Loose>, opts: Loose = {}) {
  const container = document.createElement('div');
  for (const [k, n] of [['clientWidth', 800], ['clientHeight', 600]] as const) Object.defineProperty(container, k, { value: n });
  document.body.append(container);
  const renderer = stubRenderer();
  const v = new FlowView({ container, source, renderer: renderer as never, autoplay: false, ...opts });
  views.push(v);
  return { v, container, renderer };
}

describe('bottleneck callouts switched on while paused', () => {
  it('are placed at once, not left at the top-left until the next frame', () => {
    const sim = new Simulation({ seed: 1 });
    plant(sim);
    const { v, container, renderer } = view(sim);
    v.seek(300);
    const frames = renderer.render.mock.calls.length;
    const seen: unknown[] = [];
    v.on('frame', () => seen.push(1));
    v.setBottlenecks({ threshold: 0 });
    const els = [...container.querySelectorAll<HTMLElement>('.of3d-bottleneck')];
    expect(els.length).toBeGreaterThan(0);
    for (const el of els) {
      expect(el.style.display).toBe('block');
      expect(el.style.transform).toMatch(/^translate\(\d+px, \d+px\)/);
    }
    expect(renderer.render.mock.calls.length).toBeGreaterThan(frames);
    expect(seen.length).toBeGreaterThan(0);
  });
});

describe('strings entries left undefined', () => {
  it('stay English (a translation missing that key)', () => {
    const de: Record<string, string | undefined> = { paused: 'Pausiert' };
    const t = resolveStrings({ canvasLabel: de.canvasLabel, paused: de.paused, loadsInSystem: undefined } as Loose, 'test');
    expect(t.canvasLabel).toBe(defaultStrings.canvasLabel);
    expect(t.paused).toBe('Pausiert');
    expect(t.loadsInSystem).toBe(defaultStrings.loadsInSystem);
  });

  it('in a FlowView: the canvas label and the summary are the English ones', () => {
    const sim = new Simulation({ seed: 1 });
    plant(sim);
    const { v, renderer } = view(sim, { strings: { canvasLabel: undefined, paused: undefined, loadsInSystem: undefined } });
    expect(renderer.domElement.getAttribute('aria-label')).toBe(defaultStrings.canvasLabel);
    expect(v.summary()).toBe(`${defaultStrings.time('00:00:00')}. ${defaultStrings.paused}. ${defaultStrings.loadsInSystem(0)}.`);
  });
});

describe('heat maps of a Timeline already under way when the view is made', () => {
  it('are the same at a time however it was reached', () => {
    const tl = new Timeline((s) => plant(s), { seed: 9 });
    tl.seek(80);
    const { v } = view(tl, { heat: 'utilisation', bottlenecks: { threshold: 0, max: 10 } });
    expect(v.time).toBeCloseTo(80, 6);
    v.seek(200);
    const straight = JSON.stringify(v.bottlenecks);
    v.seek(5);
    v.seek(200);
    expect(JSON.stringify(v.bottlenecks)).toBe(straight);
    // And the same as a view made at time 0 and sought to 200.
    const fresh = new Timeline((s) => plant(s), { seed: 9 });
    const { v: w } = view(fresh, { heat: 'utilisation', bottlenecks: { threshold: 0, max: 10 } });
    w.seek(200);
    expect(JSON.stringify(w.bottlenecks)).toBe(straight);
  });
});

describe('the film camera', () => {
  it('follows the exact time asked for, not the simulation step', () => {
    const spec = filmCentreSpec();
    const tl = new Timeline((sim) => buildScenario(sim, spec), { seed: spec.seed, dt: spec.dt, streams: spec.streams });
    const { v } = view(tl);
    const film: Loose = applyCinemaScript(v, filmCentreScript(), { scenario: spec });
    const at = (t: number) => {
      film.cinema.renderAt(t);
      return { sim: v.time, cam: film.cinema.view.camera.position.toArray() as number[] };
    };
    const a = at(95);
    const b = at(95.01);
    // The simulation steps hold one time for both; the camera moves on between them.
    expect(b.sim).toBe(a.sim);
    expect(b.cam).not.toEqual(a.cam);
    // And a time asked for again gives the same camera.
    expect(at(95).cam).toEqual(a.cam);
  }, 30_000);
});

describe('picking', () => {
  it('takes the nearest of two loads on one ray', () => {
    const sim = new Simulation();
    const sink = new Sink(sim, { id: 'sink' });
    const t = sim.track({ id: 't', path: Path.line(vec3(0, 0, 0), vec3(20, 0, 0)) }).connect(sink);
    const loads = [0, 1].map(() => sim.createLoad({}));
    for (const l of loads) {
      t.accept(l);
      sim.run(2);
    }
    const layer = new LoadLayer(defaultTheme, 8, null);
    layer.sync(sim);
    const xs = loads.map((l) => sim.poseOf(l)!.x);
    expect(Math.abs(xs[0]! - xs[1]!)).toBeGreaterThan(1);
    const near = loads[xs[0]! < xs[1]! ? 0 : 1]!;
    const far = loads[xs[0]! < xs[1]! ? 1 : 0]!;
    const y = sim.poseOf(near)!.y + 0.1;
    const ray = new Raycaster(new Vector3(-10, y, 0), new Vector3(1, 0, 0));
    expect(layer.pick(ray)).toBe(near.id);
    // From the other end the other load is nearest.
    ray.set(new Vector3(30, y, 0), new Vector3(-1, 0, 0));
    expect(layer.pick(ray)).toBe(far.id);
  });
});

describe('model LOD', () => {
  it('switches at the given distance, not before and not after', async () => {
    const glb = writeGlb([boxMesh('b', [-30, 0, -20], [30, 30, 20])]);
    const lib = await loadModels({ load: { src: glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength) as ArrayBuffer, lod: [{ distance: 50, src: null }] } });
    const m = lib.forLoad('x')!;
    expect(m.atDistance(49.9)).toBe(m);
    expect(m.atDistance(50)).toBeNull();
    expect(m.atDistance(50.1)).toBeNull();
    // Through the load layer: the camera just inside and just outside 50 m.
    const sim = new Simulation();
    const sink = new Sink(sim, { id: 'sink' });
    const t = sim.track({ id: 't', path: Path.line(vec3(0, 0, 0), vec3(20, 0, 0)) }).connect(sink);
    const l = sim.createLoad({});
    t.accept(l);
    sim.run(1);
    const p = sim.poseOf(l)!;
    const layer = new LoadLayer(defaultTheme, 8, lib);
    const cam = new PerspectiveCamera();
    const at = (d: number) => {
      cam.position.set(p.x, p.y + d, p.z);
      cam.updateMatrixWorld();
      layer.sync(sim, cam);
      return layer.mesh.count; // loads drawn as plain boxes
    };
    expect(at(49.5)).toBe(0);
    expect(at(50.5)).toBe(1);
  });
});

describe('clock', () => {
  it('reads float drift just under a whole second as that second', () => {
    expect(clock(59.9999999)).toBe('00:01:00');
    expect(clock(59.5)).toBe('00:00:59');
  });
});
