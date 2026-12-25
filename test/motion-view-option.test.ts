// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { Vector3, type Object3D } from 'three';
import { Path, Simulation, Sink, Source, Timeline, vec3 } from '../src/core/index.js';
import { runFingerprint } from '../src/scenario/index.js';
import { FlowView, type LoadMotion, loadMotion, setMotion } from '../src/three/index.js';
import { OpenFlowView } from '../src/react/index.js';

/** A renderer that draws nothing: enough for FlowView in jsdom (no WebGL there). */
function stubRenderer() {
  const canvas = document.createElement('canvas');
  return { domElement: canvas, setPixelRatio() {}, setSize() {}, render() {}, dispose() {}, shadowMap: { enabled: false, type: 0 }, info: { render: { calls: 0, triangles: 0 } }, outputColorSpace: '', toneMapping: 0 } as never;
}

/** One belt with a 90° corner at (6, 0.8, 0), into a sink; a load every 5 s. */
function build(sim: Simulation) {
  const sink = new Sink(sim, { id: 'sink' });
  const t = sim.track({ id: 't', path: new Path([vec3(0, 0.8, 0), vec3(6, 0.8, 0), vec3(6, 0.8, 6)]) }).connect(sink);
  new Source(sim, { id: 'in', output: t, interval: () => 5 });
}

const ALL = { chordHeadings: true, easedJoins: true, stationEntry: true };
const views: FlowView[] = [];
function view(opts: Partial<ConstructorParameters<typeof FlowView>[0]> = {}, timeline = false) {
  const container = document.createElement('div');
  // jsdom lays nothing out: give the view a size so the label has somewhere to go.
  Object.defineProperties(container, { clientWidth: { value: 800 }, clientHeight: { value: 600 } });
  document.body.append(container);
  const source = timeline ? new Timeline((sim) => void build(sim), { seed: 1 }) : new Simulation({ seed: 1 });
  if (!timeline) build(source as Simulation);
  const v = new FlowView({ container, source, renderer: stubRenderer(), autoplay: false, ...opts });
  views.push(v);
  return { v, container };
}
afterEach(() => {
  cleanup();
  for (const v of views.splice(0)) v.dispose();
  document.body.innerHTML = '';
});

type Private = { marker: Object3D; perspective: Object3D & { getWorldDirection(v: Vector3): Vector3 }; labelEl: HTMLElement };
/** Camera, ring and label of a view, as numbers and strings to compare. */
function state(v: FlowView) {
  const p = v as unknown as Private;
  const d = p.perspective.getWorldDirection(new Vector3());
  return {
    camera: [...p.perspective.position.toArray(), d.x, d.y, d.z],
    ring: [p.marker.visible, ...p.marker.position.toArray(), ...p.marker.scale.toArray()],
    label: [p.labelEl.textContent, p.labelEl.style.display, p.labelEl.style.transform],
  };
}
const heading = (v: FlowView) => {
  const d = (v as unknown as Private).perspective.getWorldDirection(new Vector3());
  return Math.atan2(d.z, d.x);
};
const DEG = 180 / Math.PI;
const turn = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b))) * DEG;

/** Select the first load at 1 s, ride (or follow) it, and draw frames at 60 fps until `end`. */
function rideAlong(v: FlowView, mode: 'ride' | 'orbit', end: number, each?: (v: FlowView) => void) {
  v.renderAt(1);
  v.select([...v.sim.loads][0]!.id);
  v.setView(mode);
  for (let f = 61; f <= end * 60; f++) {
    v.renderAt(f / 60);
    each?.(v);
  }
}

describe('motion as a FlowView option', () => {
  it('motion off: camera, ring and label are where they were (the simulated pose), for every way of saying off', () => {
    const plain = view().v;
    const nulled = view({ motion: null }).v;
    const allOff = view({ motion: loadMotion() }).v;
    const setOff = view({ motion: loadMotion(ALL) }).v;
    setOff.setMotion(null);
    for (const mode of ['ride', 'orbit'] as const) {
      const frames: ReturnType<typeof state>[][] = [[], [], [], []];
      [plain, nulled, allOff, setOff].forEach((v, i) => rideAlong(v, mode, 9, (w) => frames[i]!.push(state(w))));
      for (const f of frames.slice(1)) expect(f).toEqual(frames[0]);
      // And that is the simulated pose: the ring sits under it.
      const l = plain.selected!;
      const p = plain.sim.poseOf(l)!;
      expect(frames[0]!.at(-1)!.ring.slice(1, 4)).toEqual([p.x, 0.005, p.z]);
    }
  });

  it('motion on: the ride camera turns smoothly through a 90° corner (no step over 4° a frame at 60 fps)', () => {
    const steps = (motion: LoadMotion | null) => {
      const { v } = view({ motion });
      let last: number | null = null;
      let max = 0;
      let total = 0;
      rideAlong(v, 'ride', 12, (w) => {
        const h = heading(w);
        if (last !== null) {
          max = Math.max(max, turn(h, last));
          total += turn(h, last);
        }
        last = h;
      });
      return { max, total, x: v.sim.poseOf(v.selected!)!.z };
    };
    const off = steps(null);
    const on = steps(loadMotion({ chordHeadings: true }));
    // Both rides go round the corner (the load ends up on the second leg)...
    expect(off.x).toBeGreaterThan(1);
    expect(on.x).toBeGreaterThan(1);
    expect(on.total).toBeGreaterThan(85);
    expect(on.total).toBeLessThan(95);
    // ...but without motion the camera snaps the whole turn in one frame.
    expect(off.max).toBeGreaterThan(85);
    expect(on.max).toBeLessThan(4);
  });

  it('the ring and label follow the drawn pose, and the camera with follow on', () => {
    const motion = loadMotion(ALL);
    const shift: LoadMotion = (load, pose, sim) => ((motion(load, pose, sim).x += 0.25), pose);
    const [a, b, c, d] = [view().v, view({ motion: shift }).v, view().v, view({ motion: shift }).v];
    for (const v of [a, b, c, d]) rideAlong(v, 'orbit', 3);
    // Followed: the camera moves with the drawn load, so the label stays put on screen.
    const [sa, sb] = [state(a), state(b)];
    expect((sb.ring[1] as number) - (sa.ring[1] as number)).toBeCloseTo(0.25, 9);
    expect(sb.camera[0]! - sa.camera[0]!).toBeCloseTo(0.25, 6);
    expect(sb.label).toEqual(sa.label);
    // Not followed: the camera stays, and the label moves with the drawn load.
    c.follow = d.follow = false;
    c.setCamera({ x: 0, y: 10, z: 10 }, { x: 3, y: 0, z: 0 });
    d.setCamera({ x: 0, y: 10, z: 10 }, { x: 3, y: 0, z: 0 });
    const [sc, sd] = [state(c), state(d)];
    expect(sd.camera).toEqual(sc.camera);
    const x = (st: ReturnType<typeof state>) => Number(/translate\((-?\d+)px/.exec(String(st.label[2]))![1]);
    expect(x(sd)).toBeGreaterThan(x(sc));
  });

  it('seeking to the same time draws the same camera, ring and label (Timeline, back and forth)', () => {
    const { v } = view({ motion: loadMotion(ALL) }, true);
    rideAlong(v, 'ride', 7);
    const at7 = state(v);
    v.renderAt(10.25);
    v.renderAt(3);
    v.renderAt(7);
    expect(state(v)).toEqual(at7);
    const fresh = view({ motion: loadMotion(ALL) }, true).v;
    fresh.renderAt(1);
    fresh.select(v.selected!.id);
    fresh.setView('ride');
    fresh.renderAt(7);
    expect(state(fresh)).toEqual(at7);
  });

  it('KPIs, metrics and the run fingerprint are the same with motion on (riding a load)', () => {
    const a = view().v;
    const b = view({ motion: loadMotion(ALL) }).v;
    rideAlong(a, 'ride', 20);
    rideAlong(b, 'ride', 20);
    const kpis = (v: FlowView) => ({ throughput: v.sim.metrics.snapshot().completed ?? 0, wip: v.sim.loadCount });
    expect(kpis(b)).toEqual(kpis(a));
    expect(b.sim.metrics.snapshot()).toEqual(a.sim.metrics.snapshot());
    expect(runFingerprint(b.sim, kpis(b))).toBe(runFingerprint(a.sim, kpis(a)));
    expect([...b.sim.loads].map((l) => l.history)).toEqual([...a.sim.loads].map((l) => l.history));
  });

  it('setMotion checks its argument and, paused, draws again at once; the setMotion(view, …) helper calls it', () => {
    const { v } = view();
    expect(() => v.setMotion({} as never)).toThrow(/FlowView\.setMotion: motion must be a function from loadMotion\(\.\.\.\) or null, got object/);
    expect(() => view({ motion: 3 as never })).toThrow(/FlowView: motion must be a function from loadMotion\(\.\.\.\) or null, got 3/);
    const m = loadMotion(ALL);
    setMotion(v, m);
    expect(v.loads.motion).toBe(m);
    v.setMotion(null);
    expect(v.loads.motion).toBe(null);
    v.dispose();
    expect(() => v.setMotion(null)).toThrow(/setMotion/);
  });

  it('<OpenFlowView motion> sets it when built and applies a change to the live view', () => {
    const sim = new Simulation({ seed: 1 });
    build(sim);
    const renderer = stubRenderer();
    let v: FlowView | null = null;
    const a = loadMotion(ALL);
    const b = loadMotion({ chordHeadings: true });
    const props = { source: sim, renderer, autoplay: false, onReady: (fv: FlowView) => void (v = fv) };
    const r = render(createElement(OpenFlowView, { ...props, motion: a }));
    expect(v!.loads.motion).toBe(a);
    const built = v;
    r.rerender(createElement(OpenFlowView, { ...props, motion: b }));
    expect(v).toBe(built); // not rebuilt
    expect(v!.loads.motion).toBe(b);
    r.rerender(createElement(OpenFlowView, { ...props }));
    expect(v!.loads.motion).toBe(null);
  });
});
