// @vitest-environment jsdom
// Round-10 grading findings in the renderer: one frame loop however often a view is
// paused and played, the label of a selected person or vehicle, and the colours of a
// USD export. Also figures no test looked at: the heat colours, the hovered load and
// the notice of a new speed while paused.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BoxGeometry, Color, Group, InstancedMesh, Matrix4, Mesh, MeshStandardMaterial, Vector3 } from 'three';
import { monitor } from '../src/core/monitor.js';
import { Crew, Path, Simulation, Sink, Source, Station, vec3 } from '../src/core/index.js';
import { FlowView, modelLibrary } from '../src/three/index.js';
import { HEAT_RAMP, heatColor } from '../src/three/heat.js';
import { flattenForExport } from '../src/three/usd.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;

function stubRenderer() {
  const canvas = document.createElement('canvas');
  canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600, x: 0, y: 0, toJSON() {} }) as DOMRect;
  return { domElement: canvas, setPixelRatio() {}, setSize() {}, render: vi.fn(), dispose() {}, shadowMap: { enabled: false, type: 0 }, info: { render: { calls: 0, triangles: 0 } }, outputColorSpace: '', toneMapping: 0 };
}

/** Loads on a belt to a busy station, whose work is done by one of two people. */
function plant(sim: Simulation) {
  const sink = new Sink(sim, { id: 'sink' });
  const crew = new Crew(sim, { id: 'team', home: vec3(0, 0, 6), size: 2 });
  const st = new Station(sim, { id: 'st', position: vec3(10, 0.8, 0), processTime: 8, output: sink, crew } as Loose);
  const t = sim.track({ id: 't', path: Path.line(vec3(0, 0.8, 0), vec3(10, 0.8, 0)) }).connect(st);
  new Source(sim, { id: 'in', output: t, interval: () => 2 });
}

const views: FlowView[] = [];
afterEach(() => {
  while (views.length) views.pop()!.dispose();
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function view(opts: Loose = {}) {
  const container = document.createElement('div');
  for (const [k, n] of [['clientWidth', 800], ['clientHeight', 600]] as const) Object.defineProperty(container, k, { value: n });
  document.body.append(container);
  const sim = new Simulation({ seed: 3 });
  plant(sim);
  const renderer = stubRenderer();
  const v = new FlowView({ container, source: sim, renderer: renderer as never, autoplay: false, ...opts });
  views.push(v);
  return { v, container, renderer };
}

/** Where a world point is on the 800 × 600 view. */
const pixel = (v: FlowView, p: { x: number; y: number; z: number }) => {
  const cam = v.view === 'plan' ? v.plan : v.perspective;
  cam.updateMatrixWorld();
  const q = new Vector3(p.x, p.y, p.z).project(cam);
  return { x: (q.x * 0.5 + 0.5) * 800, y: (-q.y * 0.5 + 0.5) * 600 };
};

describe('the frame loop', () => {
  /** Animation frames run by hand. */
  const frames = () => {
    const waiting = new Map<number, (t: number) => void>();
    let n = 0;
    vi.stubGlobal('requestAnimationFrame', (f: (t: number) => void) => (waiting.set(++n, f), n));
    vi.stubGlobal('cancelAnimationFrame', (i: number) => void waiting.delete(i));
    return {
      waiting,
      run() {
        const now = [...waiting.values()];
        waiting.clear();
        for (const f of now) f(performance.now());
      },
    };
  };

  it('draws once a frame after pausing and playing within one', () => {
    const f = frames();
    const { v, renderer } = view({ autoplay: true });
    f.run();
    for (let i = 0; i < 5; i++) {
      v.pause();
      v.seek(v.time + 1);
      v.play();
    }
    expect(f.waiting.size).toBe(1);
    renderer.render.mockClear();
    f.run();
    expect(renderer.render).toHaveBeenCalledTimes(1);
    v.pause();
    expect(f.waiting.size).toBe(0);
  });

  it('also when a listener does it during the frame', () => {
    const f = frames();
    const { v } = view({ autoplay: true });
    let once = true;
    v.on('frame', () => {
      if (!once) return;
      once = false;
      v.pause();
      v.play();
    });
    once = true;
    f.run();
    expect(f.waiting.size).toBe(1);
    f.run();
    expect(f.waiting.size).toBe(1);
  });

  it('tells listeners of a new speed, paused too', () => {
    const { v } = view();
    const told = vi.fn();
    v.on('frame', told);
    v.speed = 5;
    expect(told).toHaveBeenCalledTimes(1);
    v.speed = 5;
    expect(told).toHaveBeenCalledTimes(1);
  });
});

describe('the label of a selected person', () => {
  const label = (c: HTMLElement) => {
    const el = c.querySelector<HTMLElement>('.of3d-label')!;
    const at = /translate\((-?\d+)px, (-?\d+)px\)/.exec(el.style.transform);
    return { text: el.textContent, shown: el.style.display === 'block' && el.style.visibility !== 'hidden', x: at ? Number(at[1]) : NaN, y: at ? Number(at[2]) : NaN };
  };
  /** Beside the head of the person: 14 px right of it, and not below it. */
  const beside = (v: FlowView, c: HTMLElement, i: number) => {
    const p = (v.sim.node('team') as Crew).members[i]!.pos;
    const head = pixel(v, { x: p.x, y: p.y + 1.7, z: p.z });
    const l = label(c);
    expect(l.shown).toBe(true);
    expect(Math.abs(l.x - 14 - head.x)).toBeLessThan(12);
    expect(l.y).toBeLessThan(head.y);
    expect(head.y - l.y).toBeLessThan(40);
  };

  it('is at the person, after a load was selected, and goes along', () => {
    const { v, container } = view();
    v.seek(20);
    v.select([...v.sim.loads][0]!.id);
    const load = label(container);
    v.selectRider('team/member/0');
    expect(label(container).text).toBe('team, person 1');
    expect(label(container).x).not.toBe(load.x);
    beside(v, container, 0);
    // The one who works at the station is far from home.
    v.selectRider('team/member/1');
    beside(v, container, 1);
    v.selectRider('team/member/0');
    v.seek(27.5);
    beside(v, container, 0);
    v.setView('plan');
    const p = (v.sim.node('team') as Crew).members[0]!.pos;
    expect(Math.abs(label(container).x - 14 - pixel(v, p).x)).toBeLessThan(12);
  });

  it('is in the corner while riding along, wherever it was before', () => {
    const { v, container } = view();
    v.seek(20);
    v.selectRider('team/member/0');
    v.setView('ride');
    const el = container.querySelector<HTMLElement>('.of3d-label')!;
    expect([el.textContent, el.style.display, el.style.transform, el.style.visibility]).toEqual(['team, person 1', 'block', '', 'visible']);
  });
});

describe('USD export', () => {
  const colours = (root: Group | InstancedMesh | Loose) => flattenForExport(root).children.map((m) => ((m as Mesh).material as MeshStandardMaterial).color.getHexString());

  it('multiplies the colour of an instance with that of its material, as on screen', () => {
    const mesh = new InstancedMesh(new BoxGeometry(), new MeshStandardMaterial({ color: 0x808080 }), 2);
    mesh.setMatrixAt(0, new Matrix4());
    mesh.setMatrixAt(1, new Matrix4());
    mesh.setColorAt(0, new Color(0xff0000));
    mesh.setColorAt(1, new Color(0xffffff));
    expect(colours(mesh)).toEqual(['800000', '808080']);
  });

  it.each([true, false])('gives a load with a model the colour it has on screen (tint: %s)', (tint) => {
    const src = new Mesh(new BoxGeometry(), new MeshStandardMaterial({ color: 0x884400 }));
    const { v } = view({ models: modelLibrary({ load: { src, tint } } as Loose) });
    v.seek(5);
    const drawn = v.loads.object.children.find((m) => (m as InstancedMesh).count > 0) as InstancedMesh<BoxGeometry, MeshStandardMaterial>;
    const tintOf = new Color();
    drawn.getColorAt(0, tintOf);
    const screen = tintOf.multiply(drawn.material.color).getHexString();
    expect(colours(v.loads.object)[0]).toBe(screen);
    if (!tint) expect(screen).toBe('884400');
  });
});

describe('colours in the view', () => {
  it('heat goes from the light end for what is idle to the dark end for what is busy', () => {
    const { v } = view();
    v.setHeat('utilisation');
    v.seek(200);
    const values = monitor(v.sim).heat('utilisation');
    const patches = (v as Loose).heatLayer.patches.filter((p: Loose) => p.kind === 'utilisation' && values.has(p.key)) as { key: string; material: { color: Color } }[];
    expect(patches.length).toBeGreaterThan(0);
    for (const p of patches) {
      const want = heatColor(values.get(p.key)!, new Color());
      expect(p.material.color.getHexString()).toBe(want.getHexString());
    }
    // The belt is hardly ever empty, the station waits for someone to walk there: not near the middle, where both ways look the same.
    expect([...values.values()].some((x) => Math.abs(x - 0.5) > 0.05)).toBe(true);
    expect([heatColor(0, new Color()).getHex(), heatColor(1, new Color()).getHex()]).toEqual([HEAT_RAMP[0], HEAT_RAMP.at(-1)]);
  });

  it('the load under the pointer is the one that stands out', () => {
    const { v, renderer } = view();
    v.seek(10);
    const load = [...v.sim.loads].find((l) => v.sim.poseOf(l))!;
    const p = v.sim.poseOf(load)!;
    const at = pixel(v, { x: p.x, y: p.y + load.height / 2, z: p.z });
    const move = new MouseEvent('pointermove', { clientX: at.x, clientY: at.y });
    renderer.domElement.dispatchEvent(move);
    expect(v.pickAt(at.x, at.y)).toBe(load.id);
    expect(v.loads.hoveredId).toBe(load.id);
    renderer.domElement.dispatchEvent(new MouseEvent('pointermove', { clientX: 1, clientY: 1 }));
    expect(v.loads.hoveredId).toBeNull();
  });
});
