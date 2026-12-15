// @vitest-environment jsdom
// Round-8 grading findings in the renderer: the summary key in the walk view, Escape
// with a rider selected, the speed keys outside 1–500×, overlay callbacks that
// aren't functions, calls after dispose, select() validation, rider names in
// Strings, the stats box over the heat legend, the default bottleneck
// threshold, picking batched equipment and walkTo into an occupied spot.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Vector3 } from 'three';
import { Crew, Fleet, Path, Simulation, Sink, Source, Station, vec3 } from '../src/core/index.js';
import { FlowView, type Strings, defaultStrings } from '../src/three/index.js';

function stubRenderer() {
  const canvas = document.createElement('canvas');
  // jsdom has no layout or pointer capture (OrbitControls captures on pointerdown).
  Object.assign(canvas, { setPointerCapture() {}, releasePointerCapture() {}, hasPointerCapture: () => false });
  canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600, x: 0, y: 0, toJSON() {} }) as DOMRect;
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
  return { v, container };
}

const press = (v: FlowView, key: string, init: KeyboardEventInit = {}) => {
  const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  v.renderer.domElement.dispatchEvent(e);
  return e;
};
const live = (c: HTMLElement) => c.querySelector('[aria-live="polite"]')!.textContent;
const tick = () => new Promise((r) => setTimeout(r, 0));

describe('S, Shift+S and Q', () => {
  it('in the walk view S and Shift+S walk back and Q reads the summary; elsewhere S reads it', async () => {
    const { v, container } = view();
    const held = () => [...(v as unknown as { walkKeys: Set<string> }).walkKeys].sort();
    v.seek(20);
    press(v, 's', { code: 'KeyS' });
    await tick();
    expect(live(container)).toBe(v.summary());
    v.walkTo({ x: 2, z: 3 }, 0);
    v.announce('cleared');
    await tick();
    // S alone walks back: no summary.
    press(v, 's', { code: 'KeyS' });
    await tick();
    expect(live(container)).toBe('cleared');
    v.renderer.domElement.dispatchEvent(new KeyboardEvent('keyup', { key: 's', code: 'KeyS' }));
    // Shift (hurry) and S: hurries back, reads nothing (round 9: Shift+S read the summary here).
    press(v, 'Shift', { code: 'ShiftLeft', shiftKey: true });
    const e = press(v, 'S', { code: 'KeyS', shiftKey: true });
    await tick();
    expect(e.defaultPrevented).toBe(true);
    expect(live(container)).toBe('cleared');
    expect(held()).toEqual(['s', 'shift']);
    v.renderer.domElement.dispatchEvent(new KeyboardEvent('keyup', { key: 'S', code: 'KeyS' }));
    v.renderer.domElement.dispatchEvent(new KeyboardEvent('keyup', { key: 'Shift', code: 'ShiftLeft' }));
    // Q reads it, and doesn't walk or turn.
    const q = press(v, 'q', { code: 'KeyQ' });
    await tick();
    expect(q.defaultPrevented).toBe(true);
    expect(live(container)).toBe(v.summary());
    expect(held()).toEqual([]);
    // By place, as the walk keys: on AZERTY the key in the Q place types "a".
    v.announce('cleared');
    await tick();
    press(v, 'a', { code: 'KeyQ' });
    await tick();
    expect(live(container)).toBe(v.summary());
    // Q and E don't turn any more; the arrows do.
    expect(v.walkKey('e', true)).toBe(false);
    expect(v.walkKey('q', true)).toBe(false);
    expect(v.walkKey('ArrowLeft', true)).toBe(true);
    v.walkKey('ArrowLeft', false);
    // Outside the walk view, Q does nothing and S still reads the summary.
    v.setView('orbit');
    v.announce('cleared');
    await tick();
    expect(press(v, 'q', { code: 'KeyQ' }).defaultPrevented).toBe(false);
    await tick();
    expect(live(container)).toBe('cleared');
    press(v, 'S', { code: 'KeyS', shiftKey: true });
    await tick();
    expect(live(container)).toBe(v.summary());
  });

  it('the keyboard help and the walk view text say so', () => {
    expect(defaultStrings.keyboardHelp).toMatch(/S reads a summary \(Q in the walk view, where S walks back\)/);
    expect(defaultStrings.keyboardHelp).not.toMatch(/Shift\+S/);
    expect(defaultStrings.viewWalk).toMatch(/Shift hurries, Q reads a summary/);
    expect(defaultStrings.viewWalk).not.toMatch(/Q and E|Shift\+S/);
  });
});

describe('Escape', () => {
  it('clears a selected person or vehicle, not just a load', () => {
    const sim = new Simulation({ seed: 3 });
    build(sim);
    const crew = new Crew(sim, { id: 'crew', home: vec3(2, 0, -4), size: 1, speed: 1 });
    crew.request({ at: vec3(8, 0, -4), work: 100 });
    const { v } = view({ source: sim });
    v.selectRider('crew/member/0');
    expect(v.rider?.id).toBe('crew/member/0');
    const e = press(v, 'Escape');
    expect(v.rider).toBeNull();
    expect(e.defaultPrevented).toBe(true);
    // With nothing selected, Escape is left to the page.
    expect(press(v, 'Escape').defaultPrevented).toBe(false);
  });
});

describe('speed keys', () => {
  it('step through 1–500×, never the wrong way from a speed outside the list', () => {
    const { v } = view();
    for (let i = 0; i < 12; i++) press(v, '+');
    expect(v.speed).toBe(500);
    v.speed = 1000;
    press(v, '+');
    expect(v.speed).toBe(1000);
    press(v, '-');
    expect(v.speed).toBe(500);
    v.speed = 0.5;
    press(v, '-');
    expect(v.speed).toBe(0.5);
    press(v, '+');
    expect(v.speed).toBe(1);
    v.speed = 0;
    press(v, '-');
    expect(v.speed).toBe(0);
    v.speed = 3;
    press(v, '-');
    expect(v.speed).toBe(2);
    v.speed = 3;
    press(v, '+');
    expect(v.speed).toBe(5);
    for (let i = 0; i < 12; i++) press(v, '-');
    expect(v.speed).toBe(1);
  });
});

describe('overlay callbacks', () => {
  it('setMarkers and renderWith refuse a non-function and leave the view working', () => {
    const { v } = view();
    expect(() => v.setMarkers('oops' as never)).toThrow(TypeError);
    expect(() => v.setMarkers('oops' as never)).toThrow(/setMarkers.*function or null.*"oops"/);
    expect(() => v.seek(5)).not.toThrow();
    expect(() => v.renderWith(42 as never)).toThrow(/renderWith.*function or null.*42/);
    expect(() => v.seek(8)).not.toThrow();
  });

  it('a marker without `at` is a TypeError naming it, and the markers shown before stay', () => {
    const { v, container } = view();
    v.setMarkers(() => [{ text: 'a', at: { x: 0, y: 0, z: 0 } }]);
    expect(() => v.setMarkers(() => [{ text: 'x' }] as never)).toThrow(/marker 0 needs at/);
    expect(() => v.seek(5)).not.toThrow();
    expect([...container.querySelectorAll('.of3d-marker')].map((e) => e.textContent)).toEqual(['a']);
  });
});

describe('after dispose', () => {
  it('every method that draws or adds to the page throws, and adds nothing', () => {
    const { v, container } = view();
    v.dispose();
    const before = container.childElementCount;
    const calls: [string, () => unknown][] = [
      ['setBottlenecks', () => v.setBottlenecks(true)],
      ['setMarkers', () => v.setMarkers(() => [{ text: 'a', at: { x: 0, y: 0, z: 0 } }])],
      ['showStats', () => v.showStats(true)],
      ['setCamera', () => v.setCamera({ x: 1, y: 2, z: 3 }, { x: 0, y: 0, z: 0 })],
      ['resize', () => v.resize()],
      ['renderWith', () => v.renderWith(() => {})],
      ['walkKey', () => v.walkKey('w', true)],
      ['pickAt', () => v.pickAt(1, 1)],
    ];
    for (const [name, fn] of calls) expect(fn, name).toThrow(new RegExp(`FlowView\\.${name}: the view has been disposed`));
    expect(container.childElementCount).toBe(before);
  });
});

describe('select', () => {
  it('takes a whole number >= 0 or null', () => {
    const { v } = view();
    for (const id of [-1, 1.5, Number.NaN, 'abc', Infinity]) expect(() => v.select(id as never), String(id)).toThrow(RangeError);
    expect(() => v.select(-1)).toThrow(/whole number >= 0\) or null, got -1/);
    // A load that has left (or not yet come) selects nothing, without an error.
    expect(() => v.select(99999)).not.toThrow();
    expect(v.selected).toBeNull();
  });
});

describe('rider names', () => {
  function riders(strings?: Partial<Strings>) {
    const sim = new Simulation({ seed: 3 });
    build(sim);
    new Fleet(sim, { id: 'fl', kind: 'forklift', waypoints: { a: vec3(0, 0, 6), b: vec3(10, 0, 6) }, lanes: [['a', 'b']], vehicles: 2 });
    new Fleet(sim, { id: 'one', kind: 'amr', waypoints: { a: vec3(0, 0, 9), b: vec3(10, 0, 9) }, lanes: [['a', 'b']], vehicles: 1 });
    new Crew(sim, { id: 'crew', home: vec3(2, 0, -4), size: 1, speed: 1 });
    return view({ source: sim, strings }).v;
  }

  it('are English by default, as before', () => {
    const names = riders().riders.map((r) => r.label);
    expect(names).toEqual(expect.arrayContaining(['st operator', 'Forklift 1 (fl)', 'Forklift 2 (fl)', 'AMR (one)', 'crew, person 1']));
    expect(defaultStrings.rider('shuttle', 'a1', 3)).toBe('a1 shuttle, level 3');
    expect(defaultStrings.rider('lift', 'a1', 2)).toBe('a1 lift 2');
    expect(defaultStrings.rider('agv', 'g', 0)).toBe('AGV (g)');
  });

  it('come from strings.rider, so they can be translated, and are announced in it', async () => {
    const de: Record<Parameters<Strings['rider']>[0], string> = { forklift: 'Stapler', amr: 'AMR', agv: 'FTS', operator: 'Bediener', person: 'Person', shuttle: 'Shuttle', lift: 'Heber' };
    const v = riders({ rider: (kind: Parameters<Strings['rider']>[0], id: string, n: number) => `${de[kind]}${n ? ` ${n}` : ''} (${id})`, selected: (d: string) => `Gewählt: ${d}` });
    const names = v.riders.map((r) => r.label);
    expect(names).toEqual(expect.arrayContaining(['Bediener 1 (st)', 'Stapler 1 (fl)', 'Stapler 2 (fl)', 'AMR (one)', 'Person 1 (crew)']));
    v.selectRider('fl/vehicle/1');
    await tick();
    expect(document.querySelector('[aria-live="polite"]')!.textContent).toBe('Gewählt: Stapler 2 (fl)');
  });
});

describe('stats box and heat legend', () => {
  it('the stats box moves above the legend while the legend is shown', () => {
    const { v, container } = view({ stats: true, heat: 'congestion' });
    const stats = container.querySelector<HTMLElement>('.of3d-stats')!;
    const legend = container.querySelector<HTMLElement>('.of3d-heat-legend')!;
    expect(legend.style.display).toBe('block');
    expect(legend.style.bottom).toBe('12px');
    expect(parseFloat(stats.style.bottom)).toBeGreaterThan(12 + 20);
    v.setHeat(null);
    expect(stats.style.bottom).toBe('12px');
    v.setHeat('utilisation');
    expect(parseFloat(stats.style.bottom)).toBeGreaterThan(32);
  });
});

describe('bottleneck callouts', () => {
  it('true means a threshold of 0.85 and at most 3', () => {
    // Two stations in a row: the first always busy, the second about 70%.
    const line = () => {
      const sim = new Simulation({ seed: 3 });
      const sink = new Sink(sim, { id: 'sink' });
      const b = new Station(sim, { id: 'b', position: vec3(10, 0.8, 0), processTime: 4.2, output: sink });
      const t2 = sim.track({ id: 't2', path: Path.line(vec3(5.5, 0.8, 0), vec3(10, 0.8, 0)) }).connect(b);
      const a = new Station(sim, { id: 'a', position: vec3(5, 0.8, 0), processTime: 6, output: t2 });
      const t = sim.track({ id: 't', path: Path.line(vec3(0, 0.8, 0), vec3(5, 0.8, 0)) }).connect(a);
      new Source(sim, { id: 'in', output: t, interval: () => 4 });
      return sim;
    };
    const all = view({ source: line(), bottlenecks: { threshold: 0, max: 10 } }).v;
    all.seek(3000);
    const values = all.bottlenecks.map((b) => b.value);
    // Parts both above 0.85 and between 0.5 and 0.85, so the default is told apart.
    expect(values.some((x) => x >= 0.85)).toBe(true);
    expect(values.some((x) => x >= 0.5 && x < 0.85)).toBe(true);
    const def = view({ source: line(), bottlenecks: true }).v;
    def.seek(3000);
    expect(def.bottlenecks).toEqual(all.bottlenecks.filter((b) => b.value >= 0.85).slice(0, 3));
    expect(def.bottlenecks.length).toBeGreaterThan(0);
  });
});

describe('picking batched equipment', () => {
  it('a click on a merged (batch: true) conveyor picks that conveyor', () => {
    const { v } = view({ batch: true });
    v.setView('plan');
    v.equipment.updateMatrixWorld(true);
    // The conveyor is merged into batches: none of its meshes is its own.
    let own = 0;
    v.equipment.traverse((o) => {
      if ((o as { isMesh?: boolean }).isMesh && o.parent?.userData.nodeId === 't') own++;
    });
    expect(own).toBe(0);
    const p = new Vector3(2.5, 0.8, 0).project(v.camera);
    const x = (p.x * 0.5 + 0.5) * 800;
    const y = (-p.y * 0.5 + 0.5) * 600;
    const canvas = v.renderer.domElement;
    canvas.dispatchEvent(new MouseEvent('pointerdown', { clientX: x, clientY: y }));
    canvas.dispatchEvent(new MouseEvent('pointerup', { clientX: x, clientY: y }));
    expect(v.picked).toEqual({ kind: 'equipment', id: 't', label: 't' });
  });
});

describe('walkTo', () => {
  it('into an occupied spot stands at the nearest free spot instead', () => {
    const { v } = view();
    // The station stands at (5, 0); the walker can't stand inside it.
    expect(v.walkTo({ x: 5, z: 0 })).toBe(true);
    const off = Math.hypot(v.walker.x - 5, v.walker.z);
    expect(off).toBeGreaterThan(0.3);
    expect(off).toBeLessThan(3);
    expect(v.walker.free(v.walker.x, v.walker.z)).toBe(true);
    expect(v.walker.free(5, 0)).toBe(false);
  });
});
