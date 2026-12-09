// @vitest-environment jsdom
// Behaviour the round-6 grading found untested (each mutant of it survived the
// suite): reduced motion, the live region, the summary, bottleneck and marker
// ordering, riding, the walk view's taps and frame stamps, and heat on
// equipment that is down.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Plane, Raycaster, Vector2, Vector3 } from 'three';
import { Crew, Path, Simulation, Sink, Source, Station, Timeline, failures, vec3 } from '../src/core/index.js';
import { FlowView, HEAT_DOWN, defaultStrings } from '../src/three/index.js';

function stubRenderer() {
  const canvas = document.createElement('canvas');
  return {
    domElement: canvas,
    setPixelRatio() {},
    setSize() {},
    render() {},
    dispose() {},
    shadowMap: { enabled: false, type: 0 },
    info: { render: { calls: 0, triangles: 0 } },
    outputColorSpace: '',
    toneMapping: 0,
  } as never;
}

function build(sim: Simulation) {
  const sink = new Sink(sim, { id: 'sink' });
  const st = new Station(sim, { id: 'st', position: vec3(5, 0.8, 0), processTime: 3, output: sink });
  const t = sim.track({ id: 't', path: Path.line(vec3(0, 0.8, 0), vec3(5, 0.8, 0)) }).connect(st);
  new Source(sim, { id: 'in', output: t, interval: () => sim.rng.exp(4) });
}

const views: FlowView[] = [];
afterEach(() => {
  while (views.length) views.pop()!.dispose();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** A view with a sized container (jsdom does no layout). Pass `autoplay` to set it; by default it is left out. */
function view(opts: Partial<ConstructorParameters<typeof FlowView>[0]> = {}) {
  const container = document.createElement('div');
  for (const [k, n] of [['clientWidth', 800], ['clientHeight', 600]] as const) Object.defineProperty(container, k, { value: n });
  document.body.append(container);
  let source = opts.source;
  if (!source) {
    const sim = new Simulation({ seed: 3 });
    build(sim);
    source = sim;
  }
  const v = new FlowView({ container, source, renderer: stubRenderer(), ...opts });
  const canvas = v.renderer.domElement;
  canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600, x: 0, y: 0, toJSON() {} }) as DOMRect;
  views.push(v);
  return { v, container };
}

describe('reduced motion', () => {
  it('reducedMotion: true does not start playing by itself and turns camera damping off', () => {
    const { v } = view({ reducedMotion: true });
    expect(v.reducedMotion).toBe(true);
    expect(v.playing).toBe(false);
    expect(v.controls.enableDamping).toBe(false);
    // An explicit autoplay still wins.
    expect(view({ reducedMotion: true, autoplay: true }).v.playing).toBe(true);
  });

  it('without it the view plays and damps the camera', () => {
    const { v } = view({ reducedMotion: false });
    expect(v.playing).toBe(true);
    expect(v.controls.enableDamping).toBe(true);
  });

  it('follows prefers-reduced-motion when the option is left out', () => {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q === '(prefers-reduced-motion: reduce)', media: q }));
    const { v } = view();
    expect(v.reducedMotion).toBe(true);
    expect(v.playing).toBe(false);
    expect(v.controls.enableDamping).toBe(false);
  });
});

describe('screen reader text', () => {
  it('announce clears the live region first, so the same words are read again', async () => {
    const { v, container } = view({ autoplay: false });
    const live = container.querySelector('[aria-live="polite"]')!;
    v.announce('Paused');
    await Promise.resolve();
    expect(live.textContent).toBe('Paused');
    v.announce('Paused');
    expect(live.textContent).toBe('');
    await Promise.resolve();
    expect(live.textContent).toBe('Paused');
  });

  it('summary names equipment that is down', () => {
    const { v } = view({ autoplay: false });
    v.seek(10);
    expect(v.summary()).not.toContain('down');
    failures(v.sim).set('st', true);
    expect(v.summary()).toContain(`${defaultStrings.equipmentDown(['st'])}.`);
  });
});

describe('bottleneck callouts', () => {
  it('max caps how many are shown, busiest first', () => {
    const all = view({ autoplay: false, bottlenecks: { threshold: 0, max: 10 } }).v;
    all.seek(120);
    expect(all.bottlenecks.length).toBeGreaterThan(1);
    const one = view({ autoplay: false, bottlenecks: { threshold: 0, max: 1 } }).v;
    one.seek(120);
    expect(one.bottlenecks).toEqual([all.bottlenecks[0]]);
    const none = view({ autoplay: false, bottlenecks: { threshold: 0, max: 0 } }).v;
    none.seek(120);
    expect(none.bottlenecks).toEqual([]);
  });
});

describe('marker labels', () => {
  it('the nearer of two overlapping labels keeps its place; the farther one moves', () => {
    const source = new Timeline((sim: Simulation) => {
      const sink = new Sink(sim, { id: 'sink' });
      new Source(sim, { id: 'in', output: sink, interval: 4 });
    });
    const { v, container } = view({ autoplay: false, source });
    v.renderAt(1);
    const cam = v.camera;
    const dir = cam.getWorldDirection(new Vector3());
    const at = (d: number) => {
      const p = cam.position.clone().addScaledVector(dir, d);
      return { x: p.x, y: p.y, z: p.z };
    };
    // Same screen point, different depths; the far one comes first by order and by text.
    v.setMarkers(() => [
      { at: at(30), text: 'A far' },
      { at: at(8), text: 'Z near' },
    ]);
    v.renderAt(1);
    const y = (text: string) => {
      const el = ([...container.querySelectorAll('.of3d-marker')] as HTMLElement[]).find((e) => e.textContent === text)!;
      return Number(/translate\(-?\d+px, (-?\d+)px\)/.exec(el.style.transform)![1]);
    };
    expect(y('Z near')).toBe(300);
    expect(y('A far')).toBeLessThan(300 - 20);
  });
});

describe('riding', () => {
  function riderView() {
    const sim = new Simulation({ seed: 3 });
    build(sim);
    const crew = new Crew(sim, { id: 'crew', home: vec3(2, 0, -4), size: 1, speed: 1 });
    crew.request({ at: vec3(8, 0, -4), work: 100 });
    return view({ autoplay: false, source: sim });
  }

  it("hides the ridden body from the camera while riding, and shows it again after", () => {
    const { v } = riderView();
    v.ride('crew/member/0');
    v.renderAt(1);
    const body = (v as unknown as { riderIndex: Map<string, { rider: { object: { traverse(f: (o: { layers: { mask: number } }) => void): void } } }> }).riderIndex.get('crew/member/0')!.rider.object;
    const masks = () => {
      const m: number[] = [];
      body.traverse((o) => m.push(o.layers.mask));
      return [...new Set(m)];
    };
    // Layer 1 only: the camera (layer 0) doesn't draw it.
    expect(masks()).toEqual([2]);
    expect(v.camera.layers.test({ mask: 2 } as never)).toBe(false);
    v.setView('orbit');
    expect(masks()).toEqual([1]);
  });

  it('riding a load: select(null) leaves the ride view', () => {
    const { v } = riderView();
    v.seek(30);
    const id = [...v.sim.loads][0]!.id;
    v.select(id);
    v.setView('ride');
    expect(v.view).toBe('ride');
    expect(v.rider).toBeNull();
    v.select(null);
    expect(v.view).toBe('orbit');
  });
});

describe('walk view', () => {
  it('a tap walks to the point on the level the walker stands on, not on the ground floor', () => {
    const { v } = view({ autoplay: false, reducedMotion: true });
    v.walker.setSurfaces([{ kind: 'deck', x0: -40, z0: -40, x1: 40, z1: 40, y: 3 }]);
    v.walkTo({ x: 0, z: 10 }, 0);
    // Up on the deck.
    v.walker.placeNear(0, 10, 30, 3);
    expect(v.walker.y).toBe(3);
    v.walker.look(0, -0.4);
    (v as unknown as { placeWalkCamera(): void }).placeWalkCamera();
    v.camera.updateMatrixWorld();
    // Where the ray through this pixel meets the deck.
    const ray = new Raycaster();
    ray.setFromCamera(new Vector2(0, -0.5), v.camera);
    const want = ray.ray.intersectPlane(new Plane(new Vector3(0, 1, 0), -3), new Vector3())!;
    expect(want.x).toBeGreaterThan(2);
    (v as unknown as { walkToPointer(x: number, y: number): void }).walkToPointer(400, 450);
    expect(v.walker.y).toBe(3);
    expect(Math.hypot(v.walker.x - want.x, v.walker.z - want.z)).toBeLessThan(0.05);
  });

  it('a frame stamped before the key press never steps the walker backwards', () => {
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (f: FrameRequestCallback) => frames.push(f));
    vi.stubGlobal('cancelAnimationFrame', () => {});
    const { v } = view({ autoplay: false });
    v.walkTo({ x: 0, z: 10 }, 0);
    const x0 = v.walker.x;
    const t0 = performance.now();
    v.walkKey('w', true);
    // The browser's frame stamp can be earlier than performance.now() at the key press.
    frames.shift()!(t0 - 80);
    expect(v.walker.x).toBe(x0);
    frames.shift()!(t0 + 20);
    expect(v.walker.x).toBeGreaterThan(x0);
    v.walkKey('w', false);
  });
});

describe('heat map', () => {
  it('shows equipment that is down in the "down" colour', () => {
    const { v, container } = view({ autoplay: false, heat: 'utilisation' });
    void container;
    v.seek(60);
    const coloured = (hex: number) => {
      let n = 0;
      v.scene.traverse((o) => {
        const m = (o as { material?: { color?: { getHex(): number } } }).material;
        if (o.visible && m && !Array.isArray(m) && m.color?.getHex() === hex) n++;
      });
      return n;
    };
    expect(coloured(HEAT_DOWN)).toBe(0);
    failures(v.sim).set('st', true);
    v.seek(70);
    expect(coloured(HEAT_DOWN)).toBeGreaterThan(0);
  });
});
