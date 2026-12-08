// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createRef } from 'react';
import { BoxGeometry, Group, Mesh, MeshStandardMaterial } from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Path, Simulation, Sink, Station, capacitySweep, vec3 } from '../src/core/index.js';
import { CapacityCurve, ControlBar, LineChart, LoadInspector, OpenFlowView, ScenarioSliders } from '../src/react/index.js';
import { type FlowView, defaultStrings, modelLibrary } from '../src/three/index.js';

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

function line() {
  const sim = new Simulation({ seed: 2 });
  const sink = new Sink(sim, { id: 'sink' });
  const st = new Station(sim, { id: 'pick', position: vec3(5, 0.8, 0), processTime: 4, output: sink });
  const t = sim.track({ id: 'feed', path: Path.line(vec3(0, 0.8, 0), vec3(5, 0.8, 0)) }).connect(st);
  const load = sim.createLoad({ kind: 'tote', dest: 'pick' });
  t.accept(load);
  return { sim, load };
}

afterEach(cleanup);

describe('OpenFlowView', () => {
  it('applies models, heat, bottlenecks and initialView to the live view without rebuilding it', () => {
    const { sim } = line();
    const renderer = stubRenderer();
    const ref = createRef<FlowView>();
    const ready = vi.fn();
    const props = { source: sim, renderer, autoplay: false, onReady: ready };
    const { rerender } = render(<OpenFlowView ref={ref} {...props} bottlenecks={{ threshold: 0.9 }} />);
    const view = ref.current!;
    expect(view).toBeTruthy();
    const setModels = vi.spyOn(view, 'setModels');
    const setBottlenecks = vi.spyOn(view, 'setBottlenecks');
    const setHeat = vi.spyOn(view, 'setHeat');

    // A new object with the same bottleneck settings: nothing to do.
    rerender(<OpenFlowView ref={ref} {...props} bottlenecks={{ threshold: 0.9 }} />);
    expect(setBottlenecks).not.toHaveBeenCalled();
    expect(setHeat).not.toHaveBeenCalled();
    expect(setModels).not.toHaveBeenCalled();

    rerender(<OpenFlowView ref={ref} {...props} bottlenecks={{ threshold: 0.5 }} heat="congestion" />);
    expect(setBottlenecks).toHaveBeenCalledWith({ threshold: 0.5 });
    expect(view.heat).toBe('congestion');

    const g = new Group();
    g.add(new Mesh(new BoxGeometry(), new MeshStandardMaterial()));
    const lib = modelLibrary({ load: { src: g } });
    rerender(<OpenFlowView ref={ref} {...props} bottlenecks={{ threshold: 0.5 }} heat="congestion" models={lib} initialView="plan" />);
    expect(setModels).toHaveBeenCalledWith(lib);
    expect(view.view).toBe('plan');

    rerender(<OpenFlowView ref={ref} {...props} bottlenecks={{ threshold: 0.5 }} models={lib} initialView="plan" />);
    expect(view.heat).toBe(null);
    // Still the same view: none of these rebuilt it.
    expect(ref.current).toBe(view);
    expect(ready).toHaveBeenCalledTimes(1);
  });

  it('a new source rebuilds the view', () => {
    const renderer = stubRenderer();
    const ref = createRef<FlowView>();
    const { rerender } = render(<OpenFlowView ref={ref} source={line().sim} renderer={renderer} autoplay={false} />);
    const first = ref.current;
    rerender(<OpenFlowView ref={ref} source={line().sim} renderer={renderer} autoplay={false} />);
    expect(ref.current).not.toBe(first);
  });
});

describe('OpenFlowView: build-time props', () => {
  it('warns (once per prop) when a build-time prop changes without a new key', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { sim } = line();
    const renderer = stubRenderer();
    const base = { source: sim, renderer, autoplay: false };
    const { rerender } = render(<OpenFlowView {...base} theme={{ background: 0x111111 }} lighting="studio" describe={() => 'x'} />);
    // The same values, as new inline objects and functions: no warning.
    rerender(<OpenFlowView {...base} theme={{ background: 0x111111 }} lighting="studio" describe={() => 'x'} heat="congestion" />);
    expect(warn).not.toHaveBeenCalled();
    rerender(<OpenFlowView {...base} theme={{ background: 0x222222 }} lighting="studio" describe={() => 'y'} heat="congestion" />);
    rerender(<OpenFlowView {...base} theme={{ background: 0x333333 }} lighting="flat" describe={() => 'z'} heat="congestion" />);
    const msgs = warn.mock.calls.map((c) => String(c[0]));
    expect(msgs).toEqual([
      expect.stringMatching(/<OpenFlowView>: the "theme" prop changed, but it is only read when the view is built.*new `key`/),
      expect.stringMatching(/the "lighting" prop changed/),
    ]);
    warn.mockRestore();
  });

  it('a new source together with a live prop change does not touch the disposed view', () => {
    const renderer = stubRenderer();
    const ref = createRef<FlowView>();
    const { rerender } = render(<OpenFlowView ref={ref} source={line().sim} renderer={renderer} autoplay={false} />);
    const first = ref.current!;
    expect(() => rerender(<OpenFlowView ref={ref} source={line().sim} renderer={renderer} autoplay={false} heat="congestion" initialView="plan" speed={4} />)).not.toThrow();
    expect(ref.current).not.toBe(first);
    expect(ref.current!.heat).toBe('congestion');
    expect(() => first.seek(1)).toThrow(/FlowView\.seek: the view has been disposed/);
  });
});

describe('React kit accessibility and text', () => {
  /** A ViewLike over a real FlowView-free simulation. */
  function fake(sim: Simulation, strings?: object) {
    let selected: number | null = null;
    const frames: (() => void)[] = [];
    return {
      playing: false,
      speed: 1,
      view: 'orbit' as const,
      lagging: false,
      strings,
      sim,
      get time() {
        return sim.time;
      },
      get selected() {
        return selected === null ? null : (sim.getLoad(selected) ?? null);
      },
      play() {},
      pause() {},
      seek: vi.fn(),
      select(id: number | null) {
        selected = id;
      },
      setView() {},
      on(_e: string, fn: () => void) {
        frames.push(fn);
        return () => {};
      },
      frame() {
        for (const f of frames) f();
      },
    };
  }

  it('ControlBar: the clock is a named group; Restart is translatable', () => {
    const { sim } = line();
    const v = fake(sim, { ...defaultStrings, restart: 'Neustart', timeLabel: 'Simulationszeit' });
    render(<ControlBar view={v as never} restart />);
    const clock = screen.getByRole('group', { name: 'Simulationszeit' });
    expect(clock.textContent).toBe('00:00:00');
    fireEvent.click(screen.getByRole('button', { name: 'Neustart' }));
    expect(v.seek).toHaveBeenCalledWith(0);
  });

  it('LoadInspector row labels and duration come from the view strings', async () => {
    const { sim, load } = line();
    const v = fake(sim, { ...defaultStrings, inspectorAt: 'Bei', inspectorGoingTo: 'Nach', inspectorInSystem: 'Im System', duration: (s: number) => `${Math.round(s)} Sek.` });
    v.select(load.id);
    sim.run(5);
    render(<LoadInspector view={v as never} />);
    act(() => v.frame());
    expect(screen.getByText('Bei')).toBeTruthy();
    expect(screen.getByText('Nach')).toBeTruthy();
    expect(screen.getByText('Im System')).toBeTruthy();
    expect(screen.getByText('5 Sek.')).toBeTruthy();
  });

  it('LineChart, CapacityCurve and ScenarioSliders take strings', async () => {
    render(<LineChart label="Durchsatz" xs={[0]} ys={[1]} strings={{ chartCollecting: (l) => `${l}: sammelt Daten` }} />);
    expect(screen.getByRole('img', { name: 'Durchsatz: sammelt Daten' })).toBeTruthy();
    cleanup();
    render(<LineChart label="Durchsatz" xs={[0, 1]} ys={[1, 3]} strings={{ chartSummary: (l, a, p) => `${l}: zuletzt ${a}, Spitze ${p}` }} />);
    expect(screen.getByRole('img', { name: 'Durchsatz: zuletzt 3, Spitze 3' })).toBeTruthy();
    cleanup();
    const result = await capacitySweep({ loads: [50, 100, 200], seeds: [1], run: (l) => ({ throughput: Math.min(l, 120), utilisation: { lift: Math.min(1, l / 120) } }) });
    render(<CapacityCurve result={result} strings={{ capacityTitle: 'Kapazität', capacityOffered: 'Angeboten', capacityAchieved: 'Erreicht', capacityRange: 'Spanne', capacityBusiest: 'Engpass', capacityKeepsUp: (k) => `Hält mit bis ${k}.` }} />);
    expect(screen.getAllByText('Kapazität').length).toBeGreaterThan(0);
    expect(screen.getByRole('columnheader', { name: 'Angeboten' })).toBeTruthy();
    expect(screen.getByRole('columnheader', { name: 'Engpass' })).toBeTruthy();
    expect(screen.getAllByText('Hält mit bis 100.').length).toBeGreaterThan(0);
    cleanup();
    render(<ScenarioSliders params={[]} values={{}} onChange={() => {}} strings={{ scenario: 'Szenario' }} />);
    expect(screen.getByRole('region', { name: 'Szenario' })).toBeTruthy();
  }, 60_000);
});
