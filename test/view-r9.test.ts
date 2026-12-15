// @vitest-environment jsdom
// Round-9 grading findings in the renderer: the sun's shadow map freed on
// dispose, plan-view level of detail by zoom, marker checks, render(t) with
// non-numbers, one 'select' event for an unknown id, pickRider after dispose,
// a caller's canvas and container styles put back, and the heat legend's
// percentages in the strings' locale.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BoxGeometry, InstancedMesh, Mesh, MeshBasicMaterial, Scene, SphereGeometry } from 'three';
import { Path, Simulation, Sink, Source, Station, vec3 } from '../src/core/index.js';
import { FlowView, applyLighting, modelLibrary } from '../src/three/index.js';
import { walkOptions } from '../src/three/walk.js';
import { installRenderHook } from '../src/three/render-hook.js';

function stubRenderer() {
  const canvas = document.createElement('canvas');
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

function line(sim: Simulation, interval: number | (() => number) = () => sim.rng.exp(4)) {
  const sink = new Sink(sim, { id: 'sink' });
  const st = new Station(sim, { id: 'st', position: vec3(10, 0.8, 0), processTime: 3, output: sink });
  const t = sim.track({ id: 't', path: Path.line(vec3(0, 0.8, 0), vec3(10, 0.8, 0)) }).connect(st);
  new Source(sim, { id: 'in', output: t, interval });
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
    line(sim);
    source = sim;
  }
  const v = new FlowView({ container, source, renderer: stubRenderer(), autoplay: false, ...opts });
  views.push(v);
  return { v, container };
}

describe('lighting dispose', () => {
  it("frees the sun's shadow map (a render target on the renderer)", () => {
    const l = applyLighting(new Scene(), null, 'daylight', true);
    const free = vi.spyOn(l.sun!.shadow, 'dispose');
    l.dispose();
    expect(free).toHaveBeenCalledTimes(1);
    // Presets without a sun dispose cleanly too.
    expect(() => applyLighting(new Scene(), null, 'flat', false).dispose()).not.toThrow();
  });
});

describe('plan-view level of detail', () => {
  const counts = (v: FlowView) => {
    const n = { box: 0, sphere: 0 };
    v.loads.object.traverse((o) => {
      if (!(o instanceof InstancedMesh)) return;
      if (o.geometry instanceof SphereGeometry) n.sphere += o.count;
      else if (o.geometry instanceof BoxGeometry) n.box += o.count;
    });
    return n;
  };

  it('follows the zoom, as dollying does in the orbit view (the docs example: lod distance 45)', () => {
    const sim = new Simulation({ seed: 3 });
    line(sim, 2);
    const models = modelLibrary({ load: { src: new Mesh(new SphereGeometry(0.3), new MeshBasicMaterial()), lod: [{ distance: 45, src: null }] } } as never);
    const { v } = view({ source: sim, models });
    v.renderAt(20);
    expect(counts(v).sphere).toBeGreaterThan(0);
    v.setView('plan');
    // Zoomed in 20×: near, so the detailed model (the plan camera itself stays ~50 m up).
    v.plan.zoom = 20;
    v.plan.updateProjectionMatrix();
    v.renderAt(22);
    expect(counts(v)).toEqual({ box: 0, sphere: expect.any(Number) });
    expect(counts(v).sphere).toBeGreaterThan(0);
    // Zoomed far out: the far version.
    v.plan.zoom = 0.05;
    v.plan.updateProjectionMatrix();
    v.renderAt(23);
    expect(counts(v).sphere).toBe(0);
    expect(counts(v).box).toBeGreaterThan(0);
  });
});

describe('markers', () => {
  it('name the marker and the field for bad text, colour or a function that returns no list', () => {
    const { v } = view();
    const at = { x: 0, y: 0, z: 0 };
    expect(() => v.setMarkers(() => [{ at, text: 5 as never }])).toThrow(/FlowView\.setMarkers: marker 0 needs text, got 5/);
    expect(() => v.setMarkers(() => [{ at, text: 'ok' }, { at, text: 'x', color: 'red' as never }])).toThrow(/marker 1 needs color: a number 0xRRGGBB, got "red"/);
    for (const c of [-1, 0x1000000, 1.5]) expect(() => v.setMarkers(() => [{ at, text: 'x', color: c }]), String(c)).toThrow(TypeError);
    expect(() => v.setMarkers(() => undefined as never)).toThrow(/FlowView\.setMarkers: the function must return a list of markers, got undefined/);
    expect(() => v.setMarkers(() => [{ text: 'x' }] as never)).toThrow(/marker 0 needs at: \{ x, y, z \} with finite numbers/);
    // Good ones still work, colour 0 (black) included.
    expect(() => v.setMarkers(() => [{ at, text: 'a\nb', color: 0 }, { at, text: 'c', color: 0xffffff }])).not.toThrow();
  });
});

describe('render(t)', () => {
  it('rejects anything but a finite number, as the postMessage path does', async () => {
    const { v } = view();
    const target: Record<string, unknown> = {};
    installRenderHook(v, { target });
    const render = target.render as (t: unknown) => Promise<void>;
    for (const t of [null, '', true, [], '42', undefined, Number.NaN, Infinity]) await expect(render(t), String(t)).rejects.toThrow(RangeError);
    await render(42);
    expect(v.time).toBeCloseTo(42, 1);
  });
});

describe('select and pickRider', () => {
  it('select(an id not in the system) emits one select event, with null', () => {
    const { v } = view();
    v.seek(20);
    const got: unknown[] = [];
    v.on('select', (l) => got.push(l));
    v.select(999_999);
    expect(got).toEqual([null]);
    expect(v.selected).toBeNull();
    v.renderAt(21);
    expect(got).toEqual([null]);
  });

  it('pickRider after dispose throws, as pickAt does', () => {
    const { v } = view();
    v.dispose();
    expect(() => v.pickRider(10, 10)).toThrow(/FlowView\.pickRider: the view has been disposed/);
    expect(() => v.pickAt(10, 10)).toThrow(/disposed/);
  });
});

describe('dispose puts styles back', () => {
  it("restores a caller's canvas inline style and the container's position", () => {
    const renderer = stubRenderer() as unknown as { domElement: HTMLCanvasElement };
    const canvas = renderer.domElement;
    canvas.style.cssText = 'display: inline; width: 50px; border: 1px solid red;';
    const before = canvas.style.cssText;
    const container = document.createElement('div');
    document.body.append(container);
    const sim = new Simulation({ seed: 3 });
    line(sim);
    const v = new FlowView({ container, source: sim, renderer: renderer as never, autoplay: false });
    expect(canvas.style.width).toBe('100%');
    expect(canvas.style.touchAction).toBe('none');
    expect(canvas.style.borderTop).toBe('1px solid red');
    expect(container.style.position).toBe('relative');
    v.dispose();
    expect(canvas.style.cssText).toBe(before);
    expect(container.style.position).toBe('');
  });
});

describe('heat legend', () => {
  it("writes its percentages in the strings' locale", () => {
    const { container: en } = view({ heat: 'utilisation' });
    expect(en.querySelector('.of3d-heat-legend')!.textContent).toMatch(/0% idle.*100% busy/);
    const { container: de } = view({ heat: 'utilisation', strings: { locale: 'de-DE', heatIdle: 'frei', heatBusy: 'belegt' } });
    const text = de.querySelector('.of3d-heat-legend')!.textContent!;
    expect(text).toContain(`${new Intl.NumberFormat('de-DE', { style: 'percent' }).format(0)} frei`);
    expect(text).toMatch(/0\s%\sfrei.*100\s%\sbelegt/);
  });

  it('keeps its title and parts, and the text goes in as text', () => {
    const { container } = view({ heat: 'congestion', strings: { heatCongestion: '<b>x</b>', heatDown: '<i>d</i>' } });
    const legend = container.querySelector<HTMLElement>('.of3d-heat-legend')!;
    expect(legend.querySelector('b, i')).toBeNull();
    expect(legend.textContent).toContain('<b>x</b>');
    expect(legend.textContent).toContain('<i>d</i>');
    expect(legend.children).toHaveLength(4);
  });
});

describe('walk options', () => {
  it('an unknown option warns with the likely one, as FlowView options do', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    walkOptions({ eyeHight: 1.6 } as never);
    expect(warn).toHaveBeenCalledWith('openflow3d: walk: unknown option "eyeHight" is ignored (did you mean "eyeHeight"?)');
  });
});
