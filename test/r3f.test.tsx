// @vitest-environment jsdom
import { Component, StrictMode, act } from 'react';
import { type RootState, advance, createRoot, extend } from '@react-three/fiber';
import * as THREE from 'three';
import { type Group, Material, Mesh } from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Path, Simulation, Sink, Source, Station, Timeline, vec3 } from '../src/core/index.js';
import { FlowScene } from '../src/r3f/index.js';
import type { EquipmentRenderer } from '../src/three/index.js';
import { MeshStandardMaterial, BoxGeometry } from 'three';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// <Canvas> does this; a bare root needs it for <group>.
extend(THREE as never);

/** A renderer that draws nothing, so r3f runs in jsdom. */
function stubGl(canvas: HTMLCanvasElement) {
  return {
    domElement: canvas,
    setPixelRatio() {},
    setSize() {},
    render() {},
    dispose() {},
    getPixelRatio: () => 1,
    shadowMap: { enabled: false, type: 0 },
    xr: { enabled: false, isPresenting: false, addEventListener() {}, removeEventListener() {}, setAnimationLoop() {} },
    setAnimationLoop() {},
    info: { render: { calls: 0, triangles: 0 } },
    outputColorSpace: '',
    toneMapping: 0,
    toneMappingExposure: 1,
  } as never;
}

function line(sim: Simulation) {
  const sink = new Sink(sim, { id: 'sink' });
  const st = new Station(sim, { id: 'st', position: vec3(5, 0.8, 0), processTime: 3, output: sink });
  const t = sim.track({ id: 't', path: Path.line(vec3(0, 0.8, 0), vec3(5, 0.8, 0)), supports: 'hangers' } as never).connect(st);
  new Source(sim, { id: 'in', output: t, interval: () => 2 });
}

const roots: ReturnType<typeof createRoot>[] = [];
async function mount(el: React.ReactNode) {
  const canvas = document.createElement('canvas');
  const root = createRoot(canvas);
  roots.push(root);
  let state!: RootState;
  await act(async () => {
    await root.configure({ gl: stubGl(canvas), frameloop: 'never', size: { width: 400, height: 300, top: 0, left: 0 }, events: undefined, onCreated: (s) => void (state = s) });
    root.render(el);
  });
  return { root, state: () => state, render: (next: React.ReactNode) => act(async () => void root.render(next)) };
}
afterEach(async () => {
  for (const r of roots.splice(0)) await act(async () => r.unmount());
});
// jsdom (31 on) has window.reportError, so React reports the render errors the tests below expect
// as a browser would, as error events on the window: those are handled here.
const expectedError = (e: ErrorEvent) => {
  if (/^FlowScene: /.test(String((e.error as Error | undefined)?.message ?? e.message))) e.preventDefault();
};
beforeEach(() => window.addEventListener('error', expectedError));
afterEach(() => window.removeEventListener('error', expectedError));

const equipment = (s: RootState) => s.scene.getObjectByName('openflow3d-equipment') as Group;

describe('FlowScene (react-three-fiber)', () => {
  it('builds equipment and advances the simulation on each frame', async () => {
    const sim = new Simulation();
    line(sim);
    const m = await mount(<FlowScene source={sim} speed={10} />);
    expect(equipment(m.state()).children.length).toBeGreaterThan(0);
    for (let i = 1; i <= 20; i++) await act(async () => advance(i * 100));
    expect(sim.time).toBeGreaterThan(5);
  });

  it('an inline theme object with the same values does not rebuild the scene', async () => {
    const sim = new Simulation();
    line(sim);
    const m = await mount(<FlowScene source={sim} theme={{ belt: 0x333333 }} />);
    const first = equipment(m.state());
    await m.render(<FlowScene source={sim} theme={{ belt: 0x333333 }} />);
    expect(equipment(m.state())).toBe(first);
    await m.render(<FlowScene source={sim} theme={{ belt: 0x444444 }} />);
    expect(equipment(m.state())).not.toBe(first);
  });

  it('passes ceiling (and the floor check) to renderers like FlowView does', async () => {
    const sim = new Simulation();
    line(sim);
    const seen: { ceiling?: number; blocked?: unknown }[] = [];
    const spy: EquipmentRenderer = (_n, ctx) => {
      seen.push({ ceiling: ctx.ceiling, blocked: ctx.blocked });
      return null;
    };
    await mount(<FlowScene source={sim} ceiling={9} renderers={[spy]} />);
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((c) => c.ceiling === 9 && typeof c.blocked === 'function')).toBe(true);
  });

  it('disposes materials a renderer made itself when the scene goes', async () => {
    const sim = new Simulation();
    line(sim);
    const own = new MeshStandardMaterial();
    const dispose = vi.spyOn(own, 'dispose');
    const r: EquipmentRenderer = (n) => (n.id === 'st' ? { object: new Mesh(new BoxGeometry(), own) } : null);
    const m = await mount(<FlowScene source={sim} renderers={[r]} />);
    expect(equipment(m.state()).getObjectsByProperty('material', own).length).toBe(1);
    await act(async () => m.root.unmount());
    roots.length = 0;
    expect(dispose).toHaveBeenCalled();
    expect(own).toBeInstanceOf(Material);
  });

  it('draws the loads of a scene added later, in StrictMode too', async () => {
    const drawn = (s: RootState) => {
      const layers: THREE.Object3D[] = [];
      s.scene.traverse((o) => void (o.type === 'Group' && o.name === 'loads' && layers.push(o)));
      return layers.map((l) => l.children.map((c) => (c as THREE.InstancedMesh).count));
    };
    const sim = new Simulation();
    line(sim);
    const m = await mount(<StrictMode><group /></StrictMode>);
    const scene = (theme = {}) => <StrictMode><group /><FlowScene source={sim} speed={10} theme={theme} /></StrictMode>;
    await m.render(scene());
    for (let i = 1; i <= 8; i++) await act(async () => advance(i * 100));
    expect(sim.loadCount).toBeGreaterThan(0);
    expect(drawn(m.state())).toEqual([[sim.loadCount]]);
    // Built again for another theme: in place of the old ones, not beside them.
    await m.render(scene({ belt: 0x444444 }));
    for (let i = 9; i <= 10; i++) await act(async () => advance(i * 100));
    expect(drawn(m.state())).toEqual([[sim.loadCount]]);
    await m.render(<StrictMode><group /></StrictMode>);
    expect(drawn(m.state())).toEqual([]);
  });

  it('frees the shapes of the loads when the scene goes', async () => {
    const sim = new Simulation();
    line(sim);
    const m = await mount(<FlowScene source={sim} speed={10} />);
    await act(async () => advance(100));
    const mesh = m.state().scene.getObjectByName('loads')!.children[0] as THREE.InstancedMesh;
    const freed = vi.fn();
    mesh.geometry.addEventListener('dispose', freed);
    mesh.addEventListener('dispose', freed);
    await m.render(<group />);
    expect(freed).toHaveBeenCalledTimes(2);
  });

  it('rejects a bad speed or maxStepsPerFrame instead of freezing silently', async () => {
    const sim = new Simulation();
    line(sim);
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const [props, msg] of [
      [{ speed: Number.NaN }, /FlowScene: speed must be a finite number >= 0, got NaN/],
      [{ speed: -2 }, /speed must be a finite number >= 0, got -2/],
      [{ maxStepsPerFrame: 0 }, /maxStepsPerFrame must be a whole number >= 1, got 0/],
    ] as const) {
      let caught: unknown;
      class Boundary extends Component<{ children: React.ReactNode }, { failed: boolean }> {
        override state = { failed: false };
        static getDerivedStateFromError() {
          return { failed: true };
        }
        override componentDidCatch(e: unknown) {
          caught = e;
        }
        override render() {
          return this.state.failed ? null : this.props.children;
        }
      }
      await mount(
        <Boundary>
          <FlowScene source={sim} {...props} />
        </Boundary>,
      );
      expect(String(caught)).toMatch(msg);
    }
    err.mockRestore();
  });

  it('rejects a bad ceiling, renderers, models, onSelectLoad or onError, naming the prop', async () => {
    const sim = new Simulation();
    line(sim);
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const [props, msg] of [
      [{ ceiling: Number.NaN }, /FlowScene: ceiling must be a height in metres > 0, got NaN/],
      [{ ceiling: -1 }, /FlowScene: ceiling must be a height in metres > 0, got -1/],
      [{ renderers: {} }, /FlowScene: renderers must be a list of functions \(node, ctx\) => visual \| null, got an object/],
      [{ models: { foo: 1 } }, /FlowScene: models must be a ModelLibrary \(from loadModels\) or null, got an object/],
      [{ onSelectLoad: 5 }, /FlowScene: onSelectLoad must be a function, got 5/],
      [{ onError: 'log' }, /FlowScene: onError must be a function, got "log"/],
    ] as const) {
      let caught: unknown;
      class Boundary extends Component<{ children: React.ReactNode }, { failed: boolean }> {
        override state = { failed: false };
        static getDerivedStateFromError() {
          return { failed: true };
        }
        override componentDidCatch(e: unknown) {
          caught = e;
        }
        override render() {
          return this.state.failed ? null : this.props.children;
        }
      }
      await mount(
        <Boundary>
          <FlowScene source={sim} {...(props as object)} />
        </Boundary>,
      );
      expect(String(caught)).toMatch(msg);
    }
    err.mockRestore();
  });

  it('with a valid ceiling, every hanger transform is finite', async () => {
    const sim = new Simulation();
    line(sim);
    const { state } = await mount(<FlowScene source={sim} ceiling={7} />);
    const nums: number[] = [];
    equipment(state()).traverse((o) => {
      if (o instanceof THREE.InstancedMesh) nums.push(...Array.from(o.instanceMatrix.array.slice(0, o.count * 16)));
    });
    expect(nums.length).toBeGreaterThan(0);
    expect(nums.every(Number.isFinite)).toBe(true);
  });

  it('a backward seek through a Timeline plays on from the new time, not from before the seek', async () => {
    const tl = new Timeline((sim) => line(sim));
    await mount(<FlowScene source={tl} speed={10} />);
    for (let i = 1; i <= 30; i++) await act(async () => advance(i * 100));
    expect(tl.time).toBeGreaterThan(20);
    const before = tl.sim;
    tl.seek(3); // a new run, at 3 s
    expect(tl.sim).not.toBe(before);
    await act(async () => advance(31 * 100)); // one more frame: 0.1 s × speed 10
    expect(tl.time).toBeGreaterThan(3);
    expect(tl.time).toBeLessThan(5);
    // A forward seek on the same run is followed too.
    tl.seek(40);
    await act(async () => advance(32 * 100));
    expect(tl.time).toBeGreaterThan(40);
    expect(tl.time).toBeLessThan(42);
  }, 60_000);

  it('rejects a bad selectedId or colorOf', async () => {
    const sim = new Simulation();
    line(sim);
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const [props, msg] of [
      [{ selectedId: 1.5 }, /FlowScene: selectedId must be a load id \(a whole number >= 0\) or null, got 1.5/],
      [{ selectedId: 'abc' as unknown as number }, /selectedId must be a load id/],
      [{ colorOf: 0xff0000 as unknown as () => number }, /FlowScene: colorOf must be a function/],
    ] as const) {
      let caught: unknown;
      class Boundary extends Component<{ children: React.ReactNode }, { failed: boolean }> {
        override state = { failed: false };
        static getDerivedStateFromError() {
          return { failed: true };
        }
        override componentDidCatch(e: unknown) {
          caught = e;
        }
        override render() {
          return this.state.failed ? null : this.props.children;
        }
      }
      await mount(
        <Boundary>
          <FlowScene source={sim} {...props} />
        </Boundary>,
      );
      expect(String(caught)).toMatch(msg);
    }
    err.mockRestore();
  });

  it('a visual whose update throws is reported (once, or to onError), not swallowed', async () => {
    const sim = new Simulation();
    line(sim);
    const broken: EquipmentRenderer = (n) =>
      n.id === 'st'
        ? {
            object: new Mesh(new BoxGeometry(), new MeshStandardMaterial()),
            update: () => {
              throw new Error('boom');
            },
          }
        : null;
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    await mount(<FlowScene source={sim} renderers={[broken]} />);
    for (let i = 1; i <= 5; i++) await act(async () => advance(i * 100));
    const ours = err.mock.calls.filter((c) => String(c[0]).includes('FlowScene'));
    expect(ours).toHaveLength(1);
    expect(String(ours[0]![0])).toMatch(/the visual of "st" failed to update/);
    expect((ours[0]![1] as Error).message).toBe('boom');
    err.mockRestore();

    const seen: string[] = [];
    await mount(<FlowScene source={sim} renderers={[broken]} onError={(e, id) => seen.push(`${id}: ${(e as Error).message}`)} />);
    for (let i = 6; i <= 8; i++) await act(async () => advance(i * 100));
    expect(seen.length).toBeGreaterThanOrEqual(3);
    expect(seen[0]).toBe('st: boom');
  });
});
