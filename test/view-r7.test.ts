// @vitest-environment jsdom
// Round-7 grading findings in the renderer: renderAt with level-of-detail load
// models in the ride view, letter keys with Caps Lock, WASD by key position,
// what dispose leaves on a caller's canvas and timeline, a walker whose deck
// is removed, and the gallery's Shift+Tab.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BoxGeometry, InstancedMesh, Mesh, MeshBasicMaterial, Object3D, SphereGeometry } from 'three';
import { Path, Simulation, Sink, Source, Station, Timeline, vec3 } from '../src/core/index.js';
import { FlowView, Walker, defaultTheme, modelLibrary } from '../src/three/index.js';
import { Gallery } from '../src/three/gallery.js';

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
  const st = new Station(sim, { id: 'st', position: vec3(60, 0.8, 0), processTime: 3, output: sink });
  const t = sim.track({ id: 't', path: Path.line(vec3(0, 0.8, 0), vec3(60, 0.8, 0)) }).connect(st);
  new Source(sim, { id: 'in', output: t, interval: () => sim.rng.exp(4) });
}

const views: FlowView[] = [];
afterEach(() => {
  while (views.length) views.pop()!.dispose();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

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
  const v = new FlowView({ container, source, renderer: stubRenderer(), autoplay: false, ...opts });
  views.push(v);
  return v;
}

const press = (v: FlowView, key: string, code = '', type = 'keydown') => v.renderer.domElement.dispatchEvent(new KeyboardEvent(type, { key, code, bubbles: true }));

/** Instance counts of each load mesh, by geometry: which LOD each load got. */
function lodCounts(v: FlowView): string {
  const out: string[] = [];
  v.loads.object.traverse((o) => {
    if (o instanceof InstancedMesh) out.push(`${(o.geometry as { type: string }).type}:${o.count}`);
  });
  return out.join(' ');
}

describe('renderAt with level-of-detail load models', () => {
  it('the same t gives the same LOD choice in the ride view, whatever was drawn before', () => {
    const near = new Mesh(new SphereGeometry(0.3), new MeshBasicMaterial());
    const far = new Mesh(new BoxGeometry(0.3, 0.3, 0.3), new MeshBasicMaterial());
    const models = modelLibrary({ load: { src: near, lod: [{ distance: 6, src: far }] } } as never);
    const v = view({ models, source: new Timeline((sim) => build(sim), { seed: 3 }) });
    v.seek(40);
    v.select([...v.sim.loads].map((l) => l.id).sort((a, b) => a - b)[0]!);
    v.setView('ride');
    expect(v.view).toBe('ride');
    v.renderAt(41);
    v.renderAt(41);
    const first = lodCounts(v);
    v.renderAt(48);
    v.renderAt(41);
    expect(lodCounts(v)).toBe(first);
    // And a single renderAt after a jump already gives it.
    v.renderAt(48);
    const at48 = lodCounts(v);
    v.renderAt(41);
    v.renderAt(48);
    expect(lodCounts(v)).toBe(at48);
  });
});

describe('keyboard', () => {
  it('letter shortcuts work with Caps Lock (upper-case keys)', async () => {
    const v = view();
    v.seek(30);
    press(v, 'K');
    expect(v.playing).toBe(true);
    press(v, 'K');
    expect(v.playing).toBe(false);
    press(v, 'H');
    expect(v.heat).toBe('congestion');
    press(v, 'N');
    expect(v.loads.selectedId).not.toBeNull();
    const first = v.loads.selectedId;
    press(v, 'N');
    press(v, 'P');
    expect(v.loads.selectedId).toBe(first);
    press(v, 'S');
    await Promise.resolve();
    const live = [...document.querySelectorAll('[aria-live]')].map((e) => e.textContent).join(' ');
    expect(live).toMatch(/Time 00:00:30/);
  });

  it('walk letters follow their place on the keyboard (KeyboardEvent.code), so WASD works on AZERTY', () => {
    const v = view();
    v.setView('walk');
    expect(v.view).toBe('walk');
    const held = () => [...(v as unknown as { walkKeys: Set<string> }).walkKeys];
    // AZERTY: the key where W is on QWERTY types "z"; where A is, "q".
    press(v, 'z', 'KeyW');
    press(v, 'q', 'KeyA');
    expect(held().sort()).toEqual(['a', 'w']);
    press(v, 'z', 'KeyW', 'keyup');
    press(v, 'q', 'KeyA', 'keyup');
    expect(held()).toEqual([]);
    // Without a code (synthetic events, walkKey callers), the key is used.
    press(v, 'w');
    expect(held()).toEqual(['w']);
    press(v, 'w', '', 'keyup');
    // AZERTY's "w" key (QWERTY's Z place) is not a walk key.
    press(v, 'w', 'KeyZ');
    expect(held()).toEqual([]);
  });
});

describe('dispose', () => {
  it('gives a caller-owned canvas its own attributes back', () => {
    const renderer = stubRenderer();
    const canvas = (renderer as { domElement: HTMLCanvasElement }).domElement;
    canvas.setAttribute('aria-label', 'My plant');
    const v1 = view({ renderer });
    expect(canvas.getAttribute('role')).toBe('application');
    expect(canvas.getAttribute('aria-describedby')).toMatch(/^of3d-help-/);
    v1.dispose();
    expect(canvas.hasAttribute('tabindex')).toBe(false);
    expect(canvas.hasAttribute('role')).toBe(false);
    expect(canvas.hasAttribute('aria-describedby')).toBe(false);
    expect(canvas.getAttribute('aria-label')).toBe('My plant');
    // A second view without keyboard handling on the same canvas: not focusable, no stale help.
    view({ renderer, keyboard: false });
    expect(canvas.getAttribute('role')).toBe('img');
    expect(canvas.hasAttribute('tabindex')).toBe(false);
    expect(canvas.hasAttribute('aria-describedby')).toBe(false);
  });

  it("removes the view's build hook from a shared Timeline; views of one timeline share one hook", () => {
    const tl = new Timeline((sim) => build(sim), { seed: 3 });
    const hooks = () => {
      const s = (tl as unknown as { setups: { size?: number; length?: number } }).setups;
      return s.size ?? s.length;
    };
    const a = view({ source: tl });
    const b = view({ source: tl });
    expect(hooks()).toBe(1);
    a.dispose();
    expect(hooks()).toBe(1);
    b.dispose();
    expect(hooks()).toBe(0);
    // Mount and unmount many times (React StrictMode, remounts): no growth.
    for (let i = 0; i < 5; i++) view({ source: tl }).dispose();
    expect(hooks()).toBe(0);
  });
});

describe('Timeline.offBuild', () => {
  it('counts additions of the same hook, runs it once per build, and stops when undone as often', () => {
    const tl = new Timeline((sim) => build(sim), { seed: 1 });
    const runs: number[] = [];
    const fn = (sim: Simulation) => runs.push(sim.time);
    tl.onBuild(fn);
    tl.onBuild(fn);
    expect(runs).toEqual([0]);
    tl.reset();
    expect(runs).toEqual([0, 0]);
    expect(tl.offBuild(fn)).toBe(true);
    tl.reset();
    expect(runs.length).toBe(3);
    expect(tl.offBuild(fn)).toBe(true);
    tl.reset();
    expect(runs.length).toBe(3);
    expect(tl.offBuild(fn)).toBe(false);
  });
});

describe('Walker.setSurfaces', () => {
  it('a walker on a deck that is removed stands on the floor; one on a deck that stays keeps its height', () => {
    const deck = { kind: 'deck' as const, x0: -2, z0: -2, x1: 2, z1: 2, y: 3 };
    const w = new Walker(null);
    w.setSurfaces([deck]);
    w.x = 0;
    w.z = 0;
    w.y = 3;
    w.setSurfaces([deck, { kind: 'deck', x0: 10, z0: 10, x1: 12, z1: 12, y: 1 }]);
    expect(w.y).toBe(3);
    w.setSurfaces([]);
    expect(w.y).toBe(0);
    // A deck above the walker's head doesn't lift it.
    w.setSurfaces([deck]);
    expect(w.y).toBe(0);
  });
});

describe('gallery focus trap', () => {
  it('Shift+Tab with focus outside its controls goes to the last one; Tab to the first', () => {
    const g = new Gallery({ object: new Object3D(), title: 'x', text: { close: 'Close', reset: 'Reset', help: 'Drag' }, theme: defaultTheme, renderer: stubRenderer() });
    try {
      const items = [...g.element.querySelectorAll<HTMLElement>('button, canvas')];
      expect(items.length).toBeGreaterThan(2);
      (document.activeElement as HTMLElement | null)?.blur();
      g.element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true }));
      expect(document.activeElement).toBe(items[items.length - 1]);
      (document.activeElement as HTMLElement).blur();
      g.element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
      expect(document.activeElement).toBe(items[0]);
    } finally {
      g.close();
    }
  });
});

describe('shadows', () => {
  it('uses a shadow-map type the installed three.js has (no "PCFSoftShadowMap has been removed" warning)', async () => {
    const three = await import('three');
    const v = view();
    expect(v.renderer.shadowMap.type).toBe(three.PCFShadowMap);
  });
});
